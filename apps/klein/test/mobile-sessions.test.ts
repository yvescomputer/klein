import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connect } from "@klein-kit/client";
import { startServer } from "@klein-kit/server";
import type { KleinServer } from "@klein-kit/server";
import { BaseSession, getAdapter, registerAdapter } from "@klein-kit/core";
import type { AgentSession, PermissionResponse, ProviderCapabilities, ReplyMedia, TurnOptions, UserInput } from "@klein-kit/core";

const capabilities: ProviderCapabilities = {
  fileInput: "native", imageInput: "native", modelDiscovery: "none", checklist: "none",
  permissionCallback: "native", permissionModes: "native", resume: "native", subagents: "none",
  reasoningControls: "none", usage: "none", reasoningStream: "none", interrupt: "native",
  mcp: "none", midSessionModelChange: "none",
};

class EchoSession extends BaseSession {
  constructor(provider: AgentSession["provider"] = "pi") {
    super(provider, capabilities, {});
    this.emit({ type: "session.started", model: "echo-model" });
  }
  protected async sendNative(input: UserInput, _options: TurnOptions, turnId: string): Promise<void> {
    if (input === "wait") return;
    this.emit({ type: "message.completed", text: `echo: ${String(input)}`, turnId });
    this.completeTurn();
  }
  protected async respondNative(): Promise<void> {}
  protected async interruptNative(): Promise<void> { this.completeTurn({ stopReason: "interrupted" }); }
  protected async closeNative(): Promise<void> {}
  raw<T = unknown>(): T { return {} as T; }
}
import { DesktopSessions, projectsForPhones, savedTurns } from "../src/main/mobile-sessions.js";
import { portableDocument } from "../src/main/viz-frame.js";
import type { ChatRecord, ServerRecord, WorkspaceStore } from "../src/main/store.js";
import type { SavedTimeline } from "../src/main/timelines.js";
import { ConnectionRegistry } from "../src/main/connections.js";
import { historyTranscript } from "../src/main/deep-links.js";
import { applyToTab, draftTab, initialTimeline, type Tab } from "../src/renderer/state.js";
import type { ComputerPrompt, Project, PromptAnswer } from "../src/shared/ipc.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function workspace(withHandoff = false, timeline?: SavedTimeline, restoreMedia?: (chat: ChatRecord) => Promise<void>) {
  const projects: Project[] = [{ id: "project", name: "My project", path: "/tmp", color: "blue", createdAt: 1, lastOpenedAt: 1 }];
  const chats: ChatRecord[] = [{
    id: "saved-chat", projectId: "project", connectionId: "local", provider: "pi",
    title: "Saved desktop thread", createdAt: 10, updatedAt: 20,
    transcript: [{ role: "user", text: "Before restart" }, { role: "assistant", text: "Saved reply" }],
  }];
  const running = new Map<string, AgentSession>();
  const pending = new Map<string, UserInput>();
  let source: DesktopSessions;
  const bind = (chat: ChatRecord): AgentSession => {
    const session = new EchoSession(chat.provider);
    running.set(chat.id, session);
    source.bind(chat, session);
    cleanups.push(() => session.close());
    void (async () => {
      for await (const event of session) {
        const input = event.turnId !== undefined ? pending.get(event.turnId) : undefined;
        source.receive(chat.id, session, event, input);
        if (event.type === "turn.started" && event.turnId !== undefined) {
          pending.delete(event.turnId);
          chat.transcript.push({ role: "user", text: String(input), turnId: event.turnId });
        }
        if (event.type === "turn.completed") {
          chat.transcript.push({ role: "assistant", text: event.result.text, turnId: event.result.turnId });
        }
      }
    })();
    return session;
  };
  const start = vi.fn(async (chat: ChatRecord) => bind(chat));
  const answerComputerPrompt = vi.fn((chatId: string, id: string, answer: PromptAnswer) => {
    source.computerEvent({ type: "prompt-closed", chatId, id, answer });
    return true;
  });
  source = new DesktopSessions({
    chats: () => chats, projects: () => projects, start,
    ...(restoreMedia ? { restoreMedia } : {}),
    readTimeline: async () => timeline,
    answerComputerPrompt,
    create: async (provider) => {
      const chat: ChatRecord = { ...chats[0]!, id: "phone-chat", provider, title: "Phone thread", transcript: [] };
      chats.push(chat);
      return source.bind(chat, bind(chat));
    },
    prompt: async (host, params) => {
      pending.set(params.turnId, params.input);
      return host.prompt(params.turnId, params.input, params.options);
    },
    replaceQueued: async (host, turnId, input) => {
      pending.set(turnId, input);
      return host.replaceQueued(turnId, input);
    },
    ...(withHandoff ? {
      threadActions: ["handoff"],
      handoff: async (host, params) => {
        const chat = chats.find((entry) => entry.id === host.id)!;
        const old = host.session;
        chat.provider = params.provider;
        bind(chat);
        await old.close();
        return source.prompt(host, params);
      },
    } : {}),
    setModel: async (host, model) => host.session.setModel(model),
    setPermissionMode: async (host, mode) => host.session.setPermissionMode(mode),
  });
  return { source, chats, projects, running, start, bind, pending, answerComputerPrompt };
}

async function phone(server: KleinServer) {
  const client = await connect(server.url, { token: server.token, pingIntervalMs: 0 });
  cleanups.push(() => client.close());
  return client;
}

describe("desktop/mobile shared sessions", () => {
  it("reads saved desktop history without starting the agent and resumes exactly after it", async () => {
    const state = workspace(false, {
      userOffset: 0,
      items: [
        { id: "u1", kind: "user", text: "Before restart", attachments: [{ name: "photo.jpg", path: "/private/photo.jpg" }] },
        { id: "a1", kind: "assistant", text: "Checking" },
        { id: "t1", kind: "tool", toolId: "tool", name: "Bash", toolKind: "shell", input: {}, output: "ok", status: "success" },
        { id: "a2", kind: "assistant", text: "Saved reply" },
      ],
    });
    const chat = state.chats[0]!;
    chat.transcript[0]!.sent = "private context";
    const server = await startServer({ port: 0, sessionSource: state.source });
    cleanups.push(() => server.close());
    const record: ServerRecord = { id: "srv", label: "Box", url: server.url, token: server.token, encrypted: false };
    const store = {
      servers: () => [record], serverToken: () => server.token, setPendingCloses: () => undefined,
    } as unknown as WorkspaceStore;
    const registry = new ConnectionRegistry(store, "This computer", () => undefined);
    cleanups.push(() => registry.disposeAll());
    const connection = registry.require("srv");
    const history = await connection.sessionHistory(chat.id);
    expect(state.start).not.toHaveBeenCalled();
    expect(JSON.stringify(history)).not.toContain("private");
    const rows = initialTimeline({ transcript: historyTranscript(history), timeline: history.timeline!.items });
    expect(rows).toMatchObject([
      { kind: "user", text: "Before restart\n\nAttached: photo.jpg" },
      { kind: "assistant", text: "Checking" },
      { kind: "tool", output: "ok" },
      { kind: "assistant", text: "Saved reply" },
    ]);
    const session = await connection.attach(chat.id, history.seq);
    expect(session).toMatchObject({ replay: "cursor" });
    expect((await session.prompt("Continue")).text).toBe("echo: Continue");
    expect(state.start).toHaveBeenCalledTimes(1);
  });

  it("gives a phone the media under old and new replies, and nothing else on the computer", async () => {
    const picture = (id: string): ReplyMedia => ({ id, title: "Shot", kind: "image", source: `klein-media://files/${id}`, caption: "" });
    const state = workspace(false, undefined, async (chat) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      chat.transcript = chat.transcript.map((message) => message.role === "assistant" ? { ...message, media: [picture("old")] } : message);
    });
    const chat = state.chats[0]!;
    chat.transcript = chat.transcript.map((message) => ({ ...message, turnId: "before" }));
    state.chats.push({ ...chat, id: "other-chat", transcript: [{ role: "user", text: "Hi" }] });
    const media = vi.fn(async (id: string) => id === "gone" ? new Response(null, { status: 404 }) : new Response(`file ${id}`, { headers: { "content-type": "image/png" } }));
    const server = await startServer({ port: 0, sessionSource: state.source, media });
    cleanups.push(() => server.close());
    const client = await phone(server);
    const attached = await client.request("session.attach", { sessionId: chat.id });
    expect(attached.snapshot.settledTurns).toMatchObject([{ turnId: "before", result: { text: "Saved reply", media: [picture("old")] } }]);
    await client.request("session.attach", { sessionId: "other-chat" });

    const host = state.source.get(chat.id)!;
    host.receive({ type: "turn.completed", provider: "pi", sessionId: "native", timestamp: 3, turnId: "now", raw: undefined,
      result: { turnId: "now", text: "", stopReason: "completed", filesChanged: [], media: [picture("new"), picture("gone")] } });
    const url = (id: string, sessionId = chat.id) => `${server.url.replace(/^ws/, "http").replace(/\/ws$/, "")}/blobs/media/${id}?sessionId=${sessionId}`;
    const get = (id: string, sessionId?: string, token = server.token, method = "GET") => fetch(url(id, sessionId), { method, headers: { authorization: `Bearer ${token}` } });
    for (const id of ["old", "new"]) {
      const response = await get(id);
      expect([response.status, response.headers.get("content-type"), response.headers.get("cache-control"), await response.text()])
        .toEqual([200, "image/png", "private, no-store", `file ${id}`]);
    }
    expect((await get("gone")).status).toBe(404);
    media.mockClear();
    expect((await get("new", undefined, "wrong")).status).toBe(401);
    expect((await get("new", undefined, undefined, "POST")).status).toBe(405);
    for (const [id, sessionId] of [["elsewhere", chat.id], ["new", "other-chat"], ["new", "no-chat"], ["..%2F..%2Fsecret", chat.id]]) {
      expect((await get(id!, sessionId)).status).toBe(404);
    }
    expect(media).not.toHaveBeenCalled();
  });

  it("gives a phone the files replies link to, and no others", async () => {
    const dir = await mkdtemp(join(tmpdir(), "klein-linked-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    await writeFile(join(dir, "review.html"), "<!doctype html><html><head><title>R</title></head><body>Fine</body></html>");
    await writeFile(join(dir, "secret.txt"), "secret");
    const state = workspace();
    const chat = state.chats[0]!;
    chat.transcript[1]!.text = `[Review](${dir}/review.html), [gone](${dir}/gone.pdf#page=2)`;
    state.chats.push({ ...chat, id: "other-chat", transcript: [{ role: "user", text: `[x](${dir}/secret.txt)` }] });
    const server = await startServer({ port: 0, sessionSource: state.source, linkedPage: portableDocument });
    cleanups.push(() => server.close());
    const client = await phone(server);
    expect(client.serverCapabilities.has("linked-files")).toBe(true);
    for (const sessionId of [chat.id, "other-chat"]) await client.request("session.attach", { sessionId });
    const base = `${server.url.replace(/^ws/, "http").replace(/\/ws$/, "")}/blobs/linked`;
    const get = (link: string, sessionId = chat.id, token = server.token) =>
      fetch(`${base}?${new URLSearchParams({ sessionId, link })}`, { headers: { authorization: `Bearer ${token}` } });

    const page = await get(`${dir}/review.html#top`);
    expect([page.status, page.headers.get("content-type")]).toEqual([200, "text/html; charset=utf-8"]);
    const html = await page.text();
    expect(html).toMatch(/^<!doctype html><meta http-equiv="Content-Security-Policy"/);
    expect(html).toContain("html { overflow-x: auto; } body { overflow-x: visible; }");
    expect(html).toContain("@layer klein { body { margin: 16px; } }");
    expect(html).toContain("Fine");
    const gone = await get(`${dir}/gone.pdf`);
    expect([gone.status, await gone.json()]).toEqual([404, { error: "gone.pdf isn't there any more" }]);
    expect((await get(`${dir}/review.html`, chat.id, "wrong")).status).toBe(401);
    // Not linked, linked only by the user, and linked in another chat.
    for (const [link, id] of [[`${dir}/secret.txt`, chat.id], [`${dir}/secret.txt`, "other-chat"], [`${dir}/review.html`, "other-chat"], ["", chat.id]] as const) {
      expect([(await get(link, id)).status, link]).toEqual([404, link]);
    }

    // On the way to a reply, before there is one.
    state.source.get(chat.id)!.receive({ type: "message.completed", provider: "pi", sessionId: "native", timestamp: 3, turnId: "now", raw: undefined, text: `See [it](${dir}/secret.txt)` });
    expect(await (await get(`${dir}/secret.txt`)).text()).toBe("secret");
  });

  it("includes turns older than the host window and replays in-progress output on first open", async () => {
    const state = workspace();
    const chat = state.chats[0]!;
    const host = await state.source.open(chat.id);
    const sessionId = chat.id;
    const base = { sessionId, provider: chat.provider, timestamp: 2, raw: undefined };
    for (let i = 0; i < 105; i++) {
      const turnId = "turn-" + i;
      host.receive({ ...base, type: "turn.started", turnId }, "Hello");
      host.receive({ ...base, type: "turn.completed", turnId,
        result: { turnId, text: "Hi", filesChanged: [], stopReason: "completed" } });
      chat.transcript.push({ role: "user", turnId, text: "Hello" }, { role: "assistant", turnId, text: "Hi" });
    }
    expect(host.snapshot().settledTurns).toHaveLength(100);
    const turnId = "active";
    chat.transcript.push({ role: "user", turnId, text: "More" });
    host.receive({ ...base, type: "turn.started", turnId }, "More");
    host.receive({ ...base, type: "message.completed", turnId, text: "Already working" });
    const server = await startServer({ port: 0, sessionSource: state.source });
    cleanups.push(() => server.close());
    const client = await phone(server);
    const history = await client.request("session.history", { sessionId });
    expect(host.subscriberCount).toBe(0);
    expect(history.messages).toHaveLength(213);
    expect(history.messages[0]!.text).toBe("Before restart");
    expect(history.messages.at(-1)!.text).toBe("More");
    host.receive({ ...base, type: "message.completed", turnId, text: "During attach" });
    const session = await client.attach(sessionId, { afterSeq: history.seq, cursorOnly: true });
    const texts: string[] = [];
    for await (const event of session) {
      if (event.type === "message.completed") texts.push(event.text);
      if (texts.length === 2) break;
    }
    expect(texts).toEqual(["Already working", "During attach"]);
    await expect(client.request("session.history", { sessionId: "missing" })).rejects.toThrow("unknown session");
  });

  it("keeps two phones attached across handoffs and never repeats a switch or its prompt", async () => {
    const original = await getAdapter("codex");
    registerAdapter("codex", async () => ({ ...original, detect: async () => ({ provider: "codex", installed: true }) }));
    cleanups.push(async () => registerAdapter("codex", async () => original));
    const state = workspace(true);
    const chat = state.chats[0]!;
    const sessionId = chat.id;
    const host = await state.source.open(sessionId);
    const server = await startServer({ port: 0, sessionSource: state.source });
    cleanups.push(() => server.close());
    const client = await phone(server);
    const first = await client.attach(sessionId);
    const second = await (await phone(server)).attach(sessionId);
    const notices: string[] = [];
    const completed: string[] = [];
    for (const device of [first, second]) {
      device.on("notice", (event) => notices.push(event.key ?? ""));
      device.on("turn.completed", (event) => completed.push(event.result.turnId));
    }
    const cursor = host.lastSeq;
    const change = { sessionId, from: "pi", provider: "codex", turnId: "next", input: "From phone" } as const;
    await client.request("session.handoff", change);
    await expect.poll(() => completed).toEqual(["next", "next"]);
    expect(notices).toEqual(["klein-context-handoff:pi:codex", "klein-context-handoff:pi:codex"]);
    expect(state.source.get(sessionId)).toBe(host);
    expect(host.subscriberCount).toBe(2);
    const replay = await client.request("session.attach", { sessionId, afterSeq: cursor });
    expect(replay.replay).toBe("cursor");
    expect(replay.snapshot).toMatchObject({ sessionId, provider: "codex", live: true });
    expect(replay.snapshot.settledTurns.map((turn) => turn.input)).toEqual(["Before restart", "From phone"]);
    expect(replay.snapshot.settledTurns.at(-1)?.handoff).toEqual({ from: "pi", to: "codex" });
    await expect(client.request("session.handoff", change)).resolves.toMatchObject({ deduped: true });
    expect(chat.transcript.filter((message) => message.turnId === "next")).toHaveLength(2);

    // A desktop-initiated switch is observed on both sockets too.
    chat.provider = "pi";
    state.bind(chat);
    await expect.poll(() => notices.slice(-2)).toEqual(["klein-context-handoff:codex:pi", "klein-context-handoff:codex:pi"]);
    expect(host.session.provider).toBe("pi");
    expect(host.hasAcceptedTurn("next")).toBe(true);
    expect(host.snapshot().settledTurns).toEqual(replay.snapshot.settledTurns);
  });

  it("shows desktop Computer approvals on the phone and applies the answer to the owning chat", async () => {
    const state = workspace();
    const chatId = state.chats[0]!.id;
    state.bind(state.chats[0]!);
    const server = await startServer({ port: 0, sessionSource: state.source });
    cleanups.push(() => server.close());
    const client = await phone(server);
    const other = await client.request("session.create", { provider: "pi" });
    const prompt: ComputerPrompt = { id: "site", chatId, kind: "site", site: "example.test", url: "https://example.test" };
    state.source.computerEvent({ type: "prompt", prompt });
    state.source.computerEvent({ type: "prompt", prompt: { id: "handoff", chatId, kind: "handoff", reason: "Sign in" } });

    const { snapshot } = await client.request("session.attach", { sessionId: chatId });
    const mobileSession = await client.attach(chatId);
    expect(snapshot.pendingPermissions).toHaveLength(1);
    const [request] = snapshot.pendingPermissions;
    expect(request).toMatchObject({
      kind: "question",
      detail: prompt.url,
      questions: [{ id: "decision", options: [{ label: "Allow for this chat" }, { label: "Always allow" }] }],
    });

    const response: PermissionResponse = { behavior: "allow", answers: { decision: ["Allow for this chat"] } };
    const params = { sessionId: chatId, requestId: request!.id };
    await expect(client.request("respond", { ...params, sessionId: other.sessionId, response })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(client.request("respond", { ...params, response: { behavior: "allow" } })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(state.answerComputerPrompt).not.toHaveBeenCalled();
    await client.request("respond", { ...params, response });
    expect(state.answerComputerPrompt).toHaveBeenCalledExactlyOnceWith(chatId, prompt.id, "chat");
    await expect.poll(() => mobileSession.pendingPermissions).toEqual([]);
    await expect(client.request("respond", { ...params, response: { behavior: "deny" } })).rejects.toMatchObject({ code: "NOT_FOUND" });

    state.source.computerEvent({
      type: "prompt",
      prompt: { id: "app", chatId, kind: "access", scope: "user", app: { id: "com.apple.Safari", name: "Safari" } },
    });
    await expect.poll(() => mobileSession.pendingPermissions).toHaveLength(1);
    const appReq = mobileSession.pendingPermissions[0]!;
    await client.request("respond", {
      sessionId: chatId,
      requestId: appReq.id,
      response: { behavior: "allow", answers: { decision: ["Always allow"] } },
    });
    expect(state.answerComputerPrompt).toHaveBeenLastCalledWith(chatId, "app", "always");
    await expect.poll(() => mobileSession.pendingPermissions).toEqual([]);

    state.source.computerEvent({ type: "prompt", prompt: { id: "action", chatId, kind: "action", category: "other", summary: "Approve this step" } });
    await expect.poll(() => mobileSession.pendingPermissions).toHaveLength(1);
    state.source.computerEvent({ type: "prompt-closed", chatId, id: "action", answer: "closed" });
    await expect.poll(() => mobileSession.pendingPermissions).toEqual([]);
  });

  it("lists saved desktop chats, reopens their complete transcript and reuses running agents", async () => {
    const workspaceState = workspace();
    const server = await startServer({ port: 0, sessionSource: workspaceState.source });
    cleanups.push(() => server.close());
    const client = await phone(server);
    expect(await client.listSessions()).toMatchObject([{ sessionId: "saved-chat", title: "Saved desktop thread", resumable: true }]);
    const opened = await client.request("session.attach", { sessionId: "saved-chat", afterSeq: 0 });
    expect(opened.replay).toBe("snapshot");
    expect(opened.snapshot.settledTurns).toMatchObject([{ input: "Before restart", result: { text: "Saved reply" } }]);
    await client.request("session.attach", { sessionId: "saved-chat", afterSeq: 0 });
    expect(workspaceState.start).toHaveBeenCalledTimes(1);
  });

  it("streams desktop prompts to phones, stores phone prompts in the workspace and dedupes resends", async () => {
    const state = workspace();
    const session = state.bind(state.chats[0]!);
    const server = await startServer({ port: 0, sessionSource: state.source });
    cleanups.push(() => server.close());
    const client = await phone(server);
    await client.request("session.attach", { sessionId: "saved-chat", afterSeq: 0 });
    state.pending.set("desktop-turn", "From desktop");
    await session.prompt("From desktop", { turnId: "desktop-turn" });
    await expect.poll(() => state.source.get("saved-chat")!.snapshot().settledTurns.at(-1)?.input).toBe("From desktop");
    const params = { sessionId: "saved-chat", turnId: "phone-turn", input: "From phone" };
    await client.request("prompt", params);
    expect(await client.request("prompt", params)).toMatchObject({ deduped: true });
    await expect.poll(() => state.chats[0]!.transcript.at(-1)?.text).toBe("echo: From phone");
    expect(state.chats[0]!.transcript.filter((message) => message.text === "From phone")).toHaveLength(1);
    const snapshot = (await client.request("session.attach", { sessionId: "saved-chat" })).snapshot;
    expect(snapshot.settledTurns.map((turn) => turn.input)).toEqual(["Before restart", "From desktop", "From phone"]);
  });

  it("stores the new words of a queued prompt that a paired computer edits", async () => {
    const state = workspace();
    state.bind(state.chats[0]!);
    const server = await startServer({ port: 0, sessionSource: state.source });
    cleanups.push(() => server.close());
    const client = await phone(server);
    const sessionId = "saved-chat";
    await client.request("session.attach", { sessionId, afterSeq: 0 });
    await client.request("prompt", { sessionId, turnId: "running", input: "wait" });
    await client.request("prompt", { sessionId, turnId: "queued", input: "old words" });
    expect(await client.request("holdQueued", { sessionId, turnId: "queued", held: true })).toEqual({ queued: true });
    expect(await client.request("replaceQueued", { sessionId, turnId: "queued", input: "new words" })).toEqual({ replaced: true });
    await client.request("interrupt", { sessionId });
    await expect.poll(() => state.chats[0]!.transcript.at(-1)?.text).toBe("echo: new words");
    expect(state.chats[0]!.transcript.filter((message) => message.turnId === "queued").map((message) => message.text))
      .toEqual(["new words", "echo: new words"]);
  });

  it("says when a phone uses a chat, and starts one whose agent ended meanwhile", async () => {
    const state = workspace();
    const used = vi.fn();
    const source = new DesktopSessions({
      chats: () => state.chats, projects: () => state.projects, start: state.start, used,
      create: async () => { throw new Error("unused"); },
      prompt: async (host, params) => host.prompt(params.turnId, params.input, params.options),
      setModel: async () => undefined, setPermissionMode: async () => undefined,
    });
    const first = await source.open("saved-chat");
    expect(used).not.toHaveBeenCalled();
    expect(await source.open("saved-chat")).toBe(first);
    expect(used).toHaveBeenCalledTimes(1);
    await source.prompt(first, { sessionId: "saved-chat", turnId: "t-1", input: "hi" });
    expect(used).toHaveBeenCalledTimes(2);
    // The desktop ends it for being idle: from that moment the next open starts another.
    const { session } = first;
    source.receive("saved-chat", session, {
      type: "session.ended", provider: "pi", sessionId: session.id, timestamp: 0, reason: "closed", raw: undefined,
    });
    expect(source.list()[0]).toMatchObject({ status: "ended", resumable: true, updatedAt: 20 });
    const second = await source.open("saved-chat");
    expect(second).not.toBe(first);
    expect(second.live).toBe(true);
    expect(state.start).toHaveBeenCalledTimes(2);
  });

  it("lets the desktop validate projects on remote computers without checking the gateway's disk", async () => {
    const state = workspace();
    const create = vi.spyOn(state.source, "create");
    const server = await startServer({ port: 0, sessionSource: state.source });
    cleanups.push(() => server.close());
    const client = await phone(server);
    await client.request("session.create", { provider: "pi", options: { cwd: "/remote-only/project", model: "chosen-model", permissionMode: "ask" } });
    expect(create).toHaveBeenCalledWith("pi", { cwd: "/remote-only/project", model: "chosen-model", permissionMode: "ask" }, undefined);
    await expect(client.request("session.create", { provider: "pi", options: { cwd: "relative/project" } })).rejects.toThrow("absolute path");
  });

  it("persists phone-created conversations and keeps desktop agents alive when the gateway stops", async () => {
    const state = workspace();
    const server = await startServer({ port: 0, sessionSource: state.source });
    cleanups.push(() => server.close());
    const client = await phone(server);
    const created = await client.request("session.create", { provider: "pi" });
    expect(created.sessionId).toBe("phone-chat");
    expect(state.chats.map((chat) => chat.id)).toContain("phone-chat");
    const close = vi.spyOn(state.running.get("phone-chat")!, "close");
    await client.close();
    await server.close();
    expect(close).not.toHaveBeenCalled();
    await expect.poll(() => state.source.get("phone-chat")!.subscriberCount).toBe(0);
  });

  it("rejects deleted projects and shares concurrent opens of the same saved chat", async () => {
    const state = workspace();
    const [first, second] = await Promise.all([state.source.open("saved-chat"), state.source.open("saved-chat")]);
    expect(first).toBe(second);
    expect(state.start).toHaveBeenCalledTimes(1);
    state.projects.splice(0);
    expect(state.source.list()).toEqual([]);
    expect(state.source.get("saved-chat")).toBeUndefined();
    await expect(state.source.open("saved-chat")).rejects.toThrow("unknown session");
  });

  it("invalidates old cursors on resume while retaining stable saved turn ids", async () => {
    const state = workspace();
    const old = await state.source.open("saved-chat");
    await old.session.close();
    await expect.poll(() => old.live).toBe(false);
    const resumed = await state.source.open("saved-chat");
    expect(resumed).not.toBe(old);
    expect(resumed.attach(() => undefined, old.lastSeq).replay).toBe("snapshot");
    expect(resumed.snapshot().settledTurns).toEqual(old.snapshot().settledTurns);
  });
});

describe("what a phone's thread list is told", () => {
  it("keeps a thread as old as its last message when its agent only starts up", async () => {
    const { source, chats } = workspace();
    chats.push({ ...chats[0]!, id: "helper", title: "Helper", startedBy: "saved-chat", updatedAt: 30 });
    expect(source.list()).toMatchObject([
      { sessionId: "saved-chat", updatedAt: 20 },
      { sessionId: "helper", updatedAt: 30, startedBy: "saved-chat" },
    ]);
    expect(source.list()[0]).not.toHaveProperty("startedBy");
    // A phone opens the saved thread: its agent starts and says so.
    const host = await source.open("saved-chat");
    expect(host.info().updatedAt).toBeGreaterThan(20);
    expect(source.list()[0]).toMatchObject({ sessionId: "saved-chat", status: "live", updatedAt: 20 });
  });

  it("lists this computer's projects as the sidebar does: pinned first, then as dragged", () => {
    const project = (id: string, more: Partial<Project> = {}): Project => (
      { id, name: id.toUpperCase(), path: `/work/${id}`, color: "blue", createdAt: 1, lastOpenedAt: 1, ...more }
    );
    const projects = [project("a"), project("b", { pinned: true }), project("remote", { connectionId: "server" }), project("c"), project("new")];
    expect(projectsForPhones(projects, ["c", "gone", "b", "a"])).toEqual([
      { id: "b", name: "B", path: "/work/b", pinned: true },
      { id: "c", name: "C", path: "/work/c" },
      { id: "a", name: "A", path: "/work/a" },
      { id: "new", name: "NEW", path: "/work/new" },
    ]);
    expect(projectsForPhones(projects).map((entry) => entry.id)).toEqual(["b", "a", "c", "new"]);
  });
});

describe("thread actions from a phone", () => {
  function withActions() {
    const state = workspace();
    const update = vi.fn(async (chat: ChatRecord, changes: { title?: string; pinned?: boolean; archived?: boolean }) => {
      if (changes.title !== undefined) chat.title = changes.title;
      if (changes.pinned !== undefined) chat.pinned = changes.pinned;
      if (changes.archived !== undefined) chat.archived = changes.archived;
    });
    const remove = vi.fn(async (chat: ChatRecord) => {
      state.chats.splice(state.chats.indexOf(chat), 1);
    });
    const fork = vi.fn(async (chat: ChatRecord) => {
      const copy: ChatRecord = { ...chat, id: "forked-chat", title: `${chat.title} (fork)`, transcript: [...chat.transcript], forkedFrom: chat.id };
      state.chats.push(copy);
      return copy;
    });
    const source = new DesktopSessions({
      chats: () => state.chats, projects: () => state.projects, start: state.start,
      create: async () => { throw new Error("unused"); },
      prompt: async () => { throw new Error("unused"); },
      setModel: async () => undefined, setPermissionMode: async () => undefined,
      threadActions: ["rename", "pin", "archive", "delete", "fork"],
      update, delete: remove, fork,
    });
    return { ...state, source, update, remove, fork };
  }

  it("advertises the actions and routes rename, pin and archive to the workspace", async () => {
    const state = withActions();
    const server = await startServer({ port: 0, sessionSource: state.source });
    cleanups.push(() => server.close());
    const client = await phone(server);
    expect(state.source.threadActions).toEqual(["rename", "pin", "archive", "delete", "fork"]);
    const { session } = await client.request("session.update", { sessionId: "saved-chat", title: "  Renamed  ", pinned: true, archived: true });
    expect(state.update).toHaveBeenCalledWith(state.chats[0], { title: "Renamed", pinned: true, archived: true });
    expect(session).toMatchObject({ sessionId: "saved-chat", title: "Renamed", pinned: true, archived: true });
    expect(await client.listSessions()).toMatchObject([{ sessionId: "saved-chat", pinned: true, archived: true }]);
    // An archived thread still opens, to read.
    const opened = await client.request("session.attach", { sessionId: "saved-chat", afterSeq: 0 });
    expect(opened.snapshot.settledTurns).toMatchObject([{ input: "Before restart" }]);
  });

  it("deletes and forks threads, and rejects ones it doesn't have", async () => {
    const state = withActions();
    const server = await startServer({ port: 0, sessionSource: state.source });
    cleanups.push(() => server.close());
    const client = await phone(server);
    const { session } = await client.request("session.fork", { sessionId: "saved-chat" });
    expect(session).toMatchObject({ sessionId: "forked-chat", title: "Saved desktop thread (fork)", cwd: "/tmp" });
    expect(state.fork).toHaveBeenCalledWith(state.chats[0]);
    await client.request("session.delete", { sessionId: "saved-chat" });
    expect(state.remove).toHaveBeenCalledTimes(1);
    expect((await client.listSessions()).map((entry) => entry.sessionId)).toEqual(["forked-chat"]);
    await expect(client.request("session.delete", { sessionId: "saved-chat" })).rejects.toThrow("unknown session");
    await expect(client.request("session.update", { sessionId: "nope", pinned: true })).rejects.toThrow("unknown session");
    await expect(client.request("session.fork", { sessionId: "nope" })).rejects.toThrow("unknown session");
    expect(state.update).not.toHaveBeenCalled();
  });

  it("does not duplicate a live half-saved running turn on mobile, with or without replay buffer overflow", async () => {
    for (const overflowBuffer of [false, true]) {
      const saved: SavedTimeline = {
        userOffset: 0,
        items: [
          { id: "u1", kind: "user", text: "Before restart", turnId: "t1" },
          { id: "a1", kind: "assistant", text: "Saved reply", streaming: false },
        ],
      };
      const state = workspace(false, saved);
      const chat = state.chats[0]!;
      chat.transcript[0]!.turnId = "t1";
      chat.transcript[1]!.turnId = "t1";
      const session = state.bind(chat);
      const host = state.source.get(chat.id)!;
      const emit = (fields: Record<string, unknown>) =>
        (session as unknown as { emit(e: Record<string, unknown>): void }).emit(fields);

      // Start a live running turn and checkpoint its partial progress into saved history.
      state.pending.set("t2", "Long task");
      void host.prompt("t2", "wait");
      await new Promise((r) => setTimeout(r, 10));
      emit({ type: "tool.started", turnId: "t2", tool: { id: "tool-1", name: "Bash", kind: "shell", input: { command: "echo hi" } } });
      emit({ type: "tool.output", turnId: "t2", toolId: "tool-1", chunk: "ok" });
      emit({ type: "tool.completed", turnId: "t2", toolId: "tool-1", outcome: "success" });
      if (overflowBuffer) {
        for (let i = 0; i < 5100; i += 1) {
          emit({ type: "message.delta", turnId: "t2", text: i === 0 ? "Streaming half..." : "" });
        }
      } else {
        emit({ type: "message.delta", turnId: "t2", text: "Streaming half..." });
      }
      await new Promise((r) => setTimeout(r, 20));
      saved.items.push(
        { id: "u2", kind: "user", text: "Long task", turnId: "t2" },
        { id: "t-1", kind: "tool", toolId: "tool-1", name: "Bash", toolKind: "shell", input: { command: "echo hi" }, output: "ok", status: "success" },
        { id: "a2", kind: "assistant", text: "Streaming half...", streaming: false, partial: true },
      );

      const server = await startServer({ port: 0, sessionSource: state.source });
      cleanups.push(() => server.close());
      const record: ServerRecord = { id: "srv", label: "Box", url: server.url, token: server.token, encrypted: false };
      const store = {
        servers: () => [record], serverToken: () => server.token, setPendingCloses: () => undefined,
      } as unknown as WorkspaceStore;
      const registry = new ConnectionRegistry(store, "This computer", () => undefined);
      cleanups.push(() => registry.disposeAll());
      const connection = registry.require("srv");

      const history = await connection.sessionHistory(chat.id);
      let tab: Tab = {
        ...draftTab("project", "srv"),
        chatId: chat.id, provider: "pi", title: "t", status: "live", running: true, local: false,
        items: initialTimeline({
          transcript: historyTranscript(history),
          ...(history.timeline !== undefined ? { timeline: history.timeline.items } : {}),
        }),
      };
      const attached = await connection.attach(chat.id, history.seq);
      cleanups.push(() => attached.close());
      const done = (async () => {
        for await (const ev of attached) {
          tab = applyToTab(tab, ev, true);
          if (ev.type === "turn.completed") break;
        }
      })();
      await new Promise((r) => setTimeout(r, 30));

      emit({ type: "message.delta", turnId: "t2", text: " and second half." });
      emit({ type: "message.completed", turnId: "t2", text: "Streaming half... and second half." });
      (session as unknown as { completeTurn(r: { text: string }): void }).completeTurn({ text: "Streaming half... and second half." });
      await done;

      expect(tab.items.filter((item) => item.kind === "tool")).toHaveLength(1);
      expect(tab.items.filter((item) => item.kind === "assistant").map((item) => item.text)).toEqual([
        "Saved reply",
        "Streaming half... and second half.",
      ]);
    }
  });

  it("offers nothing when the desktop wires no actions", async () => {
    const state = workspace();
    const server = await startServer({ port: 0, sessionSource: state.source });
    cleanups.push(() => server.close());
    const client = await phone(server);
    expect(state.source.threadActions).toEqual([]);
    await expect(client.request("session.update", { sessionId: "saved-chat", pinned: true })).rejects.toThrow();
  });
});

describe("saved transcript snapshots", () => {
  it("retains the provider boundary when reading a saved chat from disk", () => {
    const turns = savedTurns("thread", [
      { role: "user", text: "First", turnId: "first" },
      { role: "assistant", text: "Answer", turnId: "first" },
      { role: "user", text: "Next", turnId: "second", handoff: { from: "pi", to: "codex" } },
      { role: "assistant", text: "New answer", turnId: "second" },
    ]);
    expect(turns.map((turn) => turn.handoff)).toEqual([undefined, { from: "pi", to: "codex" }]);
  });

  it("keeps all turns beyond the standalone server's retention window and preserves ids", () => {
    const transcript = Array.from({ length: 300 }, (_, index) => [
      { role: "user" as const, text: `question ${index}`, turnId: `turn-${index}` },
      { role: "assistant" as const, text: `answer ${index}`, turnId: `turn-${index}` },
    ]).flat();
    const turns = savedTurns("chat", transcript);
    expect(turns).toHaveLength(300);
    expect(turns[0]).toMatchObject({ turnId: "turn-0", result: { text: "answer 0" } });
    expect(turns.at(-1)).toMatchObject({ turnId: "turn-299", result: { text: "answer 299" } });
  });
});
