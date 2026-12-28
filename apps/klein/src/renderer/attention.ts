import type { PermissionRequest } from "@klein-kit/core";
import type { NotifyKind, PendingApproval } from "../shared/ipc.js";
import type { Tab } from "./state.js";
import { getTimelineMeta, pendingPermission } from "./timeline.js";
import { pendingApprovalIds, pendingApprovals } from "./workflow-state.js";

const EXCERPT_LENGTH = 140;

/**
 * A reply as notification text: Markdown reduced to its words (notification
 * servers show `**` and backticks literally), cut at a word boundary without
 * splitting an emoji.
 */
export function notificationExcerpt(text: string, limit = EXCERPT_LENGTH): string {
  const plain = text
    .replace(/^\s*(```|~~~).*$/gm, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)/gm, "")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(^|[^\w*])[*_]([^*_\s][^*_]*?)[*_](?=$|[^\w*])/g, "$1$2")
    .replace(/`+([^`]*)`+/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  const characters = Array.from(plain);
  if (characters.length <= limit) return plain;
  const cut = characters.slice(0, limit).join("");
  const space = cut.lastIndexOf(" ");
  const words = space > limit / 2 ? cut.slice(0, space) : cut;
  return `${words.replace(/[\s.,;:!?…-]+$/, "")}…`;
}

/**
 * The chat is blocked on the user: a turn is running and an approval or
 * question is open. Gated on `running` because a turn that fails while a card
 * is open leaves it unanswered in the timeline.
 */
export function awaitingApproval(tab: Tab): boolean {
  if (!tab.running) return false;
  if (tab.workflow !== undefined) return pendingApprovals(tab.workflow) > 0;
  return pendingPermission(tab.items) !== undefined;
}

/** The chat is stopped on a question only the user can answer. */
export function awaitingAnswer(tab: Tab): boolean {
  if (tab.workflow !== undefined) return tab.workflow.phase === "running" && pendingApprovals(tab.workflow) > 0;
  return tab.running && getTimelineMeta(tab.items).pendingPermission !== undefined;
}

/**
 * Whether any tab shows a question the user can still answer: a chat's open
 * permission card (as PermissionCard draws it, cold tabs and Klein Computer's
 * prompts included) or a workflow step's approval. Custom UI stands aside then.
 */
export function askingUser(tabs: readonly Tab[]): boolean {
  return tabs.some((tab) =>
    tab.workflow !== undefined
      ? pendingApprovals(tab.workflow) > 0
      : getTimelineMeta(tab.items).pendingPermission !== undefined,
  );
}

/** Every approval the chats and workflows are still waiting on. */
export function openApprovals(tabs: readonly Tab[]): PendingApproval[] {
  const approvals: PendingApproval[] = [];
  for (const tab of tabs) {
    const owner = tab.workflow !== undefined ? tab.workflow.runId : tab.sessionId;
    if (owner === undefined || !awaitingAnswer(tab)) continue;
    for (const requestId of openRequestIds(tab)) approvals.push({ owner, requestId });
  }
  return approvals;
}

/** The ids of the requests a chat (or each step of its workflow) has left unanswered. */
export function openRequestIds(tab: Tab): string[] {
  if (tab.workflow !== undefined) return pendingApprovalIds(tab.workflow);
  const ids = getTimelineMeta(tab.items).openPermissionIds;
  return ids.length === 0 ? [] : [...ids];
}

/**
 * The window title window managers, switchers and bars show: the chat in
 * front, marked when any chat is waiting on an approval.
 */
export function windowTitle(tabs: readonly Tab[], active: Tab | undefined): string {
  const base = active !== undefined ? `${active.title} — Klein` : "Klein";
  return tabs.some(awaitingAnswer) ? `● ${base}` : base;
}

/**
 * Why a chat needs the user, if it does: blocked on an approval or a
 * question, or done (or failed, or stopped short) with a reply nobody has
 * looked at yet.
 */
export type Attention = "approval" | "question" | "done" | "failed" | "stopped";

/** The badge's word for each state, the same in the strip, the sidebar and the palette. */
export const ATTENTION_LABELS: Record<Attention, string> = {
  approval: "Approval",
  question: "Question",
  done: "Done",
  failed: "Failed",
  stopped: "Stopped",
};

/** What the badge says in a tooltip or to a screen reader. */
export const ATTENTION_DESCRIPTIONS: Record<Attention, string> = {
  approval: "Waiting on your approval",
  question: "Waiting on your answer",
  done: "Finished since you last looked",
  failed: "Failed since you last looked",
  stopped: "Stopped since you last looked",
};

/**
 * Whether something that happened in a background chat is worth interrupting
 * for: it needs an answer or went wrong. One that simply ended waits in the
 * sidebar, unless every finish, or this chat's, was asked for.
 */
export function interrupts(kind: NotifyKind, asked: { finished: boolean; watched: boolean }): boolean {
  if (kind === "done") return asked.finished || asked.watched;
  // Someone pressed Stop; a limit or a lost connection isn't sent as this.
  if (kind === "stopped") return asked.watched;
  return true;
}

export function attentionOf(tab: Tab): Attention | undefined {
  if (awaitingApproval(tab)) {
    // A workflow's steps ask questions too: read-only ones ask nothing else.
    return openRequest(tab)?.kind === "question" ? "question" : "approval";
  }
  // `unread` is set when a background turn ends and cleared when the tab is shown.
  if (!tab.unread || tab.running) return undefined;
  return lastTurnEnd(tab);
}

/** Long enough for any list width; the row fades what doesn't fit. */
const LINE_LENGTH = 120;

/** What a request is about, in a line: the command, the question, or what the agent calls it. */
function requestLine(request: PermissionRequest): string {
  // A command keeps its own characters: `*` and `_` aren't Markdown there.
  if (request.command) return request.command.replace(/\s+/g, " ").trim().slice(0, LINE_LENGTH);
  return notificationExcerpt(request.questions?.[0]?.question ?? request.title, LINE_LENGTH);
}

/** The first sentence of an error, without the raw reply some agents append. The chat has all of it. */
function errorLine(message: string): string | undefined {
  const text = notificationExcerpt(message, 1_000);
  const first = text.split(/(?<=[^\s.]{2}[.!?])\s|\s*[{[]"/, 1)[0]!.replace(/[\s.:]+$/, "");
  return (first || text).slice(0, LINE_LENGTH) || undefined;
}

/** The request a chat (or a step of its workflow) is stopped on. */
export function openRequest(tab: Tab): PermissionRequest | undefined {
  const items = tab.workflow !== undefined ? tab.workflow.steps.flatMap((step) => step.items) : tab.items;
  return pendingPermission(items)?.request;
}

/**
 * What a chat under Needs you is about: the command to allow, the question to
 * answer, or why it failed. Undefined when its history isn't loaded.
 */
export function attentionLine(tab: Tab, kind: Attention | undefined = attentionOf(tab)): string | undefined {
  if (kind === "approval" || kind === "question") {
    const request = openRequest(tab);
    return request && (requestLine(request) || undefined);
  }
  if (kind !== "failed") return undefined;
  if (tab.error !== undefined) return errorLine(tab.error);
  for (let i = tab.items.length - 1; i >= 0; i -= 1) {
    const item = tab.items[i]!;
    if (item.kind === "user") return undefined;
    if (item.kind === "notice" && item.level === "error") return errorLine(item.message);
  }
  return undefined;
}

/** How the last turn (or the workflow) ended, in the chat's own words: Failed, Stopped, or done. */
export function lastTurnEnd(tab: Tab): "done" | "failed" | "stopped" {
  if (tab.workflow !== undefined) {
    const status = tab.workflow.finished?.status;
    return status === "failed" ? "failed" : status === "canceled" ? "stopped" : "done";
  }
  // Its agent didn't start, so nothing said before is the news.
  if (tab.status === "error") return "failed";
  if (!tab.items.length && tab.unreadEnd) return tab.unreadEnd;
  return getTimelineMeta(tab.items).lastTurnEnd;
}

/** Answering comes first: a blocked agent is idle until the user acts, a finished one isn't. */
function rank(kind: Attention): number {
  return kind === "approval" || kind === "question" ? 0 : 1;
}

/** Blocked on an approval or a question, rather than finished unseen. */
export function isWaiting(kind: Attention): boolean {
  return rank(kind) === 0;
}

export interface AttentionEntry {
  tab: Tab;
  kind: Attention;
}

/** Every chat that needs the user, approvals and questions first, then finished ones, each in tab order. */
export function attentionQueue(tabs: readonly Tab[]): AttentionEntry[] {
  const entries: AttentionEntry[] = [];
  for (const tab of tabs) {
    const kind = attentionOf(tab);
    if (kind !== undefined) entries.push({ tab, kind });
  }
  // Array.prototype.sort is stable, so tab order holds within a rank.
  return entries.sort((a, b) => rank(a.kind) - rank(b.kind));
}

/**
 * Where a "needs you" jump landed: the chat, what it needed then, and every
 * request left waiting on the user at that moment (by chat), so the next jump
 * can tell an approval it walked past from one asked since.
 */
export interface AttentionMark {
  tabId: string;
  kind: Attention;
  asked: readonly string[];
}

const askedKey = (tab: Tab, requestId: string) => `${tab.id}/${requestId}`;

export function markJump(tabs: readonly Tab[], entry: AttentionEntry): AttentionMark {
  return {
    tabId: entry.tab.id,
    kind: entry.kind,
    asked: tabs.filter(awaitingApproval).flatMap((tab) => openRequestIds(tab).map((id) => askedKey(tab, id))),
  };
}

/**
 * The chat the "needs you" shortcut goes to from the active one: the next in
 * the queue after it, wrapping around. Showing a finished chat clears its
 * badge and drops it from the queue, so `left` — where the last jump went,
 * while the user is still there — keeps the place: from a finished chat just
 * seen, the next finished one follows rather than the queue starting over.
 * An approval or question asked since that jump still comes first. With
 * `waitingOnly`, finished chats are left out.
 */
export function nextAttention(
  tabs: readonly Tab[],
  activeId: string | undefined,
  left?: AttentionMark,
  waitingOnly = false,
): AttentionEntry | undefined {
  const queue = attentionQueue(tabs).filter((entry) => !waitingOnly || isWaiting(entry.kind));
  const others = queue.filter((entry) => entry.tab.id !== activeId);
  if (others.length === 0) return undefined;
  const order = (id: string) => tabs.findIndex((tab) => tab.id === id);
  const current = queue.find((entry) => entry.tab.id === activeId);
  const mark = current === undefined && left !== undefined && left.tabId === activeId ? left : undefined;
  const from =
    current !== undefined
      ? { rank: rank(current.kind), index: order(current.tab.id) }
      : mark !== undefined
        ? { rank: rank(mark.kind), index: order(mark.tabId) }
        : undefined;
  if (from === undefined) return others[0];
  if (mark !== undefined && from.rank > 0) {
    const fresh = others.find(
      (entry) => isWaiting(entry.kind) && openRequestIds(entry.tab).some((id) => !mark.asked.includes(askedKey(entry.tab, id))),
    );
    if (fresh !== undefined) return fresh;
  }
  const after = others.find((entry) => {
    const entryRank = rank(entry.kind);
    return entryRank > from.rank || (entryRank === from.rank && order(entry.tab.id) > from.index);
  });
  return after ?? others[0];
}
