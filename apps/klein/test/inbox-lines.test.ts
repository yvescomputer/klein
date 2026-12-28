import { describe, expect, it } from "vitest";
import { attentionLine } from "../src/renderer/attention.js";
import { lastResult, resultFact } from "../src/renderer/last-result.js";
import { whereItStopped, worthSaying } from "../src/renderer/return-line.js";
import { draftTab, type Tab } from "../src/renderer/state.js";
import type { TimelineItem } from "../src/renderer/timeline.js";

let id = 0;
const user = (text: string, extra = {}) => ({ kind: "user", id: `${++id}`, text, at: 1, turnEndedAt: 2, ...extra }) as TimelineItem;
const changes = (files: number) =>
  ({ kind: "changes", id: `${++id}`, turnId: "t", files: Array.from({ length: files }, (_, n) => ({ path: `f${n}` })), source: "git", restorable: false }) as unknown as TimelineItem;
const request = (extra: object) => ({ kind: "permission", id: `${++id}`, request: { id: `r${id}`, kind: "shell", title: "Run a command", ...extra } }) as TimelineItem;
const problem = (message: string) => ({ kind: "notice", id: `${++id}`, level: "error", message }) as TimelineItem;
const chat = (items: TimelineItem[], extra: Partial<Tab> = {}): Tab => ({ ...draftTab("p", "local"), id: "tab", chatId: "chat", status: "live", items, ...extra });

describe("the return summary", () => {
  const step = { id: "ship", text: "Ship", status: "in_progress", updatedAt: 0 };
  const checklist = { items: [step] } as never;
  it("points at the message, the files and the step it speaks of", () => {
    const items = [user("First"), user("Fix the login"), changes(2)];
    expect(whereItStopped(chat(items), checklist)).toMatchObject({ askedId: items[1]!.id, files: 2, next: "Ship", step });
  });
  it("says what a chat that stands still waits for, before any step of its list", () => {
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
  it("keeps an error to its first sentence", () => {
    const line = (message: string) => attentionLine(chat([user("Go", { turnOutcome: "failed" }), problem(message)], { unread: true }));
    expect(line("The agent stopped answering. Try again, or restart it.\nDetails: exit 1")).toBe("The agent stopped answering");
    expect(line('API Error: 529 {"type":"error","error":{"type":"overloaded_error"}}')).toBe("API Error: 529");
    expect(line("Couldn't read src/a.test.ts, e.g. it moved")).toBe("Couldn't read src/a.test.ts, e.g. it moved");
    expect(line('{"error":"busy"}')).toBe('{"error":"busy"}');
  });
});

describe("the fact on a finished chat's row", () => {
  it("puts a failed test run before the files", () => {
    expect(resultFact({ files: 3, tests: "failed" })).toEqual({ text: "Tests failed", bad: true });
    expect(resultFact({ files: 1, tests: "passed" })).toEqual({ text: "1 file", bad: false });
    expect(resultFact({ files: 0, tests: "passed" })).toBeUndefined();
  });
  it("is about the last turn alone, and holds nothing but the two facts", () => {
    expect(lastResult([user("a"), changes(3), user("b"), changes(1)])).toEqual({ files: 1 });
  });
});
