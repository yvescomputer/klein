import { describe, expect, it } from "vitest";
import {
  applyThreadCard,
  coldTab,
  draftTab,
  familyCut,
  insertStartedChat,
  placeHostedChat,
  renameThreadCard,
  seedTimeline,
  subthreadGroups,
  subthreadRows,
  visibleGroupTabs,
  withSubthreads,
  type Tab,
} from "../src/renderer/state.js";
import { legacyOrigin, restoreTimeline } from "../src/renderer/timeline.js";
import type { ThreadReport } from "../src/shared/ipc.js";

function chatTab(chatId: string, projectId = "p", startedBy?: string): Tab {
  return { ...draftTab(projectId, "local"), chatId, status: "live", ...(startedBy !== undefined ? { startedBy } : {}) };
}

const ids = (tabs: Tab[]) => tabs.map((tab) => tab.chatId);

describe("paired client prompts", () => {
  it("places the chat once under its project and preserves the foreground draft and existing session", () => {
    const draft = draftTab("other", "local");
    const previous = chatTab("old");
    const chat = { id: "new", projectId: "p", connectionId: "local", title: "Improve UI",
      provider: "antigravity" as const, messageCount: 1, createdAt: 1, updatedAt: 2 };
    const next = placeHostedChat([previous, draft], chat);
    expect(ids(next)).toEqual(["old", "new", undefined]);
    expect(next[1]).toMatchObject({ unread: true, provider: "antigravity", title: chat.title, status: "cold" });
    expect(next[2]).toBe(draft);
    expect(placeHostedChat(next, chat)).toBe(next);
    expect(placeHostedChat(next, { ...chat, id: "old" })).toBe(next);
    expect(placeHostedChat(next, { ...chat, id: "archived", archived: true })).toBe(next);
  });
});

describe("threads an agent started", () => {
  it("open under the chat that started them, after the ones it started before", () => {
    const tabs = [chatTab("root"), chatTab("a", "p", "root"), chatTab("other")];
    expect(ids(insertStartedChat(tabs, chatTab("b", "p", "root")))).toEqual(["root", "a", "b", "other"]);
    // With no tab for that chat, with their project's tabs.
    expect(ids(insertStartedChat([chatTab("x", "q"), chatTab("y")], chatTab("b", "q", "gone")))).toEqual(["x", "b", "y"]);
  });

  it("follow the chat that started them, wherever a sort put them", () => {
    const tabs = [chatTab("a", "p", "root"), chatTab("x"), chatTab("root"), chatTab("b", "p", "root"), chatTab("orphan", "p", "gone")];
    expect(ids(withSubthreads(tabs))).toEqual(["x", "root", "a", "b", "orphan"]);
    // Nothing to move: the same order.
    expect(ids(withSubthreads([chatTab("x"), chatTab("y")]))).toEqual(["x", "y"]);
  });

  it("are drawn nested only right under the chat that started them", () => {
    const root = chatTab("root");
    const a = chatTab("a", "p", "root");
    const b = chatTab("b", "p", "root");
    const rowsOf = (tabs: Tab[]) => Object.fromEntries([...subthreadRows(tabs)].map(([id, place]) => [tabs.find((tab) => tab.id === id)!.chatId, place]));
    expect(rowsOf([root, a, b])).toEqual({ a: "mid", b: "last" });
    expect(rowsOf([root, a, chatTab("x"), b])).toEqual({ a: "last" });
    // Its starter closed or hidden: a row like any other.
    expect(rowsOf([a, b])).toEqual({});
    expect(rowsOf([b, root])).toEqual({});
  });

  it("aren't cut off from their starter by Show more", () => {
    const tabs = [chatTab("x"), chatTab("root"), chatTab("a", "p", "root"), chatTab("b", "p", "root"), chatTab("y")];
    const rows = subthreadRows(tabs);
    expect(familyCut(tabs, 3, rows)).toBe(4);
    expect(familyCut(tabs, 2, rows)).toBe(4);
    expect(familyCut(tabs, 1, rows)).toBe(1);
    expect(familyCut(tabs, 9, rows)).toBe(5);
  });

  it("group and hide nested subthreads when their parent is collapsed", () => {
    const root = chatTab("root");
    const a = chatTab("a", "p", "root");
    const b = chatTab("b", "p", "root");
    const x = chatTab("x");
    const detached = chatTab("c", "p", "root");
    const groups = subthreadGroups([root, a, b, x, detached]);
    expect(groups.get("root")?.map((tab) => tab.chatId)).toEqual(["a", "b"]);
    expect(ids(visibleGroupTabs([root, a, b, x, detached], new Set()))).toEqual(["root", "x", "c"]);
    expect(ids(visibleGroupTabs([root, a, b, x, detached], new Set(["root"])))).toEqual(["root", "a", "b", "x", "c"]);
    // Orphans whose starter isn't above them stay visible.
    expect(ids(visibleGroupTabs([a, b], new Set()))).toEqual(["a", "b"]);
  });

  it("show messages from other threads as theirs, also ones saved before they said so", () => {
    expect(legacyOrigin("From “Fix login”:\n\nRebase please", "[Message from the agent in the Klein thread “Fix login” (id c-1), not from the user.]\n\nRebase please")).toEqual({
      text: "Rebase please",
      from: { chatId: "c-1", title: "Fix login" },
    });
    expect(legacyOrigin("Threads reported back:\n“Review” finished.")).toEqual({ text: "“Review” finished.", from: { title: "Review", report: true } });
    expect(legacyOrigin("Threads reported back:\n“A” finished.\n“B” failed.")?.from).toEqual({ title: "2 threads", report: true });
    expect(legacyOrigin("Just a prompt")).toBeUndefined();
    expect(legacyOrigin("Review it", "[This thread was started by the agent in the Klein thread “Ship it” (id c-2), not by the user.]\n\nReview it")).toEqual({
      text: "Review it",
      from: { chatId: "c-2", title: "Ship it" },
    });
    const [seeded] = seedTimeline([{ role: "user", text: "From “Fix login”:\n\nhi" }]);
    expect(seeded).toMatchObject({ kind: "user", text: "hi", from: { title: "Fix login" } });
    const [restored] = restoreTimeline([{ kind: "user", id: "u", text: "Threads reported back:\n“R” finished." }]);
    expect(restored).toMatchObject({ text: "“R” finished.", from: { title: "R", report: true } });
    const [current] = seedTimeline([{ role: "user", text: "hi", from: { chatId: "c", title: "T" } }]);
    expect(current).toMatchObject({ text: "hi", from: { chatId: "c", title: "T" } });
  });

  it("keep who started them when restored", () => {
    const tab = coldTab(
      { id: "t", projectId: "p", connectionId: "local", chatId: "a" },
      { id: "a", projectId: "p", connectionId: "local", provider: "codex", title: "A", createdAt: 0, updatedAt: 0, messageCount: 2, startedBy: "root" },
    );
    expect(tab.startedBy).toBe("root");
  });
});

describe("applyThreadCard", () => {
  const report: ThreadReport = {
    chatId: "child",
    parentChatId: "root",
    provider: "claude",
    model: "opus",
    title: "Review auth",
    task: "Review the auth changes",
    status: "running",
    startedAt: 10,
  };

  it("adds a card that opens the thread, then keeps it in step", () => {
    const added = applyThreadCard([], report);
    expect(added[0]).toMatchObject({
      kind: "subagent",
      subId: "child",
      agentKind: "thread",
      background: true,
      name: "Review auth",
      status: "running",
      chat: { id: "child", provider: "claude", model: "opus" },
    });
    const done = applyThreadCard(added, { ...report, status: "completed", endedAt: 20, summary: "VERDICT: REVISE", verdict: "revise" });
    expect(done).toHaveLength(1);
    expect(done[0]).toMatchObject({ status: "success", endedAt: 20, summary: "VERDICT: REVISE", task: "Review the auth changes · Revise" });
    const again = applyThreadCard(done, { ...report, status: "running" });
    expect(again[0]).not.toHaveProperty("endedAt");
    expect(again[0]).not.toHaveProperty("summary");
  });

  it("takes the thread's new title", () => {
    const added = applyThreadCard([], report);
    expect(renameThreadCard(added, "child", "PONG3")[0]).toMatchObject({ name: "PONG3" });
    expect(renameThreadCard(added, "elsewhere", "x")).toBe(added);
  });
});
