import type { AgentEvent, AgentSession, CreateAgentOptions, ResumeSessionOptions, TurnOptions } from "@klein-kit/core";
import { describe, expect, it } from "vitest";
import type { Connection } from "../src/main/connections.js";
import { contextText, SIDE_INSTRUCTIONS, SideQuestions, sidePrompt, type SideSource } from "../src/main/side.js";
import type { TranscriptMessage } from "../src/shared/ipc.js";

/** An agent session that records what it's asked and plays the events a test pushes. */
class FakeSession {
  readonly provider = "claude" as const;
  readonly id = `fake-${Math.random().toString(36).slice(2)}`;
  readonly prompts: string[] = [];
  readonly options: (TurnOptions | undefined)[] = [];
  readonly responses: Array<{ requestId: string; behavior: string; message?: string }> = [];
  closed = false;
  interrupted = false;
  #queue: AgentEvent[] = [];
  #wake: (() => void) | undefined;

  push(event: Partial<AgentEvent> & { type: AgentEvent["type"] }): void {
    this.#queue.push({ provider: "claude", sessionId: this.id, timestamp: 0, ...event } as AgentEvent);
    this.#wake?.();
  }

  prompt(text: string, options?: TurnOptions) {
    this.prompts.push(text);
    this.options.push(options);
    return Promise.resolve({ text: "" });
  }

  async respond(requestId: string, response: { behavior: string; message?: string }) {
    this.responses.push({ requestId, ...response });
  }

  async interrupt() {
    this.interrupted = true;
  }

  async close() {
    this.closed = true;
    this.#wake?.();
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<AgentEvent> {
    while (!this.closed) {
      const next = this.#queue.shift();
      if (next !== undefined) {
        yield next;
        continue;
      }
      await new Promise<void>((resolve) => (this.#wake = resolve));
    }
  }
}

function fakeConnection(kind: "local" | "remote", options: { forkFails?: boolean } = {}) {
  const created: CreateAgentOptions[] = [];
  const resumed: ResumeSessionOptions[] = [];
  const sessions: FakeSession[] = [];
  const connection = {
    info: { id: kind, kind, label: kind, status: "connected" },
    permissionModes: async () => undefined,
    createAgent: async (opts: CreateAgentOptions) => {
      created.push(opts);
      const session = new FakeSession();
      sessions.push(session);
      return session as unknown as AgentSession;
    },
    resumeSession: async (opts: ResumeSessionOptions) => {
      resumed.push(opts);
      if (options.forkFails) throw new Error("no such session");
      const session = new FakeSession();
      sessions.push(session);
      return session as unknown as AgentSession;
    },
  } as unknown as Connection;
  return { connection, created, resumed, sessions };
}

const said: TranscriptMessage[] = [
  { role: "user", text: "Add retries to fetch" },
  { role: "assistant", text: "Added three retries with backoff." },
];

function setup(source: Partial<SideSource> & { connection: Connection }, transcript: TranscriptMessage[] = [...said]) {
  const events: Array<{ sideId: string; event: AgentEvent }> = [];
  const sides = new SideQuestions({
    source: async () => ({ provider: "claude", cwd: "/work/app", additionalDirectories: [], transcript: [...transcript], ...source }),
    transcript: () => transcript,
    send: (sideId, event) => events.push({ sideId, event }),
    startTimeoutMs: 1_000,
    codexConfig: { "plugins.x": false },
  });
  return { sides, events, transcript };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("side questions", () => {
  it("forks a local chat's own session, kept off disk, and tells the copy what it is once", async () => {
    const fake = fakeConnection("local");
    const { sides } = setup({ connection: fake.connection, nativeSessionId: "native-1", model: "opus", effort: "high" });
    expect(await sides.open("side-1", "chat-1")).toEqual({ provider: "claude", native: true });
    expect(fake.created).toEqual([]);
    expect(fake.resumed[0]).toMatchObject({
      provider: "claude",
      sessionId: "native-1",
      fork: true,
      cwd: "/work/app",
      model: "opus",
      reasoningEffort: "high",
      // Claude Code's read-only mode is plan mode; asks are turned down instead.
      permissionMode: "ask",
      systemPrompt: SIDE_INSTRUCTIONS,
      mcpServers: [],
      providerOptions: { ephemeral: true },
    });
    sides.ask("side-1", "Why three?");
    sides.ask("side-1", "And why 200ms?");
    const [first, second] = fake.sessions[0]!.prompts;
    // A forked thread may drop new instructions: they ride with the first question.
    expect(first).toContain(SIDE_INSTRUCTIONS);
    // The copy has the conversation already.
    expect(first).not.toContain("Add retries to fetch");
    expect(first!.endsWith("The side question:\n\nWhy three?")).toBe(true);
    expect(second).toBe("And why 200ms?");
    await sides.closeAll();
  });

  it("forks Codex read-only, without the plugins the chat leaves off", async () => {
    const fake = fakeConnection("local");
    const { sides } = setup({ connection: fake.connection, provider: "codex", nativeSessionId: "thread-1", fastMode: false });
    await sides.open("side-1", "chat-1");
    expect(fake.resumed[0]).toMatchObject({
      provider: "codex",
      fork: true,
      permissionMode: "read-only",
      providerOptions: { ephemeral: true, config: { "plugins.x": false } },
    });
    sides.ask("side-1", "Why?");
    expect(fake.sessions[0]!.options).toEqual([{ fastMode: false }]);
    await sides.closeAll();
  });

  it("hands the conversation over as text when the session can't be forked", async () => {
    const fake = fakeConnection("local", { forkFails: true });
    const { sides } = setup({ connection: fake.connection, nativeSessionId: "gone" });
    expect(await sides.open("side-1", "chat-1")).toEqual({ provider: "claude", native: false });
    expect(fake.created).toHaveLength(1);
    expect(fake.created[0]).not.toHaveProperty("sessionId");
    sides.ask("side-1", "Why three?");
    sides.ask("side-1", "And the backoff?");
    const [first, second] = fake.sessions[0]!.prompts;
    expect(first).toContain("User: Add retries to fetch");
    expect(first).toContain("Assistant: Added three retries with backoff.");
    expect(first!.endsWith("The side question:\n\nWhy three?")).toBe(true);
    // The conversation goes once.
    expect(second).toBe("And the backoff?");
    await sides.closeAll();
  });

  it("never forks on a server, which might resume the chat's own session instead", async () => {
    const fake = fakeConnection("remote");
    const { sides } = setup({ connection: fake.connection, provider: "codex", nativeSessionId: "thread-1" });
    expect(await sides.open("side-1", "chat-1")).toEqual({ provider: "codex", native: false });
    expect(fake.resumed).toEqual([]);
    expect(fake.created[0]).toMatchObject({ permissionMode: "read-only" });
    expect(fake.created[0]?.providerOptions).toEqual({ ephemeral: true });
    await sides.closeAll();
  });

  it("tells the copy what the chat said since it last heard", async () => {
    const fake = fakeConnection("local");
    const { sides, transcript } = setup({ connection: fake.connection, nativeSessionId: "native-1" });
    await sides.open("side-1", "chat-1");
    sides.ask("side-1", "First?");
    expect(fake.sessions[0]!.prompts[0]!.endsWith("The side question:\n\nFirst?")).toBe(true);
    transcript.push({ role: "user", text: "Now add jitter" }, { role: "assistant", text: "Jitter added." });
    sides.ask("side-1", "Second?");
    sides.ask("side-1", "Third?");
    const prompts = fake.sessions[0]!.prompts;
    expect(prompts[1]).toContain("the main conversation went on");
    expect(prompts[1]).toContain("User: Now add jitter");
    expect(prompts[1]).not.toContain("Add retries to fetch");
    expect(prompts[1]!.endsWith("The side question:\n\nSecond?")).toBe(true);
    expect(prompts[2]).toBe("Third?");
    await sides.closeAll();
  });

  it("turns down everything the copy asks to do, and forwards the rest", async () => {
    const fake = fakeConnection("local");
    const { sides, events } = setup({ connection: fake.connection, nativeSessionId: "native-1" });
    await sides.open("side-1", "chat-1");
    const session = fake.sessions[0]!;
    session.push({ type: "permission.requested", request: { id: "req-1", kind: "shell", title: "rm -rf" } } as never);
    // A tool's input as it streams: nothing in the side chat shows it.
    session.push({ type: "unknown", nativeType: "stream_event/content_block_delta" } as never);
    session.push({ type: "message.delta", text: "Because" } as never);
    await tick();
    expect(session.responses).toEqual([expect.objectContaining({ requestId: "req-1", behavior: "deny" })]);
    // The request itself stays here; the side chat hears that it was turned down.
    expect(events.map(({ sideId, event }) => [sideId, event.type])).toEqual([
      ["side-1", "notice"],
      ["side-1", "message.delta"],
    ]);
    await sides.stop("side-1");
    expect(session.interrupted).toBe(true);
    await sides.close("side-1");
    expect(session.closed).toBe(true);
    expect(() => sides.ask("side-1", "Still there?")).toThrow(/ended/);
  });

  it("closes a copy that finishes starting after its window closed", async () => {
    const fake = fakeConnection("local");
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const sides = new SideQuestions({
      source: async () => {
        await gate;
        return { connection: fake.connection, provider: "claude", cwd: "/w", additionalDirectories: [], nativeSessionId: "n", transcript: said };
      },
      transcript: () => said,
      send: () => undefined,
      startTimeoutMs: 1_000,
    });
    const opening = sides.open("side-1", "chat-1");
    await sides.close("side-1");
    release();
    await expect(opening).rejects.toThrow(/closed/);
    expect(fake.sessions[0]?.closed).toBe(true);
  });

  it("closes a chat's side questions with the chat", async () => {
    const fake = fakeConnection("local");
    const { sides } = setup({ connection: fake.connection, nativeSessionId: "native-1" });
    await sides.open("side-1", "chat-1");
    await sides.closeChat("chat-2");
    expect(fake.sessions[0]!.closed).toBe(false);
    await sides.closeChat("chat-1");
    expect(fake.sessions[0]!.closed).toBe(true);
  });
});

describe("side prompts", () => {
  it("is the question alone when the copy already knows everything", () => {
    expect(sidePrompt("Why?", undefined, [])).toBe("Why?");
  });

  it("has no context for an empty conversation", () => {
    expect(contextText([])).toBeUndefined();
  });

  it("keeps the newest messages when the conversation runs long", () => {
    const long: TranscriptMessage[] = [
      { role: "user", text: "old ".repeat(20_000) },
      { role: "assistant", text: "older reply ".repeat(5_000) },
      { role: "user", text: "the latest question" },
    ];
    const text = contextText(long)!;
    expect(text).toContain("the latest question");
    expect(text).toContain("[earlier messages omitted]");
    expect(text).not.toContain("old old");
  });
});
