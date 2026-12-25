import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentEvent } from "@klein-kit/core";
import type { EventEnvelope, WorkflowUpdate } from "../src/shared/ipc.js";
import { createSessionEventBatcher, createWorkflowUpdateBatcher } from "../src/main/event-batcher.js";

const base = (sessionId: string) => ({
  provider: "claude" as const,
  sessionId,
  timestamp: 1_000,
});

const delta = (sessionId: string, text: string, extra?: { turnId?: string; subagentId?: string }): EventEnvelope => ({
  sessionId,
  event: { ...base(sessionId), ...extra, type: "message.delta", text },
});

const toolOut = (sessionId: string, toolId: string, chunk: string, subagentId?: string): EventEnvelope => ({
  sessionId,
  event: {
    ...base(sessionId),
    ...(subagentId !== undefined ? { subagentId } : {}),
    type: "tool.output",
    toolId,
    chunk,
  },
});

const wfDelta = (runId: string, stepId: string, text: string, extra?: { go?: number; subagentId?: string }): WorkflowUpdate => ({
  runId,
  ...(extra?.go !== undefined ? { go: extra.go } : {}),
  event: {
    type: "agent",
    stepId,
    event: {
      ...base("s"),
      ...(extra?.subagentId !== undefined ? { subagentId: extra.subagentId } : {}),
      type: "message.delta",
      text,
    } satisfies AgentEvent,
  },
});

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("createSessionEventBatcher", () => {
  it("flushes the first token of a turn immediately (0ms) and coalesces subsequent deltas per frame", () => {
    const batches: EventEnvelope[][] = [];
    const batcher = createSessionEventBatcher((batch) => batches.push(batch), { intervalMs: 16 });

    for (let token = 0; token < 20; token += 1) {
      for (let agent = 0; agent < 10; agent += 1) {
        batcher.push(delta(`s-${agent}`, `${token},`));
      }
    }

    // First delta of each of the 10 sessions flushes immediately on the leading edge (0ms).
    expect(batches).toHaveLength(10);
    expect(batches[0]).toHaveLength(1);
    expect(batches[0]?.[0]?.event).toMatchObject({ type: "message.delta", text: "0," });

    // Tokens 1..19 across all 10 sessions coalesce into a single 16ms frame batch.
    vi.advanceTimersByTime(16);
    expect(batches).toHaveLength(11);
    expect(batches[10]).toHaveLength(10);
    expect(batches[10]?.[0]?.event).toMatchObject({
      type: "message.delta",
      text: Array.from({ length: 19 }, (_, i) => `${i + 1},`).join(""),
    });
  });

  it("resets leading-edge delivery on turn boundaries and after idle gaps", () => {
    const batches: EventEnvelope[][] = [];
    const batcher = createSessionEventBatcher((batch) => batches.push(batch), { intervalMs: 16 });

    batcher.push({ sessionId: "s1", event: { ...base("s1"), type: "turn.started", turnId: "t1" } });
    expect(batches).toHaveLength(1);

    // First delta of turn 1 flushes at 0ms.
    batcher.push(delta("s1", "hi", { turnId: "t1" }));
    expect(batches).toHaveLength(2);
    expect(batches[1]?.[0]?.event).toMatchObject({ text: "hi" });

    // Second delta within 16ms is buffered.
    batcher.push(delta("s1", "!", { turnId: "t1" }));
    expect(batches).toHaveLength(2);
    vi.advanceTimersByTime(16);
    expect(batches).toHaveLength(3);
    expect(batches[2]?.[0]?.event).toMatchObject({ text: "!" });

    // After an idle gap >= intervalMs, the next delta flushes at 0ms again.
    vi.advanceTimersByTime(20);
    batcher.push(delta("s1", " again", { turnId: "t1" }));
    expect(batches).toHaveLength(4);
    expect(batches[3]?.[0]?.event).toMatchObject({ text: " again" });

    // New turn also resets leading-edge immediately without waiting for an idle gap.
    batcher.push({
      sessionId: "s1",
      event: {
        ...base("s1"),
        type: "turn.completed",
        turnId: "t1",
        result: { turnId: "t1", stopReason: "completed", text: "", filesChanged: [], usage: {} },
      },
    });
    batcher.push({ sessionId: "s1", event: { ...base("s1"), type: "turn.started", turnId: "t2" } });
    batcher.push(delta("s1", "t2-first", { turnId: "t2" }));
    expect(batches.at(-1)?.[0]?.event).toMatchObject({ text: "t2-first" });
  });

  it("flushes first reasoning.delta and first message.delta independently at 0ms", () => {
    const batches: EventEnvelope[][] = [];
    const batcher = createSessionEventBatcher((batch) => batches.push(batch), { intervalMs: 16 });

    batcher.push({ sessionId: "s1", event: { ...base("s1"), type: "turn.started", turnId: "t1" } });
    // First reasoning token flushes at 0ms.
    batcher.push({ sessionId: "s1", event: { ...base("s1"), type: "reasoning.delta", turnId: "t1", text: "think" } });
    expect(batches).toHaveLength(2);
    expect(batches[1]?.[0]?.event).toMatchObject({ type: "reasoning.delta", text: "think" });

    // Second reasoning token within 2ms buffers.
    vi.advanceTimersByTime(2);
    batcher.push({ sessionId: "s1", event: { ...base("s1"), type: "reasoning.delta", turnId: "t1", text: "ing" } });
    expect(batches).toHaveLength(2);

    // First visible message.delta 2ms later MUST flush immediately at 0ms (never delayed by prior reasoning).
    vi.advanceTimersByTime(2);
    batcher.push(delta("s1", "Answer", { turnId: "t1" }));
    expect(batches).toHaveLength(3);
    expect(batches[2]?.map((e) => e.event.type)).toEqual(["reasoning.delta", "message.delta"]);
    expect(batches[2]?.[1]?.event).toMatchObject({ text: "Answer" });
  });

  it("coalesces all interleaved deltas when leadingEdge is disabled", () => {
    const batches: EventEnvelope[][] = [];
    const batcher = createSessionEventBatcher((batch) => batches.push(batch), { intervalMs: 16, leadingEdge: false });

    for (let token = 0; token < 20; token += 1) {
      for (let agent = 0; agent < 10; agent += 1) {
        batcher.push(delta(`s-${agent}`, `${token},`));
      }
    }

    expect(batches).toHaveLength(0);
    vi.advanceTimersByTime(16);
    expect(batches).toHaveLength(1);
    expect(batches[0]).toHaveLength(10);
    expect(batches[0]?.[0]?.event).toMatchObject({
      type: "message.delta",
      text: Array.from({ length: 20 }, (_, i) => `${i},`).join(""),
    });
  });

  it("preserves exact per-session ordering around non-delta events and distinct subagents/tools", () => {
    const batches: EventEnvelope[][] = [];
    const batcher = createSessionEventBatcher((batch) => batches.push(batch), { intervalMs: 16, leadingEdge: false });

    batcher.push(delta("s1", "a"));
    batcher.push(delta("s1", "b"));
    batcher.push({
      sessionId: "s1",
      event: {
        ...base("s1"),
        type: "tool.started",
        tool: { id: "t1", name: "Bash", kind: "shell", input: { command: "ls" } },
      },
    });
    batcher.push(toolOut("s1", "t1", "line1\n"));
    batcher.push(toolOut("s1", "t1", "line2\n"));
    batcher.push(delta("s1", "c", { subagentId: "sub-1" }));
    batcher.push(delta("s1", "d", { subagentId: "sub-1" }));
    batcher.push(delta("s1", "e"));

    vi.advanceTimersByTime(16);
    expect(batches).toHaveLength(1);
    expect(batches[0]?.map((entry) => entry.event.type)).toEqual([
      "message.delta",
      "tool.started",
      "tool.output",
      "message.delta",
      "message.delta",
    ]);
    expect(batches[0]?.[0]?.event).toMatchObject({ text: "ab" });
    expect(batches[0]?.[2]?.event).toMatchObject({ chunk: "line1\nline2\n" });
    expect(batches[0]?.[3]?.event).toMatchObject({ subagentId: "sub-1", text: "cd" });
    expect(batches[0]?.[4]?.event).toMatchObject({ text: "e" });
  });

  it("flushes immediately on urgent events and never mutates the caller's event object", () => {
    const batches: EventEnvelope[][] = [];
    const batcher = createSessionEventBatcher((batch) => batches.push(batch), { intervalMs: 16, leadingEdge: false });

    const first = delta("s1", "hel");
    const second = delta("s1", "lo");
    batcher.push(first);
    batcher.push(second);
    batcher.push({
      sessionId: "s1",
      event: {
        ...base("s1"),
        type: "permission.requested",
        request: { id: "p1", kind: "shell", title: "Run ls" },
      },
    });

    expect(batches).toHaveLength(1);
    expect(batches[0]).toHaveLength(2);
    expect(batches[0]?.[0]?.event).toMatchObject({ text: "hello" });
    expect(first.event).toMatchObject({ text: "hel" });
  });

  it("flushes early when maxBatch is reached and discards queued items on clear", () => {
    const batches: EventEnvelope[][] = [];
    const batcher = createSessionEventBatcher((batch) => batches.push(batch), {
      intervalMs: 16,
      maxBatch: 3,
      leadingEdge: false,
    });

    batcher.push(delta("s1", "1"));
    batcher.push(delta("s2", "2"));
    expect(batches).toHaveLength(0);
    batcher.push(delta("s3", "3"));
    expect(batches).toHaveLength(1);
    expect(batches[0]).toHaveLength(3);

    batcher.push(delta("s4", "4"));
    batcher.clear();
    vi.advanceTimersByTime(50);
    expect(batches).toHaveLength(1);
  });
});

describe("createWorkflowUpdateBatcher", () => {
  it("flushes first workflow delta immediately and coalesces subsequent deltas per run/step/subagent", () => {
    const batches: WorkflowUpdate[][] = [];
    const batcher = createWorkflowUpdateBatcher((batch) => batches.push(batch), { intervalMs: 16 });

    batcher.push(wfDelta("r1", "implement-1", "foo", { go: 1 }));
    batcher.push(wfDelta("r2", "plan-1", "x", { go: 2 }));
    expect(batches).toHaveLength(2);

    batcher.push(wfDelta("r1", "implement-1", "bar", { go: 1 }));
    batcher.push(wfDelta("r1", "implement-1", "baz", { go: 1 }));
    batcher.push(wfDelta("r2", "plan-1", "y", { go: 2 }));

    expect(batches).toHaveLength(2);
    vi.advanceTimersByTime(16);
    expect(batches).toHaveLength(3);
    expect(batches[2]).toHaveLength(2);
    expect((batches[2]?.[0]?.event as { event: { text: string } }).event.text).toBe("barbaz");
    expect((batches[2]?.[1]?.event as { event: { text: string } }).event.text).toBe("y");

    // Within the active frame (< 16ms since last flush), a buffered delta flushes together with an urgent approval.
    vi.advanceTimersByTime(5);
    batcher.push(wfDelta("r1", "implement-1", "before", { go: 1 }));
    batcher.push({ runId: "r1", go: 1, approval: { title: "Run tests", requestId: "req-1" } });
    expect(batches).toHaveLength(4);
    expect(batches[3]).toHaveLength(2);
  });
});
