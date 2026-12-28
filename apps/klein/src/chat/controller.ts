import { modeHolds, modeLabel } from "../shared/chat-modes.js";
import type {
  AgentEvent,
  AgentSession,
  ChecklistItem,
  CreateAgentOptions,
  FileChange,
  ModelInfo,
  PermissionMode,
  PermissionRequest,
  PermissionResponse,
  ProviderId,
  ProviderStatus,
  RateLimit,
  ReasoningEffort,
  ResumeSessionOptions,
  StopReason,
  ToolInvocation,
  TurnOptions,
  TurnResult,
  Usage,
} from "@klein-kit/core";
import { resultOnly } from "@klein-kit/core";
import { allowedMode, allowsMore, PROVIDER_LABELS } from "../shared/ipc.js";
import { thoughtHeadline } from "../renderer/workgroups.js";
import type { RunStatus } from "../renderer/timeline.js";
import { splitSettled } from "./markdown.js";

/** Where the agent runs: this computer, or a `klein serve` machine. */
export interface ChatBackend {
  /** "this computer", or the server's name. */
  readonly label: string;
  readonly remote: boolean;
  /** The permission modes the machine allows; undefined means all. */
  readonly permissionModes: readonly PermissionMode[] | undefined;
  detect(): Promise<ProviderStatus[]>;
  createAgent(options: CreateAgentOptions): Promise<AgentSession>;
  resumeSession(options: ResumeSessionOptions): Promise<AgentSession>;
  close(): Promise<void>;
}

export interface ChatSettings {
  cwd: string;
  provider: ProviderId;
  model?: string;
  effort?: ReasoningEffort;
  mode: PermissionMode;
}

/** One printed piece of the transcript. Once added it never changes: the terminal has it. */
export type Entry = { id: number } & (
  | { kind: "banner"; settings: ChatSettings; where: string; restarted: boolean; remote?: boolean }
  | { kind: "user"; text: string }
  | { kind: "markdown"; text: string }
  | { kind: "tool"; tool: ToolInvocation; status: RunStatus; output: string; nested: boolean }
  | { kind: "thought"; text: string; nested: boolean }
  | { kind: "notice"; level: "info" | "warning" | "error"; text: string }
  | { kind: "checklist"; items: ChecklistItem[]; previous: ChecklistItem[] | undefined }
  | { kind: "answer"; title: string; answer: string; tone: "allow" | "deny" | "neutral" }
  | { kind: "summary"; elapsedMs: number; stop: StopReason; detail?: string; changes: FileChange[]; usage: Usage; cost?: number }
  | { kind: "status"; rows: [string, string][] }
  | { kind: "help" }
);

export type EntryInput = Entry extends infer E ? (E extends Entry ? Omit<E, "id"> : never) : never;

export interface RunningTool {
  tool: ToolInvocation;
  output: string;
  nested: boolean;
  startedAt: number;
}

export interface PendingApproval {
  request: PermissionRequest;
  resolve: (response: PermissionResponse) => void;
}

/** What is going on now: drawn under the transcript and redrawn as it changes. */
export interface LiveState {
  settings: ChatSettings;
  hasSession: boolean;
  nativeSessionId: string | undefined;
  busy: boolean;
  turnStartedAt: number | undefined;
  /** The reply's last block, still coming in. */
  streaming: string;
  thinking: boolean;
  tools: RunningTool[];
  /** A status the agent keeps updating (retries), or what Klein is doing ("Starting"). */
  status: string | undefined;
  approvals: PendingApproval[];
  /** Messages typed during a turn, waiting for theirs. */
  queued: { turnId: string; text: string }[];
  usage: Usage;
  limits: RateLimit[];
  /** Tokens the agent has written this turn, as far as it says. */
  turnOutputTokens: number | undefined;
}

export interface Snapshot {
  entries: readonly Entry[];
  live: LiveState;
}

/** Tools whose row would only repeat what the chat showed already. */
const QUIET_TOOLS = new Set(["AskUserQuestion"]);
/** How long a settled turn's promise waits for its events to be drawn. */
const SETTLE_GRACE_MS = 1_000;
/** Enough of a tool's output to show how it ended. */
const OUTPUT_KEEP = 16_000;

/**
 * One agent session and its transcript. The terminal UI and the piped
 * printer both draw from it: entries are appended, never changed, and the
 * live state is what is still moving.
 */
export class ChatController {
  readonly #backend: ChatBackend;
  readonly #interactive: boolean;
  #session: AgentSession | undefined;
  #entries: Entry[] = [];
  #nextId = 1;
  #live: LiveState;
  #snapshot: Snapshot;
  readonly #listeners = new Set<() => void>();
  readonly #textDeltaListeners = new Set<(text: string) => void>();

  /** Turns sent and not yet settled. */
  readonly #outstanding = new Set<string>();
  #runningTurn: string | undefined;
  /** A model for each turn, for agents that can't switch mid-session. */
  #turnModel: string | undefined;
  /** An effort picked here; null puts the agent's own back. */
  #turnEffort: ReasoningEffort | null | undefined;
  #reasoning = "";
  #checklist: ChecklistItem[] | undefined;
  #idle: (() => void) | undefined;
  #lastOutcome: "completed" | "failed" | "interrupted" = "completed";

  constructor(backend: ChatBackend, settings: ChatSettings, interactive: boolean) {
    this.#backend = backend;
    this.#interactive = interactive;
    this.#live = {
      settings,
      hasSession: false,
      nativeSessionId: undefined,
      busy: false,
      turnStartedAt: undefined,
      streaming: "",
      thinking: false,
      tools: [],
      status: undefined,
      approvals: [],
      queued: [],
      usage: {},
      limits: [],
      turnOutputTokens: undefined,
    };
    this.#snapshot = { entries: this.#entries, live: this.#live };
  }

  get backend(): ChatBackend {
    return this.#backend;
  }

  get session(): AgentSession | undefined {
    return this.#session;
  }

  get lastOutcome(): "completed" | "failed" | "interrupted" {
    return this.#lastOutcome;
  }

  // ---- store ----------------------------------------------------------------

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Fires synchronously on every top-level streamed text delta (0ms TTFT in piped mode). */
  subscribeTextDelta(listener: (text: string) => void): () => void {
    this.#textDeltaListeners.add(listener);
    return () => this.#textDeltaListeners.delete(listener);
  }

  #emitTextDelta(text: string): void {
    if (text === "" || this.#textDeltaListeners.size === 0) return;
    for (const listener of this.#textDeltaListeners) listener(text);
  }

  snapshot(): Snapshot {
    return this.#snapshot;
  }

  #emit(): void {
    this.#snapshot = { entries: this.#entries, live: this.#live };
    for (const listener of this.#listeners) listener();
  }

  #update(patch: Partial<LiveState>): void {
    this.#live = { ...this.#live, ...patch };
    this.#emit();
  }

  /** Add to the transcript. */
  post(entry: EntryInput): void {
    this.#entries = [...this.#entries, { ...entry, id: this.#nextId++ } as Entry];
    this.#emit();
  }

  note(text: string, level: "info" | "warning" | "error" = "info"): void {
    this.post({ kind: "notice", level, text });
  }

  // ---- session --------------------------------------------------------------

  /** Start the session (or go on with `resume`). Throws what the agent said when it can't. */
  async open(resume?: string): Promise<void> {
    let settings = this.#live.settings;
    const mode = allowedMode(this.#backend.permissionModes, settings.mode);
    if (allowsMore(mode, settings.mode)) {
      throw new Error(`${this.#backend.label} doesn't allow ${modeLabel(settings.mode)}. Pick another permission with --mode.`);
    }
    if (mode !== settings.mode) {
      this.note(`${this.#backend.label} doesn't allow ${modeLabel(settings.mode)}. Using ${modeLabel(mode)}.`, "warning");
      settings = { ...settings, mode };
      this.#update({ settings });
    }
    const options: CreateAgentOptions = {
      provider: settings.provider,
      cwd: settings.cwd,
      permissionMode: settings.mode,
      onPermissionRequest: (request) => this.#ask(request),
      ...(settings.model !== undefined ? { model: settings.model } : {}),
      ...(settings.effort !== undefined ? { reasoningEffort: settings.effort } : {}),
    };
    const session =
      resume !== undefined
        ? await this.#backend.resumeSession({ ...options, sessionId: resume })
        : await this.#backend.createAgent(options);
    this.#session = session;
    this.#checklist = undefined;
    this.#update({ hasSession: true, nativeSessionId: session.nativeSessionId, usage: { ...session.usage } });
    void this.#pump(session);
  }

  async #pump(session: AgentSession): Promise<void> {
    try {
      for await (const event of session) {
        if (session !== this.#session) break;
        this.#onEvent(event);
      }
    } catch (error) {
      if (session === this.#session) this.note((error as Error).message, "error");
    }
  }

  /** Resolves once the agent has said its model, or after `ms`: the banner is better with it. */
  async modelKnown(ms: number): Promise<void> {
    if (this.#live.settings.model !== undefined) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(done, ms);
      const stop = this.subscribe(() => {
        if (this.#live.settings.model !== undefined) done();
      });
      function done(): void {
        clearTimeout(timer);
        stop();
        resolve();
      }
    });
  }

  /** The banner: what runs where. */
  banner(where: string, restarted = false): void {
    this.post({ kind: "banner", settings: this.#live.settings, where, restarted, remote: this.#backend.remote });
  }

  /** Close this session and start another with these settings. */
  async restart(settings: ChatSettings, where: string): Promise<void> {
    if (this.#live.busy) this.stop();
    const old = this.#session;
    this.#session = undefined;
    this.#outstanding.clear();
    for (const approval of this.#live.approvals) approval.resolve({ behavior: "deny" });
    this.#runningTurn = undefined;
    this.#turnModel = undefined;
    this.#turnEffort = undefined;
    this.#flushText();
    this.#update({
      settings,
      hasSession: false,
      nativeSessionId: undefined,
      busy: false,
      tools: [],
      approvals: [],
      queued: [],
      status: "Starting",
      usage: {},
      turnStartedAt: undefined,
    });
    if (old !== undefined) void old.close().catch(() => undefined);
    try {
      await this.open();
      await this.modelKnown(1_500);
      this.#update({ status: undefined });
      this.banner(where, true);
    } catch (error) {
      this.#update({ status: undefined });
      this.note((error as Error).message, "error");
    }
  }

  async close(): Promise<void> {
    for (const approval of this.#live.approvals) approval.resolve({ behavior: "deny" });
    const session = this.#session;
    this.#session = undefined;
    if (session !== undefined) {
      await Promise.race([session.close().catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 3_000))]);
    }
    await this.#backend.close().catch(() => undefined);
  }

  // ---- turns ----------------------------------------------------------------

  /**
   * Send a message: now, or queued behind the running turn (shown once its
   * turn starts). `shown` is what the transcript says, when that isn't what
   * goes to the agent (an expanded /command).
   */
  send(text: string, shown = text): void {
    const session = this.#session;
    if (session === undefined) {
      this.note("No session. /new starts one.", "warning");
      return;
    }
    const options: TurnOptions = {
      ...(this.#turnModel !== undefined ? { model: this.#turnModel } : {}),
      ...(this.#turnEffort !== undefined ? { reasoningEffort: this.#turnEffort } : {}),
    };
    const waiting = this.#live.busy;
    const turn = session.prompt(text, options);
    this.#outstanding.add(turn.turnId);
    if (waiting) this.#update({ busy: true, queued: [...this.#live.queued, { turnId: turn.turnId, text: shown }] });
    else {
      this.post({ kind: "user", text: shown });
      this.#update({ busy: true });
    }
    // The turn's events settle it, once drawn; its promise only covers a turn
    // that ends without them (a queued one taken back, a session that died).
    resultOnly(turn).then(
      () => setTimeout(() => this.#settle(turn.turnId), SETTLE_GRACE_MS),
      (error: unknown) =>
        setTimeout(() => {
          if (!this.#outstanding.has(turn.turnId)) return;
          if (session === this.#session && !/cancel/i.test((error as Error).message)) {
            this.note((error as Error).message, "error");
            this.#lastOutcome = "failed";
          }
          this.#settle(turn.turnId);
        }, SETTLE_GRACE_MS),
    );
  }

  #settle(turnId: string): void {
    if (!this.#outstanding.delete(turnId)) return;
    const queued = this.#live.queued.filter((entry) => entry.turnId !== turnId);
    const busy = this.#outstanding.size > 0;
    this.#update({ busy, queued, ...(busy ? {} : { turnStartedAt: undefined, status: undefined, thinking: false }) });
    if (!busy) this.#idle?.();
  }

  /** Resolves once no turn is running or queued. */
  whenIdle(): Promise<void> {
    if (!this.#live.busy) return Promise.resolve();
    return new Promise((resolve) => {
      this.#idle = () => {
        this.#idle = undefined;
        resolve();
      };
    });
  }

  /** Stop the running turn and drop what's queued behind it. */
  stop(): void {
    const session = this.#session;
    if (session === undefined || !this.#live.busy) return;
    const dropped: string[] = [];
    for (const queued of session.queuedTurns) {
      if (!session.cancelQueued(queued.turnId)) continue;
      const entry = this.#live.queued.find((item) => item.turnId === queued.turnId);
      if (entry !== undefined) dropped.push(entry.text);
    }
    if (dropped.length > 0) {
      this.note(`Dropped ${dropped.length === 1 ? "the queued message" : `${dropped.length} queued messages`}: ${dropped.map((text) => text.split("\n")[0]).join(" · ")}`);
    }
    this.#update({ status: "Stopping", queued: this.#live.queued.filter((entry) => !dropped.includes(entry.text)) });
    void session.interrupt().catch((error: unknown) => this.note((error as Error).message, "error"));
  }

  /** Send the first queued message into the running turn. */
  async steer(): Promise<boolean> {
    const session = this.#session;
    const turnId = session?.queuedTurns[0]?.turnId ?? this.#live.queued[0]?.turnId;
    if (session === undefined || turnId === undefined) return false;
    return session.steer(turnId).catch(() => false);
  }

  // ---- settings -------------------------------------------------------------

  async listModels(): Promise<ModelInfo[]> {
    if (this.#session === undefined) return [];
    return this.#session.listModels();
  }

  get currentModel(): string | undefined {
    return this.#turnModel ?? this.#live.settings.model;
  }

  get currentEffort(): ReasoningEffort | undefined {
    return this.#turnEffort === null ? undefined : (this.#turnEffort ?? this.#live.settings.effort);
  }

  /** Switch model now where the agent can, else from the next message on. */
  async setModel(model: string): Promise<void> {
    const session = this.#session;
    if (session === undefined) return;
    if (session.capabilities.midSessionModelChange !== "none") {
      try {
        await session.setModel(model);
        this.#turnModel = undefined;
        this.#update({ settings: { ...this.#live.settings, model } });
        return;
      } catch {
        // Fall back to asking for it turn by turn.
      }
    }
    this.#turnModel = model;
    this.#update({ settings: { ...this.#live.settings, model } });
  }

  setEffort(effort: ReasoningEffort | "default"): void {
    this.#turnEffort = effort === "default" ? null : effort;
    const { effort: _effort, ...rest } = this.#live.settings;
    this.#update({ settings: effort === "default" ? rest : { ...rest, effort } });
  }

  async setMode(mode: PermissionMode): Promise<void> {
    if (this.#backend.permissionModes !== undefined && !this.#backend.permissionModes.includes(mode)) {
      throw new Error(`${this.#backend.label} doesn't allow ${modeLabel(mode)}`);
    }
    if (!modeHolds(mode, this.#live.settings.provider, this.#backend.remote)) {
      throw new Error(`${PROVIDER_LABELS[this.#live.settings.provider]} can't be held to ${modeLabel(mode)}${this.#backend.remote ? " there" : ""}`);
    }
    await this.#session?.setPermissionMode(mode);
    this.#update({ settings: { ...this.#live.settings, mode } });
  }

  // ---- approvals ------------------------------------------------------------

  #ask(request: PermissionRequest): Promise<PermissionResponse> {
    // Only looking: refused without asking, except what is the user's to answer.
    if (this.#live.settings.mode === "read-only" && request.kind !== "question" && request.requiresUserInteraction !== true) {
      return Promise.resolve({ behavior: "deny", message: "session is read-only" });
    }
    if (!this.#interactive) {
      this.note(`Denied ${request.title}: nobody is here to ask. Try --mode auto or full-access.`, "warning");
      return Promise.resolve({ behavior: "deny", message: "The user isn't there to approve this; it was denied." });
    }
    this.#flushText();
    return new Promise((resolve) => {
      this.#update({ approvals: [...this.#live.approvals, { request, resolve }] });
    });
  }

  /** Answer an approval, and say in the transcript how. */
  resolveApproval(
    requestId: string,
    response: PermissionResponse,
    record?: { answer: string; tone: "allow" | "deny" | "neutral"; title?: string },
  ): void {
    const approval = this.#live.approvals.find((entry) => entry.request.id === requestId);
    if (approval === undefined) return;
    this.#update({ approvals: this.#live.approvals.filter((entry) => entry !== approval) });
    if (record !== undefined) this.post({ kind: "answer", answer: record.answer, tone: record.tone, title: record.title ?? approval.request.title });
    approval.resolve(response);
  }

  // ---- events ---------------------------------------------------------------

  /** The reply's settled blocks into the transcript; the rest stays live. */
  #pushText(text: string): void {
    const prev = this.#live.streaming;
    const combined = prev + text;
    // Extending an existing line without a newline can never finish the preceding block or start a new one.
    if (!prev.endsWith("\n") && !text.includes("\n")) {
      this.#update({ streaming: combined });
      return;
    }
    const { settled, rest } = splitSettled(combined);
    if (settled.trim()) this.post({ kind: "markdown", text: settled });
    this.#update({ streaming: rest });
  }

  /** The whole reply so far into the transcript. */
  #flushText(): void {
    const text = this.#live.streaming;
    if (text === "") return;
    this.#live = { ...this.#live, streaming: "" };
    if (text.trim()) this.post({ kind: "markdown", text });
    else this.#emit();
  }

  #onEvent(event: AgentEvent): void {
    const live = this.#live;
    switch (event.type) {
      case "session.started":
        this.#update({
          nativeSessionId: event.nativeSessionId ?? this.#session?.nativeSessionId,
          ...(event.model !== undefined && live.settings.model === undefined ? { settings: { ...live.settings, model: event.model } } : {}),
        });
        break;
      case "turn.started": {
        const queued = live.queued.find((entry) => entry.turnId === event.turnId);
        if (queued !== undefined) {
          this.#flushText();
          this.post({ kind: "user", text: queued.text });
        }
        this.#runningTurn = event.turnId;
        this.#update({
          queued: live.queued.filter((entry) => entry !== queued),
          turnStartedAt: Date.now(),
          status: undefined,
          turnOutputTokens: undefined,
          nativeSessionId: this.#session?.nativeSessionId ?? live.nativeSessionId,
        });
        break;
      }
      case "turn.steered": {
        const queued = live.queued.find((entry) => entry.turnId === event.turnId);
        this.#flushText();
        if (queued !== undefined) this.post({ kind: "user", text: queued.text });
        this.#update({ queued: live.queued.filter((entry) => entry !== queued) });
        this.note("Sent into the running turn");
        break;
      }
      case "message.delta":
        if (event.subagentId !== undefined) break;
        this.#emitTextDelta(event.text);
        this.#pushText(event.text);
        break;
      case "message.completed":
        if (event.subagentId !== undefined) break;
        // Agents that don't stream send the message whole, once.
        if (live.streaming === "" && !this.#streamedSinceWork) {
          this.#emitTextDelta(event.text);
          this.#pushText(event.text);
        }
        this.#flushText();
        this.#streamedSinceWork = false;
        break;
      case "reasoning.started":
        this.#reasoning = "";
        this.#update({ thinking: true });
        break;
      case "reasoning.delta":
        this.#reasoning += event.text;
        break;
      case "reasoning.completed": {
        const headline = thoughtHeadline(event.text ?? this.#reasoning);
        this.#reasoning = "";
        this.#update({ thinking: false });
        if (headline) {
          this.#flushText();
          this.post({ kind: "thought", text: headline, nested: event.subagentId !== undefined });
        }
        break;
      }
      case "tool.started":
        this.#flushText();
        this.#update({ tools: [...live.tools, { tool: event.tool, output: "", nested: event.subagentId !== undefined, startedAt: Date.now() }] });
        break;
      case "tool.output": {
        const running = live.tools.find((entry) => entry.tool.id === event.toolId);
        if (running === undefined) break;
        this.#update({
          tools: live.tools.map((entry) => (entry === running ? { ...entry, output: (entry.output + event.chunk).slice(-OUTPUT_KEEP) } : entry)),
        });
        break;
      }
      case "tool.completed": {
        const running = live.tools.find((entry) => entry.tool.id === event.toolId);
        if (running === undefined) break;
        this.#update({ tools: live.tools.filter((entry) => entry !== running) });
        if (QUIET_TOOLS.has(running.tool.name)) break;
        this.#flushText();
        const output = running.output || resultText(event.result);
        this.post({ kind: "tool", tool: running.tool, status: event.outcome, output, nested: running.nested });
        break;
      }
      case "checklist.updated": {
        const previous = this.#checklist;
        this.#checklist = event.items;
        this.#flushText();
        this.post({ kind: "checklist", items: event.items, previous });
        break;
      }
      case "subagent.started":
        if (event.subagent.background) {
          this.#flushText();
          this.note(`Started ${event.subagent.name ?? event.subagent.kind ?? "an agent"} in the background${event.subagent.task ? `: ${event.subagent.task}` : ""}`);
        }
        break;
      case "subagent.completed":
        if (event.subagent.background) {
          const summary = event.summary?.trim().split("\n", 1)[0];
          const how = event.outcome === "success" ? "finished" : event.outcome === "error" ? "failed" : "stopped";
          this.note(`${event.subagent.name ?? event.subagent.task ?? "Background agent"} ${how}${summary ? `: ${summary}` : ""}`);
        }
        break;
      case "permission.resolved": {
        const approval = live.approvals.find((entry) => entry.request.id === event.requestId);
        if (approval !== undefined && event.behavior === "canceled") {
          this.resolveApproval(approval.request.id, { behavior: "deny" }, { answer: "withdrawn by the agent", tone: "neutral" });
        }
        break;
      }
      case "usage.updated":
        this.#update({
          usage: { ...live.usage, ...event.usage },
          ...(event.usage.outputTokens !== undefined ? { turnOutputTokens: event.usage.outputTokens } : {}),
        });
        break;
      case "limits.updated":
        this.#update({ limits: event.limits });
        break;
      case "model.changed":
        this.#update({ settings: { ...live.settings, model: event.model } });
        break;
      case "mode.changed":
        if (event.mode !== live.settings.mode) this.#update({ settings: { ...live.settings, mode: event.mode } });
        break;
      case "notice":
        if (event.key !== undefined) this.#update({ status: event.message });
        else {
          this.#flushText();
          this.note(event.message, event.level);
        }
        break;
      case "turn.completed":
        this.#flushText();
        this.#finishTurn(event.turnId, event.result);
        break;
      case "turn.failed":
        // A queued message taken back never ran; "Dropped" said so.
        if (event.turnId !== this.#runningTurn && /cancel/i.test(event.error.message)) {
          if (event.turnId !== undefined) this.#settle(event.turnId);
          break;
        }
        this.#flushText();
        this.note(event.error.message, "error");
        this.#lastOutcome = "failed";
        if (event.turnId === this.#runningTurn) this.#runningTurn = undefined;
        this.#update({ tools: [], status: undefined, thinking: false });
        if (event.turnId !== undefined) this.#settle(event.turnId);
        break;
      case "session.error":
        this.note(event.error.message, "error");
        break;
      case "session.ended":
        if (event.reason !== "closed") {
          this.#flushText();
          this.note(`The agent ${event.reason === "exit" ? "exited" : "stopped with an error"}. /new starts a new session.`, "error");
          this.#session = undefined;
          this.#outstanding.clear();
          this.#update({ hasSession: false, busy: false, tools: [], queued: [], approvals: [], turnStartedAt: undefined });
          this.#idle?.();
        }
        break;
      default:
        break;
    }
    if (event.type === "message.delta" && event.subagentId === undefined) this.#streamedSinceWork = true;
    if (event.type === "tool.started") this.#streamedSinceWork = false;
  }

  /** Whether the current message streamed, so its `message.completed` isn't printed twice. */
  #streamedSinceWork = false;

  #finishTurn(turnId: string | undefined, result: TurnResult): void {
    const live = this.#live;
    const elapsedMs = turnId === this.#runningTurn && live.turnStartedAt !== undefined ? Date.now() - live.turnStartedAt : 0;
    const usage = { ...live.usage, ...(this.#session?.usage ?? {}) };
    this.post({
      kind: "summary",
      elapsedMs,
      stop: result.stopReason,
      ...(result.stopDetail !== undefined ? { detail: result.stopDetail } : {}),
      changes: result.filesChanged,
      usage,
      ...(result.usage?.costUSD !== undefined ? { cost: result.usage.costUSD } : {}),
    });
    this.#lastOutcome = result.stopReason === "interrupted" ? "interrupted" : result.stopReason === "error" ? "failed" : "completed";
    if (turnId === this.#runningTurn) this.#runningTurn = undefined;
    this.#update({ usage, tools: [], status: undefined, thinking: false, turnStartedAt: undefined });
    if (turnId !== undefined) this.#settle(turnId);
  }
}

/** A tool's result as text, when its output didn't stream. */
function resultText(result: unknown): string {
  if (typeof result === "string") return result;
  if (result !== null && typeof result === "object") {
    const record = result as Record<string, unknown>;
    for (const key of ["output", "stdout", "content", "text", "aggregatedOutput"]) {
      const value = record[key];
      if (typeof value === "string") return value;
      if (Array.isArray(value)) {
        const text = value
          .map((part) => (typeof part === "string" ? part : part !== null && typeof part === "object" && typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : ""))
          .join("");
        if (text) return text;
      }
    }
  }
  return "";
}
