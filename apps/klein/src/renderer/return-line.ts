import { attentionLine, attentionOf, awaitingAnswer, notificationExcerpt } from "./attention.js";
import type { Return } from "./chat-visits.js";
import type { Tab } from "./state.js";
import { getTimelineMeta, type TimelineItem } from "./timeline.js";
import { lastResult } from "./last-result.js";
import { resultLabel } from "./turn-result.js";
import type { ChatChecklist, ChecklistStep } from "../shared/checklists.js";

const ENDED = { done: "Finished", failed: "Failed", stopped: "Stopped" } as const;

export interface WhereItStopped {
  asked: string;
  /** The message that asked it, to go back to. */
  askedId: string;
  /** Undefined while it waits for the user: the request over the line says so. */
  ended: string | undefined;
  /** Files the last turn changed. */
  files: number;
  next: string | undefined;
  /** The checklist step `next` names, when the agent can be told to go on with it. */
  step?: ChecklistStep;
}

function lastPrompt(items: readonly TimelineItem[]) {
  const prompt = items.findLast((item) => item.kind === "user" && item.from === undefined && item.text.trim() !== "");
  return prompt?.kind === "user" ? prompt : undefined;
}

/** Whether to say where a chat was left: after a day always, sooner only if it finished or asked something meanwhile. */
export function worthSaying(tab: Tab, back: Return): boolean {
  if (back.long || awaitingAnswer(tab)) return true;
  const last = tab.items.findLast((item) => item.kind === "user");
  return last?.kind === "user" && (last.turnEndedAt ?? 0) > back.since;
}

/** What was asked last, how it ended and what's next: all from the chat's own record. */
export function whereItStopped(tab: Tab, checklist: ChatChecklist | undefined): WhereItStopped | undefined {
  const { items } = tab;
  const prompt = lastPrompt(items);
  if (prompt === undefined) return undefined;
  const asked = { asked: notificationExcerpt(prompt.text, 90), askedId: prompt.id };
  if (awaitingAnswer(tab)) {
    const question = attentionOf(tab) === "question";
    const line = attentionLine(tab);
    return {
      ...asked,
      ended: undefined,
      files: 0,
      next: `${question ? "Answer" : "Allow or deny"}${line !== undefined ? ` “${line}”` : question ? " its question" : " its request"}`,
    };
  }
  const open = getTimelineMeta(items).pendingPermission;
  const plan = items.findLast((item) => item.kind === "plan");
  const step = checklist?.items.find((entry) => entry.status === "in_progress") ?? checklist?.items.find((entry) => entry.status === "pending");
  const text = checklist !== undefined ? step?.text
    : plan?.kind === "plan" ? plan.steps.find((entry) => entry.status !== "completed")?.text : undefined;
  const result = lastResult(items);
  return {
    ...asked,
    ended: [ENDED[getTimelineMeta(items).lastTurnEnd], resultLabel(result)].filter(Boolean).join(" · "),
    files: result.files,
    next: open !== undefined ? `Answer “${notificationExcerpt(open.request.title, 80)}”` : text !== undefined ? notificationExcerpt(text, 90) : undefined,
    ...(open === undefined && step !== undefined ? { step } : {}),
  };
}
