import { getTimelineMeta, type TimelineItem } from "./timeline.js";

/** What the user sent in a chat, oldest first, with a prompt sent twice in a row kept once. */
export function promptHistory(items: readonly TimelineItem[]): readonly string[] {
  return getTimelineMeta(items).promptHistory;
}

/**
 * One step through earlier prompts, as Up and Down walk a shell's history.
 * `at` counts back from the newest prompt (0) and is null while nothing is
 * recalled; stepping down past the newest gives back the empty composer
 * recall started from. Undefined when there is nowhere further to go.
 */
export function recallStep(
  history: readonly string[],
  at: number | null,
  direction: "older" | "newer",
): { at: number | null; text: string } | undefined {
  if (direction === "older") {
    const next = at === null ? 0 : at + 1;
    const text = history[history.length - 1 - next];
    return text === undefined ? undefined : { at: next, text };
  }
  if (at === null) return undefined;
  if (at === 0) return { at: null, text: "" };
  const text = history[history.length - at];
  return text === undefined ? undefined : { at: at - 1, text };
}
