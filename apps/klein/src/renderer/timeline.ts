import type {
  AccountSwitch,
  AgentEvent,
  PermissionRequest,
  ChecklistItemStatus,
  ErrorInfo,
  ProviderId,
  SubagentInfo,
  SubagentState,
  ToolKind,
  WorkflowInfo,
} from "@klein-kit/core";
import type { Attachment, ComputerPrompt, MessageOrigin, FileDiff, PromptAnswer, ReplySummary, RunEnd, TurnChanges, WorktreeSetupReport } from "../shared/ipc.js";
import type { Reference } from "../shared/references.js";
import { sessionGone } from "../shared/sessions.js";
import { asksAboutSecrets, setupMessage, type SetupPhase } from "../shared/worktree-setup.js";
import { isChecklistTool } from "../shared/checklists.js";
import type { Cut } from "../shared/timeline-rows.js";
import { keepRow } from "./saved-rows.js";

/**
 * The failure code a remote session's mirror gives its turns when Klein lets
 * go of the connection (Reconnect, a removed server). The turns carry on on
 * the server, and their output follows once the session is reattached.
 */
export const DETACHED = "DETACHED";

export type RunStatus = "running" | "success" | "error" | "canceled";

export type TurnOutcome = "failed" | "interrupted" | "limit";

export type TimelineItem =
  | {
      kind: "user";
      id: string;
      text: string;
      attachments?: Attachment[];
      /** Replies the prompt quoted, shown over it. */
      references?: Reference[];
      /** Sent by another thread or by Klein, not typed by the user. */
      from?: MessageOrigin;
      /** When the prompt was sent; anchors the turn's "Working for Xs" counter. */
      at?: number;
      /**
       * Remote turns: `at` is restamped from the server's clock when the turn
       * starts, to match `turnEndedAt`; this keeps the send time on this
       * machine's clock for the live counter.
       */
      localAt?: number;
      /** When the turn this prompt started settled; fixes its "Worked for X" label. */
      turnEndedAt?: number;
      /** How that turn ended, when it didn't simply finish: it failed, was stopped, or hit a limit. */
      turnOutcome?: TurnOutcome;
      /** Sent while the chat's server was unreachable: held until it's back. */
      waiting?: boolean;
      /** The turn this prompt started: the key for its checkpoint, rewind and fork. */
      turnId?: string;
      /**
       * The prompt's first turn, when it has been retried: restoring to
       * before the prompt goes back past every attempt, not just the last.
       */
      restoreTurnId?: string;
    }
  | {
      /** A queued prompt steered into the running turn: it heads the rest of that turn. */
      kind: "steer";
      id: string;
      text: string;
      attachments?: Attachment[];
      references?: Reference[];
      /** Sent by another thread or by Klein, not typed by the user. */
      from?: MessageOrigin;
      /** When the agent took it; the turn's work from here on counts under it. */
      at: number;
      /** Remote turns: `at` on this machine's clock, for the live counter. */
      localAt?: number;
    }
  | {
      kind: "assistant";
      id: string;
      text: string;
      streaming: boolean;
      /** Checkpointed mid-stream; replaced in place if the full message lands on a live reload. */
      partial?: true;
      /** Asked for from the reply's TL;DR button; saved with the timeline. */
      summary?: ReplySummary;
    }
  | { kind: "reasoning"; id: string; text: string; streaming: boolean; partial?: true }
  | {
      kind: "tool";
      id: string;
      toolId: string;
      name: string;
      toolKind: ToolKind;
      title?: string;
      input: unknown;
      output: string;
      status: RunStatus;
      /** Loaded without its long texts: these are their starts, and `useWhole` reads the rest. */
      cut?: Cut;
    }
  | {
      kind: "subagent";
      id: string;
      subId: string;
      name?: string;
      task?: string;
      native: boolean;
      /** Runs in the background: the turn ending doesn't stop it. */
      background?: boolean;
      /** Was still running when its turn ended, so it reports back after the reply. */
      outlivedTurn?: boolean;
      /** A background shell command, a workflow, or a Klein thread (a chat of its own) rather than an agent. */
      agentKind?: "shell" | "workflow" | "thread";
      /** Set for a run of many agents, whose agents are in `items`. */
      workflow?: WorkflowInfo;
      /** An agent of such a run: which of the run's phases it is in, from zero. */
      phase?: number;
      model?: string;
      /** While `status` is running: it hasn't begun, or sleeps until another agent needs it. */
      state?: "queued" | "waiting";
      /** As the provider counts them, which can be ahead of `items`. */
      usage?: { tokens?: number; toolCalls?: number };
      /** What the agents of a run posted to each other. */
      posts?: WorkflowPost[];
      /** A Klein thread's chat, which its card opens. */
      chat?: { id: string; provider: ProviderId; model?: string };
      status: RunStatus;
      startedAt: number;
      endedAt?: number;
      /** The subagent's own activity, folded from events scoped to it. */
      items: TimelineItem[];
      /** The subagent's final report, when the protocol delivered one. */
      summary?: string;
    }
  | { kind: "plan"; id: string; steps: { text: string; status: ChecklistItemStatus }[] }
  | {
      kind: "permission";
      id: string;
      request: PermissionRequest;
      resolved?: "allow" | "deny";
      /** A Klein Computer card: Klein asks, not the agent. */
      computer?: ComputerPrompt;
      /** A question Klein itself asks (where to publish a site), answered to Klein rather than the agent. */
      klein?: "sites";
      /** A non-blocking Codex question. The reply goes through the chat composer. */
      replyViaPrompt?: boolean;
      /** How a Klein Computer card was answered ("closed": its call ended first). */
      answer?: PromptAnswer | "closed";
      /** How long an allow applies, so the settled card can say. */
      scope?: "once" | "session" | "project";
      /** A question's answers, keyed by question id. */
      answers?: Record<string, string[]>;
      /** The answer is on its way to the agent; the buttons wait for it. */
      responding?: boolean;
      /** Settled by its turn or session ending, not by an answer. */
      expired?: boolean;
    }
  | {
      kind: "notice";
      id: string;
      level: "info" | "warning" | "error";
      message: string;
      /** A change of agent in this thread, shown between the two turns. */
      handoff?: { from: ProviderId; to: ProviderId };
      retryable?: boolean;
      /** A restore's notice, undoable until the next turn: the turns whose changes cards it marked reverted. */
      undoTurns?: string[];
      /** The turn stopped short at a limit; it can be told to go on. */
      continuable?: boolean;
      /** One changing status (e.g. retry progress): a notice with the same key replaces it. */
      key?: string;
      /** An MCP server that didn't connect, by name. Told in this chat only, so it isn't folded away with the turn's work. */
      mcp?: string;
      /** Klein went on with another account of this provider. Told in sight too. */
      accountSwitch?: AccountSwitch & { provider: ProviderId };
      /** The turn an error belongs to, so a retry's failure gets its own row. */
      turnId?: string;
      /** The agent's code for an error, which says more surely than its words what would help. */
      code?: string;
      /** A new worktree's setup: what it did, and whether its command still runs. */
      setup?: { report: WorktreeSetupReport; running: boolean; end?: RunEnd };
    }
  | {
      /** What a turn did to the files, shown under its reply. */
      kind: "changes";
      id: string;
      turnId: string;
      files: FileDiff[];
      /** Files changed past those in `files`, which main caps. */
      more?: number;
      source: TurnChanges["source"];
      restorable: boolean;
      /** The files were put back to how they were before this turn. */
      reverted?: boolean;
      /** Loaded without its long patches, as a tool call's `cut`. */
      cut?: Cut;
    };

type SubagentItem = Extract<TimelineItem, { kind: "subagent" }>;

/** One post on a swarm's board. */
export interface WorkflowPost {
  author: string;
  text: string;
  at: number;
  /** The coordinator telling a new worker what to do, which that worker's `task` says too. */
  brief?: true;
}

/** A board keeps this many posts, the latest. */
const MAX_POSTS = 500;

const KINDS = new Set([
  "user",
  "steer",
  "assistant",
  "reasoning",
  "tool",
  "subagent",
  "plan",
  "permission",
  "notice",
  "changes",
]);

/**
 * A saved timeline, made safe to render: unknown shapes dropped, ids
 * re-minted so they can't collide with this run's counter, and anything
 * that was mid-flight when it was saved settled.
 */
/**
 * A message another thread sent, or Klein's report on threads, saved before
 * messages kept who sent them: told apart by the words Klein put on them then.
 * `sent` (what the agent got) has the sending thread's id, when it's known.
 */
export function legacyOrigin(text: string, sent?: string): { text: string; from: MessageOrigin } | undefined {
  const header = sent?.match(/^\[(Message from|This thread was started by) the agent in the Klein thread “(.*?)” \(id ([^)\s]+)\)/);
  const chatId = header?.[3];
  const message = text.match(/^From “(.+?)”:\n\n([\s\S]*)$/);
  if (message) return { text: message[2]!, from: { ...(chatId !== undefined ? { chatId } : {}), title: message[1]! } };
  // A thread's first message, from the agent that started it.
  if (header?.[1] === "This thread was started by") return { text, from: { chatId: header[3]!, title: header[2]! } };
  const report = text.match(/^Threads reported back:\n([\s\S]+)$/);
  if (report) {
    const lines = report[1]!.split("\n").filter((line) => line.trim() !== "");
    const title = lines.length === 1 ? lines[0]!.match(/^“(.+)” /)?.[1] : undefined;
    return { text: report[1]!, from: { title: title ?? `${lines.length} threads`, report: true } };
  }
  return undefined;
}

export function restoreTimeline(saved: unknown[]): TimelineItem[] {
  const out: TimelineItem[] = [];
  for (const value of saved) {
    if (value === null || typeof value !== "object") continue;
    const item = value as TimelineItem;
    if (!KINDS.has(item.kind)) continue;
    const fresh = { ...item, id: nextId() } as TimelineItem;
    if (fresh.kind === "user" && fresh.from === undefined && typeof fresh.text === "string") {
      const legacy = legacyOrigin(fresh.text);
      if (legacy !== undefined) Object.assign(fresh, legacy);
    }
    // A save names a subagent's steps by their place, so one that loses a step here is saved whole.
    let steady = true;
    if (fresh.kind === "subagent") {
      const steps = Array.isArray(fresh.items) ? fresh.items : [];
      fresh.items = restoreTimeline(steps);
      steady = fresh.items.length === steps.length;
      if (fresh.status === "running") fresh.status = "canceled";
      delete fresh.state;
    }
    if (fresh.kind === "tool" && fresh.status === "running") fresh.status = "canceled";
    // How a setup still running when this was saved went is only in the Run panel now.
    if (fresh.kind === "notice" && fresh.setup?.running === true) {
      const setup = { ...fresh.setup, running: false };
      Object.assign(fresh, { ...setupMessage(setup.report, { state: "unknown" }), setup });
    }
    if ((fresh.kind === "assistant" || fresh.kind === "reasoning") && fresh.streaming) {
      fresh.streaming = false;
      fresh.partial = true;
    }
    // RPC approvals expire with the session. A message can still get a reply.
    if (fresh.kind === "permission") {
      delete fresh.responding;
      if (fresh.resolved === undefined && !fresh.replyViaPrompt) {
        fresh.resolved = "deny";
        fresh.expired = true;
      }
    }
    if (steady) keepRow(item, fresh);
    out.push(fresh);
  }
  return out;
}

/** What a Klein Computer card asks, in one line (its title, and the notification's). */
export function computerPromptTitle(prompt: ComputerPrompt): string {
  switch (prompt.kind) {
    case "access":
      return prompt.platform === "macos"
        ? `Let the agent use ${prompt.app.name}?`
        : prompt.scope === "agent"
          ? `Let the agent use ${prompt.app.name} on its own desktop?`
          : `Let the agent act in your ${prompt.app.name} window (buttons and fields only)?`;
    case "action":
      return `${prompt.summary.replace(/[.?!]$/, "")}?`;
    case "handoff":
      return `Your turn: ${prompt.reason}`;
    case "screen":
      return `Your turn on ${prompt.computerName}: ${prompt.reason}`;
    case "enable":
      return "Turn on Klein Computer so the agent can use apps?";
    case "site":
      return `Let the agent use ${prompt.site} in your browser?`;
  }
}

/** A Klein Computer card, at the end of the chat's timeline. */
export function addComputerPrompt(items: TimelineItem[], prompt: ComputerPrompt): TimelineItem[] {
  if (items.some((item) => item.kind === "permission" && item.request.id === prompt.id)) return items;
  return [
    ...items,
    {
      kind: "permission",
      id: nextId(),
      request: { id: prompt.id, kind: "other", title: computerPromptTitle(prompt) },
      computer: prompt,
    },
  ];
}

/**
 * Settles a Klein Computer card. Its screenshot goes: the timeline is saved
 * with the chat, and a settled card has no need for it.
 */
export function closeComputerPrompt(items: TimelineItem[], promptId: string, answer: PromptAnswer | "closed"): TimelineItem[] {
  return items.map((item) => {
    if (item.kind !== "permission" || item.request.id !== promptId || item.computer === undefined || item.answer !== undefined) return item;
    const { preview: _preview, ...computer } = item.computer as ComputerPrompt & { preview?: string };
    return {
      ...item,
      computer: computer as ComputerPrompt,
      answer,
      resolved: answer === "deny" || answer === "closed" ? "deny" : "allow",
    };
  });
}

/**
 * Put a turn's changes at the end of that turn: a report that lands after
 * the next prompt already started (a queued follow-up) still goes under its
 * own reply. A repeat report for the same turn replaces the card in place.
 */
export function addChanges(items: TimelineItem[], changes: TurnChanges): TimelineItem[] {
  const existing = items.findIndex((item) => item.kind === "changes" && item.turnId === changes.turnId);
  if (existing >= 0) {
    const next = [...items];
    const { more: _stale, ...previous } = items[existing] as Extract<TimelineItem, { kind: "changes" }>;
    next[existing] = { ...previous, ...cardOf(changes) };
    return next;
  }
  const card: TimelineItem = { kind: "changes", id: nextId(), ...cardOf(changes) };
  const prompt = items.findIndex((item) => item.kind === "user" && item.turnId === changes.turnId);
  const nextPrompt = prompt < 0 ? -1 : items.findIndex((item, index) => index > prompt && item.kind === "user");
  if (nextPrompt < 0) return [...items, card];
  return [...items.slice(0, nextPrompt), card, ...items.slice(nextPrompt)];
}

function cardOf(changes: TurnChanges) {
  return {
    turnId: changes.turnId,
    files: changes.files,
    ...(changes.more !== undefined ? { more: changes.more } : {}),
    source: changes.source,
    restorable: changes.restorable,
  };
}

/** The notice a chat in a new worktree opens with; undefined when its setup did nothing worth saying. */
export function setupNotice(report: WorktreeSetupReport): TimelineItem | undefined {
  const running = report.runId !== undefined;
  const { level, message } = setupMessage(report, running ? { state: "running" } : { state: "none" });
  if (!message) return undefined;
  return { kind: "notice", id: nextId(), level, message, setup: { report, running } };
}

/**
 * The setup command started after the chat opened without it (once its
 * project's settings allowed it): the notice stops asking and says it runs.
 */
export function startedSetup(
  items: TimelineItem[],
  noticeId: string,
  started: Pick<WorktreeSetupReport, "command" | "runId" | "error">,
): TimelineItem[] {
  return items.map((item) => {
    if (item.kind !== "notice" || item.id !== noticeId || item.setup === undefined) return item;
    const { untrusted: _untrusted, ...rest } = item.setup.report;
    const report: WorktreeSetupReport = { ...rest, ...started };
    const running = report.runId !== undefined;
    return { ...item, ...setupMessage(report, running ? { state: "running" } : { state: "none" }), setup: { report, running } };
  });
}

/** The user said whether files that look like secrets may go to `computer`: the notices that asked say so. */
export function answeredSecrets(
  items: TimelineItem[],
  computer: string | undefined,
  answer: Pick<NonNullable<WorktreeSetupReport["withheld"]>, "answer" | "error">,
): TimelineItem[] {
  let changed = false;
  const next = items.map((item) => {
    if (item.kind !== "notice" || item.setup === undefined || item.setup.report.computer !== computer || !asksAboutSecrets(item.setup.report)) return item;
    changed = true;
    const { running, end } = item.setup;
    const phase: SetupPhase = running ? { state: "running" } : end ? { state: "ended", end }
      : { state: item.setup.report.runId !== undefined ? "unknown" : "none" };
    const report: WorktreeSetupReport = { ...item.setup.report, withheld: { files: item.setup.report.withheld!.files, ...answer } };
    return { ...item, ...setupMessage(report, phase), setup: { ...item.setup, report } };
  });
  return changed ? next : items;
}

/** A setup command ended: its notice says how, and stops spinning. */
export function settleSetup(items: TimelineItem[], runId: string, end: RunEnd): TimelineItem[] {
  let changed = false;
  const next = items.map((item) => {
    if (item.kind !== "notice" || item.setup?.report.runId !== runId || !item.setup.running) return item;
    changed = true;
    const setup = { ...item.setup, running: false, end };
    return { ...item, ...setupMessage(setup.report, { state: "ended", end }), setup };
  });
  return changed ? next : items;
}

// A live timeline can span several renderers.
const pageId = Math.random().toString(36).slice(2);
let counter = 0;
export function nextId(): string {
  counter += 1;
  return `item-${pageId}-${counter}`;
}

function updateLast<K extends TimelineItem["kind"]>(
  items: TimelineItem[],
  kind: K,
  matches: (item: Extract<TimelineItem, { kind: K }>) => boolean,
  update: (item: Extract<TimelineItem, { kind: K }>) => TimelineItem,
  keepMeta = false,
): TimelineItem[] | undefined {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (item !== undefined && item.kind === kind) {
      const narrowed = item as Extract<TimelineItem, { kind: K }>;
      if (matches(narrowed)) {
        const updated = update(narrowed);
        if (updated === narrowed) return items;
        const next = items.slice();
        next[i] = updated;
        return recordTransition(items, next, i, keepMeta);
      }
    }
  }
  return undefined;
}

/**
 * Update the bubble still streaming in the current turn. The scan stops at
 * the prompt that started the turn: a bubble an earlier turn left open (its
 * connection dropped mid-reply) must not swallow the new reply.
 */
function updateStreaming<K extends "assistant" | "reasoning">(
  items: TimelineItem[],
  kind: K,
  update: (item: Extract<TimelineItem, { kind: K }>) => TimelineItem,
): TimelineItem[] | undefined {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (item === undefined) continue;
    if (item.kind === "user") return undefined;
    if (item.kind === kind && item.streaming) {
      const updated = update(item as Extract<TimelineItem, { kind: K }>);
      if (updated === item) return items;
      const next = items.slice();
      next[i] = updated;
      return recordTransition(items, next, i, updated.kind === kind);
    }
  }
  return undefined;
}

/**
 * Finish a streaming assistant/reasoning bubble. When a live turn reloaded from
 * a mid-turn checkpoint, a `partial` bubble in the same turn whose text is a
 * prefix of the completed message is replaced in place (and any post-reload
 * streaming fragment dropped) so the reply never appears twice.
 */
function completeStream(
  items: TimelineItem[],
  kind: "assistant" | "reasoning",
  text: string | undefined,
): TimelineItem[] {
  let streamingAt = -1;
  let partialAt = -1;
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (item === undefined) continue;
    if (item.kind === "user" || item.kind === "steer") break;
    if (item.kind !== kind) continue;
    if (streamingAt < 0 && item.streaming) {
      streamingAt = i;
    } else if (
      partialAt < 0 &&
      item.partial === true &&
      typeof text === "string" &&
      item.text.length > 0 &&
      text.startsWith(item.text)
    ) {
      partialAt = i;
      break;
    }
  }
  if (partialAt >= 0 && text !== undefined) {
    const prev = items[partialAt] as Extract<TimelineItem, { kind: typeof kind }>;
    const { partial: _done, ...rest } = prev;
    const next = items.slice();
    next[partialAt] = { ...rest, text, streaming: false };
    if (streamingAt >= 0) next.splice(streamingAt, 1);
    return recordTransition(items, next, partialAt, true);
  }
  if (streamingAt >= 0) {
    const prev = items[streamingAt] as Extract<TimelineItem, { kind: typeof kind }>;
    const next = items.slice();
    next[streamingAt] = {
      ...prev,
      text: kind === "assistant" ? (text || prev.text) : (text ?? prev.text),
      streaming: false,
    };
    return recordTransition(items, next, streamingAt, true);
  }
  return text
    ? appendItem(items, { kind, id: nextId(), text, streaming: false }, true)
    : items;
}

/**
 * Update the subagent card with the given subId, wherever it nests. Returns
 * undefined when no card matches, so callers can fall back.
 */
function updateSubagentDeep(
  items: TimelineItem[],
  subId: string,
  update: (item: Extract<TimelineItem, { kind: "subagent" }>) => TimelineItem,
  keepMeta = false,
): TimelineItem[] | undefined {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (item === undefined || item.kind !== "subagent") continue;
    if (item.subId === subId) {
      const updated = update(item);
      if (updated === item) return items;
      const next = items.slice();
      next[i] = updated;
      return recordTransition(items, next, i, keepMeta ? "subagent" : false);
    }
    const nested = updateSubagentDeep(item.items, subId, update, keepMeta);
    if (nested !== undefined) {
      if (nested === item.items) return items;
      const next = items.slice();
      next[i] = { ...item, items: nested };
      return recordTransition(items, next, i, keepMeta ? "subagent" : false);
    }
  }
  return undefined;
}

/**
 * Stamp the just-finished turn's end time, and how it ended, onto the prompt
 * that started it. A prompt seeded from the transcript never ran here, so an
 * error while idle leaves it alone; a retried prompt drops its old outcome.
 */
function endTurn(items: TimelineItem[], endedAt: number, outcome?: TurnOutcome): TimelineItem[] {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (item === undefined || item.kind !== "user") continue;
    if (item.turnEndedAt !== undefined || item.at === undefined) return items;
    const { turnOutcome: _prior, ...rest } = item;
    const next = [...items];
    next[i] = { ...rest, turnEndedAt: endedAt, ...(outcome !== undefined ? { turnOutcome: outcome } : {}) };
    return next;
  }
  return items;
}

/**
 * The agent took up work nobody prompted (a background agent reported back
 * while it was idle): the last prompt's work goes on, and ends with that turn.
 */
export function reopenTurn(items: TimelineItem[]): TimelineItem[] {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (item === undefined || item.kind !== "user") continue;
    if (item.turnEndedAt === undefined || item.at === undefined) return items;
    const { turnEndedAt: _ended, turnOutcome: _outcome, ...rest } = item;
    return items.with(i, rest);
  }
  return items;
}

/** Why a turn that hit a limit stopped, in Claude's words where it gave them. */
function limitMessage(raw: unknown): string {
  const record = raw !== null && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const reason = `${String(record["terminal_reason"] ?? "")} ${String(record["subtype"] ?? "")}`;
  if (/max_turns/.test(reason)) return "Stopped: the agent hit its turn limit.";
  if (/budget/.test(reason)) return "Stopped: the agent ran out of budget.";
  if (/prompt_too_long|blocking_limit/.test(reason)) return "Stopped: the context is full.";
  return "Stopped: the agent hit a limit before finishing.";
}

/**
 * The event stream stopped mid-turn (the connection dropped, the agent
 * died): nothing more will arrive for what is open, so stop it animating.
 * The turn's end time is left unknown rather than guessed.
 */
export function settleTimeline(items: TimelineItem[], at = Date.now()): TimelineItem[] {
  return closeStreams(items, at);
}

/**
 * End of turn: close streaming bubbles and settle still-running tools and
 * subagents, all the way down. A background subagent keeps running: it
 * reports back on its own, after the turn that started it, unless the whole
 * session is over (`background`); it is marked so its card follows the reply.
 */
function closeStreams(
  items: TimelineItem[],
  endedAt: number,
  options: { background?: boolean } = {},
): TimelineItem[] {
  let out: TimelineItem[] | undefined;
  let firstChanged = -1;
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!;
    let next: TimelineItem = item;
    if ((item.kind === "assistant" || item.kind === "reasoning") && (item.streaming || item.partial)) {
      const { partial: _done, ...rest } = item;
      next = { ...rest, streaming: false };
    } else if (item.kind === "tool" && item.status === "running") {
      next = { ...item, status: "canceled" as const };
    } else if (
      item.kind === "subagent" &&
      (options.background === true || !(item.background === true && item.status === "running"))
    ) {
      const settled = closeStreams(item.items, endedAt, options);
      next =
        item.status === "running"
          ? { ...item, status: "canceled" as const, endedAt, items: settled }
          : settled === item.items
            ? item
            : { ...item, items: settled };
    } else if (item.kind === "subagent" && item.outlivedTurn !== true) {
      next = { ...item, outlivedTurn: true };
    }
    if (next !== item) {
      if (out === undefined) {
        out = items.slice();
        firstChanged = i;
      }
      out[i] = next;
    }
  }
  return out !== undefined ? recordTransition(items, out, firstChanged, false) : items;
}

/**
 * Settle a turn whose end never arrived, e.g. one that kept running on a
 * server the session is no longer attached to.
 */
export function settleTurn(items: TimelineItem[], at: number): TimelineItem[] {
  return endTurn(closeStreams(items, at), at);
}

/**
 * A patch can start before it knows what it touches (Codex streams a
 * fileChange's changes after the item starts); the settled item has them.
 */
function settledChanges(item: Extract<TimelineItem, { kind: "tool" }>, result: unknown): { input?: unknown } {
  if (item.toolKind !== "file_edit" || item.input === null || typeof item.input !== "object") return {};
  if (result === null || typeof result !== "object") return {};
  const changes = (result as Record<string, unknown>)["changes"];
  if (!Array.isArray(changes) || changes.length === 0) return {};
  return { input: { ...(item.input as Record<string, unknown>), changes } };
}

/**
 * One failure, one row: providers can report the same error twice (as the
 * session's and as the turn's), so a repeat updates the row it repeats. Only
 * the same turn's, or a session error's from outside any turn: a retried turn
 * that fails the same way gets its own row, or Retry would look dead.
 */
function addError(
  items: TimelineItem[],
  { message, code }: ErrorInfo,
  retryable: boolean,
  turnId: string | undefined,
): TimelineItem[] {
  const last = items[items.length - 1];
  if (
    last?.kind === "notice" &&
    last.level === "error" &&
    last.message === message &&
    (last.turnId === turnId || (last.turnId === undefined && last.retryable !== true))
  ) {
    const merged = {
      ...last,
      ...(retryable ? { retryable: true } : {}),
      ...(turnId !== undefined ? { turnId } : {}),
      ...(code !== undefined ? { code } : {}),
    };
    return [...items.slice(0, -1), merged];
  }
  return [
    ...items,
    {
      kind: "notice",
      id: nextId(),
      level: "error",
      message,
      ...(retryable ? { retryable: true } : {}),
      ...(turnId !== undefined ? { turnId } : {}),
      ...(code !== undefined ? { code } : {}),
    },
  ];
}

type PermissionItem = Extract<TimelineItem, { kind: "permission" }>;

/** Replace the plain-text fallback, including any streamed copy, with one question card. */
export function addCodexQuestions(items: TimelineItem[], request: PermissionRequest): TimelineItem[] {
  if (items.some((item) => item.kind === "permission" && item.request.id === request.id)) return items;
  const card: PermissionItem = { kind: "permission", id: nextId(), replyViaPrompt: true, request };
  return updateStreaming(items, "assistant", () => card) ?? appendItem(items, card, false);
}

/** Codex's desktop reply format associates each answer with its question, even after more work. */
export function codexQuestionReply(request: PermissionRequest, answers: Record<string, string[]> | undefined) {
  const replies = (request.questions ?? []).map(({ id, question }) => {
    const answer = answers?.[id]?.[0];
    if (!answer?.trim()) throw new Error("Answer every question before sending.");
    return { question, answer };
  });
  return {
    text: `<send_user_message_question_reply>\n${JSON.stringify(replies)}\n</send_user_message_question_reply>`,
    shown: replies.map(({ answer }) => answer).join("\n"),
    attachments: [],
  };
}

/** Stands in for a secret answer: the timeline is saved to disk and copied into forks. */
export const SECRET_ANSWER = "••••••";

/**
 * Settle the newest open card for a request. Ids can repeat (Codex restarts
 * them with each process), so a card that was already answered never flips.
 * With `inFlight`, only the card an answer is already on its way for, so a
 * late reply can't settle a newer card that reuses the id.
 */
export function resolvePermission(
  items: TimelineItem[],
  requestId: string,
  update: Partial<Pick<PermissionItem, "resolved" | "scope" | "answers" | "responding" | "expired">>,
  inFlight = false,
): TimelineItem[] {
  return (
    updateLast(
      items,
      "permission",
      (item) =>
        item.request.id === requestId &&
        item.resolved === undefined &&
        (!inFlight || item.responding === true),
      (item) => {
        const { responding: _settled, ...rest } = item;
        const answers = update.answers !== undefined ? maskSecrets(item, update.answers) : undefined;
        return { ...rest, ...update, ...(answers !== undefined ? { answers } : {}) };
      },
    ) ?? items
  );
}

function maskSecrets(item: PermissionItem, answers: Record<string, string[]>): Record<string, string[]> {
  const masked = { ...answers };
  for (const question of item.request.questions ?? []) {
    if (question.secret === true && masked[question.id] !== undefined) masked[question.id] = [SECRET_ANSWER];
  }
  return masked;
}

/** Successful turns can leave non-blocking questions open for a follow-up. */
export function expirePermissions(items: TimelineItem[], keepAsync = false): TimelineItem[] {
  if (!items.some((item) => item.kind === "permission" && item.resolved === undefined)) return items;
  return items.map((item) => {
    if (item.kind !== "permission" || item.resolved !== undefined || (keepAsync && item.replyViaPrompt)) return item;
    const { responding: _settled, ...rest } = item;
    return { ...rest, resolved: "deny", expired: true };
  });
}

/**
 * Cached O(1) metadata derived from an immutable timeline array and propagated
 * across streaming delta transitions so App, Sidebar, DetailsButton, and
 * ChatView never rescan long timelines on every frame.
 */
export interface TimelineMeta {
  readonly pendingPermission: PermissionItem | undefined;
  readonly openPermissionIds: readonly string[];
  readonly runningSubagents: number;
  readonly hasSubagents: boolean;
  /** Bumped only when a subagent item is added or updated (not on top-level streaming deltas). */
  readonly subagentVersion: number;
  readonly lastTurnEnd: "done" | "failed" | "stopped";
  readonly promptHistory: readonly string[];
  readonly latestChangesId: string | undefined;
  readonly restorableUserIds: ReadonlySet<string>;
}

const EMPTY_STRINGS: readonly string[] = [];
const EMPTY_STRING_SET: ReadonlySet<string> = new Set();
const metaCache = new WeakMap<readonly TimelineItem[], TimelineMeta>();
const diffHintCache = new WeakMap<readonly TimelineItem[], { prev: readonly TimelineItem[]; diffIndex: number }>();
let nextSubagentVersion = 1;

/** A run of agents counts as the ones at work in it, and as itself while there are none. */
function countRunning(item: SubagentItem): number {
  const inside = countRunningSubagentsDeep(item.items);
  const own = item.status === "running" && !(item.workflow !== undefined && inside > 0);
  return inside + (own ? 1 : 0);
}

function countRunningSubagentsDeep(items: readonly TimelineItem[]): number {
  let count = 0;
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!;
    if (item.kind === "subagent") {
      count += countRunning(item);
    }
  }
  return count;
}

function recordTransition(
  prev: readonly TimelineItem[],
  next: TimelineItem[],
  diffIndex: number,
  keepMeta: boolean | "subagent",
): TimelineItem[] {
  if (next === prev) return next;
  diffHintCache.set(next, { prev, diffIndex });
  if (keepMeta === true) {
    const prevMeta = metaCache.get(prev);
    if (prevMeta !== undefined) metaCache.set(next, prevMeta);
  } else if (keepMeta === "subagent") {
    const prevMeta = metaCache.get(prev);
    if (prevMeta !== undefined) {
      nextSubagentVersion += 1;
      metaCache.set(next, { ...prevMeta, subagentVersion: nextSubagentVersion });
    }
  }
  return next;
}

/**
 * Returns the first index at which `next` may differ from `prev` in O(1) when
 * `next` was produced by a recent chain of timeline transitions from `prev`,
 * or `undefined` to fall back to a full prefix comparison.
 */
export function getTimelineDiffIndex(
  next: readonly TimelineItem[],
  prev: readonly TimelineItem[],
): number | undefined {
  if (next === prev) return next.length;
  let cur: readonly TimelineItem[] = next;
  let minDiff = Infinity;
  for (let hops = 0; hops < 12; hops += 1) {
    const hint = diffHintCache.get(cur);
    if (hint === undefined) return undefined;
    if (hint.diffIndex < minDiff) minDiff = hint.diffIndex;
    if (hint.prev === prev) return minDiff;
    cur = hint.prev;
  }
  return undefined;
}

export function getTimelineMeta(items: readonly TimelineItem[]): TimelineMeta {
  const cached = metaCache.get(items);
  if (cached !== undefined) return cached;

  let pending: PermissionItem | undefined;
  let openIds: string[] | undefined;
  let runningSubagents = 0;
  let hasSubagents = false;
  let lastTurnEnd: "done" | "failed" | "stopped" = "done";
  let prompts: string[] | undefined;
  let latestChangesId: string | undefined;
  let hasRestorableChanges = false;

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!;
    switch (item.kind) {
      case "permission":
        if (item.resolved === undefined) {
          pending = item;
          (openIds ??= []).push(item.request.id);
        }
        break;
      case "subagent":
        hasSubagents = true;
        runningSubagents += countRunning(item);
        break;
      case "user":
        if (item.text.trim() !== "") {
          prompts ??= [];
          if (prompts[prompts.length - 1] !== item.text) prompts.push(item.text);
        }
        if (item.turnEndedAt !== undefined) {
          lastTurnEnd = item.turnOutcome === "failed" ? "failed" : item.turnOutcome !== undefined ? "stopped" : "done";
        }
        break;
      case "steer":
        if (item.text.trim() !== "") {
          prompts ??= [];
          if (prompts[prompts.length - 1] !== item.text) prompts.push(item.text);
        }
        break;
      case "changes":
        latestChangesId = item.id;
        if (item.restorable && item.reverted !== true) hasRestorableChanges = true;
        break;
      default:
        break;
    }
  }

  let restorableUserIds: ReadonlySet<string> = EMPTY_STRING_SET;
  if (hasRestorableChanges) {
    const canRewind = new Set<string>();
    let laterRestorable = false;
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const item = items[i]!;
      if (item.kind === "changes") {
        if (item.restorable && item.reverted !== true) laterRestorable = true;
      } else if (item.kind === "user" && laterRestorable) {
        canRewind.add(item.id);
      }
    }
    restorableUserIds = canRewind;
  }

  nextSubagentVersion += 1;
  const meta: TimelineMeta = {
    pendingPermission: pending,
    openPermissionIds: openIds ?? EMPTY_STRINGS,
    runningSubagents,
    hasSubagents,
    subagentVersion: nextSubagentVersion,
    lastTurnEnd,
    promptHistory: prompts ?? EMPTY_STRINGS,
    latestChangesId,
    restorableUserIds,
  };
  metaCache.set(items, meta);
  return meta;
}

/** The newest card still waiting on the user, if any. */
export function pendingPermission(items: TimelineItem[]): PermissionItem | undefined {
  return getTimelineMeta(items).pendingPermission;
}

/**
 * Merge consecutive streaming delta events (`message.delta`, `reasoning.delta`,
 * `tool.output`) targeting the same turn/subagent/tool so folding a burst of
 * tokens clones the timeline array once instead of once per token.
 */
export function coalesceAgentEvents(events: readonly AgentEvent[]): AgentEvent[] {
  if (events.length <= 1) return events as AgentEvent[];
  const out: AgentEvent[] = [];
  for (let i = 0; i < events.length; i += 1) {
    const event = events[i]!;
    if (event.type === "message.delta" || event.type === "reasoning.delta") {
      let j = i + 1;
      while (j < events.length) {
        const next = events[j]!;
        if (next.type !== event.type || next.subagentId !== event.subagentId || next.turnId !== event.turnId) break;
        j += 1;
      }
      if (j === i + 1) {
        out.push(event);
      } else {
        let merged = event.text;
        for (let k = i + 1; k < j; k += 1) merged += (events[k] as typeof event).text;
        out.push({ ...event, text: merged });
        i = j - 1;
      }
    } else if (event.type === "tool.output") {
      let j = i + 1;
      while (j < events.length) {
        const next = events[j]!;
        if (
          next.type !== "tool.output" ||
          next.toolId !== event.toolId ||
          next.subagentId !== event.subagentId ||
          next.turnId !== event.turnId
        ) {
          break;
        }
        j += 1;
      }
      if (j === i + 1) {
        out.push(event);
      } else {
        let merged = event.chunk;
        for (let k = i + 1; k < j; k += 1) merged += (events[k] as typeof event).chunk;
        out.push({ ...event, chunk: merged });
        i = j - 1;
      }
    } else {
      out.push(event);
    }
  }
  return out;
}

/** Fold a batch of normalized events into the timeline, coalescing consecutive deltas first. */
export function applyEvents(items: TimelineItem[], events: readonly AgentEvent[]): TimelineItem[] {
  if (events.length === 0) return items;
  if (events.length === 1) return applyEvent(items, events[0]!);
  const coalesced = coalesceAgentEvents(events);
  let next = items;
  for (const event of coalesced) next = applyEvent(next, event);
  return next;
}

const META_INVARIANT_EVENTS = new Set<AgentEvent["type"]>([
  "message.delta",
  "message.completed",
  "reasoning.delta",
  "reasoning.completed",
  "tool.started",
  "tool.output",
  "tool.completed",
  "checklist.updated",
  "notice",
]);

function appendItem(items: TimelineItem[], item: TimelineItem, keepMeta: boolean): TimelineItem[] {
  const next = items.slice();
  next.push(item);
  return recordTransition(items, next, items.length, keepMeta);
}

/** What an event says about an agent, for its card. */
function subagentFields(info: SubagentInfo): Partial<SubagentItem> {
  return {
    ...(info.name !== undefined ? { name: info.name } : {}),
    ...(info.task !== undefined ? { task: info.task } : {}),
    ...(info.background === true ? { background: true } : {}),
    ...(info.kind !== undefined ? { agentKind: info.kind } : {}),
    ...(info.workflow !== undefined ? { workflow: info.workflow } : {}),
    ...(info.phase !== undefined ? { phase: info.phase } : {}),
    ...(info.model !== undefined ? { model: info.model } : {}),
  };
}

/** An agent that is at `state` from `at` on. One that had ended is at work again, its time going on from where it stopped. */
function withState(item: SubagentItem, state: SubagentState | undefined, at: number): SubagentItem {
  if (state === undefined) return item;
  if (item.status !== "running") {
    if (state !== "running") return item;
    const { endedAt, outlivedTurn: _outlived, state: _state, ...rest } = item;
    return { ...rest, status: "running", startedAt: at - Math.max(0, (endedAt ?? at) - item.startedAt) };
  }
  if (state !== "running") return item.state === state ? item : { ...item, state };
  if (item.state === undefined) return item;
  const { state: before, ...rest } = item;
  return before === "queued" ? { ...rest, startedAt: at } : rest;
}

/**
 * Fold one normalized klein-kit event into the timeline. `nested` is set
 * while folding into a subagent's own timeline.
 */
export function applyEvent(items: TimelineItem[], event: AgentEvent, nested = false): TimelineItem[] {
  // An event scoped to a subagent folds into that card's own timeline. When
  // the card is missing (e.g. the session was resumed mid-run), fall through
  // and treat the event as top-level rather than dropping it.
  if (event.subagentId !== undefined) {
    const { subagentId, ...rest } = event;
    const scoped = rest as AgentEvent;
    if (scoped.type === "workflow.message") {
      const { author, text, at, brief } = scoped;
      const post: WorkflowPost = { author, text, at, ...(brief === true ? { brief } : {}) };
      return updateSubagentDeep(items, subagentId, (item) => ({ ...item, posts: [...(item.posts ?? []), post].slice(-MAX_POSTS) }), true) ?? items;
    }
    const keepMeta = META_INVARIANT_EVENTS.has(scoped.type);
    return (
      updateSubagentDeep(
        items,
        subagentId,
        (item) => {
          const nestedItems = applyEvent(item.items, scoped, true);
          return nestedItems === item.items ? item : { ...item, items: nestedItems };
        },
        keepMeta,
      ) ?? applyEvent(items, scoped)
    );
  }
  switch (event.type) {
    case "message.delta": {
      const appended = updateStreaming(items, "assistant", (item) =>
        event.text === "" ? item : { ...item, text: item.text + event.text });
      return (
        appended ?? appendItem(items, { kind: "assistant", id: nextId(), text: event.text, streaming: true }, true)
      );
    }
    case "message.completed":
      return completeStream(items, "assistant", event.text);
    case "reasoning.delta": {
      const appended = updateStreaming(items, "reasoning", (item) =>
        event.text === "" ? item : { ...item, text: item.text + event.text });
      return (
        appended ?? appendItem(items, { kind: "reasoning", id: nextId(), text: event.text, streaming: true }, true)
      );
    }
    case "reasoning.completed":
      return completeStream(items, "reasoning", event.text);
    case "tool.started":
      // A subagent's checklist isn't shown anywhere else, so only the top level hides these.
      if (!nested && isChecklistTool(event.tool.name)) return items;
      return appendItem(
        items,
        {
          kind: "tool",
          id: nextId(),
          toolId: event.tool.id,
          name: event.tool.name,
          toolKind: event.tool.kind,
          ...(event.tool.title !== undefined ? { title: event.tool.title } : {}),
          input: event.tool.input,
          output: "",
          status: "running",
        },
        true,
      );
    case "tool.output":
      return (
        updateLast(
          items,
          "tool",
          (item) => item.toolId === event.toolId,
          (item) => (event.chunk === "" ? item : { ...item, output: item.output + event.chunk }),
          true,
        ) ?? items
      );
    case "tool.completed":
      return (
        updateLast(
          items,
          "tool",
          (item) => item.toolId === event.toolId,
          (item) => ({ ...item, status: event.outcome, ...settledChanges(item, event.result) }),
          true,
        ) ?? items
      );
    case "subagent.started": {
      // Providers can announce the same subagent twice (Claude: the Agent tool
      // call, then task_started); merge into the existing card instead of
      // creating a duplicate. When the subagent is a tool call under the same
      // id, the card stands in for that call's row.
      const rest = items.filter((item) => !(item.kind === "tool" && item.toolId === event.subagent.id));
      return (
        updateSubagentDeep(rest, event.subagent.id, (item) => ({
          // Announced again after it ended: a resumed session's swarm went on.
          ...withState(item, item.endedAt !== undefined && event.timestamp > item.endedAt ? event.state ?? "running" : event.state, event.timestamp),
          ...subagentFields(event.subagent),
        })) ?? [
          ...rest,
          {
            kind: "subagent",
            id: nextId(),
            subId: event.subagent.id,
            native: event.subagent.native,
            ...subagentFields(event.subagent),
            ...(event.state !== undefined && event.state !== "running" ? { state: event.state } : {}),
            status: "running",
            startedAt: event.timestamp,
            items: [],
          },
        ]
      );
    }
    case "subagent.updated":
      // One whose card is gone has nowhere to say it: its report still comes.
      return updateSubagentDeep(items, event.subagent.id, (item) => ({
        ...withState(item, event.state, event.timestamp),
        ...subagentFields(event.subagent),
        ...(event.usage !== undefined ? { usage: { ...item.usage, ...event.usage } } : {}),
      })) ?? items;
    case "subagent.completed":
      // A background agent can report back after a reload lost its card; the
      // report still belongs in the chat.
      return (
        updateSubagentDeep(items, event.subagent.id, ({ state: _over, ...item }) => ({
          ...item,
          status: event.outcome,
          endedAt: event.timestamp,
          ...(event.summary !== undefined ? { summary: event.summary } : {}),
        })) ?? [
          ...items,
          {
            kind: "subagent",
            id: nextId(),
            subId: event.subagent.id,
            native: event.subagent.native,
            ...subagentFields(event.subagent),
            status: event.outcome,
            startedAt: event.timestamp,
            endedAt: event.timestamp,
            items: [],
            ...(event.summary !== undefined ? { summary: event.summary } : {}),
          },
        ]
      );
    case "checklist.updated": {
      // Update this turn's plan; an earlier turn's stays as it was.
      const steps = event.items.map((item) => ({ text: item.text, status: item.status }));
      for (let i = items.length - 1; i >= 0; i -= 1) {
        const item = items[i];
        if (item === undefined || item.kind === "user") break;
        if (item.kind === "plan") {
          const next = items.slice();
          next[i] = { ...item, steps };
          return recordTransition(items, next, i, true);
        }
      }
      return appendItem(items, { kind: "plan", id: nextId(), steps }, true);
    }
    case "permission.requested":
      // A reattach re-announces requests still pending; the card may be here
      // already. Only an open one: a restarted agent reuses settled ids.
      if (getTimelineMeta(items).openPermissionIds.includes(event.request.id)) {
        return items;
      }
      return appendItem(items, { kind: "permission", id: nextId(), request: event.request }, false);
    case "permission.resolved":
      // Withdrawn by the agent before anyone answered, like a card its turn left behind.
      if (event.behavior === "canceled") {
        return resolvePermission(items, event.requestId, { resolved: "deny", expired: true });
      }
      return resolvePermission(items, event.requestId, {
        resolved: event.behavior,
        ...(event.scope !== undefined ? { scope: event.scope } : {}),
        ...(event.answers !== undefined ? { answers: event.answers } : {}),
      });
    case "turn.completed": {
      const { stopReason } = event.result;
      const outcome = stopReason === "interrupted" || stopReason === "limit" ? stopReason : undefined;
      const ended = endTurn(closeStreams(expirePermissions(items, stopReason === "completed"), event.timestamp), event.timestamp, outcome);
      // Cut short by a limit, the reply can read like a finished one.
      if (stopReason !== "limit") return ended;
      return [
        ...ended,
        {
          kind: "notice",
          id: nextId(),
          level: "warning",
          message: event.result.stopDetail ?? limitMessage(event.result.raw),
          // Only where going on can help: not into a full context or a spent budget.
          ...(event.result.stopContinuable === true ? { continuable: true } : {}),
        },
      ];
    }
    case "turn.failed":
      // A queued prompt that was cancelled never ran, and a detached turn is
      // still running on its server; either way the running turn is untouched.
      if (event.error.code === "QUEUE_CANCELED" || event.error.code === DETACHED) return items;
      return addError(
        endTurn(closeStreams(expirePermissions(items), event.timestamp), event.timestamp, "failed"),
        event.error,
        true,
        event.turnId,
      );
    case "session.ended":
      // Background agents die with the session that ran them.
      return closeStreams(expirePermissions(items), event.timestamp, { background: true });
    case "session.error":
      // The ended bar says the session is gone and offers a new one; the raw error adds only its id.
      if (sessionGone(event.error.message)) return endTurn(closeStreams(items, event.timestamp), event.timestamp);
      // Cards stay open: a session error can leave the agent still waiting on
      // one. Its turn's end, or the session's, settles them.
      return addError(
        endTurn(closeStreams(items, event.timestamp), event.timestamp, "failed"),
        event.error,
        false,
        event.turnId,
      );
    case "notice": {
      const notice: TimelineItem = {
        kind: "notice",
        id: nextId(),
        level: event.level,
        message: event.message,
        ...(event.key !== undefined ? { key: event.key } : {}),
        ...(event.mcp !== undefined ? { mcp: event.mcp.server } : {}),
        ...(event.accountSwitch !== undefined ? { accountSwitch: { ...event.accountSwitch, provider: event.provider } } : {}),
      };
      // Only within this turn: an older turn's status stays where it was.
      for (let i = items.length - 1; i >= 0 && event.key !== undefined; i -= 1) {
        const item = items[i];
        if (item?.kind === "user") break;
        if (item?.kind === "notice" && item.key === event.key) {
          const next = items.slice();
          next[i] = { ...notice, id: item.id };
          return recordTransition(items, next, i, true);
        }
      }
      return appendItem(items, notice, true);
    }
    default:
      return items;
  }
}
