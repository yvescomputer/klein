// What went wrong, read from an agent's error, and what is known about it. The
// words are the agent's own and change with its releases, so anything not
// recognised stays undefined and is shown as it came.
import type { RateLimit, UsageWindow } from "@klein-kit/core";
import { resetLabel, windowName } from "./composer-extras.js";
import { agentLimit, modelLimit } from "./plan-limits.js";
import { changePaths, currentStep, entryAction, pluralize, toolDetail, type PathBase, type TimelineRow, type TurnBlock } from "./workgroups.js";

export type Problem = "install" | "sign-in" | "model" | "limit" | "credits" | "context" | "busy" | "network" | "server";

/** Codes the agents and klein-kit give; each is more certain than the words beside it. */
const CODES: Record<string, Problem> = {
  provider_not_installed: "install",
  provider_not_authenticated: "sign-in",
  authentication_failed: "sign-in",
  authentication_error: "sign-in",
  not_authenticated: "sign-in",
  unauthorized: "sign-in",
  invalid_api_key: "sign-in",
  model_not_found: "model",
  usagelimitexceeded: "limit",
  quota_exceeded: "limit",
  billing_error: "credits",
  insufficient_quota: "credits",
  contextwindowexceeded: "context",
  context_length_exceeded: "context",
  serveroverloaded: "busy",
  overloaded: "busy",
  overloaded_error: "busy",
  httpconnectionfailed: "network",
  responsestreamconnectionfailed: "network",
  responsestreamdisconnected: "network",
};

/** Codes that cover several causes, for when the words don't say which. */
const LOOSE_CODES: Record<string, Problem> = {
  rate_limit: "busy",
  rate_limit_error: "busy",
  rate_limit_exceeded: "busy",
  server_error: "busy",
  internalservererror: "busy",
};

/** In order: a model an account can't use can also be a 403, and a spent plan a 429. */
const WORDS: [Problem, RegExp][] = [
  ["install", /^\w+ is not installed\b/i],
  ["model", /issue with the selected model|model\b.{0,80}\b(?:does not exist|doesn't exist|is not supported|isn't supported|not available|not found|requires a newer version)|(?:unknown|invalid|unsupported) model\b|cannot use this model|model not found/i],
  ["credits", /credit balance.{0,15}too low|out of credits|insufficient[_ ](?:quota|credits|funds|balance)/i],
  ["limit", /usage limit|you.ve hit your\b.{0,30}\blimit|(?:5-hour|weekly|daily|monthly|session) limit|quota (?:exceeded|exhausted)|exceeded.{0,30}\b(?:usage|quota)|out of (?:extra )?usage|resource.{0,20}exhausted/i],
  ["sign-in", /not (?:signed|logged) in|not authenticated|authentication (?:required|failed)|(?:invalid|incorrect|missing) (?:api[ _-]?key|credentials|bearer token)|please (?:log|sign) in|please run \/login|no (?:api[ _-]key|credentials)|(?:oauth |access |refresh )token (?:has |is )?(?:expired|revoked|invalid)|\b401 unauthorized\b/i],
  ["context", /prompt is too long|context (?:window|length).{0,40}(?:exceed|full|ran out|too long)|(?:exceed|ran out of).{0,40}context/i],
  ["busy", /rate[ _-]?limit|too many requests|overloaded|service unavailable|at capacity|\b(?:429|529|503)\b/i],
  ["network", /fetch failed|network error|connection error|unable to connect|error sending request|stream disconnected|\b(?:ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENETUNREACH)\b/i],
];

export function problemOf(message: string, code?: string): Problem | undefined {
  const key = code?.toLowerCase() ?? "";
  return CODES[key] ?? WORDS.find(([, words]) => words.test(message))?.[0] ?? LOOSE_CODES[key];
}

/**
 * The same for a chat that didn't start, or a message that didn't go out. On a
 * server, not reaching it comes before anything about the agent there.
 */
export function startProblem(message: string, server: { offline: boolean } | undefined): Problem | undefined {
  const problem = problemOf(message);
  if (server === undefined) return problem;
  if (problem === "network" || /rejected the token|connection (?:lost|closed)/i.test(message)) return "server";
  return problem ?? (server.offline ? "server" : undefined);
}

/** Short enough to be the line itself, rather than wait behind one. */
export function isBrief(message: string): boolean {
  const text = message.trim();
  return text.length <= 140 && !text.includes("\n");
}

/** When a limit frees again as the agent put it, for when it is only in its words: "resets 3pm". */
export function saidReset(message: string): string | undefined {
  const at = /\bresets?\s+(?:(?:at|in|on)\s+)?(?:[ap]\.m\b|[^.\n·|]){1,40}/i.exec(message)?.[0]
    ?? /\btry again (?:at|in|on)\s+(?:[ap]\.m\b|[^.\n·|]){1,40}/i.exec(message)?.[0];
  // A number or a day is in every time; "reset your password" has neither.
  return at !== undefined && /\d|tomorrow|(?:mon|tues|wednes|thurs|fri|satur|sun)day/i.test(at) ? at.trim() : undefined;
}

/** The limit that is used up, in words, and when it frees again where that's known. */
export interface SpentLimit {
  name: string;
  /** "resets in 2h"; absent when the agent didn't say. */
  resets?: string;
  /** Its reset time has gone by, so it should be free again. */
  passed?: boolean;
}

const SPENT = 99.5;

/** One model's own window: a full one says nothing about the others. */
function othersModel(name: string, model: string | null): boolean {
  const own = /^seven_day_(opus|sonnet|haiku|fable)$/.exec(name)?.[1];
  return own !== undefined && !(model ?? "").toLowerCase().includes(own);
}

/**
 * The spent limit a chat waits for: what its own agent reported, else the
 * account's plan. With several used up, the one that frees last.
 */
export function spentLimit(
  reported: readonly RateLimit[] | undefined,
  plan: readonly UsageWindow[] | undefined,
  model: string | null,
): SpentLimit | undefined {
  const known = (reported ?? [])
    .filter((limit) => (limit.usedPercent ?? 0) >= SPENT && !othersModel(limit.name, model))
    .map((limit) => ({ name: windowName(limit), at: limit.resetsAt ?? 0, resets: resetLabel(limit) }));
  const planned = [agentLimit(plan), model !== null ? modelLimit(plan, model) : undefined]
    .flatMap((window) => (window !== undefined && window.usedPercent >= SPENT
      ? [{
          name: window.label,
          at: window.resetsAt ?? 0,
          resets: window.resetsAt !== undefined ? resetLabel({ name: window.id, resetsAt: window.resetsAt }) : undefined,
        }]
      : []));
  const spent = known.length > 0 ? known : planned;
  // One that has reset since isn't what the chat waits for.
  const holding = spent.filter((limit) => limit.at === 0 || limit.resets !== undefined).sort((a, b) => b.at - a.at)[0];
  if (holding !== undefined) return { name: holding.name, ...(holding.resets !== undefined ? { resets: holding.resets } : {}) };
  return spent[0] && { name: spent[0].name, passed: true };
}

/**
 * What a failed turn did before it failed, as far as its steps show: a retry
 * sends the whole message again, over these.
 */
export function workBefore(rows: readonly TimelineRow[]): string | undefined {
  const files = new Set<string>();
  let commands = 0;
  const visit = (row: TimelineRow) => {
    if (row.kind === "group") {
      row.entries.forEach(visit);
      return;
    }
    if (row.kind !== "tool") return;
    if (row.toolKind === "file_edit" && row.status === "success") {
      const paths = changePaths(row);
      for (const path of paths.length > 0 ? paths : [toolDetail(row)]) files.add(path);
    } else if (row.toolKind === "shell" && row.status !== "running") commands += 1;
  };
  rows.forEach(visit);
  const did = [
    files.size > 0 ? pluralize(files.size, "file change") : undefined,
    commands > 0 ? pluralize(commands, "command") : undefined,
  ].filter((part) => part !== undefined);
  return did.length > 0 ? did.join(" and ") : undefined;
}

/** The last thing seen of a turn whose computer went out of reach; undefined when none was running. */
export function lastSeen(turn: TurnBlock | undefined, base: PathBase): string | undefined {
  if (turn?.origin == null || turn.origin.turnEndedAt !== undefined) return undefined;
  const rows = [...turn.work, ...turn.tail].filter((row) => row.kind !== "notice" && row.kind !== "plan");
  const step = currentStep(rows, base);
  if (step !== undefined) return step;
  const row = rows.at(-1);
  const entry = row?.kind === "group" ? row.entries.at(-1) : row;
  if (entry?.kind !== "tool") return undefined;
  return [entryAction(entry), toolDetail(entry, base).split("\n", 1)[0]].filter(Boolean).join(" ");
}
