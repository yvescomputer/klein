import { useSyncExternalStore } from "react";

/** Chats whose next finish should be told, asked for one at a time from their menu. */
export const WATCH_KEY = "klein.chats.watched.v1";

let watched: ReadonlySet<string> | undefined;
const listeners = new Set<() => void>();

export function watchedChats(): ReadonlySet<string> {
  if (watched !== undefined) return watched;
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(WATCH_KEY) ?? "[]");
    watched = new Set(Array.isArray(saved) ? saved.filter((id): id is string => typeof id === "string") : []);
  } catch {
    watched = new Set();
  }
  return watched;
}

export function watchChat(chatId: string, on: boolean): void {
  if (watchedChats().has(chatId) === on) return;
  const next = new Set(watchedChats());
  if (on) next.add(chatId);
  else next.delete(chatId);
  watched = next;
  try { localStorage.setItem(WATCH_KEY, JSON.stringify([...next])); } catch { /* Kept in memory. */ }
  for (const listener of listeners) listener();
}

export function useWatchedChats(): ReadonlySet<string> {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, watchedChats);
}
