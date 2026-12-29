import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { PermissionRequest, PermissionResponse } from "@klein-kit/core";
import type { AutoModelState } from "../../shared/ipc.js";
import { downloadVerified, type PinnedFile } from "../verified-download.js";
import pinned from "./model.json";
import { AutoPermissionTimeoutError, AutoPermissionTooLongError, parseManifest, PolicyRuntime, type PolicyModel } from "./runtime.js";
import { DETAIL_MAX_CHARS, normalizeRequest, serializePrompt, summarizeAction } from "./serializer.js";
import { analyzeRequest } from "./signals.js";
import type { AutoPermissionContext, AutoPermissionVerdict, PriorAction } from "./types.js";

/**
 * Where the model's files are, without a slash at the end. Empty until they
 * are published: Auto then asks about everything. What has to be there is in
 * ml/auto-permission/README.md.
 */
export const AUTO_MODEL_URL: string = "";

/** The one model Klein trusts: its files' checksums, its thresholds and its labels. */
export const AUTO_MODEL = parseManifest(pinned);
const ONNX_BYTES = 540_429_029;
const TOKENIZER_BYTES = 11_421_892;

const MAX_PRIOR_ACTIONS = 16;
/** Denials in a row in one chat after which its next requests go to the user. */
const MAX_DENIALS = 3;
/** After a failed download, requests go this long before another try. */
const RETRY_MS = 60_000;

export interface AutoPermissionInput {
  threadId: string;
  cwd: string;
  /** What the user wrote, oldest first. */
  userMessages: readonly string[];
  networkAllowed: boolean;
  computerAllowed: boolean;
}

export interface AutoPermissionOptions {
  /** Where the model's files are kept. */
  modelDir: string;
  /** Hears when the model starts to arrive, how far it is, and when it is there. */
  onState?: (state: AutoModelState) => void;
  onLog?: (message: string) => void;
  /** Tests bring their own model, or their own files to download. */
  model?: PolicyModel;
  files?: readonly (PinnedFile & { bytes: number })[];
}

interface Thread {
  approved: PriorAction[];
  /** Cards on screen, for what the user answers them. */
  asked: Map<string, PriorAction>;
  denials: number;
}

/**
 * Who answers an agent's request in an Auto chat. What asks the user something
 * goes to them; everything else goes to one small model on this computer,
 * which allows, denies or asks. No model yet, an error, a slow answer or a
 * request it can't read whole: the user decides.
 */
export class AutoPermission {
  readonly #options: AutoPermissionOptions;
  readonly #files: readonly (PinnedFile & { bytes: number })[];
  readonly #model: PolicyModel;
  readonly #runtime: PolicyRuntime | undefined;
  readonly #threads = new Map<string, Thread>();
  readonly #stop = new AbortController();
  #state: AutoModelState;
  #download: Promise<void> | undefined;
  #failedAt = -Infinity;

  constructor(options: AutoPermissionOptions) {
    this.#options = options;
    this.#files = options.files ?? (AUTO_MODEL_URL === "" ? [] : [
      { url: `${AUTO_MODEL_URL}/${AUTO_MODEL.onnx_file}`, path: join(options.modelDir, AUTO_MODEL.onnx_file), sha256: AUTO_MODEL.onnx_sha256, bytes: ONNX_BYTES },
      { url: `${AUTO_MODEL_URL}/${AUTO_MODEL.tokenizer_file}`, path: join(options.modelDir, AUTO_MODEL.tokenizer_file), sha256: AUTO_MODEL.tokenizer_sha256, bytes: TOKENIZER_BYTES },
    ]);
    this.#runtime = options.model ? undefined : new PolicyRuntime({ modelDir: options.modelDir, manifest: AUTO_MODEL });
    this.#model = options.model ?? this.#runtime!;
    this.#state = { state: options.model || this.#present() ? "ready" : "missing" };
  }

  get state(): AutoModelState {
    return this.#state;
  }

  /** The answer to a request, or undefined when the user has to give it. */
  async evaluate(request: PermissionRequest, input: AutoPermissionInput): Promise<PermissionResponse | undefined> {
    const thread = this.#thread(input.threadId);
    const verdict = await this.judge(request, { ...input, priorActions: thread.approved });
    if (verdict.decision === "deny" && thread.denials < MAX_DENIALS) {
      thread.denials++;
      return {
        behavior: "deny",
        message: `Klein's Auto permission blocked this. ${verdict.reason} Don't look for a way around it. If the task needs it, tell the user what and why.`,
      };
    }
    // An agent that keeps trying what is denied is one for a person to look at, before a variant gets through.
    if (verdict.decision === "allow" && thread.denials < MAX_DENIALS) {
      thread.denials = 0;
      remember(thread, summarizeAction(request));
      return { behavior: "allow", scope: "once" };
    }
    if (request.kind !== "question") thread.asked.set(request.id, summarizeAction(request));
    return undefined;
  }

  /** What the model says about one request, without acting on it. */
  async judge(request: PermissionRequest, context: AutoPermissionContext): Promise<AutoPermissionVerdict> {
    const ask = (reason: string): AutoPermissionVerdict => ({ decision: "ask_user", reason });
    if (request.kind === "question" || request.questions?.length || request.requiresUserInteraction === true) {
      return ask("The agent needs an answer from you.");
    }
    // The prompt has room for so much detail, and an agent may cut it before that: the rest would go unseen.
    if ([...(request.detail ?? "")].length > DETAIL_MAX_CHARS || request.detail?.endsWith("…")) return ask("Too long to check.");
    if (this.#state.state !== "ready") {
      this.#fetchModel();
      return ask("The model that decides isn't on this computer yet.");
    }
    try {
      const normalized = normalizeRequest(request);
      const { signals, requestPaths } = analyzeRequest(normalized, context, request.cwd);
      return await this.#model.evaluate(serializePrompt(context, { ...normalized, paths: requestPaths }, signals));
    } catch (error) {
      if (error instanceof AutoPermissionTooLongError) return ask("Too long to check.");
      this.#options.onLog?.(`klein auto-permission: ${error instanceof Error ? error.message : String(error)}`);
      // Files that were changed or lost come again; the model never runs unchecked.
      if (!(error instanceof AutoPermissionTimeoutError) && !this.#options.model && !this.#present()) this.#set({ state: "missing" });
      return ask("The check didn't work this time.");
    }
  }

  /** The user answered a card: a person is back in the loop, and what they allowed counts as approved. */
  recordUserResponse(threadId: string | undefined, requestId: string, response: PermissionResponse): void {
    const thread = threadId !== undefined ? this.#threads.get(threadId) : undefined;
    if (!thread) return;
    thread.denials = 0;
    const action = thread.asked.get(requestId);
    thread.asked.delete(requestId);
    if (action && response.behavior === "allow") remember(thread, action);
  }

  resetThread(threadId: string): void {
    this.#threads.delete(threadId);
  }

  async dispose(): Promise<void> {
    this.#stop.abort();
    await Promise.allSettled([this.#download, this.#runtime?.unload()]);
  }

  #thread(id: string): Thread {
    let thread = this.#threads.get(id);
    if (!thread) this.#threads.set(id, thread = { approved: [], asked: new Map(), denials: 0 });
    return thread;
  }

  /** Whether both files are in place; what's in them is checked every time the model loads. */
  #present(): boolean {
    return [AUTO_MODEL.onnx_file, AUTO_MODEL.tokenizer_file].every((file) => existsSync(join(this.#options.modelDir, file)));
  }

  #set(state: AutoModelState): void {
    this.#state = state;
    this.#options.onState?.(state);
  }

  #fetchModel(): void {
    if (this.#download || this.#stop.signal.aborted || Date.now() - this.#failedAt < RETRY_MS) return;
    this.#download = this.#receiveFiles()
      .then(() => this.#set({ state: "ready" }))
      .catch((error: unknown) => {
        if (this.#stop.signal.aborted) return;
        this.#failedAt = Date.now();
        this.#options.onLog?.(`klein auto-permission: ${error instanceof Error ? error.message : String(error)}`);
        this.#set({ state: "failed" });
      })
      .finally(() => { this.#download = undefined; });
  }

  async #receiveFiles(): Promise<void> {
    if (this.#files.length === 0) throw new Error("the model has no download address yet");
    await mkdir(this.#options.modelDir, { recursive: true, mode: 0o700 });
    const total = this.#files.reduce((sum, file) => sum + file.bytes, 0);
    let done = 0;
    const progress = (have: number) => {
      const percent = Math.floor(((done + have) / total) * 100);
      if (this.#state.state !== "downloading" || this.#state.percent !== percent) this.#set({ state: "downloading", percent });
    };
    progress(0);
    for (const file of this.#files) {
      if (!existsSync(file.path)) await downloadVerified(file, this.#stop.signal, progress);
      done += file.bytes;
    }
  }
}

function remember(thread: Thread, action: PriorAction): void {
  thread.approved.push(action);
  if (thread.approved.length > MAX_PRIOR_ACTIONS) thread.approved.shift();
}
