// A scripted agent session and backend for klein chat's tests: the test
// pushes the events an agent would send, and settles its turns.
import type {
  AgentEvent,
  AgentSession,
  CreateAgentOptions,
  PermissionHandler,
  PermissionMode,
  ProviderStatus,
  QueuedTurn,
  Turn,
  TurnResult,
  UserInput,
} from "@klein-kit/core";
import type { ChatBackend } from "../src/chat/controller.js";

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type FakeEvent = DistributiveOmit<AgentEvent, "provider" | "sessionId" | "timestamp">;

export class FakeSession implements AgentSession {
  readonly provider = "claude" as const;
  readonly id = "fake";
  nativeSessionId: string | undefined = "native-1";
  readonly capabilities = {
    fileInput: "native",
    imageInput: "native",
    modelDiscovery: "native",
    checklist: "native",
    permissionCallback: "native",
    permissionModes: "native",
    resume: "native",
    subagents: "native",
    reasoningControls: "native",
    usage: "native",
    reasoningStream: "native",
    interrupt: "native",
    mcp: "native",
    midSessionModelChange: "native",
  } as const;
  readonly taskState = {} as AgentSession["taskState"];
  usage = {};
  lastInput: UserInput | undefined;
  readonly prompts: { turnId: string; input: UserInput }[] = [];
  readonly queuedTurns: QueuedTurn[] = [];
  interrupted = 0;
  mode: PermissionMode | undefined;
  model: string | undefined;
  readonly onPermissionRequest: PermissionHandler | undefined;
  #turns = new Map<string, { resolve: (result: TurnResult) => void; reject: (error: Error) => void }>();
  #waiters: ((event: IteratorResult<AgentEvent>) => void)[] = [];
  #buffer: AgentEvent[] = [];
  #closed = false;
  #next = 1;

  constructor(options: CreateAgentOptions) {
    this.onPermissionRequest = options.onPermissionRequest;
    this.mode = options.permissionMode;
    this.model = options.model;
  }

  /** What the agent says next. */
  emit(event: FakeEvent): void {
    const full = { provider: "claude", sessionId: this.id, timestamp: Date.now(), ...event } as AgentEvent;
    const waiter = this.#waiters.shift();
    if (waiter) waiter({ value: full, done: false });
    else this.#buffer.push(full);
  }

  /** A turn starts: out of the queue, and its event. */
  start(turnId: string): void {
    const index = this.queuedTurns.findIndex((turn) => turn.turnId === turnId);
    if (index >= 0) this.queuedTurns.splice(index, 1);
    this.emit({ type: "turn.started", turnId });
  }

  /** End a turn: its completion event, then its promise. */
  complete(turnId: string, result: Partial<TurnResult> = {}): void {
    const full: TurnResult = { turnId, text: "", stopReason: "completed", filesChanged: [], ...result };
    this.emit({ type: "turn.completed", turnId, result: full });
    this.#turns.get(turnId)?.resolve(full);
    this.#turns.delete(turnId);
  }

  prompt(input: UserInput): Turn {
    const turnId = `t${this.#next++}`;
    this.lastInput = input;
    // Behind a turn that hasn't ended, it waits.
    if (this.#turns.size > 0) this.queuedTurns.push({ turnId, input });
    this.prompts.push({ turnId, input });
    let settle!: { resolve: (result: TurnResult) => void; reject: (error: Error) => void };
    const promise = new Promise<TurnResult>((resolve, reject) => {
      settle = { resolve, reject };
    });
    promise.catch(() => undefined);
    this.#turns.set(turnId, settle);
    return {
      turnId,
      then: promise.then.bind(promise),
      interrupt: async () => undefined,
      [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => undefined) }),
    } as unknown as Turn;
  }

  retry(): Turn {
    throw new Error("not in the fake");
  }

  cancelQueued(turnId: string): boolean {
    const index = this.queuedTurns.findIndex((turn) => turn.turnId === turnId);
    if (index < 0) return false;
    this.queuedTurns.splice(index, 1);
    this.#turns.get(turnId)?.reject(new Error("canceled while queued"));
    this.#turns.delete(turnId);
    return true;
  }

  async holdQueued(): Promise<boolean> {
    return false;
  }

  async replaceQueued(): Promise<boolean> {
    return false;
  }

  async steer(): Promise<boolean> {
    return false;
  }

  async respond(): Promise<void> {}

  async interrupt(): Promise<void> {
    this.interrupted += 1;
  }

  async listModels() {
    return [
      { id: "fast", displayName: "Fast", isDefault: true },
      { id: "smart", displayName: "Smart" },
    ];
  }

  async setModel(model: string): Promise<void> {
    this.model = model;
  }

  async setPermissionMode(mode: PermissionMode): Promise<void> {
    this.mode = mode;
  }

  on(): () => void {
    return () => undefined;
  }

  raw<T>(): T {
    return undefined as T;
  }

  async close(): Promise<void> {
    this.#closed = true;
    for (const waiter of this.#waiters.splice(0)) waiter({ value: undefined, done: true });
  }

  [Symbol.asyncIterator](): AsyncIterator<AgentEvent> {
    return {
      next: () => {
        const buffered = this.#buffer.shift();
        if (buffered !== undefined) return Promise.resolve({ value: buffered, done: false });
        if (this.#closed) return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve) => this.#waiters.push(resolve));
      },
    };
  }
}

export class FakeBackend implements ChatBackend {
  readonly label = "this computer";
  readonly remote = false;
  permissionModes: readonly PermissionMode[] | undefined;
  readonly sessions: FakeSession[] = [];

  async detect(): Promise<ProviderStatus[]> {
    return [
      { provider: "claude", installed: true, authenticated: true, version: "2.1" },
      { provider: "codex", installed: true, authenticated: true, version: "0.1" },
    ];
  }

  async createAgent(options: CreateAgentOptions): Promise<AgentSession> {
    const session = new FakeSession(options);
    this.sessions.push(session);
    return session;
  }

  resumeSession(options: CreateAgentOptions): Promise<AgentSession> {
    return this.createAgent(options);
  }

  async close(): Promise<void> {}

  get session(): FakeSession {
    return this.sessions[this.sessions.length - 1]!;
  }
}

/** Let queued promise callbacks and the session's event loop run. */
export async function flush(times = 5): Promise<void> {
  for (let index = 0; index < times; index += 1) await new Promise((resolve) => setImmediate(resolve));
}
