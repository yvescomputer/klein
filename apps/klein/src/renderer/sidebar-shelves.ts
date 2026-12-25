import type { ChatSummary } from "../shared/ipc.js";
import { attentionOf, isWaiting } from "./attention.js";
import type { Tab } from "./state.js";

export const SHELVES = ["Needs you", "Ready to review", "Pinned", "Working", "Active", "Snoozed", "Settled"] as const;
export type Shelf = typeof SHELVES[number];
export const PUT_AWAY_SHELVES = SHELVES.slice(5);

// The chat id survives closing, resuming, and restoring a window. Never put
// the transcript, project path, or a running session in sidebar storage.
export interface DeferredChat {
  at: number;
  until?: number;
  messages?: number;
  running: boolean;
  unread: boolean;
  failed?: boolean;
}

export const SHELF_KEY = "klein.sidebar.deferred.v1";

export function loadDeferred(): Map<string, DeferredChat> {
  const result = new Map<string, DeferredChat>();
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(SHELF_KEY) ?? "{}");
    if (!saved || typeof saved !== "object") return result;
    for (const [id, value] of Object.entries(saved)) {
      if (value && Number.isFinite(value.at) && (value.until === undefined || Number.isFinite(value.until))
        && (value.messages === undefined || Number.isFinite(value.messages))
        && typeof value.running === "boolean" && typeof value.unread === "boolean") result.set(id, value);
    }
  } catch { /* A window without storage can still use the sidebar. */ }
  return result;
}

export function deferChat(tab: Tab, chat: ChatSummary | undefined, until?: number): DeferredChat {
  return {
    at: Date.now(),
    ...(until !== undefined ? { until } : {}),
    ...(chat ? { messages: chat.messageCount } : {}),
    running: tab.running,
    unread: tab.unread,
    ...(attentionOf(tab) === "failed" ? { failed: true } : {}),
  };
}

/** A snooze never obscures a question, a new turn or a fresh failure.
 * A running agent may finish successfully while snoozed. */
export function shelfOf(tab: Tab, chat: ChatSummary | undefined, entry: DeferredChat | undefined, now: number): Shelf {
  const attention = attentionOf(tab);
  if (attention && isWaiting(attention)) return "Needs you";
  if (tab.pinned) return attention === "failed" ? "Needs you" : "Pinned";
  if (entry) {
    const newTurn = !entry.running && (tab.running ||
      (entry.messages !== undefined && chat !== undefined && chat.messageCount > entry.messages));
    const newResult = tab.unread && !entry.unread;
    // A failure can replace an unread success before the chat summary catches up.
    if (!newTurn && !(attention === "failed" && !entry.failed)) {
      if (entry.until !== undefined && entry.until > now) return "Snoozed";
      if (entry.until === undefined && !newResult) return "Settled";
    }
  }
  if (tab.running) return "Working";
  return attention === "failed" ? "Needs you" : attention !== undefined ? "Ready to review" : "Active";
}

/** An idle sibling shouldn't pull a running conversation out of Working.
 * A pending request or fresh failure takes priority over background work. */
export function familyShelf(parent: Tab, members: readonly Tab[], shelves: ReadonlyMap<string, Shelf>): Shelf {
  const own = shelves.get(parent.id)!;
  if (members.length === 1) return own;
  if (members.some((tab) => shelves.get(tab.id) === "Needs you")) return "Needs you";
  if (members.some((tab) => tab.pinned)) return "Pinned";
  if (members.some((tab) => shelves.get(tab.id) === "Working")) return "Working";
  // A subthread's result went to the chat that started it. Only that chat's own is the user's to read.
  if (own === "Ready to review") return own;
  if (members.some((tab) => shelves.get(tab.id) === "Active" || shelves.get(tab.id) === "Ready to review")) return "Active";
  return own;
}

export function snoozeOptions(now: number): { label: string; until: number }[] {
  const morning = new Date(now);
  morning.setHours(9, 0, 0, 0);
  const tomorrow = morning.setDate(morning.getDate() + 1);
  const nextWeek = morning.setDate(morning.getDate() + 6);
  return [
    { label: "In 1 hour", until: now + 3_600_000 },
    { label: "Tomorrow at 9 AM", until: tomorrow },
    { label: "In a week at 9 AM", until: nextWeek },
  ];
}

export function wakeLabel(until: number, now: number): string {
  const today = new Date(now);
  const wake = new Date(until);
  if (wake.toDateString() === today.toDateString()) return wake.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  today.setDate(today.getDate() + 1);
  return wake.toDateString() === today.toDateString() ? "Tomorrow" : wake.toLocaleDateString([], { weekday: "short" });
}
