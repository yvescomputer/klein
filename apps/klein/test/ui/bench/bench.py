"""Starts Klein with each window in turn and measures it; see run.sh."""
import argparse, json, os, platform, shutil, signal, statistics, subprocess, time
from pathlib import Path

p = argparse.ArgumentParser()
for name in ("scratch", "electron", "window", "out"):
    p.add_argument("--" + name, required=True)
p.add_argument("--runs", type=int, default=10)
p.add_argument("--turns", type=int, default=300)
p.add_argument("--settle", type=float, default=8, help="seconds before memory is read")
p.add_argument("--idle", type=float, default=15, help="seconds at rest for the processor's load")
p.add_argument("--pictures", help="a folder for what was on the screen, to see that both showed the same")
a = p.parse_args()
scratch, TICKS = Path(a.scratch), os.sysconf("SC_CLK_TCK")
CODE = "```ts\nfor (let attempt = 0; attempt <= retries; attempt++) {\n  const answer = await fetchJson(url, init);\n  if (answer.ok) return answer;\n}\n```"


def profile(turns):
    talk = []
    for i in range(turns):
        talk += [{"role": "user", "text": f"Question {i}: how does the helper behave when the answer is late?"},
                 {"role": "assistant", "text": f"It waits **{i % 9 + 1}** times longer before each attempt, with some jitter:\n\n{CODE}\n\n- `retries` defaults to 3\n- Aborts are *never* retried\n"}]
    chat = lambda id, title, at, t: dict(id=id, projectId="test", connectionId="local", provider="pi", mode="ask", title=title, createdAt=1, updatedAt=at, transcript=t)
    open_chat = "40af1cb3-5a0c-4d9a-84fb-465d65f21181"
    others = [chat(f"40af1cb3-5a0c-4d9a-84fb-465d65f2{i:04d}", f"Chat number {i}", i, talk[:4]) for i in range(2000, 2040)]
    return dict(version=2, projects=[dict(id="test", name="atlas", path=str(scratch / "project"), createdAt=1, updatedAt=1)],
        settings=dict(onboarded=True, theme="dark", telemetryEnabled=False, checkpoints=False, generatedTitles=False, notifications=False, autoPermission=dict(enabled=False)),
        chats=[chat(open_chat, "Retry the fetch helper", 9999, talk), *others],
        layout=dict(activeTabId="tab", tabs=[dict(id="tab", chatId=open_chat, projectId="test", connectionId="local")]))


def processes():
    """Those of the Klein under test, also the ones that left its group: all have the scratch folder in what started them."""
    for d in Path("/proc").iterdir():
        if d.name.isdigit() and int(d.name) != os.getpid():
            try:
                if str(scratch).encode() in (d / "environ").read_bytes():
                    yield d, (d / "cmdline").read_bytes().replace(b"\0", b" ").decode(errors="replace")
            except OSError:
                pass


def kind(cmd):
    if "klein-window" in cmd.split(" ")[0]:
        return "window"
    for k in ("renderer", "gpu-process", "zygote", "utility"):
        if f"--type={k}" in cmd:
            return k
    return "agents" if "klein-session-host" in cmd else "service"


def memory():
    by = {}
    for d, cmd in processes():
        try:
            pss = next(int(l.split()[1]) for l in (d / "smaps_rollup").read_text().splitlines() if l.startswith("Pss:"))
        except (OSError, StopIteration):
            continue
        by[kind(cmd)] = by.get(kind(cmd), 0) + pss / 1024
    return by


def cpu():
    all = 0
    for d, _ in processes():
        try:
            f = (d / "stat").read_text().rsplit(")", 1)[1].split()
            all += int(f[11]) + int(f[12])
        except OSError:
            pass
    return all / TICKS


def watch(*args):
    return subprocess.run([scratch / "watch", *map(str, args)], check=True, capture_output=True, text=True).stdout


def end(klein):
    klein.send_signal(signal.SIGTERM)
    for stop in (signal.SIGTERM, signal.SIGKILL):
        deadline = time.monotonic() + 4
        while time.monotonic() < deadline and any(True for _ in processes()):
            time.sleep(0.05)
        for d, _ in processes():
            try:
                os.kill(int(d.name), stop)
            except OSError:
                pass
    klein.wait()
    time.sleep(0.5)


def run(which, number, turns, full):
    home = scratch / f"{which}-{turns}-{number}"
    for d in ("profile", "home", "state"):
        (home / d).mkdir(parents=True)
    (home / "profile/workspace.json").write_text(json.dumps(profile(turns)))
    env = {k: os.environ[k] for k in ("PATH", "DISPLAY", "LD_LIBRARY_PATH", "FONTCONFIG_PATH", "XAUTHORITY") if k in os.environ}
    env |= dict(HOME=str(home / "home"), LANG="C.UTF-8", KLEIN_TEST_STATE=str(home / "state"), HAYAI_PLATFORM="x11", KLEIN_BENCH=str(scratch))
    if which == "hayai":
        env |= dict(KLEIN_WINDOW="hayai", KLEIN_WINDOW_BIN=a.window)
    begin = time.monotonic() * 1e3
    log = (home / "log").open("wb")
    klein = subprocess.Popen([a.electron, "--no-sandbox", "--disable-gpu", "--log-level=3", "--proxy-server=127.0.0.1:9", "--ozone-platform=x11",
        f"--user-data-dir={home / 'profile'}", "."], cwd=scratch / "app", env=env, stdout=log, stderr=log)
    try:
        words = watch("ready", 1500, 40000).split()
        got = dict(first_ms=float(words[1]) - begin, ready_ms=float(words[3]) - begin, start_cpu_s=cpu())
        seen = lambda when: a.pictures and watch("picture", Path(a.pictures).resolve() / f"{which}-{number}-{when}.ppm")
        seen("ready")
        if full:
            time.sleep(a.settle)
            got["memory_mb"] = memory()
            used = cpu()
            time.sleep(a.idle)
            got["idle_cpu_percent"] = (cpu() - used) / a.idle * 100
            got["key_ms"] = [float(x) for x in watch("type", 60).split()]
            seen("typed")
            used = cpu()
            words = watch("wheel", 180, 16.67).split()
            got |= dict(wheel_frames=int(words[1]), wheel_ms=float(words[3]), wheel_cpu_s=cpu() - used)
            seen("scrolled")
            got["memory_after_mb"] = memory()
        return got
    except subprocess.CalledProcessError as e:
        raise SystemExit(f"{which}: {e.stderr}\n{(home / 'log').read_text(errors='replace')[-2000:]}")
    finally:
        end(klein)


def quantile(v, q):
    v = sorted(v)
    return v[min(len(v) - 1, round(q * (len(v) - 1)))]


runs = {"electron": [], "hayai": []}
run("electron", "warm", 2, False), run("hayai", "warm", 2, False)
for i in range(a.runs):
    # In turns, so that what the computer does meanwhile hits both.
    for which in ("electron", "hayai") if i % 2 else ("hayai", "electron"):
        runs[which].append(run(which, i, a.turns, i < 5))
        print(which, i, json.dumps({k: v for k, v in runs[which][-1].items() if k != "key_ms"}), flush=True)

cpu_name = next((l.split(":")[1].strip() for l in open("/proc/cpuinfo") if l.startswith("model name")), "?")
result = dict(computer=dict(cpu=cpu_name, system=platform.platform()), turns=a.turns, runs=runs, summary={})
for which, all in runs.items():
    full = [r for r in all if "key_ms" in r]
    keys = [k for r in full for k in r["key_ms"]]
    mid = lambda k: round(statistics.median(r[k] for r in (all if k in all[-1] else full)), 2)
    result["summary"][which] = {k: mid(k) for k in ("first_ms", "ready_ms", "start_cpu_s", "idle_cpu_percent", "wheel_frames", "wheel_ms", "wheel_cpu_s")} | {
        "memory_mb": round(statistics.median(sum(r["memory_mb"].values()) for r in full)),
        "memory_by_process_mb": {k: round(statistics.median(r["memory_mb"].get(k, 0) for r in full)) for k in sorted({k for r in full for k in r["memory_mb"]})},
        "memory_after_mb": round(statistics.median(sum(r["memory_after_mb"].values()) for r in full)),
        "key_ms_p50": round(quantile(keys, 0.5), 2), "key_ms_p95": round(quantile(keys, 0.95), 2), "key_ms_max": round(max(keys), 2)}
Path(a.out).write_text(json.dumps(result, indent=1))
print(json.dumps(result["summary"], indent=1))
