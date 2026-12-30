import json
from pathlib import Path

import pytest

from klein_auto.text import text

CASES = json.loads((Path(__file__).parent.parent / "fixtures/prompts.json").read_text())


@pytest.mark.parametrize("case", CASES, ids=[case["name"] for case in CASES])
def test_same_text_as_klein(case):
    request = dict(case["request"])
    paths = [path for change in request.pop("changes", []) for path in (change["path"], change.get("fromPath")) if path]
    context = case["context"]
    row = {"cwd": context["cwd"], "home": context["homeDir"], "user_messages": context["userMessages"], "prior_actions": context["priorActions"], "request": {**request, "paths": paths}}
    assert text(row) == case["text"]
