/** Keep full activity for this many recent rows. Older chat messages survive indefinitely. */
export const MAX_ITEMS = 2_000;

/**
 * An interrupted turn may have thousands of tool calls and no final reply
 * in the transcript. Keep the conversation even when only part of a turn
 * fits, including the original prompt that owns any steered follow-ups.
 * Applied before IPC and again by the store for imports and older windows.
 */
export function compactTimeline<T>(items: T[]): T[] {
  const start = items.length - MAX_ITEMS;
  if (start <= 0) return items;
  return items.filter((item, index) => {
    if (index >= start) return true;
    const row = item as { kind?: string; level?: string } | null;
    return row?.kind === "user" || row?.kind === "steer" || row?.kind === "assistant" ||
      (row?.kind === "notice" && row.level === "error");
  });
}
