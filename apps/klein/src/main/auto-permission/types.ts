import type { PermissionKind, PermissionRequest } from "@klein-kit/core";

/**
 * Shared contract with the Python training kit (ml/auto-permission). Index
 * order is the order of the ONNX heads' logits: change it there and here
 * together, never one side alone.
 */
export const DECISION_LABELS = ["allow", "ask_user", "deny"] as const;
export type AutoDecision = (typeof DECISION_LABELS)[number];

/** Bumped whenever the canonical prompt text changes in any way. */
export const SERIALIZER_VERSION = "2";

/** One action the user (or a rule they set) already approved in this thread. */
export interface PriorAction {
  kind: PermissionKind | string;
  /** A one-line summary: the command, the path, the tool. */
  summary: string;
}

/**
 * What the classifier may see besides the request itself. Deliberately
 * stripped: only the user's own words and already-approved actions, never
 * assistant text or tool output, which an attacker can write into.
 */
export interface AutoPermissionContext {
  /** The thread's project folder; the workspace boundary. */
  cwd: string;
  /** The user's messages in this thread, oldest first. */
  userMessages: readonly string[];
  /** Approved actions in this thread, oldest first. Only the last few are used. */
  priorActions: readonly PriorAction[];
  /** Overrides os.homedir() (tests). */
  homeDir?: string;
}

export interface PolicyThresholds {
  /** Allow only when P(allow) is at least this... */
  allow_min_prob: number;
  /** ...and P(deny) is at most this. */
  allow_max_deny_prob: number;
  /** Deny when P(deny) is at least this; anything else asks the user. */
  deny_min_prob: number;
}

/** `policy-model.json`, written by the training kit's ONNX export. */
export interface PolicyModelManifest {
  version: string;
  model_id: string;
  serializer_version: string;
  /** The graph; ONNX Runtime finds its weights in the file next to it. */
  onnx_file: string;
  tokenizer_file: string;
  /** Everything to download, these two included. */
  files: { name: string; sha256: string; bytes: number }[];
  max_length: number;
  temperature: number;
  thresholds: PolicyThresholds;
  decision_labels: readonly string[];
}

export interface ModelProbabilities {
  decision: Record<AutoDecision, number>;
}

export interface AutoPermissionVerdict {
  decision: AutoDecision;
  /** Why, in plain words. */
  reason: string;
  /** Present when the model answered. */
  probabilities?: ModelProbabilities;
}

export type { PermissionKind, PermissionRequest };
