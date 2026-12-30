import { describe, expect, it, vi } from "vitest";
import type { AgentEvent } from "@klein-kit/core";
import type { EventEnvelope } from "../src/shared/ipc.js";
import { createSessionEventBatcher } from "../src/main/event-batcher.js";
import { createSessionStreamScheduler } from "../src/renderer/stream-scheduler.js";
import { applySessionEventBatch, applyToTab, draftTab, type Tab } from "../src/renderer/state.js";

type Loose = { type: AgentEvent["type"] } & Record<string, unknown>;
const event = (fields: Loose): AgentEvent => ({ provider: "claude", sessionId: "s", turnId: "t1", timestamp: 5, ...fields }) as unknown as AgentEvent;
const envelope = (fields: Loose, sessionId = "s"): EventEnvelope => ({ sessionId, event: event(fields) });

const toolInput: Loose = { type: "unknown", nativeType: "stream_event/content_block_delta" };
const wholeDiff: Loose = { type: "turn.diff", diff: "+line" };

const tab = (): Tab => ({
  ...draftTab("project", "local"),
  id: "tab", status: "live", chatId: "chat", sessionId: "s", provider: "claude", running: true,
  model: "opus", mode: "accept-edits",
  usage: { inputTokens: 10, contextUsed: 500 },
  limits: [{ name: "primary", usedPercent: 20 }],
  items: [
    { kind: "user", id: "u", text: "Go", at: 1, turnId: "t1" },
    { kind: "tool", id: "x", toolId: "tool-1", name: "Bash", toolKind: "shell", input: {}, output: "", status: "running" },
    {
      kind: "subagent", id: "a", subId: "agent-1", native: true, status: "running", startedAt: 1,
      items: [{ kind: "subagent", id: "b", subId: "agent-2", native: true, status: "running", startedAt: 1, items: [] }],
    },
    { kind: "assistant", id: "m", text: "Writing", streaming: true },
  ],
});

describe("what main sends the window", () => {
  it("leaves out what the window shows nothing of, and keeps the rest in order", () => {
    vi.useFakeTimers();
    const sent: EventEnvelope[] = [];
    const batcher = createSessionEventBatcher((batch) => sent.push(...batch));
    batcher.push(envelope({ type: "turn.started" }));
    batcher.push(envelope({ type: "message.delta", text: "one " }));
    for (let i = 0; i < 300; i += 1) batcher.push(envelope(toolInput));
    batcher.push(envelope(wholeDiff));
    batcher.push(envelope({ type: "message.delta", text: "two" }));
    batcher.push(envelope({ type: "turn.completed", result: {} }));
    vi.useRealTimers();
    expect(sent.map((entry) => entry.event.type)).toEqual(["turn.started", "message.delta", "message.delta", "turn.completed"]);
    expect(sent.flatMap(({ event }) => (event.type === "message.delta" ? [event.text] : [])).join("")).toBe("one two");
  });

  it("sends nothing at all, not an empty batch, while only a tool's input arrives", () => {
    vi.useFakeTimers();
    const flushed = vi.fn();
    const batcher = createSessionEventBatcher(flushed);
    batcher.push(envelope(toolInput));
    vi.advanceTimersByTime(1_000);
    batcher.flush();
    vi.useRealTimers();
    expect(flushed).not.toHaveBeenCalled();
  });
});

describe("the window, when an older host still sends them", () => {
  function scheduler() {
    const onFold = vi.fn(), onImmediateEffects = vi.fn(), onUnknown = vi.fn();
    let active = "front";
    const made = createSessionStreamScheduler({
      isStreamed: (type) => type === "message.delta",
      maxQueued: 256,
      lookupTabId: (id) => ({ s: "front", behind: "back" })[id],
      getActiveTabId: () => active,
      onUnknown, onFold, onImmediateEffects,
      now: () => 0, setTimer: () => 1, clearTimer: () => undefined,
    });
    return { ...made, onFold, onImmediateEffects, onUnknown, show: (id: string) => { active = id; } };
  }

  it("folds nothing for them, in front or behind", () => {
    const s = scheduler();
    for (const id of ["s", "behind"]) s.push([envelope(toolInput, id), envelope(wholeDiff, id)]);
    expect(s.onFold).not.toHaveBeenCalled();
    expect(s.onImmediateEffects).not.toHaveBeenCalled();
  });

  it("keeps a chat's held words held, and hands them over in order when it is opened", () => {
    const s = scheduler();
    s.push([envelope({ type: "message.delta", text: "one " }, "behind")]);
    s.push([envelope(toolInput, "behind")]);
    s.push([envelope({ type: "message.delta", text: "two" }, "behind")]);
    expect(s.onFold).not.toHaveBeenCalled();
    s.show("back");
    s.flushSession("behind");
    expect(s.onFold.mock.calls[0]![0]).toMatchObject([{ event: { type: "message.delta", text: "one two" } }]);
  });

  it("doesn't let them crowd out what a chat still starting has to show", () => {
    const s = scheduler();
    s.push([envelope(toolInput, "starting"), envelope({ type: "turn.started" }, "starting")]);
    expect(s.onUnknown.mock.calls.map(([held]) => held.event.type)).toEqual(["turn.started"]);
  });
});

describe("a tab an event changes nothing in", () => {
  const nothingNew: [string, Loose][] = [
    ["a tool's input", toolInput],
    ["a subagent's tool input", { ...toolInput, subagentId: "agent-1" }],
    ["a nested subagent's tool input", { ...toolInput, subagentId: "agent-2" }],
    ["a missing subagent's tool input", { ...toolInput, subagentId: "gone" }],
    ["the whole diff", wholeDiff],
    ["a file change, which main reports with the turn's", { type: "file.changed", changes: [] }],
    ["the start of a thought", { type: "reasoning.started" }],
    ["output of a call without a row", { type: "tool.output", toolId: "gone", chunk: "x" }],
    ["empty output", { type: "tool.output", toolId: "tool-1", chunk: "" }],
    ["empty text", { type: "message.delta", text: "" }],
    ["the same usage", { type: "usage.updated", usage: { contextUsed: 500 } }],
    ["the same limits", { type: "limits.updated", limits: [{ name: "primary", usedPercent: 20 }] }],
    ["the same model", { type: "model.changed", model: "opus" }],
    ["the same mode", { type: "mode.changed", mode: "accept-edits" }],
    ["an answer to a card that isn't there", { type: "permission.resolved", requestId: "gone", behavior: "allow" }],
  ];
  it.each(nothingNew)("stays the same tab for %s", (_name, fields) => {
    const before = tab();
    expect(applyToTab(before, event(fields), true)).toBe(before);
    const tabs = [before, { ...tab(), id: "other", sessionId: "other" }];
    expect(applySessionEventBatch(tabs, [envelope(fields), envelope(fields)], "tab")).toBe(tabs);
  });

  const news: [string, Loose, (tab: Tab) => unknown, unknown][] = [
    ["text", { type: "message.delta", text: "!" }, (t) => t.items.at(-1), { text: "Writing!" }],
    ["output", { type: "tool.output", toolId: "tool-1", chunk: "ok" }, (t) => t.items[1], { output: "ok" }],
    ["a nested subagent's text", { type: "message.delta", text: "hi", subagentId: "agent-2" },
      (t) => t.items[2], { items: [{ items: [{ kind: "assistant", text: "hi" }] }] }],
    ["one usage field", { type: "usage.updated", usage: { contextUsed: 501 } }, (t) => t.usage, { inputTokens: 10, contextUsed: 501 }],
    ["a new usage field", { type: "usage.updated", usage: { costUSD: 1 } }, (t) => t.usage, { inputTokens: 10, contextUsed: 500, costUSD: 1 }],
    ["a limit that moved", { type: "limits.updated", limits: [{ name: "primary", usedPercent: 21 }] }, (t) => t.limits, [{ usedPercent: 21 }]],
    ["a second limit", { type: "limits.updated", limits: [{ name: "primary", usedPercent: 20 }, { name: "secondary" }] },
      (t) => t.limits, [{ name: "primary" }, { name: "secondary" }]],
    ["another model", { type: "model.changed", model: "sonnet" }, (t) => t.model, "sonnet"],
    ["the session's end", { type: "session.ended", reason: "closed" }, (t) => [t.running, t.ended], [false, true]],
  ];
  it.each(news)("is a new tab for %s", (_name, fields, read, expected) => {
    const before = tab();
    const after = applyToTab(before, event(fields), true);
    expect(after).not.toBe(before);
    if (typeof expected === "object") expect(read(after)).toMatchObject(expected as object);
    else expect(read(after)).toBe(expected);
  });

  it("forgets the finished turn when the next one starts, though nothing else changes", () => {
    const before = { ...tab(), completedTurnId: "t0" };
    const after = applyToTab(before, event({ type: "turn.started" }), true);
    expect(after).not.toHaveProperty("completedTurnId");
  });
});
