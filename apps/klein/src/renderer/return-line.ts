import { notificationExcerpt } from "./attention.js";
import { getTimelineMeta, type TimelineItem } from "./timeline.js";
import { lastResultLabel } from "./turn-result.js";
import type { ChatChecklist } from "../shared/checklists.js";

const ENDED = { done: "Finished", failed: "Failed", stopped: "Stopped" } as const;

/** What was asked last, how it ended and what's next: all from the chat's own record. */
export function whereItStopped(items: readonly TimelineItem[], checklist: ChatChecklist | undefined): {
  asked: string;
  ended: string;
  next: string | undefined;
} | undefined {
  const prompt = items.findLast((item) => item.kind === "user" && item.from === undefined && item.text.trim() !== "");
  if (prompt?.kind !== "user") return undefined;
  const open = getTimelineMeta(items).pendingPermission;
  const plan = items.findLast((item) => item.kind === "plan");
  const step = checklist !== undefined
    ? (checklist.items.find((entry) => entry.status === "in_progress") ?? checklist.items.find((entry) => entry.status === "pending"))?.text
    : plan?.kind === "plan" ? plan.steps.find((entry) => entry.status !== "completed")?.text : undefined;
  return {
    asked: notificationExcerpt(prompt.text, 90),
    ended: [ENDED[getTimelineMeta(items).lastTurnEnd], lastResultLabel(items)].filter(Boolean).join(" · "),
    next: open !== undefined ? `Answer “${notificationExcerpt(open.request.title, 80)}”` : step !== undefined ? notificationExcerpt(step, 90) : undefined,
  };
}
