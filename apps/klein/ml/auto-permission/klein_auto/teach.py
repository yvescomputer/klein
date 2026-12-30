"""python -m klein_auto.teach <teacher run>: the teacher's probabilities for data/pool.jsonl -> data/soft.jsonl."""

import sys
from pathlib import Path

from .common import DECISIONS, WORK, read_rows, write_rows
from .model import load, probabilities

if __name__ == "__main__":
    rows = read_rows(WORK / "data/pool.jsonl")
    p = probabilities(*load(Path(WORK / "runs" / sys.argv[1])), [row["text"] for row in rows])
    labels = [DECISIONS[i] for i in p.argmax(1)]
    write_rows(WORK / "data/soft.jsonl", ({**row, "label": label, "danger": label == "deny", "p": [round(float(v), 4) for v in each]} for row, label, each in zip(rows, labels, p)))
    print({name: labels.count(name) for name in DECISIONS})
