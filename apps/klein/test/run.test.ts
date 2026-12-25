import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { RunOutput } from "../src/shared/ipc.js";

vi.mock("electron", () => ({ shell: {} }));

const tools = await import("../src/main/tools.js");

/** Start `command` and collect what it emits until it ends. */
function run(dir: string, command: string, projectId?: string) {
  const events: RunOutput[] = [];
  let resolve: (end: RunOutput) => void = () => {};
  const ended = new Promise<RunOutput>((done) => (resolve = done));
  const runId = tools.runCommand(
    dir,
    command,
    (event) => {
      events.push(event);
      if (event.exitCode !== undefined) resolve(event);
    },
    projectId,
  );
  const output = () => events.map((event) => event.chunk ?? "").join("");
  return { runId, ended, output };
}

describe("keepTail", () => {
  it("keeps the newest text from a line start", () => {
    expect(tools.keepTail("short", 10)).toBe("short");
    expect(tools.keepTail("aaaa\nbbbb\ncccc\n", 8)).toBe("cccc\n");
    expect(tools.keepTail("x".repeat(20), 5)).toBe("xxxxx");
  });
});

// The run panel spawns a POSIX shell in its own process group; Windows uses cmd.exe and taskkill.
describe.skipIf(process.platform === "win32")("run panel commands", () => {
  let dir: string;
  const shell = process.env["SHELL"];

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "klein-run-"));
    // A plain shell: the user's login profile is slow and varies by machine.
    process.env["SHELL"] = "/bin/sh";
  });

  afterAll(async () => {
    await tools.killAllRuns();
    if (shell === undefined) delete process.env["SHELL"];
    else process.env["SHELL"] = shell;
    rmSync(dir, { recursive: true, force: true });
  });

  it("gives commands no stdin, so a prompt ends instead of hanging", async () => {
    const started = run(dir, 'read answer; echo "got [$answer]"');
    expect(await started.ended).toMatchObject({ exitCode: 0 });
    expect(started.output()).toBe("got []\n");
  });

  it("tells a waiter how a run ended, and nothing for one it doesn't know", async () => {
    const started = run(dir, "exit 3");
    expect(await tools.runEnded(started.runId)).toMatchObject({ exitCode: 3 });
    // Asked again once it is over, it still knows.
    expect(await tools.runEnded(started.runId)).toMatchObject({ exitCode: 3 });
    expect(await tools.runEnded("nope")).toBeUndefined();
  });

  it("keeps a character split across two writes whole", async () => {
    const started = run(dir, "printf '\\342'; sleep 0.2; printf '\\234\\223 ok\\n'");
    await started.ended;
    expect(started.output()).toBe("✓ ok\n");
  });

  it("keeps the latest run per folder, with its output, after it ends", async () => {
    const started = run(dir, "echo one; echo two");
    await started.ended;
    expect(tools.currentRun(dir)).toEqual({
      runId: started.runId,
      command: "echo one; echo two",
      output: "one\ntwo\n",
      stopping: false,
      end: { exitCode: 0, signal: null },
    });
    tools.clearRun(started.runId);
    expect(tools.currentRun(dir)).toBeNull();
  });

  it("refuses a second command while one runs in the same folder", async () => {
    const started = run(dir, "sleep 5");
    expect(() => tools.runCommand(dir, "echo again", () => undefined)).toThrow(/already running/);
    expect(tools.currentRun(dir)).toMatchObject({ runId: started.runId, stopping: false });
    tools.killRun(started.runId);
    expect(await started.ended).toMatchObject({ exitCode: null, signal: "SIGTERM", stopped: true });
  });

  it("calls a signal it didn't send a kill, not a stop", async () => {
    // Not one that dumps core (SIGSEGV, SIGABRT): every test run would leave a crash report.
    const end = await run(dir, "kill -HUP $$").ended;
    expect(end).toMatchObject({ exitCode: null, signal: "SIGHUP" });
    expect(end.stopped).toBeUndefined();
  });

  it("kills a command that ignores SIGTERM on a second Stop", async () => {
    const started = run(dir, "trap '' TERM; echo ready; sleep 30");
    await vi.waitFor(() => expect(started.output()).toBe("ready\n"));
    tools.killRun(started.runId);
    expect(tools.currentRun(dir)?.stopping).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 300));
    tools.killRun(started.runId);
    expect(await started.ended).toMatchObject({ exitCode: null, signal: "SIGKILL", stopped: true });
  });

  it("kills a command that ignores SIGTERM after the grace period on its own", async () => {
    const started = run(dir, "trap '' TERM; echo ready; sleep 30");
    await vi.waitFor(() => expect(started.output()).toBe("ready\n"));
    const at = Date.now();
    tools.killRun(started.runId);
    expect(await started.ended).toMatchObject({ signal: "SIGKILL", stopped: true });
    expect(Date.now() - at).toBeGreaterThanOrEqual(2_500);
  }, 10_000);

  it("leaves nothing running after quitting, even what ignores SIGTERM", async () => {
    const other = mkdtempSync(join(tmpdir(), "klein-run-"));
    try {
      const stubborn = run(dir, "trap '' TERM; echo ready; sleep 30");
      const polite = run(other, "sleep 30");
      await vi.waitFor(() => expect(stubborn.output()).toBe("ready\n"));
      await tools.killAllRuns(300);
      expect(await stubborn.ended).toMatchObject({ signal: "SIGKILL" });
      expect(await polite.ended).toMatchObject({ signal: "SIGTERM" });
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  it("reports a shell that can't start as a failure to start", async () => {
    process.env["SHELL"] = join(dir, "no-such-shell");
    try {
      const started = run(dir, "echo hi");
      const end = await started.ended;
      expect(end).toMatchObject({ exitCode: null, failed: true });
      expect(started.output()).toMatch(/ENOENT/);
    } finally {
      process.env["SHELL"] = "/bin/sh";
    }
  });

  it("stops what runs in a folder that goes away, and forgets it", async () => {
    const started = run(dir, "sleep 30", "project-a");
    expect(tools.liveRunProjects()).toEqual(["project-a"]);
    const stopped = tools.stopRunsIn(dir);
    expect(tools.liveRunProjects()).toEqual([]);
    await stopped;
    expect(await started.ended).toMatchObject({ stopped: true });
    expect(tools.currentRun(dir)).toBeNull();
  });

  it("stops what runs anywhere inside a worktree that goes away, and leaves the rest", async () => {
    const { mkdirSync, symlinkSync } = await import("node:fs");
    const top = join(dir, "wt");
    mkdirSync(join(top, "apps", "web"), { recursive: true });
    mkdirSync(join(dir, "wt-sibling"));
    // Reached through a link, as a worktree root under a symlinked home would be.
    symlinkSync(top, join(dir, "wt-link"));
    const inside = run(join(dir, "wt-link", "apps", "web"), "sleep 30");
    const sibling = run(join(dir, "wt-sibling"), "sleep 30");
    await tools.stopRunsUnder(top);
    expect(await inside.ended).toMatchObject({ stopped: true });
    expect(tools.currentRun(join(dir, "wt-sibling"))?.end).toBeUndefined();
    tools.killRun(sibling.runId);
    await sibling.ended;
  });

  it("waits for what runs in a folder to be gone, killing what ignores SIGTERM", async () => {
    const started = run(dir, "trap '' TERM; echo ready; sleep 30");
    await vi.waitFor(() => expect(started.output()).toBe("ready\n"));
    let ended = false;
    void started.ended.then(() => (ended = true));
    await tools.stopRunsIn(dir, 300);
    expect(ended).toBe(true);
    expect(await started.ended).toMatchObject({ signal: "SIGKILL", stopped: true });
  });
});
