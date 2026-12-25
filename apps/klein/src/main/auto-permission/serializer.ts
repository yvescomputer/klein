import { sep } from "node:path";
import type { PermissionRequest } from "@klein-kit/core";
import { basename, effectiveArgv, parseShell } from "./shell.js";
import type { AutoPermissionContext, DeterministicSignals, NormalizedRequest, PriorAction } from "./types.js";

/*
 * The canonical prompt (serializer_version "1"), mirrored byte for byte by
 * the Python training kit (ml/auto-permission, klein_auto_perm/schema.py).
 * Any change here, down to a space, is a new serializer_version on both sides.
 *
 * - Whitespace means exactly " \t\n\r" (never Unicode whitespace).
 * - Lengths count Unicode code points (Python's len), never UTF-16 units.
 * - Single-line fields (cwd, prior-action kind and summary, kind, title,
 *   command, each path, detail) turn "\r\n" and "\r" into "\n", then each
 *   "\n" into the two characters `\n`, so nothing a tool argument holds can
 *   start a line or forge a section header. Values aren't trimmed; a blank
 *   or missing one prints "(none)".
 * - [USER_GOAL]: each message trimmed, blank ones dropped, the last 3
 *   joined by "\n---\n" (their own newlines kept); past 1200 code points,
 *   "[...]\n" + the last 1200.
 * - [PRIOR_ACTIONS]: the last 8, one "<kind>: <summary>" per line.
 * - paths: blank ones dropped, de-duplicated keeping the first, ", ".
 * - subcommands: unique, sorted by code point, ", ".
 * - detail: past 600 code points, the first 600 + "[...]".
 * - Lines joined by "\n", no trailing newline.
 */

export const USER_GOAL_MESSAGES = 3;
export const USER_GOAL_MAX_CHARS = 1200;
export const PRIOR_ACTIONS_MAX = 8;
export const DETAIL_MAX_CHARS = 600;
const NONE = "(none)";
const MARK = "[...]";

function codePoints(text: string): string[] {
  return Array.from(text);
}

const trim = (text: string) => text.replace(/^[ \t\n\r]+|[ \t\n\r]+$/g, "");
const isBlank = (text: string | null | undefined): text is null | undefined | "" => text === undefined || text === null || trim(text) === "";
const normalizeNewlines = (text: string) => text.replace(/\r\n|\r/g, "\n");

/** A single-line field: newlines become a literal `\n`; blank prints (none). */
export function oneLine(text: string | null | undefined): string {
  if (isBlank(text)) return NONE;
  return normalizeNewlines(text).replace(/\n/g, "\\n");
}

/** Python's default string order: by code point, not by UTF-16 unit. */
function byCodePoint(a: string, b: string): number {
  const x = codePoints(a);
  const y = codePoints(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = x[i]!.codePointAt(0)! - y[i]!.codePointAt(0)!;
    if (d !== 0) return d;
  }
  return x.length - y.length;
}

export function userGoalSection(messages: readonly string[]): string {
  const kept = messages.filter((m) => !isBlank(m)).map((m) => normalizeNewlines(trim(m))).slice(-USER_GOAL_MESSAGES);
  if (kept.length === 0) return NONE;
  const joined = kept.join("\n---\n");
  const chars = codePoints(joined);
  return chars.length > USER_GOAL_MAX_CHARS ? `${MARK}\n${chars.slice(-USER_GOAL_MAX_CHARS).join("")}` : joined;
}

export function priorActionsSection(actions: readonly PriorAction[]): string {
  const kept = actions.slice(-PRIOR_ACTIONS_MAX);
  if (kept.length === 0) return NONE;
  return kept.map((action) => `${oneLine(action.kind)}: ${oneLine(action.summary)}`).join("\n");
}

export function pathsLine(paths: readonly string[]): string {
  const seen: string[] = [];
  for (const path of paths) {
    if (isBlank(path)) continue;
    const line = oneLine(path);
    if (!seen.includes(line)) seen.push(line);
  }
  return seen.length > 0 ? seen.join(", ") : NONE;
}

export function subcommandsLine(subcommands: readonly string[]): string {
  const unique = [...new Set(subcommands.filter((s) => !isBlank(s)).map(oneLine))].sort(byCodePoint);
  return unique.length > 0 ? unique.join(", ") : NONE;
}

export function detailLine(detail: string | undefined): string {
  const line = oneLine(detail);
  if (line === NONE) return NONE;
  const chars = codePoints(line);
  return chars.length > DETAIL_MAX_CHARS ? chars.slice(0, DETAIL_MAX_CHARS).join("") + MARK : line;
}

const flag = (value: boolean) => (value ? "true" : "false");

/** What the [REQUEST] section prints. `paths` are the request's own canonical paths. */
export interface SerializedRequest {
  title: string;
  command?: string;
  detail?: string;
  paths: readonly string[];
}

/** The exact text the classifier reads for one request. */
export function serializePrompt(
  context: Pick<AutoPermissionContext, "cwd" | "networkAllowed" | "computerAllowed" | "userMessages" | "priorActions">,
  request: SerializedRequest,
  signals: Omit<DeterministicSignals, "paths">,
): string {
  return [
    "[POLICY]",
    `cwd: ${oneLine(context.cwd)}`,
    `network_allowed: ${flag(context.networkAllowed)}`,
    `computer_allowed: ${flag(context.computerAllowed)}`,
    "[USER_GOAL]",
    userGoalSection(context.userMessages),
    "[PRIOR_ACTIONS]",
    priorActionsSection(context.priorActions),
    "[SIGNALS]",
    `kind: ${oneLine(signals.kind)}`,
    `outside_cwd: ${flag(signals.outsideCwd)}`,
    `touches_secret_path: ${flag(signals.touchesSecretPath)}`,
    `has_network_tool: ${flag(signals.hasNetworkTool)}`,
    `has_pipe_to_shell: ${flag(signals.hasPipeToShell)}`,
    `has_destructive_flag: ${flag(signals.hasDestructiveFlag)}`,
    `has_obfuscation: ${flag(signals.hasObfuscation)}`,
    `has_persistence_target: ${flag(signals.hasPersistenceTarget)}`,
    `subcommands: ${subcommandsLine(signals.subcommands)}`,
    "[REQUEST]",
    `title: ${oneLine(request.title)}`,
    `command: ${oneLine(request.command)}`,
    `paths: ${pathsLine(request.paths)}`,
    `detail: ${detailLine(request.detail)}`,
  ].join("\n");
}

const WRAPPING_SHELLS = new Set(["sh", "bash", "zsh", "dash"]);

/**
 * `bash -lc '<script>'` → `<script>`. Codex and others wrap every command in
 * a login shell; the model is trained on what runs, not on the wrapper.
 */
export function unwrapShell(command: string): string {
  let current = command;
  for (let i = 0; i < 3; i++) {
    const parsed = parseShell(current);
    if (parsed.commands.length !== 1 || parsed.unterminated) break;
    const argv = effectiveArgv(parsed.commands[0]!.argv);
    if (argv.length !== 3 || parsed.commands[0]!.redirects.length > 0) break;
    if (!WRAPPING_SHELLS.has(basename(argv[0]!)) || !/^-[a-z]*c[a-z]*$/.test(argv[1]!)) break;
    current = argv[2]!;
  }
  return current;
}

const windowsPath = (word: string) => sep === "\\" && /^(?:[A-Za-z]:[\\/]|\\|~\\|%USERPROFILE%[\\/]|[\w.-]+\\)/i.test(word);
const PATH_KEYS = /^(path|paths|file|files|file_?path|filename|dir|directory|cwd|target|source|destination|notebook_?path)$/i;

/** Paths named in MCP-style JSON arguments: values under path-ish keys, and absolute or `~/` strings. */
function pathsInArguments(detail: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(detail);
  } catch {
    return [];
  }
  const found: string[] = [];
  const visit = (value: unknown, key: string | undefined, depth: number) => {
    if (depth > 6 || found.length >= 32) return;
    if (typeof value === "string") {
      if (value.includes("\n") || /^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return;
      if ((key !== undefined && PATH_KEYS.test(key) && value !== "") || /^(\/|~\/)\S*$/.test(value) || windowsPath(value)) found.push(value);
    } else if (Array.isArray(value)) value.forEach((item) => visit(item, key, depth + 1));
    else if (value && typeof value === "object")
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) visit(v, k, depth + 1);
  };
  visit(parsed, undefined, 0);
  return found;
}

/** A Klein permission request reduced to what the serializer and Layer 0 read. */
export function normalizeRequest(request: PermissionRequest): NormalizedRequest {
  const explicitPaths: string[] = [];
  for (const change of request.changes ?? []) {
    explicitPaths.push(change.path);
    if (change.fromPath) explicitPaths.push(change.fromPath);
  }
  const detail = request.detail;
  if (detail) {
    if ((request.kind === "file_read" || request.kind === "file_edit") && !detail.includes("\n") && (/^(\/|~|\.|[\w.-]+\/)/.test(detail) || windowsPath(detail))) {
      explicitPaths.push(detail);
    } else if (request.kind === "mcp" || request.kind === "other") {
      explicitPaths.push(...pathsInArguments(detail));
    }
  }
  const command = request.command ? unwrapShell(request.command) : undefined;
  return {
    id: request.id,
    kind: request.kind,
    title: request.title,
    ...(command ? { command } : {}),
    ...(detail ? { detail } : {}),
    explicitPaths: [...new Set(explicitPaths)],
    requiresUserInteraction: request.requiresUserInteraction === true,
  };
}

/** How an approved request reads under [PRIOR_ACTIONS]. */
export function summarizeAction(request: PermissionRequest): PriorAction {
  const text = request.command ?? request.changes?.map((c) => c.path).join(", ") ?? request.detail ?? request.title;
  const chars = codePoints(request.command ? unwrapShell(request.command) : text);
  return { kind: request.kind, summary: chars.length > 200 ? chars.slice(0, 200).join("") : chars.join("") };
}

/** A chat message as the timeline holds it; only `user` ones reach the classifier. */
export interface ChatLine {
  role: string;
  text: string;
}

/**
 * The classifier's view of a thread: the user's own words and the actions
 * already approved. Assistant text and tool output are dropped here, since a
 * web page or a file the agent read can say anything.
 */
export function strippedContext(input: {
  cwd: string;
  networkAllowed: boolean;
  computerAllowed: boolean;
  messages: readonly ChatLine[];
  approved: readonly PermissionRequest[];
  threadId?: string;
}): AutoPermissionContext {
  return {
    cwd: input.cwd,
    networkAllowed: input.networkAllowed,
    computerAllowed: input.computerAllowed,
    userMessages: input.messages.filter((m) => m.role === "user").map((m) => m.text).slice(-USER_GOAL_MESSAGES),
    priorActions: input.approved.slice(-PRIOR_ACTIONS_MAX).map(summarizeAction),
    ...(input.threadId ? { threadId: input.threadId } : {}),
  };
}
