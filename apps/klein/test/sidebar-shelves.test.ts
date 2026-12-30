// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import type { ChatSummary } from "../src/shared/ipc.js";
import { loadSnoozed, saveSnoozed, SHELF_KEY, takeSettled, wakeLabel, wakeNote } from "../src/renderer/sidebar-shelves.js";
import { draftTab, type Tab } from "../src/renderer/state.js";
import { archivedUnder, isSnoozeFor, withSubthreadsOf } from "../src/shared/put-away.js";

afterEach(() => localStorage.clear());

const chat = (id: string, updatedAt = 1, extra: Partial<ChatSummary> = {}): ChatSummary => ({
  id, title: id, projectId: "p", connectionId: "local", provider: "claude", createdAt: 1, updatedAt, messageCount: 2, ...extra,
});
const tab = (id: string, extra: Partial<Tab> = {}): Tab => ({ ...draftTab("p", "local"), id: `tab-${id}`, chatId: id, status: "cold", ...extra });
const settled = (at: number, extra = {}) => ({ at, messages: 2, running: false, unread: false, ...extra });

it("hands over what the version before listed under Settled, once, and keeps every return time", () => {
  const later = { ...settled(5), until: Date.now() + 9_000 };
  localStorage.setItem(SHELF_KEY, JSON.stringify({ second: settled(20), first: settled(10), snoozed: later, moved: settled(30), news: settled(30), gone: settled(1) }));
  const chats = [
    chat("open"), chat("first"), chat("second"), chat("snoozed"), chat("closed", 15), chat("pinned", 1, { pinned: true }),
    chat("archived", 1, { archived: true }), chat("moved", 40, { messageCount: 4 }), chat("news"),
  ];
  const tabs = [tab("open"), tab("first"), tab("snoozed"), tab("news", { unread: true }), tab("moved")];
  // By hand or by itself, and closed ones, which that version showed there too; latest last.
  expect(takeSettled(chats, tabs)).toEqual(["first", "closed", "second"]);
  expect(JSON.parse(localStorage.getItem(SHELF_KEY)!)).toEqual({ snoozed: later });
  expect([...loadSnoozed().keys()]).toEqual(["snoozed"]);
  // From now on a chat without a tab is just a chat.
  expect(takeSettled(chats, tabs)).toEqual([]);
});

it("takes nothing from a profile that never settled a chat", () => {
  expect(takeSettled([chat("closed")], [])).toEqual([]);
  // Nor later, once a snooze was saved.
  saveSnoozed(new Map());
  expect(localStorage.getItem(SHELF_KEY)).toBeNull();
  saveSnoozed(new Map([["later", { ...settled(2), until: 9 }]]));
  expect(takeSettled([chat("closed")], [])).toEqual([]);
});

it("keeps settled chats it hasn't handed over yet when a snooze is saved, and ignores broken entries", () => {
  localStorage.setItem(SHELF_KEY, JSON.stringify({ settled: settled(1), broken: null, odd: { at: "x", until: 4 } }));
  expect(loadSnoozed().size).toBe(0);
  saveSnoozed(new Map([["later", { ...settled(2), until: 9 }]]));
  expect(Object.keys(JSON.parse(localStorage.getItem(SHELF_KEY)!)).sort()).toEqual(["later", "settled"]);
  localStorage.setItem(SHELF_KEY, "[broken");
  expect(loadSnoozed().size).toBe(0);
});

it("says when a chat comes back: a time today, tomorrow, a weekday, or a date once that could be this one", () => {
  const now = new Date(2030, 0, 1, 10).getTime();
  const time = (at: Date) => at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const today = new Date(2030, 0, 1, 11);
  expect(wakeLabel(today.getTime(), now)).toBe(time(today));
  expect(wakeNote(today.getTime(), now)).toBe(`Snoozed until ${time(today)}`);
  const tomorrow = new Date(2030, 0, 2, 10);
  expect(wakeLabel(tomorrow.getTime(), now)).toBe("Tomorrow");
  expect(wakeNote(tomorrow.getTime(), now)).toBe(`Snoozed until tomorrow at ${time(tomorrow)}`);
  const week = new Date(2030, 0, 8, 10);
  expect(wakeLabel(week.getTime(), now)).toBe(week.toLocaleDateString([], { month: "short", day: "numeric" }));
});

it("treats a chat and its subthreads as one, and accepts only the offered times", () => {
  const chats = [chat("a", 1, { archived: true }), chat("b", 1, { startedBy: "a", archived: true }), chat("c", 1, { startedBy: "gone", archived: true })];
  expect(withSubthreadsOf(chats, "a").map(({ id }) => id)).toEqual(["a", "b"]);
  expect(chats.map((entry) => archivedUnder(chats, entry).id)).toEqual(["a", "a", "c"]);
  expect(["1h", "2h", 3_600_000, undefined].map(isSnoozeFor)).toEqual([true, false, false, false]);
});
