import { useEffect, useState, useSyncExternalStore } from "react";
import { attentionOf, lastTurnEnd } from "./attention.js";
import type { ChatSummary } from "../shared/ipc.js";
import type { Tab } from "./state.js";
import { lastResult, type TurnResult } from "./turn-result.js";

type LeftBehind = Pick<TurnResult, "files" | "tests">;

/**
 * When each chat was last on screen, and whether it left something to look
 * at. A chat's history loads only when it's opened, so what the sidebar needs
 * to know about a cold one is noted here while it's still loaded.
 */
export interface ChatVisit {
  seen: number;
  /**
   * Its files changed since the Changes panel last showed them. Absent: not
   * known yet. Holds back only a chat whose copy of the files is on another computer.
   */
  unreviewed?: boolean;
  /** How its last turn ended. Absent: not known yet. */
  end?: "done" | "failed" | "stopped";
  /** What that turn left behind: counts only, never its words. Absent: nothing, or not known. */
  result?: LeftBehind | undefined;
}

export const VISITS_KEY = "klein.chats.visits.v1";
const MAX_VISITS = 1_000;
const DAY = 86_400_000;
/** Away this long, a chat says where it was left. */
export const RETURN_AFTER = DAY;
/** Away this long is enough when the chat went on meanwhile. */
export const NEWS_AFTER = 3_600_000;
/** Read and left alone this long, a chat settles by itself. */
export const SETTLE_AFTER = 3 * DAY;

const TESTS: readonly unknown[] = ["passed", "failed", "run", "edited"] satisfies TurnResult["tests"][];

/** Just the two facts, from a turn or from disk. */
function leftBehind(value: Partial<LeftBehind> | undefined): LeftBehind | undefined {
  if (typeof value?.files !== "number" || !Number.isInteger(value.files) || value.files < 0) return undefined;
  return { files: value.files, ...(TESTS.includes(value.tests) ? { tests: value.tests! } : {}) };
}

type Visits = ReadonlyMap<string, ChatVisit>;
let visits: Visits | undefined;
const listeners = new Set<() => void>();

function load(): Visits {
  const result = new Map<string, ChatVisit>();
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(VISITS_KEY) ?? "{}");
    if (typeof saved !== "object" || saved === null) return result;
    for (const [id, value] of Object.entries(saved) as [string, Partial<ChatVisit> | null][]) {
      if (typeof value?.seen !== "number" || !Number.isFinite(value.seen)) continue;
      const left = leftBehind(value.result);
      result.set(id, {
        seen: value.seen,
        ...(left ? { result: left } : {}),
        ...(typeof value.unreviewed === "boolean" ? { unreviewed: value.unreviewed } : {}),
        ...(value.end === "done" || value.end === "failed" || value.end === "stopped" ? { end: value.end } : {}),
      });
    }
  } catch { /* A window without storage still works; nothing settles by itself. */ }
  return result;
}

export function chatVisits(): Visits {
  return (visits ??= load());
}

/** Forget what's in memory, as a reload would. */
export function resetVisits(): void {
  visits = undefined;
}

export function noteVisits(changes: Iterable<readonly [string, Partial<ChatVisit>]>, now = Date.now()): void {
  const current = chatVisits();
  let next: Map<string, ChatVisit> | undefined;
  for (const [id, change] of changes) {
    const before = (next ?? current).get(id);
    const after = { ...(before ?? { seen: now }), ...change };
    if (before !== undefined && before.seen === after.seen && before.unreviewed === after.unreviewed && before.end === after.end
      && before.result?.files === after.result?.files && before.result?.tests === after.result?.tests) continue;
    (next ??= new Map(current)).set(id, after);
  }
  if (next === undefined) return;
  if (next.size > MAX_VISITS) {
    next = new Map([...next].sort(([, a], [, b]) => b.seen - a.seen).slice(0, MAX_VISITS));
  }
  visits = next;
  try { localStorage.setItem(VISITS_KEY, JSON.stringify(Object.fromEntries(next))); } catch { /* Kept in memory. */ }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useVisits(): Visits {
  return useSyncExternalStore(subscribe, chatVisits);
}

/** A cold tab can be marked without starting its agent or displaying its history. */
export function markUnread(tab: Tab): Tab {
  if (tab.unread || tab.running || (!tab.chatId && !tab.workflow)) return tab;
  const end = tab.chatId && !tab.items.length ? chatVisits().get(tab.chatId)?.end : undefined;
  return { ...tab, unread: true, ...(end && end !== "done" ? { unreadEnd: end } : {}) };
}

/** What the open chats say about themselves while their history is loaded. */
export function noteTabs(tabs: readonly Tab[]): void {
  const known = chatVisits();
  noteVisits(tabs.flatMap((tab): (readonly [string, Partial<ChatVisit>])[] => {
    if (tab.chatId === undefined || tab.running) return [];
    if (tab.items.length === 0) return known.has(tab.chatId) ? [] : [[tab.chatId, {}]];
    const result = lastResult(tab.items);
    return [[tab.chatId, {
      end: lastTurnEnd(tab),
      result: result.files > 0 || result.tests !== undefined ? leftBehind(result) : undefined,
      ...(known.get(tab.chatId)?.unreviewed === undefined
        ? { unreviewed: tab.items.some((item) => item.kind === "changes" && item.reverted !== true) }
        : {}),
    }]];
  }));
}

/** The chat has files of its own (a worktree, or a copy made for it) rather than the project's folder. */
export function hasOwnCopy(tab: Tab): boolean {
  return tab.worktree !== undefined || tab.execution !== undefined;
}

/**
 * Read, finished well and left alone for days: it can leave the list without
 * being missed. Changed files don't hold it back: in the project's folder they
 * are there whichever chat is listed. Only in a chat's own copy can they be
 * forgotten with it. On this computer git says whether anything there is
 * uncommitted (use-shelves asks); elsewhere, having looked at them has to do.
 */
export function readyToSettle(tab: Tab, chat: ChatSummary | undefined, visit: ChatVisit | undefined, now: number): boolean {
  return tab.chatId !== undefined && visit !== undefined && chat !== undefined
    && tab.pinned !== true && !tab.running && tab.status !== "starting" && tab.status !== "error" && tab.lost === undefined
    && !tab.unread && attentionOf(tab) === undefined
    && visit.end === "done" && (tab.local || !hasOwnCopy(tab) || visit.unreviewed === false)
    && now - Math.max(visit.seen, chat.updatedAt) >= SETTLE_AFTER;
}

/** Coming back to a chat: when it was last on screen, and whether that alone is long enough to say so. */
export interface Return {
  chatId: string;
  since: number;
  long: boolean;
}

/**
 * Keeps the time the chat in front was last seen, and says when it is opened
 * again after an hour or more, with how long ago that was.
 */
export function useReturn(chatId: string | undefined): Return | undefined {
  const [back, setBack] = useState<Return>();
  useEffect(() => {
    if (chatId === undefined) return;
    let looking = false;
    const arrive = () => {
      looking = true;
      const since = chatVisits().get(chatId)?.seen;
      const away = since === undefined ? 0 : Date.now() - since;
      if (since !== undefined && away >= NEWS_AFTER) setBack({ chatId, since, long: away >= RETURN_AFTER });
      noteVisits([[chatId, { seen: Date.now() }]]);
    };
    const leave = () => {
      if (looking) noteVisits([[chatId, { seen: Date.now() }]]);
      looking = false;
    };
    if (document.hasFocus()) arrive();
    window.addEventListener("focus", arrive);
    window.addEventListener("blur", leave);
    window.addEventListener("pagehide", leave);
    return () => {
      leave();
      setBack(undefined);
      window.removeEventListener("focus", arrive);
      window.removeEventListener("blur", leave);
      window.removeEventListener("pagehide", leave);
    };
  }, [chatId]);
  return back?.chatId === chatId ? back : undefined;
}
