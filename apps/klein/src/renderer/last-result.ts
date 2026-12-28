import type { TimelineItem } from "./timeline.js";
import { turnResult, type TurnResult } from "./turn-result.js";

/** The two facts the chat list and the return summary tell about a chat's last turn. */
export type LastResult = Pick<TurnResult, "files" | "tests">;

const results = new WeakMap<readonly TimelineItem[], LastResult>();

/** What the last turn left behind, cached: the sidebar asks for it on every render. */
export function lastResult(items: readonly TimelineItem[]): LastResult {
  const known = results.get(items);
  if (known !== undefined) return known;
  let from = items.length - 1;
  while (from >= 0 && items[from]!.kind !== "user") from -= 1;
  const { files, tests } = turnResult(items.slice(from + 1));
  const result = { files, ...(tests !== undefined ? { tests } : {}) };
  results.set(items, result);
  return result;
}

/** The one fact a chat's row has room for: a failed test run before the number of files. */
export function resultFact(result: LastResult): { text: string; bad: boolean } | undefined {
  if (result.tests === "failed") return { text: "Tests failed", bad: true };
  return result.files > 0 ? { text: `${result.files} ${result.files === 1 ? "file" : "files"}`, bad: false } : undefined;
}
