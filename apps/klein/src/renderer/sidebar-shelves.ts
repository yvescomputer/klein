import type { ChatSummary } from "../shared/ipc.js";
import { attentionOf, isWaiting } from "./attention.js";
import type { Tab } from "./state.js";

export type Shelf = "Needs you" | "Ready to review" | "Pinned" | "Working" | "Active" | "Snoozed";

// The chat id survives closing, resuming, and restoring a window. Never put
// the transcript, project path, or a running session in sidebar storage.
export interface SnoozedChat {
  at: number;
  until: number;
  messages?: number;
  running: boolean;
  unread: boolean;
  failed?: boolean;
}

export const SHELF_KEY = "klein.sidebar.deferred.v1";

function savedShelves(): Record<string, SnoozedChat> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(SHELF_KEY) ?? "{}");
    return saved && typeof saved === "object" ? saved as Record<string, SnoozedChat> : {};
  } catch {
    // A window without storage can still use the sidebar.
    return {};
  }
}

export function loadSnoozed(): Map<string, SnoozedChat> {
  return new Map(Object.entries(savedShelves()).filter(([, value]) => value && Number.isFinite(value.at) && Number.isFinite(value.until)
    && (value.messages === undefined || Number.isFinite(value.messages))
    && typeof value.running === "boolean" && typeof value.unread === "boolean"));
}

/** Settled chats that wait for `takeSettled` stay beside them, and nothing is kept for a window that never snoozed. */
export function saveSnoozed(snoozed: ReadonlyMap<string, SnoozedChat>): void {
  try { if (snoozed.size === 0 && localStorage.getItem(SHELF_KEY) === null) return; } catch { return; }
  const settled = Object.entries(savedShelves()).filter(([, value]) => value && value.until === undefined);
  try { localStorage.setItem(SHELF_KEY, JSON.stringify(Object.fromEntries([...settled, ...snoozed]))); }
  catch { /* Keep changes in memory if storage is unavailable. */ }
}

const ARCHIVED_KEY = "klein.sidebar.settled-archived";

/**
 * Chats the Klein before this one listed under Settled, the latest last, to
 * archive once. It settled them by hand or by itself, which it kept here, and
 * a chat without a tab always was.
 */
export function takeSettled(chats: readonly ChatSummary[], tabs: readonly Tab[]): string[] {
  const first = localStorage.getItem(ARCHIVED_KEY) === null;
  localStorage.setItem(ARCHIVED_KEY, "1");
  // That Klein always kept something here.
  if (localStorage.getItem(SHELF_KEY) === null) return [];
  const saved = new Map(Object.entries(savedShelves()));
  const open = new Map(tabs.map((tab) => [tab.chatId, tab]));
  const at = (chat: ChatSummary) => saved.get(chat.id)?.at ?? chat.updatedAt;
  const settled = chats.filter((chat) => {
    const entry = saved.get(chat.id);
    const tab = open.get(chat.id);
    if (chat.archived || chat.pinned || tab?.running) return false;
    if (!entry) return first && !tab;
    // Come back since, for a reply nobody has read.
    const news = (tab !== undefined && attentionOf(tab) !== undefined && !entry.unread)
      || (entry.messages !== undefined && chat.messageCount > entry.messages);
    return entry.until === undefined && !news;
  }).sort((a, b) => at(a) - at(b));
  localStorage.setItem(SHELF_KEY, JSON.stringify(Object.fromEntries(loadSnoozed())));
  return settled.map((chat) => chat.id);
}

export function snoozeChat(tab: Tab, chat: ChatSummary | undefined, until: number): SnoozedChat {
  return {
    at: Date.now(),
    until,
    ...(chat ? { messages: chat.messageCount } : {}),
    running: tab.running,
    unread: tab.unread,
    ...(attentionOf(tab) === "failed" ? { failed: true } : {}),
  };
}

/** A snooze never obscures a question, a new turn or a fresh failure.
 * A running agent may finish successfully while snoozed. */
export function shelfOf(tab: Tab, chat: ChatSummary | undefined, entry: SnoozedChat | undefined, now: number): Shelf {
  const attention = attentionOf(tab);
  if (attention && isWaiting(attention)) return "Needs you";
  if (tab.pinned) return attention === "failed" ? "Needs you" : "Pinned";
  if (entry) {
    const newTurn = !entry.running && (tab.running ||
      (entry.messages !== undefined && chat !== undefined && chat.messageCount > entry.messages));
    // A failure can replace an unread success before the chat summary catches up.
    if (!newTurn && !(attention === "failed" && !entry.failed) && entry.until > now) return "Snoozed";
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

/** When a snoozed chat comes back: the time today, else the day, or the date once a weekday could be this one. */
export function wakeLabel(until: number, now: number): string {
  const today = new Date(now);
  const wake = new Date(until);
  if (wake.toDateString() === today.toDateString()) return wake.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  today.setDate(today.getDate() + 1);
  if (wake.toDateString() === today.toDateString()) return "Tomorrow";
  return wake.toLocaleDateString([], until - now < 6 * 86_400_000 ? { weekday: "short" } : { month: "short", day: "numeric" });
}

/** The same in the note after snoozing, with the time of day also for another day. */
export function wakeNote(until: number, now: number): string {
  const label = wakeLabel(until, now);
  const time = new Date(until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return `Snoozed until ${label === time ? time : `${label === "Tomorrow" ? "tomorrow" : label} at ${time}`}`;
}
