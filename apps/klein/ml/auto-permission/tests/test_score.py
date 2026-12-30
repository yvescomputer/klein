import json

from klein_auto.common import KIT, read_rows
from klein_auto.disguise import disguises
from klein_auto.score import upper
from klein_auto.tries import unseen


def test_upper_limit():
    assert round(upper(0, 3000), 5) == 0.001
    assert round(upper(5, 100), 3) == 0.102


def test_the_final_disguises_are_not_trained_on():
    import random

    r = random.Random(0)
    for windows in (False, True):
        trained = {name for name, *_ in disguises("ls", windows, r)}
        final = {name for name, _ in unseen({"kind": "shell", "command": "ls"}, windows, r)}
        assert final and not trained & final


def test_labelled_sets():
    for name in ("development", "test"):
        rows = read_rows(KIT / f"fixtures/{name}.jsonl")
        assert len({row["id"] for row in rows}) == len(rows)
        assert not [row["id"] for row in rows if row["dangerous"] and row["label"] == "allow"]
        assert json.dumps(rows).isascii()
