import { describe, expect, it } from "vitest";
import type { AgentEvent, SubagentInfo } from "@klein-kit/core";
import { applyEvent, getTimelineMeta, restoreTimeline, type TimelineItem } from "../src/renderer/timeline.js";
import { groupTimeline, retryableNotice, splitTurns } from "../src/renderer/workgroups.js";

const base = { provider: "claude" as const, sessionId: "s", timestamp: 0 };

function fold(events: AgentEvent[], items: TimelineItem[] = []): TimelineItem[] {
  return events.reduce((acc, event) => applyEvent(acc, event), items);
}

const notices = (items: TimelineItem[]) =>
  items.filter((item): item is Extract<TimelineItem, { kind: "notice" }> => item.kind === "notice");

describe("timeline notices", () => {
  it("keeps a context handoff visible between turns after reopening a thread", () => {
    const handoff = { from: "claude", to: "codex" };
    const items = restoreTimeline([
      { kind: "user", text: "Start here" },
      { kind: "assistant", text: "Done", streaming: false },
      { kind: "notice", level: "info", message: "Context handoff · Claude Code → Codex", handoff },
    ]);
    const rows = groupTimeline(items);
    expect(retryableNotice(rows)).toBeUndefined();
    expect(getTimelineMeta(items).lastTurnEnd).toBe("done");
    const [first, second] = splitTurns([...rows, { kind: "user", id: "next", text: "Continue" }], true);
    expect(first?.tail).toMatchObject([{ kind: "assistant" }, { kind: "notice", handoff }]);
    expect(second?.user?.text).toBe("Continue");
  });

  it("keeps an MCP server's notice in sight under the reply once the turn is over", () => {
    const events: AgentEvent[] = [
      { ...base, type: "notice", level: "warning", message: "Retrying" },
      { ...base, type: "notice", level: "warning", message: "MCP server \"acme-docs\" needs you to sign in", mcp: { server: "acme-docs", problem: "sign-in" } },
      { ...base, type: "tool.started", tool: { id: "t", name: "Bash", kind: "shell", input: {} } },
      { ...base, type: "tool.completed", toolId: "t", outcome: "success" },
      { ...base, type: "message.completed", text: "Done" },
    ];
    const rows = groupTimeline(fold(events, [{ kind: "user", id: "u", text: "Go" }]));
    const [running] = splitTurns(rows, true);
    expect(running?.work.map((row) => row.kind)).toEqual(["notice", "notice", "group"]);
    const [over] = splitTurns(rows, false);
    expect(over?.work).toMatchObject([{ kind: "notice", message: "Retrying" }, { kind: "group" }]);
    expect(over?.tail).toMatchObject([{ kind: "assistant" }, { kind: "notice", mcp: "acme-docs" }]);
    // A turn stopped before it answered keeps it in sight too.
    const [stopped] = splitTurns(rows.slice(0, -1), false);
    expect(stopped?.tail).toMatchObject([{ kind: "notice", mcp: "acme-docs" }]);
  });

  it("shows a failure reported twice as one row, which keeps Retry", () => {
    const items = fold([
      { ...base, type: "session.error", error: { message: "Codex exited before the turn finished" } },
      { ...base, type: "turn.failed", error: { message: "Codex exited before the turn finished" } },
    ]);
    expect(notices(items)).toEqual([
      expect.objectContaining({ level: "error", message: "Codex exited before the turn finished", retryable: true }),
    ]);
  });

  it("keeps two different failures apart", () => {
    const items = fold([
      { ...base, type: "session.error", error: { message: "stream dropped" } },
      { ...base, type: "turn.failed", error: { message: "usage limit reached" } },
    ]);
    expect(notices(items).map((item) => item.message)).toEqual(["stream dropped", "usage limit reached"]);
  });

  it("updates a keyed status in place within a turn, and starts afresh in the next", () => {
    const retry = (attempt: number): AgentEvent => ({
      ...base,
      type: "notice",
      level: "warning",
      message: `retrying (attempt ${attempt})`,
      key: "claude-retry",
    });
    let items = fold([{ ...base, type: "message.delta", text: "Working" }, retry(1), retry(2), retry(3)]);
    expect(notices(items).map((item) => item.message)).toEqual(["retrying (attempt 3)"]);

    items = [...items, { kind: "user", id: "u2", text: "again" }];
    items = fold([retry(1)], items);
    expect(notices(items).map((item) => item.message)).toEqual(["retrying (attempt 3)", "retrying (attempt 1)"]);
  });

  it("says when a turn stopped at a limit, and offers to continue", () => {
    const items = fold([
      { ...base, type: "message.completed", text: "Here is the first half" },
      {
        ...base,
        type: "turn.completed",
        result: {
          turnId: "t",
          text: "Here is the first half",
          stopReason: "limit",
          stopDetail: "The reply hit the model's output limit and was cut short.",
          stopContinuable: true,
          filesChanged: [],
        },
      },
    ]);
    expect(notices(items)).toEqual([expect.objectContaining({
      level: "warning",
      message: "The reply hit the model's output limit and was cut short.",
      continuable: true,
    })]);
  });

  it("offers no Continue where going on cannot help", () => {
    const items = fold([
      {
        ...base,
        type: "turn.completed",
        result: {
          turnId: "t",
          text: "",
          stopReason: "limit",
          stopDetail: "The context window is full. Compact the chat (/compact) or start a new one.",
          filesChanged: [],
        },
      },
    ]);
    expect(notices(items)).toEqual([expect.objectContaining({ level: "warning" })]);
    expect(notices(items)[0]?.continuable).toBeUndefined();
  });

  it("gives a retried turn that fails the same way its own row", () => {
    const failed = (turnId: string): AgentEvent => ({
      ...base,
      type: "turn.failed",
      turnId,
      error: { message: "usage limit reached" },
    });
    // Retry reuses the prompt's row, so nothing but the turn id sets the two apart.
    const items = fold([
      { ...base, type: "session.error", turnId: "t1", error: { message: "usage limit reached" } },
      failed("t1"),
      failed("t2"),
    ]);
    expect(notices(items)).toEqual([
      expect.objectContaining({ message: "usage limit reached", retryable: true, turnId: "t1" }),
      expect.objectContaining({ message: "usage limit reached", retryable: true, turnId: "t2" }),
    ]);
  });

  it("adds nothing when a turn simply finishes", () => {
    const items = fold([
      { ...base, type: "turn.completed", result: { turnId: "t", text: "", stopReason: "completed", filesChanged: [] } },
    ]);
    expect(notices(items)).toEqual([]);
  });
});

describe("timeline subagents", () => {
  const agent = (background?: boolean): SubagentInfo => ({
    id: "agent-1",
    name: "general-purpose",
    native: true,
    ...(background ? { background } : {}),
  });
  const turnEnd: AgentEvent = {
    ...base,
    type: "turn.completed",
    result: { turnId: "t", text: "", stopReason: "completed", filesChanged: [] },
  };

  it("cancels a foreground agent the turn left running, but not a background one", () => {
    const foreground = fold([{ ...base, type: "subagent.started", subagent: agent() }, turnEnd]);
    expect(foreground[0]).toMatchObject({ kind: "subagent", status: "canceled" });

    const background = fold([{ ...base, type: "subagent.started", subagent: agent(true) }, turnEnd]);
    expect(background[0]).toMatchObject({ kind: "subagent", status: "running", background: true });
    const reported = fold([
      { ...base, type: "subagent.completed", subagent: agent(), outcome: "success", summary: "3 gaps found" },
    ], background);
    expect(reported[0]).toMatchObject({ status: "success", summary: "3 gaps found" });
  });

  it("cancels a background agent when its session ends", () => {
    const items = fold([
      { ...base, type: "subagent.started", subagent: agent(true) },
      turnEnd,
      { ...base, type: "session.ended", reason: "error" },
    ]);
    expect(items[0]).toMatchObject({ kind: "subagent", status: "canceled" });
  });

  it("still shows a background agent's report when its card is gone", () => {
    const items = fold([
      { ...base, type: "subagent.completed", subagent: agent(), outcome: "success", summary: "done" },
    ]);
    expect(items).toEqual([expect.objectContaining({
      kind: "subagent",
      subId: "agent-1",
      name: "general-purpose",
      status: "success",
      summary: "done",
    })]);
  });
});

describe("turn blocks", () => {
  const user: TimelineItem = { kind: "user", id: "u", text: "audit this" };
  const reply: TimelineItem = { kind: "assistant", id: "a", text: "Started an agent.", streaming: false };
  const card = (background: boolean): TimelineItem => ({
    kind: "subagent",
    id: "s",
    subId: "agent-1",
    native: true,
    // A background agent still running when the turn ended, as closing the turn marks it.
    ...(background ? { background: true, outlivedTurn: true } : {}),
    status: "running",
    startedAt: 0,
    items: [],
  });

  it("keeps background agents in turn.work rather than trailing after the final reply", () => {
    const [turn] = splitTurns([user, card(true), reply], false);
    expect(turn?.work.map((row) => row.id)).toEqual(["s"]);
    expect(turn?.tail.map((row) => row.id)).toEqual(["a"]);
  });

  it("pulls a late subagent emitted after the final reply back into turn.work", () => {
    const [turn] = splitTurns([user, reply, card(true)], false);
    expect(turn?.work.map((row) => row.id)).toEqual(["s"]);
    expect(turn?.tail.map((row) => row.id)).toEqual(["a"]);
  });

  it("folds a foreground agent with the rest of the work", () => {
    const [turn] = splitTurns([user, card(false), reply], false);
    expect(turn?.work.map((row) => row.id)).toEqual(["s"]);
  });
});
