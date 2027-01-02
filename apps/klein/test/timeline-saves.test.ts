import type { AgentEvent } from "@klein-kit/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyToTab, draftTab, initialTimeline, type Tab } from "../src/renderer/state.js";
import { onlyAgentProgress, TimelineSaves } from "../src/renderer/timeline-saves.js";
import type { TimelineItem } from "../src/renderer/timeline.js";
import type { TimelineChange } from "../src/shared/timeline-rows.js";
import { noteRows } from "../src/renderer/saved-rows.js";
import { restoreTimeline } from "../src/renderer/timeline.js";
import { Rows } from "./timeline-rows.js";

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
  const writes: { chatId: string; items: TimelineItem[]; change: TimelineChange }[] = [];
  const saved = new Rows();
  const saves = new TimelineSaves(() => tabs, {
    change: async (chatId, change) => {
      const rows = saved.change(chatId, change);
      writes.push({ chatId, items: saved.items(chatId) as TimelineItem[], change });
      return rows;
    },
    whole: async () => {
      throw new Error("not needed");
    },
  });
  const commit = (next: Tab[]) => {
    tabs = next;
    saves.changed();
  };
  const app = {
    saves,
    saved,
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

  it("saves before a new turn, holds off during a short turn, checkpoints a long local turn, and settles on turn end", async () => {
    const app = await outlived();
    app.on("chat", step("a"));
    await vi.advanceTimersByTimeAsync(800);
    expect(app.writes).toEqual([]);
    app.edit((tab) => ({ ...tab, running: true, items: [...tab.items, { kind: "user", id: "u", text: "And this?" }] }));
    expect(app.writes).toHaveLength(1);
    expect(app.last()).toEqual(app.tab().items);
    app.on("chat", step("a"), step());
    // Short turns (< 15 s) do zero mid-turn writes.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(app.writes).toHaveLength(1);
    // Past 15 s, one crash-recovery checkpoint lands; quiet time after does no redundant writes.
    await vi.advanceTimersByTimeAsync(50_000);
    expect(app.writes).toHaveLength(2);
    expect(app.last()).toEqual(app.tab().items);
    app.on("chat", turnEnds);
    await vi.advanceTimersByTimeAsync(700);
    expect(app.writes).toHaveLength(3);
  });

  it("checkpoints steady local running-turn activity every 15 s incrementally so a crash preserves progress, while leaving remote turns to their server", async () => {
    const app = setup();
    // Seed an earlier settled turn first.
    app.on("chat", turnStarts, step(), turnEnds);
    await vi.advanceTimersByTimeAsync(1_000);
    const beforeRows = app.saved.chats.get("chat")!.length;
    app.writes.length = 0;

    // Start a long local turn (60 s of tool steps + partial reply).
    app.edit((tab) => ({ ...tab, running: true, items: [...tab.items, { kind: "user", id: "u2", text: "Long task" }] }));
    for (let i = 0; i < 60; i += 1) {
      app.on("chat", step(undefined, { n: i }));
      await vi.advanceTimersByTimeAsync(1_000);
    }
    app.on("chat", event({ type: "message.delta", text: "Halfway done..." }));
    await vi.advanceTimersByTimeAsync(15_000);

    // About 4-5 checkpoints over 75 s, each incremental (anchored after the earlier settled turn).
    expect(app.writes.length).toBeGreaterThanOrEqual(4);
    expect(app.writes.length).toBeLessThanOrEqual(6);
    expect(app.writes[0]!.change.after).toBeDefined();
    expect(app.writes[0]!.change.rows.length).toBeLessThan(beforeRows + 30);

    // Simulate a crash mid-turn: reload from saved rows and verify progress is preserved cleanly.
    const reloaded = restoreTimeline(structuredClone(app.saved.items("chat")));
    expect(reloaded.some((item) => item.kind === "user" && item.text === "Long task")).toBe(true);
    expect(reloaded.some((item) => item.kind === "assistant" && item.text === "Halfway done..." && item.streaming === false)).toBe(true);
    expect(reloaded.filter((item) => item.kind === "tool")).toHaveLength(61);

    // Remote running turns wait for turn end so hostedLastSeq never advances mid-turn.
    app.writes.length = 0;
    app.edit((tab) => ({ ...tab, connectionId: "remote-1", running: true, items: [...tab.items, { kind: "user", id: "u3", text: "Remote" }] }), "other");
    app.on("other", step());
    await vi.advanceTimersByTimeAsync(60_000);
    expect(app.writes.filter((w) => w.chatId === "other")).toEqual([]);
  });

  it("replaces a checkpointed partial stream in place after a renderer crash without duplicating replies or reasoning", async () => {
    const app = setup();
    app.edit((tab) => ({ ...tab, running: true, items: [{ kind: "user", id: "u1", text: "Work", at: 1, turnId: "t1" }] }));
    app.on(
      "chat",
      event({ type: "reasoning.delta", text: "Thinking part 1. " }),
      event({ type: "message.delta", text: "Gamma-01. Gamma-02. " }),
    );
    await vi.advanceTimersByTimeAsync(16_000);
    expect(app.writes.filter((w) => w.chatId === "chat")).toHaveLength(1);

    // Renderer crashes and reloads from the checkpointed rows while the turn keeps running.
    let reloadedTab: Tab = {
      ...app.tab(),
      items: restoreTimeline(structuredClone(app.saved.items("chat"))),
    };
    expect(reloadedTab.items).toMatchObject([
      { kind: "user", text: "Work" },
      { kind: "reasoning", text: "Thinking part 1. ", streaming: false, partial: true },
      { kind: "assistant", text: "Gamma-01. Gamma-02. ", streaming: false, partial: true },
    ]);

    // Post-reload deltas arrive, a tool runs, then the full completed reasoning and reply land.
    for (const ev of [
      event({ type: "reasoning.delta", text: "part 2." }),
      event({ type: "reasoning.completed", text: "Thinking part 1. part 2." }),
      event({ type: "message.delta", text: "Gamma-03. " }),
      step(),
      event({ type: "message.completed", text: "Gamma-01. Gamma-02. Gamma-03. Final." }),
      // A distinct follow-up message in the same turn must not clobber the completed one.
      event({ type: "message.completed", text: "Second note." }),
      turnEnds,
    ]) {
      reloadedTab = applyToTab(reloadedTab, ev, true);
    }

    const reasoning = reloadedTab.items.filter((item) => item.kind === "reasoning");
    const assistants = reloadedTab.items.filter((item) => item.kind === "assistant");
    expect(reasoning).toEqual([expect.objectContaining({ text: "Thinking part 1. part 2.", streaming: false })]);
    expect(reasoning[0]).not.toHaveProperty("partial");
    expect(assistants.map((item) => item.text)).toEqual(["Gamma-01. Gamma-02. Gamma-03. Final.", "Second note."]);
    expect(assistants[0]).not.toHaveProperty("partial");
    // Preserved position: the replaced reply stays before the tool that arrived later.
    expect(reloadedTab.items.map((item) => item.kind)).toEqual(["user", "reasoning", "assistant", "tool", "assistant"]);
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
    await app.saves.save(app.tab());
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
    const rows = new Rows();
    const write = vi.fn(async (chatId: string, change: TimelineChange) => {
      if (fail) throw new Error("The disk is full.");
      return rows.change(chatId, change);
    });
    const saves = new TimelineSaves(() => [app.tab()], { change: write, whole: async () => undefined });
    app.on("chat", turnStarts, agent("a"), turnEnds);
    await saves.save(app.tab());
    fail = false;
    app.on("chat", step("a"));
    saves.changed();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(write).toHaveBeenCalledTimes(2);
    expect(rows.items("chat")).toEqual(app.tab().items);
  });
});

describe("what a save sends", () => {
  /** Rows that stay keep the ids of the window that saved them. */
  const said = (items: unknown[]) => items.map((item) => ({ ...(item as TimelineItem), id: "" }));
  const prompt = (id: string): TimelineItem => ({ kind: "user", id, text: id });
  const tool = (id: string, output = "ok"): TimelineItem =>
    ({ kind: "tool", id, toolId: "t", name: "Bash", toolKind: "shell", input: {}, output, status: "success" });

  /** The chat as a window finds it after the last one saved `items`. */
  async function reopened(items: TimelineItem[]) {
    const app = setup();
    // The empty chats it starts with.
    await vi.advanceTimersByTimeAsync(1_000);
    app.writes.length = 0;
    app.saved.change("chat", { rows: items.map((item) => ({ item })) });
    const load = () => {
      const saved = app.saved.chats.get("chat")!;
      const read = structuredClone(saved.map((entry) => entry.item)) as TimelineItem[];
      noteRows(read, saved.map((entry) => entry.row));
      return restoreTimeline(read);
    };
    return { ...app, load, show: (next: TimelineItem[]) => app.edit((tab) => ({ ...tab, items: next })) };
  }

  it("is nothing for a chat that was only opened", async () => {
    const app = await reopened([prompt("a"), tool("b"), prompt("c")]);
    app.show(app.load());
    await vi.advanceTimersByTimeAsync(5_000);
    expect(app.writes).toEqual([]);
    // Opened again, with ids of its own.
    app.show(app.load());
    await vi.advanceTimersByTimeAsync(5_000);
    expect(app.writes).toEqual([]);
  });

  it("is the turn that was added", async () => {
    const app = await reopened([prompt("a"), tool("b")]);
    const items = app.load();
    app.show(items);
    app.show([...items, prompt("c"), tool("d")]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(app.writes).toHaveLength(1);
    expect(app.writes[0]!.change).toEqual({ after: app.saved.chats.get("chat")![1]!.row, rows: [{ item: prompt("c") }, { item: tool("d") }] });
    expect(said(app.last()!)).toEqual(said(app.tab().items));
  });

  it("names rows that stay, whatever changes around them", async () => {
    const app = await reopened([prompt("a"), tool("b"), tool("c"), tool("d"), tool("e")]);
    app.show(app.load());
    let seed = 3;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let round = 0; round < 200; round += 1) {
      const items = [...app.tab().items];
      const at = random(items.length + 1);
      const what = random(6);
      if (what === 0) items.splice(at, 0, tool(`new-${round}`));
      else if (what === 1 && items.length > 1) items.splice(at, 1);
      else if (what === 2 && at < items.length) items[at] = { ...items[at]!, turnId: `t-${round}` } as TimelineItem;
      else if (what === 3) items.push(...items.splice(at, 2));
      else if (what === 4) app.show(app.load());
      else items.push(prompt(`p-${round}`));
      if (what !== 4) app.show(items);
      await vi.advanceTimersByTimeAsync(1_000);
      if (what !== 4) expect(said(app.saved.items("chat")), `round ${round}`).toEqual(said(app.tab().items));
      const rows = app.saved.chats.get("chat")!.map((entry) => entry.row);
      expect(rows).toEqual([...rows].sort((a, b) => a - b));
    }
  });

  it("is only the new step of an agent at work", async () => {
    const app = await outlived();
    app.on("chat", step("a", { text: "x".repeat(10_000) }));
    await vi.advanceTimersByTimeAsync(10_000);
    app.writes.length = 0;
    app.on("chat", step("a", { text: "second" }));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(app.last()).toEqual(app.tab().items);
    expect(JSON.stringify(app.writes[0]!.change).length).toBeLessThan(1_500);
  });

  it("tracks saves from the first turn, including a chat reopened with no rows", async () => {
    const app = setup();
    await app.saves.save(app.tab());
    app.edit((tab) => ({ ...tab, items: [prompt("a")] }));
    await app.saves.save(app.tab());
    expect(app.writes.map(({ change }) => change.saves)).toEqual([0, 1]);

    app.saves.forget("chat");
    const items = initialTimeline({ timeline: [], timelineRows: [], timelineSaves: 3, transcript: [{ role: "user", text: "back" }] });
    app.edit((tab) => ({ ...tab, items }));
    await app.saves.save(app.tab());
    expect(app.writes.at(-1)!.change.saves).toBe(3);
  });

  it("takes over once something else saved the chat, and goes on from there", async () => {
    const app = setup();
    const loaded = [prompt("a")];
    noteRows(loaded, [1], 5);
    app.edit((tab) => ({ ...tab, items: restoreTimeline(loaded) }));
    const change = vi.fn(async (_id: string, change: TimelineChange) => {
      if (change.saves === 5) throw new Error("The saved timeline changed.");
      return change.rows.map((_, index) => 10 + index);
    });
    const saves = new TimelineSaves(() => [app.tab()], { change, whole: async () => undefined });
    for (const id of ["b", "c"]) {
      app.edit((tab) => ({ ...tab, items: [...tab.items, prompt(id)] }));
      await saves.save(app.tab());
    }
    const [, taken, next] = change.mock.calls.map(([, change]) => change);
    expect(taken).toEqual({ take: expect.any(Number), rows: [{ item: expect.objectContaining({ text: "a" }) }, { item: expect.objectContaining({ text: "b" }) }] });
    expect(next).toEqual({ saves: taken!.take, after: 11, rows: [{ item: expect.objectContaining({ text: "c" }) }] });
  });

  it("carries the save number forward and never overwrites another window on conflict", async () => {
    const app = setup();
    const loaded = [prompt("a")];
    noteRows(loaded, [1], 5);
    app.edit((tab) => ({ ...tab, items: restoreTimeline(loaded) }));
    const change = vi.fn(async (_id: string, change: TimelineChange) => {
      if (change.saves === 6 || change.take !== undefined) throw new Error("The saved timeline changed.");
      return [2];
    });
    const saves = new TimelineSaves(() => [app.tab()], { change, whole: async () => undefined });
    for (const id of ["b", "c", "d"]) {
      app.edit((tab) => ({ ...tab, items: [...tab.items, prompt(id)] }));
      await saves.save(app.tab());
    }
    // What it lacks is for the store to tell: it is asked each time.
    expect(change.mock.calls.map(([, change]) => change.saves ?? "take")).toEqual([5, 6, "take", 6, "take"]);
  });

  it("is everything once the rows were changed by something else", async () => {
    const app = await reopened([prompt("a"), tool("b")]);
    const items = app.load();
    app.show(items);
    await vi.advanceTimersByTimeAsync(1_000);
    app.saved.change("chat", { rows: [{ item: prompt("other") }] });
    app.show([...items, prompt("c")]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(app.saved.items("chat")).toEqual(app.tab().items);
    app.show([...app.tab().items, prompt("d")]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(app.writes.at(-1)!.change.rows).toHaveLength(1);
  });

  it("is the whole timeline for a background service from before rows", async () => {
    const app = setup();
    const whole = vi.fn(async (_chatId: string, _items: TimelineItem[]) => undefined);
    const change = vi.fn(async (): Promise<number[]> => {
      throw new Error("Error invoking remote method 'timeline:change': Error: No handler registered for 'timeline:change'");
    });
    const saves = new TimelineSaves(() => [app.tab()], { change, whole });
    app.edit((tab) => ({ ...tab, items: [prompt("a")] }));
    await saves.save(app.tab());
    app.edit((tab) => ({ ...tab, items: [prompt("a"), prompt("b")] }));
    await saves.save(app.tab());
    expect(change).toHaveBeenCalledTimes(1);
    expect(whole.mock.calls.map(([, items]) => items.length)).toEqual([1, 2]);
  });

  it("is sent again after a failure when nothing else changed, in a chat of any length", async () => {
    const app = setup();
    const rows = new Rows();
    let fail = true;
    const saves = new TimelineSaves(() => [app.tab()], {
      change: async (chatId, change) => {
        if (fail) throw new Error("database is locked");
        return rows.change(chatId, change);
      },
      whole: async () => undefined,
    });
    // Past the most that is saved, so what is saved isn't the tab's own list.
    app.edit((tab) => ({ ...tab, items: [prompt("a"), ...Array.from({ length: 2_500 }, (_, i) => tool(`t${i}`))] }));
    await saves.save(app.tab());
    fail = false;
    await saves.save(app.tab());
    expect(rows.items("chat").length).toBeGreaterThan(1_000);
    expect(saves.save(app.tab())).toBeUndefined();
  });

  it("waits for the last queued save on quit and releases the rows of a closed chat", async () => {
    const app = setup();
    const rows = new Rows();
    let finish!: () => void;
    const wait = new Promise<void>((resolve) => { finish = resolve; });
    const change = vi.fn(async (chatId: string, change: TimelineChange) => {
      await wait;
      return rows.change(chatId, change);
    });
    const saves = new TimelineSaves(() => [app.tab()], { change, whole: async () => undefined });
    void saves.save(app.tab());
    app.edit((tab) => ({ ...tab, items: [prompt("later")] }));
    void saves.save(app.tab());
    const flush = saves.save(app.tab());
    saves.forget("chat");
    finish();
    await flush;
    expect(rows.items("chat")).toEqual(app.tab().items);
    await saves.save(app.tab());
    expect(change).toHaveBeenCalledTimes(3);
  });

  it("sends one save at a time, and of those that wait only the last", async () => {
    const app = setup();
    const rows = new Rows();
    const waiting: Array<() => void> = [];
    const saves = new TimelineSaves(() => [app.tab()], {
      change: async (chatId, change) => {
        await new Promise<void>((resolve) => waiting.push(resolve));
        return rows.change(chatId, change);
      },
      whole: async () => undefined,
    });
    for (const id of ["a", "b", "c", "d"]) {
      app.edit((tab) => ({ ...tab, items: [...tab.items, prompt(id)] }));
      void saves.save(app.tab());
    }
    expect(waiting).toHaveLength(1);
    waiting.shift()!();
    await vi.advanceTimersByTimeAsync(0);
    expect(waiting).toHaveLength(1);
    waiting.shift()!();
    await vi.advanceTimersByTimeAsync(0);
    expect(waiting).toHaveLength(0);
    expect(rows.items("chat")).toEqual(app.tab().items);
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
