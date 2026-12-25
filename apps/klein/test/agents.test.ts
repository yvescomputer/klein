import { describe, expect, it } from "vitest";
import type { AgentEvent } from "@klein-kit/core";
import type { FileDiffStatus } from "../src/shared/ipc.js";
import { backgroundAgents, dockSummary, listAgents, sortAgents, turnAgentSummary } from "../src/renderer/agents.js";
import { chatFiles } from "../src/renderer/chat-files.js";
import { revealId } from "../src/renderer/find-reveal.js";
import { applyEvent, type TimelineItem } from "../src/renderer/timeline.js";
import { groupTimeline, splitTurns, type SubagentItem } from "../src/renderer/workgroups.js";

function agent(id: string, extra: Partial<SubagentItem> = {}): SubagentItem {
  const settled = extra.status !== "running";
  return { kind: "subagent", id, subId: id, native: true, status: "success", startedAt: 0, ...(settled ? { endedAt: 10 } : {}), items: [], ...extra };
}

function agentsOf(items: TimelineItem[], running = false) {
  return listAgents(splitTurns(groupTimeline(items), running));
}

describe("listAgents", () => {
  it("finds every agent, nested ones too, with the folds each sits behind", () => {
    const inner = agent("inner");
    const outer = agent("outer", { items: [inner] });
    const entries = agentsOf([
      { kind: "user", id: "u1", text: "go", at: 0, turnId: "t1" },
      outer,
      { kind: "assistant", id: "a1", text: "done", streaming: false },
    ]);
    expect(entries.map((entry) => entry.item.id)).toEqual(["outer", "inner"]);
    expect(entries[0]?.chain).toEqual([revealId.turn("u1")]);
    expect(entries[1]?.chain).toEqual([revealId.turn("u1"), revealId.agent("outer")]);
    expect(entries[1]?.parent?.id).toBe("outer");
  });

  it("puts running agents first, then the rest newest first", () => {
    const entries = agentsOf([
      agent("old", { endedAt: 5 }),
      agent("live", { status: "running" }),
      agent("new", { endedAt: 50 }),
    ]);
    expect(sortAgents(entries).map((entry) => entry.item.id)).toEqual(["live", "new", "old"]);
  });
});

describe("background shells", () => {
  it("keep their kind on the card", () => {
    const items = [
      { type: "subagent.started", subagent: { id: "bash-1", native: true, task: "Typecheck", background: true, kind: "shell" } },
      { type: "subagent.completed", subagent: { id: "bash-1", native: true, kind: "shell" }, outcome: "success" },
    ].reduce<TimelineItem[]>(
      (acc, event, index) => applyEvent(acc, { provider: "claude", sessionId: "s", timestamp: index, ...event } as AgentEvent),
      [],
    );
    expect(items).toEqual([expect.objectContaining({ kind: "subagent", agentKind: "shell", status: "success", task: "Typecheck" })]);
  });

  it("always stay in turn.work before the reply — never trailing after it — and surface in the background dock while running", () => {
    const shell = (id: string) => ({ id, native: true, task: id, background: true, kind: "shell" });
    const items = [
      { type: "turn.started", turnId: "t1" },
      { type: "subagent.started", subagent: shell("done") },
      { type: "subagent.completed", subagent: shell("done"), outcome: "success" },
      { type: "subagent.started", subagent: shell("live") },
      { type: "message.completed", text: "All set." },
      { type: "turn.completed", turnId: "t1", result: { stopReason: "completed" } },
    ].reduce<TimelineItem[]>(
      (acc, event, index) => applyEvent(acc, { provider: "claude", sessionId: "s", timestamp: index, ...event } as AgentEvent),
      [{ kind: "user", id: "u1", text: "go", at: 0, turnId: "t1" }],
    );
    const turns = splitTurns(groupTimeline(items), false);
    const [turn] = turns;
    expect(turn?.work.map((row) => (row.kind === "subagent" ? row.subId : row.kind))).toEqual(["done", "live"]);
    expect(turn?.tail.map((row) => (row.kind === "subagent" ? row.subId : row.kind))).toEqual(["assistant"]);
    expect(backgroundAgents(turns, false).map((entry) => entry.item.subId)).toEqual(["live"]);
    // The turn's line never counts commands, only agents.
    expect(turnAgentSummary(turn!.work)).toBeUndefined();
    expect(turnAgentSummary([...turn!.work, agent("a"), agent("b", { status: "running" })])).toBe("2 agents · 1 running");
  });
});

describe("backgroundAgents and summaries", () => {
  it("hides active-turn subagents while the turn runs, but keeps earlier turns' running background tasks in the dock", () => {
    const turns = splitTurns(
      groupTimeline([
        { kind: "user", id: "u1", text: "first", at: 0, turnId: "t1" },
        agent("bg-1", { background: true, outlivedTurn: true, status: "running", agentKind: "shell" }),
        { kind: "assistant", id: "a1", text: "Started.", streaming: false },
        { kind: "user", id: "u2", text: "second", at: 10, turnId: "t2" },
        agent("cur-1", { status: "running" }),
      ]),
      true,
    );
    expect(backgroundAgents(turns, true).map((entry) => entry.item.id)).toEqual(["bg-1"]);
    expect(backgroundAgents(turns, false).map((entry) => entry.item.id)).toEqual(["bg-1", "cur-1"]);
  });

  it("excludes nested running subagents when their parent is already running", () => {
    const nested = agent("child", { status: "running" });
    const parent = agent("parent", { status: "running", items: [nested] });
    const turns = splitTurns(groupTimeline([{ kind: "user", id: "u1", text: "go", at: 0 }, parent]), false);
    expect(backgroundAgents(turns, false).map((entry) => entry.item.id)).toEqual(["parent"]);
  });

  it("formats dockSummary cleanly for running, mixed, finished and failed states", () => {
    const entry = (item: SubagentItem) => ({ item, chain: [] });
    expect(dockSummary([entry(agent("a", { status: "running" })), entry(agent("b", { status: "running" }))])).toBe(
      "2 agents running",
    );
    expect(
      dockSummary([
        entry(agent("a", { status: "running" })),
        entry(agent("b", { status: "running", agentKind: "shell" })),
      ]),
    ).toBe("1 agent, 1 command running");
    expect(dockSummary([entry(agent("a", { status: "running" })), entry(agent("b", { status: "success" }))])).toBe(
      "2 agents · 1 running",
    );
    expect(dockSummary([entry(agent("a", { status: "error" })), entry(agent("b", { status: "success" }))])).toBe(
      "1 failed · 1 finished",
    );
    expect(dockSummary([entry(agent("a", { status: "success" })), entry(agent("b", { status: "success" }))])).toBe(
      "2 agents finished",
    );
  });
});

describe("chatFiles", () => {
  const changes = (id: string, files: [string, FileDiffStatus, number, number][], reverted = false): TimelineItem => ({
    kind: "changes",
    id,
    turnId: id,
    files: files.map(([path, status, additions, deletions]) => ({ path, status, additions, deletions, patch: "" })),
    source: "git",
    restorable: true,
    ...(reverted ? { reverted: true } : {}),
  });

  it("sums a file over its turns, keeps it created, newest touch first", () => {
    const files = chatFiles([
      changes("t1", [["a.ts", "added", 10, 0], ["b.ts", "modified", 2, 1]]),
      changes("t2", [["a.ts", "modified", 3, 2]]),
    ]);
    expect(files).toEqual([
      { path: "a.ts", status: "added", additions: 13, deletions: 2 },
      { path: "b.ts", status: "modified", additions: 2, deletions: 1 },
    ]);
  });

  it("drops a file created then deleted, and reverted turns", () => {
    const files = chatFiles([
      changes("t1", [["tmp.ts", "added", 4, 0]]),
      changes("t2", [["tmp.ts", "deleted", 0, 4]]),
      changes("t3", [["c.ts", "modified", 1, 1]], true),
    ]);
    expect(files).toEqual([]);
  });
});
