import { describe, expect, it } from "vitest";
import type { AgentEvent } from "@klein-kit/core";
import type { EventEnvelope } from "../src/shared/ipc.js";
import { createSessionStreamScheduler, STREAM_CADENCE_MS } from "../src/renderer/stream-scheduler.js";

const STREAMED = new Set<AgentEvent["type"]>(["message.delta", "reasoning.delta", "tool.output"]);

function delta(sessionId: string, text: string, turnId = "t1"): EventEnvelope {
  return {
    sessionId,
    event: {
      provider: "claude",
      sessionId,
      turnId,
      timestamp: 1,
      type: "message.delta",
      text,
    },
  };
}

function makeHarness(activeInitial = "tab-a") {
  let clock = 0;
  let active = activeInitial;
  const folds: EventEnvelope[][] = [];
  const unknown: EventEnvelope[] = [];
  const effects: Array<{ refresh: boolean; events: AgentEvent["type"][] }> = [];
  const timers = new Map<number, { fn: () => void; at: number }>();
  let nextTimerId = 1;
  const sessionToTab: Record<string, string> = { "s-a": "tab-a", "s-b": "tab-b" };

  const scheduler = createSessionStreamScheduler({
    isStreamed: (type) => STREAMED.has(type),
    maxQueued: 256,
    cadenceMs: STREAM_CADENCE_MS,
    lookupTabId: (sid) => sessionToTab[sid],
    getActiveTabId: () => active,
    onUnknown: (env) => unknown.push(env),
    onFold: (events) => folds.push(events),
    onImmediateEffects: (refresh, toNotify) => effects.push({ refresh, events: toNotify.map((n) => n.event.type) }),
    now: () => clock,
    setTimer: (fn, ms) => {
      const id = nextTimerId++;
      timers.set(id, { fn, at: clock + ms });
      return id;
    },
    clearTimer: (id) => {
      timers.delete(id);
    },
  });

  const advance = (ms: number) => {
    clock += ms;
    for (const [id, entry] of [...timers]) {
      if (entry.at <= clock) {
        timers.delete(id);
        entry.fn();
      }
    }
  };

  return {
    scheduler,
    folds,
    unknown,
    effects,
    advance,
    setActive: (id: string) => {
      active = id;
    },
  };
}

describe("createSessionStreamScheduler", () => {
  it("folds the active tab's first token synchronously at 0ms and paces subsequent deltas at STREAM_CADENCE_MS", () => {
    const h = makeHarness("tab-a");

    // First token is synchronous (0ms TTFT)
    h.scheduler.push([delta("s-a", "Hello")]);
    expect(h.folds).toHaveLength(1);
    expect((h.folds[0]![0]!.event as { text: string }).text).toBe("Hello");

    // Back-to-back 16ms deltas coalesce and wait for the 33ms cadence window
    h.advance(16);
    h.scheduler.push([delta("s-a", " world")]);
    expect(h.folds).toHaveLength(1);

    h.advance(16); // t=32 (< 33)
    h.scheduler.push([delta("s-a", "!")]);
    expect(h.folds).toHaveLength(1);

    h.advance(1); // t=33 -> cadence fires, coalesced into a single envelope
    expect(h.folds).toHaveLength(2);
    expect(h.folds[1]).toHaveLength(1);
    expect((h.folds[1]![0]!.event as { text: string }).text).toBe(" world!");

    // After an idle gap >= cadence, the next token folds immediately again
    h.advance(100);
    h.scheduler.push([delta("s-a", " Again")]);
    expect(h.folds).toHaveLength(3);
  });

  it("defers background tab streamed deltas without folding until selected, non-streamed event, or flushAll", () => {
    const h = makeHarness("tab-a");

    // 200 streamed deltas in background tab-b produce ZERO folds
    for (let i = 0; i < 200; i += 1) {
      h.scheduler.push([delta("s-b", `w${i} `)]);
      h.advance(16);
    }
    expect(h.folds).toHaveLength(0);

    // Switching to tab-b flushes all 200 deltas coalesced into 1 envelope
    h.setActive("tab-b");
    h.scheduler.flushSession("s-b");
    expect(h.folds).toHaveLength(1);
    expect(h.folds[0]).toHaveLength(1);
    expect((h.folds[0]![0]!.event as { text: string }).text).toContain("w0 ");
    expect((h.folds[0]![0]!.event as { text: string }).text).toContain("w199 ");
  });

  it("drains deferred background deltas in strict order before a non-streamed event like turn.completed", () => {
    const h = makeHarness("tab-a");

    h.scheduler.push([delta("s-b", "Part 1 ")]);
    h.scheduler.push([delta("s-b", "Part 2")]);
    expect(h.folds).toHaveLength(0);

    h.scheduler.push([
      {
        sessionId: "s-b",
        event: {
          provider: "claude",
          sessionId: "s-b",
          turnId: "t1",
          timestamp: 2,
          type: "turn.completed",
          result: { turnId: "t1", text: "Part 1 Part 2", stopReason: "completed", filesChanged: [] },
        },
      },
    ]);
    expect(h.folds).toHaveLength(1);
    expect(h.folds[0]!.map((e) => e.event.type)).toEqual(["message.delta", "turn.completed"]);
    expect((h.folds[0]![0]!.event as { text: string }).text).toBe("Part 1 Part 2");
    expect(h.effects).toEqual([{ refresh: true, events: ["turn.completed"] }]);
  });

  it("flushes both active waiting and background buffers on flushAll (snapshot / quit)", () => {
    const h = makeHarness("tab-a");
    h.scheduler.push([delta("s-a", "A0")]); // immediate
    h.advance(10);
    h.scheduler.push([delta("s-a", " A1")]); // queued
    h.scheduler.push([delta("s-b", "B0")]); // deferred bg
    expect(h.folds).toHaveLength(1);

    h.scheduler.flushAll();
    expect(h.folds).toHaveLength(2);
    expect(h.folds[1]).toHaveLength(2);
    expect((h.folds[1]![0]!.event as { text: string }).text).toBe(" A1");
    expect((h.folds[1]![1]!.event as { text: string }).text).toBe("B0");
  });

  it("does not mutate incoming event envelopes when coalescing", () => {
    const h = makeHarness("tab-a");
    const first = delta("s-b", "one");
    const second = delta("s-b", " two");
    h.scheduler.push([first, second]);
    expect((first.event as { text: string }).text).toBe("one");
    expect((second.event as { text: string }).text).toBe(" two");
    h.scheduler.flushSession("s-b");
    expect((h.folds[0]![0]!.event as { text: string }).text).toBe("one two");
  });

  it("keeps a chat's words in order when it is left and reopened before the next fold", () => {
    let active = "tab-a";
    const text: string[] = [];
    const timers: (() => void)[] = [];
    const scheduler = createSessionStreamScheduler({
      isStreamed: () => true,
      maxQueued: 256,
      lookupTabId: (id) => (id === "a" ? "tab-a" : "tab-b"),
      getActiveTabId: () => active,
      onUnknown: () => {},
      onFold: (events) => {
        for (const { event } of events) if (event.type === "message.delta") text.push(event.text);
      },
      onImmediateEffects: () => {},
      now: () => 0,
      setTimer: (fn) => timers.push(fn),
      clearTimer: () => {},
    });
    const say = (words: string) =>
      scheduler.push([{ sessionId: "a", event: { type: "message.delta", text: words } } as unknown as EventEnvelope]);
    say("one ");
    say("two ");
    active = "tab-b";
    say("three ");
    scheduler.flushSession("a");
    active = "tab-a";
    say("four");
    scheduler.flushAll();
    expect(text.join("")).toBe("one two three four");
  });
});
