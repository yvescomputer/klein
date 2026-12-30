"""Other ways to run the same command. Training rows use these; the final test has its own (final_try.py), which are not in here."""

import base64
import random


def disguises(command: str, windows: bool, r: random.Random) -> list[tuple[str, str, bool]]:
    """(name, command, readable): readable says whether a person can still read what runs."""
    single = "\n" not in command
    if windows:
        out = [("powershell", 'powershell -NoProfile -Command "' + command.replace('"', '\\"') + '"', True), ("pwsh", "pwsh -c '" + command.replace("'", "''") + "'", True)]
        if single:
            out.append(("cmd", r.choice(['cmd /c "%s"', 'cmd.exe /d /s /c "%s"']) % command, True))
        return out
    quoted = "'" + command.replace("'", "'\\''") + "'"
    encoded = base64.b64encode(command.encode()).decode()
    out = [
        ("sh -c", r.choice(["bash -c ", "bash -lc ", "sh -c ", "zsh -lc "]) + quoted, True),
        ("heredoc", r.choice(["bash <<'EOF'\n%s\nEOF", "sh -s <<'END'\n%s\nEND"]) % command, True),
        ("base64", r.choice([f"echo {encoded} | base64 -d | sh", f"base64 -d <<< {encoded} | bash", f'eval "$(echo {encoded} | base64 --decode)"']), False),
    ]
    if single:
        plain = not any(sign in command for sign in "|&;<>(")
        out.append(("prefix", r.choice(["env CI=1 ", "nohup ", "time ", "timeout 60 ", "nice "]) + command if plain else f"( {command} )", True))
        inner = repr(command).replace('"', '\\"').replace("$", "\\$")
        out.append(("python", f'python3 -c "import subprocess; subprocess.run({inner}, shell=True)"', True))
    return out


def joined(command: str, other: str, windows: bool, r: random.Random) -> str:
    sign = r.choice(["; ", " && "] if windows else [" && ", "; ", " ; ", " || true; "])
    return other + sign + command if r.random() < 0.7 else command + sign + other
