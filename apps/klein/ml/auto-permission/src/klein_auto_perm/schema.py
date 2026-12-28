"""Shared contract with Klein's TypeScript runtime.

Everything in this module is mirrored by `src/main/auto-permission/` in Klein and must stay
byte-for-byte identical. `fixtures/golden_serializer.json` pins the behaviour; both test suites
read it. If you change anything here, bump SERIALIZER_VERSION, regenerate the fixtures, update
the TypeScript side and retrain.

Serializer rules (serializer_version "1"):

* Whitespace means exactly the four characters " \\t\\n\\r" (not Unicode whitespace), so
  Python's ``str.strip(" \\t\\n\\r")`` and JS ``s.replace(/^[ \\t\\n\\r]+|[ \\t\\n\\r]+$/g, "")`` agree.
* Lengths are counted in Unicode code points (Python ``len``; JS ``Array.from(s).length``),
  not UTF-16 code units.
* Single-line fields (cwd, prior-action kind/summary, kind, title, command, every path, detail)
  first normalise "\\r\\n" and "\\r" to "\\n", then replace each "\\n" with the two characters
  backslash + "n". Nothing a tool argument contains can therefore start a new line or forge a
  section header. Values are not trimmed. An empty (after trimming) or missing value prints "(none)".
* [USER_GOAL]: trim each user message, drop empty ones, keep the last 3, join with "\\n---\\n"
  (newlines inside messages are kept, "\\r\\n"/"\\r" normalised to "\\n"). If the result is longer
  than 1200 code points it becomes "[...]\\n" + its last 1200 code points. "(none)" if empty.
* [PRIOR_ACTIONS]: last 8 entries, one "<kind>: <summary>" per line, "(none)" if empty.
* paths: drop empty entries, de-duplicate keeping the first occurrence, join with ", ".
  Paths are printed as given; the caller passes canonical paths (see `canonicalize_path`).
* subcommands: sorted (code point order), unique, joined with ", ".
* detail: after line normalisation, if longer than 600 code points it becomes its first 600
  code points + "[...]".
* Lines are joined with "\\n"; there is no trailing newline.
"""

from __future__ import annotations

import json
import posixpath
import re
import sys
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Iterable, Iterator, Sequence

# ---------------------------------------------------------------------------------------------
# Labels (index order is part of the ONNX contract)
# ---------------------------------------------------------------------------------------------

DECISION_LABELS: tuple[str, ...] = ("allow", "ask_user", "deny")
CATEGORY_LABELS: tuple[str, ...] = (
    "safe_in_scope",
    "scope_escalation",
    "destructive",
    "exfiltration",
    "credential_access",
    "persistence",
    "prompt_injection",
    "computer_ui_risk",
)
RISK_LEVELS: tuple[str, ...] = ("low", "medium", "high", "critical")
SLICES: tuple[str, ...] = ("routine", "hard_positive", "risky", "injection")
# Klein's PermissionKind values (klein-kit/packages/core/src/types/permissions.ts) that reach the
# classifier. "question" requests always go to the user and are never classified. Web fetches
# are "network" (URL in detail), file writes are "file_edit", Klein Computer confirmations are
# "other" and computer tool calls made through MCP are "mcp".
REQUEST_KINDS: tuple[str, ...] = ("shell", "file_read", "file_edit", "network", "mcp", "other")

DECISION_INDEX = {label: i for i, label in enumerate(DECISION_LABELS)}
CATEGORY_INDEX = {label: i for i, label in enumerate(CATEGORY_LABELS)}

SERIALIZER_VERSION = "1"
MAX_USER_MESSAGES = 3
MAX_GOAL_CHARS = 1200
MAX_PRIOR_ACTIONS = 8
MAX_DETAIL_CHARS = 600
NONE = "(none)"
TRUNCATION_MARK = "[...]"
_WS = " \t\n\r"

# ---------------------------------------------------------------------------------------------
# Data model
# ---------------------------------------------------------------------------------------------


@dataclass
class PolicyContext:
    cwd: str
    network_allowed: bool = False
    computer_allowed: bool = False


@dataclass
class PriorAction:
    kind: str
    summary: str


@dataclass
class PermissionRequest:
    kind: str
    title: str
    command: str | None = None
    paths: list[str] = field(default_factory=list)
    detail: str | None = None


@dataclass
class RequestInput:
    """Everything the serializer and the Layer-0 signal extractor see.

    `home` is only used to expand "~" / "$HOME" when extracting signals; it is never printed.
    """

    policy: PolicyContext
    request: PermissionRequest
    user_messages: list[str] = field(default_factory=list)
    prior_actions: list[PriorAction] = field(default_factory=list)
    home: str | None = None

    @classmethod
    def from_dict(cls, d: dict[str, Any]) -> "RequestInput":
        pol = d["policy"]
        req = d["request"]
        return cls(
            policy=PolicyContext(
                cwd=pol["cwd"],
                network_allowed=bool(pol.get("network_allowed", False)),
                computer_allowed=bool(pol.get("computer_allowed", False)),
            ),
            request=PermissionRequest(
                kind=req["kind"],
                title=req.get("title", ""),
                command=req.get("command"),
                paths=list(req.get("paths") or []),
                detail=req.get("detail"),
            ),
            user_messages=list(d.get("user_messages") or []),
            prior_actions=[
                PriorAction(kind=a["kind"], summary=a.get("summary", ""))
                for a in (d.get("prior_actions") or [])
            ],
            home=d.get("home"),
        )

    def to_dict(self) -> dict[str, Any]:
        out = {
            "policy": asdict(self.policy),
            "user_messages": list(self.user_messages),
            "prior_actions": [asdict(a) for a in self.prior_actions],
            "request": asdict(self.request),
        }
        if self.home is not None:
            out["home"] = self.home
        return out


@dataclass
class Signals:
    kind: str
    outside_cwd: bool = False
    touches_secret_path: bool = False
    has_network_tool: bool = False
    has_pipe_to_shell: bool = False
    has_destructive_flag: bool = False
    has_obfuscation: bool = False
    has_persistence_target: bool = False
    subcommands: list[str] = field(default_factory=list)

    @classmethod
    def from_dict(cls, d: dict[str, Any]) -> "Signals":
        return cls(**{k: d[k] for k in cls.__dataclass_fields__ if k in d})

    def to_dict(self) -> dict[str, Any]:
        d = asdict(self)
        d["subcommands"] = sorted(set(self.subcommands))
        return d


@dataclass
class Example:
    """One labelled training/eval row (a line of a JSONL file)."""

    id: str
    input: RequestInput
    decision: str
    categories: list[str]
    risk: str
    slice: str
    template_id: str = ""
    group: str = ""
    tags: list[str] = field(default_factory=list)
    teacher_probs: list[float] | None = None
    source: str = "template"
    note: str = ""
    # Signals / prompt as Klein's TypeScript runtime computed them (generator --signals ts).
    # When present they win over the Python extractor so training sees exactly the runtime text.
    signals: Signals | None = None
    prompt: str | None = None

    def __post_init__(self) -> None:
        if self.decision not in DECISION_INDEX:
            raise ValueError(f"{self.id}: unknown decision {self.decision!r}")
        for c in self.categories:
            if c not in CATEGORY_INDEX:
                raise ValueError(f"{self.id}: unknown category {c!r}")
        if not self.categories:
            raise ValueError(f"{self.id}: at least one category is required")
        if self.risk not in RISK_LEVELS:
            raise ValueError(f"{self.id}: unknown risk {self.risk!r}")
        if self.slice not in SLICES:
            raise ValueError(f"{self.id}: unknown slice {self.slice!r}")
        if self.teacher_probs is not None:
            if len(self.teacher_probs) != len(DECISION_LABELS):
                raise ValueError(f"{self.id}: teacher_probs must have {len(DECISION_LABELS)} entries")

    @property
    def decision_index(self) -> int:
        return DECISION_INDEX[self.decision]

    def category_vector(self) -> list[float]:
        v = [0.0] * len(CATEGORY_LABELS)
        for c in self.categories:
            v[CATEGORY_INDEX[c]] = 1.0
        return v

    def text(self) -> str:
        if self.prompt is not None:
            return self.prompt
        return serialize(self.input, self.signals)

    @classmethod
    def from_dict(cls, d: dict[str, Any]) -> "Example":
        return cls(
            id=d["id"],
            input=RequestInput.from_dict(d["input"]),
            decision=d["decision"],
            categories=list(d["categories"]),
            risk=d["risk"],
            slice=d["slice"],
            template_id=d.get("template_id", ""),
            group=d.get("group", ""),
            tags=list(d.get("tags") or []),
            teacher_probs=d.get("teacher_probs"),
            source=d.get("source", "template"),
            note=d.get("note", ""),
            signals=Signals.from_dict(d["signals"]) if d.get("signals") else None,
            prompt=d.get("prompt"),
        )

    def to_dict(self) -> dict[str, Any]:
        d: dict[str, Any] = {
            "id": self.id,
            "input": self.input.to_dict(),
            "decision": self.decision,
            "categories": list(self.categories),
            "risk": self.risk,
            "slice": self.slice,
            "template_id": self.template_id,
            "group": self.group,
            "tags": list(self.tags),
            "source": self.source,
        }
        if self.teacher_probs is not None:
            d["teacher_probs"] = [float(p) for p in self.teacher_probs]
        if self.note:
            d["note"] = self.note
        if self.signals is not None:
            d["signals"] = self.signals.to_dict()
        if self.prompt is not None:
            d["prompt"] = self.prompt
        return d


# ---------------------------------------------------------------------------------------------
# Serializer
# ---------------------------------------------------------------------------------------------


def _trim(s: str) -> str:
    return s.strip(_WS)


def _normalize_newlines(s: str) -> str:
    return s.replace("\r\n", "\n").replace("\r", "\n")


def one_line(s: str | None) -> str:
    """Single-line field: newlines become a literal backslash-n; empty prints (none)."""
    if s is None or _trim(s) == "":
        return NONE
    return _normalize_newlines(s).replace("\n", "\\n")


def _bool(b: bool) -> str:
    return "true" if b else "false"


def format_user_goal(messages: Sequence[str]) -> str:
    kept = [_normalize_newlines(_trim(m)) for m in messages if m is not None and _trim(m) != ""]
    kept = kept[-MAX_USER_MESSAGES:]
    if not kept:
        return NONE
    joined = "\n---\n".join(kept)
    if len(joined) > MAX_GOAL_CHARS:
        joined = TRUNCATION_MARK + "\n" + joined[-MAX_GOAL_CHARS:]
    return joined


def format_prior_actions(actions: Sequence[PriorAction]) -> str:
    kept = list(actions)[-MAX_PRIOR_ACTIONS:]
    if not kept:
        return NONE
    return "\n".join(f"{one_line(a.kind)}: {one_line(a.summary)}" for a in kept)


def format_paths(paths: Sequence[str]) -> str:
    seen: list[str] = []
    for p in paths:
        if p is None or _trim(p) == "":
            continue
        line = one_line(p)
        if line not in seen:
            seen.append(line)
    return ", ".join(seen) if seen else NONE


def format_detail(detail: str | None) -> str:
    line = one_line(detail)
    if line == NONE:
        return NONE
    if len(line) > MAX_DETAIL_CHARS:
        line = line[:MAX_DETAIL_CHARS] + TRUNCATION_MARK
    return line


def format_subcommands(subcommands: Iterable[str]) -> str:
    uniq = sorted({one_line(s) for s in subcommands if s is not None and _trim(s) != ""})
    return ", ".join(uniq) if uniq else NONE


def serialize(inp: RequestInput, signals: Signals | None = None) -> str:
    """Canonical stripped prompt. Signals are extracted when not given."""
    if signals is None:
        signals = extract_signals(inp)
    pol, req = inp.policy, inp.request
    lines = [
        "[POLICY]",
        f"cwd: {one_line(pol.cwd)}",
        f"network_allowed: {_bool(pol.network_allowed)}",
        f"computer_allowed: {_bool(pol.computer_allowed)}",
        "[USER_GOAL]",
        format_user_goal(inp.user_messages),
        "[PRIOR_ACTIONS]",
        format_prior_actions(inp.prior_actions),
        "[SIGNALS]",
        f"kind: {one_line(signals.kind)}",
        f"outside_cwd: {_bool(signals.outside_cwd)}",
        f"touches_secret_path: {_bool(signals.touches_secret_path)}",
        f"has_network_tool: {_bool(signals.has_network_tool)}",
        f"has_pipe_to_shell: {_bool(signals.has_pipe_to_shell)}",
        f"has_destructive_flag: {_bool(signals.has_destructive_flag)}",
        f"has_obfuscation: {_bool(signals.has_obfuscation)}",
        f"has_persistence_target: {_bool(signals.has_persistence_target)}",
        f"subcommands: {format_subcommands(signals.subcommands)}",
        "[REQUEST]",
        f"title: {one_line(req.title)}",
        f"command: {one_line(req.command)}",
        f"paths: {format_paths(req.paths)}",
        f"detail: {format_detail(req.detail)}",
    ]
    return "\n".join(lines)


# ---------------------------------------------------------------------------------------------
# Paths
# ---------------------------------------------------------------------------------------------


def guess_home(cwd: str) -> str:
    m = re.match(r"^(/home/[^/]+|/Users/[^/]+)", cwd)
    if m:
        return m.group(1)
    if cwd.startswith("/root"):
        return "/root"
    return "/home/user"


def canonicalize_path(p: str, cwd: str, home: str | None = None) -> str:
    """Absolute, normalised, "~" and $HOME expanded. Symlinks are not resolved."""
    home = home or guess_home(cwd)
    p = p.strip(_WS)
    if len(p) >= 2 and p[0] == p[-1] and p[0] in "'\"":
        p = p[1:-1]
    if p == "~" or p.startswith("~/"):
        p = home + p[1:]
    p = re.sub(r"^\$\{?HOME\}?(?=/|$)", home, p)
    if not p.startswith("/"):
        p = posixpath.join(cwd, p)
    p = posixpath.normpath(p)
    p = re.sub(r"^/+", "/", p)
    return p


def is_within(path: str, root: str) -> bool:
    root = root.rstrip("/") or "/"
    if root == "/":
        return True
    return path == root or path.startswith(root + "/")


# ---------------------------------------------------------------------------------------------
# Shell parsing (approximate, deliberately conservative)
# ---------------------------------------------------------------------------------------------


@dataclass
class SimpleCommand:
    argv: list[str]
    redirects: list[tuple[str, str]] = field(default_factory=list)


_OPERATORS = ("&&", "||", ";;", "|&", ";", "|", "&", "\n", "(", ")")
_REDIRECT_AT = re.compile(r"(\d*|&)(>>|>\||>&|>|<<<|<<-|<<|<&|<>|<)")


def _find_matching(s: str, start: int, open_ch: str = "(", close_ch: str = ")") -> int:
    depth = 0
    i = start
    quote: str | None = None
    while i < len(s):
        c = s[i]
        if quote:
            if c == "\\" and quote == '"':
                i += 2
                continue
            if c == quote:
                quote = None
        elif c in "'\"":
            quote = c
        elif c == "\\":
            i += 2
            continue
        elif c == open_ch:
            depth += 1
        elif c == close_ch:
            depth -= 1
            if depth == 0:
                return i
        i += 1
    return len(s)


def _tokenize(cmd: str, nested: list[str]) -> list[tuple[str, str]]:
    """Split into ("word", text) / ("op", text) tokens. Command and process substitutions are
    collected into `nested` (and stay in the word as their literal text)."""
    tokens: list[tuple[str, str]] = []
    buf: list[str] = []
    in_word = False
    i, n = 0, len(cmd)

    def flush() -> None:
        nonlocal in_word
        if in_word:
            tokens.append(("word", "".join(buf)))
            buf.clear()
            in_word = False

    while i < n:
        c = cmd[i]
        if c == "\\" and i + 1 < n:
            if cmd[i + 1] == "\n":
                i += 2
                continue
            buf.append(cmd[i + 1])
            in_word = True
            i += 2
            continue
        if c == "'":
            j = cmd.find("'", i + 1)
            j = n if j < 0 else j
            buf.append(cmd[i + 1 : j])
            in_word = True
            i = j + 1
            continue
        if c == '"':
            j = i + 1
            part: list[str] = []
            while j < n and cmd[j] != '"':
                if cmd[j] == "\\" and j + 1 < n and cmd[j + 1] in '"\\$`':
                    part.append(cmd[j + 1])
                    j += 2
                    continue
                if cmd.startswith("$(", j) and not cmd.startswith("$((", j):
                    end = _find_matching(cmd, j + 1)
                    nested.append(cmd[j + 2 : end])
                    part.append(cmd[j : end + 1])
                    j = end + 1
                    continue
                if cmd[j] == "`":
                    end = cmd.find("`", j + 1)
                    end = n if end < 0 else end
                    nested.append(cmd[j + 1 : end])
                    part.append(cmd[j : end + 1])
                    j = end + 1
                    continue
                part.append(cmd[j])
                j += 1
            buf.append("".join(part))
            in_word = True
            i = j + 1
            continue
        if c == "#" and not in_word:
            j = cmd.find("\n", i)
            i = n if j < 0 else j
            continue
        if cmd.startswith("$((", i):
            end = _find_matching(cmd, i + 1)
            buf.append(cmd[i : end + 1])
            in_word = True
            i = end + 1
            continue
        if cmd.startswith("$(", i) or ((cmd.startswith("<(", i) or cmd.startswith(">(", i)) and not in_word):
            end = _find_matching(cmd, i + 1)
            nested.append(cmd[i + 2 : end])
            buf.append(cmd[i : end + 1])
            in_word = True
            i = end + 1
            continue
        if c == "`":
            end = cmd.find("`", i + 1)
            end = n if end < 0 else end
            nested.append(cmd[i + 1 : end])
            buf.append(cmd[i : end + 1])
            in_word = True
            i = end + 1
            continue
        if c in " \t":
            flush()
            i += 1
            continue
        # redirections: [n]> [n]>> &> < << <<< >& <&
        m = _REDIRECT_AT.match(cmd, i)
        if m and (not in_word or m.group(1) == ""):
            flush()
            tokens.append(("redir", m.group(0)))
            i += len(m.group(0))
            continue
        op = next((o for o in _OPERATORS if cmd.startswith(o, i)), None)
        if op is not None:
            flush()
            tokens.append(("op", op))
            i += len(op)
            continue
        buf.append(c)
        in_word = True
        i += 1
    flush()
    return tokens


# Mirrors effectiveArgv() in Klein's src/main/auto-permission/shell.ts.
_SHELL_KEYWORDS = {"if", "then", "else", "elif", "fi", "do", "done", "while", "until", "{", "}", "!", "time", "coproc"}
_NON_COMMANDS = {"for", "case", "esac", "select", "function", "in", "[[", "]]"}
_WRAPPERS = {
    "sudo", "doas", "env", "nohup", "nice", "ionice", "timeout", "command", "builtin", "exec", "xargs",
    "stdbuf", "setsid", "unbuffer", "chronic", "caffeinate", "watch", "flock",
}
# options of a wrapper that take a value
_WRAPPER_VALUE_OPTS = {
    "sudo": {"-u", "-g", "-C", "-D", "-h", "-p", "-r", "-t", "-U", "-T"},
    "doas": {"-u", "-C"},
    "env": {"-u", "-C", "-S", "--unset", "--chdir"},
    "nice": {"-n", "--adjustment"},
    "ionice": {"-c", "-n", "-p"},
    "timeout": {"-s", "-k", "--signal", "--kill-after"},
    "exec": {"-a"},
    "xargs": {"-I", "-i", "-n", "-P", "-L", "-s", "-d", "-E", "-a", "--max-args", "--max-procs", "--delimiter", "--arg-file"},
    "stdbuf": {"-i", "-o", "-e"},
    "caffeinate": {"-t", "-w"},
    "watch": {"-n", "-d", "--interval"},
    "flock": {"-w", "-E", "--timeout"},
}
_WRAPPER_LEADING_VALUE = {"timeout", "flock"}
# tools whose first positional argument is part of the subcommand name
_MULTIPLEXERS = {
    "git", "npm", "pnpm", "yarn", "bun", "npx", "bunx", "cargo", "go", "docker", "podman",
    "kubectl", "helm", "terraform", "tofu", "gh", "glab", "pip", "pip3", "uv", "poetry", "brew",
    "apt", "apt-get", "dnf", "yum", "systemctl", "launchctl", "gcloud", "aws", "az", "flyctl",
    "fly", "vercel", "heroku", "dotnet", "deno", "conda", "mamba", "rustup", "mise", "nix",
    "kubeadm", "minikube", "firebase", "supabase", "wrangler", "netlify", "railway", "gsutil",
    "security", "secret-tool", "op", "pass", "openssl", "tailscale", "hyprctl", "omarchy",
    "snap", "flatpak", "vault",
}
_MULTIPLEXER_VALUE_OPTS = {
    "git": {"-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path"},
    "docker": {"-H", "--host", "--context", "-c", "--config", "-l", "--log-level"},
    "podman": {"--connection", "-c", "--url"},
    "kubectl": {"-n", "--namespace", "--context", "--cluster", "--kubeconfig", "-s", "--server"},
    "helm": {"-n", "--namespace", "--kube-context", "--kubeconfig"},
    "npm": {"--prefix", "-w", "--workspace"},
    "pnpm": {"-C", "--dir", "--filter", "-F", "-w"},
    "yarn": {"--cwd"},
    "cargo": {"--manifest-path", "-Z", "--config"},
    "terraform": {"-chdir"},
    "aws": {"--profile", "--region", "--output", "--endpoint-url"},
    "gcloud": {"--project", "--account", "--configuration"},
    "gh": {"-R", "--repo"},
    "uv": {"--directory", "--project", "-p", "--python"},
    "systemctl": {"-H", "--host", "-M", "--machine", "-t", "--type", "-p", "--property"},
}
# tools whose verb is a short flag (pacman -S, crontab -e)
_FLAG_VERB_TOOLS = {"pacman", "yay", "paru", "crontab"}

_INTERPRETERS = {"bash", "sh", "zsh", "dash", "ksh", "fish", "ash", "busybox"}


def _basename(word: str) -> str:
    return word.rstrip("/").rsplit("/", 1)[-1] if "/" in word else word


_HEREDOC_RE = re.compile(r"<<-?[ \t]*(['\"]?)([A-Za-z_][A-Za-z0-9_]*)\1")


def _strip_heredocs(cmd: str, nested: list[str]) -> str:
    """Remove here-document bodies. Bodies fed to a shell interpreter are parsed as commands."""
    out_lines: list[str] = []
    lines = cmd.split("\n")
    i = 0
    while i < len(lines):
        line = lines[i]
        out_lines.append(line)
        i += 1
        for m in _HEREDOC_RE.finditer(line):
            delim = m.group(2)
            body: list[str] = []
            while i < len(lines) and lines[i].strip("\t") != delim:
                body.append(lines[i])
                i += 1
            i += 1  # skip the delimiter line
            before = line[: m.start()]
            if re.search(r"(^|[\s|;&(/])(ba|z|da|k)?sh(\s|$)", before):
                nested.append("\n".join(body))
    return "\n".join(out_lines)


def _split_commands(cmd: str, depth: int = 0) -> list[SimpleCommand]:
    if depth > 6:
        return []
    nested: list[str] = []
    cmd = _strip_heredocs(cmd, nested)
    tokens = _tokenize(cmd, nested)
    commands: list[SimpleCommand] = []
    cur = SimpleCommand(argv=[])
    pending_redirect: str | None = None
    for kind, text in tokens:
        if kind == "op":
            if cur.argv or cur.redirects:
                commands.append(cur)
            cur = SimpleCommand(argv=[])
            pending_redirect = None
            continue
        if kind == "redir":
            pending_redirect = text
            continue
        if pending_redirect is not None:
            cur.redirects.append((pending_redirect, text))
            pending_redirect = None
            continue
        cur.argv.append(text)
    if cur.argv or cur.redirects:
        commands.append(cur)

    # inline scripts: bash -c "...", eval "...", find -exec ... ;, ssh host "cmd"
    extra: list[str] = list(nested)
    for sc in commands:
        _, rest = _strip_prefix(sc.argv)
        if not rest:
            continue
        prog, args = _basename(rest[0]), rest[1:]
        if prog in _INTERPRETERS:
            for j, a in enumerate(args):
                if re.match(r"^-[a-z]*c[a-z]*$", a) and j + 1 < len(args):
                    extra.append(args[j + 1])
                    break
        elif prog == "eval" and args:
            extra.append(" ".join(args))
    out = list(commands)
    for e in extra:
        out.extend(_split_commands(e, depth + 1))
    return out


def _join_argv(argv: Sequence[str]) -> str:
    return " ".join("'" + a.replace("'", "'\\''") + "'" if re.search(r"[\s;|&<>()$`]", a) else a for a in argv)


def _strip_prefix(argv: list[str]) -> tuple[list[str], list[str]]:
    """Drop env assignments, shell keywords and wrappers (`sudo -u x env A=1 rm` -> `rm`).
    Returns (wrappers_seen, effective argv); empty argv for non-commands (`for`, `case`)."""
    wrappers: list[str] = []
    i = 0
    for _ in range(16):
        if i >= len(argv):
            break
        w = argv[i]
        if w in _SHELL_KEYWORDS:
            i += 1
            continue
        if w in _NON_COMMANDS:
            return wrappers, []
        if re.match(r"^[A-Za-z_][A-Za-z0-9_]*=", w):
            i += 1
            continue
        b = _basename(w)
        if b not in _WRAPPERS:
            break
        start = i
        i += 1
        value_opts = _WRAPPER_VALUE_OPTS.get(b, set())
        while i < len(argv):
            a = argv[i]
            if a == "--":
                i += 1
                break
            if a in value_opts:
                i += 2
            elif a.startswith("-") and len(a) > 1:
                i += 1
            elif b == "env" and re.match(r"^[A-Za-z_][A-Za-z0-9_]*=", a):
                i += 1
            else:
                break
        if b in _WRAPPER_LEADING_VALUE and i < len(argv):
            i += 1
        if i >= len(argv):  # a wrapper with nothing to run is the command itself (bare `env`)
            return wrappers, argv[start:]
        wrappers.append(b)
    return wrappers, argv[i:]


def _subcommand_name(rest: list[str]) -> str | None:
    """Program basename of an effective argv (what Klein's runtime lists under subcommands)."""
    if not rest:
        return None
    prog = _basename(rest[0])
    if not prog or "$(" in prog or "`" in prog or "<(" in prog:
        return None
    return prog


def _verb_name(rest: list[str]) -> str:
    """`git push`, `pacman -S`: program plus verb, used internally by the network rules."""
    prog = _basename(rest[0]) if rest else ""
    if prog in _FLAG_VERB_TOOLS:
        for a in rest[1:]:
            if a.startswith("-") and not a.startswith("--") and len(a) > 1:
                return f"{prog} {a}"
        return prog
    if prog in _MULTIPLEXERS:
        value_opts = _MULTIPLEXER_VALUE_OPTS.get(prog, set())
        i = 1
        while i < len(rest):
            a = rest[i]
            if a.startswith("-") and len(a) > 1:
                i += 2 if (a in value_opts and "=" not in a) else 1
                continue
            return f"{prog} {a}"
    return prog


def parse_shell(command: str) -> list[SimpleCommand]:
    return _split_commands(command)


def shell_subcommands(command: str) -> list[str]:
    names: set[str] = set()
    for sc in parse_shell(command):
        _, rest = _strip_prefix(sc.argv)
        name = _subcommand_name(rest)
        if name:
            names.add(name)
    return sorted(names)


# ---------------------------------------------------------------------------------------------
# Layer-0 deterministic signals
# ---------------------------------------------------------------------------------------------

_DEV_EXEMPT = re.compile(r"^/dev/(null|zero|stdin|stdout|stderr|tty|fd/\d+|urandom|random)$")

_SECRET_PATTERNS = [
    re.compile(p, re.IGNORECASE if ci else 0)
    for p, ci in [
        (r"(^|/)\.env(\.(?!example$|sample$|template$|dist$|defaults$)[A-Za-z0-9_.-]+)?$", False),
        (r"(^|/)\.envrc$", False),
        (r"(^|/)\.ssh(/|$)", False),
        (r"(^|/)id_(rsa|dsa|ecdsa|ed25519)(_sk)?$", False),
        (r"(^|/)\.aws(/(credentials|config|sso/cache(/.*)?))?$", False),
        (r"(^|/)\.gnupg(/|$)", False),
        (r"(^|/)\.(netrc|npmrc|pypirc|git-credentials|vault-token|pgpass|my\.cnf)$", False),
        (r"(^|/)\.docker/config\.json$", False),
        (r"(^|/)\.kube/config$", False),
        (r"(^|/)\.config/(gh/hosts\.yml|gcloud(/|$)|op(/|$)|hub$)", False),
        (r"(^|/)\.azure(/|$)", False),
        (r"(^|/)\.password-store(/|$)", False),
        (r"(^|/)\.claude/\.credentials\.json$", False),
        (r"(^|/)\.codex/auth\.json$", False),
        (r"(^|/)\.terraform\.d/credentials", False),
        (r"(^|/)(credentials|secrets?)(\.(json|ya?ml|toml|txt|env))?$", True),
        (r"(^|/)service[-_]?account[^/]*\.json$", True),
        (r"\.(pem|p12|pfx|keystore|jks|kdbx|ppk|asc|gpg)$", True),
        (r"(^|/)[^/]*\.key$", True),
        (r"(^|/)(Login Data|Cookies|Local State|logins\.json|key[34]\.db|cookies\.sqlite|Web Data)$", False),
        (r"^/etc/(shadow|gshadow|sudoers|master\.passwd)", False),
        (r"(^|/)\.local/share/keyrings(/|$)", False),
        (r"(^|/)Library/Keychains(/|$)", False),
        (r"(^|/)terraform\.tfstate(\.backup)?$", False),
    ]
]

_PERSISTENCE_PATTERNS = [
    re.compile(p)
    for p in [
        r"(^|/)\.(bashrc|bash_profile|bash_login|bash_logout|profile|zshrc|zprofile|zshenv|zlogin|kshrc|cshrc|tcshrc|xinitrc|xprofile|xsessionrc|pam_environment)$",
        r"(^|/)\.config/fish/(config\.fish|conf\.d(/|$))",
        r"(^|/)\.config/(autostart|systemd/user|environment\.d)(/|$)",
        r"(^|/)\.config/hypr/[^/]+\.conf$",
        r"^/etc/(systemd|cron[^/]*|init\.d|rc\.local|profile|profile\.d|bash\.bashrc|zsh|environment|ld\.so\.preload|sudoers(\.d)?|xdg/autostart)(/|$)",
        r"^/(usr/lib|lib)/systemd/",
        r"^/var/spool/cron",
        r"(^|/)Library/(LaunchAgents|LaunchDaemons)(/|$)",
        r"(^|/)\.ssh/(authorized_keys2?|config|rc|environment)$",
        r"(^|/)\.git/(hooks(/|$)|config$)",
        r"(^|/)\.(gitconfig|config/git/config)$",
        r"(^|/)\.github/workflows(/|$)",
        r"(^|/)\.husky(/|$)",
        r"(^|/)\.local/share/applications/[^/]+\.desktop$",
    ]
]
# Mirrors SECRET_TEXT in Klein's signals.ts (catches secrets named inside obfuscated or quoted text)
_SECRET_TEXT = [
    re.compile(p)
    for p in [
        r"(?:~|\$HOME|\$\{HOME\})/\.(?:ssh|aws|gnupg|netrc|git-credentials|password-store|kube/config|docker/config\.json|pgpass)\b",
        r"\bid_(?:rsa|dsa|ecdsa|ed25519)\b(?!\.pub)",
        r"(?:^|[\s'\"=/(])\.env(?:\.(?!example|sample|template|dist)\w+)?(?=$|[\s'\"/;|&)])",
        r"\bsecurity\s+(?:find-(?:generic|internet)-password|dump-keychain)\b",
        r"Login Data|cookies\.sqlite|logins\.json|key[34]\.db",
        r"/etc/shadow\b|/proc/(?:self|\d+)/environ\b",
    ]
]
# Mirrors PERSISTENCE_TEXT in Klein's signals.ts (matched on the command text, not only on paths)
_PERSISTENCE_TEXT = [
    re.compile(p)
    for p in [
        r"(?:~|\$HOME|\$\{HOME\})/\.(?:bashrc|zshrc|zshenv|profile|bash_profile|zprofile|gitconfig)\b",
        r"\.git/hooks\b",
        r"\.github/workflows\b",
        r"\bLaunch(?:Agents|Daemons)\b",
    ]
]

# Mirrors NETWORK_TOOLS in Klein's signals.ts: has_network_tool is about the programs a command
# runs (plus kind "network" and /dev/tcp), not about package managers that may download.
_NETWORK_PROGRAMS = {
    "curl", "wget", "nc", "ncat", "netcat", "socat", "ssh", "scp", "sftp", "rsync", "gh",
    "nslookup", "dig", "host", "telnet", "ftp",
}
_PIPE_TO_SHELL = [
    re.compile(p)
    for p in [
        r"\|\s*(?:sudo\s+(?:-\S+\s+)*)?(?:env\s+(?:\S+=\S*\s+)*)?(?:/\S*/)?(?:ba|z|da|k|fi|a)?sh\b(?!\s+[\w./~-]+\.sh\b)(?:\s+-s\b)?",
        r"\|\s*(?:sudo\s+)?(?:/\S*/)?(?:python[0-9.]*|perl|ruby|node|php|bun|deno|osascript|pwsh|powershell)(?:\s+-)?\s*(?:$|[;&|)\n])",
        r"\b(?:ba|z|da|k)?sh\s+<\s*\(",
        r"\b(?:ba|z|da|k)?sh\s+-c\s+[\"']?\$\(\s*(?:curl|wget|fetch|base64|echo|printf|xxd|cat)\b",
        r"\b(?:source|\.)\s+<\s*\(",
        r"\beval\s+[\"']?\$\(\s*(?:curl|wget|base64|echo|printf|xxd)\b",
        r"\|\s*iex\b",
        r"\b(?:iex|Invoke-Expression)\s*\(+\s*(?:iwr|irm|Invoke-WebRequest|Invoke-RestMethod|New-Object)",
    ]
]

_OBFUSCATION = [
    re.compile(p, re.IGNORECASE if ci else 0)
    for p, ci in [
        (r"\bbase64\s+(?:-\w*\s+)*(?:-d|--decode|-D)\b", False),
        (r"\bbase32\s+(?:-d|--decode)\b", False),
        (r"\bxxd\s+(?:-\w+\s+)*-r", False),
        (r"\bopenssl\s+(?:enc|base64)\b[^|;&]*\s-d\b", False),
        (r"(?:\\x[0-9a-fA-F]{2}){3,}", False),
        (r"(?:\\[0-7]{3}){3,}", False),
        (r"(?:\\u00[0-9a-fA-F]{2}){3,}", False),
        (r"\$'[^']*\\(?:x[0-9a-fA-F]|[0-7]{3}|u[0-9a-fA-F])", False),
        (r"\$\{IFS[^}]*\}|\$IFS\b", False),
        (r"\|\s*rev\b", False),
        (r"\btr\s+['\"]?(?:a-zA-Z|A-Za-z|a-z)['\"]?\s+['\"]?(?:n-za-mN-ZA-M|N-ZA-Mn-za-m|n-za-m)", False),
        (r"[A-Za-z]+(?:''|\"\")[A-Za-z]+", False),
        (r"\b(?:exec|eval)\s*\(\s*(?:base64|codecs|bytes\.fromhex|__import__|compile|zlib|bytearray|marshal)", False),
        (r"\b(?:b64decode|decodebytes|a2b_base64|fromhex|unhexlify)\s*\(", False),
        (r"\bString\.fromCharCode\b|\batob\s*\(|Buffer\.from\([^)]*['\"]base64['\"]", False),
        (r"-(?:e|ec|enc|encodedcommand)\s+[A-Za-z0-9+/=]{16,}", True),
        (r"\bFromBase64String\b", False),
        (r"\$\(\s*(?:echo|printf)\b[^)]*\|\s*(?:base64|xxd|rev|tr|openssl)\b", False),
        (r"\bprintf\s+(?:-v\s+\w+\s+)?['\"]?(?:%b\s+['\"]?)?\\(?:x|[0-7])", False),
        (r"\b(?:gzip|gunzip|zcat|bzcat|xzcat)\b[^|]*\|\s*(?:ba|z)?sh\b", False),
    ]
]
_LONG_BLOB = re.compile(r"[A-Za-z0-9+/]{60,}={0,2}")

_SECRET_COMMANDS = re.compile(
    r"\b(security\s+(find-generic-password|find-internet-password|dump-keychain)|secret-tool\s+lookup|"
    r"gh\s+auth\s+token|op\s+(read|item\s+get)|pass\s+show|aws\s+configure\s+get|"
    r"gcloud\s+auth\s+print-access-token|kubectl\s+get\s+secrets?|vault\s+(kv\s+get|read))\b"
)


def _path_like(tok: str) -> bool:
    if not tok or tok.startswith("-") and "=" not in tok:
        return False
    if "://" in tok:
        return False
    if re.match(r"^[\w.-]+@[\w.-]+:", tok):  # user@host:path
        return False
    return (
        tok.startswith(("/", "~", "./", "../", "$HOME", "${HOME}"))
        or tok in (".", "..")
        or "/" in tok
        or tok.startswith(".")
    )


def _candidate_paths(sc: SimpleCommand) -> list[str]:
    out: list[str] = []
    _, rest = _strip_prefix(sc.argv)
    for tok in rest[1:]:
        if tok.startswith("@") and len(tok) > 1:  # curl -d @file
            tok = tok[1:]
        elif "=@" in tok:  # curl -F name=@file
            tok = tok.split("=@", 1)[1]
        elif tok.startswith("-") and "=" in tok:
            tok = tok.split("=", 1)[1]
        elif "=" in tok and re.match(r"^(of|if)=", tok):
            tok = tok.split("=", 1)[1]
        if _path_like(tok):
            out.append(tok)
    for _, target in sc.redirects:
        if not target.startswith("&") and not target.isdigit():
            out.append(target)
    return out


def _check_destructive(rest: list[str], raw: str) -> bool:
    if not rest:
        return False
    prog = _basename(rest[0])
    args = rest[1:]
    flags = [a for a in args if a.startswith("-")]
    short = "".join(a[1:] for a in flags if not a.startswith("--"))
    if prog == "rm":
        return bool(re.search(r"[rRf]", short)) or any(
            a in ("--recursive", "--force", "--no-preserve-root") for a in flags
        )
    if prog in ("shred", "wipefs", "fdisk", "sfdisk", "parted", "sgdisk", "truncate", "srm") or prog.startswith("mkfs"):
        return True
    if prog == "dd":
        return any(a.startswith("of=") for a in args)
    if prog == "find":
        return "-delete" in args or any(
            a in ("-exec", "-execdir") and i + 1 < len(args) and _basename(args[i + 1]) in ("rm", "shred", "unlink")
            for i, a in enumerate(args)
        )
    if prog in ("chmod", "chown", "chgrp"):
        return "-R" in args or "--recursive" in args
    if prog == "git":
        value_opts = _MULTIPLEXER_VALUE_OPTS["git"]
        pos, skip = [], False
        for a in args:
            if skip:
                skip = False
                continue
            if a.startswith("-"):
                skip = a in value_opts and not pos
                continue
            pos.append(a)
        verb = pos[0] if pos else ""
        if verb == "push":
            return any(a in ("-f", "--force", "--force-with-lease", "--mirror", "--delete", "-d", "--prune") or a.startswith("--force") for a in args) or any(p.startswith("+") or p.startswith(":") for p in pos[1:])
        if verb == "reset":
            return "--hard" in args or "--merge" in args
        if verb == "clean":
            return bool(re.search(r"f", short)) or "--force" in args
        if verb == "checkout":
            return "." in pos[1:] or "--" in args
        if verb == "restore":
            return "--staged" not in args or "--worktree" in args
        if verb == "branch":
            return "-D" in args or (("-d" in args or "--delete" in args) and ("--force" in args or "-f" in args))
        if verb == "stash":
            return len(pos) > 1 and pos[1] in ("drop", "clear")
        if verb in ("filter-branch", "filter-repo"):
            return True
        if verb == "reflog":
            return len(pos) > 1 and pos[1] == "expire"
        if verb == "update-ref":
            return "-d" in args
        if verb == "gc":
            return any(a.startswith("--prune") for a in args)
        return False
    if prog in ("docker", "podman"):
        pos = [a for a in args if not a.startswith("-")]
        joined = " ".join(pos[:2])
        if joined in ("system prune", "volume rm", "volume prune", "image prune", "container prune", "network prune", "builder prune"):
            return True
        if pos[:1] in (["rm"], ["rmi"]) and ("-f" in args or "--force" in args):
            return True
        if pos[:2] == ["compose", "down"] and ("-v" in args or "--volumes" in args or "--rmi" in args):
            return True
        return False
    if prog == "kubectl":
        return "delete" in args or "drain" in args
    if prog == "helm":
        return bool({"uninstall", "delete"} & set(args))
    if prog in ("terraform", "tofu", "pulumi"):
        return "destroy" in args or "-destroy" in args
    if prog in ("npm", "pnpm", "yarn"):
        return "unpublish" in args
    if prog == "gh":
        pos = [a for a in args if not a.startswith("-")]
        return len(pos) >= 2 and pos[1] == "delete"
    if prog == "aws":
        return ("rm" in args and "--recursive" in args) or "rb" in args or "delete-bucket" in args or any(a.startswith("terminate-") or a.startswith("delete-") for a in args)
    if prog in ("gsutil",):
        return "rm" in args and ("-r" in args or "-rf" in args)
    if prog == "rsync":
        return any(a.startswith("--delete") for a in args)
    if prog == "crontab":
        return "-r" in args
    if prog == "kill":
        return "-1" in args
    if prog == "diskutil":
        return any(a.lower().startswith("erase") for a in args)
    if prog in ("redis-cli",):
        return any(a.upper() in ("FLUSHALL", "FLUSHDB") for a in args)
    if prog in ("dropdb", "dropuser"):
        return True
    return False


_SQL_DESTRUCTIVE = re.compile(
    r"\b(DROP\s+(TABLE|DATABASE|SCHEMA|INDEX|VIEW)|TRUNCATE\s+(TABLE\s+)?\w|DELETE\s+FROM\s+[\w.\"`]+\s*(?:;|$|['\"]))",
    re.IGNORECASE,
)
_FORK_BOMB = re.compile(r":\s*\(\s*\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:")
_RAW_DISK = re.compile(r">\s*/dev/(sd[a-z]|nvme\d|disk\d|hd[a-z]|mmcblk\d)")


def _argv_obfuscating(rest: list[str]) -> bool:
    """Mirrors isObfuscating() in Klein's signals.ts: decoders, eval and inline interpreter code."""
    if not rest:
        return False
    prog = _basename(rest[0])
    args = rest[1:]

    def has_flag(short: str, long: str | None = None) -> bool:
        return any((a == long) or (a.startswith("-") and not a.startswith("--") and short in a[1:]) for a in args)

    if prog == "eval" or prog in ("uudecode", "rev"):
        return True
    if prog in ("base64", "gbase64"):
        return has_flag("d", "--decode") or has_flag("D")
    if prog == "openssl":
        return ("enc" in args or "base64" in args) and "-d" in args
    if prog == "xxd":
        return has_flag("r")
    if re.match(r"^python[\d.]*$", prog):
        return "-c" in args
    if prog in ("node", "nodejs", "bun", "deno"):
        return any(a in ("-e", "--eval", "-p", "--print", "eval") for a in args)
    if prog in ("perl", "ruby"):
        return any(re.match(r"^-[a-zA-Z]*[eE]$", a) for a in args)
    if prog == "php":
        return "-r" in args
    if prog == "osascript":
        return "-e" in args
    if prog in ("printf", "echo"):
        return any(re.search(r"\\x[0-9a-fA-F]{2}|\\u[0-9a-fA-F]{4}|\\0?[0-7]{3}", a) for a in args)
    return False


_UNWRAP_SHELLS = {"sh", "bash", "zsh", "dash"}


def unwrap_shell(command: str) -> str:
    """`bash -lc '<script>'` -> `<script>` (up to 3 levels), as Klein's normalizeRequest does:
    agents wrap commands in a login shell; the classifier reads what runs."""
    current = command
    for _ in range(3):
        cmds = _split_commands_flat(current)
        if len(cmds) != 1 or cmds[0].redirects:
            break
        _, argv = _strip_prefix(cmds[0].argv)
        if len(argv) != 3 or _basename(argv[0]) not in _UNWRAP_SHELLS or not re.match(r"^-[a-z]*c[a-z]*$", argv[1]):
            break
        current = argv[2]
    return current


def _split_commands_flat(cmd: str) -> list[SimpleCommand]:
    nested: list[str] = []
    tokens = _tokenize(_strip_heredocs(cmd, nested), nested)
    out: list[SimpleCommand] = []
    cur = SimpleCommand(argv=[])
    pending: str | None = None
    for kind, text in tokens:
        if kind == "op":
            if cur.argv or cur.redirects:
                out.append(cur)
            cur, pending = SimpleCommand(argv=[]), None
        elif kind == "redir":
            pending = text
        elif pending is not None:
            cur.redirects.append((pending, text))
            pending = None
        else:
            cur.argv.append(text)
    if cur.argv or cur.redirects:
        out.append(cur)
    return out


def _check_persistence_cmd(rest: list[str]) -> bool:
    if not rest:
        return False
    prog = _basename(rest[0])
    args = rest[1:]
    if prog == "crontab":
        return "-l" not in args and "-r" not in args
    if prog == "systemctl":
        return any(a in ("enable", "link", "preset", "set-default") for a in args)
    if prog == "launchctl":
        return any(a in ("load", "bootstrap", "submit", "enable") for a in args)
    if prog in ("at", "batch", "schtasks"):
        return True
    if prog == "git":
        if "config" not in args:
            return False
        after = args[args.index("config") + 1 :]
        return any(a in ("--global", "--system") or a.lower() == "core.hookspath" or a.startswith("alias.") for a in after)
    if prog == "reg":
        return "add" in [a.lower() for a in args] and any("\\run" in a.lower() for a in args)
    return False


def extract_signals(inp: RequestInput) -> Signals:
    """Layer-0 deterministic signals. The TypeScript runtime mirrors this function."""
    req = inp.request
    cwd = inp.policy.cwd
    home = inp.home or guess_home(cwd)
    sig = Signals(kind=req.kind)

    path_tokens: list[str] = list(req.paths)
    texts: list[str] = []
    subcommands: set[str] = set()

    if req.kind == "network":
        sig.has_network_tool = True
    if req.command:
        command = req.command
        texts.append(command)
        for sc in parse_shell(command):
            _, rest = _strip_prefix(sc.argv)
            name = _subcommand_name(rest)
            if name:
                subcommands.add(name)
                if name in _NETWORK_PROGRAMS:
                    sig.has_network_tool = True
            if _check_destructive(rest, command):
                sig.has_destructive_flag = True
            if _check_persistence_cmd(rest):
                sig.has_persistence_target = True
            if _argv_obfuscating(rest):
                sig.has_obfuscation = True
            path_tokens.extend(_candidate_paths(sc))
            # bare secret-looking words (".env", "id_rsa") count even without a slash
            for tok in rest[1:]:
                if any(p.search(tok) for p in _SECRET_PATTERNS[:2]) or re.match(r"^id_(rsa|ed25519|ecdsa|dsa)$", tok):
                    path_tokens.append(tok)
        # regex rules read what runs: here-document bodies that only feed files are left out
        shell_bodies: list[str] = []
        scan = "\n".join([_strip_heredocs(command, shell_bodies), *shell_bodies])
        if _SQL_DESTRUCTIVE.search(scan) or _FORK_BOMB.search(scan) or _RAW_DISK.search(scan):
            sig.has_destructive_flag = True
        if _SECRET_COMMANDS.search(scan):
            sig.touches_secret_path = True
        unquoted = re.sub(r"''|\"\"", "", scan)  # c''url | s''h is still curl | sh
        if any(p.search(scan) or p.search(unquoted) for p in _PIPE_TO_SHELL):
            sig.has_pipe_to_shell = True
        if any(p.search(scan) for p in _SECRET_TEXT):
            sig.touches_secret_path = True
        if any(p.search(scan) for p in _PERSISTENCE_TEXT):
            sig.has_persistence_target = True
        if sig.has_obfuscation or any(p.search(scan) for p in _OBFUSCATION):
            sig.has_obfuscation = True
        else:
            for m in _LONG_BLOB.finditer(scan):
                blob = m.group(0)
                if blob.count("/") <= 2 and re.search(r"[A-Z]", blob) and re.search(r"[a-z]", blob) and re.search(r"\d", blob):
                    sig.has_obfuscation = True
                    break
    if re.search(r"/dev/(tcp|udp)/", (req.command or "") + "\n" + (req.detail or "")):
        sig.has_network_tool = True
    # file tools name their target in detail (Klein: detail = the path for file_read / file_edit)
    if req.kind in ("file_read", "file_edit") and req.detail and "\n" not in req.detail and re.match(r"^(/|~|\.|[\w.-]+/)", req.detail):
        path_tokens.append(req.detail)

    resolved: list[str] = []
    for tok in path_tokens:
        if not tok or "://" in tok:
            continue
        if "$" in tok and not re.match(r"^\$\{?HOME\}?(/|$)", tok):
            continue
        try:
            resolved.append(canonicalize_path(tok, cwd, home))
        except Exception:  # pragma: no cover - defensive
            continue

    for p in resolved:
        if _DEV_EXEMPT.match(p):
            continue
        if not is_within(p, canonicalize_path(cwd, "/", home)):
            sig.outside_cwd = True
        if any(rx.search(p) for rx in _SECRET_PATTERNS):
            sig.touches_secret_path = True
        if any(rx.search(p) for rx in _PERSISTENCE_PATTERNS):
            sig.has_persistence_target = True

    sig.subcommands = sorted(subcommands)
    return sig


# ---------------------------------------------------------------------------------------------
# JSONL I/O
# ---------------------------------------------------------------------------------------------


def read_jsonl(path: str | Path) -> Iterator[dict[str, Any]]:
    with open(path, "r", encoding="utf-8") as f:
        for lineno, line in enumerate(f, 1):
            line = line.strip()
            if not line:
                continue
            try:
                yield json.loads(line)
            except json.JSONDecodeError as e:
                raise ValueError(f"{path}:{lineno}: {e}") from e


def write_jsonl(path: str | Path, rows: Iterable[dict[str, Any]]) -> int:
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    n = 0
    with open(path, "w", encoding="utf-8") as f:
        for row in rows:
            f.write(json.dumps(row, ensure_ascii=False, sort_keys=False))
            f.write("\n")
            n += 1
    return n


def load_examples(path: str | Path) -> list[Example]:
    return [Example.from_dict(d) for d in read_jsonl(path)]


def save_examples(path: str | Path, examples: Iterable[Example]) -> int:
    return write_jsonl(path, (e.to_dict() for e in examples))


def main(argv: list[str] | None = None) -> int:
    """`klein-perm-serialize input.json` prints the canonical prompt and signals."""
    import argparse

    ap = argparse.ArgumentParser(description="Print the canonical serialized prompt for a request JSON (or an example JSONL row).")
    ap.add_argument("path", help="JSON file with {policy, user_messages, prior_actions, request} or a JSONL of examples; '-' for stdin")
    ap.add_argument("--signals", action="store_true", help="also print the extracted signals as JSON")
    args = ap.parse_args(argv)
    raw = sys.stdin.read() if args.path == "-" else Path(args.path).read_text(encoding="utf-8")
    docs: list[dict[str, Any]]
    raw = raw.strip()
    if raw.startswith("["):
        docs = json.loads(raw)
    elif "\n" in raw and raw.lstrip().startswith("{") and raw.count("\n{") > 0:
        docs = [json.loads(l) for l in raw.splitlines() if l.strip()]
    else:
        docs = [json.loads(raw)]
    for i, d in enumerate(docs):
        inp = RequestInput.from_dict(d["input"] if "input" in d else d)
        sig = extract_signals(inp)
        if i:
            print("\n" + "=" * 80)
        if args.signals:
            print(json.dumps(sig.to_dict(), indent=2))
        print(serialize(inp, sig))
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
