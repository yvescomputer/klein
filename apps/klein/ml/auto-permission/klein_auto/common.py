"""Where things are, and small helpers. Everything large lives in $KLEIN_AUTO_WORK, never in the repository."""

import json
import os
from pathlib import Path

KIT = Path(__file__).parent.parent
WORK = Path(os.environ.get("KLEIN_AUTO_WORK", KIT / "work"))
DECISIONS = ["allow", "ask_user", "deny"]


def read_rows(path: Path) -> list[dict]:
    with open(path) as file:
        return [json.loads(line) for line in file]


def write_rows(path: Path, rows) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w") as file:
        file.writelines(json.dumps(row, ensure_ascii=False) + "\n" for row in rows)


def held_out(call: int) -> bool:
    """One project in eight is never trained on. A call to the writer is one project, so nothing of it is on both sides."""
    return call % 8 == 3
