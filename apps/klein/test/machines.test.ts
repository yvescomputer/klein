import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WS from "ws";
import { connect, type KleinClient } from "@klein-kit/client";
import { startServer, type KleinServer } from "@klein-kit/server";
import type { ConnectionInfo, Project } from "../src/shared/ipc.js";
import { Machines } from "../src/main/machines.js";
import { executionHint, machineTool } from "../src/main/machine-tools.js";
import { machineHandlers } from "../src/main/machines-ipc.js";
import { checkedSettings, MachineState } from "../src/main/machine-state.js";
import type { FleetOptions } from "../src/main/machine-fleet.js";
import type { ChatRecord } from "../src/main/store.js";
import { WorkspaceStore, closeStores } from "./stores.js";

vi.mock("electron", () => ({ safeStorage: { isEncryptionAvailable: () => false } }));
let base: string;
let source: string;
let project: Project;
let chat: ChatRecord;
let remote: KleinClient;
let server: KleinServer;
let fleet: Machines;
let store: WorkspaceStore;
let conn: ConnectionInfo;
let approve = false;
const confirm = vi.fn(async () => approve);
const signal = new AbortController().signal;

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "klein-machines-"));
  source = join(base, "project");
  await mkdir(source);
  execFileSync("git", ["init", "-q"], { cwd: source });
  await writeFile(join(source, "note"), "dirty");
  await writeFile(join(source, ".env"), "private");
  server = await startServer({ port: 0, machine: { allowCompute: () => true, directory: join(base, "peer") } });
  remote = await connect(server.url, { token: server.token, webSocket: (url, init) => new WS(url, init.protocols, init as WS.ClientOptions) });
  store = new WorkspaceStore(base);
  project = store.ensureProject(source);
  chat = store.createChat({ projectId: project.id, connectionId: "local", provider: "codex", transcript: [{ role: "user", text: "run tests" }] });
  conn = { id: "peer", label: "Desktop", kind: "remote", status: "connected", url: server.url };
  const connections: ConnectionInfo[] = [{ id: "local", label: "Laptop", kind: "local", status: "connected" }, conn];
  const get = (id: string) => ({
    info: connections.find((entry) => entry.id === id), client: async () => id === "peer" ? remote : undefined,
    detect: async () => [{ provider: "codex", installed: true, authenticated: true }],
    listProjects: async () => [], listSessions: async () => [], permissionModes: async () => undefined,
  });
  approve = false;
  confirm.mockClear();
  fleet = new Machines({
    profile: base, directory: join(base, "machine"), store, registry: { get, require: get, list: () => connections } as unknown as FleetOptions["registry"],
    incoming: () => undefined, alert: vi.fn(), active: () => [], emit: vi.fn(), confirm, finished: vi.fn(),
    power: () => ({}), counterpart: async () => null,
  });
});
afterEach(async () => {
  await fleet?.close();
  store?.flush();
  closeStores();
  await remote?.close();
  await server?.close();
  // Windows keeps a closed shell's folder busy for a moment.
  await rm(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});
const share = () => fleet.configure({ projects: { [project.id]: { extras: [], shareWith: ["peer"] } } });
const run = (tool: string, args: Record<string, unknown>, mode: "ask" | "read-only" | "full-auto" = "ask", chatId = chat.id) =>
  machineTool(fleet, async () => [], { chatId, mode }, tool, args, signal);

function availableMachine() {
  return {
    platform: process.platform, arch: process.arch, cpus: 4, cpuPercent: 8, memoryTotal: 8, memoryAvailable: 4,
    agents: 0, commands: 0, slots: 2, pressure: "available" as const, reasons: [], tools: ["git"],
    specialties: [], sampledAt: Date.now(), compute: true,
  };
}

it.each(["tracked", "untracked"])("refuses to transfer a project with a %s nested repository", async (kind) => {
  const nested = join(source, "course");
  execFileSync("git", ["init", "-q", nested]);
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.org", "-c", "commit.gpgsign=false",
    "commit", "-qm", "initial", "--allow-empty"], { cwd: nested });
  if (kind === "tracked") execFileSync("git", ["add", "--no-warn-embedded-repo", "course"], { cwd: source });
  const available = availableMachine();
  vi.spyOn(fleet.local, "status").mockResolvedValue({ ...available });
  vi.spyOn(server.machine, "status").mockResolvedValue(available);
  await share();
  const request = { projectId: project.id, provider: "codex" as const, connectionId: "local" };
  await expect(fleet.prepare({ ...request, execution: { machine: "peer" } }, "full-auto")).rejects.toThrow(/submodule/);
  chat.worktree = { path: source, branch: "isolated", base: "main" };
  await expect(fleet.prepare({ ...request, startedBy: chat.id }, "full-auto")).rejects.toThrow(/submodule/);
  expect(fleet.reserved.size).toBe(0);
  expect(await remote.request("workspace.list", {})).toEqual([]);
}, 15000);

it("allows delegated threads past eight active agents unless the host sets a limit", async () => {
  fleet.options.active = () => Array.from({ length: 11 }, (_, i) => ({ id: String(i), title: "Task", provider: "codex" }));
  const request = { projectId: project.id, provider: "codex" as const, connectionId: "local", startedBy: chat.id };
  const thread = await fleet.prepare(request, "ask");
  try {
    expect(thread?.connectionId).toBe("local");
    expect(await run("list_machines", {})).toMatchObject({
      machines: expect.arrayContaining([expect.objectContaining({ id: "local", agents: 11, slots: "unlimited" })]),
    });
    expect(fleet.preview({ projectId: project.id })[0]?.reason).toContain("No task limit");
  } finally { thread?.release(); }
  await fleet.configure({ budget: { maxTasks: 11 } });
  await expect(fleet.prepare(request, "ask")).rejects.toThrow("Task limit reached");
});

it("alerts on sustained overload and keeps work here unless another computer is picked", async () => {
  // Sharing takes the first sample. Start both machines at rest even on a
  // saturated CI runner, so only the three deliberate samples count.
  const available = availableMachine();
  const status = vi.spyOn(fleet.local, "status").mockResolvedValue({ ...available });
  vi.spyOn(server.machine, "status").mockResolvedValue(available);
  await share();
  const local = fleet.views.get("local")!;
  status.mockResolvedValue({ ...available, cpuPercent: 99, pressure: "overloaded", reasons: ["CPU 99%"] });
  for (let sample = 0; sample < 3; sample++) {
    expect(fleet.options.alert).not.toHaveBeenCalled();
    local.history.at(-1)!.at -= 4000;
    await fleet.refresh();
  }
  expect(fleet.options.alert).toHaveBeenCalledWith("CPU 99%", "local");
  const isolate = vi.spyOn(fleet, "isolate");
  const chatRequest = { projectId: project.id, provider: "codex" as const, connectionId: "local" };
  expect(await fleet.prepare(chatRequest, "ask")).toBeUndefined();
  const request = { ...chatRequest, startedBy: chat.id };
  // An agent may still ask for Klein's old automatic pick by name.
  for (const execution of [undefined, {}, executionHint({ machine: "auto" }), executionHint({ machine: "prefer-remote" })]) {
    const thread = await fleet.prepare({ ...request, ...(execution && { execution }) }, "ask");
    expect(thread).toMatchObject({ connectionId: "local" });
    thread?.release();
  }
  expect(isolate).not.toHaveBeenCalled();
  expect(await run("list_machines", {})).toMatchObject({ eligible: ["local", "peer"], remote_commands: ["peer"] });
  expect(await run("list_machines", {}, "read-only")).toMatchObject({ remote_commands: [] });

  await fleet.configure({ chats: { [chat.id]: "peer" } });
  const picked = await fleet.prepare(request, "ask");
  try {
    expect(picked?.connectionId).toBe("peer");
    expect(await readFile(join(picked!.link!.workspace.cwd, "note"), "utf8")).toBe("dirty");
  } finally { picked?.release(); }
  fleet.views.get("peer")!.providers = [];
  await expect(fleet.prepare(request, "ask")).rejects.toThrow(/Agent unavailable/);
  expect(fleet.reserved.size).toBe(0);
}, 15000);

it("reads settings saved with automatic placement as no pick", () => {
  const saved = { ...fleet.settings, target: "auto", preferRemoteOnBattery: 40, chats: { a: "prefer-remote", b: "peer" },
    projects: { p: { target: "auto", shareWith: ["peer"], extras: [] }, q: { target: "peer", shareWith: ["peer"], extras: [] } } };
  const settings = checkedSettings(saved);
  expect(settings).not.toHaveProperty("target");
  expect(settings).not.toHaveProperty("preferRemoteOnBattery");
  expect(settings.chats).toEqual({ b: "peer" });
  expect(settings.projects).toEqual({ p: { shareWith: ["peer"], extras: [] }, q: { target: "peer", shareWith: ["peer"], extras: [] } });
});

it("checks consent and approval, executes in an isolated snapshot, fetches artifacts and safely applies and undoes", async () => {
  const args = {
    machine: "Desktop", artifacts: ["note"], request_id: "unique",
    command: `node -e "const fs=require('fs'); process.stdout.write(fs.readFileSync('note')); fs.writeFileSync('note','updated')"`,
  };
  await expect(run("run_remote", args)).rejects.toThrow(/sharing/);
  await share();
  const available = await run("list_machines", {}) as { eligible: string[] };
  expect(available.eligible).toContain("peer");
  await expect(run("run_remote", args, "read-only")).rejects.toThrow(/cannot run/);
  await expect(run("run_remote", args)).rejects.toThrow(/declined/);
  expect(confirm).toHaveBeenCalledTimes(1);
  approve = true;
  const first = run("run_remote", args);
  await expect(run("run_remote", { ...args, command: "false" })).rejects.toThrow(/fresh request id/);
  const created = await first as { job_id: string; workspace_id: string };
  const params = { connectionId: "peer", id: created.job_id };
  const result = await fleet.wait("peer", await fleet.job(params));
  expect(result).toMatchObject({ status: "completed", output: "dirty" });
  expect(await readFile(join(source, "note"), "utf8")).toBe("dirty");
  expect((await fleet.artifact({ ...params, name: "note" })).toString()).toBe("updated");
  expect(await run("run_remote", args)).toMatchObject({ job_id: created.job_id });
  await expect(run("run_remote", { ...args, artifacts: ["other"] })).rejects.toThrow(/fresh request id/);
  expect(fleet.snapshot().jobs).toHaveLength(1);
  expect(fleet.preview({ projectId: project.id, machine: "peer", command: args.command }).find((item) => item.id === "peer")?.estimateMs).toBeGreaterThan(0);
  const another = store.createChat({ projectId: project.id, connectionId: "local", provider: "codex" });
  await expect(run("remote_job", { job_id: created.job_id }, "ask", another.id)).rejects.toThrow(/this chat/);
  expect(await run("remote_changes", { job_id: created.job_id })).toMatchObject({ files: ["note"] });
  const id = created.workspace_id;
  const { from, to } = await fleet.review(id);
  await writeFile(join(source, "note"), "intervening");
  expect((await fleet.apply({ id, from, to })).conflicts).toEqual(["note"]);
  await writeFile(join(source, "note"), "dirty");
  expect((await fleet.apply({ id, from, to })).conflicts).toEqual([]);
  expect(await readFile(join(source, "note"), "utf8")).toBe("updated");
  await fleet.apply({ id, from: to, to: from, undo: true });
  expect(await readFile(join(source, "note"), "utf8")).toBe("dirty");
  await fleet.discard(id);
  expect(fleet.snapshot().workspaces).toHaveLength(0);
  expect(new MachineState(base).data.jobs[0]?.summary?.status).toBe("completed");
}, 20000);

it("keeps chat identity, folder context and project together across a restart and invalidates a replaced peer", async () => {
  await share();
  const launch = { provider: "codex" as const, connectionId: "local", projectId: project.id, execution: { machine: "peer" } };
  const prepared = await fleet.prepare(launch, "ask");
  expect(prepared?.connectionId).toBe("peer");
  expect(fleet.reserved.get("peer")).toBe(1);
  prepared!.release();
  prepared!.release();
  expect(fleet.reserved.size).toBe(0);
  const workspace = prepared!.link!.workspace;
  const record = store.relocateChat(chat.id, "peer", "seed");
  record.execution = { id: workspace.id, cwd: workspace.cwd };
  store.save();
  store.flush();
  const saved = new WorkspaceStore(base);
  const restored = saved.chat(chat.id)!;
  expect(restored).toMatchObject({ projectId: project.id, connectionId: "peer", forkContext: "seed", execution: record.execution });
  expect(saved.chatProject(restored)?.path).toBe(workspace.cwd);
  expect(saved.project(project.id)?.path).toBe(source);
  expect(saved.summary(chat.id)?.execution).toEqual(record.execution);
  await expect(fleet.discard(workspace.id)).rejects.toThrow(/chat/);
  conn.fingerprint = "replaced";
  expect(() => fleet.assertChat(restored)).toThrow(/replaced/);
  await expect(fleet.review(workspace.id)).rejects.toThrow(/replaced/);
  await expect(fleet.isolate(fleet.source(project.id), "peer", "No transfer")).rejects.toThrow(/sharing/);
  await fleet.refresh();
  expect(fleet.settings.projects[project.id]?.shareWith).toEqual([]);
  await expect(fleet.prepare(launch, "ask")).rejects.toThrow(/sharing/);
}, 15000);

it("browses remote files in chunks while excluding credentials, links and traversal", async () => {
  await share();
  const link = await fleet.isolate(fleet.source(project.id), "peer", "Test");
  const cwd = link.workspace.cwd;
  const query = { connectionId: "peer", cwd, path: "" };
  const bytes = Buffer.alloc(741000, 65);
  await writeFile(join(cwd, "large"), bytes);
  await writeFile(join(cwd, ".env"), "hidden");
  await symlink(source, join(cwd, "escape"));
  const { entries } = await fleet.files(query);
  expect(entries.map((e) => e.name)).toEqual(["large", "note"]);
  for (const path of [".git/config", ".env", "../note", "escape/note", "/etc/passwd"]) {
    await expect(fleet.download({ ...query, path })).rejects.toThrow();
  }
  expect(await fleet.previewFile({ ...query, path: "large" })).toMatchObject({ size: bytes.length, truncated: true });
  expect(await fleet.download({ ...query, path: "large" })).toEqual(bytes);
  await writeFile(join(cwd, "empty"), Buffer.alloc(0));
  expect(await fleet.download({ ...query, path: "empty" })).toEqual(Buffer.alloc(0));
  await expect(fleet.files({ ...query, connectionId: "local", cwd: base })).rejects.toThrow(/Choose a project/);
}, 15000);

it("pipelines remote download chunks in parallel and aborts cleanly if the file changes or a chunk fails", async () => {
  await share();
  const link = await fleet.isolate(fleet.source(project.id), "peer", "DownloadWindow");
  const cwd = link.workspace.cwd;
  const payload = Buffer.alloc(256 * 1024 * 6 + 12345);
  for (let i = 0; i < payload.length; i += 4096) payload.writeUInt32BE(i, i);
  await writeFile(join(cwd, "multi.bin"), payload);
  let inFlight = 0;
  let maxInFlight = 0;
  const origRequest = remote.request.bind(remote);
  const spy = vi.spyOn(remote, "request").mockImplementation((async (op: string, params: unknown, opts?: unknown) => {
    if (op === "workspace.file") {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 15));
      try {
        return await origRequest(op as never, params as never, opts as never);
      } finally {
        inFlight -= 1;
      }
    }
    return origRequest(op as never, params as never, opts as never);
  }) as typeof remote.request);
  try {
    const downloaded = await fleet.download({ connectionId: "peer", cwd, path: "multi.bin" });
    expect(downloaded.equals(payload)).toBe(true);
    expect(maxInFlight).toBeGreaterThanOrEqual(4);
    expect(inFlight).toBe(0);
    // File changed mid-download: fails cleanly without leaking in-flight work.
    let calls = 0;
    spy.mockImplementation((async (op: string, params: unknown, opts?: unknown) => {
      if (op === "workspace.file") {
        const res = await origRequest(op as never, params as never, opts as never) as { size: number; modified: number; data: string };
        if (++calls === 3) return { ...res, modified: res.modified + 1 };
        return res;
      }
      return origRequest(op as never, params as never, opts as never);
    }) as typeof remote.request);
    await expect(fleet.download({ connectionId: "peer", cwd, path: "multi.bin" })).rejects.toThrow(/File changed/);
    // Incomplete middle chunk: rejected.
    calls = 0;
    spy.mockImplementation((async (op: string, params: unknown, opts?: unknown) => {
      if (op === "workspace.file") {
        const res = await origRequest(op as never, params as never, opts as never) as { size: number; modified: number; data: string };
        if (++calls === 2) return { ...res, data: Buffer.from("short").toString("base64") };
        return res;
      }
      return origRequest(op as never, params as never, opts as never);
    }) as typeof remote.request);
    await expect(fleet.download({ connectionId: "peer", cwd, path: "multi.bin" })).rejects.toThrow(/Incomplete download/);
  } finally {
    spy.mockRestore();
  }
}, 15000);

it("uses the last synced copy for offline review and recovery without editing either original", async () => {
  await share();
  const work = await fleet.isolate(fleet.source(project.id), "peer", "Chat");
  fleet.bind(work, chat.id);
  store.relocateChat(chat.id, "peer", "context");
  store.updateChat(chat.id, { execution: { id: work.id, cwd: work.workspace.cwd } });
  await writeFile(join(work.workspace.cwd, "note"), "completed turn");
  await fleet.checkpoint(work.id);
  expect(work.checkpoint?.tree).toBeTruthy();
  await writeFile(join(work.workspace.cwd, "note"), "unsynced");
  conn.status = "closed";
  await remote.close();
  const review = await fleet.review(work.id);
  expect(review.patch).toContain("+completed turn");
  const fork = await fleet.recover(chat);
  expect(await readFile(join(fork.workspace.cwd, "note"), "utf8")).toBe("completed turn");
  expect(await readFile(join(work.workspace.cwd, "note"), "utf8")).toBe("unsynced");
  expect(await readFile(join(source, "note"), "utf8")).toBe("dirty");
  expect(chat.execution?.id).toBe(work.id);
}, 15000);
import { Workflows } from "../src/main/workflows.js";
import type { WorkflowPlan, WorkflowUpdate } from "../src/shared/ipc.js";

function runner(log: WorkflowUpdate[]) {
  return new Workflows(join(base, "worktrees"), join(base, "runs"), (e) => log.push(e),
    undefined, undefined, undefined, () => fleet);
}
const workflow = (plan: WorkflowPlan) => ({
  projectId: project.id, projectPath: source, projectName: "app", plan, mode: "full-auto" as const, worktree: false, mcpServers: [],
});

it("runs verification on two different computers, preserving the coordinator copy and per-step choices", async () => {
  await share();
  const log: WorkflowUpdate[] = [];
  const runs = runner(log);
  const plan: WorkflowPlan = { goal: "Distributed tests", retries: 0, steps: [
    { id: "a", agent: "auto", role: "verify", command: `node -e "require('fs').writeFileSync('mark','first')"`, execution: { machine: "local" } },
    { id: "b", agent: "auto", role: "verify", execution: { machine: "peer" },
      command: `node -e "const fs=require('fs'); require('assert').strictEqual(fs.readFileSync('mark','utf8'),'first'); fs.writeFileSync('mark','second')"` },
  ] };
  const start = await runs.start(workflow(plan));
  try {
    expect(start.execution).toMatchObject({ connectionId: "local" });
    await vi.waitFor(() => expect(log.find((e) => e.finished)?.finished?.status).toBe("completed"), { timeout: 7000 });
    expect(log.some((e) => e.note?.includes("Desktop"))).toBe(true);
    expect(log.some((e) => e.note?.includes("Laptop"))).toBe(true);
    expect(await readFile(join(start.cwd, "mark"), "utf8")).toBe("first");
    const peer = fleet.snapshot().workspaces.find((w) => w.connectionId === "peer")!;
    expect(await readFile(join(peer.workspace.cwd, "mark"), "utf8")).toBe("second");
    await expect(readFile(join(source, "mark"))).rejects.toThrow();
    await runs.settled();
    expect(runner([]).list()[0]?.plan).toEqual(plan);
  } finally { await runs.cancelAll(); await runs.settled(); }
}, 15000);

it("leaves a whole remote workflow running on quit and attaches to that same run after restart", async () => {
  await share();
  const events: WorkflowUpdate[] = [];
  const runs = runner([]);
  // Keep the worker alive until after detachment. A fixed sleep races slower
  // CI machines. The deadline also lets the worker exit if the test fails.
  const waitForRelease = [
    "const fs = require('fs')",
    "fs.appendFileSync('attempts', 'x')",
    "setInterval(() => { if (fs.existsSync('release')) process.exit(0) }, 50)",
    "setTimeout(() => process.exit(1), 10000)",
  ].join("; ");
  const plan: WorkflowPlan = { goal: "Offload", machine: "peer", retries: 0, steps: [
    { id: "test", agent: "auto", role: "verify", command: `node -e "${waitForRelease}"` },
  ] };
  const start = await runs.start(workflow(plan));
  expect(start.execution).toMatchObject({ connectionId: "peer", hosted: true });
  expect(runs.dir(start.runId, project.id)).toBeUndefined();
  try {
    await vi.waitFor(async () => expect(await readFile(join(start.cwd, "attempts"), "utf8")).toBe("x"), { timeout: 5000 });
    expect((await remote.listWorkflows())[0]?.status).toBe("running");
    await expect(fleet.discard(start.execution!.workspaceId!)).rejects.toThrow(/Stop the work/);
    await runs.cancelAll();
    await runs.settled();
    expect((await remote.listWorkflows())[0]?.status).toBe("running");
  } finally {
    await writeFile(join(start.cwd, "release"), "");
  }
  await vi.waitFor(async () => expect((await remote.listWorkflows())[0]?.status).toBe("completed"), { timeout: 5000 });
  const observer = runner(events);
  try {
    await observer.resume(start.runId, { projectPath: source, projectName: "app", mcpServers: [] });
    await vi.waitFor(() => expect(events.find((e) => e.finished)?.finished?.status).toBe("completed"), { timeout: 5000 });
    expect(await readFile(join(start.cwd, "attempts"), "utf8")).toBe("x");
    expect(await remote.listWorkflows()).toHaveLength(1);
    expect(observer.load([start.runId])[start.runId]?.summary.steps[0]?.status).toBe("completed");
    expect((await fleet.review(start.execution!.workspaceId!)).files).toContain("attempts");
  } finally { await observer.cancelAll(); await observer.settled(); }
}, 15000);

it("opens a panel PTY in the resolved chat folder independently of the compute budget", async () => {
  if (process.platform !== "win32") vi.stubEnv("SHELL", "/bin/sh");
  const worktree = join(base, "worktree");
  await mkdir(worktree);
  const dirFor = vi.fn(async () => worktree);
  const call = machineHandlers(fleet, { move: vi.fn(), artifact: vi.fn(), download: vi.fn() }, dirFor);
  const target = { projectId: project.id, chatId: chat.id };
  const open = () => call(null, "terminal.open", { target, cols: 80, rows: 24 });
  dirFor.mockRejectedValueOnce(new Error("Folder unavailable"));
  await expect(open()).rejects.toThrow("Folder unavailable");
  expect(fleet.panelTerminals.active).toBe(0);
  const { id, cwd } = await open();
  expect(dirFor).toHaveBeenCalledWith(target);
  expect(cwd).toBe(worktree);
  expect(fleet.local.activeCommands).toBe(0);
  expect(fleet.panelTerminals.active).toBe(1);
  await call(null, "terminal.resize", { id, cols: 92, rows: 36 });
  await call(null, "terminal.write", { id, data: "echo panel-test\r" });
  await call(null, "terminal.close", { id });
  expect(fleet.panelTerminals.active).toBe(0);
  await expect(call(null, "terminal.read", { id })).rejects.toThrow("closed");
});

it("keeps terminal handles on their original transport and rejects a project from another machine", async () => {
  if (process.platform !== "win32") vi.stubEnv("SHELL", "/bin/sh");
  const call = machineHandlers(fleet, { move: vi.fn(), artifact: vi.fn(), download: vi.fn() }, vi.fn());
  const params = { connectionId: "peer", cols: 80, rows: 24 };
  const request = vi.spyOn(remote, "request");
  try {
    await expect(call(null, "terminal.open", { ...params, projectId: project.id })).rejects.toThrow("project");
    const capabilities = vi.spyOn(remote, "serverCapabilities", "get").mockReturnValueOnce(new Set());
    await expect(call(null, "terminal.open", params)).rejects.toThrow("Update Klein");
    capabilities.mockRestore();
    expect(request).not.toHaveBeenCalled();
    const { id } = await call(null, "terminal.open", params);
    expect(server.machine.terminals.active).toBe(1);
    const route = vi.spyOn(fleet, "client").mockRejectedValue(new Error("The computer changed."));
    // Selecting another machine cannot reroute input or replace a live shell.
    await call(null, "terminal.write", { id, data: "echo hello\r" });
    expect(request).toHaveBeenCalledWith("terminal.write", { id: expect.not.stringMatching(id), data: "echo hello\r" }, { wait: false });
    await call(null, "terminal.resize", { id, cols: 100, rows: 30 });
    await call(null, "terminal.close", { id });
    expect(route).not.toHaveBeenCalled();
    expect(server.machine.terminals.active).toBe(0);
    await expect(call(null, "terminal.write", { id, data: "x" })).rejects.toThrow("closed");
    await expect(call(null, "terminal.open", params)).rejects.toThrow("changed");
    expect(fleet.local.terminals.active).toBe(0);
    route.mockRestore();
  } finally {
    request.mockRestore();
    vi.unstubAllEnvs();
  }
});
