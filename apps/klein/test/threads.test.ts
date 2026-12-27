import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BridgeClient, bridgeSocketName, resultError } from "@klein-kit/computer";
import type { ToolResult } from "@klein-kit/computer";
import type { AgentEvent, PermissionMode } from "@klein-kit/core";
import { ThreadHost } from "../src/main/threads.js";
import type { ThreadHostOptions } from "../src/main/threads.js";
import type { ChatRecord } from "../src/main/store.js";
import { NO_PROJECT, type Project, type ThreadReport, type ThreadRequest } from "../src/shared/ipc.js";
import { MAX_REPORTING_THREADS, THREAD_TOOLS } from "../src/threads-mcp/tools.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const PROJECTS: Project[] = [
  { id: "p-app", path: "/home/me/app", name: "app", color: "blue", createdAt: 0, lastOpenedAt: 0 },
  { id: "p-site", path: "/home/me/site", name: "Site", color: "green", createdAt: 0, lastOpenedAt: 0 },
];

function chat(id: string, patch: Partial<ChatRecord> = {}): ChatRecord {
  return {
    id,
    projectId: "p-app",
    connectionId: "local",
    provider: "claude",
    title: `Chat ${id}`,
    createdAt: 0,
    updatedAt: Date.UTC(2026, 9, 13),
    transcript: [
      { role: "user", text: `hello from ${id}` },
      { role: "assistant", text: `done in ${id}` },
    ],
    ...patch,
  };
}

/** A ThreadHost over a workspace of its own: `main` is the user's chat calling the tools. */
async function setup(extra: Partial<ThreadHostOptions> = {}) {
  const dir = await mkdtemp(join(tmpdir(), "klein-threads-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const chats: ChatRecord[] = [
    chat("main"),
    chat("other", { title: "Fix the login page", provider: "codex" }),
    chat("site", { projectId: "p-site", title: "Site copy", mode: "full-auto" }),
  ];
  const activity = new Map<string, { live: boolean; running: boolean; steering?: "native" | "emulated" }>();
  const requests: ThreadRequest[] = [];
  const interrupted: string[] = [];
  const host = new ThreadHost({
    mcpScript: join(dir, "threads-mcp.mjs"),
    runtimeDir: dir,
    platform: "linux",
    chats: () => chats,
    chat: (id) => chats.find((entry) => entry.id === id),
    projects: () => PROJECTS,
    modeOf: (entry) => entry.mode ?? "ask",
    activity: (id) => activity.get(id) ?? { live: false, running: false },
    interrupt: async (id) => {
      interrupted.push(id);
      return activity.get(id)?.running ?? false;
    },
    rename: (id, title) => {
      const found = chats.find((entry) => entry.id === id);
      if (found) found.title = title;
    },
    request: async (request) => {
      requests.push(request);
      if (request.kind === "send") return { chatId: request.chatId };
      const started = chat(`new-${requests.length}`, {
        projectId: request.projectId,
        provider: request.provider,
        ...(request.independent ? { spawnedFrom: request.startedBy } : { startedBy: request.startedBy }),
        transcript: [],
      });
      chats.push(started);
      activity.set(started.id, { live: true, running: true });
      return { chatId: started.id };
    },
    ...extra,
  });
  cleanups.push(() => host.close());
  const call = (tool: string, args: Record<string, unknown> = {}, mode: PermissionMode = "ask") =>
    host.call({ chatId: "main", mode }, tool, args, new AbortController().signal);
  return { host, dir, chats, activity, requests, interrupted, call };
}

function json(result: ToolResult): any {
  expect(result.isError, JSON.stringify(result)).toBeFalsy();
  const first = result.content[0];
  return JSON.parse(first?.type === "text" ? first.text : "null");
}

describe("the thread tools", () => {
  it("lists the user's threads with their status, marking the caller's own", async () => {
    const { call, activity } = await setup();
    activity.set("main", { live: true, running: true });
    activity.set("other", { live: true, running: false });
    const { threads } = json(await call("list_threads"));
    expect(threads.map((thread: { id: string }) => thread.id)).toEqual(["main", "other", "site"]);
    expect(threads[0]).toMatchObject({ id: "main", current: true, status: "working", project: "app", folder: "/home/me/app", agent: "Claude Code", started_by: "user" });
    expect(threads[1]).toMatchObject({ status: "idle", agent: "Codex" });
    expect(threads[1].current).toBeUndefined();
    expect(threads[2]).toMatchObject({ status: "asleep", project: "Site", mode: "full-auto" });

    expect(json(await call("list_threads", { project: "current" })).threads).toHaveLength(2);
    expect(json(await call("list_threads", { project: "/home/me/site/" })).threads.map((thread: { id: string }) => thread.id)).toEqual(["site"]);
    expect(json(await call("list_threads", { query: "LOGIN" })).threads.map((thread: { id: string }) => thread.id)).toEqual(["other"]);
    expect(json(await call("list_threads", { limit: 1 }))).toMatchObject({ more: 2 });
    expect(resultError(await call("list_threads", { project: "nope" }))).toBe("INVALID_ARGUMENT");
  });

  it("keeps projectless subthreads in the same group and rejects worktree requests", async () => {
    const { chats, call, requests } = await setup();
    chats[0]!.projectId = NO_PROJECT;
    expect(json(await call("list_threads", { project: "current" })).threads).toMatchObject([{ id: "main", project: null }]);
    expect(json(await call("start_thread", { prompt: "Help with this" }))).toMatchObject({ project: null });
    expect(requests[0]).toMatchObject({ projectId: NO_PROJECT, startedBy: "main", worktree: false });
    expect(resultError(await call("start_thread", { prompt: "x", worktree: true }))).toBe("INVALID_ARGUMENT");
  });

  it("takes a model by the name the user said, whoever runs it", async () => {
    const lists: Record<string, unknown[]> = {
      claude: [{ id: "opus", displayName: "Opus 5.6" }, { id: "fable", displayName: "Fable 5.2" }],
      codex: [{ id: "gpt-6.3-astra", displayName: "GPT-6.3-Astra" }, { id: "gpt-6.2-astra", displayName: "GPT-6.2-Astra" }],
      antigravity: [{ id: "claude-opus-5-5", displayName: "Claude Opus 5.5" }, { id: "gemini-4-neon", displayName: "Gemini Neon" }],
    };
    const { call, requests, chats } = await setup({
      models: async (provider) => (lists[provider] ?? []) as never,
      providers: async () => ["claude", "codex", "antigravity"].map((provider) => ({ provider, installed: true, authenticated: true })) as never,
    });
    const asked = async (args: Record<string, unknown>) => {
      json(await call("start_thread", { prompt: "Review it", ...args }));
      const last = requests.at(-1) as { provider: string; model?: string };
      return [last.provider, last.model];
    };
    expect(await asked({ model: "astra" })).toEqual(["codex", "gpt-6.3-astra"]);
    expect(await asked({ agent: "fable" })).toEqual(["claude", "fable"]);
    expect(await asked({ agent: "gemini", model: "Neon" })).toEqual(["antigravity", "gemini-4-neon"]);
    expect(await asked({ agent: "GPT" })).toEqual(["codex", undefined]);
    expect(await asked({ model: "claude" })).toEqual(["claude", undefined]);
    expect(await asked({ agent: "codex", model: "gpt-next" })).toEqual(["codex", "gpt-next"]);
    chats[0]!.provider = "codex";
    expect(await asked({ model: "opus" })).toEqual(["claude", "opus"]);
    expect(await asked({ model: "gpt-next" })).toEqual(["codex", "gpt-next"]);
  });

  it("reads a thread's latest messages in full", async () => {
    const { call, chats } = await setup();
    const reply = "x".repeat(10_000) + "\nLast finding.";
    chats[1]!.transcript.push({ role: "user", text: "again" }, { role: "assistant", text: reply });
    const read = json(await call("read_thread", { thread_id: "other", messages: 3 }));
    expect(read).toMatchObject({ id: "other", earlier_messages: 1, status: "asleep" });
    expect(read.messages.map((message: { role: string }) => message.role)).toEqual(["assistant", "user", "assistant"]);
    expect(read.messages[2].text).toBe(reply);
    expect(resultError(await call("read_thread", { thread_id: "missing" }))).toBe("NO_SUCH_THREAD");
    expect(resultError(await call("read_thread", {}))).toBe("INVALID_ARGUMENT");
  });

  it("keeps the newest reply whole even when it exceeds the history budget", async () => {
    const { call, chats } = await setup();
    const reply = "x".repeat(60_000) + "\nLast finding.";
    chats[1]!.transcript.push({ role: "assistant", text: reply });
    const read = json(await call("read_thread", { thread_id: "other" }));
    expect(read.earlier_messages).toBe(2);
    expect(read.messages).toEqual([{ role: "assistant", text: reply }]);

    chats[1]!.transcript.push({ role: "user", text: "again" });
    const next = json(await call("read_thread", { thread_id: "other" }));
    expect(next.earlier_messages).toBe(3);
    expect(next.messages).toEqual([{ role: "user", text: "again" }]);
  });

  it("starts a thread in the caller's project, agent and mode, saying who started it", async () => {
    const { call, requests } = await setup();
    const started = json(await call("start_thread", { prompt: "Write the tests" }, "accept-edits"));
    expect(started).toMatchObject({ thread_id: "new-1", project: "app", agent: "Claude Code", mode: "accept-edits", status: "working" });
    expect(requests[0]).toMatchObject({ kind: "start", projectId: "p-app", provider: "claude", mode: "accept-edits", worktree: false, startedBy: "main" });
    expect(requests[0]).toMatchObject({ shown: "Write the tests", independent: false, origin: { chatId: "main", title: "Chat main" } });
    expect((requests[0] as { text: string }).text).toMatch(/^\[This thread was started by the agent in the Klein thread “Chat main” \(id main\), not by the user, as a subthread.*\]\n\nWrite the tests$/s);

    await call("start_thread", { prompt: "Copy", project: "site", agent: "codex", worktree: true });
    expect(requests[1]).toMatchObject({ projectId: "p-site", provider: "codex", worktree: true, mode: "ask" });
    expect(resultError(await call("start_thread", { prompt: "x", agent: "hal" }))).toBe("INVALID_ARGUMENT");
    expect(resultError(await call("start_thread", { prompt: "  " }))).toBe("INVALID_ARGUMENT");
  });

  it("starts an independent thread as a top-level thread of the user's, which reports back only when asked", async () => {
    const { call, requests, host } = await setup();
    const started = json(await call("start_thread", { prompt: "Build the team plan", independent: true }));
    expect(started).toMatchObject({ thread_id: "new-1", kind: "independent" });
    expect(started.reports_back).toBeUndefined();
    expect(requests[0]).toMatchObject({ kind: "start", startedBy: "main", independent: true });
    expect((requests[0] as { text: string }).text).toMatch(/as a thread of its own: you work for the user, not for that agent/);
    // No card in the starting chat.
    expect(host.reportsOf("main")).toEqual([]);

    // It is top-level, so it may start threads of its own.
    const grandchild = await host.call({ chatId: "new-1", mode: "ask" }, "start_thread", { prompt: "Review it" }, new AbortController().signal);
    expect(json(grandchild)).toMatchObject({ kind: "subthread" });
    expect(host.reportsOf("new-1")).toHaveLength(1);
  });

  it("lets a subthread talk to any thread but not start threads", async () => {
    const { host, chats, requests } = await setup();
    chats.push(chat("sub", { startedBy: "main", title: "Review the PR" }));
    const as = (tool: string, args: Record<string, unknown>) => host.call({ chatId: "sub", mode: "ask" }, tool, args, new AbortController().signal);
    expect(resultError(await as("start_thread", { prompt: "go" }))).toBe("NOT_ALLOWED");
    expect(resultError(await as("start_thread", { prompt: "go", independent: true }))).toBe("NOT_ALLOWED");
    expect(json(await as("send_to_thread", { thread_id: "other", message: "Your tests fail" }))).toMatchObject({ sent: true });
    expect(json(await as("send_to_thread", { thread_id: "main", message: "Found two bugs" }))).toMatchObject({ sent: true });
    expect(requests.map((request) => request.kind)).toEqual(["send", "send"]);
    const listed = json(await as("list_threads", {})).threads.find((thread: { id: string }) => thread.id === "sub");
    expect(listed).toMatchObject({ started_by: "main", subthread_of: "main", current: true });

    // Made independent by the user: it may start threads from then on.
    const record = chats.find((entry) => entry.id === "sub")!;
    record.spawnedFrom = record.startedBy!;
    delete record.startedBy;
    expect(json(await as("start_thread", { prompt: "go" }))).toMatchObject({ kind: "subthread" });
  });

  it("stops chains of agent-started threads from going on for ever", async () => {
    const { host, chats } = await setup();
    chats.push(chat("g1", { spawnedFrom: "main" }), chat("g2", { spawnedFrom: "g1" }), chat("g3", { spawnedFrom: "g2" }));
    const from = (chatId: string) => host.call({ chatId, mode: "ask" }, "start_thread", { prompt: "go", independent: true }, new AbortController().signal);
    expect(json(await from("g2"))).toMatchObject({ kind: "independent" });
    expect(resultError(await from("g3"))).toBe("NOT_ALLOWED");
  });

  it("keeps a read-only thread to looking", async () => {
    const { call, requests, interrupted } = await setup();
    for (const [tool, args] of [
      ["start_thread", { prompt: "go" }],
      ["send_to_thread", { thread_id: "other", message: "hi" }],
      ["stop_thread", { thread_id: "other" }],
    ] as const) {
      expect(resultError(await call(tool, args, "read-only")), tool).toBe("READ_ONLY");
    }
    expect(requests).toEqual([]);
    expect(interrupted).toEqual([]);
    expect(json(await call("list_threads", {}, "read-only")).threads).toHaveLength(3);
    expect(json(await call("read_thread", { thread_id: "other" }, "read-only")).messages).toHaveLength(2);
  });

  it("sends to a thread that runs with no more permissions than the caller, marked as from it", async () => {
    const { call, requests, activity } = await setup();
    activity.set("other", { live: true, running: true });
    expect(json(await call("send_to_thread", { thread_id: "other", message: "Rebase onto main" }))).toMatchObject({ thread_id: "other", sent: true, queued: expect.any(String) });
    expect(requests[0]).toMatchObject({ kind: "send", chatId: "other", from: "main" });
    expect(requests[0]).toMatchObject({ shown: "Rebase onto main", origin: { chatId: "main", title: "Chat main" } });
    expect((requests[0] as { text: string }).text).toMatch(/^\[Message from the agent in the Klein thread “Chat main” \(id main\), not from the user\..*\]\n\nRebase onto main$/s);

    // "site" runs in full-auto: an "ask" thread messaging it would get round its own mode.
    expect(resultError(await call("send_to_thread", { thread_id: "site", message: "rm -rf" }))).toBe("NOT_ALLOWED");
    expect(json(await call("send_to_thread", { thread_id: "site", message: "hi" }, "full-auto"))).toMatchObject({ sent: true });
    expect(resultError(await call("send_to_thread", { thread_id: "main", message: "me" }))).toBe("INVALID_ARGUMENT");
    expect(resultError(await call("send_to_thread", { thread_id: "other", message: "hi", steer: "yes" }))).toBe("INVALID_ARGUMENT");
    expect(requests).toHaveLength(2);
  });

  it("steers a working thread when steer is true, reporting native, emulated, fallback, or immediate start", async () => {
    const { call, requests, activity } = await setup();
    activity.set("other", { live: true, running: true, steering: "native" });
    expect(json(await call("send_to_thread", { thread_id: "other", message: "Skip the lint", steer: true }))).toEqual({
      thread_id: "other",
      sent: true,
      steered: "delivered into its running turn; it reads it at its next step",
    });
    expect(requests[0]).toMatchObject({ kind: "send", chatId: "other", from: "main", steer: true });

    activity.set("other", { live: true, running: true, steering: "emulated" });
    expect(json(await call("send_to_thread", { thread_id: "other", message: "Do B instead", steer: true }))).toEqual({
      thread_id: "other",
      sent: true,
      steered: "stopped its current reply and sent this next",
    });

    // Idle thread: steer sends normally without claiming it steered or queued.
    activity.set("other", { live: true, running: false, steering: "native" });
    expect(json(await call("send_to_thread", { thread_id: "other", message: "Now do C", steer: true }))).toEqual({
      thread_id: "other",
      sent: true,
    });

    // If the turn finished before steer ran, the window reports steered: false and it ran directly.
    const finishedFirst = await setup({
      request: async (request) => {
        if (request.kind !== "send") throw new Error("unexpected");
        return { chatId: request.chatId, steered: false };
      },
    });
    finishedFirst.activity.set("other", { live: true, running: true, steering: "native" });
    expect(json(await finishedFirst.call("send_to_thread", { thread_id: "other", message: "Too late", steer: true }))).toEqual({
      thread_id: "other",
      sent: true,
    });

    // If steering failed after queueing (e.g. an older remote server), the message stays queued.
    const olderServer = await setup({
      request: async (request) => {
        if (request.kind !== "send") throw new Error("unexpected");
        return { chatId: request.chatId, steered: false, steerError: "server has no steering" };
      },
    });
    olderServer.activity.set("other", { live: true, running: true, steering: "native" });
    expect(json(await olderServer.call("send_to_thread", { thread_id: "other", message: "Redirect", steer: true }))).toEqual({
      thread_id: "other",
      sent: true,
      queued: "could not steer (server has no steering), so the message waits for its turn",
    });
  });

  it("waits for a thread until it has finished, or needs the user", async () => {
    const { host, call, chats, activity } = await setup();
    // Not working: at once.
    expect(json(await call("wait_for_thread", { thread_id: "other" }))).toMatchObject({ status: "asleep", latest_reply: "done in other" });

    activity.set("other", { live: true, running: true });
    const waiting = call("wait_for_thread", { thread_id: "other" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    chats[1]!.transcript.push({ role: "assistant", text: "rebased" });
    activity.set("other", { live: true, running: false });
    host.event("other", { type: "turn.completed" } as AgentEvent);
    expect(json(await waiting)).toMatchObject({ status: "idle", latest_reply: "rebased" });

    activity.set("other", { live: true, running: true });
    const approval = call("wait_for_thread", { thread_id: "other" });
    host.event("other", { type: "permission.requested", request: { id: "req-1" } } as AgentEvent);
    expect(json(await approval)).toMatchObject({ status: "waiting_for_user", note: expect.stringMatching(/approve/) });
    host.event("other", { type: "permission.resolved", requestId: "req-1" } as AgentEvent);

    expect(json(await call("wait_for_thread", { thread_id: "other", timeout_seconds: 1 }))).toMatchObject({ status: "working", note: expect.any(String) });
    expect(resultError(await call("wait_for_thread", { thread_id: "main" }))).toBe("INVALID_ARGUMENT");
  });


  it("stops another thread and renames threads, its own by default", async () => {
    const { call, chats, activity, interrupted } = await setup();
    activity.set("other", { live: true, running: true });
    expect(json(await call("stop_thread", { thread_id: "other" }))).toEqual({ thread_id: "other", stopped: true });
    expect(interrupted).toEqual(["other"]);
    expect(resultError(await call("stop_thread", { thread_id: "main" }))).toBe("INVALID_ARGUMENT");

    expect(json(await call("rename_thread", { title: "  Release\nplan " }))).toEqual({ thread_id: "main", title: "Release plan" });
    expect(chats[0]!.title).toBe("Release plan");
    await call("rename_thread", { thread_id: "other", title: "Login" });
    expect(chats[1]!.title).toBe("Login");
  });

  it("offers every tool it runs, each with an object schema", () => {
    expect(new Set(THREAD_TOOLS.map((tool) => tool.name)).size).toBe(THREAD_TOOLS.length);
    for (const tool of THREAD_TOOLS) {
      expect(tool.inputSchema.type).toBe("object");
      for (const key of tool.inputSchema.required ?? []) expect(tool.inputSchema.properties).toHaveProperty(key);
    }
  });

  // Antigravity registers an MCP server's tools natively only while they fit
  // its prompt budget; past it, the biggest go "lazy" (a name and a schema
  // file), and its model then decides it can't call them. Small schemas stay
  // registered even in big workspaces.
  it("keeps every tool small enough for Antigravity to register it", () => {
    for (const tool of THREAD_TOOLS) {
      const size = JSON.stringify({ name: tool.name, description: tool.description, parameters: tool.inputSchema }).length;
      expect(size, tool.name).toBeLessThanOrEqual(1000);
    }
  });
});

/** A setup whose host also knows the installed agents, can diff, and reports cards. */
async function reporting(extra: Partial<ThreadHostOptions> = {}) {
  const reports: ThreadReport[] = [];
  const diffs: Array<{ cwd: string; base?: string }> = [];
  const context = await setup({
    providers: async () => [
      { provider: "claude", installed: true, authenticated: true },
      { provider: "codex", installed: true, authenticated: true },
      { provider: "pi", installed: true, authenticated: false },
    ],
    models: async (provider) => [{ id: `${provider}-top`, displayName: `${provider} top`, isDefault: true, reasoningEfforts: ["low", "high"] }],
    usage: async () => [],
    diff: async (cwd, base) => {
      diffs.push({ cwd, ...(base !== undefined ? { base } : {}) });
      return "diff --git a/x b/x\n-a + b\n+a - b\n";
    },
    worktreeChanges: async (worktree) => `Commits on ${worktree.branch}:\nabc123 Refactor`,
    report: (report) => reports.push(report),
    ...extra,
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  cleanups.push(async () => void vi.useRealTimers());
  /** The started thread finishes its turn with `text`. */
  const finish = (chatId: string, text: string, options: { stopReason?: string; files?: string[] } = {}) => {
    context.chats.find((entry) => entry.id === chatId)!.transcript.push({ role: "assistant", text });
    context.activity.set(chatId, { live: true, running: false });
    context.host.event(chatId, {
      type: "turn.completed",
      result: { turnId: "t", text, stopReason: options.stopReason ?? "completed", filesChanged: (options.files ?? []).map((path) => ({ path, kind: "modify" })) },
    } as AgentEvent);
  };
  const sends = () => context.requests.filter((request) => request.kind === "send" && request.chatId === "main");
  return { ...context, reports, diffs, finish, sends };
}

describe("threads that report back", () => {
  it("sends the starting thread a reply when its thread finishes, once for those finishing together", async () => {
    const { call, finish, sends, reports } = await reporting();
    const first = json(await call("start_thread", { prompt: "Find the flaky test", agent: "codex", model: "gpt-6.1-sol", effort: "high" }));
    expect(first).toMatchObject({ thread_id: "new-1", agent: "Codex", model: "gpt-6.1-sol", reports_back: expect.any(String) });
    json(await call("start_thread", { prompt: "Check the docs" }));
    expect(reports.map((report) => report.status)).toEqual(["running", "running"]);

    const reply = "    A race in the token refresh.\n".repeat(500) + "Final recommendation.";
    finish("new-1", reply, { files: ["src/auth.ts"] });
    finish("new-2", "Docs are fine.");
    expect(sends()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2000);
    expect(sends()).toHaveLength(1);
    const [sent] = sends() as Array<Extract<ThreadRequest, { kind: "send" }>>;
    expect(sent!.text).toMatch(/^\[From Klein, not the user: 2 threads you started have finished\.\]/);
    expect(sent!.text).toContain(reply);
    expect(sent!.text).not.toContain("read_thread");
    expect(sent!.text).toContain("Files it changed: src/auth.ts.");
    expect(sent!.text).toContain("Docs are fine.");
    expect(sent!.shown).toMatch(/^“Chat new-1” finished\.\n“Chat new-2” finished\.$/);
    expect(sent!.origin).toEqual({ title: "2 threads", report: true });
    expect(reports.at(-1)).toMatchObject({ status: "completed", summary: "Docs are fine." });
  });

  it("runs the same agent on the model the user picked for the starting thread, unless told otherwise", async () => {
    const { call, requests, chats } = await reporting();
    chats[0]!.pickedModel = "opus";
    json(await call("start_thread", { prompt: "a" }));
    json(await call("start_thread", { prompt: "b", model: "haiku" }));
    json(await call("start_thread", { prompt: "c", agent: "codex" }));
    expect(requests.filter((request) => request.kind === "start").map((request) => (request as { model?: string }).model)).toEqual(["opus", "haiku", undefined]);
  });

  it("passes the agent's model and effort to the window", async () => {
    const { call, requests } = await reporting();
    await call("start_thread", { prompt: "x", agent: "claude", model: "opus", effort: "high" });
    expect(requests[0]).toMatchObject({ kind: "start", provider: "claude", model: "opus", effort: "high" });
  });

  it("doesn't report what the starting thread already waited for", async () => {
    const { call, finish, sends, activity } = await reporting();
    json(await call("start_thread", { prompt: "x" }));
    const waiting = call("wait_for_thread", { thread_id: "new-1" });
    await vi.advanceTimersByTimeAsync(10);
    finish("new-1", "Done.", { files: ["a.ts"] });
    expect(json(await waiting)).toMatchObject({ status: "idle", latest_reply: "Done.", files_changed: ["a.ts"] });
    await vi.advanceTimersByTimeAsync(5000);
    expect(sends()).toHaveLength(0);
    void activity;
  });

  it("only suppresses a pending report when read_thread returned the reply", async () => {
    const { call, chats, finish, sends } = await reporting();
    json(await call("start_thread", { prompt: "a" }));
    json(await call("start_thread", { prompt: "b" }));
    const reply = "x".repeat(60_000) + "\nLast finding.";
    finish("new-1", reply);
    finish("new-2", reply);
    chats.find((entry) => entry.id === "new-2")!.transcript.push({ role: "user", text: "Follow-up" });
    expect(json(await call("read_thread", { thread_id: "new-1" })).messages[0].text).toBe(reply);
    expect(json(await call("read_thread", { thread_id: "new-2" })).messages).toEqual([{ role: "user", text: "Follow-up" }]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(sends()).toHaveLength(1);
    expect(sends()[0]).toMatchObject({ from: "new-2", shown: "“Chat new-2” finished.", text: expect.stringContaining(reply) });
  });

  it("starts no thread with more permissions than the caller's, and narrower when asked", async () => {
    const { call, requests } = await reporting();
    expect(resultError(await call("start_thread", { prompt: "x", mode: "full-auto" }, "accept-edits"))).toBe("NOT_ALLOWED");
    json(await call("start_thread", { prompt: "x", mode: "accept-edits" }, "full-auto"));
    expect(requests.at(-1)).toMatchObject({ mode: "accept-edits" });
    for (const mode of ["ask", "read-only"]) {
      expect(resultError(await call("start_thread", { prompt: "x", mode }))).toBe("INVALID_ARGUMENT");
    }
    expect(resultError(await call("start_thread", { prompt: "x", mode: "sideways" }))).toBe("INVALID_ARGUMENT");
  });

  it("refuses agents that aren't installed and signed in", async () => {
    const { call } = await reporting();
    expect(resultError(await call("start_thread", { prompt: "x", agent: "pi" }))).toBe("NOT_ALLOWED");
  });

  it("returns the thread already started for a retried request_id", async () => {
    const { call, requests } = await reporting();
    const first = json(await call("start_thread", { prompt: "x", request_id: "r1" }));
    const again = json(await call("start_thread", { prompt: "x", request_id: "r1" }));
    expect(again.thread_id).toBe(first.thread_id);
    expect(requests.filter((request) => request.kind === "start")).toHaveLength(1);
  });

  it("stops reporting a subthread the user made a thread of its own", async () => {
    const { call, finish, sends, reports, host } = await reporting();
    json(await call("start_thread", { prompt: "Sketch the pricing page" }));
    host.promoted("new-1");
    expect(reports.at(-1)).toMatchObject({ chatId: "new-1", independent: true, status: "running" });
    finish("new-1", "Done.");
    await vi.advanceTimersByTimeAsync(2000);
    expect(sends()).toHaveLength(0);
    // Nor does it count toward the threads working for the starter.
    for (let index = 0; index < MAX_REPORTING_THREADS; index += 1) json(await call("start_thread", { prompt: `job ${index}` }));
  });

  it("allows 50 threads to work for one parent and frees a slot when one finishes", async () => {
    const { call, finish } = await reporting();
    for (let index = 0; index < 49; index += 1) json(await call("start_thread", { prompt: `job ${index}` }));
    // A failed start must leave the final slot available.
    expect(resultError(await call("start_thread", { prompt: "unavailable", agent: "pi" }))).toBe("NOT_ALLOWED");
    const [last, extra] = await Promise.all([
      call("start_thread", { prompt: "last slot" }),
      call("start_thread", { prompt: "over the limit" }),
    ]);
    json(last);
    expect(resultError(extra)).toBe("NOT_ALLOWED");
    expect(resultError(await call("start_thread", { prompt: "one more" }))).toBe("NOT_ALLOWED");
    // One that works on its own doesn't count.
    json(await call("start_thread", { prompt: "on its own", report_back: false }));
    finish("new-1", "Done.");
    json(await call("start_thread", { prompt: "replacement" }));
  });

  it("stops the threads working for a thread when the user stops it, without reporting them", async () => {
    const { host, call, interrupted, sends, reports } = await reporting();
    json(await call("start_thread", { prompt: "a" }));
    json(await call("start_thread", { prompt: "b", report_back: false }));
    await host.parentStopped("main");
    expect(interrupted).toEqual(["new-1"]);
    expect(reports.at(-1)).toMatchObject({ chatId: "new-1", status: "stopped" });
    await vi.advanceTimersByTimeAsync(5000);
    expect(sends()).toHaveLength(0);
  });

  it("expects word between two chats until the report is with the one that asked", async () => {
    const { host, call, finish, sends } = await reporting();
    expect(host.expects("main")).toBe(false);
    json(await call("start_thread", { prompt: "a" }));
    expect([host.expects("main"), host.expects("new-1"), host.expects("other")]).toEqual([true, true, false]);
    finish("new-1", "Done.");
    // It has said its part; the chat that asked has yet to hear it.
    expect([host.expects("main"), host.expects("new-1")]).toEqual([true, false]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(sends()).toHaveLength(1);
    expect(host.expects("main")).toBe(false);
  });

  it("stops quietly when its chat closes", async () => {
    const { host, call, sends, reports } = await reporting();
    json(await call("start_thread", { prompt: "a" }));
    host.chatClosed("new-1");
    expect(reports.at(-1)).toMatchObject({ status: "stopped" });
    await vi.advanceTimersByTimeAsync(5000);
    expect(sends()).toHaveLength(0);
  });

  it("reports a follow-up's answer the same way", async () => {
    const { call, finish, sends, activity } = await reporting();
    json(await call("start_thread", { prompt: "a" }));
    finish("new-1", "First.");
    await vi.advanceTimersByTimeAsync(2000);
    expect(sends()).toHaveLength(1);
    activity.set("new-1", { live: true, running: false });
    json(await call("send_to_thread", { thread_id: "new-1", message: "And the edge cases?" }));
    activity.set("new-1", { live: true, running: true });
    finish("new-1", "Second.");
    await vi.advanceTimersByTimeAsync(2000);
    expect(sends()).toHaveLength(2);
    expect((sends()[1] as { text: string }).text).toContain("Second.");
  });

  it("reports a steered subthread once its steered work finishes", async () => {
    const { host, call, finish, sends, activity } = await reporting();
    json(await call("start_thread", { prompt: "Build A" }));
    activity.set("new-1", { live: true, running: true, steering: "emulated" });
    expect(json(await call("send_to_thread", { thread_id: "new-1", message: "Build B instead", steer: true }))).toMatchObject({
      sent: true,
      steered: expect.stringMatching(/stopped its current reply/),
    });
    // Emulated steering interrupts the first turn while the steered turn is still queued (running stays true).
    host.event("new-1", {
      type: "turn.completed",
      provider: "claude",
      sessionId: "s",
      timestamp: Date.now(),
      result: { turnId: "t1", text: "", stopReason: "interrupted", filesChanged: [] },
    });
    await vi.advanceTimersByTimeAsync(2000);
    expect(sends()).toHaveLength(0);

    // Once the steered turn completes, it reports back with the final reply.
    finish("new-1", "Built B.");
    await vi.advanceTimersByTimeAsync(2000);
    expect(sends()).toHaveLength(1);
    expect((sends()[0] as { text: string }).text).toContain("Built B.");
  });

  it("says how its worktree's branch moved", async () => {
    const sent: ThreadRequest[] = [];
    const extra: ChatRecord[] = [];
    const { call, finish, chats } = await reporting({
      chat: (id) => [...chats, ...extra].find((entry) => entry.id === id),
      request: async (request) => {
        sent.push(request);
        if (request.kind === "send") return { chatId: request.chatId };
        extra.push(chat("new-wt", { startedBy: "main", transcript: [], worktree: { path: "/wt/x", branch: "klein/x", base: "abc" } }));
        return { chatId: "new-wt" };
      },
    });
    chats.push(...extra);
    json(await call("start_thread", { prompt: "Refactor", worktree: true }));
    chats.push(...extra);
    finish("new-wt", "Refactored.");
    await vi.advanceTimersByTimeAsync(2000);
    const report = sent.find((request) => request.kind === "send") as { text: string } | undefined;
    expect(report?.text).toContain("Commits on klein/x:\nabc123 Refactor");
  });

  it("has an agent from another provider review the changes, read-only, and reads its verdict", async () => {
    const { call, requests, finish, diffs } = await reporting();
    const reviewing = call("review", { focus: "add() should add" });
    await vi.advanceTimersByTimeAsync(10);
    expect(requests[0]).toMatchObject({ kind: "start", provider: "codex", mode: "read-only", shown: "Review “add() should add”." });
    expect((requests[0] as { text: string }).text).toContain("VERDICT: APPROVE or VERDICT: REVISE");
    expect((requests[0] as { text: string }).text).toContain("+a - b");
    expect(diffs).toEqual([{ cwd: "/home/me/app" }]);
    const reply = "Test case passed.\n".repeat(800) + "\nVERDICT: APPROVE";
    finish("new-1", reply);
    await vi.advanceTimersByTimeAsync(1500);
    expect(json(await reviewing)).toMatchObject({ status: "idle", verdict: "approve", latest_reply: reply });
  });

  it("has nothing to review without changes", async () => {
    const { call } = await reporting({ diff: async () => "" });
    expect(resultError(await call("review", {}))).toBe("INVALID_ARGUMENT");
  });

  it("lists the agents that can run threads, with their models", async () => {
    const { call } = await reporting();
    const listed = json(await call("list_agents"));
    expect(listed.agents.map((agent: { agent: string }) => agent.agent)).toEqual(["claude", "codex"]);
    expect(listed.agents[0].models[0]).toEqual({ id: "claude-top", name: "claude top", default: true, efforts: ["low", "high"] });
  });
});

describe.skipIf(process.platform !== "linux")("the thread tools' bridge", () => {
  it("attaches the shipped server, whose token follows the session's mode until it ends", async () => {
    const { host, dir, chats } = await setup({ transport: "bridge" });
    const server = await host.attach("main", "ask");
    expect(server.config).toEqual({
      name: "klein-threads",
      command: process.execPath,
      args: [join(dir, "threads-mcp.mjs")],
      env: {
        ELECTRON_RUN_AS_NODE: "1",
        KLEIN_THREADS_SOCKET: join(dir, "klein", await bridgeSocketName(process.pid, "/proc", "threads")),
        KLEIN_THREADS_TOKEN: server.token,
      },
      autoApprove: true,
      toolTimeoutSec: 1860,
      startupTimeoutSec: 30,
    });
    const client = new BridgeClient({ socketPath: server.config.env!.KLEIN_THREADS_SOCKET!, token: server.token });
    cleanups.push(async () => client.close());
    expect(json(await client.call("list_threads", {})).threads).toHaveLength(3);
    const reply = "x".repeat(12_000) + "\nLast finding.";
    chats[1]!.transcript.push({ role: "assistant", text: reply });
    expect(json(await client.call("wait_for_thread", { thread_id: "other" })).latest_reply).toBe(reply);

    host.bindSession("session-1", server.token);
    host.setMode("session-1", "read-only");
    expect(resultError(await client.call("start_thread", { prompt: "go" }))).toBe("READ_ONLY");

    host.detach("session-1");
    const ended = await client.call("list_threads", {});
    expect(resultError(ended)).toBe("UNAUTHORIZED");
    expect(ended.content[0]).toMatchObject({ text: expect.stringMatching(/access to Klein's threads has ended/) });
  });
});
