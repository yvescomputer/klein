import type { TimelineItem } from "./timeline.js";
import type { TimelineRow } from "./workgroups.js";
import { testOutcome } from "../shared/checks.js";

/** What a finished turn left behind, read from its recorded work rather than its reply. */
export interface TurnResult {
  files: number;
  /** The last test run; "edited" passed, but files changed after it. */
  tests?: "passed" | "failed" | "run" | "edited";
}

const TEST_LABELS: Record<NonNullable<TurnResult["tests"]>, string> = {
  passed: "tests passed",
  failed: "tests failed",
  run: "tests run",
  edited: "edited since tests passed",
};

function commandOf(input: unknown): string | undefined {
  if (typeof input !== "object" || input === null) return undefined;
  const command = (input as { command?: unknown }).command;
  if (typeof command === "string") return command;
  return Array.isArray(command) && command.every((part) => typeof part === "string") ? command.join(" ") : undefined;
}

export function turnResult(rows: Iterable<TimelineItem | TimelineRow>): TurnResult {
  const result: TurnResult = { files: 0 };
  const visit = (row: TimelineItem | TimelineRow) => {
    if (row.kind === "group") return row.entries.forEach(visit);
    if (row.kind === "changes") {
      if (row.reverted !== true) result.files = row.files.length + (row.more ?? 0);
      return;
    }
    if (row.kind !== "tool") return;
    if (row.toolKind === "file_edit") {
      if (row.status === "success" && result.tests === "passed") result.tests = "edited";
      return;
    }
    if (row.toolKind !== "shell" || (row.status !== "success" && row.status !== "error")) return;
    const command = commandOf(row.input);
    // A cut command was looked at while it was whole.
    const tests = row.cut !== undefined ? row.cut.tests : command !== undefined ? testOutcome(command, row.status === "success") : undefined;
    if (tests !== undefined) result.tests = tests;
  };
  for (const row of rows) visit(row);
  return result;
}

/** "4 files · tests passed", or undefined when there's nothing to report. */
export function resultLabel(result: Pick<TurnResult, "files" | "tests">): string | undefined {
  const parts = [
    result.files > 0 ? `${result.files} ${result.files === 1 ? "file" : "files"}` : undefined,
    result.tests !== undefined ? TEST_LABELS[result.tests] : undefined,
  ].filter((part) => part !== undefined);
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

/** The one fact a chat's row has room for: a failed test run before the number of files. */
export function resultFact(result: Pick<TurnResult, "files" | "tests">): { text: string; bad: boolean } | undefined {
  if (result.tests === "failed") return { text: "Tests failed", bad: true };
  return result.files > 0 ? { text: `${result.files} ${result.files === 1 ? "file" : "files"}`, bad: false } : undefined;
}

const results = new WeakMap<readonly TimelineItem[], TurnResult>();

/** The last turn's result, cached: the sidebar asks for it on every render. */
export function lastResult(items: readonly TimelineItem[]): TurnResult {
  const known = results.get(items);
  if (known !== undefined) return known;
  let from = items.length - 1;
  while (from >= 0 && items[from]!.kind !== "user") from -= 1;
  const result = turnResult(items.slice(from + 1));
  results.set(items, result);
  return result;
}

export function lastResultLabel(items: readonly TimelineItem[]): string | undefined {
  return resultLabel(lastResult(items));
}
