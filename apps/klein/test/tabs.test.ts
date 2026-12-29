import type { AgentEvent } from "@klein-kit/core";
import { describe, expect, it } from "vitest";
import { NO_PROJECT, type Project } from "../src/shared/ipc.js";
import {
  afterClose,
  applyToTab,
  blankDraft,
  canSleep,
  draftTab,
  dropDuplicateDrafts,
  emptyNewChatPage,
  freshDraft,
  initialTimeline,
  isBusy,
  onStartPage,
  parseEffort,
  replaceableDraft,
  restoredCollapsed,
  restoreTab,
  selectionOutside,
  shortenPath,
  sleepTab,
  visibleTabs,
  worktreeBlocker,
  type Tab,
} from "../src/renderer/state.js";
import { tabShortcut } from "../src/renderer/shortcuts.js";
import { applyEvent, DETACHED, settleTurn, type TimelineItem } from "../src/renderer/timeline.js";
import { shouldSettleMidTurnExit } from "../src/shared/sessions.js";

function tab(id: string, projectId: string, extra: Partial<Tab> = {}): Tab {
  return { ...draftTab(projectId, "local"), id, title: id, status: "live", chatId: `chat-${id}`, ...extra };
}

function project(id: string, connectionId?: string): Project {
  return {
    id,
    path: `/work/${id}`,
    name: id,
    color: "blue",
    createdAt: 0,
    lastOpenedAt: 0,
    ...(connectionId !== undefined ? { connectionId } : {}),
  };
}

const ids = (tabs: Tab[]) => tabs.map((entry) => entry.id);

describe("letting go of an idle agent", () => {
  it("is for chats at rest that have been off screen long enough", () => {
    const rest = tab("a", "p", { sessionId: "s", openedAt: 100 });
    expect(canSleep(rest, 100)).toBe(true);
    expect(canSleep(rest, 99)).toBe(false);
    for (const busy of [
      { running: true }, { ended: true }, { status: "starting" }, { status: "cold" }, { restoring: "t" },
      { queue: [{ turnId: "t", text: "", attachments: [] }] }, { prefill: { text: "x", nonce: 1 } },
      { lost: { reason: "", reattaching: true } }, { handoff: { provider: "codex" } },
    ] as Partial<Tab>[]) expect(canSleep({ ...rest, ...busy }, 100)).toBe(false);
  });
});

describe("closing tabs", () => {
  const tabs = [tab("a1", "a"), tab("a2", "a"), tab("b1", "b"), tab("b2", "b"), tab("c1", "c")];

  it("keeps the selection when the active tab stays", () => {
    const { survivors, select } = afterClose(tabs, new Set(["a1", "a2"]), "b1");
    expect(ids(survivors)).toEqual(["b1", "b2", "c1"]);
    expect(select).toBeUndefined();
  });

  it("selects one survivor, after the active tab first, never one that is closing too", () => {
    expect(afterClose(tabs, new Set(["b1", "b2"]), "b1").select?.id).toBe("c1");
    expect(afterClose(tabs, new Set(["b2", "c1"]), "c1").select?.id).toBe("b1");
    expect(afterClose(tabs, new Set(["a1", "a2", "b1", "b2"]), "a2").select?.id).toBe("c1");
  });

  it("passes over shut groups and cold chats before falling back to them", () => {
    const shut = new Set(["b"]);
    expect(afterClose(tabs, new Set(["a1", "a2"]), "a2", shut).select?.id).toBe("c1");
    const cold = [tab("a1", "a"), tab("b1", "b", { status: "cold" }), tab("b2", "b")];
    expect(afterClose(cold, new Set(["a1"]), "a1").select?.id).toBe("b2");
    expect(afterClose(cold, new Set(["a1"]), "a1", new Set(["b"])).select?.id).toBe("b1");
  });

  it("treats a chat whose idle agent ended like the running one it was", () => {
    const asleep = [tab("a1", "a"), sleepTab(tab("b1", "b", { sessionId: "s" }), 2), tab("b2", "b")];
    expect(asleep[1]).toMatchObject({ status: "cold", asleep: { messages: 2 } });
    expect(asleep[1]).not.toHaveProperty("sessionId");
    expect(afterClose(asleep, new Set(["a1"]), "a1").select?.id).toBe("b1");
    expect(selectionOutside(asleep, "a", new Set(["a"]))?.id).toBe("b1");
  });

  it("stays in the closed tab's group while it has tabs left", () => {
    // a2 is the last of its group: a1, before it, wins over b1 after it.
    expect(afterClose(tabs, new Set(["a2"]), "a2").select?.id).toBe("a1");
    expect(afterClose(tabs, new Set(["a2"]), "a2", new Set(["b"])).select?.id).toBe("a1");
    const cold = [tab("a1", "a", { status: "cold" }), tab("a2", "a"), tab("a3", "a"), tab("b1", "b")];
    expect(afterClose(cold, new Set(["a3"]), "a3").select?.id).toBe("a2");
    expect(afterClose(cold, new Set(["a2", "a3"]), "a3").select?.id).toBe("a1");
  });

  it("never goes to a chat that is settled or snoozed", () => {
    const chats = [tab("a1", "a", { chatId: "one" }), tab("a2", "a"), tab("a3", "a", { chatId: "three" })];
    expect(afterClose(chats, new Set(["a2"]), "a2", new Set(), new Set(["three"])).select?.id).toBe("a1");
    const { survivors, select } = afterClose(chats, new Set(["a2"]), "a2", new Set(), new Set(["one", "three"]));
    expect(ids(survivors)).toEqual(["a1", "a3"]);
    expect(select).toBeUndefined();
  });

  it("leaves nothing to select when every tab goes", () => {
    const { survivors, select } = afterClose(tabs, new Set(ids(tabs)), "a1");
    expect(survivors).toEqual([]);
    expect(select).toBeUndefined();
  });
});

describe("the draft that replaces the last tab", () => {
  const projects = [project("remote", "server-1"), project("here")];

  it("runs on the machine its folder is on", () => {
    const fresh = freshDraft(projects);
    expect(fresh.projectId).toBe("remote");
    expect(fresh.connectionId).toBe("server-1");
    expect(fresh.local).toBe(false);
  });

  it("prefers the closed tab's project while it still exists", () => {
    expect(freshDraft(projects, "here")).toMatchObject({ projectId: "here", connectionId: "local" });
    expect(freshDraft(projects, "removed").projectId).toBe("remote");
  });

  it("has no project when there are none", () => {
    expect(freshDraft([])).toMatchObject({ projectId: NO_PROJECT, connectionId: "local" });
    expect(freshDraft(projects, NO_PROJECT)).toMatchObject({ projectId: NO_PROJECT, connectionId: "local" });
  });
});

describe("blank drafts", () => {
  it("finds an untouched new-chat page for the same project and machine only", () => {
    const blank = { ...draftTab("a", "local"), id: "d" };
    const tabs = [tab("a1", "a"), blank, { ...draftTab("a", "server-1"), id: "r" }];
    expect(blankDraft(tabs, "a", "local")?.id).toBe("d");
    expect(blankDraft(tabs, "a", "server-1")?.id).toBe("r");
    expect(blankDraft(tabs, "b", "local")).toBeUndefined();
  });

  it("ignores a draft whose first send failed", () => {
    const failed = { ...draftTab("a", "local"), id: "f", error: "spawn claude ENOENT" };
    expect(blankDraft([failed], "a", "local")).toBeUndefined();
  });

  it("restores one blank draft per project and machine", () => {
    const tabs = [
      { ...draftTab("a", "local"), id: "d1" },
      tab("a1", "a"),
      { ...draftTab("a", "local"), id: "d2" },
      { ...draftTab("b", "local"), id: "d3" },
    ];
    expect(ids(dropDuplicateDrafts(tabs))).toEqual(["d1", "a1", "d3"]);
  });

  it("restores every draft with something on it, though a new chat's page can move into another's project", () => {
    const file = { id: "f", kind: "message-reference" as const, text: "quoted" };
    const tabs = [
      { ...draftTab("a", "local"), id: "d1", typed: true },
      { ...draftTab("a", "local"), id: "d2" },
      { ...draftTab("a", "local"), id: "d3", typed: true },
      { ...draftTab("a", "local"), id: "d4", draftContext: [file] },
    ];
    expect(ids(dropDuplicateDrafts(tabs))).toEqual(["d1", "d3", "d4"]);
  });

  it("knows a page with nothing on it to lose", () => {
    const page = draftTab("a", "local");
    expect(emptyNewChatPage(page)).toBe(true);
    for (const kept of [
      { typed: true }, { pinned: true }, { error: "spawn claude ENOENT" }, { prefill: { text: "x", nonce: 1 } }, { petStudio: "/pets/cat" },
      { draftContext: [{ id: "f", kind: "message-reference", text: "quoted" }] }, { chatId: "c" },
    ] as Partial<Tab>[]) expect(emptyNewChatPage({ ...page, ...kept })).toBe(false);
  });
});

describe("busy tabs", () => {
  it("counts a running turn and queued prompts", () => {
    expect(isBusy(tab("a", "p"))).toBe(false);
    expect(isBusy(tab("a", "p", { running: true }))).toBe(true);
    expect(isBusy(tab("a", "p", { queue: [{ turnId: "t", text: "next", attachments: [] }] }))).toBe(true);
  });
});

describe("selection when a group collapses", () => {
  it("moves to the nearest tab after the group, then before it", () => {
    const tabs = [tab("a1", "a"), tab("b1", "b"), tab("b2", "b"), tab("c1", "c")];
    expect(selectionOutside(tabs, "b", new Set(["b"]))?.id).toBe("c1");
    expect(selectionOutside(tabs, "c", new Set(["c"]))?.id).toBe("b2");
  });

  it("skips groups that are collapsed", () => {
    const tabs = [tab("a1", "a"), tab("b1", "b"), tab("c1", "c")];
    expect(selectionOutside(tabs, "c", new Set(["a", "c"]))?.id).toBe("b1");
    expect(selectionOutside(tabs, "c", new Set(["a", "b", "c"]))).toBeUndefined();
  });

  it("prefers a tab that won't resume a chat", () => {
    const tabs = [tab("a1", "a"), tab("b1", "b"), tab("c1", "c", { status: "cold" }), tab("d1", "d")];
    expect(selectionOutside(tabs, "b", new Set(["b"]))?.id).toBe("d1");
    const cold = [tab("a1", "a", { status: "cold" }), tab("b1", "b")];
    expect(selectionOutside(cold, "b", new Set(["b"]))?.id).toBe("a1");
  });
});

describe("keyboard navigation", () => {
  const tabs = [tab("a1", "a"), tab("b1", "b"), tab("b2", "b"), tab("c1", "c")];

  it("passes over tabs in collapsed groups", () => {
    expect(ids(visibleTabs(tabs, new Set(["b"])))).toEqual(["a1", "c1"]);
    expect(ids(visibleTabs(tabs, new Set()))).toEqual(["a1", "b1", "b2", "c1"]);
  });

  it("falls back to every tab when every group is shut", () => {
    expect(ids(visibleTabs(tabs, new Set(["a", "b", "c"])))).toEqual(["a1", "b1", "b2", "c1"]);
  });
});

describe("tab shortcuts", () => {
  const keys = (key: string, code: string, mods: Partial<Record<"ctrlKey" | "metaKey" | "shiftKey" | "altKey", boolean>> = {}) => ({
    key,
    code,
    ctrlKey: true,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    ...mods,
  });

  it("reads ⌘1–9 by physical key, Shift included, so AZERTY works", () => {
    expect(tabShortcut(keys("1", "Digit1"))).toEqual({ kind: "nth", index: 0 });
    expect(tabShortcut(keys("&", "Digit1"))).toEqual({ kind: "nth", index: 0 });
    expect(tabShortcut(keys("2", "Digit2", { shiftKey: true }))).toEqual({ kind: "nth", index: 1 });
    expect(tabShortcut(keys("9", "Digit9"))).toEqual({ kind: "last" });
    expect(tabShortcut(keys("3", "Numpad3"))).toEqual({ kind: "nth", index: 2 });
  });

  it("finds ⌘N where an N is typed, and on the N key when no Latin letter is", () => {
    expect(tabShortcut(keys("n", "KeyN"))).toEqual({ kind: "new" });
    expect(tabShortcut(keys("т", "KeyN"))).toEqual({ kind: "new" });
    // Dvorak: the key typing "n" sits where QWERTY has L, and KeyN types "b".
    expect(tabShortcut(keys("n", "KeyL"))).toEqual({ kind: "new" });
    expect(tabShortcut(keys("b", "KeyN"))).toBeUndefined();
    expect(tabShortcut(keys("N", "KeyN", { shiftKey: true }))).toBeUndefined();
  });

  it("steps with ⌃PageDown and ⌃PageUp", () => {
    expect(tabShortcut(keys("PageDown", "PageDown"))).toEqual({ kind: "step", direction: 1 });
    expect(tabShortcut(keys("PageUp", "PageUp"))).toEqual({ kind: "step", direction: -1 });
    expect(tabShortcut(keys("PageUp", "PageUp", { ctrlKey: false, metaKey: true }))).toBeUndefined();
  });

  it("ignores plain keys and AltGr", () => {
    expect(tabShortcut(keys("1", "Digit1", { ctrlKey: false }))).toBeUndefined();
    expect(tabShortcut(keys("{", "Digit7", { altKey: true }))).toBeUndefined();
  });
});

describe("restored collapsed groups", () => {
  it("keeps groups that still exist and don't hold the selected tab", () => {
    const known = new Set(["a", "b", "c"]);
    expect([...restoredCollapsed(["a", "b", "gone"], known, "b")]).toEqual(["a"]);
    expect([...restoredCollapsed(undefined, known, "a")]).toEqual([]);
  });
});

describe("/effort", () => {
  const levels = ["low", "medium", "high"] as const;

  it("accepts the model's levels in any case, and auto", () => {
    expect(parseEffort("High", [...levels])).toEqual({ effort: "high" });
    expect(parseEffort(" auto ", [...levels])).toEqual({ effort: null });
    expect(parseEffort("default", [...levels])).toEqual({ effort: null });
  });

  it("refuses anything else", () => {
    expect(parseEffort("banana", [...levels])).toBeUndefined();
    expect(parseEffort("xhigh", [...levels])).toBeUndefined();
    expect(parseEffort("", [...levels])).toBeUndefined();
  });
});

describe("the start page", () => {
  it("stays up while a draft's first message starts its session", () => {
    expect(onStartPage({ ...draftTab("a", "local") })).toBe(true);
    expect(onStartPage({ ...draftTab("a", "local"), status: "starting" })).toBe(true);
  });

  it("isn't shown for a stored chat waking up", () => {
    expect(onStartPage(tab("a1", "a", { status: "starting" }))).toBe(false);
    expect(onStartPage(tab("a1", "a", { status: "cold" }))).toBe(false);
  });
});

describe("a detached remote turn", () => {
  const failed = {
    type: "turn.failed" as const,
    provider: "claude" as const,
    sessionId: "s",
    timestamp: 0,
    turnId: "t",
    error: { message: "client closed", code: DETACHED },
  };

  it("keeps running, with its queue, and isn't shown as failed", () => {
    const queued = { turnId: "q", text: "next", attachments: [] };
    const running = tab("a1", "a", { running: true, queue: [queued] });
    const next = applyToTab(running, failed, true);
    expect(next.running).toBe(true);
    expect(next.queue).toEqual([queued]);
    expect(applyEvent([], failed)).toEqual([]);
  });

  const midTurn: TimelineItem[] = [
    { kind: "user", id: "u", text: "go", at: 0, turnId: "t" },
    { kind: "reasoning", id: "r", text: "hmm", streaming: true },
    {
      kind: "tool",
      id: "k",
      toolId: "k",
      name: "bash",
      toolKind: "shell",
      input: {},
      output: "",
      status: "running",
    },
    { kind: "assistant", id: "a", text: "half", streaming: true },
  ];
  const isOpen = (item: TimelineItem) =>
    ((item.kind === "assistant" || item.kind === "reasoning") && item.streaming)
    || (item.kind === "tool" && item.status === "running");

  it("is settled when the session is lost for good", () => {
    const items = settleTurn(applyEvent(midTurn, failed), 5);
    expect(items.some(isOpen)).toBe(false);
    expect(items[0]).toMatchObject({ kind: "user", turnEndedAt: 5 });
  });

  it("expires open approvals and cancels running background subagents when a session dies mid-turn", () => {
    const withPending: TimelineItem[] = [
      ...midTurn,
      { kind: "permission", id: "p1", request: { id: "req-1", kind: "shell", title: "Run rm" } },
      { kind: "subagent", id: "s1", subId: "sub-1", native: true, background: true, status: "running", startedAt: 2, items: [] },
    ];
    const settled = settleTurn(withPending, 10, { background: true });
    expect(settled.find((item) => item.kind === "permission")).toMatchObject({ resolved: "deny", expired: true });
    expect(settled.find((item) => item.kind === "subagent")).toMatchObject({ status: "canceled", endedAt: 10 });
    expect(settled[0]).toMatchObject({ kind: "user", turnEndedAt: 10 });

    // session.ended arriving mid-turn also stamps the running turn as failed, without touching an already-completed turn.
    const endedMidTurn = applyEvent(withPending, {
      provider: "claude",
      sessionId: "s",
      timestamp: 12,
      type: "session.ended",
      reason: "error",
    } as AgentEvent);
    expect(endedMidTurn[0]).toMatchObject({ kind: "user", turnEndedAt: 12, turnOutcome: "failed" });
    expect(endedMidTurn.find((item) => item.kind === "permission")).toMatchObject({ resolved: "deny", expired: true });
    expect(endedMidTurn.find((item) => item.kind === "subagent")).toMatchObject({ status: "canceled", endedAt: 12 });

    const alreadyDone: TimelineItem[] = [{ kind: "user", id: "u", text: "go", at: 1, turnId: "t", turnEndedAt: 4 }];
    const endedIdle = applyEvent(alreadyDone, {
      provider: "claude",
      sessionId: "s",
      timestamp: 20,
      type: "session.ended",
      reason: "closed",
    } as AgentEvent);
    expect(endedIdle[0]).toEqual(alreadyDone[0]);
    expect(endedIdle[0]).not.toHaveProperty("turnOutcome");

    // Normal completion, normal Stop (interrupted), idle release, or quit must not mark the turn "failed".
    const completed = applyEvent(midTurn, {
      provider: "claude",
      sessionId: "s",
      timestamp: 15,
      type: "turn.completed",
      turnId: "t",
      result: { turnId: "t", stopReason: "completed", text: "done", filesChanged: [], usage: {} },
    } as AgentEvent);
    const afterNormalEnd = applyEvent(completed, {
      provider: "claude",
      sessionId: "s",
      timestamp: 16,
      type: "session.ended",
      reason: "closed",
    } as AgentEvent);
    expect(afterNormalEnd[0]).toMatchObject({ kind: "user", turnEndedAt: 15 });
    expect(afterNormalEnd[0]).not.toHaveProperty("turnOutcome");

    const stopped = applyEvent(midTurn, {
      provider: "claude",
      sessionId: "s",
      timestamp: 17,
      type: "turn.completed",
      turnId: "t",
      result: { turnId: "t", stopReason: "interrupted", text: "partial", filesChanged: [], usage: {} },
    } as AgentEvent);
    const afterStopEnd = applyEvent(stopped, {
      provider: "claude",
      sessionId: "s",
      timestamp: 18,
      type: "session.ended",
      reason: "exit",
    } as AgentEvent);
    expect(afterStopEnd[0]).toMatchObject({ kind: "user", turnEndedAt: 17, turnOutcome: "interrupted" });

    // A normal close/quit mid-turn marks the turn interrupted rather than failed.
    const closedMidTurn = applyEvent(midTurn, {
      provider: "claude",
      sessionId: "s",
      timestamp: 19,
      type: "session.ended",
      reason: "closed",
    } as AgentEvent);
    expect(closedMidTurn[0]).toMatchObject({ kind: "user", turnEndedAt: 19, turnOutcome: "interrupted" });
  });

  it("settles mid-turn exits for local crashes and explicit remote session.ended, but never on a dropped remote link", () => {
    expect(shouldSettleMidTurnExit({ local: true, ended: false, replaced: false, quitting: false, openTurns: 1 })).toBe(true);
    expect(shouldSettleMidTurnExit({ local: false, ended: true, replaced: false, quitting: false, openTurns: 1 })).toBe(true);
    // Remote server asleep, offline, or link dropped while turn still runs remotely: must NOT settle.
    expect(shouldSettleMidTurnExit({ local: false, ended: false, replaced: false, quitting: false, openTurns: 1 })).toBe(false);
    // Replaced (handoff/idle release), quitting, or no open turns: must NOT settle.
    expect(shouldSettleMidTurnExit({ local: true, ended: false, replaced: true, quitting: false, openTurns: 1 })).toBe(false);
    expect(shouldSettleMidTurnExit({ local: true, ended: false, replaced: false, quitting: true, openTurns: 1 })).toBe(false);
    expect(shouldSettleMidTurnExit({ local: true, ended: false, replaced: false, quitting: false, openTurns: 0 })).toBe(false);
  });

  it("starts a queued prompt the server ran meanwhile, and settles the turn before it", () => {
    const queue = [
      { turnId: "q1", text: "first", attachments: [] },
      { turnId: "q2", text: "second", attachments: [] },
      { turnId: "q3", text: "third", attachments: [] },
      { turnId: "q4", text: "never got there", attachments: [] },
    ];
    const detached = tab("a1", "a", {
      running: false,
      ended: true,
      lost: { reason: "gone", reattaching: true },
      items: midTurn,
      queue,
    });
    const { tab: restored, dropped } = restoreTab(
      detached,
      { sessionId: "s", running: true, activeTurnId: "q2", queuedTurnIds: ["q3"], settledTurnIds: ["t", "q1"] },
      9,
    );
    expect(restored.running).toBe(true);
    expect(restored.ended).toBe(false);
    expect(restored.lost).toBeUndefined();
    expect(restored.queue.map((entry) => entry.turnId)).toEqual(["q3"]);
    expect(dropped.map((entry) => entry.turnId)).toEqual(["q4"]);
    expect(restored.items.some(isOpen)).toBe(false);
    const users = restored.items.filter((item) => item.kind === "user");
    expect(users).toMatchObject([
      { turnId: "t", turnEndedAt: 9 },
      { turnId: "q1", text: "first", turnEndedAt: 9 },
      { turnId: "q2", text: "second" },
    ]);
    expect(users[2]).not.toHaveProperty("turnEndedAt");
  });

  it("leaves the turn that still runs alone", () => {
    const detached = tab("a1", "a", { running: false, ended: true, items: midTurn });
    const { tab: restored, dropped } = restoreTab(
      detached,
      { sessionId: "s", running: true, activeTurnId: "t", queuedTurnIds: [], settledTurnIds: [] },
      9,
    );
    expect(restored.items).toBe(midTurn);
    expect(dropped).toEqual([]);
  });

  it("settles a turn that finished during the gap", () => {
    const detached = tab("a1", "a", { running: false, ended: true, items: midTurn });
    const { tab: restored } = restoreTab(
      detached,
      { sessionId: "s", running: false, queuedTurnIds: [], settledTurnIds: ["t"] },
      9,
    );
    expect(restored.running).toBe(false);
    expect(restored.items.some(isOpen)).toBe(false);
  });
});

describe("a queued prompt with quoted replies", () => {
  const queued = { turnId: "q", text: "and this?", attachments: [], references: ["pong"] };

  it("keeps its quotes when its turn starts", () => {
    const started = {
      type: "turn.started" as const,
      provider: "claude" as const,
      sessionId: "s",
      timestamp: 3,
      turnId: "q",
    };
    const next = applyToTab(tab("a1", "a", { running: true, queue: [queued] }), started, true);
    expect(next.queue).toEqual([]);
    expect(next.items.filter((item) => item.kind === "user")).toMatchObject([
      { turnId: "q", text: "and this?", references: ["pong"] },
    ]);
  });

  it("keeps them when a reattached server started it", () => {
    const detached = tab("a1", "a", { running: false, ended: true, queue: [queued] });
    const { tab: restored } = restoreTab(
      detached,
      { sessionId: "s", running: true, activeTurnId: "q", queuedTurnIds: [], settledTurnIds: [] },
      9,
    );
    expect(restored.items.filter((item) => item.kind === "user")).toMatchObject([
      { turnId: "q", text: "and this?", references: ["pong"] },
    ]);
  });
});

describe("shortenPath", () => {
  it("shortens the home folder only at a path boundary", () => {
    expect(shortenPath("/home/ada/Work/klein", "/home/ada")).toBe("~/Work/klein");
    expect(shortenPath("/home/ada", "/home/ada/")).toBe("~");
    expect(shortenPath("/home/ada-old/proj", "/home/ada")).toBe("/home/ada-old/proj");
    expect(shortenPath("/home/adabackup", "/home/ada")).toBe("/home/adabackup");
    expect(shortenPath("C:\\Users\\ada\\src", "C:\\Users\\ada")).toBe("~\\src");
    expect(shortenPath("/srv/app", "")).toBe("/srv/app");
  });
});

describe("replaceableDraft", () => {
  it("is an untouched new-chat page only", () => {
    const draft = draftTab("p1", "local");
    expect(replaceableDraft(draft)).toBe(true);
    expect(replaceableDraft({ ...draft, typed: true })).toBe(false);
    expect(replaceableDraft({ ...draft, chatId: "c1" })).toBe(false);
    expect(replaceableDraft(tab("t1", "p1"))).toBe(false);
    expect(replaceableDraft(undefined)).toBe(false);
  });
});

describe("worktreeBlocker", () => {
  const repo = { isRepo: true, branch: "main", files: [], canCreatePr: false };
  it("says why a folder can't have a worktree", () => {
    expect(worktreeBlocker(repo)).toBeUndefined();
    expect(worktreeBlocker(null)).toBeUndefined();
    expect(worktreeBlocker({ isRepo: false, files: [], canCreatePr: false })).toBe("Not a git repository");
    expect(worktreeBlocker({ ...repo, noCommits: true })).toMatch(/first commit/);
    expect(worktreeBlocker({ ...repo, branch: "detached" })).toMatch(/Check out a branch/);
  });
});

describe("initialTimeline", () => {
  const transcript = Array.from({ length: 5 }, (_, index) => [
    { role: "user" as const, text: `prompt ${index + 1}` },
    { role: "assistant" as const, text: `reply ${index + 1}` },
  ]).flat();
  const turn = (n: number) => [
    { kind: "user", id: `u${n}`, text: `prompt ${n}` },
    { kind: "tool", id: `t${n}`, toolId: `t${n}`, name: "Bash", toolKind: "shell", input: {}, output: "", status: "success" },
    { kind: "assistant", id: `a${n}`, text: `reply ${n}`, streaming: false },
  ];
  const shape = (items: TimelineItem[]) =>
    items.map((item) => (item.kind === "user" || item.kind === "assistant" ? `${item.kind}:${item.text}` : item.kind));

  it("tops a saved timeline up with the turns it missed", () => {
    const items = initialTimeline({ timeline: [...turn(1), ...turn(2), ...turn(3)], transcript });
    expect(shape(items).slice(-5)).toEqual(["assistant:reply 3", "user:prompt 4", "assistant:reply 4", "user:prompt 5", "assistant:reply 5"]);
    expect(items.filter((item) => item.kind === "user")).toHaveLength(5);
  });

  it("puts turns trimmed off the front back ahead of it, as text, each once and in order", () => {
    const items = initialTimeline({ timeline: [...turn(3), ...turn(4)], timelineOffset: 2, transcript });
    expect(shape(items)).toEqual([
      "user:prompt 1",
      "assistant:reply 1",
      "user:prompt 2",
      "assistant:reply 2",
      "user:prompt 3",
      "tool",
      "assistant:reply 3",
      "user:prompt 4",
      "tool",
      "assistant:reply 4",
      "user:prompt 5",
      "assistant:reply 5",
    ]);
  });
});

describe("a session the agent no longer has", () => {
  const error = (message: string) => ({
    type: "session.error" as const,
    provider: "claude" as const,
    sessionId: "s",
    timestamp: 0,
    error: { message },
  });
  const ended = { type: "session.ended" as const, provider: "claude" as const, sessionId: "s", timestamp: 0, reason: "error" as const };

  it("ends the tab offering a new session, without the raw error", () => {
    const woken = tab("a1", "a");
    const gone = applyToTab(
      applyToTab(woken, error("Claude Code process exited with code 1. stderr: No conversation found with session ID: x"), true),
      ended,
      true,
    );
    expect(gone.ended).toBe(true);
    expect(gone.expired).toBe(true);
    expect(gone.items.some((item) => item.kind === "notice")).toBe(false);
  });

  it("isn't how any other failure ends", () => {
    const failed = applyToTab(applyToTab(tab("a1", "a"), error("Invalid API key"), true), ended, true);
    expect(failed.ended).toBe(true);
    expect(failed.expired).toBeUndefined();
    expect(failed.items).toContainEqual(expect.objectContaining({ kind: "notice", level: "error", message: "Invalid API key" }));
  });
});
