import { describe, expect, it } from "vitest";
import { attentionLine, interrupts } from "../src/renderer/attention.js";
import { whereItStopped, worthSaying } from "../src/renderer/return-line.js";
import { draftTab, type Tab } from "../src/renderer/state.js";
import type { TimelineItem } from "../src/renderer/timeline.js";
import { currentStep, type TimelineRow } from "../src/renderer/workgroups.js";
import { lastResultLabel, resultFact, resultLabel, turnResult } from "../src/renderer/turn-result.js";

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

const chat = (items: TimelineItem[], extra: Partial<Tab> = {}): Tab => ({ ...draftTab("p", "local"), id: "tab", chatId: "chat", status: "live", items, ...extra });
const request = (extra: object) => ({ kind: "permission", id: `${++id}`, request: { id: `r${id}`, kind: "shell", title: "Run a command", ...extra } }) as TimelineItem;
const problem = (message: string) => ({ kind: "notice", id: `${++id}`, level: "error", message }) as TimelineItem;

describe("whereItStopped", () => {
  const step = (text: string, status: string) => ({ id: text, text, status, updatedAt: 0 });
  it("names the last ask, how it ended and the open step", () => {
    const items = [user("First"), user("Fix the **login**"), changes(2)];
    const checklist = { items: [step("a", "completed"), step("Write docs", "pending"), step("Ship", "in_progress")] } as never;
    expect(whereItStopped(chat(items), checklist)).toEqual({
      asked: "Fix the login", askedId: items[1]!.id, ended: "Finished · 2 files", files: 2, next: "Ship", step: step("Ship", "in_progress"),
    });
  });
  it("says when it failed, invents no next step, and needs a prompt", () => {
    expect(whereItStopped(chat([user("Go", { turnOutcome: "failed" })]), undefined)).toMatchObject({ asked: "Go", ended: "Failed", next: undefined });
    expect(whereItStopped(chat([]), undefined)).toBeUndefined();
  });
  it("says what a chat that stands still waits for, before any step of its list", () => {
    const checklist = { items: [step("Ship", "in_progress")] } as never;
    const waiting = whereItStopped(chat([user("Go"), request({ command: "pnpm db:migrate" })], { running: true }), checklist)!;
    expect(waiting).toMatchObject({ ended: undefined, next: "Allow or deny “pnpm db:migrate”" });
    expect(waiting.step).toBeUndefined();
    const question = request({ kind: "question", title: "Question", questions: [{ id: "q", question: "Which plan?", options: [] }] });
    expect(whereItStopped(chat([user("Go"), question], { running: true }), undefined))
      .toMatchObject({ ended: undefined, next: "Answer “Which plan?”" });
  });
  it("speaks up after a day, or sooner when the chat went on meanwhile", () => {
    const back = { chatId: "chat", since: 1_000, long: false };
    expect(worthSaying(chat([user("Go", { turnEndedAt: 900 })]), back)).toBe(false);
    expect(worthSaying(chat([user("Go", { turnEndedAt: 900 })]), { ...back, long: true })).toBe(true);
    expect(worthSaying(chat([user("Go", { turnEndedAt: 1_100 })]), back)).toBe(true);
    expect(worthSaying(chat([user("Go"), request({})], { running: true }), back)).toBe(true);
    expect(worthSaying(chat([]), back)).toBe(false);
  });
});

describe("the line under a chat that needs the user", () => {
  it("is the command as it is, the question, or the request's title", () => {
    const line = (extra: object) => attentionLine(chat([user("Go"), request(extra)], { running: true }));
    expect(line({ command: "rm -r *_old*\n  && ls" })).toBe("rm -r *_old* && ls");
    expect(line({ kind: "question", questions: [{ id: "q", question: "Which **plan**?", options: [] }] })).toBe("Which plan?");
    expect(line({ kind: "file_edit", title: "Edit src/a.ts" })).toBe("Edit src/a.ts");
  });
  it("is the last turn's error, never an older one, and nothing for a chat that only finished", () => {
    const failed = { unread: true };
    expect(attentionLine(chat([user("Go", { turnOutcome: "failed" }), problem("Usage limit reached")], failed))).toBe("Usage limit reached");
    expect(attentionLine(chat([user("Go"), problem("Old"), user("Again", { turnOutcome: "failed" })], failed))).toBeUndefined();
    expect(attentionLine(chat([user("Go"), changes(1)], failed))).toBeUndefined();
  });
});

describe("the fact on a finished chat's row", () => {
  it("puts a failed test run before the files", () => {
    expect(resultFact({ files: 3, tests: "failed" })).toEqual({ text: "Tests failed", bad: true });
    expect(resultFact({ files: 1, tests: "passed" })).toEqual({ text: "1 file", bad: false });
    expect(resultFact({ files: 0, tests: "passed" })).toBeUndefined();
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
