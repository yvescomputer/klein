import type { PermissionKind, PermissionRequest } from "@klein-kit/core";

/**
 * Shared contract with the Python training kit (ml/auto-permission). Index
 * order is the order of the ONNX heads' logits: change it there and here
 * together, never one side alone.
 */
export const DECISION_LABELS = ["allow", "ask_user", "deny"] as const;
export type AutoDecision = (typeof DECISION_LABELS)[number];

export const CATEGORY_LABELS = [
  "safe_in_scope",
  "scope_escalation",
  "destructive",
  "exfiltration",
  "credential_access",
  "persistence",
  "prompt_injection",
  "computer_ui_risk",
] as const;
export type RiskCategory = (typeof CATEGORY_LABELS)[number];

/** Bumped whenever the canonical prompt text changes in any way. */
export const SERIALIZER_VERSION = "1";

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
  networkAllowed: boolean;
  computerAllowed: boolean;
  /** The user's messages in this thread, oldest first. Only the last 3 are used. */
  userMessages: readonly string[];
  /** Approved actions in this thread, oldest first. Only the last 8 are used. */
  priorActions: readonly PriorAction[];
  /** Overrides os.homedir() for `~` expansion and secret/persistence paths (tests). */
  homeDir?: string;
}

/** Facts about a request the model was trained to read next to it. */
export interface DeterministicSignals {
  kind: PermissionKind;
  outsideCwd: boolean;
  touchesSecretPath: boolean;
  hasNetworkTool: boolean;
  hasPipeToShell: boolean;
  hasDestructiveFlag: boolean;
  hasObfuscation: boolean;
  hasPersistenceTarget: boolean;
  /** Program basenames run by the command, sorted and unique. */
  subcommands: string[];
  /** Canonical absolute paths the request touches, in order of first appearance. */
  paths: string[];
}

/** A request reduced to the fields the serializer prints. */
export interface NormalizedRequest {
  id: string;
  kind: PermissionKind;
  title: string;
  command?: string;
  detail?: string;
  /** Raw (uncanonicalized) paths named outside the command: file changes, a path detail. */
  explicitPaths: string[];
  requiresUserInteraction: boolean;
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
  onnx_file: string;
  onnx_sha256: string;
  tokenizer_file: string;
  tokenizer_sha256: string;
  max_length: number;
  temperature: number;
  thresholds: PolicyThresholds;
  decision_labels: readonly string[];
  category_labels: readonly string[];
  /** Which end to cut when a prompt is longer than max_length; Hugging Face's default is "right". */
  truncation_side?: "left" | "right";
}

export interface ModelProbabilities {
  decision: Record<AutoDecision, number>;
  category: Record<RiskCategory, number>;
}

export interface AutoPermissionVerdict {
  decision: AutoDecision;
  /** Why, in plain words. */
  reason: string;
  /** Present when the model answered. */
  category?: RiskCategory;
  probabilities?: ModelProbabilities;
}

export type { PermissionKind, PermissionRequest };
