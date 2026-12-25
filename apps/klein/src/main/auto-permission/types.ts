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
  /** Keys the consecutive-denial circuit breaker; one per thread. */
  threadId?: string;
  /** Overrides os.homedir() for `~` expansion and secret/persistence paths (tests). */
  homeDir?: string;
}

/** Layer-0 facts about a request, computed without the model. */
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

/** Where a verdict came from. */
export type VerdictSource =
  /** Questions and interactive requests always go to the user. */
  | "bypass"
  /** A Layer-0 deterministic rule. */
  | "rule"
  /** The classifier. */
  | "model"
  /** Too many denials in a row: a human looks before anything else runs. */
  | "circuit_breaker"
  /** No model, a timeout, or an error: fail closed to the user. */
  | "fallback";

export interface ModelProbabilities {
  decision: Record<AutoDecision, number>;
  category: Record<RiskCategory, number>;
}

export interface AutoPermissionVerdict {
  requestId: string;
  decision: AutoDecision;
  source: VerdictSource;
  /** Why, in words a user can read on an approval card. */
  reason: string;
  category?: RiskCategory;
  /** Which Layer-0 rule decided, when source is "rule". */
  ruleId?: string;
  probabilities?: ModelProbabilities;
  signals?: DeterministicSignals;
  modelId?: string;
  latencyMs: number;
}

/** Keep request content and free-form verdict reasons out of the log interface. */
export type ShadowLogEntry = { requestId: string; threadId?: string } & (
  | { type: "verdict"; verdict: Pick<AutoPermissionVerdict, "decision" | "source"> }
  | { type: "outcome"; userDecision: "allow" | "deny" }
);

export type { PermissionKind, PermissionRequest };
