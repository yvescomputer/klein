import type { AgentEvent } from "@klein-kit/core";
import { describe, expect, it } from "vitest";
import { applyToTab, draftTab, initialTimeline, restoreTab, type Tab } from "../src/renderer/state.js";
import type { TimelineItem } from "../src/renderer/timeline.js";
import { promptHistory } from "../src/renderer/prompt-history.js";
import { groupTimeline, splitTurns } from "../src/renderer/workgroups.js";
import { compactTimeline } from "../src/shared/timeline.js";

function event(partial: Record<string, unknown> & { type: AgentEvent["type"] }): AgentEvent {
  return { provider: "claude", sessionId: "s", ...partial } as AgentEvent;
}

function runningTab(): Tab {
  return {
    ...draftTab("p", "local"),
    sessionId: "s",
    running: true,
    items: [{ kind: "user", id: "u1", text: "count to ten", at: 1_000, turnId: "t1" }],
    queue: [
      { turnId: "t2", text: "skip the odd ones", attachments: [], references: ["1, 2, 3"] },
      { turnId: "t3", text: "then say done", attachments: [] },
    ],
  };
}

describe("steering a queued prompt", () => {
  it("stops offering to join turns once the agent turns out to stop for a message", () => {
    const tab: Tab = { ...runningTab(), steering: "native", joinsTurns: true };
    expect(applyToTab(tab, event({ type: "session.started" }), true)).toMatchObject({ steering: "native", joinsTurns: true });
    expect(applyToTab(tab, event({ type: "session.started", steering: "emulated" }), true)).toMatchObject({ steering: "emulated", joinsTurns: false });
  });

  it("moves it from the queue into the running turn where the agent took it", () => {
    const tab = applyToTab(runningTab(), event({ type: "turn.steered", turnId: "t2", intoTurnId: "t1", timestamp: 2_000 }), true);
    expect(tab.queue.map((entry) => entry.turnId)).toEqual(["t3"]);
    expect(tab.running).toBe(true);
    expect(tab.items.at(-1)).toMatchObject({
      kind: "steer",
      text: "skip the odd ones",
      references: ["1, 2, 3"],
      at: 2_000,
    });
  });

  it("heads the rest of the turn, which ends and fails as the turn does", () => {
    let tab = applyToTab(runningTab(), event({ type: "message.completed", text: "1, 2", turnId: "t1", timestamp: 1_500 }), true);
    tab = applyToTab(tab, event({ type: "turn.steered", turnId: "t2", intoTurnId: "t1", timestamp: 2_000 }), true);
    tab = applyToTab(tab, event({ type: "message.completed", text: "2, 4", turnId: "t1", timestamp: 2_500 }), true);
    tab = applyToTab(tab, event({ type: "turn.completed", turnId: "t1", timestamp: 3_000, result: { turnId: "t1", text: "2, 4", stopReason: "interrupted", filesChanged: [] } }), true);

    // The turn's end is stamped on the prompt that started it, not the steered one.
    expect(tab.items[0]).toMatchObject({ kind: "user", turnEndedAt: 3_000, turnOutcome: "interrupted" });
    const [first, second] = splitTurns(groupTimeline(tab.items), false);
    expect(first).toMatchObject({ user: { kind: "user" }, cutAt: 2_000 });
    expect(first!.work.concat(first!.tail).map((row) => row.kind)).toEqual(["assistant"]);
    expect(second).toMatchObject({ user: { kind: "steer" }, origin: { kind: "user", turnId: "t1" } });
    expect(second!.cutAt).toBeUndefined();
    expect(second!.tail.map((row) => row.kind)).toEqual(["assistant"]);
  });

  it("counts as a prompt where the timeline lines up with the transcript", () => {
    const items: TimelineItem[] = [
      { kind: "user", id: "u1", text: "count to ten", at: 1 },
      { kind: "steer", id: "s1", text: "skip the odd ones", at: 2 },
      { kind: "assistant", id: "a1", text: "2, 4", streaming: false },
    ];
    expect(promptHistory(items)).toEqual(["count to ten", "skip the odd ones"]);
    const timeline = initialTimeline({
      timeline: items,
      transcript: [
        { role: "user", text: "count to ten" },
        { role: "user", text: "skip the odd ones" },
        { role: "assistant", text: "2, 4" },
        { role: "user", text: "sent from a phone" },
      ],
    });
    expect(timeline.map((item) => item.kind === "assistant" || item.kind === "user" || item.kind === "steer" ? item.text : item.kind))
      .toEqual(["count to ten", "skip the odd ones", "2, 4", "sent from a phone"]);
  });

  it("keeps steered prompts with their origin when old activity falls out of the saved timeline", () => {
    const filler = Array.from({ length: 2_000 }, (_, index) => ({ kind: "notice", id: `n${index}`, message: "x" }));
    const items = [
      { kind: "user", id: "u1", text: "a" },
      { kind: "steer", id: "s1", text: "b" },
      ...filler,
      { kind: "steer", id: "s2", text: "c" },
      { kind: "user", id: "u2", text: "d" },
      { kind: "assistant", id: "a2", text: "e" },
    ];
    const kept = compactTimeline(items);
    expect(kept.filter(item => item.kind !== "notice").map(item => item.id)).toEqual(["u1", "s1", "s2", "u2", "a2"]);
  });

  it("restores a queued prompt steered while a remote session was detached instead of dropping it", () => {
    const remote: Tab = { ...runningTab(), connectionId: "srv", local: false };
    const { tab, dropped } = restoreTab(
      remote,
      {
        sessionId: "s",
        running: true,
        activeTurnId: "t1",
        queuedTurnIds: ["t3"],
        settledTurnIds: [],
        steeredTurnIds: ["t2"],
      },
      2_500,
    );
    expect(dropped).toEqual([]);
    expect(tab.queue.map((entry) => entry.turnId)).toEqual(["t3"]);
    expect(tab.items.at(-1)).toMatchObject({
      kind: "steer",
      text: "skip the odd ones",
      references: ["1, 2, 3"],
      at: 2_500,
    });
  });

  it("shows a queued prompt's new words at its place, and starts its turn with them", () => {
    const tab: Tab = { ...runningTab(), queue: [
      { turnId: "t2", text: "before", attachments: [], references: ["1, 2, 3"] },
      { turnId: "t3", text: "last", attachments: [] },
    ] };
    const queued = event({ type: "turn.queued", turnId: "t2", position: 1 });
    expect(applyToTab(tab, queued, true, { role: "user", text: "before", references: ["1, 2, 3"] }).queue).toEqual(tab.queue);
    const edited = applyToTab(tab, queued, true, { role: "user", text: "after" });
    expect(edited.queue).toEqual([{ turnId: "t2", text: "after", attachments: [] }, tab.queue[1]]);
    const started = applyToTab(edited, event({ type: "turn.started", turnId: "t2" }), true);
    expect(started.items.at(-1)).toMatchObject({ kind: "user", text: "after", turnId: "t2" });
    expect(started.queue).toEqual([tab.queue[1]]);
  });

  it("keeps the sending thread's origin when another thread steers a running turn", () => {
    const origin = { chatId: "main", title: "Lead thread" };
    const fromThread: Tab = {
      ...runningTab(),
      queue: [{ turnId: "t2", text: "use vitest instead", attachments: [], from: origin }],
    };
    const steered = applyToTab(fromThread, event({ type: "turn.steered", turnId: "t2", intoTurnId: "t1", timestamp: 2_000 }), true);
    expect(steered.items.at(-1)).toMatchObject({
      kind: "steer",
      text: "use vitest instead",
      from: origin,
      at: 2_000,
    });

    const restored = restoreTab(
      { ...fromThread, connectionId: "srv", local: false },
      {
        sessionId: "s",
        running: true,
        activeTurnId: "t1",
        queuedTurnIds: [],
        settledTurnIds: [],
        steeredTurnIds: ["t2"],
      },
      2_500,
    );
    expect(restored.tab.items.at(-1)).toMatchObject({
      kind: "steer",
      text: "use vitest instead",
      from: origin,
      at: 2_500,
    });
  });
});
