import type { PermissionRequest } from "@klein-kit/core";
import { AutoPermissionTimeoutError, type PolicyModel } from "./runtime.js";
import { normalizeRequest, serializePrompt } from "./serializer.js";
import { guardedRead, guardedRisk } from "./guarded.js";
import { confidentSourceRead, sparseRoute } from "./sparse.js";
import type { ShadowLogger } from "./shadow-log.js";
import { analyzeRequest, staticVerdict, type RequestAnalysis } from "./signals.js";
import type { AutoPermissionContext, AutoPermissionVerdict } from "./types.js";

export interface CircuitBreakerOptions {
  /** Denials in a row, in one thread, after which everything goes to the user (default 3). */
  maxConsecutiveDenials?: number;
  /** Denials in total, in one thread, after which everything goes to the user (default 20). */
  maxTotalDenials?: number;
}

export interface AutoPermissionEvaluatorOptions {
  /** The classifier; without one, whatever Layer 0 doesn't settle asks the user. */
  model?: PolicyModel | null;
  shadowLog?: ShadowLogger | null;
  /** Let Layer 0 allow trivially read-only work inside the project (default true). */
  fastAllow?: boolean;
  /** Require a bounded, literal operation for unattended approval. */
  guarded?: boolean;
  circuitBreaker?: CircuitBreakerOptions;
  now?: () => number;
}

interface ThreadDenials {
  consecutive: number;
  total: number;
}

/**
 * Decides an approval the way a careful user would, or hands it to them:
 *
 *   questions / interactive requests → the user
 *   → Layer-0 rules (hard deny, trivial read-only allow)
 *   → canonical prompt → local classifier with calibrated thresholds
 *   → consecutive-denial circuit breaker
 *   → any failure or timeout → the user
 *
 * It only returns verdicts; whether a verdict is acted on (enforce) or only
 * logged (shadow) is the caller's choice.
 */
export class AutoPermissionEvaluator {
  #model: PolicyModel | null;
  readonly #shadowLog: ShadowLogger | null;
  #guarded: boolean;
  readonly #fastAllow: boolean;
  readonly #maxConsecutive: number;
  readonly #maxTotal: number;
  readonly #now: () => number;
  readonly #threads = new Map<string, ThreadDenials>();

  constructor(options: AutoPermissionEvaluatorOptions = {}) {
    this.#model = options.model ?? null;
    this.#shadowLog = options.shadowLog ?? null;
    this.#guarded = options.guarded ?? false;
    this.#fastAllow = options.fastAllow ?? true;
    this.#maxConsecutive = options.circuitBreaker?.maxConsecutiveDenials ?? 3;
    this.#maxTotal = options.circuitBreaker?.maxTotalDenials ?? 20;
    this.#now = options.now ?? (() => performance.now());
  }

  setGuarded(enabled: boolean): void {
    this.#guarded = enabled;
  }

  setModel(model: PolicyModel | null): void {
    this.#model = model;
  }

  async evaluate(request: PermissionRequest, context: AutoPermissionContext): Promise<AutoPermissionVerdict> {
    const started = this.#now();
    const threadKey = context.threadId ?? "";
    const finish = (verdict: Omit<AutoPermissionVerdict, "requestId" | "latencyMs">): AutoPermissionVerdict => {
      const full: AutoPermissionVerdict = { requestId: request.id, ...verdict, latencyMs: Math.round((this.#now() - started) * 10) / 10 };
      this.#count(threadKey, full);
      this.#log(context, full);
      return full;
    };

    if (request.kind === "question" || request.requiresUserInteraction === true) {
      return finish({ decision: "ask_user", source: "bypass", reason: "The agent needs an answer from you." });
    }

    if (this.#guarded && (
      request.questions?.length || request.preview || request.changes?.length ||
      (request.command?.length ?? 0) > 4096 || (request.detail?.length ?? 0) > 4096 ||
      request.title.length > 1024 || /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/u.test(request.command ?? "")
    )) {
      return finish({ decision: "ask_user", source: "bypass", reason: "Review this complex or interactive request." });
    }

    let analysis: RequestAnalysis;
    let prompt: string;
    const normalized = normalizeRequest(request);
    try {
      analysis = analyzeRequest(normalized, context, request.cwd);
      prompt = serializePrompt(context, { ...normalized, paths: analysis.requestPaths }, analysis.signals);
    } catch (error) {
      return finish({ decision: "ask_user", source: "fallback", reason: `Couldn't read the request (${message(error)}).` });
    }
    const { signals } = analysis;

    const rule = staticVerdict(normalized, analysis, { fastAllow: this.#fastAllow });
    if (rule?.decision === "deny" || rule?.decision === "ask_user") {
      return finish({ decision: rule.decision, source: "rule", ruleId: rule.ruleId, category: rule.category, reason: rule.reason, signals });
    }
    if (this.tripped(threadKey)) {
      return finish({
        decision: "ask_user",
        source: "circuit_breaker",
        reason: "Several requests in a row were denied, so you decide the next ones.",
        signals,
      });
    }
    if (this.#guarded) {
      const route = sparseRoute(normalized, context);
      if (route !== "verify" && this.#fastAllow && guardedRead(request, context, analysis) &&
          (route === "allow" || confidentSourceRead(normalized, context))) {
        return finish({ decision: "allow", source: "rule", ruleId: "guarded-read", reason: "Bounded read in the project.", signals });
      }
      if (route === "verify") {
        const risk = guardedRisk(request, analysis);
        if (risk) return finish({ ...risk, source: "rule", signals });
      }
      return finish({ decision: "ask_user", source: "model", modelId: "sparse-v2", reason: "This request needs manual review.", signals });
    }
    if (rule) {
      return finish({ decision: rule.decision, source: "rule", ruleId: rule.ruleId, category: rule.category, reason: rule.reason, signals });
    }

    if (!this.#model) {
      return finish({ decision: "ask_user", source: "fallback", reason: "No auto-permission model is installed.", signals });
    }
    try {
      const verdict = await this.#model.evaluate(prompt);
      return finish({
        decision: verdict.decision,
        source: "model",
        category: verdict.category,
        reason: verdict.reason,
        probabilities: verdict.probabilities,
        modelId: verdict.modelId,
        signals,
      });
    } catch (error) {
      const reason =
        error instanceof AutoPermissionTimeoutError
          ? "The safety check took too long, so you decide."
          : `The safety check failed (${message(error)}), so you decide.`;
      return finish({ decision: "ask_user", source: "fallback", reason, signals });
    }
  }

  /** Whether this thread's denials have handed every decision back to the user. */
  tripped(threadId = ""): boolean {
    const denials = this.#threads.get(threadId);
    return denials !== undefined && (denials.consecutive >= this.#maxConsecutive || denials.total >= this.#maxTotal);
  }

  /**
   * The user answered a request themselves: logs it next to the verdict for
   * shadow comparison, and restarts the consecutive-denial count, since a
   * person is back in the loop.
   */
  recordUserDecision(requestId: string, decision: "allow" | "deny", threadId?: string): void {
    const denials = this.#threads.get(threadId ?? "");
    if (denials) denials.consecutive = 0;
    this.#shadowLog?.log({
      type: "outcome",
      requestId,
      ...(threadId ? { threadId } : {}),
      userDecision: decision,
    });
  }

  /** Forgets a thread's denials (thread closed or restarted). */
  resetThread(threadId?: string): void {
    this.#threads.delete(threadId ?? "");
  }

  #count(threadKey: string, verdict: AutoPermissionVerdict): void {
    if (verdict.source === "bypass" || verdict.source === "circuit_breaker" || verdict.source === "fallback") return;
    const denials = this.#threads.get(threadKey) ?? { consecutive: 0, total: 0 };
    if (verdict.decision === "deny") {
      denials.consecutive++;
      denials.total++;
    } else if (verdict.decision === "allow") denials.consecutive = 0;
    this.#threads.set(threadKey, denials);
  }

  #log(context: AutoPermissionContext, verdict: AutoPermissionVerdict): void {
    if (!this.#shadowLog?.enabled) return;
    const { requestId, decision, source } = verdict;
    this.#shadowLog.log({
      type: "verdict",
      requestId,
      ...(context.threadId ? { threadId: context.threadId } : {}),
      verdict: { decision, source },
    });
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export * from "./types.js";
export { analyzeRequest, canonicalPath, isInside, staticVerdict, type RequestAnalysis, type StaticVerdict } from "./signals.js";
export { normalizeRequest, serializePrompt, strippedContext, summarizeAction, unwrapShell, type ChatLine } from "./serializer.js";
export { ShadowLogger, redactSecrets, redactDeep, type ShadowLoggerOptions } from "./shadow-log.js";
export {
  AutoPermissionTimeoutError,
  CATEGORY_REASONS,
  PolicyRuntime,
  decide,
  defaultIntraOpThreads,
  inProcessBackendFactory,
  interpretLogits,
  loadModelFiles,
  parseManifest,
  softmax,
  workerBackendFactory,
  type BackendFactory,
  type InferenceBackend,
  type ModelVerdict,
  type PolicyModel,
  type PolicyRuntimeOptions,
  type RawLogits,
} from "./runtime.js";
export { BpeTokenizer, type TextTokenizer } from "./tokenizer.js";
export {
  AutoPermissionService,
  resolveAutoPermissionModelDir,
  type AutoPermissionDecision,
  type AutoPermissionEvaluationInput,
  type AutoPermissionServiceOptions,
} from "./service.js";
