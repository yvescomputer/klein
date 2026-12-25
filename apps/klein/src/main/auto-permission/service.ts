import { existsSync } from "node:fs";
import { join } from "node:path";
import type { PermissionRequest, PermissionResponse } from "@klein-kit/core";
import type { AutoPermissionMode, AutoPermissionSettings } from "../../shared/ipc.js";
import { AutoPermissionEvaluator } from "./index.js";
import { MANIFEST_FILE, PolicyRuntime, type BackendFactory } from "./runtime.js";
import { summarizeAction } from "./serializer.js";
import { ShadowLogger } from "./shadow-log.js";
import type { AutoPermissionContext, AutoPermissionVerdict, PriorAction } from "./types.js";

const MAX_PRIOR_ACTIONS = 16;

export interface AutoPermissionEvaluationInput {
  threadId: string;
  cwd: string;
  userMessages: readonly string[];
  networkAllowed: boolean;
  computerAllowed: boolean;
  /** The chat runs on Auto: what the user asked for allows the steps it takes. Other modes promised a card. */
  implied?: boolean;
}

export interface AutoPermissionDecision {
  /** Present only when mode is "on" or "guarded" and the model/rule decisively allowed or denied. */
  response?: PermissionResponse;
  verdict?: AutoPermissionVerdict;
}

export interface AutoPermissionServiceOptions {
  /** Klein userData directory (hosts default models folder and shadow log). */
  userDataDir: string;
  /** Candidate model directories checked in order when settings.modelDir is blank. */
  defaultModelDirs?: readonly string[];
  settings: AutoPermissionSettings;
  backendFactory?: BackendFactory;
  timeoutMs?: number;
  idleUnloadMs?: number;
  onLog?: (message: string) => void;
  /** Whether what the user wrote already covers a request that would otherwise show a card (see implied.ts). */
  impliedByRequest?: (request: PermissionRequest, cwd: string, userMessages: readonly string[]) => Promise<boolean>;
}

/**
 * Picks the directory holding `policy-model.json`: an explicit setting wins,
 * otherwise the first candidate directory on disk that has a manifest.
 */
export function resolveAutoPermissionModelDir(
  configuredDir: string,
  candidates: readonly string[],
): string | undefined {
  const explicit = configuredDir.trim();
  if (explicit !== "") return explicit;
  for (const dir of candidates) {
    if (existsSync(join(dir, MANIFEST_FILE))) return dir;
  }
  return undefined;
}

/**
 * Main-process coordinator for Klein's local CPU Auto-Permission model.
 * Owns runtime lifecycle (warmup / hot-reconfigure / unload), shadow logging,
 * per-thread prior-action tracking, and chat/workflow permission interception.
 */
export class AutoPermissionService {
  readonly #defaultModelDirs: readonly string[];
  readonly #backendFactory: BackendFactory | undefined;
  readonly #timeoutMs: number | undefined;
  readonly #idleUnloadMs: number | undefined;
  readonly #onLog: ((message: string) => void) | undefined;
  readonly #impliedByRequest: AutoPermissionServiceOptions["impliedByRequest"];
  readonly #shadowLog: ShadowLogger;
  readonly #evaluator: AutoPermissionEvaluator;
  readonly #priorActions = new Map<string, PriorAction[]>();
  readonly #pending = new Map<string, { threadId: string; request: PermissionRequest }>();
  #settings: AutoPermissionSettings;
  #runtime: PolicyRuntime | null = null;
  #activeModelDir: string | undefined;

  constructor(options: AutoPermissionServiceOptions) {
    this.#defaultModelDirs = options.defaultModelDirs ?? [join(options.userDataDir, "models", "auto-permission")];
    this.#backendFactory = options.backendFactory;
    this.#timeoutMs = options.timeoutMs;
    this.#idleUnloadMs = options.idleUnloadMs;
    this.#onLog = options.onLog;
    this.#impliedByRequest = options.impliedByRequest;
    this.#settings = { ...options.settings };
    this.#shadowLog = new ShadowLogger({
      path: join(options.userDataDir, "auto-permission-shadow.jsonl"),
      enabled: options.settings.mode !== "off" && options.settings.shadowLog,
      onError: () => this.#log("could not write the local shadow log"),
    });
    this.#evaluator = new AutoPermissionEvaluator({ shadowLog: this.#shadowLog });
    this.configure(options.settings);
  }

  get mode(): AutoPermissionMode {
    return this.#settings.mode;
  }

  get modelDir(): string | undefined {
    return this.#activeModelDir;
  }

  get shadowLogPath(): string {
    return this.#shadowLog.path;
  }

  configure(next: AutoPermissionSettings): void {
    this.#settings = { ...next };
    this.#evaluator.setGuarded(next.mode === "guarded");
    const active = next.mode !== "off";
    this.#shadowLog.enabled = active && next.shadowLog;

    if (!active || next.mode === "guarded") {
      this.#activeModelDir = undefined;
      this.#evaluator.setModel(null);
      const old = this.#runtime;
      this.#runtime = null;
      if (old) void old.unload().catch(() => undefined);
      return;
    }

    const dir = resolveAutoPermissionModelDir(next.modelDir, this.#defaultModelDirs);
    if (dir === undefined) {
      this.#activeModelDir = undefined;
      this.#evaluator.setModel(null);
      const old = this.#runtime;
      this.#runtime = null;
      if (old) void old.unload().catch(() => undefined);
      this.#log("no policy-model.json found; only Layer-0 rules will run until a model is installed");
      return;
    }

    if (dir === this.#activeModelDir && this.#runtime !== null) return;

    const old = this.#runtime;
    this.#activeModelDir = dir;
    const runtime = new PolicyRuntime({
      modelDir: dir,
      ...(this.#backendFactory !== undefined ? { backendFactory: this.#backendFactory } : {}),
      ...(this.#timeoutMs !== undefined ? { timeoutMs: this.#timeoutMs } : {}),
      ...(this.#idleUnloadMs !== undefined ? { idleUnloadMs: this.#idleUnloadMs } : {}),
    });
    this.#runtime = runtime;
    this.#evaluator.setModel(runtime);
    if (old) void old.unload().catch(() => undefined);
    void runtime.warmup().catch(() => {
      this.#log("failed to load the configured model");
    });
  }

  /**
   * Evaluates one permission request for a chat or workflow.
   * - "off": returns `{}` immediately.
   * - "shadow": evaluates asynchronously for the shadow log, returns `{}` so the card shows right away.
   * - "guarded": checks bounded reads and corroborated risks locally.
   * - "on": awaits evaluation; returns `{ response }` on allow/deny, or `{ verdict }` to show the user card.
   */
  async evaluate(request: PermissionRequest, input: AutoPermissionEvaluationInput): Promise<AutoPermissionDecision> {
    if (this.#settings.mode === "off") return {};

    const context: AutoPermissionContext = {
      cwd: input.cwd,
      networkAllowed: input.networkAllowed,
      computerAllowed: input.computerAllowed,
      userMessages: input.userMessages,
      priorActions: this.#priorActions.get(input.threadId) ?? [],
      threadId: input.threadId,
    };

    if (this.#settings.mode === "shadow") {
      this.#trackPending(input.threadId, request);
      void this.#evaluator.evaluate(request, context).catch(() => {
        this.#log("shadow evaluation failed");
      });
      return {};
    }

    const settings = this.#settings;
    const verdict = await this.#evaluator.evaluate(request, context);
    if (settings !== this.#settings) return {};
    if (verdict.decision === "allow") {
      this.#rememberApproved(input.threadId, request);
      return { response: { behavior: "allow", scope: "once" }, verdict };
    }
    if (verdict.decision === "deny") {
      return {
        response: { behavior: "deny", message: `Blocked by Klein Auto-Permission: ${verdict.reason}` },
        verdict,
      };
    }
    if (await this.#implied(request, input, verdict)) {
      // The check takes seconds: any settings save meanwhile comes through here, but only a new mode is a reason to ask.
      if (settings.mode !== this.#settings.mode) return {};
      this.#rememberApproved(input.threadId, request);
      return { response: { behavior: "allow", scope: "once" }, verdict };
    }
    this.#trackPending(input.threadId, request);
    return { verdict };
  }

  /**
   * Whether the user's own request covers this one. Not for questions and
   * other requests that need the user themselves, nor once several denials in
   * a row handed the thread back to them.
   */
  async #implied(request: PermissionRequest, input: AutoPermissionEvaluationInput, verdict: AutoPermissionVerdict): Promise<boolean> {
    if (input.implied !== true || !this.#impliedByRequest || input.userMessages.length === 0) return false;
    if (verdict.source === "bypass" || verdict.source === "circuit_breaker") return false;
    try {
      return await this.#impliedByRequest(request, input.cwd, input.userMessages);
    } catch {
      this.#log("could not check a request against what the user asked for");
      return false;
    }
  }

  /** Records a user's manual Allow/Deny answer so shadow logs and circuit breakers stay accurate. */
  recordUserResponse(threadId: string | undefined, requestId: string, response: PermissionResponse): void {
    const key = threadId !== undefined ? pendingKey(threadId, requestId) : undefined;
    let entry = key !== undefined ? this.#pending.get(key) : undefined;
    if (entry !== undefined && key !== undefined) {
      this.#pending.delete(key);
    } else {
      for (const [k, candidate] of this.#pending) {
        if (candidate.request.id === requestId && (threadId === undefined || candidate.threadId === threadId)) {
          entry = candidate;
          this.#pending.delete(k);
          break;
        }
      }
    }
    const owner = threadId ?? entry?.threadId;
    if (response.behavior === "allow" || response.behavior === "deny") {
      this.#evaluator.recordUserDecision(requestId, response.behavior, owner);
      if (response.behavior === "allow" && owner !== undefined && entry !== undefined) {
        this.#rememberApproved(owner, entry.request);
      }
    }
  }

  resetThread(threadId: string): void {
    this.#priorActions.delete(threadId);
    for (const [key, entry] of this.#pending) {
      if (entry.threadId === threadId) this.#pending.delete(key);
    }
    this.#evaluator.resetThread(threadId);
  }

  async flush(): Promise<void> {
    await this.#shadowLog.flush();
  }

  async dispose(): Promise<void> {
    const runtime = this.#runtime;
    this.#runtime = null;
    this.#activeModelDir = undefined;
    this.#evaluator.setModel(null);
    await Promise.allSettled([runtime?.unload(), this.#shadowLog.flush()]);
  }

  #trackPending(threadId: string, request: PermissionRequest): void {
    // Pending cards can include screenshots and native provider payloads.
    // Keep only the fields used for the approval history.
    const { id, kind } = request;
    const title = summarizeAction(request).summary;
    this.#pending.set(pendingKey(threadId, id), { threadId, request: { id, kind, title } });
    if (this.#pending.size > 500) {
      const oldest = this.#pending.keys().next().value;
      if (oldest !== undefined) this.#pending.delete(oldest);
    }
  }

  #rememberApproved(threadId: string, request: PermissionRequest): void {
    if (request.kind === "question") return;
    const list = this.#priorActions.get(threadId) ?? [];
    list.push(summarizeAction(request));
    if (list.length > MAX_PRIOR_ACTIONS) list.splice(0, list.length - MAX_PRIOR_ACTIONS);
    this.#priorActions.set(threadId, list);
  }

  #log(message: string): void {
    this.#onLog?.(`klein auto-permission: ${message}`);
  }
}

function pendingKey(threadId: string, requestId: string): string {
  return `${threadId}:${requestId}`;
}
