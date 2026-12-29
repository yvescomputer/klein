// Klein's thread tools in the main process: the host around the klein-threads
// MCP server (threads-mcp/). Every local chat whose agent takes MCP servers
// gets it, so its agent can list and read the user's threads (Klein's chats),
// start new ones, message them, wait for their replies and stop them.
//
// A thread an agent starts is one of two kinds. A subthread (the default)
// works for the chat that started it: it is listed under that chat, reports
// back to it, and may talk to any thread but not start threads itself. An
// independent thread (start_thread's independent) is a top-level thread of
// its own that only remembers where it came from (spawnedFrom); it may start
// threads too, up to MAX_THREAD_GENERATIONS agent-started threads deep. The
// user can make a subthread independent later (promote).
//
// The transport is Klein Computer's: on Linux the agent runs
// threads-mcp.mjs with Klein's binary as Node, and it calls back over a
// private unix socket (bridge.ts) with the chat's token; on macOS, where
// Klein.app's RunAsNode fuse is off, and on Windows, Klein serves the tools
// itself over HTTP on 127.0.0.1 (mcp-http.ts), on a Mac only to the agent
// it started.
//
// What it may do follows the calling chat's permission mode: in read-only
// (or plan) mode only looking; a thread it starts runs in its own mode; and it
// may not message a thread that runs with more permissions than it has, which
// would be a way round its own. Starting and messaging go through the
// renderer (ThreadRequest), which owns the tabs, so they behave exactly as
// if the user had typed there.
//
// A thread owes its next reply to the chats that started or messaged it. When
// it finishes and the asker isn't waiting for it (wait_for_thread), the reply
// is sent to the asker as a message from Klein, so an agent that ended its
// turn hears that its threads are done without the user telling it.

import { BridgeServer, bridgeSocketPath, McpHttpServer, textResult } from "@klein-kit/computer";
import { mcpHttpPeer } from "./mcp-peer.js";
import type { ToolResult } from "@klein-kit/computer";
import type {
  AgentEvent,
  McpServerConfig,
  ModelInfo,
  PermissionMode,
  ProviderId,
  ProviderStatus,
  ProviderUsage,
  ReasoningEffort,
  TurnResult,
} from "@klein-kit/core";
import { parseVerdict } from "@klein-kit/orchestrate";
import { isPermissionMode, NO_PROJECT, PERMISSION_MODES, PROVIDER_LABELS } from "../shared/ipc.js";
import type { Project, ThreadReport, ThreadRequest, WorktreeInfo } from "../shared/ipc.js";
import {
  ACTING_THREAD_TOOLS,
  MAX_REPORTING_THREADS,
  MAX_THREAD_GENERATIONS,
  THREAD_AGENTS,
  THREAD_MODES,
  THREAD_TOOLS,
  THREADS_ACCESS_ENDED,
  THREADS_INSTRUCTIONS,
  THREADS_SERVER_NAME,
  THREADS_SOCKET_ENV,
  THREADS_TOKEN_ENV,
} from "../threads-mcp/tools.js";
import { findNamedModel, namedAgent } from "../shared/model-names.js";
import { executionHint } from "./machine-tools.js";
import type { ExecutionHint } from "../shared/machines.js";
import type { ChatRecord } from "./store.js";

/** wait_for_thread may wait this long, plus room for the answer. */
const TOOL_TIMEOUT_SEC = 31 * 60;
const DEFAULT_WAIT_SEC = 600;
/** How often a wait looks again, besides the events that wake it. */
const WAIT_POLL_MS = 1000;
/** Soft character budget for read_thread history. Always return the newest message in full. */
const MAX_READ = 24_000;
/** Threads finishing close together report back in one message. */
const REPORT_DEBOUNCE_MS = 1500;
/** How much of a diff goes into a review's prompt; past it, the reviewer reads the diff itself. */
const REVIEW_DIFF = 20_000;
/** How long list_agents waits for an agent's models or the plans before going without. */
const LOOKUP_MS = 20_000;
const MODELS_TTL_MS = 10 * 60_000;
const USAGE_TTL_MS = 5 * 60_000;
/** Who reviews by default: an agent from another provider than the caller's, in this order. */
const REVIEWERS: readonly ProviderId[] = ["codex", "claude", "cursor", "opencode", "pi", "antigravity"];

/** Where a model named without its agent is looked for: the vendors' own agents before the ones that resell them. */
const MODEL_OWNERS: readonly ProviderId[] = ["claude", "codex", "antigravity", "cursor", "opencode", "pi"];

export type ThreadStatus = "working" | "waiting_for_user" | "idle" | "asleep";

/** What a token stands for; the bridge hands this very object to every call, so a mode change applies at once. */
interface Binding {
  chatId: string;
  mode: PermissionMode;
  /** The agent CLI's process, once spawned: on macOS the only one, with what it runs, that may use the token. */
  agentPid?: number;
}

export interface ThreadHostOptions {
  machineTool?(caller: { chatId: string; mode: PermissionMode }, name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<unknown>;
  machineLabel?(id: string): string;
  /** dist/threads-mcp.mjs (outside the asar when packaged). */
  mcpScript: string;
  /** What runs the MCP script, as Node (ELECTRON_RUN_AS_NODE): Klein's own binary (default: process.execPath). */
  runtime?: string;
  /** Where the bridge socket goes (default: $XDG_RUNTIME_DIR); tests use their own. */
  runtimeDir?: string;
  version?: string;
  /** Which transport (default: this OS's). */
  platform?: NodeJS.Platform;
  /** MCP transport: loopback HTTP (default on all OSes) or legacy Unix socket bridge. */
  transport?: "http" | "bridge";
  /** The chats the user can see (the workspace's, not removed projects'), newest first. */
  chats(): ChatRecord[];
  chat(id: string): ChatRecord | undefined;
  projects(): Project[];
  /** The mode a chat runs in, or wakes up in. */
  modeOf(chat: ChatRecord): PermissionMode;
  /** Whether the chat has a session, whether its agent has unfinished work, and how it takes a steer. */
  activity(chatId: string): { live: boolean; running: boolean; steering?: "native" | "emulated" };
  /** Stops the chat's turn; false when nothing ran. */
  interrupt(chatId: string): Promise<boolean>;
  rename(chatId: string, title: string): void;
  /** Has the renderer start a thread or send to one, as the user would; resolves once the prompt is sent. */
  request(request: ThreadRequest, signal: AbortSignal): Promise<{ chatId: string; steered?: boolean; steerError?: string }>;
  /** The agents installed on this computer (list_agents, and which may run a thread). */
  providers?(): Promise<ProviderStatus[]>;
  /** An agent's models, as it lists them. */
  models?(provider: ProviderId, projectId: string): Promise<ModelInfo[]>;
  /** How much of each plan's limits is used. */
  usage?(providers: ProviderId[]): Promise<ProviderUsage[]>;
  /** A folder's changes for a review, as a diff: the uncommitted ones, or those since `base`. */
  diff?(cwd: string, base?: string): Promise<string>;
  /** What a worktree thread did since its worktree was cut: its commits and a diff summary. */
  worktreeChanges?(worktree: WorktreeInfo): Promise<string | undefined>;
  /** A thread that reports back moved on: its card in the chat that started it follows. */
  report?(report: ThreadReport): void;
}

/** A thread an agent started that tells it how it went (report_back, review). */
interface Report {
  info: ThreadReport;
  /** Klein sends the starting chat the reply when it finishes (else it waits or reads). */
  reportBack: boolean;
  /** The starting chat has the reply: sent, waited for or read. */
  delivered: boolean;
  /** What its turns said they changed. */
  files: Set<string>;
  last?: TurnResult;
  error?: string;
  review: boolean;
}

class ThreadError extends Error {
  constructor(
    readonly code: "INVALID_ARGUMENT" | "NO_SUCH_THREAD" | "READ_ONLY" | "NOT_ALLOWED" | "FAILED",
    message: string,
  ) {
    super(message);
  }
}

function errorResult(code: string, message: string): ToolResult {
  return { content: [{ type: "text", text: `${code}: ${message}` }], isError: true };
}

const rank = (mode: PermissionMode) => PERMISSION_MODES.indexOf(mode);

/** Tools that start a thread: not for subthreads. */
const STARTING_TOOLS: ReadonlySet<string> = new Set(["start_thread", "review"]);

/** Working for the thread that started it (it reports back, or that thread waits on its review), not on its own. */
function forParent(report: Report): boolean {
  return report.reportBack || report.review;
}

function statusWords(status: ThreadReport["status"]): string {
  return status === "completed" ? "finished" : status === "failed" ? "failed" : status === "stopped" ? "was stopped" : "is still working";
}

/** `promise`, or undefined if it fails or takes longer than `ms`. */
function within<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(undefined);
      },
    );
  });
}

// ---- arguments --------------------------------------------------------------------------------

function text(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new ThreadError("INVALID_ARGUMENT", `${key} must be a string.`);
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

function required(args: Record<string, unknown>, key: string): string {
  const value = text(args, key);
  if (value === undefined) throw new ThreadError("INVALID_ARGUMENT", `${key} is required.`);
  return value;
}

function integer(args: Record<string, unknown>, key: string, min: number, max: number, fallback: number): number {
  const value = args[key];
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value)) throw new ThreadError("INVALID_ARGUMENT", `${key} must be a whole number.`);
  return Math.min(max, Math.max(min, value));
}

function flag(args: Record<string, unknown>, key: string): boolean {
  const value = args[key];
  if (value === undefined || value === null) return false;
  if (typeof value !== "boolean") throw new ThreadError("INVALID_ARGUMENT", `${key} must be true or false.`);
  return value;
}

// ---- the host ---------------------------------------------------------------------------------

export class ThreadHost {
  readonly #options: ThreadHostOptions;
  readonly #platform: NodeJS.Platform;
  #bridge: Promise<BridgeServer<Binding>> | undefined;
  #http: Promise<McpHttpServer<Binding>> | undefined;
  /** Tokens by session id: revoked when that session ends. */
  readonly #tokens = new Map<string, string>();
  readonly #bindings = new Map<string, Binding>();
  /** Permission requests each chat's agent is waiting on the user for. */
  readonly #approvals = new Map<string, Set<string>>();
  /** Waits to look again once something happened. */
  readonly #waiters = new Set<() => void>();
  /** Threads that report back, by their chat id. */
  readonly #reports = new Map<string, Report>();
  /** Slots reserved per parent until a start fails or registers its report. */
  readonly #pendingStarts = new Map<string, number>();
  /** Starts by the asking chat's request_id, so a retried start finds the thread already started. */
  readonly #requests = new Map<string, string>();
  /** Report-back messages about to go, by the chat they go to. */
  readonly #due = new Map<string, ReturnType<typeof setTimeout>>();
  readonly #models = new Map<string, { at: number; models: Promise<ModelInfo[]> }>();
  #usage: { at: number; usage: Promise<ProviderUsage[]> } | undefined;

  constructor(options: ThreadHostOptions) {
    this.#options = options;
    this.#platform = options.platform ?? process.platform;
  }

  async warm(): Promise<void> {
    if (this.#options.transport !== "bridge") {
      await this.#listenHttp().catch(() => undefined);
    }
  }

  /**
   * The klein-threads MCP server for a new local session of `chatId`, which
   * the user started. Its token is bound to the session once it exists
   * (bindSession).
   */
  async attach(chatId: string, mode: PermissionMode): Promise<{ config: McpServerConfig; token: string }> {
    const binding: Binding = { chatId, mode };
    if (this.#options.transport !== "bridge" || this.#platform === "darwin" || this.#platform === "win32") {
      const http = await this.#listenHttp();
      const token = http.issue(binding);
      this.#bindings.set(token, binding);
      return {
        token,
        config: { name: THREADS_SERVER_NAME, url: http.url(token), autoApprove: true, toolTimeoutSec: TOOL_TIMEOUT_SEC },
      };
    }
    const bridge = await this.#listen();
    const token = bridge.issue(binding);
    this.#bindings.set(token, binding);
    return {
      token,
      config: {
        name: THREADS_SERVER_NAME,
        // Klein's own binary as plain Node: nothing else needs to be installed.
        command: this.#options.runtime ?? process.execPath,
        args: [this.#options.mcpScript],
        env: { ELECTRON_RUN_AS_NODE: "1", [THREADS_SOCKET_ENV]: bridge.path, [THREADS_TOKEN_ENV]: token },
        // What they may do is decided here, by the chat's mode; the agent needn't ask.
        autoApprove: true,
        toolTimeoutSec: TOOL_TIMEOUT_SEC,
        startupTimeoutSec: 30,
      },
    };
  }

  /** The agent attach()'s server was handed to is spawned: on macOS only it, and what it runs, may use the token. */
  agentStarted(token: string, pid: number): void {
    const binding = this.#bindings.get(token);
    if (binding) binding.agentPid = pid;
  }

  bindSession(sessionId: string, token: string): void {
    this.#tokens.set(sessionId, token);
  }

  /** The session's mode changed, picked by the user or reported by the agent. */
  setMode(sessionId: string, mode: string): void {
    const token = this.#tokens.get(sessionId);
    const binding = token !== undefined ? this.#bindings.get(token) : undefined;
    if (binding && isPermissionMode(mode)) binding.mode = mode;
  }

  /** A token that never got a session (it failed to start). */
  revoke(token: string): void {
    this.#bindings.delete(token);
    void this.#bridge?.then((bridge) => bridge.revoke(token)).catch(() => undefined);
    void this.#http?.then((http) => http.revoke(token)).catch(() => undefined);
  }

  /** The session ended or was closed: its token goes. */
  detach(sessionId: string): void {
    const token = this.#tokens.get(sessionId);
    this.#tokens.delete(sessionId);
    if (token !== undefined) this.revoke(token);
    this.#wake();
  }

  /**
   * Every chat's events, after main has accounted for them: whether its agent
   * waits on the user, and a look for anyone waiting on it.
   */
  event(chatId: string, event: AgentEvent): void {
    let wake = false;
    if (event.type === "permission.requested") {
      const pending = this.#approvals.get(chatId) ?? new Set<string>();
      pending.add(event.request.id);
      this.#approvals.set(chatId, pending);
      wake = true;
    } else if (event.type === "permission.resolved") {
      this.#approvals.get(chatId)?.delete(event.requestId);
      wake = true;
    } else if (
      event.type === "turn.started"
      || event.type === "turn.completed"
      || event.type === "session.ended"
      || (event.type === "turn.failed" && event.error.code !== "QUEUE_CANCELED")
    ) {
      if (event.type !== "turn.started") this.#approvals.delete(chatId);
      wake = true;
    }
    this.#follow(chatId, event);
    if (wake) this.#wake();
  }

  /**
   * A chat's session is gone (closed, or its agent went away). A thread that
   * was to report back stops, quietly: nothing it would say is news, and the
   * window may be going too.
   */
  chatClosed(chatId: string): void {
    const report = this.#reports.get(chatId);
    if (report === undefined || report.info.status !== "running") return;
    report.delivered = true;
    report.error = "Its chat was closed before it finished.";
    this.#settle(report, "stopped");
  }

  /** The user stopped a chat: the threads still working for it stop too. */
  async parentStopped(chatId: string): Promise<void> {
    const working = [...this.#reports.values()].filter(
      (report) => report.info.parentChatId === chatId && report.info.status === "running" && forParent(report),
    );
    await Promise.all(
      working.map(async (report) => {
        report.delivered = true;
        await this.#options.interrupt(report.info.chatId).catch(() => false);
        report.error = "Stopped along with the thread that started it.";
        this.#settle(report, "stopped");
      }),
    );
  }

  /**
   * The user made a subthread a top-level thread of its own: it no longer
   * works for the chat that started it, so it reports nothing back there and
   * its card says where it went. (The store already moved its startedBy to
   * spawnedFrom, which lets it start threads from its next call on.)
   */
  promoted(chatId: string): void {
    const report = this.#reports.get(chatId);
    if (report === undefined) return;
    report.reportBack = false;
    report.review = false;
    report.delivered = true;
    report.info = { ...report.info, independent: true };
    this.#options.report?.(report.info);
  }

  /** The cards a chat's started threads show; for a window that opens it again. */
  reportsOf(chatId: string): ThreadReport[] {
    return [...this.#reports.values()].filter((report) => report.info.parentChatId === chatId).map((report) => report.info);
  }

  /** A thread has yet to report to this chat, or this chat to the one that started it. */
  expects(chatId: string): boolean {
    if (this.#pendingStarts.has(chatId) || this.#due.has(chatId)) return true;
    for (const { info, reportBack, delivered } of this.#reports.values()) {
      if (info.chatId === chatId && info.status === "running") return true;
      if (info.parentChatId === chatId && (info.status === "running" || (reportBack && !delivered))) return true;
    }
    return false;
  }

  async close(): Promise<void> {
    const bridge = this.#bridge;
    const http = this.#http;
    this.#bridge = undefined;
    this.#http = undefined;
    await Promise.all([bridge?.then((server) => server.close()).catch(() => undefined), http?.then((server) => server.close()).catch(() => undefined)]);
    for (const timer of this.#due.values()) clearTimeout(timer);
    this.#due.clear();
  }

  /** One tool call from the chat `binding` stands for. Exposed for tests; never rejects. */
  async call(binding: { chatId: string; mode: PermissionMode }, tool: string, args: Record<string, unknown>, signal: AbortSignal): Promise<ToolResult> {
    try {
      if (!THREAD_TOOLS.some((entry) => entry.name === tool)) throw new ThreadError("INVALID_ARGUMENT", `there is no tool ${tool}.`);
      if (ACTING_THREAD_TOOLS.has(tool) && binding.mode === "read-only") {
        throw new ThreadError("READ_ONLY", "this thread is in read-only mode, so it may look at other threads but not start, message or stop them.");
      }
      if (STARTING_TOOLS.has(tool)) {
        const parent = this.#parentOf(binding.chatId);
        if (parent !== undefined) {
          throw new ThreadError(
            "NOT_ALLOWED",
            `this is a subthread working for the thread “${parent.title}” (id ${parent.id}), so it can't start threads of its own. Message that thread (send_to_thread) or tell the user what you'd start; the user can make this thread independent.`,
          );
        }
      }
      switch (tool) {
        case "list_machines":
        case "run_remote":
        case "remote_job":
        case "stop_remote":
        case "remote_changes":
          if (!this.#options.machineTool) throw new ThreadError("NOT_ALLOWED", "This host does not support compute.");
          return textResult(await this.#options.machineTool(binding, tool, args, signal));
        case "list_threads":
          return textResult(this.#list(binding.chatId, args));
        case "read_thread":
          return textResult(this.#read(binding.chatId, args));
        case "start_thread":
          return textResult(await this.#start(binding, args, signal));
        case "review":
          return textResult(await this.#review(binding, args, signal));
        case "list_agents":
          return textResult(await this.#agents(binding.chatId));
        case "send_to_thread":
          return textResult(await this.#send(binding, args, signal));
        case "wait_for_thread":
          return textResult(await this.#waitFor(binding.chatId, args, signal));
        case "stop_thread":
          return textResult(await this.#stop(binding.chatId, args));
        case "rename_thread":
          return textResult(this.#rename(binding.chatId, args));
        default:
          throw new ThreadError("INVALID_ARGUMENT", `there is no tool ${tool}.`);
      }
    } catch (error) {
      if (error instanceof ThreadError) return errorResult(error.code, error.message);
      return errorResult("FAILED", error instanceof Error ? error.message : String(error));
    }
  }

  // ---- the tools ------------------------------------------------------------------------------

  #list(self: string, args: Record<string, unknown>) {
    const limit = integer(args, "limit", 1, 100, 15);
    const query = text(args, "query")?.toLowerCase();
    const projectArg = text(args, "project");
    const projectId = projectArg === undefined
      ? undefined
      : projectArg.toLowerCase() === "current"
        ? this.#thread(self).projectId
        : this.#findProject(projectArg).id;
    const projects = new Map(this.#options.projects().map((entry) => [entry.id, entry]));
    const threads = this.#options
      .chats()
      .filter((chat) => projectId === undefined || chat.projectId === projectId)
      .filter((chat) => query === undefined || chat.title.toLowerCase().includes(query));
    return {
      threads: threads.slice(0, limit).map((chat) => this.#describe(chat, projects.get(chat.projectId), self)),
      ...(threads.length > limit ? { more: threads.length - limit } : {}),
    };
  }

  #read(self: string, args: Record<string, unknown>) {
    const chat = this.#thread(required(args, "thread_id"));
    const count = integer(args, "messages", 1, 50, 10);
    const transcript = chat.transcript;
    const messages: Array<{ role: "user" | "assistant"; text: string }> = [];
    let budget = MAX_READ;
    // Drop older messages at the boundary instead of cutting a reply in half.
    for (let at = transcript.length - 1; at >= 0 && messages.length < count; at--) {
      const message = transcript[at]!;
      if (messages.length > 0 && message.text.length > budget) break;
      budget -= message.text.length;
      messages.unshift({ role: message.role, text: message.text });
    }
    if (messages.some((message) => message.role === "assistant")) this.#delivered(self, chat.id);
    return {
      ...this.#describe(chat, this.#project(chat.projectId), self),
      ...(transcript.length > messages.length ? { earlier_messages: transcript.length - messages.length } : {}),
      messages,
    };
  }

  async #start(binding: { chatId: string; mode: PermissionMode }, args: Record<string, unknown>, signal: AbortSignal) {
    const prompt = required(args, "prompt");
    const self = this.#thread(binding.chatId);
    const requestId = text(args, "request_id");
    const key = requestId !== undefined ? `${self.id}\0${requestId}` : undefined;
    const known = key !== undefined ? this.#requests.get(key) : undefined;
    if (known !== undefined && this.#options.chat(known) !== undefined) {
      return { ...this.#startedView(known, binding.mode), note: "already started with this request_id" };
    }
    const projectArg = text(args, "project");
    const projectId = projectArg === undefined ? self.projectId : this.#findProject(projectArg).id;
    const worktree = flag(args, "worktree");
    if (projectId === NO_PROJECT && worktree) throw new ThreadError("INVALID_ARGUMENT", "Choose a project to use a worktree.");
    if (projectId !== NO_PROJECT && !this.#project(projectId)) throw new ThreadError("NO_SUCH_THREAD", "this thread's project is gone; name one with project.");
    const independent = flag(args, "independent");
    const reportBack = args["report_back"] === undefined || args["report_back"] === null ? !independent : flag(args, "report_back");
    const mode = this.#mode(args, binding.mode);
    const { provider = self.provider, ...models } = await this.#choice(args, self);
    // The same agent runs on the model the user picked here, rather than its
    // CLI's own default (which may be one their plan doesn't offer).
    if (models.model === undefined && provider === self.provider && self.pickedModel !== undefined) models.model = self.pickedModel;
    const started = await this.#begin(
      binding,
      {
        prompt,
        execution: executionHint(args),
        projectId,
        provider,
        mode,
        worktree,
        reportBack,
        review: false,
        independent,
        ...models,
      },
      signal,
    );
    if (key !== undefined) this.#requests.set(key, started);
    return {
      ...this.#startedView(started, mode),
      kind: independent ? "independent" : "subthread",
      ...(reportBack
        ? { reports_back: "Reports back automatically when done; end your turn." }
        : {}),
    };
  }

  /** Starts a thread for the calling chat through the window; for one that reports back, follows it. */
  async #begin(
    binding: { chatId: string; mode: PermissionMode },
    start: {
      prompt: string;
      projectId: string;
      provider: ProviderId;
      mode: PermissionMode;
      worktree: boolean;
      reportBack: boolean;
      review: boolean;
      execution?: ExecutionHint;
      /** A top-level thread of its own rather than a subthread. */
      independent?: boolean;
      model?: string;
      effort?: ReasoningEffort;
      /** What the conversation shows and the title comes from, when not the prompt. */
      shown?: string;
    },
    signal: AbortSignal,
  ): Promise<string> {
    const self = this.#thread(binding.chatId);
    const independent = start.independent === true && !start.review;
    if (this.#generation(self) >= MAX_THREAD_GENERATIONS) {
      throw new ThreadError(
        "NOT_ALLOWED",
        `this thread is ${MAX_THREAD_GENERATIONS} agent-started threads away from one the user started, so it can't start more. Tell the user what you'd start.`,
      );
    }
    const countsTowardLimit = start.reportBack || start.review;
    if (countsTowardLimit) {
      const pending = this.#pendingStarts.get(self.id) ?? 0;
      const working = [...this.#reports.values()].filter(
        (report) => report.info.parentChatId === self.id && report.info.status === "running" && forParent(report),
      ).length;
      if (working + pending >= MAX_REPORTING_THREADS) {
        throw new ThreadError(
          "NOT_ALLOWED",
          `this thread already has ${MAX_REPORTING_THREADS} threads working for it. Wait for one (they report back as they finish), or stop one, before starting another.`,
        );
      }
      this.#pendingStarts.set(self.id, pending + 1);
    }
    let chatId: string;
    try {
      if (!this.#options.machineTool || start.projectId === NO_PROJECT) await this.#usable(start.provider);
      const header = independent
        ? `[This thread was started by the agent in the Klein thread “${self.title}” (id ${self.id}), not by the user, as a thread of its own: `
          + "you work for the user, not for that agent. To tell it something, use send_to_thread with its id."
          + (start.reportBack ? " It also gets your final replies.]" : "]")
        : `[This thread was started by the agent in the Klein thread “${self.title}” (id ${self.id}), not by the user, as a subthread working for it. `
          + "That agent reads your final reply.]";
      const started = await this.#options.request(
        {
          kind: "start",
          projectId: start.projectId,
          provider: start.provider,
          mode: start.mode,
          worktree: start.worktree,
          ...(start.execution && Object.keys(start.execution).length && { execution: start.execution }),
          text: `${header}\n\n${start.prompt}`,
          // Its title comes from the task, not the header.
          shown: start.shown ?? start.prompt,
          origin: { chatId: self.id, title: self.title },
          startedBy: self.id,
          independent,
          ...(start.model !== undefined ? { model: start.model } : {}),
          ...(start.effort !== undefined ? { effort: start.effort } : {}),
        },
        signal,
      );
      chatId = started.chatId;
    } finally {
      if (countsTowardLimit) {
        const remaining = this.#pendingStarts.get(self.id)! - 1;
        if (remaining === 0) this.#pendingStarts.delete(self.id);
        else this.#pendingStarts.set(self.id, remaining);
      }
    }
    const chat = this.#options.chat(chatId);
    // An independent thread is the user's: no card in this chat unless it reports back here.
    if (independent && !start.reportBack) return chatId;
    const report: Report = {
      info: {
        chatId,
        parentChatId: self.id,
        ...(chat && this.#options.machineLabel && { machine: this.#options.machineLabel(chat.connectionId) }),
        provider: start.provider,
        ...(start.model !== undefined ? { model: start.model } : {}),
        title: chat?.title ?? (start.shown ?? start.prompt).slice(0, 60),
        task: start.shown ?? start.prompt,
        status: "running",
        startedAt: Date.now(),
      },
      reportBack: start.reportBack,
      delivered: false,
      files: new Set(),
      review: start.review,
    };
    this.#reports.set(chatId, report);
    this.#options.report?.(report.info);
    // A turn quick enough to finish before the window answered has already ended.
    if (!this.#options.activity(chatId).running) {
      const last = [...(chat?.transcript ?? [])].reverse().find((message) => message.role === "assistant");
      if (last !== undefined) {
        report.last = { turnId: "", text: last.text, stopReason: "completed", filesChanged: [] };
        this.#settle(report, "completed");
      }
    }
    return chatId;
  }

  #startedView(chatId: string, mode: PermissionMode) {
    const chat = this.#options.chat(chatId);
    return {
      thread_id: chatId,
      ...(chat && { machine: chat.connectionId, workspace_id: chat.execution?.id }),
      title: chat?.title ?? "",
      project: chat !== undefined ? (this.#project(chat.projectId)?.name ?? null) : null,
      agent: chat !== undefined ? PROVIDER_LABELS[chat.provider] : null,
      ...(this.#reports.get(chatId)?.info.model !== undefined ? { model: this.#reports.get(chatId)!.info.model } : {}),
      mode,
      ...(chat?.worktree !== undefined ? { worktree: chat.worktree.path, branch: chat.worktree.branch } : {}),
      status: this.#status(chatId),
    };
  }

  async #review(binding: { chatId: string; mode: PermissionMode }, args: Record<string, unknown>, signal: AbortSignal) {
    const self = this.#thread(binding.chatId);
    const project = this.#project(self.projectId);
    if (self.projectId === NO_PROJECT) throw new ThreadError("INVALID_ARGUMENT", "Reviews require a project.");
    if (project === undefined) throw new ThreadError("NO_SUCH_THREAD", "this thread's project is gone.");
    if (this.#options.diff === undefined) throw new ThreadError("FAILED", "reviews aren't available here.");
    const base = text(args, "base");
    if (base !== undefined && !/^[\w./@^~-]+$/.test(base)) throw new ThreadError("INVALID_ARGUMENT", "base must be a git ref, like main or HEAD~3.");
    const focus = text(args, "focus");
    const cwd = self.execution?.cwd ?? self.worktree?.path ?? project.path;
    const diff = await this.#options.diff(cwd, base);
    if (diff.trim() === "") {
      throw new ThreadError(
        "INVALID_ARGUMENT",
        base !== undefined ? `there are no changes against ${base} to review.` : "there are no uncommitted changes to review; pass base to review committed work.",
      );
    }
    const { provider: asked, ...models } = await this.#choice(args, self);
    let provider = asked;
    if (provider === undefined) {
      const usable = await this.#installed();
      provider = REVIEWERS.find((candidate) => candidate !== self.provider && usable.includes(candidate)) ?? self.provider;
    }
    const command = base !== undefined ? `git diff ${base}` : "git diff HEAD";
    const prompt = [
      `Review the changes in ${cwd} (${command}, plus any new files).`,
      focus !== undefined ? `What they are for, and what to look at:\n\n${focus}` : undefined,
      "Look for bugs, regressions, missing or wrong tests, security problems and anything that doesn't do what it's meant to. Read the surrounding code as you need to; don't edit anything.",
      "List your findings, most serious first, each with its file and line. Then end with a line that says exactly VERDICT: APPROVE or VERDICT: REVISE.",
      diff.length <= REVIEW_DIFF
        ? `The diff:\n\n\`\`\`diff\n${diff}\n\`\`\``
        : `The diff is large (${diff.length} characters): run \`${command}\` and \`git status\` yourself.`,
    ]
      .filter((part): part is string => part !== undefined)
      .join("\n\n");
    const wait = args["wait"] === undefined || args["wait"] === null ? true : flag(args, "wait");
    const chatId = await this.#begin(
      binding,
      {
        prompt,
        projectId: project.id,
        provider,
        mode: "read-only",
        worktree: false,
        reportBack: !wait,
        review: true,
        execution: executionHint(args),
        shown: `Review ${focus !== undefined ? `“${focus.split("\n")[0]!.slice(0, 80)}”` : "the changes"}${base !== undefined ? ` against ${base}` : ""}.`,
        ...models,
      },
      signal,
    );
    if (!wait) {
      return {
        ...this.#startedView(chatId, "read-only"),
        reports_back: "Reports verdict automatically when done; end your turn.",
      };
    }
    const result = await this.#waitFor(binding.chatId, { thread_id: chatId, timeout_seconds: args["timeout_seconds"] }, signal);
    const reply = typeof result.latest_reply === "string" ? result.latest_reply : undefined;
    if (result.status === "working") {
      // It reports back after all, rather than be lost.
      const report = this.#reports.get(chatId);
      if (report !== undefined) report.reportBack = true;
      return { ...result, note: "still reviewing; Klein sends you the verdict as a new message when it's done" };
    }
    return { ...result, ...(reply !== undefined ? { verdict: parseVerdict(reply).verdict } : {}) };
  }

  async #agents(self: string) {
    const chat = this.#thread(self);
    const statuses = (await this.#options.providers?.()) ?? [];
    const usable = statuses.filter((status) => status.installed && status.authenticated !== false);
    const providers = usable.map((status) => status.provider);
    const [models, plans] = await Promise.all([
      Promise.all(providers.map((provider) => within(this.#modelsOf(provider, chat.projectId), LOOKUP_MS))),
      within(this.#plans(providers), LOOKUP_MS),
    ]);
    return {
      you: { agent: PROVIDER_LABELS[chat.provider], ...(chat.model !== undefined ? { model: chat.model } : {}), mode: this.#options.modeOf(chat) },
      agents: usable.map((status, index) => {
        const list = models[index];
        const plan = plans?.find((entry) => entry.provider === status.provider)?.plan;
        return {
          agent: status.provider,
          name: PROVIDER_LABELS[status.provider],
          ...(status.version !== undefined ? { version: status.version } : {}),
          models:
            list === undefined
              ? "unknown (it didn't list them in time; leave model out for its default)"
              : list
                  .filter((model) => model.hidden !== true)
                  .map((model) => ({
                    id: model.id,
                    ...(model.displayName !== model.id ? { name: model.displayName } : {}),
                    ...(model.isDefault ? { default: true } : {}),
                    ...(model.reasoningEfforts !== undefined && model.reasoningEfforts.length > 0 ? { efforts: model.reasoningEfforts } : {}),
                  })),
          ...(plan !== undefined && plan.windows.length > 0
            ? {
                plan_usage: plan.windows.map((window) => ({
                  limit: window.label,
                  used_percent: Math.round(window.usedPercent),
                  ...(window.resetsAt !== undefined ? { resets_at: new Date(window.resetsAt).toISOString() } : {}),
                })),
              }
            : {}),
        };
      }),
    };
  }

  async #send(binding: { chatId: string; mode: PermissionMode }, args: Record<string, unknown>, signal: AbortSignal) {
    const target = this.#other(binding.chatId, required(args, "thread_id"), "send a message to");
    const message = required(args, "message");
    const steer = flag(args, "steer");
    const targetMode = this.#options.modeOf(target);
    if (rank(targetMode) > rank(binding.mode)) {
      throw new ThreadError(
        "NOT_ALLOWED",
        `that thread runs in ${targetMode} mode, with more permissions than this one (${binding.mode}), so only the user can message it. Ask them to, or to raise this thread's mode.`,
      );
    }
    const self = this.#thread(binding.chatId);
    const activity = this.#options.activity(target.id);
    const busy = activity.running;
    // A follow-up to a thread that reports back to this one: its answer comes back the same way.
    const report = this.#reports.get(target.id);
    if (report !== undefined && report.info.parentChatId === self.id && report.reportBack && report.info.status !== "running") {
      const { endedAt: _ended, summary: _summary, verdict: _verdict, ...rest } = report.info;
      report.info = { ...rest, status: "running" };
      report.delivered = false;
      delete report.last;
      delete report.error;
      this.#options.report?.(report.info);
    }
    const reply = await this.#options.request(
      {
        kind: "send",
        chatId: target.id,
        from: self.id,
        text: `[Message from the agent in the Klein thread “${self.title}” (id ${self.id}), not from the user. That agent reads your reply.]\n\n${message}`,
        shown: message,
        origin: { chatId: self.id, title: self.title },
        ...(steer ? { steer: true } : {}),
      },
      signal,
    );
    if (steer) {
      if (reply.steerError !== undefined) {
        return {
          thread_id: target.id,
          sent: true,
          queued: `could not steer (${reply.steerError}), so the message waits for its turn`,
        };
      }
      if (reply.steered ?? busy) {
        const steering = this.#options.activity(target.id).steering ?? activity.steering;
        const how =
          steering === "native"
            ? "delivered into its running turn; it reads it at its next step"
            : steering === "emulated"
              ? "stopped its current reply and sent this next"
              : "sent into its running turn";
        return { thread_id: target.id, sent: true, steered: how };
      }
      return { thread_id: target.id, sent: true };
    }
    return { thread_id: target.id, sent: true, ...(busy ? { queued: "it is working, so the message waits for its turn" } : {}) };
  }

  async #waitFor(self: string, args: Record<string, unknown>, signal: AbortSignal) {
    const target = this.#other(self, required(args, "thread_id"), "wait for");
    const timeout = integer(args, "timeout_seconds", 1, 1800, DEFAULT_WAIT_SEC) * 1000;
    const began = Date.now();
    let status = this.#status(target.id);
    while (status === "working" && !signal.aborted && Date.now() - began < timeout) {
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          this.#waiters.delete(done);
          signal.removeEventListener("abort", done);
          resolve();
        };
        const timer = setTimeout(done, Math.min(WAIT_POLL_MS, timeout - (Date.now() - began)));
        this.#waiters.add(done);
        signal.addEventListener("abort", done, { once: true });
      });
      status = this.#status(target.id);
    }
    const chat = this.#options.chat(target.id) ?? target;
    const last = [...chat.transcript].reverse().find((message) => message.role === "assistant");
    if (status !== "working") this.#delivered(self, target.id);
    const report = this.#reports.get(target.id);
    const files = report !== undefined ? [...report.files] : [];
    return {
      thread_id: target.id,
      status,
      ...(files.length > 0 ? { files_changed: files } : {}),
      ...(chat.worktree !== undefined ? { worktree: chat.worktree.path, branch: chat.worktree.branch } : {}),
      ...(status === "working" ? { note: "still working; wait again, or read it later" } : {}),
      ...(status === "waiting_for_user" ? { note: "its agent is waiting for the user to approve something" } : {}),
      waited_seconds: Math.round((Date.now() - began) / 1000),
      ...(last !== undefined ? { latest_reply: last.text } : {}),
    };
  }

  async #stop(self: string, args: Record<string, unknown>) {
    const target = this.#other(self, required(args, "thread_id"), "stop");
    const stopped = await this.#options.interrupt(target.id);
    return { thread_id: target.id, stopped, ...(stopped ? {} : { note: "it was not working" }) };
  }

  #rename(self: string, args: Record<string, unknown>) {
    const chat = this.#thread(text(args, "thread_id") ?? self);
    const title = required(args, "title").replace(/\s+/g, " ").slice(0, 120);
    this.#options.rename(chat.id, title);
    return { thread_id: chat.id, title };
  }

  // ---- reporting back --------------------------------------------------------------------------

  /** A thread that reports back: what its turns change, and whether it has finished all it was asked. */
  #follow(chatId: string, event: AgentEvent): void {
    const report = this.#reports.get(chatId);
    if (report === undefined || report.info.status !== "running") return;
    if (event.type === "turn.completed") {
      report.last = event.result;
      for (const change of event.result?.filesChanged ?? []) report.files.add(change.path);
      delete report.error;
    } else if (event.type === "turn.failed" && event.error.code !== "QUEUE_CANCELED") {
      report.error = event.error.message;
    } else if (event.type !== "session.ended") {
      return;
    }
    // Its session went (closed, or the window is going): quietly, like chatClosed.
    if (event.type === "session.ended") report.delivered = true;
    // Still has work queued (a follow-up): it reports once that is done too.
    else if (this.#options.activity(chatId).running) return;
    const stopped = event.type === "session.ended" || report.last?.stopReason === "interrupted";
    const failed = report.error !== undefined || (report.last !== undefined && report.last.stopReason !== "completed" && !stopped);
    this.#settle(report, stopped && report.error === undefined ? "stopped" : failed ? "failed" : "completed");
  }

  #settle(report: Report, status: ThreadReport["status"]): void {
    if (report.info.status !== "running") return;
    const summary = report.last?.text.trim() ? report.last.text : report.error;
    report.info = {
      ...report.info,
      title: this.#options.chat(report.info.chatId)?.title ?? report.info.title,
      status,
      endedAt: Date.now(),
      ...(summary ? { summary } : {}),
      ...(report.review && summary ? { verdict: parseVerdict(summary).verdict } : {}),
    };
    this.#options.report?.(report.info);
    this.#wake();
    if (report.reportBack && !report.delivered) this.#schedule(report.info.parentChatId);
  }

  /** The starting chat has a thread's reply now, so no report-back message repeats it. */
  #delivered(parentChatId: string, chatId: string): void {
    const report = this.#reports.get(chatId);
    if (report !== undefined && report.info.parentChatId === parentChatId && report.info.status !== "running") report.delivered = true;
  }

  #schedule(parentChatId: string): void {
    if (this.#due.has(parentChatId)) return;
    this.#due.set(
      parentChatId,
      setTimeout(() => {
        this.#due.delete(parentChatId);
        void this.#reportBack(parentChatId).catch(() => undefined);
      }, REPORT_DEBOUNCE_MS),
    );
  }

  /** Sends the starting chat every reply it hasn't had, in one message, as if from its threads. */
  async #reportBack(parentChatId: string): Promise<void> {
    const parent = this.#options.chat(parentChatId);
    if (parent === undefined) return;
    const due = [...this.#reports.values()].filter(
      (report) => report.info.parentChatId === parentChatId && report.info.status !== "running" && report.reportBack && !report.delivered,
    );
    if (due.length === 0) return;
    for (const report of due) report.delivered = true;
    const parts = await Promise.all(
      due.map(async (report) => {
        const chat = this.#options.chat(report.info.chatId);
        const changes =
          chat?.worktree !== undefined ? await this.#options.worktreeChanges?.(chat.worktree).catch(() => undefined) : undefined;
        return { report, chat, changes };
      }),
    );
    const blocks = parts.map(({ report, chat, changes }) => {
      const { info } = report;
      const who = `${PROVIDER_LABELS[info.provider]}${info.model !== undefined ? `, ${info.model}` : ""}`;
      const lines = [`Thread “${chat?.title ?? info.title}” (id ${info.chatId}, ${who}) ${statusWords(info.status)}.`];
      if (info.verdict !== undefined) lines.push(`Verdict: ${info.verdict.toUpperCase()}.`);
      if (info.summary) lines.push(`Its reply:\n\n${info.summary}`);
      if (chat?.execution) lines.push("Changes are in the isolated checkout on " + (this.#options.machineLabel?.(chat.connectionId) ?? chat.connectionId) + ". Inspect with remote_changes using thread_id " + chat.id + ". The user can apply them under Changes in the side panel.");
      if (chat?.worktree !== undefined) {
        lines.push(`It worked in ${chat.worktree.path} on branch ${chat.worktree.branch}.${changes ? `\n${changes}` : ""}`);
      } else if (report.files.size > 0) {
        const files = [...report.files];
        lines.push(`Files it changed: ${files.slice(0, 40).join(", ")}${files.length > 40 ? `, and ${files.length - 40} more` : ""}.`);
      }
      return lines.join("\n\n");
    });
    const heading =
      due.length === 1
        ? "[From Klein, not the user: a thread you started has finished.]"
        : `[From Klein, not the user: ${due.length} threads you started have finished.]`;
    const shown = parts
      .map(({ report, chat }) => `“${chat?.title ?? report.info.title}” ${statusWords(report.info.status)}${report.info.verdict !== undefined ? ` (${report.info.verdict})` : ""}.`)
      .join("\n");
    const only = parts.length === 1 ? parts[0]! : undefined;
    await this.#options.request(
      {
        kind: "send",
        chatId: parentChatId,
        from: due[0]!.info.chatId,
        text: `${heading}\n\n${blocks.join("\n\n---\n\n")}`,
        shown,
        origin: only !== undefined
          ? { chatId: only.report.info.chatId, title: only.chat?.title ?? only.report.info.title, report: true }
          : { title: `${parts.length} threads`, report: true },
      },
      new AbortController().signal,
    );
  }

  // ---- helpers --------------------------------------------------------------------------------

  /**
   * The agent and model asked for. Models are named the way people say them
   * ("fable", "Astra", "opus 5.5"), often without the agent that runs them or
   * in its place, so a name is looked up: in the agent given, else the
   * caller's own, else the others installed here. One nobody lists goes
   * through as it is, for the agent to judge.
   */
  async #choice(
    args: Record<string, unknown>,
    self: ChatRecord,
  ): Promise<{ provider?: ProviderId; model?: string; effort?: ReasoningEffort }> {
    const agentArg = text(args, "agent");
    const effort = text(args, "effort") as ReasoningEffort | undefined;
    const rest = effort !== undefined ? { effort } : {};
    const given = agentArg !== undefined ? namedAgent(agentArg) : undefined;
    // "fable" as the agent is a model by another door.
    const model = text(args, "model") ?? (given === undefined ? agentArg : undefined);
    // "claude" as the model means whatever Claude runs by default.
    const owner = model !== undefined ? namedAgent(model) : undefined;
    if (model === undefined || (owner !== undefined && (given ?? owner) === owner)) {
      const provider = given ?? owner;
      return { ...(provider !== undefined ? { provider } : {}), ...rest };
    }
    const listOf = (provider: ProviderId) => within(this.#modelsOf(provider, self.projectId), LOOKUP_MS);
    if (given !== undefined) return { provider: given, model: findNamedModel((await listOf(given)) ?? [], model)?.id ?? model, ...rest };
    const own = await listOf(self.provider);
    const mine = own !== undefined ? findNamedModel(own, model) : undefined;
    if (mine !== undefined) return { provider: self.provider, model: mine.id, ...rest };
    // Without its own list there's no telling whether the name is one of its models.
    if (own !== undefined || agentArg !== undefined) {
      const usable = await this.#installed();
      for (const provider of MODEL_OWNERS) {
        if (provider === self.provider || !usable.includes(provider)) continue;
        const found = findNamedModel((await listOf(provider)) ?? [], model);
        if (found !== undefined) return { provider, model: found.id, ...rest };
      }
    }
    if (agentArg !== undefined) {
      throw new ThreadError("INVALID_ARGUMENT", `there is no agent or model “${agentArg}” here. agent is one of ${THREAD_AGENTS.join(", ")}; list_agents has their models.`);
    }
    return { model, ...rest };
  }

  /** The mode a thread may start in: the one asked for, never more than the caller's. */
  #mode(args: Record<string, unknown>, ceiling: PermissionMode): PermissionMode {
    const asked = text(args, "mode");
    if (asked === undefined) return ceiling;
    const mode = THREAD_MODES.find((value) => value === asked);
    if (!mode) throw new ThreadError("INVALID_ARGUMENT", `mode must be one of ${THREAD_MODES.join(", ")}.`);
    if (rank(mode) > rank(ceiling)) {
      throw new ThreadError("NOT_ALLOWED", `a thread can't start with more permissions than this one (${ceiling}).`);
    }
    return mode;
  }

  /** The agents installed and signed in, or undefined when Klein can't tell. */
  async #installed(): Promise<ProviderId[]> {
    const statuses = (await this.#options.providers?.().catch(() => undefined)) ?? undefined;
    if (statuses === undefined) return [...THREAD_AGENTS];
    return statuses.filter((status) => status.installed && status.authenticated !== false).map((status) => status.provider);
  }

  async #usable(provider: ProviderId): Promise<void> {
    if (this.#options.providers === undefined) return;
    const usable = await this.#installed();
    if (!usable.includes(provider)) {
      throw new ThreadError(
        "NOT_ALLOWED",
        `${PROVIDER_LABELS[provider]} isn't installed and signed in here. Agents that are: ${usable.map((entry) => PROVIDER_LABELS[entry]).join(", ") || "none"}.`,
      );
    }
  }

  #modelsOf(provider: ProviderId, projectId: string): Promise<ModelInfo[]> {
    const cached = this.#models.get(provider);
    if (cached !== undefined && Date.now() - cached.at < MODELS_TTL_MS) return cached.models;
    const models = this.#options.models?.(provider, projectId) ?? Promise.resolve([]);
    this.#models.set(provider, { at: Date.now(), models });
    models.catch(() => this.#models.delete(provider));
    return models;
  }

  #plans(providers: ProviderId[]): Promise<ProviderUsage[]> {
    if (this.#usage !== undefined && Date.now() - this.#usage.at < USAGE_TTL_MS) return this.#usage.usage;
    const usage = this.#options.usage?.(providers) ?? Promise.resolve([]);
    this.#usage = { at: Date.now(), usage };
    usage.catch(() => (this.#usage = undefined));
    return usage;
  }

  #thread(id: string): ChatRecord {
    const chat = this.#options.chat(id);
    if (chat === undefined) throw new ThreadError("NO_SUCH_THREAD", `there is no thread ${id}; list_threads shows them.`);
    return chat;
  }

  /** Another thread than the caller's own. */
  #other(self: string, id: string, what: string): ChatRecord {
    if (id === self) throw new ThreadError("INVALID_ARGUMENT", `this is your own thread; you can't ${what} it.`);
    return this.#thread(id);
  }

  /** The chat a subthread works for; undefined for a top-level thread (or one whose starter is gone). */
  #parentOf(chatId: string): ChatRecord | undefined {
    const startedBy = this.#options.chat(chatId)?.startedBy;
    return startedBy !== undefined ? this.#options.chat(startedBy) : undefined;
  }

  /** How many agent-started threads lie between this one and one the user started (0 for the user's own). */
  #generation(chat: ChatRecord): number {
    let depth = 0;
    const seen = new Set<string>();
    for (let at: ChatRecord | undefined = chat; at !== undefined && !seen.has(at.id); ) {
      seen.add(at.id);
      const from = at.startedBy ?? at.spawnedFrom;
      if (from === undefined) break;
      depth += 1;
      at = this.#options.chat(from);
    }
    return depth;
  }

  #project(id: string): Project | undefined {
    return this.#options.projects().find((project) => project.id === id);
  }

  /** A project by id, folder path or name. */
  #findProject(name: string): Project {
    const projects = this.#options.projects();
    const trimmed = name.replace(/\/+$/, "");
    const lower = trimmed.toLowerCase();
    const found =
      projects.find((project) => project.id === trimmed)
      ?? projects.find((project) => project.path.replace(/\/+$/, "") === trimmed)
      ?? projects.find((project) => project.name.toLowerCase() === lower);
    if (found === undefined) {
      throw new ThreadError(
        "INVALID_ARGUMENT",
        `there is no project “${name}” in Klein. Its projects: ${projects.map((project) => project.name).join(", ") || "none"}.`,
      );
    }
    return found;
  }

  #status(chatId: string): ThreadStatus {
    const activity = this.#options.activity(chatId);
    if (!activity.live) return "asleep";
    if ((this.#approvals.get(chatId)?.size ?? 0) > 0) return "waiting_for_user";
    return activity.running ? "working" : "idle";
  }

  #describe(chat: ChatRecord, project: Project | undefined, self: string) {
    return {
      id: chat.id,
      title: chat.title,
      ...(chat.id === self ? { current: true } : {}),
      project: project?.name ?? null,
      machine: chat.connectionId,
      folder: chat.execution?.cwd ?? chat.worktree?.path ?? project?.path ?? null,
      ...(chat.worktree !== undefined ? { branch: chat.worktree.branch } : {}),
      agent: PROVIDER_LABELS[chat.provider],
      status: this.#status(chat.id),
      mode: this.#options.modeOf(chat),
      started_by: chat.startedBy ?? chat.spawnedFrom ?? "user",
      ...(chat.startedBy !== undefined ? { subthread_of: chat.startedBy } : {}),
      messages: chat.transcript.length,
      updated_at: new Date(chat.updatedAt).toISOString(),
    };
  }

  #wake(): void {
    for (const waiter of [...this.#waiters]) waiter();
  }

  #listen(): Promise<BridgeServer<Binding>> {
    this.#bridge ??= (async () => {
      const path = await bridgeSocketPath(this.#options.runtimeDir, process.pid, "threads");
      return BridgeServer.listen<Binding>({
        path,
        ended: THREADS_ACCESS_ENDED,
        handle: (binding, tool, args, signal) => this.call(binding, tool, args, signal),
      });
    })();
    this.#bridge.catch(() => (this.#bridge = undefined));
    return this.#bridge;
  }

  #listenHttp(): Promise<McpHttpServer<Binding>> {
    const peer = mcpHttpPeer<Binding>(this.#platform, (binding) => binding.agentPid);
    this.#http ??= McpHttpServer.listen<Binding>({
      name: THREADS_SERVER_NAME,
      version: this.#options.version ?? "0.0.0",
      instructions: THREADS_INSTRUCTIONS,
      tools: THREAD_TOOLS,
      ended: THREADS_ACCESS_ENDED,
      ...(peer !== undefined ? { peer } : {}),
      handle: (binding, tool, args, signal) => this.call(binding, tool, args, signal),
    });
    this.#http.catch(() => (this.#http = undefined));
    return this.#http;
  }
}
