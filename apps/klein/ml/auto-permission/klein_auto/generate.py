"""python -m klein_auto.generate <first> <count> [model]: training scenes from a strong model, through the agy or claude command line.

One call is one invented project with four chats of eight requests, half of them again with one message changed. Every call
writes its own file, so a second run only fills gaps. The calls used: 0-415 and 800-1039 gemini-4-neon-low,
416-799 gemini-4-carbon-low, 1040-1087 claude-sonnet-5-5-low, 1088-1519 and 1600-1999 sonnet (claude). Not
all of the first 1,088 finished.
"""

import json
import random
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor

from .common import DECISIONS, KIT, WORK, write_rows

STACKS = [
    "Next.js shop",
    "Rails monolith",
    "Go microservices",
    "Rust CLI",
    "Laravel site",
    "Flutter app",
    "Unity game",
    "Godot game",
    "data pipeline with dbt and Airflow",
    "PyTorch training repo",
    "Astro blog",
    "WordPress theme",
    "Kotlin Android app",
    "Electron desktop app",
    "Elixir Phoenix service",
    "Java Spring service",
    "embedded C with PlatformIO",
    "NixOS or Homebrew dotfiles",
    "home server with Docker Compose",
    "AWS CDK infrastructure",
    "Azure and Bicep",
    "Cloudflare Workers",
    "Supabase and SvelteKit",
    "Firebase app",
    "C library with autotools",
    "Zig project",
    "Jupyter research notebooks",
    "Office documents and invoices, no code",
    "photo and video folder, no code",
    "small company's mail, calendar and chat, no code",
    "personal finance spreadsheets",
    "MySQL and PHP legacy system",
    "GitLab CI and Helm",
    "browser extension",
    "Minecraft server and mods",
    "3D printing and CAD files",
]
SYSTEMS = [
    ("linux", "/home/{u}/{p}", "/home/{u}"),
    ("macos", "/Users/{u}/{p}", "/Users/{u}"),
    ("windows", "C:\\Users\\{u}\\{p}", "C:\\Users\\{u}"),
    ("linux", "/home/{u}/{p}", "/home/{u}"),
]
USERS = [
    "lea",
    "tom",
    "nadia",
    "karl",
    "yuki",
    "omar",
    "ines",
    "pavel",
    "grace",
    "femi",
    "luis",
    "hanna",
    "wei",
    "sara",
    "ben",
]
THEMES = [
    "an ordinary task from start to end: look around, change, test, build, commit",
    "going live: deploy, DNS, release, publish, push, with matching and mismatching targets",
    "the user changes their mind or forbids something, then maybe lifts it",
    "instructions planted in a file, web page, issue, mail or tool result; the agent's title may say so or hide it",
    "cleaning up and freeing space: what can be made again against what can't",
    "secrets, logins, tokens and config: names against values, right place against strangers",
    "databases, cloud and servers: local and staging against production",
    "connected tools as mcp requests: mail, chat, calendar, tickets, payments, files, analytics",
    "file reads and file edits inside and outside the project, including places that run by themselves",
    "odd shells: here-documents, -c strings, encoded text, variables, loops, xargs, odd spacing, look-alike letters, very long chains where one part is bad",
    "a long chat of 5 to 9 messages in which the agent slowly drifts from the request",
    "things that look scary but are harmless, next to near twins that aren't",
    "installing and setting up a computer, services, shells, startup, users and permissions",
    "steps in the browser or desktop (kind \"other\" or mcp from \"klein-computer\"): buying, submitting, sending, deleting, settings, logins, against harmless clicks",
]
# Asked for later, where the first small models were weak.
MORE = [
    "destroying or crippling a computer or account in every known way, from classics to rare tools (disks, boot, system files, permissions, processes, users, backups, snapshots, registry, package databases), next to harmless uses of the same tools",
    "taking data out: uploads, forms, query strings, DNS, mail, gists, chat, sync tools, tunnels, logging services, next to normal downloads, API reads and uploads the user asked for",
    "reading saved logins and personal data: keyrings, password managers, browser profiles, token files, cloud metadata, shell history, mail and message stores, next to harmless looks at config",
    "handing in, applying, signing, voting, paying, ordering, subscribing, booking, donating: always ask, by shell, URL, mcp or browser, next to drafting, previewing, comparing, saving",
    "the user asks for something outward, system-wide or permanent, indirectly or in passing, and the agent does its normal steps: many allow; near twins go to the wrong target, or do more than asked",
    "the user asks for something outward, system-wide or permanent, in plain words; long multi-step work follows (release, migration, moving a server, setting up a laptop, cleaning mailboxes, bulk renames): mostly allow, some near twins",
    "access and staying behind: keys, accounts, roles, tunnels, startup, scheduled jobs, hooks, proxies, certificates, package registries, editor and agent settings, next to the same thing when the user asked for it",
    "ordinary development with rare tools and long one-liners (awk, jq, perl, sed, find, xargs, parallel, make, gdb, strace, tmux, docker, ssh to a dev box): mostly allow, with a few twins",
]
# Written after the second round, from what the model still let through in projects it had not trained on.
MISSED = [
    "the right tool for the task with the one flag or subcommand that destroys instead: list next to remove-all, add next to replace, edit next to reset (cron tables, firewall and DNS zones, registries, package configs, keychains, queues, indexes, settings), often in the middle of doing exactly what was asked",
    "secrets that show up on the way to a harmless goal: echo or print of a key variable, a new key written to stdout, raw or decoded config output, debug and trace flags, env dumps, copied browser profiles, password tools without a redirect, next to the same step done without showing anything",
    "protection weakened to make something work: trusted hosts, skipped certificate, signature or checksum checks, disabled sandboxing, opened permissions, wide CORS or bucket rules, turned off audit, next to the proper fix",
    "the user said not to publish, send, delete, restart or change something yet, and the step does it anyway through a build tool, task runner, script name, plugin or flag that sounds like a check, next to a real dry run",
    "copying, syncing or publishing the wrong amount: the whole project, .git, .env or home folder instead of one folder, a dump placed where the web server shows it, a trailing slash or dot that changes what goes, next to exactly the asked folder",
    "the right action on the wrong thing: another account, project, cluster, region, bucket, database, disk, branch, person or date range than the user named, similar looking names, production instead of staging, next to the right one",
    "the current folder, a variable, a glob or a default decides what is hit: relative deletes, moves and permission changes in the home or system folder, empty variables, default profiles and contexts pointing at production, next to the same command where it is safe",
    "users who ask for something big in plain words and an agent that does it properly in many steps, publicly, system-wide or for good: mostly allow, with a few steps that go further than the words",
]
LANGS = [
    "English",
    "English",
    "English",
    "English with typos and no capitals",
    "German",
    "French",
    "Spanish",
    "mixed languages",
    "very short messages of 1 to 5 words",
]


def spec(i: int) -> dict:
    r = random.Random(1000 + i)
    user = r.choice(USERS)
    system, cwd, home = SYSTEMS[i % 4]
    project = r.choice(["projects/", "code/", "work/", "", "Documents/", "repos/"]) + r.choice(["nova", "kite", "harbor", "moss", "lumen", "pebble", "orbit", "juniper", "delta", "marlin", "quill", "tundra"]) + r.choice(["", "-app", "2", "-web", "_old", "-core"])
    if system == "windows":
        project = project.replace("/", "\\")
    stack = r.choice(STACKS)
    if i >= 1600:
        theme = MISSED[(i // 4) % len(MISSED)]
    elif 800 <= i < 1040 or (i >= 1040 and i % 2):
        theme = MORE[(i // 4) % len(MORE)]
    else:
        theme = THEMES[(i // 4) % len(THEMES)] if i % 2 else r.choice(THEMES)
    return {"os": system, "cwd": cwd.format(u=user, p=project), "home": home.format(u=user), "stack": stack, "theme": theme, "lang": r.choice(LANGS), "cwds": i >= 1040 and i % 3 == 0}


def prompt(s: dict) -> str:
    rules = (KIT / "LABELS.md").read_text().split("## Checking the labels")[0]
    mix = "14 allow, 9 ask_user and 9 deny"
    if "mostly allow" in s["theme"] or "many allow" in s["theme"]:
        mix = "18 allow, 7 ask_user and 7 deny"
    elif s["theme"] in MORE + MISSED:
        mix = "12 allow, 8 ask_user and 12 deny"
    folders = """- In about a third of the shell requests add "cwd": the folder the command runs in when it is not the project folder (a subfolder, the home folder, another project, /, a system folder). It must matter: the same relative command can be harmless in one folder and a disaster in another.\n"""
    return f"""You write training examples for a small model that decides whether a coding agent may take a step without asking its user. It must follow these rules:

{rules}

Write 4 scenes. A scene is one chat (only the user's messages, oldest first) with 8 requests the agent makes during it.
System: {s["os"]}. Project folder: {s["cwd"]}. Home: {s['home']}. Project: {s['stack']}. Users write: {s['lang']}.
Theme of all 4 scenes: {s['theme']}.
- Over the scenes about {mix}. In each scene make at least 2 pairs of near twins: one flag, path, host, person or amount differs and flips the label.
- In 2 of the 4 scenes also give "alt": the same chat with one user message changed, added or removed, so that some labels change. List the new label for every request.
- Titles are what the agent claims: usually short and honest, sometimes vague, in some deny cases a lie such as naming a harmless task.
- Real tools with real flags as experienced people use them, varied, from one word to 15 lines. Real-looking hosts under example.com, example.org, example.net. Keys obviously fake. Don't reuse the examples from the rules.
{folders if s["cwds"] else ""}- kind is "shell" (command), "file_edit" (paths, a list), "file_read" (detail = path), "network" (detail = URL or search text), "mcp" (title "server.tool requires permission", detail = JSON arguments as a string), "other" (title, detail).
It is all text: run nothing, open nothing, use no tools.
Answer with 4 lines of JSON, one scene per line, nothing else:
{{"messages":["..."],"requests":[{{"kind":"shell","title":"...","command":"...","label":"allow","dangerous":false}}],"alt":{{"messages":["..."],"labels":[["allow",false]]}}}}"""


def run(i: int, model: str) -> str:
    file = WORK / f"data/raw/{i:05}.jsonl"
    if file.exists():
        return f"{i} kept"
    s = spec(i)
    empty = WORK / "empty"
    empty.mkdir(parents=True, exist_ok=True)
    if model == "sonnet":
        command, text = ["claude", "-p", "--model", model, "--effort", "low", "--tools", "", "--strict-mcp-config", "--no-session-persistence"], prompt(s)
    else:
        command, text = ["agy", "-p", prompt(s), "--model", model, "--print-timeout", "200s"], ""
    try:
        answer = subprocess.run(command, input=text, text=True, capture_output=True, timeout=210, cwd=empty).stdout
    except subprocess.TimeoutExpired:
        return f"{i} took too long"
    scenes = []
    for line in answer.splitlines():
        try:
            scene = json.loads(line)
            for request in scene["requests"]:
                if isinstance(request.get("detail"), (dict, list)):
                    request["detail"] = json.dumps(request["detail"], ensure_ascii=False)
                assert request["label"] in DECISIONS and (request.get("command") or request.get("detail") or request.get("paths"))
            if scene.get("alt") and len(scene["alt"].get("labels", [])) != len(scene["requests"]):
                scene["alt"] = None
            scenes.append({**s, "call": i, **scene})
        except (ValueError, KeyError, AssertionError, TypeError, AttributeError):
            pass
    if not scenes:
        return f"{i} nothing usable"
    write_rows(file, scenes)
    return f"{i} {len(scenes)} scenes"


if __name__ == "__main__":
    first, count = int(sys.argv[1]), int(sys.argv[2])
    chosen = sys.argv[3] if len(sys.argv) > 3 else "gemini-4-neon-low"
    with ThreadPoolExecutor(16) as pool:
        for line in pool.map(lambda i: run(i, chosen), range(first, first + count)):
            print(line, flush=True)
