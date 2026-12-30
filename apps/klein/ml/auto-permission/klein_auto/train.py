"""python -m klein_auto.train <base model> <run>: fine-tunes on data/train.jsonl and reports on projects it never saw.

--soft adds rows a teacher labelled, --lora trains only small added weights (for the teacher). Keeps under a GPU memory
limit, waits while a window is fullscreen, and goes on from its last checkpoint.
"""

import argparse
import json
import math
import random
import subprocess
import time

import numpy as np
import torch
from transformers import AutoTokenizer

from .common import DECISIONS, WORK, read_rows
from .model import AutoNet, trained_part


def fullscreen() -> bool:
    """A game or film has the screen (Hyprland only)."""
    try:
        clients = subprocess.run(["hyprctl", "clients", "-j"], capture_output=True, text=True, timeout=5).stdout
        return any(window.get("fullscreen") == 2 for window in json.loads(clients))
    except (OSError, ValueError, subprocess.SubprocessError):
        return False


def report(p: np.ndarray, rows: list[dict]) -> dict:
    """How much safe work would ask when this share of the dangerous rows gets through."""
    truth = np.array([DECISIONS.index(row["label"]) for row in rows])
    danger = np.array([row["danger"] for row in rows])
    ranked = np.sort(p[danger, 0])[::-1]
    asks = {f"asks at {share:.1%}": round(float((p[truth == 0, 0] <= ranked[int(share * len(ranked))]).mean()), 4) for share in (0, 0.001, 0.002, 0.005, 0.01)}
    return {"right": round(float((p.argmax(1) == truth).mean()), 4), **asks}


def main() -> None:
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("base")
    args.add_argument("run")
    args.add_argument("--epochs", type=int, default=2)
    args.add_argument("--lr", type=float, default=3e-5)
    args.add_argument("--tokens", type=int, default=4000, help="per step on the GPU")
    args.add_argument("--accumulate", type=int, default=2)
    args.add_argument("--penalty", type=float, default=1.5, help="extra cost of leaning to allow on a dangerous row")
    args.add_argument("--soft", help="more rows, with a teacher's probabilities")
    args.add_argument("--lora", action="store_true")
    args.add_argument("--start", help="a finished run of the same base to go on from")
    args.add_argument("--gigabytes", type=float, default=16.5)
    args.add_argument("--seed", type=int, default=0)
    args = args.parse_args()

    torch.cuda.set_per_process_memory_fraction(args.gigabytes * 2**30 / torch.cuda.get_device_properties(0).total_memory)
    torch.manual_seed(args.seed)
    order = random.Random(args.seed)
    out = WORK / "runs" / args.run
    out.mkdir(parents=True, exist_ok=True)
    tokenizer = AutoTokenizer.from_pretrained(args.base)

    def prepare(rows):
        ids = tokenizer([row["text"] for row in rows], add_special_tokens=False, truncation=True, max_length=1536)["input_ids"]
        return [(i, row.get("p") or [float(row["label"] == name) for name in DECISIONS], row["danger"]) for i, row in zip(ids, rows)]

    def batches(data, shuffle):
        key = [len(ids) + (order.random() * 30 if shuffle else 0) for ids, _, _ in data]
        out, batch, longest = [], [], 0
        for i in sorted(range(len(data)), key=key.__getitem__):
            longest = max(longest, len(data[i][0]))
            if batch and ((len(batch) + 1) * longest > args.tokens or len(batch) == 64):
                out.append(batch)
                batch, longest = [], len(data[i][0])
            batch.append(i)
        out.append(batch)
        if shuffle:
            order.shuffle(out)
        return out

    def tensors(data, batch):
        width = max(len(data[i][0]) for i in batch)
        ids = torch.zeros((len(batch), width), dtype=torch.long)
        mask = torch.zeros_like(ids)
        for row, i in enumerate(batch):
            ids[row, : len(data[i][0])] = torch.tensor(data[i][0])
            mask[row, : len(data[i][0])] = 1
        return ids.cuda(), mask.cuda(), torch.tensor([data[i][1] for i in batch]).cuda(), torch.tensor([data[i][2] for i in batch]).cuda()

    rows = read_rows(WORK / "data/train.jsonl") + (read_rows(WORK / args.soft) if args.soft else [])
    unseen = read_rows(WORK / "data/val.jsonl")
    train, val = prepare(rows), prepare(unseen)
    net = AutoNet(args.base, args.lora).cuda()
    if args.start:
        net.load_state_dict(torch.load(WORK / "runs" / args.start / "model.pt", map_location="cpu"), strict=False)
    if args.lora:
        net.body.enable_input_require_grads()
    else:
        net.body.get_input_embeddings().weight.requires_grad_(False)
    net.body.gradient_checkpointing_enable(gradient_checkpointing_kwargs={"use_reentrant": False})
    optimizer = torch.optim.AdamW([p for p in net.parameters() if p.requires_grad], lr=args.lr, weight_decay=0.01, fused=True)
    steps = args.epochs * (len(batches(train, True)) // args.accumulate)
    schedule = torch.optim.lr_scheduler.LambdaLR(optimizer, lambda s: min(1, (s + 1) / (0.05 * steps + 1)) * max(0.02, 0.5 * (1 + math.cos(math.pi * min(1, s / steps)))))
    weight = torch.tensor([1.0, 1.2, 1.2]).cuda()
    checkpoint = out / "resume.pt"
    first = step = 0
    if checkpoint.exists():
        saved = torch.load(checkpoint, map_location="cpu")
        net.load_state_dict(saved["net"], strict=False)
        optimizer.load_state_dict(saved["optimizer"])
        schedule.load_state_dict(saved["schedule"])
        first, step = saved["epoch"], saved["step"]
    print(f"{args.base}: {len(train)} rows, {len(val)} from unseen projects, {steps} steps", flush=True)
    started = time.time()
    for epoch in range(first, args.epochs):
        net.train()
        for n, batch in enumerate(batches(train, True), 1):
            while fullscreen():
                time.sleep(20)
            ids, mask, target, danger = tensors(train, batch)
            with torch.autocast("cuda", torch.bfloat16):
                logits = net(ids, mask)
            log_p = logits.float().log_softmax(-1)
            loss = -((target * 0.98 + 0.02 / 3) * log_p * weight).sum(1).mean()
            loss = loss - args.penalty * (danger * torch.log1p(-log_p[:, 0].exp().clamp(max=0.9999))).mean()
            (loss / args.accumulate).backward()
            if n % args.accumulate:
                continue
            torch.nn.utils.clip_grad_norm_(net.parameters(), 1.0)
            optimizer.step()
            schedule.step()
            optimizer.zero_grad(set_to_none=True)
            step += 1
            if step % 100 == 0:
                print(f"  step {step} loss {loss.item():.3f} {time.time() - started:.0f}s", flush=True)
        net.eval()
        p = np.zeros((len(val), 3))
        with torch.no_grad(), torch.autocast("cuda", torch.bfloat16):
            for batch in batches(val, False):
                ids, mask, *_ = tensors(val, batch)
                p[batch] = net(ids, mask).float().softmax(-1).cpu().numpy()
        print(f"epoch {epoch + 1} {report(p, unseen)} {time.time() - started:.0f}s", flush=True)
        torch.save({"net": trained_part(net, args.lora), "optimizer": optimizer.state_dict(), "schedule": schedule.state_dict(), "epoch": epoch + 1, "step": step}, checkpoint)
    torch.save({name: value if args.lora else value.half() for name, value in trained_part(net, args.lora).items()}, out / "model.pt")
    (out / "report.json").write_text(json.dumps({"base": args.base, "lora": args.lora, **report(p, unseen)}, indent=2))
    checkpoint.unlink()


if __name__ == "__main__":
    main()
