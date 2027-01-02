import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WS from "ws";
import { connect, RemoteError, type KleinClient } from "@klein-kit/client";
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
const setupEnded = vi.fn();
const asks = vi.fn();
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
  for (const mock of [confirm, setupEnded, asks]) mock.mockClear();
  fleet = new Machines({
    profile: base, directory: join(base, "machine"), store, registry: { get, require: get, list: () => connections } as unknown as FleetOptions["registry"],
    incoming: () => undefined, active: () => 0, emit: vi.fn(), confirm, finished: vi.fn(), setupEnded, asks,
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
  const request = { projectId: project.id, provider: "codex" as const, connectionId: "local" };
  await expect(fleet.prepare({ ...request, execution: { machine: "peer" } }, "full-auto")).rejects.toThrow(/submodule/);
  chat.worktree = { path: source, branch: "isolated", base: "main" };
  await expect(fleet.prepare({ ...request, startedBy: chat.id }, "full-auto")).rejects.toThrow(/submodule/);
  expect(fleet.reserved.size).toBe(0);
  expect(await remote.request("workspace.list", {})).toEqual([]);
}, 15000);

it("allows delegated threads however many agents are at work", async () => {
  fleet.options.active = () => 11;
  const request = { projectId: project.id, provider: "codex" as const, connectionId: "local", startedBy: chat.id };
  const thread = await fleet.prepare(request, "ask");
  try {
    expect(thread?.connectionId).toBe("local");
    expect(await run("list_machines", {})).toMatchObject({
      machines: expect.arrayContaining([expect.objectContaining({ id: "local", agents: 11, slots: "unlimited" })]),
    });
  } finally { thread?.release(); }
});

it("keeps work here under load unless another computer is named, and offers paired ones to every project", async () => {
  const available = availableMachine();
  const status = vi.spyOn(fleet.local, "status").mockResolvedValue({ ...available });
  vi.spyOn(server.machine, "status").mockResolvedValue(available);
  status.mockResolvedValue({ ...available, cpuPercent: 99, pressure: "overloaded", reasons: ["CPU 99%"] });
  await fleet.refresh();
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

  // An older Klein let a project or chat pick a computer. That is not a name in the request.
  const named = { ...request, execution: { machine: "Desktop" } };
  const picked = await fleet.prepare(named, "ask");
  try {
    expect(picked?.connectionId).toBe("peer");
    expect(await readFile(join(picked!.isolated!.link.workspace.cwd, "note"), "utf8")).toBe("dirty");
  } finally { picked?.release(); }
  fleet.views.get("peer")!.providers = [];
  await expect(fleet.prepare(named, "ask")).rejects.toThrow(/Agent unavailable/);
  expect(fleet.reserved.size).toBe(0);
}, 15000);

it("opens records from before Machines was one page, keeping only what is still a choice", async () => {
  const old = {
    settings: {
      hostCompute: false, notifications: true, target: "auto", preferRemoteOnBattery: 40, chats: { a: "peer" },
      budget: { maxTasks: 2, maxCpu: 50, specialties: ["build"] }, wake: { peer: { mac: "00:11:22:33:aa:bb" } },
      projects: { p: { target: "peer", shareWith: ["peer"], trusted: { peer: "id" }, extras: ["data.json"], setup: "make" }, q: { shareWith: ["peer"], extras: [] } },
    },
    jobs: [{ id: "job", connectionId: "peer", projectId: "p", chatId: "a", startedAt: 1, timingKey: "x", setupMs: 5 }],
    workspaces: [{ id: "copy", connectionId: "peer" }], pending: [], history: { x: { peer: [1] } },
  };
  await writeFile(join(base, "machines.json"), JSON.stringify(old));
  const state = new MachineState(base);
  expect(state.error).toBeUndefined();
  expect(state.data.settings).toEqual({ hostCompute: false, secrets: {} });
  // For the projects' own setup, once.
  expect(state.earlier).toEqual({ p: { extras: ["data.json"], setup: "make" } });
  expect(state.data.jobs).toHaveLength(1);
  expect(state.data.workspaces).toHaveLength(1);
  await state.save();
  const saved = new MachineState(base);
  expect(saved.data).toEqual(state.data);
  expect(saved.earlier).toEqual({});
});

it("sends nothing to a paired computer that allows chats only, and nothing from here once it is replaced", async () => {
  const request = vi.spyOn(remote, "request");
  const sent = () => request.mock.calls.filter(([method]) => method !== "machine.status").map(([method]) => method);
  const status = vi.spyOn(server.machine, "status").mockResolvedValue({ ...availableMachine(), compute: false });
  vi.spyOn(fleet.local, "status").mockResolvedValue(availableMachine());
  approve = true;
  const launch = { provider: "codex" as const, connectionId: "local", projectId: project.id, execution: { machine: "peer" } };
  await expect(fleet.prepare(launch, "ask")).rejects.toThrow(/Allows chats only/);
  await expect(run("run_remote", { machine: "peer", command: "true" })).rejects.toThrow(/Allows chats only/);
  expect(sent()).toEqual([]);

  // It allows work again, but another computer answers for it by the time the files would go.
  status.mockImplementation(async () => {
    conn.fingerprint = "replaced";
    return availableMachine();
  });
  fleet.views.get("peer")!.sampledAt = 0;
  await expect(fleet.prepare(launch, "ask")).rejects.toThrow(/no longer the computer you paired/);
  expect(sent()).toEqual([]);
  expect(fleet.reserved.size).toBe(0);
  request.mockRestore();
});

it("checks approval, executes in a worktree, fetches artifacts and safely applies and undoes", async () => {
  const args = {
    machine: "Desktop", artifacts: ["note"], request_id: "unique",
    command: `node -e "const fs=require('fs'); process.stdout.write(fs.readFileSync('note')); fs.writeFileSync('note','updated')"`,
  };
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
  const launch = { provider: "codex" as const, connectionId: "local", projectId: project.id, execution: { machine: "peer" } };
  const prepared = await fleet.prepare(launch, "ask");
  expect(prepared?.connectionId).toBe("peer");
  expect(fleet.reserved.get("peer")).toBe(1);
  prepared!.release();
  prepared!.release();
  expect(fleet.reserved.size).toBe(0);
  const workspace = prepared!.isolated!.link.workspace;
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
  expect(() => fleet.assertChat(restored)).toThrow(/no longer the computer/);
  await expect(fleet.review(workspace.id)).rejects.toThrow(/no longer the computer/);
}, 15000);

it("browses remote files in chunks while excluding credentials, links and traversal", async () => {
  const { link } = await fleet.isolate(fleet.source(project.id), "peer", "Test");
  const cwd = link.workspace.cwd;
  store.relocateChat(chat.id, "peer", "context");
  store.updateChat(chat.id, { execution: { id: link.id, cwd } });
  const query = { chatId: chat.id, path: "" };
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
  await expect(fleet.files({ ...query, chatId: "gone" })).rejects.toThrow();
}, 15000);

it("finds files to mention in a chat's folder on a paired computer", async () => {
  await mkdir(join(source, "src", "pages"), { recursive: true });
  await mkdir(join(source, "node_modules", "pages"), { recursive: true });
  await writeFile(join(source, "src", "pages", "about.ts"), "");
  await writeFile(join(source, "node_modules", "pages", "about.js"), "");
  const target = { projectId: project.id, chatId: chat.id };
  expect(await fleet.findFiles(target, "about")).toBeUndefined();
  store.relocateChat(chat.id, "peer", "context");
  const request = vi.spyOn(remote, "request");
  const paths = async (query: string) => (await fleet.findFiles(target, query))?.map((match) => match.path);
  expect(await paths("about")).toEqual(["src/pages/about.ts"]);
  // One listing serves what is typed next.
  const asked = request.mock.calls.length;
  expect(await paths("")).toEqual(expect.arrayContaining(["note", "src/pages/about.ts"]));
  expect(await paths(".env")).toEqual([]);
  expect(request.mock.calls.length).toBe(asked);
  // Out of reach, it says so rather than dial.
  conn.status = "closed";
  await expect(fleet.findFiles(target, "about")).rejects.toThrow("Desktop isn't connected.");
  expect(request.mock.calls.length).toBe(asked);
}, 15_000);

it("sets a worktree up as the project says, and asks before files that look like secrets leave", async () => {
  await writeFile(join(source, ".gitignore"), "data.json\n.env.local\nbig/\n");
  await writeFile(join(source, "data.json"), "{}");
  await writeFile(join(source, ".env.local"), "KEY=1");
  await writeFile(join(source, ".env.example"), "KEY=");
  await mkdir(join(source, "big"));
  await Promise.all(Array.from({ length: 40 }, (_, i) => writeFile(join(source, "big", String(i)), "x")));
  store.setProjectSetup(project.id, { copy: [".env*", "data.json", "big/"], command: "echo ready > made" });
  const at = (cwd: string, name: string) => readFile(join(cwd, name), "utf8").catch(() => undefined);
  const make = () => fleet.isolate(fleet.source(project.id), "peer", "Chat");

  const first = await make();
  const { cwd } = first.link.workspace;
  expect(first.command).toBe("echo ready > made");
  expect(first.report).toMatchObject({ computer: "Desktop", workspaceId: first.link.id, copied: [".env.example", "data.json"],
    failed: [expect.stringMatching(/^big: another computer gets at most 32/)], withheld: { files: [".env", ".env.local"] } });
  expect(await at(cwd, "data.json")).toBe("{}");
  expect(await at(cwd, ".env")).toBeUndefined();
  expect((await fleet.review(first.link.id)).files).toEqual([]);

  // The command runs there, is no notification of its own, and says how it ended.
  const job = await fleet.startSetup(first.link, chat.id, first.command);
  await vi.waitFor(() => expect(setupEnded).toHaveBeenCalledWith(job, { exitCode: 0 }), 10_000);
  expect((await at(cwd, "made"))?.trim()).toBe("ready");
  expect(fleet.options.finished).not.toHaveBeenCalled();

  const second = await make();
  expect(await fleet.answerSecrets(first.link.id, true)).toEqual({ files: [".env", ".env.local"] });
  expect(await at(cwd, ".env")).toBe("private");
  expect(await at(cwd, ".env.local")).toBe("KEY=1");
  await vi.waitFor(async () => expect(await at(second.link.workspace.cwd, ".env.local")).toBe("KEY=1"));
  expect((await fleet.review(first.link.id)).files).toEqual(["made"]);
  await expect(fleet.answerSecrets(second.link.id, false)).rejects.toThrow(/already/);
  const later = await make();
  expect(later.report.withheld).toBeUndefined();
  expect(later.report.copied).toContain(".env.local");

  // Another computer under the same name is asked about again.
  conn.fingerprint = "replaced";
  expect((await make()).report.withheld).toEqual({ files: [".env", ".env.local"] });
}, 30_000);

it("keeps the question open while the computer is out of reach, and says when its Klein is too old", async () => {
  const { link } = await fleet.isolate(fleet.source(project.id), "peer", "Chat");
  const request = vi.spyOn(remote, "request").mockRejectedValueOnce(new Error("Connection lost."));
  await expect(fleet.answerSecrets(link.id, true)).rejects.toThrow("Connection lost");
  expect(link.withheld?.files).toEqual([".env"]);
  request.mockRejectedValueOnce(new Error('unknown op "workspace.add"'));
  expect(await fleet.answerSecrets(link.id, true)).toEqual({ files: [], error: expect.stringMatching(/Desktop is too old/) });
  request.mockRestore();
  // Answered all the same: the next worktree gets them the way every version takes.
  const next = await fleet.isolate(fleet.source(project.id), "peer", "Chat");
  expect(next.report.copied).toEqual([".env"]);
  expect(await readFile(join(next.link.workspace.cwd, ".env"), "utf8")).toBe("private");
}, 15_000);

it("copies ignored files within one computer without asking", async () => {
  await writeFile(join(source, ".gitignore"), ".env.local\n");
  await writeFile(join(source, ".env.local"), "KEY=1");
  for (const connectionId of ["local", "peer"]) {
    const owner = connectionId === "local" ? project : store.ensureProject(source, connectionId);
    const { link, report } = await fleet.isolate({ projectId: owner.id, connectionId, cwd: source }, connectionId, "Chat");
    expect(report.withheld).toBeUndefined();
    expect(report.copied.sort()).toEqual([".env", ".env.local"]);
    expect(await readFile(join(link.workspace.cwd, ".env.local"), "utf8")).toBe("KEY=1");
    expect((await fleet.review(link.id)).files).toEqual([]);
  }
}, 15_000);

it("lists a worktree no chat uses, with whether its changes were applied, and never one that is in use", async () => {
  const { link } = await fleet.isolate(fleet.source(project.id), "peer", "Command");
  const clean = { workspaceId: link.id, computer: "Desktop", projectId: project.id, dirty: false };
  expect(await fleet.unused()).toMatchObject([clean]);
  await writeFile(join(link.workspace.cwd, "note"), "result");
  expect(await fleet.unused()).toMatchObject([{ ...clean, dirty: true }]);
  const { from, to } = await fleet.review(link.id);
  await fleet.apply({ id: link.id, from, to });
  expect(await fleet.unused()).toMatchObject([clean]);
  store.updateChat(chat.id, { execution: { id: link.id, cwd: link.workspace.cwd }, archived: true });
  expect(await fleet.unused()).toEqual([]);
  // Removing the project archives its chats, which keep their worktree.
  store.removeProject(project.id);
  expect(await fleet.unused()).toEqual([]);
  store.restoreProject(project.id);
  delete store.chat(chat.id)!.execution;
  // A project opened inside the worktree works there too, also once it is removed, as long as it has chats.
  const inside = store.ensureProject(join(link.workspace.cwd, "sub"), "peer");
  expect(await fleet.unused()).toEqual([]);
  await expect(fleet.discard(link.id)).rejects.toThrow("still works in this worktree");
  store.createChat({ projectId: inside.id, connectionId: "peer", provider: "codex" });
  store.removeProject(inside.id);
  expect(await fleet.unused()).toEqual([]);
  for (const id of store.chatIdsForProject(inside.id)) store.deleteChat(id);
  expect(await fleet.unused()).toMatchObject([clean]);
  conn.status = "closed";
  expect(await fleet.unused()).toEqual([]);
}, 15_000);

it("runs a repository's own setup command on another computer only once it is allowed", async () => {
  await mkdir(join(source, ".klein"));
  await writeFile(join(source, ".klein", "worktree.json"), JSON.stringify({ copy: [], setup: "touch made" }));
  approve = true;
  const command = { machine: "peer", command: "ls" };
  const held = await run("run_remote", { ...command, request_id: "a" }) as { job_id: string; notes?: string[] };
  expect(held.notes?.join("\n")).toMatch(/\.env[\s\S]*touch made/);
  expect(asks).toHaveBeenCalledWith(chat.id, expect.objectContaining({ withheld: { files: [".env"] }, untrusted: "touch made" }));
  expect((await fleet.wait("peer", await fleet.job({ connectionId: "peer", id: held.job_id }))).output).not.toContain("made");
  store.setProjectSetup(project.id, null, "touch made");
  const allowed = await run("run_remote", { ...command, request_id: "b" }) as { job_id: string };
  expect((await fleet.wait("peer", await fleet.job({ connectionId: "peer", id: allowed.job_id }))).output).toContain("made");
}, 20_000);

it("reads the images an agent looked at on a paired computer, wherever they are on it", async () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(600 * 1024, 7)]);
  const shots = join(base, "elsewhere", "shots");
  await mkdir(shots, { recursive: true });
  await writeFile(join(shots, "wide.png"), png);
  await writeFile(join(source, "near.png"), png);
  await writeFile(join(shots, "fake.png"), "not an image");
  await writeFile(join(shots, "notes.txt"), png);
  store.relocateChat(chat.id, "peer", "context");
  for (const path of [join(shots, "wide.png"), "near.png", "../elsewhere/shots/wide.png"]) {
    const image = await fleet.image(chat.id, path);
    expect(image?.mime).toBe("image/png");
    expect(Buffer.from(image!.bytes)).toEqual(png);
  }
  for (const path of [join(shots, "gone.png"), join(shots, "fake.png"), join(shots, "notes.txt"), ""]) {
    expect(await fleet.image(chat.id, path)).toBeNull();
  }
  const request = vi.spyOn(remote, "request");
  request.mockRejectedValue(new RemoteError("BAD_REQUEST", "Enable background compute on this host."));
  expect(await fleet.image(chat.id, "near.png")).toBeNull();
  // Out of reach isn't an answer: the caller asks again later.
  request.mockRejectedValue(new RemoteError("CONNECTION_LOST", "offline"));
  await expect(fleet.image(chat.id, "near.png")).rejects.toThrow("offline");
  request.mockRestore();
  // No more than a few at once, and a refused one doesn't hold up the rest.
  let busy = 0, most = 0;
  const ask = remote.request.bind(remote);
  const counted = vi.spyOn(remote, "request").mockImplementation((async (op: string, params: unknown) => {
    most = Math.max(most, ++busy);
    try { return await ask(op as never, params as never); } finally { busy--; }
  }) as typeof remote.request);
  const many = await Promise.all(Array.from({ length: 9 }, (_, i) => fleet.image(chat.id, i % 3 ? "near.png" : "gone.png")));
  expect(many.filter((image) => image !== null)).toHaveLength(6);
  expect(most).toBe(3);
  counted.mockRestore();
}, 15000);

it("uses the last synced copy for offline review and recovery without editing either original", async () => {
  const { link: work } = await fleet.isolate(fleet.source(project.id), "peer", "Chat");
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

it("keeps terminal handles on their original transport and rejects a chat from another machine", async () => {
  if (process.platform !== "win32") vi.stubEnv("SHELL", "/bin/sh");
  const call = machineHandlers(fleet, { move: vi.fn(), artifact: vi.fn(), download: vi.fn() }, vi.fn());
  const params = { connectionId: "peer", cols: 80, rows: 24 };
  const request = vi.spyOn(remote, "request");
  try {
    await expect(call(null, "terminal.open", { ...params, chatId: chat.id })).rejects.toThrow("no longer runs");
    const capabilities = vi.spyOn(remote, "serverCapabilities", "get").mockReturnValueOnce(new Set());
    await expect(call(null, "terminal.open", params)).rejects.toThrow("Update Klein");
    capabilities.mockRestore();
    expect(request).not.toHaveBeenCalled();
    const { id } = await call(null, "terminal.open", params);
    expect(server.machine.terminals.active).toBe(1);
    const route = vi.spyOn(fleet, "client").mockRejectedValue(new Error("The computer changed."));
    // Selecting another machine cannot reroute input or replace a live shell.
    // Split, so that what was typed doesn't pass for the answer. cmd keeps quotes and drops "^".
    await call(null, "terminal.write", { id, data: process.platform === "win32" ? "echo hel^lo\r" : "echo hel''lo\r" });
    let output = "";
    while (!output.includes("hello")) output += (await call(null, "terminal.read", { id })).data;
    // Typing and output travel without a question and an answer each.
    expect(request.mock.calls.map(([op]) => op)).toEqual(["terminal.open"]);
    await call(null, "terminal.resize", { id, cols: 100, rows: 30 });
    expect(request).toHaveBeenLastCalledWith("terminal.resize", { id: expect.not.stringMatching(id), cols: 100, rows: 30 }, { wait: false });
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
