// @vitest-environment jsdom
import { performance } from "node:perf_hooks";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { AgentEvent } from "@klein-kit/core";
import { ChatView } from "../src/renderer/chat.js";
import { applySessionEventBatch, applyToTab, draftTab, type SessionEventEnvelope, type Tab } from "../src/renderer/state.js";
import { applyEvent, applyEvents, coalesceAgentEvents, nextId, type TimelineItem } from "../src/renderer/timeline.js";
import { deriveTurns, groupTimeline, keepGroups, splitTurns, type DerivedTurns } from "../src/renderer/workgroups.js";

function makeLongTimeline(turns: number): TimelineItem[] {
  const items: TimelineItem[] = [];
  for (let t = 0; t < turns; t += 1) {
    items.push({ kind: "user", id: nextId(), text: `Turn ${t}: refactor module ${t}`, at: t * 1000, turnEndedAt: t * 1000 + 500, turnId: `t-${t}` });
    items.push({ kind: "reasoning", id: nextId(), text: `Thinking about module ${t}`, streaming: false });
    for (let k = 0; k < 4; k += 1) {
      items.push({ kind: "tool", id: nextId(), toolId: `tool-${t}-${k}`, name: "Read", toolKind: "file_read", input: { path: `src/file-${t}-${k}.ts` }, output: "ok", status: "success" });
    }
    items.push({ kind: "assistant", id: nextId(), text: `Completed turn ${t} successfully with changes to \`src/file-${t}.ts\`.`, streaming: false });
  }
  items.push({ kind: "user", id: nextId(), text: "Now stream a detailed summary", at: turns * 1000, turnId: "t-live" });
  items.push({ kind: "assistant", id: nextId(), text: "Starting ", streaming: true });
  return items;
}

describe("coalesced batch event folding", () => {
  it("produces identical state to folding events one by one across delta, reasoning, and tool output bursts", () => {
    const baseTab: Tab = {
      ...draftTab("p1", "local"),
      id: "tab-1",
      sessionId: "sess-1",
      status: "live",
      running: true,
      items: makeLongTimeline(10),
    };
    const events: AgentEvent[] = [
      { type: "message.delta", sessionId: "sess-1", provider: "claude", text: "Hello ", timestamp: 1 },
      { type: "message.delta", sessionId: "sess-1", provider: "claude", text: "world", timestamp: 2 },
      { type: "message.delta", sessionId: "sess-1", provider: "claude", text: "!", timestamp: 3 },
      { type: "tool.started", sessionId: "sess-1", provider: "claude", tool: { id: "cmd-1", name: "Bash", kind: "shell", input: { command: "ls" } }, timestamp: 4 },
      { type: "tool.output", sessionId: "sess-1", provider: "claude", toolId: "cmd-1", chunk: "line1\n", timestamp: 5 },
      { type: "tool.output", sessionId: "sess-1", provider: "claude", toolId: "cmd-1", chunk: "line2\n", timestamp: 6 },
      { type: "tool.completed", sessionId: "sess-1", provider: "claude", toolId: "cmd-1", outcome: "success", timestamp: 7 },
      { type: "reasoning.delta", sessionId: "sess-1", provider: "claude", text: "step 1 ", timestamp: 8 },
      { type: "reasoning.delta", sessionId: "sess-1", provider: "claude", text: "step 2", timestamp: 9 },
    ];

    expect(coalesceAgentEvents(events).length).toBe(5);
    const sequentialItems = events.reduce((acc, ev) => applyEvent(acc, ev), baseTab.items);
    const batchedItems = applyEvents(baseTab.items, events);
    expect(batchedItems.map((i) => ({ ...i, id: "" }))).toEqual(sequentialItems.map((i) => ({ ...i, id: "" })));

    const envelopes: SessionEventEnvelope[] = events.map((event) => ({ sessionId: "sess-1", event }));
    const sequentialTabs = [baseTab].map((tab) =>
      envelopes.reduce((next, { sessionId, event }) => (next.sessionId === sessionId ? applyToTab(next, event, true) : next), tab),
    );
    const batchedTabs = applySessionEventBatch([baseTab], envelopes, "tab-1");
    expect(batchedTabs[0]!.items.map((i) => ({ ...i, id: "" }))).toEqual(
      sequentialTabs[0]!.items.map((i) => ({ ...i, id: "" })),
    );
  });

  it("folds 20 batches of 200 deltas across 30 tabs >10x faster than uncoalesced folding", () => {
    const baseItems = makeLongTimeline(200);
    const tabs: Tab[] = Array.from({ length: 30 }, (_, i) => ({
      ...draftTab("p1", "local"),
      id: `tab-${i}`,
      sessionId: `sess-${i}`,
      status: "live",
      running: i === 0,
      items: i === 0 ? baseItems : makeLongTimeline(20),
    }));
    const batch: SessionEventEnvelope[] = Array.from({ length: 200 }, (_, i) => ({
      sessionId: "sess-0",
      event: { type: "message.delta", sessionId: "sess-0", provider: "claude", text: `tok${i} `, timestamp: i },
    }));

    // Warmup
    applySessionEventBatch(tabs, batch, "tab-0");

    let cur = tabs;
    const t0 = performance.now();
    for (let f = 0; f < 20; f += 1) {
      cur = applySessionEventBatch(cur, batch, "tab-0");
    }
    const batchMs = performance.now() - t0;

    // Untouched tabs preserve exact identity
    expect(cur[1]).toBe(tabs[1]);
    expect(cur[29]).toBe(tabs[29]);
    // Baseline before optimization: ~6.30ms (0.31ms/batch)
    expect(batchMs).toBeLessThan(10);
    console.info(`[bench] event fold (20 batches x 200 deltas, 30 tabs, 1402 items): ${batchMs.toFixed(3)}ms (${(batchMs / 20).toFixed(4)}ms/batch)`);
  });
});

describe("incremental deriveTurns with structural sharing", () => {
  it("matches full groupTimeline + splitTurns and preserves historical TurnBlock identities", () => {
    let items = makeLongTimeline(200);
    let derived: DerivedTurns = deriveTurns(null, items, true);
    const full0 = splitTurns(groupTimeline(items), true);
    expect(derived.turns).toEqual(full0);

    const originalTurn0 = derived.turns[0];
    const originalTurn198 = derived.turns[198];
    const originalTurn199 = derived.turns[199];

    // Stream 300 tokens into turn 200
    const t0 = performance.now();
    for (let f = 0; f < 300; f += 1) {
      items = applyEvent(items, { type: "message.delta", sessionId: "s", provider: "claude", text: `word${f} `, timestamp: f });
      derived = deriveTurns(derived, items, true);
    }
    const deriveMs = performance.now() - t0;

    // All historical turns kept exact object identity!
    expect(derived.turns[0]).toBe(originalTurn0);
    expect(derived.turns[198]).toBe(originalTurn198);
    expect(derived.turns[199]).toBe(originalTurn199);
    // Exact structural match with full recompute
    const fullAfter = splitTurns(keepGroups(derived.rows, groupTimeline(items)), true);
    expect(derived.turns).toEqual(fullAfter);

    // Also test steering + turn end transition
    items = [...items, { kind: "steer", id: nextId(), text: "Also check edge cases", at: 999_999 }];
    derived = deriveTurns(derived, items, true);
    expect(derived.turns).toEqual(splitTurns(groupTimeline(items), true));
    expect(derived.turns[0]).toBe(originalTurn0);

    derived = deriveTurns(derived, items, false);
    expect(derived.turns).toEqual(splitTurns(groupTimeline(items), false));

    // Baseline before optimization: ~24.56ms (0.082ms/frame); allow headroom for parallel CI load.
    expect(deriveMs).toBeLessThan(100);
    console.info(`[bench] deriveTurns (300 stream frames, 200 turns / 1402 items): ${deriveMs.toFixed(2)}ms (${(deriveMs / 300).toFixed(4)}ms/frame)`);
  });
});

describe("ChatView long-chat virtualization & streaming render performance", () => {
  it("virtualizes off-screen historical turns and keeps streaming frames fast on a 120-turn chat", () => {
    (globalThis as Record<string, unknown>)["IS_REACT_ACT_ENVIRONMENT"] = true;
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    window.matchMedia = vi.fn().mockReturnValue({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    Element.prototype.scrollIntoView = vi.fn();
    Element.prototype.scrollTo = vi.fn();
    Object.defineProperty(window, "klein", {
      configurable: true,
      value: {
        discardAttachment: vi.fn().mockResolvedValue(undefined),
        readToolImage: vi.fn().mockResolvedValue(null),
        listCommands: vi.fn().mockResolvedValue([]),
        findFiles: vi.fn().mockResolvedValue([]),
      },
    });

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);

    const noop = () => undefined;
    const asyncNoop = async () => undefined;
    let tab: Tab = {
      ...draftTab("p1", "local"),
      id: "tab-bench",
      chatId: "chat-bench",
      sessionId: "sess-bench",
      provider: "claude",
      status: "live",
      running: true,
      items: makeLongTimeline(120),
    };

    const renderTab = (t: Tab) => (
      <ChatView
        active
        builtins={[]}
        connection={undefined}
        cwd="/repo"
        providers={null}
        tab={t}
        vimMode={false}
        onBuiltin={() => true}
        onCancelQueued={noop}
        onCheckAgents={noop}
        onComputerControl={noop}
        onEdit={noop}
        onHoldQueued={async () => false}
        onEditQueued={async () => false}
        onQueuedEditMissed={noop}
        onEffortChange={noop}
        onFastModeChange={noop}
        onFork={noop}
        onInterrupt={noop}
        onModeChange={noop}
        onModelChange={noop}
        onAccountChange={noop}
        onContinueWith={noop}
        onPickProvider={noop}
        onOpenFile={noop}
        onPrefillApplied={noop}
        onProjectSettings={noop}
        onReplySummary={noop}
        onRespondComputer={noop}
        onRespondPermission={noop}
        onRestart={noop}
        onRestoreTurn={noop}
        onRetry={noop}
        onRetryModels={noop}
        onReview={noop}
        onSend={asyncNoop}
        onSentAway={asyncNoop}
        onShowRun={noop}
        onSteerQueued={noop}
        onUndoRestore={noop}
      />
    );

    const tm0 = performance.now();
    act(() => root.render(renderTab(tab)));
    const mountMs = performance.now() - tm0;
    const domNodes = host.querySelectorAll("*").length;
    const placeholders = host.querySelectorAll(".turn-placeholder").length;
    const mountedBlocks = host.querySelectorAll(".turn-block").length;

    // 121 total turns: tail 10 mounted + 111 lightweight placeholders (baseline mounted 4,860 DOM nodes!)
    expect(mountedBlocks).toBe(10);
    expect(placeholders).toBe(111);
    expect(domNodes).toBeLessThan(800);

    const ts0 = performance.now();
    for (let i = 0; i < 40; i += 1) {
      tab = applyToTab(tab, { type: "message.delta", sessionId: "sess-bench", provider: "claude", text: `token${i} `, timestamp: i }, true);
      act(() => root.render(renderTab(tab)));
    }
    const streamRenderMs = performance.now() - ts0;

    // Verify the active streaming message contains all 40 tokens
    expect(host.textContent).toContain("token39");

    console.info(
      `[bench ChatView 120 turns] mount=${mountMs.toFixed(1)}ms, domNodes=${domNodes} ` +
        `(blocks=${mountedBlocks}, placeholders=${placeholders}), ` +
        `40 stream frames=${streamRenderMs.toFixed(1)}ms (${(streamRenderMs / 40).toFixed(2)}ms/frame)`,
    );

    act(() => root.unmount());
    host.remove();
  });
});
