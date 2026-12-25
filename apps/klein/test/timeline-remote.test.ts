import { describe, expect, it } from "vitest";
import type { AgentEvent } from "@klein-kit/core";
import { applyEvent, pendingPermission, resolvePermission, settleTimeline, type TimelineItem } from "../src/renderer/timeline.js";
import { applyEventsToTab, applyToTab, bindFirstPrompt, initialTimeline, connectionStatusText, draftTab, type Tab } from "../src/renderer/state.js";

const event = (fields: Record<string, unknown>): AgentEvent =>
  ({ provider: "claude", sessionId: "s", timestamp: 1_000, ...fields }) as AgentEvent;

describe("a lost connection mid-turn", () => {
  const streaming: TimelineItem[] = [
    { kind: "user", id: "u1", text: "first", at: 0, turnId: "t1" },
    { kind: "reasoning", id: "r1", text: "hmm", streaming: true },
    {
      kind: "tool",
      id: "k1",
      toolId: "tool-1",
      name: "bash",
      toolKind: "shell",
      input: {},
      output: "",
      status: "running",
    },
    { kind: "assistant", id: "a1", text: "partial", streaming: true },
  ];

  it("stops what was streaming without inventing an end time", () => {
    const settled = settleTimeline(streaming);
    expect(settled.map((item) => ("streaming" in item ? item.streaming : undefined))).toEqual([
      undefined,
      false,
      undefined,
      false,
    ]);
    expect(settled[2]).toMatchObject({ status: "canceled" });
    expect(settled[0]).not.toHaveProperty("turnEndedAt");
  });

  it("never grows the next reply inside a bubble an earlier turn left open", () => {
    const next = [...streaming, { kind: "user" as const, id: "u2", text: "second", turnId: "t2" }];
    const delta = applyEvent(next, event({ type: "message.delta", text: "new", turnId: "t2" }));
    expect(delta[3]).toMatchObject({ text: "partial" });
    expect(delta.at(-1)).toMatchObject({ kind: "assistant", text: "new", streaming: true });
    const done = applyEvent(delta, event({ type: "message.completed", text: "new reply", turnId: "t2" }));
    expect(done[3]).toMatchObject({ text: "partial" });
    expect(done.at(-1)).toMatchObject({ text: "new reply", streaming: false });
  });

  it("shows a re-announced approval once", () => {
    const request = { id: "perm-1", kind: "shell", title: "rm" };
    const once = applyEvent([], event({ type: "permission.requested", request }));
    const twice = applyEvent(once, event({ type: "permission.requested", request }));
    expect(twice).toHaveLength(1);
  });

  it("reports a dead session once, not again for each turn it fails", () => {
    const items: TimelineItem[] = [{ kind: "user", id: "u1", text: "go", at: 0, turnId: "t1" }];
    const message = "hosted session no longer exists on the server";
    const errored = applyEvent(items, event({ type: "session.error", error: { message } }));
    const failed = applyEvent(errored, event({ type: "turn.failed", error: { message }, turnId: "t1" }));
    expect(failed.filter((item) => item.kind === "notice")).toEqual([
      expect.objectContaining({ message, retryable: true }),
    ]);
  });

  it("stops a reply streaming when its turn fails right after an error notice", () => {
    const items: TimelineItem[] = [
      { kind: "user", id: "u1", text: "go", at: 0, turnId: "t1" },
      { kind: "assistant", id: "a1", text: "half", streaming: true },
    ];
    const message = "rate limited";
    const noticed = applyEvent(items, event({ type: "notice", level: "error", message }));
    const failed = applyEvent(noticed, event({ type: "turn.failed", error: { message }, turnId: "t1" }));
    expect(failed[1]).toMatchObject({ kind: "assistant", streaming: false });
    expect(failed.filter((item) => item.kind === "notice")).toHaveLength(1);
  });

  it("keeps an approval the agent reported as answered for good", () => {
    const request = { id: "perm-1", kind: "shell", title: "rm" };
    const asked = applyEvent([], event({ type: "permission.requested", request }));
    const resolved = applyEvent(asked, event({ type: "permission.resolved", requestId: "perm-1", behavior: "allow" }));
    expect(resolved[0]).toMatchObject({ resolved: "allow" });
    // A failed send of this client's own answer can't reopen it: only an answer still in flight rolls back.
    expect(resolvePermission(resolved, "perm-1", { responding: false }, true)).toBe(resolved);
    expect(pendingPermission(resolved)).toBeUndefined();
  });
});

describe("remote turn timing", () => {
  const remote = (): Tab => ({
    ...draftTab("p", "srv"),
    status: "live",
    items: [{ kind: "user", id: "u1", text: "go", at: 50_000, turnId: "t1" }],
    running: true,
  });

  it("takes the turn's start from the server clock that will stamp its end", () => {
    const started = applyToTab(remote(), event({ type: "turn.started", turnId: "t1", timestamp: 20_000 }), true);
    expect(started.items[0]).toMatchObject({ at: 20_000, localAt: 50_000 });
    expect(started.items[0]).not.toHaveProperty("waiting");
    const done = applyToTab(
      started,
      event({
        type: "turn.completed",
        turnId: "t1",
        timestamp: 25_000,
        result: { turnId: "t1", text: "", stopReason: "completed", filesChanged: [] },
      }),
      true,
    );
    const prompt = done.items[0];
    expect(prompt?.kind === "user" ? prompt.turnEndedAt! - prompt.at! : undefined).toBe(5_000);
  });

  it("doesn't count a held prompt's wait for the server as work", () => {
    const held = remote();
    held.items = [{ kind: "user", id: "u1", text: "go", at: 50_000, turnId: "t1", waiting: true }];
    const before = Date.now();
    const started = applyToTab(held, event({ type: "turn.started", turnId: "t1", timestamp: 20_000 }), true);
    const prompt = started.items[0];
    expect(prompt).toMatchObject({ at: 20_000 });
    expect(prompt).not.toHaveProperty("waiting");
    expect(prompt?.kind === "user" ? prompt.localAt : undefined).toBeGreaterThanOrEqual(before);
  });

  it("leaves local prompts on the local clock", () => {
    const local = { ...remote(), connectionId: "local", local: true };
    const started = applyToTab(local, event({ type: "turn.started", turnId: "t1", timestamp: 20_000 }), true);
    expect(started.items[0]).toMatchObject({ at: 50_000 });
  });
});

describe("connectionStatusText", () => {
  it("tells a server not tried yet from one that failed", () => {
    const base = { id: "srv", kind: "remote" as const, label: "Box" };
    expect(connectionStatusText({ ...base, status: "closed" })).toBe("Not connected yet");
    expect(connectionStatusText({ ...base, status: "closed", error: "can't find box" })).toBe("can't find box");
    expect(connectionStatusText({ ...base, status: "reconnecting" })).toBe("Reconnecting…");
  });
});

describe("relaunch replay", () => {
  it("gives a turn replayed after a relaunch the prompt the transcript brought back", () => {
    const tab: Tab = {
      ...draftTab("p", "srv"),
      status: "live",
      items: [{ kind: "user", id: "u1", text: "go" }],
    };
    const started = applyToTab(tab, event({ type: "turn.started", turnId: "t9", timestamp: 7_000 }), true);
    expect(started.items[0]).toMatchObject({ turnId: "t9", at: 7_000 });
  });
});

describe("remote prompt reconciliation", () => {
  const prompt = { kind: "user", id: "optimistic", text: "Hello", turnId: "one", at: 20 } as const;
  const input = { role: "user", text: "Hello" } as const;
  const started = { event: event({ type: "turn.started", turnId: "one" }), input };

  it("consumes a pipelined first prompt once and retains other queued turns", () => {
    const tab = {
      ...draftTab("p", "srv"),
      queue: ["one", "two"].map(turnId => ({ turnId, text: "Hello", attachments: [] })),
    };
    const bound = { ...tab, ...bindFirstPrompt(tab, prompt, []) };
    expect(bound.queue.map(row => row.turnId)).toEqual(["two"]);
    const next = applyEventsToTab(bound, [started, started], true);
    expect(next.items).toEqual([{ ...prompt, at: 1000, localAt: 20 }]);
    const again = applyToTab(next, event({ type: "turn.started", turnId: "two" }), true, input);
    expect(again.items.map(item => item.kind === "user" && item.turnId)).toEqual(["one", "two"]);
  });

  it("keeps an already recorded first prompt ahead of the reply", () => {
    const tab = draftTab("p", "srv");
    tab.items = initialTimeline({ transcript: [{ ...input, turnId: "one" }, { role: "assistant", text: "Hi" }] });
    expect(bindFirstPrompt(tab, prompt, []).items).toMatchObject([prompt, { kind: "assistant", text: "Hi" }]);
  });

  it("repairs a saved duplicate before counting the turns that were missed", () => {
    const items = initialTimeline({
      timeline: [prompt, { ...prompt, id: "duplicate", at: 1000 }],
      transcript: [
        { ...input, turnId: "one" }, { role: "assistant", text: "First reply", turnId: "one" },
        { ...input, turnId: "two" }, { role: "assistant", text: "Second reply", turnId: "two" },
      ],
    });
    expect(items).toMatchObject([
      { kind: "user", at: 1000 }, { text: "First reply" }, { turnId: "two" }, { text: "Second reply" },
    ]);
  });

  it("preserves another device's prompt and steer when replay arrives before binding", () => {
    const tab = applyEventsToTab(draftTab("p", "srv"), [
      started,
      { event: event({ type: "message.completed", turnId: "one", text: "Working" }) },
      { event: event({ type: "turn.steered", turnId: "two", intoTurnId: "one" }), input: { role: "user", text: "Wait" } },
    ], true);
    expect(tab.items).toMatchObject([{ kind: "user", text: "Hello" }, { text: "Working" }, { kind: "steer", text: "Wait" }]);
  });
});
