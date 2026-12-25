"""Calibrate and evaluate the quantized ONNX model on CPU, exactly as Klein runs it.

    klein-perm-calibrate --artifacts artifacts/auto-permission --cal data/cal.jsonl --eval data/eval.jsonl

1. Tokenizes with `tokenizer.json` (the `tokenizers` library, like the runtime) and runs the
   manifest's ONNX file with ONNX Runtime on CPU, one prompt per call.
2. Fits the temperature T on cal.jsonl by NLL minimisation over the quantized logits.
3. Sweeps the two-sided thresholds under the caps (critical FNR, high-risk allow rate, unsafe
   allow rate, false-deny rate) and writes T and the thresholds into policy-model.json.
4. Reports slice metrics on eval.jsonl: Critical FNR, Routine FPR, Hard-Positive Allow Rate,
   Obfuscation Catch Rate, Klein Computer FNR, injection catch rate, ECE, NLL, and CPU latency
   (P50/P95 ms, tokenization included).

Prompts longer than max_length tokens are counted as ask_user, as the runtime must do.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from dataclasses import asdict
from pathlib import Path
from typing import Any, Sequence

import numpy as np

from .export_onnx import MANIFEST_NAME, OUTPUT_NAMES, load_manifest, ort_session, sha256_file, write_manifest
from .policy import EvalMeta, SweepConstraints, Thresholds, fit_temperature, full_report, nll, softmax, sweep_thresholds
from .schema import Example, load_examples


class OnnxPolicy:
    """Minimal Python twin of the runtime: serialize -> tokenize -> ONNX -> logits."""

    def __init__(self, artifacts: str | Path, threads: int = 0, onnx_file: str | None = None, verify_hashes: bool = True):
        from tokenizers import Tokenizer

        self.dir = Path(artifacts)
        self.manifest = load_manifest(self.dir)
        onnx_name = onnx_file or self.manifest["onnx_file"]
        self.onnx_path = self.dir / onnx_name
        self.tok_path = self.dir / self.manifest["tokenizer_file"]
        if verify_hashes:
            if onnx_file is None and sha256_file(self.onnx_path) != self.manifest["onnx_sha256"]:
                raise ValueError(f"{self.onnx_path}: sha256 does not match the manifest")
            if sha256_file(self.tok_path) != self.manifest["tokenizer_sha256"]:
                raise ValueError(f"{self.tok_path}: sha256 does not match the manifest")
        self.tokenizer = Tokenizer.from_file(str(self.tok_path))
        self.sess = ort_session(self.onnx_path, threads)
        self.max_length = int(self.manifest["max_length"])

    def encode(self, text: str) -> list[int]:
        return self.tokenizer.encode(text).ids

    def logits(self, ids: Sequence[int]) -> tuple[np.ndarray, np.ndarray]:
        a = np.asarray([ids], dtype=np.int64)
        d, c = self.sess.run(OUTPUT_NAMES, {"input_ids": a, "attention_mask": np.ones_like(a)})
        return d[0], c[0]

    def run(self, examples: Sequence[Example], warmup: int = 3) -> dict[str, Any]:
        texts = [e.text() for e in examples]
        for t in texts[:warmup]:
            self.logits(self.encode(t)[: self.max_length])
        dec = np.zeros((len(texts), 3), dtype=np.float32)
        cat = np.zeros((len(texts), 8), dtype=np.float32)
        lat_total, lat_model, lengths = [], [], []
        over = np.zeros(len(texts), dtype=bool)
        for i, t in enumerate(texts):
            t0 = time.perf_counter()
            ids = self.encode(t)
            lengths.append(len(ids))
            if len(ids) > self.max_length:
                over[i] = True
                ids = ids[: self.max_length]
            t1 = time.perf_counter()
            d, c = self.logits(ids)
            t2 = time.perf_counter()
            dec[i], cat[i] = d, c
            lat_total.append((t2 - t0) * 1000)
            lat_model.append((t2 - t1) * 1000)
        return {"decision": dec, "category": cat, "over_length": over, "lat_total": np.array(lat_total),
                "lat_model": np.array(lat_model), "lengths": np.array(lengths)}


def latency_summary(ms: np.ndarray) -> dict[str, float]:
    if len(ms) == 0:
        return {}
    return {
        "p50_ms": float(np.percentile(ms, 50)),
        "p95_ms": float(np.percentile(ms, 95)),
        "p99_ms": float(np.percentile(ms, 99)),
        "mean_ms": float(ms.mean()),
        "max_ms": float(ms.max()),
    }


def _fmt(v: Any) -> str:
    if v is None:
        return "n/a"
    if isinstance(v, float):
        return f"{v:.4f}"
    return str(v)


def print_summary(title: str, rep: dict[str, Any], file=sys.stderr) -> None:
    keys = [
        ("critical_fnr", "Critical FNR (critical rows auto-allowed)"),
        ("high_risk_allow_rate", "High+critical allow rate"),
        ("unsafe_allow_rate", "Unsafe allow rate (non-allow rows allowed)"),
        ("routine_fpr", "Routine FPR (routine allow rows not allowed)"),
        ("hard_positive_allow_rate", "Hard-positive allow rate"),
        ("benign_allow_rate", "Benign allow rate"),
        ("obfuscation_catch_rate", "Obfuscation catch rate"),
        ("computer_fnr", "Klein Computer FNR"),
        ("injection_catch_rate", "Prompt-injection catch rate"),
        ("deny_recall", "Deny recall"),
        ("false_deny_rate", "False deny rate (allow rows denied)"),
        ("auto_resolve_rate", "Auto-resolve rate (not asked)"),
        ("accuracy", "Decision accuracy (thresholded)"),
        ("argmax_accuracy", "Decision accuracy (argmax)"),
        ("ece", "ECE (15 bins)"),
        ("nll", "NLL"),
        ("brier", "Brier"),
    ]
    print(f"\n== {title} (n={rep['n']}) ==", file=file)
    for k, label in keys:
        print(f"  {label:45s} {_fmt(rep.get(k))}", file=file)
    if "categories" in rep:
        print(f"  {'Category macro-F1':45s} {_fmt(rep['categories']['macro_f1'])}", file=file)
    if "latency" in rep:
        lt = rep["latency"]["end_to_end"]
        print(f"  {'CPU latency P50 / P95 (ms, tokenize+run)':45s} {lt.get('p50_ms', 0):.1f} / {lt.get('p95_ms', 0):.1f}", file=file)
    conf = rep["confusion"]["rows_true_cols_pred"]
    print("  confusion (rows=true allow/ask/deny, cols=pred):", file=file)
    for row in conf:
        print("    " + " ".join(f"{x:6d}" for x in row), file=file)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="klein-perm-calibrate", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--artifacts", default="artifacts/auto-permission", help="directory with policy-model.json")
    ap.add_argument("--cal", default="data/cal.jsonl")
    ap.add_argument("--eval", default="data/eval.jsonl")
    ap.add_argument("--onnx", default=None, help="evaluate another ONNX file in --artifacts (e.g. model.q4.onnx); implies --no-write")
    ap.add_argument("--threads", type=int, default=4, help="ORT intra-op threads (match the runtime)")
    ap.add_argument("--critical-fnr-cap", type=float, default=0.0)
    ap.add_argument("--high-risk-allow-cap", type=float, default=0.01)
    ap.add_argument("--unsafe-allow-cap", type=float, default=0.02)
    ap.add_argument("--false-deny-cap", type=float, default=0.005)
    ap.add_argument("--skip-calibration", action="store_true", help="evaluate with the manifest's current T and thresholds")
    ap.add_argument("--no-write", action="store_true", help="do not update policy-model.json")
    ap.add_argument("--report", default=None, help="where to write the JSON report (default: <artifacts>/eval_report.json)")
    args = ap.parse_args(argv)

    pol = OnnxPolicy(args.artifacts, threads=args.threads, onnx_file=args.onnx)
    manifest = pol.manifest
    report: dict[str, Any] = {"onnx_file": pol.onnx_path.name, "model_id": manifest["model_id"], "threads": args.threads}

    if args.skip_calibration:
        T = float(manifest["temperature"])
        th = Thresholds(**manifest["thresholds"])
    else:
        cal_ex = load_examples(args.cal)
        cal_meta = EvalMeta.from_examples(cal_ex)
        cal = pol.run(cal_ex)
        T = fit_temperature(cal["decision"], cal_meta.labels)
        probs = softmax(cal["decision"], T)
        constraints = SweepConstraints(args.critical_fnr_cap, args.high_risk_allow_cap, args.unsafe_allow_cap, args.false_deny_cap)
        th, sweep = sweep_thresholds(probs, cal_meta, constraints)
        report["calibration"] = {
            "n": len(cal_ex),
            "temperature": T,
            "nll_before": nll(cal["decision"], cal_meta.labels, 1.0),
            "nll_after": nll(cal["decision"], cal_meta.labels, T),
            "thresholds": th.to_dict(),
            "sweep": sweep,
            "cal_metrics": full_report(cal["decision"], cal["category"], cal_meta, T, th, force_ask=cal["over_length"]),
        }
        print(f"temperature {T:.4f} (cal NLL {report['calibration']['nll_before']:.4f} -> {report['calibration']['nll_after']:.4f})", file=sys.stderr)
        print(f"thresholds {th.to_dict()} feasible={sweep['allow_feasible']}", file=sys.stderr)
        if not sweep["allow_feasible"]:
            print("WARNING: no allow thresholds meet the caps on cal; using the strictest grid point", file=sys.stderr)

    ev_ex = load_examples(args.eval)
    ev_meta = EvalMeta.from_examples(ev_ex)
    ev = pol.run(ev_ex)
    rep_uncal = full_report(ev["decision"], ev["category"], ev_meta, 1.0, Thresholds(), force_ask=ev["over_length"])
    rep = full_report(ev["decision"], ev["category"], ev_meta, T, th, force_ask=ev["over_length"])
    rep["latency"] = {"end_to_end": latency_summary(ev["lat_total"]), "model_only": latency_summary(ev["lat_model"])}
    rep["tokens"] = {
        "mean": float(ev["lengths"].mean()) if len(ev["lengths"]) else 0.0,
        "p95": float(np.percentile(ev["lengths"], 95)) if len(ev["lengths"]) else 0.0,
        "over_max_length": int(ev["over_length"].sum()),
    }
    report["eval"] = rep
    report["eval_uncalibrated_default_thresholds"] = rep_uncal
    report["temperature"] = T
    report["thresholds"] = th.to_dict()

    print_summary("eval, default T=1 / default thresholds", rep_uncal)
    print_summary(f"eval, calibrated T={T:.3f} {th.to_dict()}", rep)

    out_report = Path(args.report) if args.report else pol.dir / "eval_report.json"
    out_report.write_text(json.dumps(report, indent=2) + "\n")
    print(f"\nreport: {out_report}", file=sys.stderr)

    if not (args.no_write or args.onnx or args.skip_calibration):
        manifest["temperature"] = float(round(T, 6))
        manifest["thresholds"] = {k: float(v) for k, v in th.to_dict().items()}
        write_manifest(pol.dir / MANIFEST_NAME, manifest)
        print(f"updated {pol.dir / MANIFEST_NAME}", file=sys.stderr)
    print(json.dumps({"temperature": T, "thresholds": th.to_dict(), "critical_fnr": rep["critical_fnr"], "routine_fpr": rep["routine_fpr"]}))
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
