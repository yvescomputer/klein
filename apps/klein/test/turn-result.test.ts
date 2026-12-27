import { describe, expect, it } from "vitest";
import { interrupts } from "../src/renderer/attention.js";
import { whereItStopped } from "../src/renderer/return-line.js";
import type { Tab } from "../src/renderer/state.js";
import type { TimelineItem } from "../src/renderer/timeline.js";
import { currentStep, type TimelineRow } from "../src/renderer/workgroups.js";
import { lastResultLabel, resultLabel, turnResult } from "../src/renderer/turn-result.js";

let id = 0;
const tool = (toolKind: "shell" | "file_edit", status: "success" | "error" | "running", command?: string) =>
  ({ kind: "tool", id: `${++id}`, toolId: `${id}`, name: "x", toolKind, input: { command }, output: "", status }) as TimelineItem;
const changes = (count: number, extra = {}) =>
  ({ kind: "changes", id: `${++id}`, turnId: "t", files: Array(count).fill({ path: "a" }), source: "git", restorable: true, ...extra }) as unknown as TimelineItem;
const user = (text: string, extra = {}) => ({ kind: "user", id: `${++id}`, text, at: 1, turnEndedAt: 2, ...extra }) as TimelineItem;

describe("what a running turn is doing", () => {
  const rows = (...items: unknown[]) => items as TimelineRow[];
  it("names the step in progress in one line", () => {
    expect(currentStep(rows(tool("shell", "success", "ls"), tool("shell", "running", "pnpm test\necho done")))).toBe("Running pnpm test");
    expect(currentStep(rows({ kind: "group", id: "g", entries: [tool("shell", "running", "pnpm build")] }))).toBe("Running pnpm build");
    expect(currentStep(rows({ kind: "reasoning", id: "r", text: "", streaming: true }))).toBe("Thinking");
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
