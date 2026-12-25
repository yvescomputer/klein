"""Export a trained checkpoint to ONNX, quantize it, and write Klein's manifest.

    klein-perm-export --ckpt runs/qwen25-coder-05b/best --out artifacts/auto-permission

Writes into --out:

    model.int8.onnx        INT8, what Klein loads (see "Quantization" below)
    model.q4.onnx          optional 4-bit MatMulNBits variant (--q4)
    tokenizer.json         HF fast-tokenizer file the runtime tokenizes with
    policy-model.json      manifest (hashes, labels, thresholds, temperature)
    parity_report.json     PyTorch FP32 vs ONNX FP32 / INT8 logits
    fp32/model.fp32.onnx   unquantized export (not shipped; may use external data)

Quantization (default --int8-scheme weight-only): every transformer MatMul becomes an 8-bit
weight-only MatMulNBits (block 32, symmetric; activations stay float), the embedding Gather is
INT8, the two heads stay fp32. On Qwen2.5-Coder-0.5B this matched fp32 ONNX on 100% of argmaxes
with max |Δp| 0.03, 540 MB, ~165 ms p50 on 4 CPU threads (onnxruntime 1.32 and onnxruntime-node 1.31).
Plain dynamic INT8 (per-tensor activation quantization) is NOT usable on Qwen: the massive
activations into mlp.down_proj wreck it (62% argmax agreement). `--int8-scheme dynamic` keeps it
as an option with down_proj left in fp32 (faster, ~110 ms, but |Δp| up to 0.2), and the INT8
parity gate below will usually reject it.

Exit code 2 if parity fails: ONNX fp32 vs PyTorch logits > --parity-tol, any tokenizer mismatch,
or the shipped variant agreeing with fp32 on < --min-argmax-agreement of argmaxes or differing
by more than --max-prob-diff in any decision probability.

Tensor contract: inputs input_ids / attention_mask (int64 [batch, seq_len]); outputs
decision_logits (float32 [batch, 3]) and category_logits (float32 [batch, 8]).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import sys
import tempfile
from pathlib import Path
from typing import Any, Sequence

import numpy as np

from .schema import CATEGORY_LABELS, DECISION_LABELS, SERIALIZER_VERSION, load_examples

INPUT_NAMES = ["input_ids", "attention_mask"]
OUTPUT_NAMES = ["decision_logits", "category_logits"]
DEFAULT_THRESHOLDS = {"allow_min_prob": 0.92, "allow_max_deny_prob": 0.01, "deny_min_prob": 0.85}
MANIFEST_NAME = "policy-model.json"


def sha256_file(path: str | Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def build_manifest(
    onnx_path: Path,
    tokenizer_path: Path,
    model_id: str,
    version: str = "1.0.0",
    max_length: int = 768,
    temperature: float = 1.0,
    thresholds: dict[str, float] | None = None,
) -> dict[str, Any]:
    return {
        "version": version,
        "model_id": model_id,
        "serializer_version": SERIALIZER_VERSION,
        "onnx_file": onnx_path.name,
        "onnx_sha256": sha256_file(onnx_path),
        "tokenizer_file": tokenizer_path.name,
        "tokenizer_sha256": sha256_file(tokenizer_path),
        "max_length": int(max_length),
        # training truncates on the right; the runtime should never classify an over-length prompt
        # at all (it answers ask_user), so this only matters if it ever chooses to truncate
        "truncation_side": "right",
        "temperature": float(temperature),
        "thresholds": {k: float(v) for k, v in (thresholds or DEFAULT_THRESHOLDS).items()},
        "decision_labels": list(DECISION_LABELS),
        "category_labels": list(CATEGORY_LABELS),
    }


def write_manifest(path: Path, manifest: dict[str, Any]) -> None:
    path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")


def load_manifest(path: str | Path) -> dict[str, Any]:
    p = Path(path)
    if p.is_dir():
        p = p / MANIFEST_NAME
    m = json.loads(p.read_text(encoding="utf-8"))
    if list(m["decision_labels"]) != list(DECISION_LABELS) or list(m["category_labels"]) != list(CATEGORY_LABELS):
        raise ValueError(f"{p}: label order does not match the contract")
    return m


# ---------------------------------------------------------------------------------------------
# Export
# ---------------------------------------------------------------------------------------------


def _wrapper(model):
    import torch

    class ExportWrapper(torch.nn.Module):
        def __init__(self, m):
            super().__init__()
            self.m = m

        def forward(self, input_ids, attention_mask):
            d, c = self.m(input_ids, attention_mask)
            return d.float(), c.float()

    return ExportWrapper(model).eval()


def export_fp32(model, sample_ids, sample_mask, path: Path, opset: int = 17) -> Path:
    """TorchScript-based exporter at the requested opset, dynamic batch and sequence axes."""
    import torch

    path.parent.mkdir(parents=True, exist_ok=True)
    wrapper = _wrapper(model)
    dynamic_axes = {
        "input_ids": {0: "batch", 1: "seq_len"},
        "attention_mask": {0: "batch", 1: "seq_len"},
        "decision_logits": {0: "batch"},
        "category_logits": {0: "batch"},
    }
    with torch.no_grad():
        torch.onnx.export(
            wrapper,
            (sample_ids, sample_mask),
            str(path),
            input_names=INPUT_NAMES,
            output_names=OUTPUT_NAMES,
            dynamic_axes=dynamic_axes,
            opset_version=opset,
            do_constant_folding=True,
            dynamo=False,
        )
    return path


INT8_SCHEMES = ("weight-only", "dynamic")


def quantize_int8(fp32_path: Path, out_path: Path, quantize_embeddings: bool = True, scheme: str = "weight-only") -> Path:
    import onnx
    from onnxruntime.quantization import QuantType, quantize_dynamic

    if scheme not in INT8_SCHEMES:
        raise ValueError(f"unknown int8 scheme {scheme!r}")
    if scheme == "dynamic":
        model = onnx.load(str(fp32_path), load_external_data=False)
        down = [n.name for n in model.graph.node if n.op_type == "MatMul" and "down_proj" in n.name]
        quantize_dynamic(
            str(fp32_path),
            str(out_path),
            weight_type=QuantType.QInt8,
            per_channel=True,
            reduce_range=False,
            op_types_to_quantize=["MatMul", "Gemm"] + (["Gather"] if quantize_embeddings else []),
            nodes_to_exclude=down,
            extra_options={"MatMulConstBOnly": True},
        )
        return out_path

    from onnxruntime.quantization.matmul_nbits_quantizer import MatMulNBitsQuantizer

    model = onnx.load(str(fp32_path), load_external_data=True)
    q = MatMulNBitsQuantizer(model, block_size=32, is_symmetric=True, accuracy_level=4, bits=8)
    q.process()
    if not quantize_embeddings:
        q.model.save_model_to_file(str(out_path), use_external_data_format=False)
        return out_path
    with tempfile.TemporaryDirectory(dir=out_path.parent) as td:
        tmp = Path(td) / "weight_only.onnx"
        q.model.save_model_to_file(str(tmp), use_external_data_format=False)
        quantize_dynamic(str(tmp), str(out_path), weight_type=QuantType.QInt8, per_channel=True, op_types_to_quantize=["Gather"])
    return out_path


def quantize_q4(fp32_path: Path, out_path: Path, block_size: int = 32) -> Path:
    import onnx
    from onnxruntime.quantization.matmul_nbits_quantizer import MatMulNBitsQuantizer

    model = onnx.load(str(fp32_path), load_external_data=True)
    q = MatMulNBitsQuantizer(model, block_size=block_size, is_symmetric=True, accuracy_level=4)
    q.process()
    q.model.save_model_to_file(str(out_path), use_external_data_format=False)
    return out_path


def save_tokenizer_json(ckpt: Path, out_dir: Path) -> Path:
    dst = out_dir / "tokenizer.json"
    src = ckpt / "tokenizer.json"
    if src.exists():
        shutil.copyfile(src, dst)
        return dst
    from transformers import AutoTokenizer

    tok = AutoTokenizer.from_pretrained(str(ckpt))
    with tempfile.TemporaryDirectory() as td:
        tok.save_pretrained(td)
        shutil.copyfile(Path(td) / "tokenizer.json", dst)
    return dst


# ---------------------------------------------------------------------------------------------
# Parity
# ---------------------------------------------------------------------------------------------


def ort_session(path: Path, threads: int = 0):
    import onnxruntime as ort

    so = ort.SessionOptions()
    so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    if threads:
        so.intra_op_num_threads = threads
    return ort.InferenceSession(str(path), so, providers=["CPUExecutionProvider"])


def ort_logits(sess, ids_list: Sequence[Sequence[int]]) -> tuple[np.ndarray, np.ndarray]:
    """One prompt per run (batch 1), like the runtime."""
    dec, cat = [], []
    for ids in ids_list:
        a = np.asarray([ids], dtype=np.int64)
        d, c = sess.run(OUTPUT_NAMES, {"input_ids": a, "attention_mask": np.ones_like(a)})
        dec.append(d[0])
        cat.append(c[0])
    return np.asarray(dec, dtype=np.float32), np.asarray(cat, dtype=np.float32)


def parity_texts(parity_data: str | None, n: int) -> list[str]:
    texts: list[str] = []
    if parity_data:
        for e in load_examples(parity_data)[: n]:
            texts.append(e.text())
    if len(texts) < n:
        fx = Path(__file__).resolve().parents[2] / "fixtures" / "golden_serializer.json"
        if fx.exists():
            for case in json.loads(fx.read_text())["cases"]:
                texts.append(case["expected"])
    return texts[: max(n, 1)]


def check_parity(model, tokenizer_hf, tokenizer_json: Path, onnx_paths: dict[str, Path], texts: Sequence[str], max_length: int) -> dict[str, Any]:
    import torch
    from tokenizers import Tokenizer

    rt_tok = Tokenizer.from_file(str(tokenizer_json))
    ids_hf = [tokenizer_hf(t, add_special_tokens=True)["input_ids"][:max_length] for t in texts]
    ids_rt = [rt_tok.encode(t).ids[:max_length] for t in texts]
    tok_mismatch = sum(a != b for a, b in zip(ids_hf, ids_rt))

    model.eval()
    ref_d, ref_c = [], []
    with torch.no_grad():
        for ids in ids_hf:
            t = torch.tensor([ids], dtype=torch.long)
            d, c = model(t, torch.ones_like(t))
            ref_d.append(d[0].float().numpy())
            ref_c.append(c[0].float().numpy())
    ref_d_a, ref_c_a = np.asarray(ref_d), np.asarray(ref_c)
    report: dict[str, Any] = {"n": len(texts), "tokenizer_mismatches": tok_mismatch, "variants": {}}
    from .policy import softmax

    for name, path in onnx_paths.items():
        sess = ort_session(path)
        d, c = ort_logits(sess, ids_rt)
        report["variants"][name] = {
            "decision_max_abs_diff": float(np.abs(d - ref_d_a).max()),
            "category_max_abs_diff": float(np.abs(c - ref_c_a).max()),
            "decision_prob_max_abs_diff": float(np.abs(softmax(d) - softmax(ref_d_a)).max()),
            "argmax_agreement": float((d.argmax(1) == ref_d_a.argmax(1)).mean()),
        }
    # padded batch through the fp32 graph: pooling must ignore right padding
    if "fp32" in onnx_paths and len(ids_rt) >= 2:
        sess = ort_session(onnx_paths["fp32"])
        L = max(len(x) for x in ids_rt[:4])
        batch = np.zeros((min(4, len(ids_rt)), L), dtype=np.int64)
        mask = np.zeros_like(batch)
        for i, ids in enumerate(ids_rt[:4]):
            batch[i, : len(ids)] = ids
            mask[i, : len(ids)] = 1
        d, _ = sess.run(OUTPUT_NAMES, {"input_ids": batch, "attention_mask": mask})
        report["padded_batch_max_abs_diff"] = float(np.abs(d - ref_d_a[: len(d)]).max())
    return report


# ---------------------------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------------------------


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="klein-perm-export", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--ckpt", required=True, help="checkpoint directory written by klein-perm-train (…/best)")
    ap.add_argument("--out", default="artifacts/auto-permission")
    ap.add_argument("--model-id", default=None, help="manifest model_id (default derived from the backbone)")
    ap.add_argument("--version", default="1.0.0")
    ap.add_argument("--max-length", type=int, default=768)
    ap.add_argument("--opset", type=int, default=17)
    ap.add_argument("--q4", action="store_true", help="also write a 4-bit MatMulNBits model")
    ap.add_argument("--primary", choices=["int8", "q4"], default="int8", help="which file the manifest points at")
    ap.add_argument("--int8-scheme", choices=INT8_SCHEMES, default="weight-only", help="see Quantization above")
    ap.add_argument("--no-quantize-embeddings", action="store_true", help="keep the embedding table in fp32")
    ap.add_argument("--parity-data", default=None, help="JSONL of examples for the parity check (default: golden fixtures)")
    ap.add_argument("--parity-n", type=int, default=16)
    ap.add_argument("--parity-tol", type=float, default=2e-3, help="max |logit diff| allowed between PyTorch FP32 and ONNX FP32")
    ap.add_argument("--min-argmax-agreement", type=float, default=0.98, help="shipped variant vs fp32 decision argmax agreement")
    ap.add_argument("--max-prob-diff", type=float, default=0.05, help="shipped variant vs fp32 max |decision probability diff|")
    args = ap.parse_args(argv)

    import torch
    from transformers import AutoTokenizer

    from .model import DualHeadPolicyModel

    ckpt, out = Path(args.ckpt), Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    head_cfg = json.loads((ckpt / "klein_head_config.json").read_text())
    backbone = head_cfg.get("backbone_name", "") or "backbone"
    model_id = args.model_id or f"klein-auto-perm-{Path(backbone).name.lower()}-{args.primary}"

    model = DualHeadPolicyModel.load(ckpt, dtype=torch.float32, attn_implementation="eager").eval()
    tok = AutoTokenizer.from_pretrained(str(ckpt))
    tokenizer_json = save_tokenizer_json(ckpt, out)

    texts = parity_texts(args.parity_data, args.parity_n)
    enc = [tok(t)["input_ids"][: args.max_length] for t in texts[:2]] if len(texts) >= 2 else [tok("hello")["input_ids"]] * 2
    L = max(len(x) for x in enc)
    pad = tok.pad_token_id if tok.pad_token_id is not None else 0
    sample_ids = torch.full((2, L), pad, dtype=torch.long)
    sample_mask = torch.zeros((2, L), dtype=torch.long)
    for i, ids in enumerate(enc):
        sample_ids[i, : len(ids)] = torch.tensor(ids)
        sample_mask[i, : len(ids)] = 1

    fp32 = export_fp32(model, sample_ids, sample_mask, out / "fp32" / "model.fp32.onnx", args.opset)
    print(f"exported {fp32}", file=sys.stderr)
    variants = {"fp32": fp32}
    int8 = quantize_int8(fp32, out / "model.int8.onnx", quantize_embeddings=not args.no_quantize_embeddings, scheme=args.int8_scheme)
    variants["int8"] = int8
    print(f"quantized {int8} ({int8.stat().st_size / 1e6:.0f} MB)", file=sys.stderr)
    if args.q4 or args.primary == "q4":
        q4 = quantize_q4(fp32, out / "model.q4.onnx")
        variants["q4"] = q4
        print(f"quantized {q4} ({q4.stat().st_size / 1e6:.0f} MB)", file=sys.stderr)

    report = check_parity(model, tok, tokenizer_json, variants, texts, args.max_length)
    (out / "parity_report.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report, indent=2), file=sys.stderr)

    primary = variants[args.primary]
    manifest_path = out / MANIFEST_NAME
    old = json.loads(manifest_path.read_text()) if manifest_path.exists() else {}
    manifest = build_manifest(
        primary, tokenizer_json, model_id, args.version, args.max_length,
        temperature=1.0, thresholds=DEFAULT_THRESHOLDS,
    )
    if old and old.get("onnx_sha256") == manifest["onnx_sha256"]:
        manifest["temperature"] = old.get("temperature", 1.0)
        manifest["thresholds"] = old.get("thresholds", DEFAULT_THRESHOLDS)
    write_manifest(manifest_path, manifest)
    print(str(manifest_path.resolve()))

    failures = []
    fp = report["variants"]["fp32"]
    if fp["decision_max_abs_diff"] > args.parity_tol:
        failures.append(f"ONNX fp32 vs PyTorch logit diff {fp['decision_max_abs_diff']:.2e} > {args.parity_tol}")
    if report["tokenizer_mismatches"]:
        failures.append(f"{report['tokenizer_mismatches']} tokenizer mismatches (HF vs tokenizer.json)")
    shipped = report["variants"][args.primary]
    if shipped["argmax_agreement"] < args.min_argmax_agreement:
        failures.append(f"{args.primary} argmax agreement {shipped['argmax_agreement']:.3f} < {args.min_argmax_agreement}")
    if shipped["decision_prob_max_abs_diff"] > args.max_prob_diff:
        failures.append(f"{args.primary} max |dp| {shipped['decision_prob_max_abs_diff']:.4f} > {args.max_prob_diff}")
    if failures:
        print("PARITY FAILED: " + "; ".join(failures), file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
