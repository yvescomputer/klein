import { describe, expect, it } from "vitest";
import { interrupts } from "../src/renderer/attention.js";
import { whereItStopped } from "../src/renderer/return-line.js";
import type { Tab } from "../src/renderer/state.js";
import type { TimelineItem } from "../src/renderer/timeline.js";
import { currentStep, groupTimeline, splitTurns, type TimelineRow } from "../src/renderer/workgroups.js";
import { blockResult, lastResultLabel, resultLabel, testFact, turnResult, wantsTests } from "../src/renderer/turn-result.js";
import { lighten } from "../src/shared/timeline-rows.js";

let id = 0;
const tool = (toolKind: "shell" | "file_edit", status: "success" | "error" | "running", command?: string) =>
  ({ kind: "tool", id: `${++id}`, toolId: `${id}`, name: "x", toolKind, input: { command }, output: "", status }) as TimelineItem;
const changes = (count: number, extra = {}) =>
  ({ kind: "changes", id: `${++id}`, turnId: "t", files: Array(count).fill({ path: "a" }), source: "git", restorable: true, ...extra }) as unknown as TimelineItem;
const user = (text: string, extra = {}) => ({ kind: "user", id: `${++id}`, text, at: 1, turnEndedAt: 2, ...extra }) as TimelineItem;

describe("what a running turn is doing", () => {
  const rows = (...items: unknown[]) => items as TimelineRow[];
  it("names the step in progress in one line", () => {
    expect(currentStep(rows(tool("shell", "success", "ls"), tool("shell", "running", "pnpm test\necho done")))).toBe("Running tests");
    expect(currentStep(rows({ kind: "group", id: "g", entries: [tool("shell", "running", "pnpm build")] }))).toBe("Running pnpm build");
    expect(currentStep(rows({ kind: "reasoning", id: "r", text: "", streaming: true }))).toBe("Thinking");
  });

  it("says what a command or an edit is for, not all of it", () => {
    const call = (toolKind: string, input: unknown) => ({ kind: "tool", id: "c", toolId: "c", name: "x", toolKind, input, output: "", status: "running" });
    expect(currentStep(rows(call("shell", { command: "git log --oneline -40 | cat", description: "Look at recent commits" })))).toBe("Look at recent commits");
    expect(currentStep(rows(call("shell", { command: "cd shop && pnpm lint 2>&1 | tail -5" })))).toBe("Running lint");
    expect(currentStep(rows(call("file_edit", { file_path: "src/checkout/total.ts" })))).toBe("Editing total.ts");
  });

  it("names the call still going when a later one beside it has finished", () => {
    expect(currentStep(rows({ kind: "group", id: "g", entries: [tool("shell", "running", "pnpm test"), tool("shell", "success", "ls")] }))).toBe("Running tests");
  });

  it("says nothing between steps", () => {
    expect(currentStep([])).toBeUndefined();
    expect(currentStep(rows(tool("shell", "success", "ls")))).toBeUndefined();
  });
});

describe("a finished turn's result", () => {
  it("counts files and says how the last test run went", () => {
    expect(resultLabel(turnResult([tool("shell", "error", "pnpm test"), tool("file_edit", "success"), tool("shell", "success", "pnpm test"), changes(4)])))
      .toBe("4 files · tests passed");
    expect(resultLabel(turnResult([changes(1, { more: 2 })]))).toBe("3 files");
  });

  it("doesn't let a pass cover edits made after it", () => {
    expect(resultLabel(turnResult([tool("shell", "success", "pnpm test"), tool("file_edit", "success")]))).toBe("edited since tests passed");
    expect(resultLabel(turnResult([tool("shell", "success", "pnpm test"), tool("file_edit", "error")]))).toBe("tests passed");
  });

  it("says nothing with nothing to report, and skips reverted files", () => {
    expect(resultLabel(turnResult([tool("shell", "running", "pnpm test"), changes(2, { reverted: true })]))).toBeUndefined();
  });

  it("reads only the last turn", () => {
    expect(lastResultLabel([user("a"), changes(4), user("b"), changes(1)])).toBe("1 file");
    expect(lastResultLabel([user("a"), changes(4), user("b")])).toBeUndefined();
  });
});

describe("what a test run proves", () => {
  const ran = (status: "success" | "error", output: string, input: object = { command: "pnpm test" }) =>
    ({ ...tool("shell", status), input, output }) as TimelineItem;
  const agent = (items: TimelineItem[], extra = {}) =>
    ({ kind: "subagent", id: `${++id}`, subId: `${id}`, native: true, status: "success", startedAt: 0, endedAt: 10, items, ...extra }) as TimelineItem;
  const fact = (...items: TimelineItem[]) => testFact(turnResult(items).run!);

  it("counts what the runner printed, and nothing where it printed nothing", () => {
    expect(fact(ran("success", "      Tests  14 passed (14)"))).toMatchObject({ text: "14 tests passed", tone: "good" });
    expect(fact(ran("error", "      Tests  2 failed | 12 passed (14)"))).toMatchObject({ text: "2 of 14 tests failed", tone: "bad" });
    expect(fact(ran("success", "ok"))).toMatchObject({ text: "Tests passed", tone: "good" });
  });

  it("still has the count once the long output is cut from the row", () => {
    const cut = lighten(ran("success", `${"line\n".repeat(200)}      Tests  14 passed (14)`), () => 1, () => undefined) as TimelineItem;
    expect(JSON.stringify(cut)).not.toContain("14 passed");
    expect(fact(cut).text).toBe("14 tests passed");
  });

  it("calls a run stale once files are edited after it", () => {
    const passed = ran("success", "Tests  14 passed (14)");
    expect(fact(passed, tool("file_edit", "success"))).toMatchObject({ text: "14 tests passed before the last edits", tone: "stale" });
    expect(fact(ran("error", ""), tool("file_edit", "success"))).toMatchObject({ text: "Tests failed before the last edits", tone: "stale" });
    expect(fact(passed, tool("file_edit", "success"), passed).tone).toBe("good");
  });

  it("doesn't call a run a pass when its status was lost, or it had only been started", () => {
    expect(fact(ran("success", "Tests  14 passed (14)", { command: "pnpm test | tail -5" })).tone).toBe("unknown");
    expect(fact(ran("success", "", { command: "pnpm test", run_in_background: true })).tone).toBe("unknown");
  });

  it("counts an agent's edits, and trusts no pass beside one still editing", () => {
    const edits = [tool("file_edit", "success")];
    expect(fact(agent(edits), ran("success", "")).tone).toBe("good");
    expect(fact(ran("success", ""), agent(edits)).tone).toBe("stale");
    expect(fact(agent(edits, { background: true }), ran("success", "")).tone).toBe("stale");
    expect(fact(agent(edits, { startedAt: 0, endedAt: 30 }), agent([ran("success", "")], { startedAt: 5, endedAt: 20 })).tone).toBe("stale");
  });

  it("knows there was no run only when every step is on record", () => {
    expect(turnResult([tool("file_edit", "success")])).toMatchObject({ complete: true, edited: 1 });
    expect(turnResult([]).complete).toBe(false);
    expect(turnResult([tool("file_edit", "success"), agent([], { agentKind: "shell" })]).complete).toBe(false);
    expect(wantsTests(["README.md", "docs/logo.svg"])).toBe(false);
    expect(wantsTests(["README.md", "src/total.ts"])).toBe(true);
  });

  it("covers what the turn did before a prompt was steered in, and says where the run is", () => {
    const run = ran("success", "Tests  3 passed (3)");
    const items = [user("Go"), run, { kind: "steer", id: "steer", text: "Also this", at: 5 } as TimelineItem, tool("file_edit", "success")];
    const last = splitTurns(groupTimeline(items), false).at(-1)!;
    const result = blockResult(last.work, last.earlier, last.user);
    expect(testFact(result.run!).text).toBe("3 tests passed before the last edits");
    expect(result.run!.chain).toEqual([`turn:${items[0]!.id}`, `group:group-${run.id}`, `tool:${run.id}`]);
  });
});

describe("whereItStopped", () => {
  const chat = (items: TimelineItem[]) => ({ items, running: false }) as Tab;
  const step = (text: string, status: string) => ({ id: text, text, status, updatedAt: 0 });
  it("names the last ask, how it ended and the open step", () => {
    const items = [user("First"), user("Fix the **login**"), changes(2)];
    const checklist = { items: [step("a", "completed"), step("Write docs", "pending"), step("Ship", "in_progress")] } as never;
    expect(whereItStopped(chat(items), checklist)).toMatchObject({ asked: "Fix the login", ended: "Finished · 2 files", next: "Ship" });
  });
  it("says when it failed, invents no next step, and needs a prompt", () => {
    expect(whereItStopped(chat([user("Go", { turnOutcome: "failed" })]), undefined)).toMatchObject({ asked: "Go", ended: "Failed", next: undefined });
    expect(whereItStopped(chat([]), undefined)).toBeUndefined();
  });
});

describe("interrupts", () => {
  const quiet = { finished: false, watched: false };
  it("is for blocked chats, unless finishes were asked for", () => {
    expect((["approval", "question", "failed"] as const).every((kind) => interrupts(kind, quiet))).toBe(true);
    expect(interrupts("done", quiet)).toBe(false);
    expect(interrupts("stopped", quiet)).toBe(false);
    expect(interrupts("done", { ...quiet, finished: true })).toBe(true);
    expect(interrupts("stopped", { ...quiet, watched: true })).toBe(true);
  });
});
