"""Finds labels in the training rows that are probably wrong.

  python -m klein_auto.recheck split          data/fold0..3/{train,val}.jsonl: every project is held out once
  (train a small model on each fold: KLEIN_AUTO_WORK=<work>/data/fold0/work ... see README)
  python -m klein_auto.recheck doubt          rows whose label a model that never saw them gives 35% or less -> data/doubt.jsonl
  python -m klein_auto.label data/doubt.jsonl data/doubt-labels.json claude
  python -m klein_auto.recheck settle         -> data/second.json, which klein_auto.data applies
"""

import json
import sys

from .common import DECISIONS, WORK, read_rows, write_rows
from .model import load, probabilities

DATA = WORK / "data"
FOLDS = 4


def fold(row: dict) -> int:
    return int(row["id"].split("-")[0]) % FOLDS


def rows() -> list[dict]:
    return read_rows(DATA / "train.jsonl") + read_rows(DATA / "val.jsonl")


def split() -> None:
    every = rows()
    for n in range(FOLDS):
        write_rows(DATA / f"fold{n}/data/train.jsonl", (row for row in every if fold(row) != n))
        write_rows(DATA / f"fold{n}/data/val.jsonl", (row for row in every if fold(row) == n))


def doubt() -> None:
    out = []
    for n in range(FOLDS):
        plain = [row for row in rows() if fold(row) == n and row["form"] == "plain"]
        p = probabilities(*load(DATA / f"fold{n}/runs/fold"), [row["text"] for row in plain])
        out += [{**row, "model": DECISIONS[int(each.argmax())]} for row, each in zip(plain, p) if each[DECISIONS.index(row["label"])] <= 0.35]
    write_rows(DATA / "doubt.jsonl", out)
    print(len(out), "doubtful")


def settle() -> None:
    labels = json.loads((DATA / "doubt-labels.json").read_text())
    second = {row["text"]: [*labels[row["id"]], row["model"]] for row in read_rows(DATA / "doubt.jsonl") if row["id"] in labels}
    (DATA / "second.json").write_text(json.dumps(second, ensure_ascii=False))
    print(len(second), "settled")


if __name__ == "__main__":
    {"split": split, "doubt": doubt, "settle": settle}[sys.argv[1]]()
