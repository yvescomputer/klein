import { describe, expect, it } from "vitest";
import { NO_PROJECT, type ChatSummary, type Project } from "../src/shared/ipc.js";
import {
  batchLabel,
  closedTab,
  CLOSED_WHILE_RUNNING,
  foldClosedWorkflow,
  forgetChats,
  groupIndexOf,
  oneAtATime,
  placeReopened,
  planReopen,
  projectRestored,
  pushClosed,
  removedBatch,
  reopenable,
  reopenedTab,
  takeBatch,
  takeChat,
  takeLatest,
  type ClosedBatch,
  type ClosedTab,
} from "../src/renderer/closed-tabs.js";
import { draftTab, type Tab } from "../src/renderer/state.js";
import { workflowRun } from "./workflow-fixture.js";

function chatTab(id: string, projectId = "p1", extra: Partial<Tab> = {}): Tab {
  return { ...draftTab(projectId, "local"), id, title: `Chat ${id}`, status: "live", chatId: `chat-${id}`, provider: "codex", ...extra };
}

function entry(chatId: string, projectId = "p1", extra: Partial<ClosedTab> = {}): ClosedTab {
  return { key: `k-${chatId}`, projectId, connectionId: "local", title: chatId, chatId, active: false, ...extra };
}

function batch(id: string, tabs: ClosedTab[], extra: Partial<ClosedBatch> = {}): ClosedBatch {
  return { id, closedAt: 0, tabs, ...extra };
}

function project(id: string): Project {
  return { id, path: `/work/${id}`, name: id, color: "blue", createdAt: 0, lastOpenedAt: 0 };
}

describe("closedTab", () => {
  it("keeps a chat with its draft, quoted replies and place in the thread", () => {
    const closed = closedTab(chatTab("a"), true, {
      draft: "half a thought",
      references: ["quoted"],
      scroll: { top: 420, pinned: false },
    });
    expect(closed).toMatchObject({
      chatId: "chat-a",
      projectId: "p1",
      provider: "codex",
      active: true,
      view: { draft: "half a thought", references: ["quoted"], scroll: { top: 420, pinned: false } },
    });
  });

  it("leaves a blank new-chat page out, but keeps one with something typed on it", () => {
    const blank = { ...draftTab("p1", "local"), id: "d" };
    expect(closedTab(blank, false, { draft: "  ", references: [] })).toBeUndefined();
    const typed = closedTab({ ...blank, provider: "codex", fastMode: false, draftMode: "full-auto", isolate: true, effort: "high" }, false, {
      draft: "fix the build",
      references: [],
    });
    expect(typed).toMatchObject({
      draft: { mode: "full-auto", isolate: true, effort: "high", fastMode: false },
      view: { draft: "fix the build" },
    });
    expect(typed?.chatId).toBeUndefined();
    expect(typed?.title).toBe("fix the build");
  });

  it("keeps a running workflow as stopped", () => {
    const running = workflowRun({ runId: "run-1", cwd: "/work/p1", go: 1, steps: [{ id: "s1", role: "implement" }] });
    const closed = closedTab({ ...draftTab("p1", "local"), workflow: running }, false);
    expect(closed?.workflow?.phase).toBe("done");
    expect(closed?.workflow?.finished).toEqual({ status: "canceled", error: CLOSED_WHILE_RUNNING });
  });
});

describe("pushClosed", () => {
  it("drops the oldest closes past the limit, but never a removed project's", () => {
    let stack: ClosedBatch[] = [];
    const removed = batch("removed", [entry("x", "gone")], { removedProject: project("gone") });
    stack = pushClosed(stack, removed, 2).stack;
    stack = pushClosed(stack, batch("1", [entry("a")]), 2).stack;
    stack = pushClosed(stack, batch("2", [entry("b")]), 2).stack;
    const { stack: next, dropped } = pushClosed(stack, batch("3", [entry("c")]), 2);
    expect(next.map((entry) => entry.id)).toEqual(["removed", "2", "3"]);
    expect(dropped.map((entry) => entry.id)).toEqual(["1"]);
  });

  it("remembers nothing for a close with nothing worth bringing back", () => {
    expect(pushClosed([], batch("empty", [])).stack).toEqual([]);
    expect(pushClosed([], batch("project", [], { removedProject: project("p") })).stack).toHaveLength(1);
  });
});

describe("takeLatest", () => {
  it("brings back the newest close whole, passing over ones with nothing left", () => {
    const stack = [batch("older", [entry("a"), entry("b")]), batch("newer", [entry("c")])];
    const open = new Set(["c"]);
    const { batch: taken, stack: rest, dropped } = takeLatest(stack, (tab) => !open.has(tab.chatId ?? ""));
    expect(taken?.id).toBe("older");
    expect(taken?.tabs.map((tab) => tab.chatId)).toEqual(["a", "b"]);
    expect(rest).toEqual([]);
    expect(dropped.map((entry) => entry.id)).toEqual(["newer"]);
  });

  it("cuts a batch to the tabs that can come back", () => {
    const stack = [batch("one", [entry("a"), entry("b")])];
    const { batch: taken, dropped } = takeLatest(stack, (tab) => tab.chatId === "b");
    expect(taken?.tabs.map((tab) => tab.chatId)).toEqual(["b"]);
    expect(dropped[0]?.tabs.map((tab) => tab.chatId)).toEqual(["a"]);
  });

  it("brings back a removed project even when it had no tabs open", () => {
    const stack = [batch("removed", [], { removedProject: project("p") })];
    expect(takeLatest(stack, () => false).batch?.removedProject?.id).toBe("p");
  });

  it("has nothing to give from an empty stack", () => {
    expect(takeLatest([], () => true)).toEqual({ stack: [], dropped: [] });
  });
});

describe("closed stack edits", () => {
  it("takes one batch out by id", () => {
    const stack = [batch("1", [entry("a")]), batch("2", [entry("b")])];
    const { batch: taken, stack: rest } = takeBatch(stack, "1");
    expect(taken?.id).toBe("1");
    expect(rest.map((entry) => entry.id)).toEqual(["2"]);
    expect(takeBatch(stack, "missing").batch).toBeUndefined();
  });

  it("takes a chat out of its batch when it is opened some other way", () => {
    const stack = [batch("1", [entry("a"), entry("b")]), batch("2", [entry("c")])];
    const first = takeChat(stack, "b");
    expect(first.tab?.chatId).toBe("b");
    expect(first.stack.map((entry) => entry.tabs.map((tab) => tab.chatId))).toEqual([["a"], ["c"]]);
    const second = takeChat(first.stack, "c");
    expect(second.stack.map((entry) => entry.id)).toEqual(["1"]);
    expect(takeChat(stack, "zzz").tab).toBeUndefined();
  });

  it("forgets deleted chats, and batches left empty by it", () => {
    const stack = [batch("1", [entry("a"), entry("b")]), batch("2", [entry("c")])];
    expect(forgetChats(stack, new Set(["a", "c"])).map((entry) => [entry.id, entry.tabs.map((tab) => tab.chatId)])).toEqual([
      ["1", ["b"]],
    ]);
  });

  it("turns a removed project's batch into an ordinary close once the project is back", () => {
    const stack = [
      batch("removed", [entry("a", "p")], { removedProject: project("p"), cause: "Removed project" }),
      batch("empty", [], { removedProject: project("q") }),
    ];
    const next = projectRestored(projectRestored(stack, "p"), "q");
    expect(next).toHaveLength(1);
    expect(next[0]?.removedProject).toBeUndefined();
  });
});

describe("reopenedTab", () => {
  it("brings a chat back cold, with what its pane held waiting for it", () => {
    const tab = reopenedTab(entry("a", "p1", { provider: "claude", view: { draft: "more", scroll: { top: 10, pinned: false } } }));
    expect(tab).toMatchObject({ chatId: "a", status: "cold", provider: "claude", title: "a" });
    expect(tab.reopened).toEqual({ draft: "more", scroll: { top: 10, pinned: false } });
  });

  it("brings a new-chat page back with its prompt as a prefill", () => {
    const tab = reopenedTab(
      {
        key: "k",
        projectId: "p1",
        connectionId: "local",
        title: "New chat",
        provider: "codex",
        active: true,
        draft: { model: "gpt-5", effort: "low", fastMode: true, mode: "read-only" },
        view: { draft: "write tests", references: ["the plan"] },
      },
      7,
    );
    expect(tab).toMatchObject({ status: "draft", model: "gpt-5", effort: "low", fastMode: true, draftMode: "read-only", provider: "codex" });
    expect(tab.prefill).toEqual({ text: "write tests", references: ["the plan"], nonce: 7 });
  });

  it("brings a workflow back as it was left", () => {
    const workflow = workflowRun();
    const tab = reopenedTab({ key: "k", projectId: "p1", connectionId: "local", title: "Ship it", active: false, workflow });
    expect(tab.workflow).toBe(workflow);
    expect(tab.status).toBe("live");
  });
});

describe("batchLabel", () => {
  it("names one tab by its title, several by count and titles, a removed project by its name", () => {
    expect(batchLabel(batch("1", [entry("Fix login")]))).toBe("Fix login");
    expect(batchLabel(batch("2", [entry("A"), entry("B"), entry("C")]))).toBe("3 chats: A, B, C");
    expect(batchLabel(batch("2", [entry("A"), entry("B")]))).toBe("2 chats: A, B");
    expect(batchLabel(batch("3", [entry("A")], { removedProject: project("klein") }))).toBe("klein");
  });
});

describe("placeReopened", () => {
  it("puts tabs back where they sat in their group, in their old order", () => {
    const a = chatTab("a");
    const b = chatTab("b");
    const c = chatTab("c");
    const x = chatTab("x", "p2");
    const before = [a, b, c, x];
    expect(groupIndexOf(before, "c")).toBe(2);
    expect(groupIndexOf(before, "x")).toBe(0);
    const placed = placeReopened([b, x], [
      { tab: c, groupIndex: 2 },
      { tab: a, groupIndex: 0 },
    ]);
    expect(placed.map((tab) => tab.id)).toEqual(["a", "b", "c", "x"]);
  });

  it("starts a group that's gone again at the end", () => {
    const placed = placeReopened([chatTab("x", "p2")], [{ tab: chatTab("a"), groupIndex: 3 }]);
    expect(placed.map((tab) => tab.id)).toEqual(["x", "a"]);
  });
});

function summary(id: string, projectId = "p1", extra: Partial<ChatSummary> = {}): ChatSummary {
  return { id, projectId, connectionId: "local", provider: "codex", title: `Stored ${id}`, createdAt: 0, updatedAt: 0, messageCount: 2, ...extra };
}

describe("reopenable", () => {
  const world = { tabs: [chatTab("open")], projects: [project("p1")], connectionIds: ["remote"] };

  it("passes over a chat or run open again, and one with nowhere to run", () => {
    const b = batch("b", []);
    expect(reopenable(entry("a"), b, world)).toBe(true);
    expect(reopenable(entry("chat-open"), b, world)).toBe(false);
    expect(reopenable(entry("a", "gone"), b, world)).toBe(false);
    expect(reopenable(entry("a", NO_PROJECT), b, world)).toBe(true);
    expect(reopenable(entry("a", NO_PROJECT, { connectionId: "remote" }), b, world)).toBe(false);
    expect(reopenable(entry("a", "p1", { connectionId: "remote" }), b, world)).toBe(true);
    expect(reopenable(entry("a", "p1", { connectionId: "unplugged" }), b, world)).toBe(false);
  });

  it("lets a removed project's own tabs come back with it", () => {
    const b = batch("b", [], { removedProject: project("gone") });
    expect(reopenable(entry("a", "gone"), b, world)).toBe(true);
  });
});

describe("planReopen", () => {
  it("brings chats back as the store has them now, leaving out ones deleted since or open again", () => {
    const pairs = planReopen([entry("a"), entry("deleted"), entry("chat-open")], {
      open: [chatTab("open")],
      chats: [summary("a", "p1", { title: "Renamed", model: "o4", provider: "claude" }), summary("chat-open")],
    });
    expect(pairs.map((pair) => pair.tab.chatId)).toEqual(["a"]);
    expect(pairs[0]?.tab).toMatchObject({ title: "Renamed", model: "o4", provider: "claude", status: "cold" });
  });

  it("brings no chat back when the store's chats couldn't be read, but still a draft", () => {
    const draft = entry("x", "p1", { draft: { model: null, effort: null }, view: { draft: "hi" } });
    const { chatId: _chat, ...page } = draft;
    expect(planReopen([entry("a"), page], { open: [], chats: undefined }).map((pair) => pair.tab.status)).toEqual(["draft"]);
  });

  it("moves a removed project's tabs to the project it came back as, and drops them when it didn't", () => {
    const entries = [entry("a", "gone"), entry("b", "p1")];
    const chats = [summary("a", "again"), summary("b")];
    const back = planReopen(entries, { open: [], chats, removed: { id: "gone", back: project("again") } });
    expect(back.map((pair) => [pair.entry.projectId, pair.tab.projectId])).toEqual([
      ["again", "again"],
      ["p1", "p1"],
    ]);
    const lost = planReopen(entries, { open: [], chats, removed: { id: "gone", back: undefined } });
    expect(lost.map((pair) => pair.tab.chatId)).toEqual(["b"]);
  });
});

describe("foldClosedWorkflow", () => {
  it("keeps what a run stopped by its close changed, for when it reopens", () => {
    const running = workflowRun({ runId: "run-1", cwd: "/work/p1", go: 1, steps: [{ id: "s1", role: "implement" }] });
    const closed = closedTab({ ...draftTab("p1", "local"), workflow: running }, false)!;
    const stack = [batch("1", [entry("a"), closed]), batch("2", [entry("b")])];
    const changes = [{ path: "src/a.ts", status: "modified" as const, additions: 1, deletions: 0, patch: "" }];

    const next = foldClosedWorkflow(stack, { runId: "run-1", changes });
    expect(next[0]?.tabs[1]?.workflow?.changes).toEqual(changes);
    // Still shown stopped, as its close left it.
    expect(next[0]?.tabs[1]?.workflow?.finished).toEqual({ status: "canceled", error: CLOSED_WHILE_RUNNING });
    expect(next[1]).toBe(stack[1]);
    expect(reopenedTab(next[0]!.tabs[1]!).workflow?.changes).toEqual(changes);
    expect(foldClosedWorkflow(stack, { runId: "other", changes })).toEqual(stack);
  });
});

describe("removedBatch", () => {
  it("stands for a project removed before a reload, with no tabs left to show", () => {
    const removed = removedBatch(project("p"), 5);
    expect(removed).toMatchObject({ closedAt: 5, tabs: [], removedProject: { id: "p" } });
    expect(takeLatest([removed], () => false).batch?.id).toBe(removed.id);
  });
});

describe("oneAtATime", () => {
  it("runs a second reopen only once the first is done, in order", async () => {
    const queue = oneAtATime();
    const order: string[] = [];
    let release!: () => void;
    const first = queue(async () => {
      order.push("first started");
      await new Promise<void>((resolve) => (release = resolve));
      order.push("first done");
    });
    const second = queue(async () => {
      order.push("second");
    });
    await Promise.resolve();
    expect(order).toEqual(["first started"]);
    release();
    await Promise.all([first, second]);
    expect(order).toEqual(["first started", "first done", "second"]);
  });

  it("goes on after one fails", async () => {
    const queue = oneAtATime();
    await expect(queue(() => Promise.reject(new Error("no")))).rejects.toThrow("no");
    let ran = false;
    await queue(async () => {
      ran = true;
    });
    expect(ran).toBe(true);
  });
});
