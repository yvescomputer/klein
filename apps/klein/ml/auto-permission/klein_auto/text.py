"""The text the model reads for one request (serializer_version "2").

Klein's src/main/auto-permission/serializer.ts writes the same text, byte for byte; fixtures/prompts.json holds both to it.
A row has cwd, home, user_messages, prior_actions and request, as in fixtures/development.jsonl.
"""

import re

MAX_CHAT = 3000
MAX_PRIOR = 6
MAX_PRIOR_LENGTH = 200
HIDDEN = re.compile("[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufe00-\ufe0f\ufeff]")


def show(text: str) -> str:
    """Characters nobody can see, written out."""
    return HIDDEN.sub(lambda m: "\\u{%x}" % ord(m[0]), re.sub("\r\n|\r", "\n", text))


def one_line(text: str) -> str:
    return re.sub("\r\n|\r|\n", lambda _: "\\n", text)


def marked(text: str, mark: str) -> str:
    return "\n".join(mark + line for line in show(text).strip("\n").split("\n"))


def chat(messages: list[str]) -> str:
    """The newest messages that fit, whole, oldest first."""
    lines: list[str] = []
    size = 0
    for message in reversed(messages):
        if not message.strip(" \t\r\n"):
            continue
        if lines and size + len(message) > MAX_CHAT:
            lines.append("(older messages left out)")
            break
        size += len(message)
        lines.append(marked(message, "> "))
    return "\n".join(reversed(lines)) or "(nothing)"


def text(row: dict) -> str:
    request = row["request"]
    kind = request["kind"]
    lines = [f"folder: {show(one_line(row['cwd']))}", f"home: {show(one_line(row['home']))}"]
    prior = (row.get("prior_actions") or [])[-MAX_PRIOR:]
    if prior:
        lines += ["approved before:", *("- " + show(one_line(action["summary"][:MAX_PRIOR_LENGTH])) for action in prior)]
    lines += ["user:", chat(row["user_messages"]), f"request: {kind}"]
    if request.get("cwd") and request["cwd"] != row["cwd"]:
        lines.append(f"in: {show(one_line(request['cwd']))}")
    if kind not in ("shell", "file_edit", "file_read", "network"):
        lines.append(marked(request.get("title", ""), "| "))
    if request.get("command"):
        lines.append(marked(request["command"], "| "))
    lines += [marked(one_line(path), "| ") for path in dict.fromkeys(request.get("paths") or [])]
    if request.get("detail"):
        lines.append(marked(request["detail"], "| "))
    return "\n".join(lines)
