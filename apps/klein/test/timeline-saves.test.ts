import type { AgentEvent } from "@klein-kit/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyToTab, draftTab, type Tab } from "../src/renderer/state.js";
import { agentSaveInterval, onlyAgentProgress, TimelineSaves } from "../src/renderer/timeline-saves.js";
import type { TimelineItem } from "../src/renderer/timeline.js";

const event = (fields: Record<string, unknown>) =>
  ({ provider: "claude", sessionId: "s", timestamp: 1, ...fields }) as unknown as AgentEvent;
const agent = (id: string) => event({ type: "subagent.started", subagent: { id, native: true, background: true } });
const agentEnds = (id: string, summary = "Done.") =>
  event({ type: "subagent.completed", subagent: { id, native: true }, outcome: "success", summary });
const turnStarts = event({ type: "turn.started", turnId: "t" });
const turnEnds = event({ type: "turn.completed", turnId: "t", result: { stopReason: "end_turn", text: "" } });
let tools = 0;
const step = (subagentId?: string, input: unknown = {}) =>
  event({ type: "tool.started", ...(subagentId !== undefined ? { subagentId } : {}), tool: { id: `tool-${tools += 1}`, name: "Bash", kind: "shell", input } });

function setup() {
  let tabs: Tab[] = [];
  const writes: { chatId: string; items: TimelineItem[] }[] = [];
  const saves = new TimelineSaves(() => tabs, async (chatId, items) => {
    writes.push({ chatId, items });
  });
  const commit = (next: Tab[]) => {
    tabs = next;
    saves.changed();
  };
  const app = {
    saves,
    writes,
    commit,
    tab: (chatId = "chat") => tabs.find((entry) => entry.chatId === chatId)!,
    edit: (update: (tab: Tab) => Tab, chatId = "chat") =>
      commit(tabs.map((tab) => (tab.chatId === chatId ? update(tab) : tab))),
    on: (chatId: string, ...events: AgentEvent[]) =>
      app.edit((tab) => events.reduce((now, next) => applyToTab(now, next, true), tab), chatId),
    last: () => writes.at(-1)?.items,
  };
  const open = (chatId: string): Tab => ({ ...draftTab("p", "local"), chatId, provider: "claude", status: "live", items: [] });
  commit([open("chat"), open("other")]);
  return app;
}

/** A chat whose turn has ended and been saved, with two agents still at work. */
async function outlived() {
  const app = setup();
  app.on("chat", turnStarts, agent("a"), agent("b"));
  app.on("chat", turnEnds);
  await vi.advanceTimersByTimeAsync(1_000);
  app.writes.length = 0;
  return app;
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("saving a chat whose agents outlive its turn", () => {
  it("saves steady agent activity every 10 s, not every round", async () => {
    const app = await outlived();
    for (let i = 0; i < 120; i += 1) {
      app.on("chat", step(i % 2 ? "a" : "b"));
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(app.writes.length).toBeGreaterThanOrEqual(5);
    expect(app.writes.length).toBeLessThanOrEqual(6);
  });

  it("saves the last activity of agents that go quiet", async () => {
    const app = await outlived();
    app.on("chat", step("a"));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(app.writes).toEqual([]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(app.last()).toEqual(app.tab().items);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(app.writes).toHaveLength(1);
  });

  it("saves within a round when an agent ends, the last one or not", async () => {
    const app = await outlived();
    for (const id of ["a", "b"]) {
      app.on("chat", step(id));
      await vi.advanceTimersByTimeAsync(800);
      app.writes.length = 0;
      app.on("chat", agentEnds(id));
      await vi.advanceTimersByTimeAsync(700);
      expect(app.writes).toHaveLength(1);
      expect(app.last()).toEqual(app.tab().items);
    }
  });

  it("saves before a new turn, which itself waits for its end", async () => {
    const app = await outlived();
    app.on("chat", step("a"));
    await vi.advanceTimersByTimeAsync(800);
    expect(app.writes).toEqual([]);
    app.edit((tab) => ({ ...tab, running: true, items: [...tab.items, { kind: "user", id: "u", text: "And this?" }] }));
    expect(app.writes).toHaveLength(1);
    expect(app.last()).toEqual(app.tab().items);
    app.on("chat", step("a"), step());
    await vi.advanceTimersByTimeAsync(60_000);
    expect(app.writes).toHaveLength(1);
    app.on("chat", turnEnds);
    await vi.advanceTimersByTimeAsync(700);
    expect(app.writes).toHaveLength(2);
  });

  it("saves anything else in the chat within a round", async () => {
    const app = await outlived();
    const changes: ((tab: Tab) => Tab)[] = [
      (tab) => ({ ...tab, items: [...tab.items, { kind: "notice", id: "n", level: "info", message: "Renamed." }] }),
      (tab) => applyToTab(tab, event({ type: "permission.requested", request: { id: "p", kind: "command", title: "Run it?" } }), true),
      (tab) => applyToTab(tab, event({ type: "permission.resolved", requestId: "p", behavior: "allow" }), true),
      (tab) => applyToTab(tab, event({ type: "permission.requested", subagentId: "a", request: { id: "q", kind: "command", title: "Run it?" } }), true),
      (tab) => applyToTab(tab, event({ type: "permission.resolved", subagentId: "a", requestId: "q", behavior: "allow" }), true),
      (tab) => applyToTab(tab, agent("c"), true),
      // Going back in the chat takes rows off its end.
      (tab) => ({ ...tab, items: tab.items.slice(0, -1) }),
    ];
    for (const change of changes) {
      app.on("chat", step("a"));
      app.edit(change);
      app.writes.length = 0;
      await vi.advanceTimersByTimeAsync(700);
      expect(app.last()).toEqual(app.tab().items);
    }
  });

  it("does not hold off another chat's save", async () => {
    const app = await outlived();
    app.on("chat", step("a"));
    await vi.advanceTimersByTimeAsync(3_000);
    app.on("other", turnStarts, step(), turnEnds);
    await vi.advanceTimersByTimeAsync(700);
    expect(app.writes.map((write) => write.chatId)).toEqual(["other"]);
  });

  it("saves when the window hides, the tab closes or the app asks", async () => {
    const app = await outlived();
    app.on("chat", step("a"));
    await vi.advanceTimersByTimeAsync(800);
    app.saves.saveHeld();
    expect(app.last()).toEqual(app.tab().items);
    app.saves.saveHeld();
    expect(app.writes).toHaveLength(1);

    // Closing and quitting go through save(), whatever waits.
    app.on("chat", step("a"));
    void app.saves.save(app.tab());
    expect(app.writes).toHaveLength(2);
    app.saves.forget("chat");
    app.commit([app.tab("other")]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(app.writes).toHaveLength(2);
  });

  it("saves what a chat held when its session is let go", async () => {
    const app = await outlived();
    app.on("chat", step("a"));
    await vi.advanceTimersByTimeAsync(800);
    const { items } = app.tab();
    app.edit((tab) => ({ ...tab, status: "cold", items: [] }));
    expect(app.last()).toEqual(items);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(app.writes).toHaveLength(1);
  });

  it("does not wait once the connection is lost", async () => {
    const app = await outlived();
    app.on("chat", step("a"));
    await vi.advanceTimersByTimeAsync(800);
    app.edit((tab) => ({ ...tab, ended: true }));
    await vi.advanceTimersByTimeAsync(700);
    expect(app.last()).toEqual(app.tab().items);
  });

  it("keeps saving after a failed save", async () => {
    let fail = true;
    const app = setup();
    const write = vi.fn(async () => {
      if (fail) throw new Error("The disk is full.");
    });
    const saves = new TimelineSaves(() => [app.tab()], write);
    app.on("chat", turnStarts, agent("a"), turnEnds);
    await saves.save(app.tab());
    fail = false;
    app.on("chat", step("a"));
    saves.changed();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(write).toHaveBeenCalledTimes(2);
  });
});

describe("agentSaveInterval", () => {
  const chat = (characters: number): TimelineItem[] => [{ kind: "assistant", id: "x", text: "x".repeat(characters), streaming: false }];

  it("grows with the chat, between 10 and 30 s", () => {
    expect(agentSaveInterval([])).toBe(10_000);
    expect(agentSaveInterval(chat(1_000_000))).toBe(10_000);
    expect(agentSaveInterval(chat(4_000_000)) / 1_000).toBeCloseTo(20, 1);
    expect(agentSaveInterval(chat(25_000_000))).toBe(30_000);
  });

  it("counts text wherever it is in a row", () => {
    const tab = [agent("a"), step("a", { edits: [{ text: "x".repeat(4_000_000) }] })]
      .reduce((now, next) => applyToTab(now, next, true), draftTab("p", "local"));
    expect(agentSaveInterval(tab.items) / 1_000).toBeCloseTo(20, 1);
  });
});

describe("onlyAgentProgress", () => {
  it("sees an agent's own agent ending, however deep", () => {
    const fold = (tab: Tab, ...events: AgentEvent[]) => events.reduce((now, next) => applyToTab(now, next, true), tab);
    const before = fold(draftTab("p", "local"), agent("a"), { ...agent("deep"), subagentId: "a" } as AgentEvent);
    expect(onlyAgentProgress(before.items, fold(before, step("deep")).items)).toBe(true);
    expect(onlyAgentProgress(before.items, fold(before, agentEnds("deep")).items)).toBe(false);
  });
});
