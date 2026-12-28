import type { TimelineItem } from "./timeline.js";
import { changePaths, inputString, type SubagentItem, type TimelineRow, type ToolItem, type TurnBlock } from "./workgroups.js";
import { testResult, type TestCounts, type TestResult } from "../shared/checks.js";
import { revealId } from "./find-reveal.js";

/** The last test run of a turn, and where in its work it is. */
export interface TestRun {
  outcome: "passed" | "failed" | "run";
  counts?: TestCounts;
  /** Files were edited after it, so it says nothing about how they are now. */
  stale: boolean;
  /** The call that ran them. */
  itemId: string;
  /** The folds it sits behind inside the turn, outermost first. */
  chain: readonly string[];
}

/** What a finished turn left behind, read from its recorded work rather than its reply. */
export interface TurnResult {
  files: number;
  /** The last test run; "edited" passed, but files changed after it. */
  tests?: "passed" | "failed" | "run" | "edited";
  run?: TestRun;
  /** Every step was on record, so having seen no test run means something. */
  complete: boolean;
  /** Files the agents' own edits went to: what is known before the turn's changes are counted. */
  edited: number;
}

const TEST_LABELS: Record<NonNullable<TurnResult["tests"]>, string> = {
  passed: "tests passed",
  failed: "tests failed",
  run: "tests run",
  edited: "edited since tests passed",
};

/** Whether two agents were at work at the same time. */
function overlap(a: SubagentItem, b: SubagentItem): boolean {
  return a.startedAt < (b.endedAt ?? Infinity) && b.startedAt < (a.endedAt ?? Infinity);
}

const read = new WeakMap<ToolItem, TestResult | null>();

/** A call's test run, read once: a working turn asks again for every step it takes. */
function testsOf(item: ToolItem): TestResult | undefined {
  let result = read.get(item);
  if (result === undefined) read.set(item, (result = testResult(item) ?? null));
  return result ?? undefined;
}

export function turnResult(rows: Iterable<TimelineItem | TimelineRow>): TurnResult {
  return resultOf([{ rows, chain: [] }]);
}

/** The result of the turn `block` ends, with what was done before prompts were steered into it. */
export function blockResult(work: TurnBlock["work"], earlier: readonly TurnBlock[] = [], user?: TurnBlock["user"]): TurnResult {
  const fold = (by: TurnBlock["user"] | undefined) => (by ? [revealId.turn(by.id)] : []);
  return resultOf([...earlier.map((block) => ({ rows: block.work, chain: fold(block.user) })), { rows: work, chain: fold(user) }]);
}

function resultOf(blocks: readonly { rows: Iterable<TimelineItem | TimelineRow>; chain: readonly string[] }[]): TurnResult {
  let files = 0;
  let run: TestRun | undefined;
  let calls = 0;
  let elsewhere = false;
  let runner: SubagentItem | undefined;
  const edited = new Set<string>();
  /** Agents that edited files: what they did beside others has no order to go by. */
  const editors = new Set<SubagentItem>();

  const visitTool = (item: ToolItem, chain: readonly string[], agent: SubagentItem | undefined) => {
    calls += 1;
    if (item.toolKind === "file_edit") {
      if (item.status !== "success") return;
      const paths = changePaths(item);
      const path = inputString(item.input, ["path", "file_path", "notebook_path"]) ?? item.title ?? item.id;
      for (const name of paths.length > 0 ? paths : [path]) edited.add(name);
      if (agent !== undefined) editors.add(agent);
      if (run !== undefined) run = { ...run, stale: true };
      return;
    }
    if (item.toolKind !== "shell") return;
    // A cut command was looked at while it was whole.
    const tests = item.cut === undefined
      ? testsOf(item)
      : item.cut.tests !== undefined
        ? { outcome: item.cut.tests, ...(item.cut.testCounts !== undefined ? { counts: item.cut.testCounts } : {}) }
        : undefined;
    if (tests === undefined) return;
    run = { ...tests, stale: false, itemId: item.id, chain: [...chain, revealId.tool(item.id)] };
    runner = agent;
  };
  const visit = (row: TimelineItem | TimelineRow, chain: readonly string[], agent: SubagentItem | undefined) => {
    if (row.kind === "group") {
      for (const entry of row.entries) visit(entry, [...chain, revealId.group(row.id)], agent);
    } else if (row.kind === "changes") {
      if (row.reverted !== true) files = row.files.length + (row.more ?? 0);
    } else if (row.kind === "tool") {
      visitTool(row, chain, agent);
    } else if (row.kind === "subagent") {
      // A background command, a workflow and a Klein thread don't tell all they did here,
      // and a thread's edits may be in a checkout of its own.
      if (row.agentKind !== undefined || row.items.length === 0) elsewhere = true;
      if (row.agentKind === "thread") return;
      const inside = [...chain, revealId.agent(row.id)];
      // Its card folds runs of calls into groups, as groupTimeline does.
      let group: string | undefined;
      for (const item of row.items) {
        if (item.kind === "tool") group ??= revealId.group(`group-${item.id}`);
        else if (item.kind !== "reasoning") group = undefined;
        visit(item, group !== undefined ? [...inside, group] : inside, row);
      }
    }
  };
  for (const { rows, chain } of blocks) for (const row of rows) visit(row, chain, undefined);

  // An agent editing beside the tests may have done so before or after them.
  if (run?.outcome === "passed" && !run.stale) {
    const beside = [...editors].some((agent) =>
      agent !== runner && (agent.background === true || agent.status === "running" || (runner !== undefined && overlap(agent, runner))));
    if (beside) run = { ...run, stale: true };
  }
  return {
    files,
    edited: edited.size,
    complete: calls > 0 && !elsewhere,
    ...(run !== undefined ? { run, tests: run.outcome === "passed" && run.stale ? "edited" : run.outcome } : {}),
  };
}

/** "4 files · tests passed", or undefined when there's nothing to report. */
export function resultLabel(result: Pick<TurnResult, "files" | "tests">): string | undefined {
  const parts = [
    result.files > 0 ? `${result.files} ${result.files === 1 ? "file" : "files"}` : undefined,
    result.tests !== undefined ? TEST_LABELS[result.tests] : undefined,
  ].filter((part) => part !== undefined);
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

export interface TestFact {
  text: string;
  /** `good` and `bad` only for a result that still holds. */
  tone: "good" | "bad" | "stale" | "unknown";
  /** What the words rest on, for the tooltip. */
  why: string;
}

const tests = (count: number) => `${count} ${count === 1 ? "test" : "tests"}`;

/** A test run in a few words, claiming no more than it showed. */
export function testFact(run: TestRun): TestFact {
  const { outcome, counts, stale } = run;
  if (outcome === "run") {
    return { text: "Tests ran, result unclear", tone: "unknown", why: "The command didn't report whether the tests passed. Its output may say." };
  }
  const total = counts === undefined ? 0 : counts.passed + counts.failed;
  if (outcome === "failed") {
    const what = counts === undefined ? "Tests failed" : `${counts.failed} of ${tests(total)} failed`;
    return stale
      ? { text: `${what} before the last edits`, tone: "stale", why: "Files were edited after this run, and the tests weren't run again." }
      : { text: what, tone: "bad", why: "The last test run of this turn failed." };
  }
  const what = counts === undefined ? "Tests passed" : `${tests(counts.passed)} passed`;
  return stale
    ? { text: `${what} before the last edits`, tone: "stale", why: "Files were edited after, or while, these tests ran. They weren't run again." }
    : { text: what, tone: "good", why: "The last test run of this turn passed, and Klein saw no edits after it." };
}

/** The same words inside a line. */
export function testFactInline(run: TestRun): string {
  const { text } = testFact(run);
  return text.charAt(0).toLowerCase() + text.slice(1);
}

/** Text and pictures nobody would expect a test run for. */
const UNTESTED = /(?:\.(?:md|mdx|markdown|txt|rst|adoc|csv|pdf|png|jpe?g|gif|webp|avif|svg|ico|mp4|webm|docx?|xlsx?|pptx?)|(?:^|\/)(?:LICENSE|NOTICE|\.gitignore))$/i;

/** Whether changed files include any a test could have been run for. */
export function wantsTests(paths: readonly string[]): boolean {
  return paths.some((path) => !UNTESTED.test(path));
}

const labels = new WeakMap<readonly TimelineItem[], string | null>();

/** The last turn's result, cached: the sidebar asks for it on every render. */
export function lastResultLabel(items: readonly TimelineItem[]): string | undefined {
  const known = labels.get(items);
  if (known !== undefined) return known ?? undefined;
  let from = items.length - 1;
  while (from >= 0 && items[from]!.kind !== "user") from -= 1;
  const label = resultLabel(turnResult(items.slice(from + 1)));
  labels.set(items, label ?? null);
  return label;
}
