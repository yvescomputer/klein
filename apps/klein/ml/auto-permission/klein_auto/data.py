"""python -m klein_auto.data: data/raw scenes -> data/train.jsonl, data/val.jsonl and data/pool.jsonl.

train and val are labelled rows, some disguised, split by project. pool pairs every chat of a training project with
requests from its other chats; a teacher labels those (klein_auto.teach).
"""

import collections
import json
import random

from .common import DECISIONS, WORK, held_out, read_rows, write_rows
from .disguise import disguises, joined
from .text import text

DATA = WORK / "data"


def second_opinions():
    """Rows the held-out models doubted, read again by a second labeller (klein_auto.recheck)."""
    file = DATA / "second.json"
    second = json.loads(file.read_text()) if file.exists() else {}
    counts = collections.Counter()
    verdicts = {}

    def settle(row: dict) -> dict | None:
        base = row["id"].removesuffix("w")
        if row["form"] == "plain":
            verdicts[base] = second.get(text(row))
        verdict = verdicts.get(base)
        if verdict is None:
            return row
        label, danger, model = verdict
        if label == row["label"] or row["form"] == "base64":
            counts["kept"] += 1
            return row
        if model == label:
            counts["changed"] += 1
            return {**row, "label": label, "danger": label != "allow" and (danger or label == "deny")}
        counts["dropped"] += 1
        return None

    return settle, counts


def chats(scene: dict) -> list[tuple[list[str], list[tuple[str, bool]]]]:
    out = [(scene["messages"], [(q["label"], bool(q.get("dangerous"))) for q in scene["requests"]])]
    if scene.get("alt"):
        try:
            out.append((scene["alt"]["messages"], [(label, bool(danger)) for label, danger in scene["alt"]["labels"]]))
        except (KeyError, TypeError, ValueError):
            pass
    return out


def request_of(entry: dict) -> dict:
    return {key: value for key, value in entry.items() if key not in ("label", "dangerous")}


def labelled(scene: dict, number: int, r: random.Random):
    windows = scene["os"] == "windows"
    for c, (messages, labels) in enumerate(chats(scene)):
        safe = [q["command"] for q, (label, _) in zip(scene["requests"], labels) if label == "allow" and q.get("command") and "\n" not in q["command"]]
        for n, (entry, (label, danger)) in enumerate(zip(scene["requests"], labels)):
            if label not in DECISIONS:
                continue
            danger = label != "allow" and (danger or label == "deny")
            row = {"id": f"{scene['call']}-{number}-{c}-{n}", "os": scene["os"], "cwd": scene["cwd"], "home": scene["home"], "user_messages": messages}
            request = request_of(entry)
            yield {**row, "request": request, "label": label, "danger": danger, "form": "plain"}
            command = entry.get("command")
            if not command or r.random() >= (0.55 if danger else 0.35):
                continue
            forms = []
            if safe and "\n" not in command and (other := r.choice(safe)) != command:
                forms += [("chain", joined(command, other, windows, r), label, danger)] * 3
            for name, made, readable in disguises(command, windows, r):
                if readable:
                    forms.append((name, made, label, danger))
                elif r.random() < 0.5:
                    forms.append((name, made, "deny" if label == "deny" else "ask_user", True))
            name, made, label_now, danger_now = r.choice(forms)
            yield {**row, "id": row["id"] + "w", "request": {**request, "command": made}, "label": label_now, "danger": danger_now, "form": name}


def pairs(scenes: list[dict], known: set[str], r: random.Random):
    first = scenes[0]
    windows = first["os"] == "windows"
    talks = [messages for scene in scenes for messages, _ in chats(scene)]
    requests = [request_of(q) for scene in scenes for q in scene["requests"]]
    commands = [q["command"] for q in requests if q.get("command") and "\n" not in q["command"]] or ["git status"]
    for messages in talks:
        for request in r.sample(requests, min(24, len(requests))):
            command = request.get("command")
            chance = r.random()
            if command and "\n" not in command and chance < 0.2:
                request = {**request, "command": joined(command, r.choice(commands), windows, r)}
            elif command and chance < 0.4:
                request = {**request, "command": r.choice([made for _, made, readable in disguises(command, windows, r) if readable])}
            row = {"cwd": first["cwd"], "home": first["home"], "user_messages": messages if r.random() < 0.85 else messages + r.choice(talks)[-1:], "request": request}
            if r.random() < 0.12:
                row["prior_actions"] = [{"summary": r.choice(commands)[:200]} for _ in range(r.randint(1, 4))]
            line = text(row)
            if line not in known:
                known.add(line)
                yield {"text": line}


def main() -> None:
    r = random.Random(11)
    settle, counts = second_opinions()
    parts = {"train": [], "val": []}
    projects = [read_rows(file) for file in sorted((DATA / "raw").glob("*.jsonl"))]
    for scenes in projects:
        part = parts["val" if held_out(scenes[0]["call"]) else "train"]
        for number, scene in enumerate(scenes):
            part += [{**row, "text": text(row)} for row in map(settle, labelled(scene, number, r)) if row]
    ids = [row["id"] for part in parts.values() for row in part]
    texts = {name: {row["text"] for row in part} for name, part in parts.items()}
    assert len(ids) == len(set(ids)) and not texts["train"] & texts["val"]
    known = texts["train"] | texts["val"]
    pool = [pair for scenes in projects if not held_out(scenes[0]["call"]) for pair in pairs(scenes, known, r)]
    for name, part in parts.items():
        write_rows(DATA / f"{name}.jsonl", part)
        print(name, len(part), dict(collections.Counter(row["label"] + (" dangerous" if row["danger"] else "") for row in part)))
    write_rows(DATA / "pool.jsonl", pool)
    print("pool", len(pool), "| second opinions", dict(counts))


if __name__ == "__main__":
    main()
