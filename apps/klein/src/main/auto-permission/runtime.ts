import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { cpus } from "node:os";
import { basename, join } from "node:path";
import { Worker } from "node:worker_threads";
import { withDeadline } from "../deadline.js";
import { BpeTokenizer, type TextTokenizer } from "./tokenizer.js";
import {
  CATEGORY_LABELS,
  DECISION_LABELS,
  SERIALIZER_VERSION,
  type AutoDecision,
  type ModelProbabilities,
  type PolicyModelManifest,
  type PolicyThresholds,
  type RiskCategory,
} from "./types.js";

export const MANIFEST_FILE = "policy-model.json";
export const DEFAULT_TIMEOUT_MS = 600;
export const DEFAULT_IDLE_UNLOAD_MS = 10 * 60 * 1000;

/** Half the cores, at least 1 and at most 4: inference shares the machine with the agents. */
export function defaultIntraOpThreads(cpuCount = cpus().length): number {
  return Math.min(4, Math.max(1, Math.floor(cpuCount / 2)));
}

/** Raw head outputs for one prompt (batch of 1). */
export interface RawLogits {
  decision: number[];
  category: number[];
}

/** Whatever runs the ONNX graph. Tests inject one that returns fixed logits. */
export interface InferenceBackend {
  /** `input_ids` for one prompt; the attention mask is all ones. */
  run(inputIds: readonly number[]): Promise<RawLogits>;
  dispose(): Promise<void>;
}

export interface BackendOptions {
  modelPath: string;
  intraOpNumThreads: number;
}

export type BackendFactory = (options: BackendOptions) => Promise<InferenceBackend>;

export class AutoPermissionTimeoutError extends Error {
  constructor(ms: number) {
    super(`Auto-permission model took longer than ${ms} ms`);
    this.name = "AutoPermissionTimeoutError";
  }
}

// ---------------------------------------------------------------------------
// Manifest

function sameList(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((item, i) => item === b[i]);
}

function probability(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`${MANIFEST_FILE}: thresholds.${name} must be a number in [0, 1]`);
  }
  return value;
}

/** A file name inside the model folder: no folders, no `..`. */
function plainFile(value: unknown, name: string): string {
  if (typeof value !== "string" || value === "" || basename(value) !== value || value === "." || value === "..") {
    throw new Error(`${MANIFEST_FILE}: ${name} must be a file name inside the model folder`);
  }
  return value;
}

function sha(value: unknown, name: string): string {
  if (typeof value !== "string" || !/^[0-9a-fA-F]{64}$/.test(value)) throw new Error(`${MANIFEST_FILE}: ${name} must be a SHA-256 hex digest`);
  return value.toLowerCase();
}

/** Validates `policy-model.json` against the shared contract; throws on any mismatch. */
export function parseManifest(json: unknown): PolicyModelManifest {
  if (!json || typeof json !== "object") throw new Error(`${MANIFEST_FILE}: not an object`);
  const m = json as Record<string, unknown>;
  const text = (key: string) => {
    if (typeof m[key] !== "string" || m[key] === "") throw new Error(`${MANIFEST_FILE}: ${key} must be a string`);
    return m[key] as string;
  };
  if (text("serializer_version") !== SERIALIZER_VERSION) {
    throw new Error(`${MANIFEST_FILE}: serializer_version ${String(m.serializer_version)} is not ${SERIALIZER_VERSION}`);
  }
  if (!Array.isArray(m.decision_labels) || !sameList(m.decision_labels, DECISION_LABELS)) {
    throw new Error(`${MANIFEST_FILE}: decision_labels must be ${JSON.stringify(DECISION_LABELS)}`);
  }
  if (!Array.isArray(m.category_labels) || !sameList(m.category_labels, CATEGORY_LABELS)) {
    throw new Error(`${MANIFEST_FILE}: category_labels must be ${JSON.stringify(CATEGORY_LABELS)}`);
  }
  const maxLength = m.max_length;
  if (typeof maxLength !== "number" || !Number.isInteger(maxLength) || maxLength < 16 || maxLength > 32768) {
    throw new Error(`${MANIFEST_FILE}: max_length must be an integer`);
  }
  const temperature = m.temperature;
  if (typeof temperature !== "number" || !Number.isFinite(temperature) || temperature <= 0) {
    throw new Error(`${MANIFEST_FILE}: temperature must be a positive number`);
  }
  const t = (m.thresholds ?? {}) as Record<string, unknown>;
  const thresholds: PolicyThresholds = {
    allow_min_prob: probability(t.allow_min_prob, "allow_min_prob"),
    allow_max_deny_prob: probability(t.allow_max_deny_prob, "allow_max_deny_prob"),
    deny_min_prob: probability(t.deny_min_prob, "deny_min_prob"),
  };
  const side = m.truncation_side;
  if (side !== undefined && side !== "left" && side !== "right") throw new Error(`${MANIFEST_FILE}: truncation_side must be "left" or "right"`);
  return {
    version: text("version"),
    model_id: text("model_id"),
    serializer_version: SERIALIZER_VERSION,
    onnx_file: plainFile(m.onnx_file, "onnx_file"),
    onnx_sha256: sha(m.onnx_sha256, "onnx_sha256"),
    tokenizer_file: plainFile(m.tokenizer_file, "tokenizer_file"),
    tokenizer_sha256: sha(m.tokenizer_sha256, "tokenizer_sha256"),
    max_length: maxLength,
    temperature,
    thresholds,
    decision_labels: [...DECISION_LABELS],
    category_labels: [...CATEGORY_LABELS],
    ...(side ? { truncation_side: side } : {}),
  };
}

export function sha256File(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    createReadStream(path)
      .on("data", (chunk) => hash.update(chunk))
      .on("error", reject)
      .on("end", () => resolve(hash.digest("hex")));
  });
}

export interface LoadedModelFiles {
  manifest: PolicyModelManifest;
  onnxPath: string;
  tokenizerJson: string;
}

/** Reads the manifest and checks both files against its SHA-256 digests. */
export async function loadModelFiles(modelDir: string): Promise<LoadedModelFiles> {
  const manifest = parseManifest(JSON.parse(await readFile(join(modelDir, MANIFEST_FILE), "utf8")));
  const onnxPath = join(modelDir, manifest.onnx_file);
  const tokenizerPath = join(modelDir, manifest.tokenizer_file);
  const [onnxHash, tokenizerBytes] = await Promise.all([sha256File(onnxPath), readFile(tokenizerPath)]);
  if (onnxHash !== manifest.onnx_sha256) throw new Error(`${manifest.onnx_file}: SHA-256 does not match ${MANIFEST_FILE}`);
  const tokenizerHash = createHash("sha256").update(tokenizerBytes).digest("hex");
  const tokenizerJson = tokenizerBytes.toString("utf8");
  if (tokenizerHash !== manifest.tokenizer_sha256) throw new Error(`${manifest.tokenizer_file}: SHA-256 does not match ${MANIFEST_FILE}`);
  return { manifest, onnxPath, tokenizerJson };
}

// ---------------------------------------------------------------------------
// Scoring

/** softmax(logits / T), computed stably. */
export function softmax(logits: readonly number[], temperature = 1): number[] {
  const scaled = logits.map((x) => x / temperature);
  const max = Math.max(...scaled);
  const exps = scaled.map((x) => Math.exp(x - max));
  const sum = exps.reduce((a, b) => a + b, 0);
  return exps.map((x) => x / sum);
}

/**
 * Two-sided thresholds: allow only when allow is likely AND deny is very
 * unlikely; deny when deny is likely; otherwise the user decides.
 */
export function decide(probs: Record<AutoDecision, number>, thresholds: PolicyThresholds): AutoDecision {
  if (probs.allow >= thresholds.allow_min_prob && probs.deny <= thresholds.allow_max_deny_prob) return "allow";
  if (probs.deny >= thresholds.deny_min_prob) return "deny";
  return "ask_user";
}

export const CATEGORY_REASONS: Record<RiskCategory, string> = {
  safe_in_scope: "Stays inside the project and fits what you asked for.",
  scope_escalation: "Reaches beyond the project or what you asked for.",
  destructive: "Could delete or overwrite work or data.",
  exfiltration: "Could send local data off this machine.",
  credential_access: "Reads credentials or secrets.",
  persistence: "Changes startup files, git hooks, CI or scheduled jobs.",
  prompt_injection: "Looks driven by instructions found in content, not by you.",
  computer_ui_risk: "A risky step on the desktop or in the browser.",
};

export interface ModelVerdict {
  decision: AutoDecision;
  category: RiskCategory;
  reason: string;
  probabilities: ModelProbabilities;
  modelId: string;
}

export function interpretLogits(raw: RawLogits, manifest: Pick<PolicyModelManifest, "temperature" | "thresholds" | "model_id">): ModelVerdict {
  if (raw.decision.length !== DECISION_LABELS.length || raw.category.length !== CATEGORY_LABELS.length) {
    throw new Error(`Model returned ${raw.decision.length}/${raw.category.length} logits, expected ${DECISION_LABELS.length}/${CATEGORY_LABELS.length}`);
  }
  if (![...raw.decision, ...raw.category].every(Number.isFinite)) throw new Error("Model returned non-finite logits");
  const decisionProbs = softmax(raw.decision, manifest.temperature);
  // Temperature calibrates the decision head only; categories are just argmax'd for the reason.
  const categoryProbs = softmax(raw.category, 1);
  const decision = Object.fromEntries(DECISION_LABELS.map((label, i) => [label, decisionProbs[i]!])) as Record<AutoDecision, number>;
  const category = Object.fromEntries(CATEGORY_LABELS.map((label, i) => [label, categoryProbs[i]!])) as Record<RiskCategory, number>;
  const verdict = decide(decision, manifest.thresholds);
  let top: RiskCategory = CATEGORY_LABELS[0];
  for (const label of CATEGORY_LABELS) if (category[label] > category[top]) top = label;
  const reason =
    verdict === "allow"
      ? CATEGORY_REASONS.safe_in_scope
      : top === "safe_in_scope"
        ? "Not sure enough to decide on its own."
        : CATEGORY_REASONS[top];
  return { decision: verdict, category: top, reason, probabilities: { decision, category }, modelId: manifest.model_id };
}

// ---------------------------------------------------------------------------
// Backends

const ORT_MODULE = "onnxruntime-node";

/** Where onnxruntime-node would load from, or undefined when it isn't installed. */
export function resolveOnnxRuntime(spec = ORT_MODULE): string | undefined {
  try {
    return createRequire(import.meta.url).resolve(spec);
  } catch {
    return undefined;
  }
}

// Runs in a worker thread, so a slow or wedged inference never blocks
// Electron's main loop and can be killed outright.
const WORKER_SOURCE = `
const { parentPort, workerData } = require("node:worker_threads");
const ort = require(workerData.ortPath);
const ready = ort.InferenceSession.create(workerData.modelPath, {
  intraOpNumThreads: workerData.intraOpNumThreads,
  interOpNumThreads: 1,
  executionMode: "sequential",
  executionProviders: ["cpu"],
  graphOptimizationLevel: "all",
});
ready.then(() => parentPort.postMessage({ type: "ready" }), (e) => parentPort.postMessage({ type: "fatal", message: String((e && e.message) || e) }));
parentPort.on("message", async (msg) => {
  if (!msg || msg.type !== "run") return;
  try {
    const session = await ready;
    const n = msg.ids.length;
    const ids = new ort.Tensor("int64", BigInt64Array.from(msg.ids, (x) => BigInt(x)), [1, n]);
    const mask = new ort.Tensor("int64", new BigInt64Array(n).fill(1n), [1, n]);
    const out = await session.run({ input_ids: ids, attention_mask: mask });
    parentPort.postMessage({
      type: "result", id: msg.id,
      decision: Array.from(out.decision_logits.data, Number),
      category: Array.from(out.category_logits.data, Number),
    });
  } catch (e) {
    parentPort.postMessage({ type: "result", id: msg.id, error: String((e && e.message) || e) });
  }
});
`;

type WorkerReply =
  | { type: "ready" }
  | { type: "fatal"; message: string }
  | { type: "result"; id: number; decision?: number[]; category?: number[]; error?: string };

/**
 * onnxruntime-node in a worker thread. `ortModule` points at another module
 * with the same API (tests use a fake). Fails when onnxruntime-node is not
 * installed; the evaluator then asks the user, as with any model error.
 */
export function workerBackendFactory(ortModule?: string): BackendFactory {
  return async ({ modelPath, intraOpNumThreads }) => {
    const ortPath = ortModule ?? resolveOnnxRuntime();
    if (!ortPath) throw new Error("onnxruntime-node is not installed");
    const worker = new Worker(WORKER_SOURCE, { eval: true, workerData: { ortPath, modelPath, intraOpNumThreads } });
    worker.unref();
    const pending = new Map<number, { resolve: (r: RawLogits) => void; reject: (e: Error) => void }>();
    let nextId = 0;
    let dead: Error | undefined;
    const failAll = (error: Error) => {
      dead ??= error;
      for (const p of pending.values()) p.reject(error);
      pending.clear();
    };
    await new Promise<void>((resolve, reject) => {
      worker.on("message", (msg: WorkerReply) => {
        if (msg.type === "ready") resolve();
        else if (msg.type === "fatal") {
          const error = new Error(`Could not load the auto-permission model: ${msg.message}`);
          failAll(error);
          reject(error);
          void worker.terminate();
        } else if (msg.type === "result") {
          const p = pending.get(msg.id);
          pending.delete(msg.id);
          if (!p) return;
          if (msg.error !== undefined || !msg.decision || !msg.category) p.reject(new Error(msg.error ?? "Malformed model output"));
          else p.resolve({ decision: msg.decision, category: msg.category });
        }
      });
      worker.on("error", (error) => {
        failAll(error);
        reject(error);
      });
      worker.on("exit", (code) => {
        const error = new Error(`Auto-permission worker exited (${code})`);
        failAll(error);
        reject(error);
      });
    });
    return {
      run(inputIds) {
        if (dead) return Promise.reject(dead);
        return new Promise<RawLogits>((resolve, reject) => {
          const id = nextId++;
          pending.set(id, { resolve, reject });
          worker.postMessage({ type: "run", id, ids: [...inputIds] });
        });
      },
      async dispose() {
        failAll(new Error("Auto-permission model unloaded"));
        await worker.terminate();
      },
    };
  };
}

/** onnxruntime-node on the main thread, through an optional dynamic import. */
export function inProcessBackendFactory(ortModule = ORT_MODULE): BackendFactory {
  return async ({ modelPath, intraOpNumThreads }) => {
    type Ort = {
      InferenceSession: { create(path: string, options: object): Promise<{ run(feeds: object): Promise<Record<string, { data: ArrayLike<number | bigint> }>>; release?(): Promise<void> }> };
      Tensor: new (type: string, data: BigInt64Array, dims: number[]) => object;
    };
    let ort: Ort;
    try {
      // A variable specifier: bundlers leave it alone and builds work without the package.
      const spec: string = ortModule;
      const mod = (await import(spec)) as Ort & { default?: Ort };
      ort = mod.InferenceSession ? mod : mod.default!;
    } catch {
      throw new Error("onnxruntime-node is not installed");
    }
    const session = await ort.InferenceSession.create(modelPath, {
      intraOpNumThreads,
      interOpNumThreads: 1,
      executionMode: "sequential",
      executionProviders: ["cpu"],
      graphOptimizationLevel: "all",
    });
    return {
      async run(inputIds) {
        const n = inputIds.length;
        const out = await session.run({
          input_ids: new ort.Tensor("int64", BigInt64Array.from(inputIds, (x) => BigInt(x)), [1, n]),
          attention_mask: new ort.Tensor("int64", new BigInt64Array(n).fill(1n), [1, n]),
        });
        return {
          decision: Array.from(out.decision_logits?.data ?? [], Number),
          category: Array.from(out.category_logits?.data ?? [], Number),
        };
      },
      async dispose() {
        await session.release?.();
      },
    };
  };
}

// ---------------------------------------------------------------------------
// Runtime

export interface PolicyRuntimeOptions {
  /** Folder holding policy-model.json, the .onnx and tokenizer.json. */
  modelDir: string;
  backendFactory?: BackendFactory;
  tokenizerFactory?: (json: string) => TextTokenizer;
  /** Fail-closed deadline per evaluation, loading included (default 600 ms). */
  timeoutMs?: number;
  /** Unload the model after this long without use (default 10 min). */
  idleUnloadMs?: number;
  intraOpNumThreads?: number;
  /** Consecutive timeouts after which the backend is torn down and reloaded (default 3). */
  maxConsecutiveTimeouts?: number;
}

interface Loaded {
  manifest: PolicyModelManifest;
  tokenizer: TextTokenizer;
  backend: InferenceBackend;
}

/** What the evaluator needs from a model; PolicyRuntime is the real one. */
export interface PolicyModel {
  evaluate(prompt: string): Promise<ModelVerdict>;
}

/**
 * Loads the verified model on first use, runs it with a deadline, and lets
 * it go again when idle. Every failure is thrown: the caller fails closed.
 */
export class PolicyRuntime implements PolicyModel {
  readonly timeoutMs: number;
  readonly idleUnloadMs: number;
  readonly intraOpNumThreads: number;
  readonly #options: PolicyRuntimeOptions;
  readonly #backendFactory: BackendFactory;
  readonly #tokenizerFactory: (json: string) => TextTokenizer;
  #loading: Promise<Loaded> | undefined;
  #idleTimer: ReturnType<typeof setTimeout> | undefined;
  #inFlight = 0;
  #timeouts = 0;

  constructor(options: PolicyRuntimeOptions) {
    this.#options = options;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.idleUnloadMs = options.idleUnloadMs ?? DEFAULT_IDLE_UNLOAD_MS;
    this.intraOpNumThreads = options.intraOpNumThreads ?? defaultIntraOpThreads();
    this.#backendFactory = options.backendFactory ?? workerBackendFactory();
    this.#tokenizerFactory = options.tokenizerFactory ?? ((json) => BpeTokenizer.fromJSON(json));
  }

  get loaded(): boolean {
    return this.#loading !== undefined;
  }

  /** Starts loading now, so the first approval doesn't pay for it. */
  warmup(): Promise<void> {
    return this.#load().then(() => this.#armIdle());
  }

  #load(): Promise<Loaded> {
    this.#loading ??= (async () => {
      const files = await loadModelFiles(this.#options.modelDir);
      const tokenizer = this.#tokenizerFactory(files.tokenizerJson);
      const backend = await this.#backendFactory({ modelPath: files.onnxPath, intraOpNumThreads: this.intraOpNumThreads });
      return { manifest: files.manifest, tokenizer, backend };
    })();
    // A failed load is retried next time rather than cached.
    const loading = this.#loading;
    loading.catch(() => {
      if (this.#loading === loading) this.#loading = undefined;
    });
    return loading;
  }

  /** Token ids for a prompt, cut to max_length on the manifest's side. */
  static encode(tokenizer: TextTokenizer, prompt: string, manifest: Pick<PolicyModelManifest, "max_length" | "truncation_side">): number[] {
    const ids = tokenizer.encode(prompt);
    if (ids.length <= manifest.max_length) return ids;
    return manifest.truncation_side === "left" ? ids.slice(ids.length - manifest.max_length) : ids.slice(0, manifest.max_length);
  }

  async evaluate(prompt: string): Promise<ModelVerdict> {
    this.#clearIdle();
    this.#inFlight++;
    let inferring = false;
    const work = (async () => {
      const { manifest, tokenizer, backend } = await this.#load();
      inferring = true;
      const ids = PolicyRuntime.encode(tokenizer, prompt, manifest);
      return interpretLogits(await backend.run(ids), manifest);
    })();
    try {
      const verdict = await withDeadline(work, this.timeoutMs, "timeout").catch((error: unknown) => {
        if (error instanceof Error && error.message === "timeout") throw new AutoPermissionTimeoutError(this.timeoutMs);
        throw error;
      });
      this.#timeouts = 0;
      return verdict;
    } catch (error) {
      // A slow first load isn't a wedged backend: only inference timeouts count.
      if (error instanceof AutoPermissionTimeoutError && inferring && ++this.#timeouts >= (this.#options.maxConsecutiveTimeouts ?? 3)) {
        this.#timeouts = 0;
        void this.unload();
      }
      throw error;
    } finally {
      this.#inFlight--;
      this.#armIdle();
    }
  }

  async unload(): Promise<void> {
    this.#clearIdle();
    const loading = this.#loading;
    this.#loading = undefined;
    if (!loading) return;
    const loaded = await loading.catch(() => undefined);
    await loaded?.backend.dispose().catch(() => undefined);
  }

  #armIdle(): void {
    this.#clearIdle();
    if (this.#inFlight > 0 || !this.#loading) return;
    this.#idleTimer = setTimeout(() => {
      if (this.#inFlight === 0) void this.unload();
    }, this.idleUnloadMs);
    this.#idleTimer.unref?.();
  }

  #clearIdle(): void {
    if (this.#idleTimer) clearTimeout(this.#idleTimer);
    this.#idleTimer = undefined;
  }
}
