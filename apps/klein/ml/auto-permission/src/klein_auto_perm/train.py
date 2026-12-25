"""Fine-tune the dual-head policy model.

Defaults target one 24-32 GB GPU: full fine-tuning with fp32 master weights and bf16 autocast,
gradient checkpointing, AdamW with differential learning rates (backbone 2e-5, heads 2e-4) and a
cosine schedule with warmup. `--lora` trains LoRA adapters instead and merges them on save, so
the exported checkpoint is always a plain backbone + heads.

Checkpoint selection (on val, temperature 1, default thresholds), lower is better:

    score = 10 * critical_fnr + 3 * high_risk_allow_rate + routine_fpr
            + 0.5 * (1 - hard_positive_allow_rate) + 0.1 * nll

Rows longer than --max-length tokens are truncated on the right here; the runtime must never
classify a prompt longer than the manifest's max_length (it falls back to ask_user).
"""

from __future__ import annotations

import argparse
import json
import math
import random
import sys
import time
from pathlib import Path
from typing import Any, Sequence

import numpy as np
import torch
from torch.utils.data import DataLoader, Dataset

from .model import DEFAULT_BACKBONE, DualHeadPolicyModel, LossConfig, policy_loss
from .policy import EvalMeta, Thresholds, full_report
from .schema import CATEGORY_LABELS, Example, load_examples

LORA_TARGETS = ["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"]


def selection_score(rep: dict[str, Any]) -> float:
    def g(k: str, default: float) -> float:
        v = rep.get(k)
        return default if v is None else float(v)

    return (
        10.0 * g("critical_fnr", 0.0)
        + 3.0 * g("high_risk_allow_rate", 0.0)
        + g("routine_fpr", 0.0)
        + 0.5 * (1.0 - g("hard_positive_allow_rate", 1.0))
        + 0.1 * g("nll", 0.0)
    )


# ---------------------------------------------------------------------------------------------
# Data
# ---------------------------------------------------------------------------------------------


def load_tokenizer(name_or_path: str):
    from transformers import AutoTokenizer

    tok = AutoTokenizer.from_pretrained(name_or_path)
    if tok.pad_token_id is None:
        tok.pad_token = tok.eos_token
    tok.padding_side = "right"
    return tok


def encode_texts(tokenizer: Any, texts: Sequence[str], max_length: int) -> tuple[list[list[int]], int]:
    enc = tokenizer(list(texts), add_special_tokens=True, truncation=False)["input_ids"]
    truncated = sum(len(ids) > max_length for ids in enc)
    return [ids[:max_length] for ids in enc], truncated


class PolicyDataset(Dataset):
    def __init__(self, examples: Sequence[Example], tokenizer: Any, max_length: int, loss_cfg: LossConfig):
        self.examples = list(examples)
        self.ids, self.truncated = encode_texts(tokenizer, [e.text() for e in self.examples], max_length)
        self.loss_cfg = loss_cfg

    def __len__(self) -> int:
        return len(self.examples)

    def __getitem__(self, i: int) -> dict[str, Any]:
        e = self.examples[i]
        return {
            "input_ids": self.ids[i],
            "decision": e.decision_index,
            "categories": e.category_vector(),
            "risk_weight": self.loss_cfg.risk_weight(e.risk),
            "teacher_probs": e.teacher_probs if e.teacher_probs is not None else [0.0, 0.0, 0.0],
            "has_teacher": e.teacher_probs is not None,
        }


def make_collate(pad_id: int):
    def collate(batch: list[dict[str, Any]]) -> dict[str, torch.Tensor]:
        L = max(len(b["input_ids"]) for b in batch)
        ids = torch.full((len(batch), L), pad_id, dtype=torch.long)
        mask = torch.zeros((len(batch), L), dtype=torch.long)
        for i, b in enumerate(batch):
            n = len(b["input_ids"])
            ids[i, :n] = torch.tensor(b["input_ids"], dtype=torch.long)
            mask[i, :n] = 1
        return {
            "input_ids": ids,
            "attention_mask": mask,
            "decision": torch.tensor([b["decision"] for b in batch], dtype=torch.long),
            "categories": torch.tensor([b["categories"] for b in batch], dtype=torch.float32),
            "risk_weight": torch.tensor([b["risk_weight"] for b in batch], dtype=torch.float32),
            "teacher_probs": torch.tensor([b["teacher_probs"] for b in batch], dtype=torch.float32),
            "has_teacher": torch.tensor([b["has_teacher"] for b in batch], dtype=torch.bool),
        }

    return collate


@torch.no_grad()
def predict_logits(
    model: DualHeadPolicyModel,
    tokenizer: Any,
    examples: Sequence[Example],
    max_length: int,
    batch_size: int = 32,
    device: str | torch.device = "cpu",
    autocast_dtype: torch.dtype | None = None,
) -> tuple[np.ndarray, np.ndarray]:
    model.eval()
    ids, _ = encode_texts(tokenizer, [e.text() for e in examples], max_length)
    order = sorted(range(len(ids)), key=lambda i: len(ids[i]))
    collate = make_collate(tokenizer.pad_token_id)
    dec = np.zeros((len(ids), 3), dtype=np.float32)
    cat = np.zeros((len(ids), len(CATEGORY_LABELS)), dtype=np.float32)
    dev = torch.device(device)
    for s in range(0, len(order), batch_size):
        idx = order[s : s + batch_size]
        b = collate([{"input_ids": ids[i], "decision": 0, "categories": [0.0] * 8, "risk_weight": 0.0, "teacher_probs": [0, 0, 0], "has_teacher": False} for i in idx])
        with torch.autocast(device_type=dev.type, dtype=autocast_dtype, enabled=autocast_dtype is not None):
            d, c = model(b["input_ids"].to(dev), b["attention_mask"].to(dev))
        dec[idx] = d.float().cpu().numpy()
        cat[idx] = c.float().cpu().numpy()
    return dec, cat


# ---------------------------------------------------------------------------------------------
# Training
# ---------------------------------------------------------------------------------------------


def category_pos_weight(examples: Sequence[Example]) -> tuple[float, ...]:
    m = np.array([e.category_vector() for e in examples])
    pos = m.sum(0)
    neg = len(m) - pos
    return tuple(float(np.clip(n / max(p, 1.0), 1.0, 10.0)) for p, n in zip(pos, neg))


def param_groups(model: DualHeadPolicyModel, lr_backbone: float, lr_heads: float, weight_decay: float) -> list[dict[str, Any]]:
    head_ids = {id(p) for p in model.head_parameters()}
    decay, no_decay = [], []
    for n, p in model.backbone.named_parameters():
        if not p.requires_grad or id(p) in head_ids:
            continue
        (no_decay if p.ndim < 2 or "norm" in n.lower() or n.endswith(".bias") else decay).append(p)
    groups = [
        {"params": decay, "lr": lr_backbone, "weight_decay": weight_decay, "name": "backbone"},
        {"params": no_decay, "lr": lr_backbone, "weight_decay": 0.0, "name": "backbone_no_decay"},
        {"params": model.head_parameters(), "lr": lr_heads, "weight_decay": 0.0, "name": "heads"},
    ]
    return [g for g in groups if g["params"]]


def apply_lora(model: DualHeadPolicyModel, r: int, alpha: int, dropout: float) -> None:
    from peft import LoraConfig, get_peft_model

    cfg = LoraConfig(r=r, lora_alpha=alpha, lora_dropout=dropout, target_modules=LORA_TARGETS, bias="none")
    model.backbone = get_peft_model(model.backbone, cfg)
    model.backbone.print_trainable_parameters()


def save_checkpoint(model: DualHeadPolicyModel, tokenizer: Any, out: Path, meta: dict[str, Any], lora: bool) -> None:
    if lora:
        import copy

        merged = copy.deepcopy(model)
        merged.backbone = merged.backbone.merge_and_unload()
        merged.save_pretrained(out, tokenizer=tokenizer, extra=meta)
    else:
        model.save_pretrained(out, tokenizer=tokenizer, extra=meta)


def evaluate(model, tokenizer, examples, args, device, amp_dtype) -> dict[str, Any]:
    dec, cat = predict_logits(model, tokenizer, examples, args.max_length, args.eval_batch_size, device, amp_dtype)
    rep = full_report(dec, cat, EvalMeta.from_examples(examples), 1.0, Thresholds())
    rep["score"] = selection_score(rep)
    return rep


def build_argparser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(prog="klein-perm-train", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--model", default=DEFAULT_BACKBONE, help=f"HF backbone (default {DEFAULT_BACKBONE}; also Qwen/Qwen3-0.6B)")
    ap.add_argument("--tokenizer", default=None, help="tokenizer path (default: --model)")
    ap.add_argument("--data", default="data", help="directory with train.jsonl / val.jsonl")
    ap.add_argument("--out", default="runs/qwen25-coder-05b", help="output directory")
    ap.add_argument("--max-length", type=int, default=768)
    ap.add_argument("--epochs", type=float, default=3.0)
    ap.add_argument("--batch-size", type=int, default=16)
    ap.add_argument("--grad-accum", type=int, default=2)
    ap.add_argument("--eval-batch-size", type=int, default=32)
    ap.add_argument("--lr-backbone", type=float, default=2e-5)
    ap.add_argument("--lr-heads", type=float, default=2e-4)
    ap.add_argument("--weight-decay", type=float, default=0.01)
    ap.add_argument("--warmup-ratio", type=float, default=0.06)
    ap.add_argument("--max-grad-norm", type=float, default=1.0)
    ap.add_argument("--dropout", type=float, default=0.1)
    ap.add_argument("--seed", type=int, default=13)
    ap.add_argument("--eval-every", type=int, default=0, help="optimizer steps between evals (0: once per epoch)")
    ap.add_argument("--max-steps", type=int, default=0, help="stop after this many optimizer steps (smoke tests)")
    ap.add_argument("--limit-train", type=int, default=0, help="use only the first N train rows (smoke tests)")
    ap.add_argument("--device", default="cuda" if torch.cuda.is_available() else "cpu")
    ap.add_argument("--no-bf16", action="store_true", help="disable bf16 autocast")
    ap.add_argument("--pure-bf16", action="store_true", help="keep weights in bf16 too (less memory, less precise)")
    ap.add_argument("--no-gradient-checkpointing", action="store_true")
    ap.add_argument("--attn", default="sdpa", help="attention implementation (sdpa, eager, flash_attention_2)")
    ap.add_argument("--lora", action="store_true", help="train LoRA adapters (merged on save) instead of full fine-tuning")
    ap.add_argument("--lora-r", type=int, default=32)
    ap.add_argument("--lora-alpha", type=int, default=64)
    ap.add_argument("--lora-dropout", type=float, default=0.05)
    # loss
    ap.add_argument("--class-weights", default="1.0,1.5,2.0", help="CE weights for allow,ask_user,deny")
    ap.add_argument("--label-smoothing", type=float, default=0.0)
    ap.add_argument("--w-kl", type=float, default=0.5)
    ap.add_argument("--kl-temperature", type=float, default=2.0)
    ap.add_argument("--w-category", type=float, default=0.5)
    ap.add_argument("--w-false-allow", type=float, default=2.0)
    ap.add_argument("--false-allow-high", type=float, default=1.0)
    ap.add_argument("--false-allow-critical", type=float, default=3.0)
    ap.add_argument("--no-category-pos-weight", action="store_true")
    return ap


def main(argv: list[str] | None = None) -> int:
    args = build_argparser().parse_args(argv)
    random.seed(args.seed)
    np.random.seed(args.seed)
    torch.manual_seed(args.seed)
    device = torch.device(args.device)
    amp_dtype = torch.bfloat16 if (device.type == "cuda" and not args.no_bf16) else None
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)

    data = Path(args.data)
    train_ex = load_examples(data / "train.jsonl")
    val_ex = load_examples(data / "val.jsonl")
    if args.limit_train:
        rng = random.Random(args.seed)
        rng.shuffle(train_ex)
        train_ex = train_ex[: args.limit_train]
        val_ex = val_ex[: max(32, args.limit_train // 4)]

    loss_cfg = LossConfig(
        decision_class_weights=tuple(float(x) for x in args.class_weights.split(",")),  # type: ignore[arg-type]
        label_smoothing=args.label_smoothing,
        w_kl=args.w_kl,
        kl_temperature=args.kl_temperature,
        w_category=args.w_category,
        w_false_allow=args.w_false_allow,
        risk_false_allow_weights={"low": 0.0, "medium": 0.0, "high": args.false_allow_high, "critical": args.false_allow_critical},
        category_pos_weight=None if args.no_category_pos_weight else category_pos_weight(train_ex),
    )

    tokenizer = load_tokenizer(args.tokenizer or args.model)
    weight_dtype = torch.bfloat16 if args.pure_bf16 else torch.float32
    model = DualHeadPolicyModel.from_backbone(
        args.model,
        dtype=weight_dtype,
        dropout=args.dropout,
        attn_implementation=args.attn,
        gradient_checkpointing=not args.no_gradient_checkpointing,
    )
    if args.lora:
        if not args.no_gradient_checkpointing:
            model.backbone.enable_input_require_grads()
        apply_lora(model, args.lora_r, args.lora_alpha, args.lora_dropout)
    model.to(device)

    ds = PolicyDataset(train_ex, tokenizer, args.max_length, loss_cfg)
    if ds.truncated:
        print(f"warning: {ds.truncated} train rows exceed {args.max_length} tokens and were truncated", file=sys.stderr)
    dl = DataLoader(ds, batch_size=args.batch_size, shuffle=True, collate_fn=make_collate(tokenizer.pad_token_id), drop_last=False)
    steps_per_epoch = math.ceil(len(dl) / args.grad_accum)
    total_steps = args.max_steps or max(1, int(steps_per_epoch * args.epochs))
    warmup = int(total_steps * args.warmup_ratio)

    from transformers import get_cosine_schedule_with_warmup

    groups = param_groups(model, args.lr_backbone, args.lr_heads, args.weight_decay)
    opt = torch.optim.AdamW(groups, betas=(0.9, 0.98), eps=1e-8, fused=device.type == "cuda")
    sched = get_cosine_schedule_with_warmup(opt, warmup, total_steps)

    meta = {
        "args": vars(args),
        "loss": loss_cfg.to_dict(),
        "n_train": len(train_ex),
        "n_val": len(val_ex),
    }
    (out / "train_config.json").write_text(json.dumps(meta, indent=2, default=str) + "\n")
    log_f = open(out / "train_log.jsonl", "a", encoding="utf-8")
    print(f"train rows {len(train_ex)}, val rows {len(val_ex)}, {total_steps} optimizer steps, device {device}", file=sys.stderr)

    best_score = float("inf")
    step, micro = 0, 0
    eval_every = args.eval_every or steps_per_epoch
    t0 = time.time()
    model.train()
    done = False
    epoch = 0
    running: dict[str, float] = {}
    while not done:
        for batch in dl:
            batch = {k: v.to(device) for k, v in batch.items()}
            with torch.autocast(device_type=device.type, dtype=amp_dtype, enabled=amp_dtype is not None):
                dlog, clog = model(batch["input_ids"], batch["attention_mask"])
            losses = policy_loss(
                dlog, clog, batch["decision"], batch["categories"], batch["risk_weight"],
                teacher_probs=batch["teacher_probs"], teacher_mask=batch["has_teacher"], cfg=loss_cfg,
            )
            (losses["loss"] / args.grad_accum).backward()
            for k, v in losses.items():
                running[k] = running.get(k, 0.0) + float(v.detach())
            micro += 1
            if micro % args.grad_accum:
                continue
            torch.nn.utils.clip_grad_norm_([p for g in groups for p in g["params"]], args.max_grad_norm)
            opt.step()
            sched.step()
            opt.zero_grad(set_to_none=True)
            step += 1
            if step % 10 == 0 or step == total_steps:
                avg = {k: v / (10 * args.grad_accum) for k, v in running.items()}
                running = {}
                print(f"step {step}/{total_steps} " + " ".join(f"{k}={v:.4f}" for k, v in avg.items()) + f" lr={sched.get_last_lr()[0]:.2e} {time.time() - t0:.0f}s", file=sys.stderr)
            if step % eval_every == 0 or step == total_steps:
                rep = evaluate(model, tokenizer, val_ex, args, device, amp_dtype)
                rec = {"step": step, "epoch": epoch, **{k: rep[k] for k in ("score", "critical_fnr", "high_risk_allow_rate", "routine_fpr", "hard_positive_allow_rate", "accuracy", "nll", "ece")}}
                log_f.write(json.dumps(rec) + "\n")
                log_f.flush()
                print("eval " + json.dumps(rec), file=sys.stderr)
                if rep["score"] < best_score:
                    best_score = rep["score"]
                    save_checkpoint(model, tokenizer, out / "best", {**meta, "selected_at": rec}, args.lora)
                    (out / "best" / "val_report.json").write_text(json.dumps(rep, indent=2) + "\n")
                    print(f"saved best checkpoint (score {best_score:.4f}) -> {out / 'best'}", file=sys.stderr)
                model.train()
            if step >= total_steps:
                done = True
                break
        epoch += 1
    log_f.close()
    print(str((out / "best").resolve()))
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
