// @vitest-environment jsdom
import { performance } from "node:perf_hooks";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { AgentEvent } from "@klein-kit/core";
import { listAgents } from "../src/renderer/agents.js";
import { attentionOf, lastTurnEnd, openApprovals } from "../src/renderer/attention.js";
import { chatFiles } from "../src/renderer/chat-files.js";
import { ChatView } from "../src/renderer/chat.js";
import { ContextButton } from "../src/renderer/ui/context.js";
import { Markdown, WorkGroup } from "../src/renderer/items.js";
import { promptHistory } from "../src/renderer/prompt-history.js";
import { applyToTab, draftTab, type Tab } from "../src/renderer/state.js";
import { applyEvent, getTimelineMeta, nextId, pendingPermission, type TimelineItem } from "../src/renderer/timeline.js";
import {
  deriveTurns,
  editDiffs,
  extraInput,
  groupTimeline,
  hasEditDiffs,
  hasExtraInput,
  keepGroups,
  splitTurns,
  type ToolItem,
  type WorkGroupRow,
} from "../src/renderer/workgroups.js";

function setupDomGlobals() {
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
      gitDiff: vi.fn().mockResolvedValue([]),
      gitBranch: vi.fn().mockResolvedValue(null),
      mergePreview: vi.fn().mockResolvedValue(null),
      autoModelState: vi.fn().mockResolvedValue({ state: "ready" }),
      onAutoModelState: vi.fn(),
    },
  });
}

// A single scheduler pause can outlast an entire batch of updates on a
// shared runner. Warm up both paths and time the same seven runs for each.
function medianMs(run: () => void): number {
  run();
  const samples = Array.from({ length: 7 }, () => {
    const start = performance.now();
    run();
    return performance.now() - start;
  });
  samples.sort((a, b) => a - b);
  return samples[Math.floor(samples.length / 2)]!;
}

function makeMegaTurnTimeline(groups: number, toolsPerGroup: number): TimelineItem[] {
  const items: TimelineItem[] = [
    { kind: "user", id: nextId(), text: "Refactor the entire subsystem end to end", at: 1_000, turnId: "t-mega" },
  ];
  const bigFileOld = Array.from({ length: 120 }, (_, i) => `export const lineOld${i} = ${i};`).join("\n");
  const bigFileNew = Array.from({ length: 120 }, (_, i) => `export const lineNew${i} = ${i * 2};`).join("\n");
  for (let g = 0; g < groups; g += 1) {
    items.push({ kind: "reasoning", id: nextId(), text: `Step ${g}: inspecting files and applying changes`, streaming: false });
    for (let k = 0; k < toolsPerGroup; k += 1) {
      const isEdit = k % 3 === 0;
      items.push({
        kind: "tool",
        id: nextId(),
        toolId: `mega-${g}-${k}`,
        name: isEdit ? "Edit" : "Read",
        toolKind: isEdit ? "file_edit" : "file_read",
        input: isEdit
          ? { file_path: `src/mod-${g}-${k}.ts`, old_string: bigFileOld, new_string: bigFileNew }
          : { path: `src/mod-${g}-${k}.ts`, offset: k * 10, limit: 200 },
        output: `output for ${g}-${k}`,
        status: "success",
      });
    }
    items.push({ kind: "assistant", id: nextId(), text: `Finished phase ${g} across ${toolsPerGroup} files.`, streaming: false });
  }
  // Open active workgroup at the end of the mega-turn
  items.push({
    kind: "tool",
    id: nextId(),
    toolId: "live-shell",
    name: "Bash",
    toolKind: "shell",
    input: { command: "pnpm test" },
    output: "running tests...\n",
    status: "running",
  });
  return items;
}

function makeMultiTurnTimeline(turns: number): TimelineItem[] {
  const items: TimelineItem[] = [];
  for (let t = 0; t < turns; t += 1) {
    items.push({ kind: "user", id: nextId(), text: `Turn ${t}: work on module ${t}`, at: t * 1000, turnEndedAt: t * 1000 + 400, turnId: `t-${t}` });
    items.push({ kind: "reasoning", id: nextId(), text: `Thinking ${t}`, streaming: false });
    for (let k = 0; k < 4; k += 1) {
      items.push({ kind: "tool", id: nextId(), toolId: `tool-${t}-${k}`, name: "Read", toolKind: "file_read", input: { path: `src/f-${t}-${k}.ts` }, output: "ok", status: "success" });
    }
    items.push({ kind: "assistant", id: nextId(), text: `Done with turn ${t}.`, streaming: false });
  }
  items.push({ kind: "user", id: nextId(), text: "Stream a long final response", at: turns * 1000, turnId: "t-live" });
  items.push({ kind: "assistant", id: nextId(), text: "Starting ", streaming: true });
  return items;
}

const STABLE_BUILTINS: readonly never[] = [];
const STABLE_NOOP = () => undefined;
const STABLE_ASYNC_NOOP = async () => undefined;
const STABLE_BUILTIN_HANDLER = () => true as const;

function makeChatViewProps(tab: Tab, active: boolean) {
  return {
    active,
    builtins: STABLE_BUILTINS,
    connection: undefined,
    cwd: "/repo",
    providers: null,
    tab,
    vimMode: false,
    onBuiltin: STABLE_BUILTIN_HANDLER,
    onCancelQueued: STABLE_NOOP,
    onCheckAgents: STABLE_NOOP,
    onComputerControl: STABLE_NOOP,
    onEdit: STABLE_NOOP,
    onHoldQueued: async () => false,
    onEditQueued: async () => false,
    onQueuedEditMissed: STABLE_NOOP,
    onEffortChange: STABLE_NOOP,
    onFastModeChange: STABLE_NOOP,
    onFork: STABLE_NOOP,
    onInterrupt: STABLE_NOOP,
    onModeChange: STABLE_NOOP,
    onModelChange: STABLE_NOOP,
    onPickProvider: STABLE_NOOP,
    onOpenFile: STABLE_NOOP,
    onPrefillApplied: STABLE_NOOP,
    onProjectSettings: STABLE_NOOP,
    onReplySummary: STABLE_NOOP,
    onRespondComputer: STABLE_NOOP,
    onRespondPermission: STABLE_NOOP,
    onRestart: STABLE_NOOP,
    onRestoreTurn: STABLE_NOOP,
    onRetry: STABLE_NOOP,
    onRetryModels: STABLE_NOOP,
    onReview: STABLE_NOOP,
    onSend: STABLE_ASYNC_NOOP,
    onSentAway: STABLE_ASYNC_NOOP,
    onShowRun: STABLE_NOOP,
    onSteerQueued: STABLE_NOOP,
    onUndoRestore: STABLE_NOOP,
  };
}

it("puts a chat back where it was being read when anchoring moved it while it was laid out again", () => {
  setupDomGlobals();
  const laidOut = new Map<Element, Set<() => void>>();
  globalThis.ResizeObserver = class {
    readonly told: () => void;
    readonly seen = new Set<Element>();
    constructor(tell: ResizeObserverCallback) { this.told = () => tell([], this); }
    observe(element: Element) { this.seen.add(element); laidOut.set(element, (laidOut.get(element) ?? new Set()).add(this.told)); }
    unobserve(element: Element) { this.seen.delete(element); laidOut.get(element)?.delete(this.told); }
    disconnect() { for (const element of [...this.seen]) this.unobserve(element); }
  };
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const tab: Tab = { ...draftTab("p1", "local"), chatId: "chat", sessionId: "sess", provider: "codex", status: "live", items: makeMultiTurnTimeline(3) };
  const show = (active: boolean) => act(() => root.render(<ChatView {...makeChatViewProps(tab, active)} />));
  try {
    show(true);
    const thread = host.querySelector<HTMLElement>(".thread")!;
    const layOut = () => act(() => { for (const tell of [...(laidOut.get(thread) ?? [])]) tell(); });
    layOut();
    Object.defineProperties(thread, { scrollHeight: { value: 5_000 }, clientHeight: { value: 800 } });
    act(() => {
      thread.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true }));
      thread.scrollTop = 1_200;
      thread.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true }));
      thread.dispatchEvent(new Event("scroll", { bubbles: true }));
    });
    show(false);
    show(true);
    expect(thread.scrollTop).toBe(1_200);
    thread.scrollTop = 1_228;
    layOut();
    expect(thread.scrollTop).toBe(1_200);
    // Only the once: from here on it moves as the reader and the reply move it.
    thread.scrollTop = 1_300;
    layOut();
    expect(thread.scrollTop).toBe(1_300);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("does not allow a request with a Ctrl+Enter from before the chat was on screen", () => {
  setupDomGlobals();
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const onRespondPermission = vi.fn();
  const now = vi.spyOn(performance, "now").mockReturnValue(10_000);
  const tab: Tab = {
    ...draftTab("p1", "local"), chatId: "chat", sessionId: "sess", provider: "codex", status: "live", running: true,
    items: [{ kind: "permission", id: "card", request: { id: "request", kind: "shell", title: "Bash", command: "git push" } }],
  };
  const press = () => act(() => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true })); });
  try {
    act(() => root.render(<ChatView {...makeChatViewProps(tab, true)} onRespondPermission={onRespondPermission} />));
    now.mockReturnValue(10_300);
    press();
    expect(onRespondPermission).not.toHaveBeenCalled();
    now.mockReturnValue(10_700);
    press();
    expect(onRespondPermission).toHaveBeenCalledExactlyOnceWith(tab.id, "request", true, "once");
  } finally {
    now.mockRestore();
    act(() => root.unmount());
    host.remove();
  }
});

describe("long-running single mega-turn performance & correctness", () => {
  it("shows completed media while work continues and keeps one copy when the turn ends", () => {
    setupDomGlobals();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const id = "0b9a6f7e-3c55-4d1a-9b7e-2f4c1d2e3a4b";
    const source = `klein-media://files/${id}`;
    const media = { id, source, kind: "image", title: "Screenshot", caption: "Dark mode" };
    const shot: ToolItem = {
      kind: "tool", id: "shot", toolId: "shot", name: "klein-visualize/show_media", toolKind: "other",
      input: { arguments: { title: media.title } }, status: "running",
      output: `Shown to the user under your reply.\nklein-media: ${JSON.stringify(media)}`,
    };
    const tab: Tab = {
      ...draftTab("p1", "local"), chatId: "chat", sessionId: "sess", provider: "codex", status: "live", running: true,
      items: [{ kind: "user", id: "prompt", text: "Show the layout", at: 1, turnId: "turn" }, shot],
    };
    const render = (next: Tab) => act(() => root.render(<ChatView {...makeChatViewProps(next, true)} />));
    const image = () => host.querySelector(".media-card > button img");
    try {
      render(tab);
      expect(image()).toBeNull();
      const event = { provider: "codex", sessionId: "sess" } as const;
      const working = {
        ...tab,
        items: applyEvent(tab.items, { ...event, type: "tool.completed", timestamp: 2, toolId: "shot", outcome: "success" }),
      };
      render(working);
      const preview = image();
      expect(preview?.getAttribute("src")).toBe(source);
      expect(host.querySelector(".media-card")?.textContent).toContain(media.caption);

      const streaming = {
        ...working,
        items: applyEvent(working.items, { ...event, type: "message.delta", timestamp: 3, text: "Here it is." }),
      };
      render(streaming);
      expect(image()).toBe(preview);
      render({
        ...streaming,
        running: false,
        items: applyEvent(streaming.items, { ...event, type: "message.completed", timestamp: 4, text: "Here it is." }),
      });
      expect(host.querySelectorAll(".media-card")).toHaveLength(1);
      expect(image()?.closest(".message-row")?.getAttribute("data-role")).toBe("assistant");

      // A stopped turn may never get a final message.
      render({ ...working, running: false });
      expect(image()?.getAttribute("src")).toBe(source);
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it("keeps deriveTurns fast and equivalent to full regrouping on a 1,500-tool turn", () => {
    let items = makeMegaTurnTimeline(150, 10);
    const initial = deriveTurns(null, items, true);
    expect(initial.turns).toEqual(splitTurns(groupTimeline(items), true));

    // Precompute 300 streamed frames so we isolate deriveTurns vs full groupTimeline+splitTurns
    const frames: TimelineItem[][] = [];
    let cur = items;
    for (let f = 0; f < 300; f += 1) {
      cur = applyEvent(cur, {
        type: "tool.output",
        sessionId: "s",
        provider: "claude",
        toolId: "live-shell",
        chunk: `line ${f}\n`,
        timestamp: f,
      });
      frames.push(cur);
    }

    const baselineMs = medianMs(() => {
      for (const frame of frames) splitTurns(keepGroups(initial.rows, groupTimeline(frame)), true);
    });

    let derived = initial;
    const incrementalMs = medianMs(() => {
      derived = initial;
      for (const frame of frames) derived = deriveTurns(derived, frame, true);
    });
    const speedup = baselineMs / Math.max(incrementalMs, 0.001);

    items = frames[frames.length - 1]!;
    expect(derived.turns).toEqual(splitTurns(groupTimeline(items), true));

    // Also verify tool.started append, tool.completed, and message.delta transition preserve exact parity
    items = applyEvent(items, {
      type: "tool.started",
      sessionId: "s",
      provider: "claude",
      tool: { id: "live-2", name: "Read", kind: "file_read", input: { path: "src/app.ts" } },
      timestamp: 500,
    });
    derived = deriveTurns(derived, items, true);
    expect(derived.turns).toEqual(splitTurns(groupTimeline(items), true));

    items = applyEvent(items, {
      type: "tool.completed",
      sessionId: "s",
      provider: "claude",
      toolId: "live-2",
      outcome: "success",
      timestamp: 501,
    });
    derived = deriveTurns(derived, items, true);
    expect(derived.turns).toEqual(splitTurns(groupTimeline(items), true));

    items = applyEvent(items, {
      type: "message.delta",
      sessionId: "s",
      provider: "claude",
      text: "All done! ",
      timestamp: 502,
    });
    derived = deriveTurns(derived, items, true);
    const workRef = derived.turns[0]!.work;
    expect(derived.turns).toEqual(splitTurns(groupTimeline(items), true));

    items = applyEvent(items, {
      type: "message.delta",
      sessionId: "s",
      provider: "claude",
      text: "Here is the summary.",
      timestamp: 503,
    });
    derived = deriveTurns(derived, items, true);
    // Streaming final reply keeps turn.work exact array identity!
    expect(derived.turns[0]!.work).toBe(workRef);
    expect(derived.turns).toEqual(splitTurns(groupTimeline(items), true));

    console.info(
      `[bench mega-turn 300 frames] median full=${baselineMs.toFixed(2)}ms vs O(1) tail=${incrementalMs.toFixed(2)}ms (${speedup.toFixed(1)}x faster)`,
    );
    expect(speedup).toBeGreaterThan(20);
    expect(incrementalMs, "Wall-clock limit").toBeLessThan(3);
  });

  it("collapsed WorkGroups unmount tool entries and ChatView streams inside a mega-turn fast", () => {
    setupDomGlobals();
    // The steps in view: a working turn folds them otherwise.
    localStorage.setItem("klein.thread.steps", "open");
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);

    let tab: Tab = {
      ...draftTab("p1", "local"),
      id: "tab-mega",
      chatId: "chat-mega",
      sessionId: "sess-mega",
      provider: "claude",
      status: "live",
      running: true,
      items: makeMegaTurnTimeline(20, 10), // 200 settled tool calls + 1 live shell
    };

    const tm0 = performance.now();
    act(() => root.render(<ChatView {...makeChatViewProps(tab, true)} />));
    const mountMs = performance.now() - tm0;

    // 20 collapsed multi-tool workgroups keep 0 mounted WorkEntry rows; only the 1 active lone tool is mounted!
    const mountedEntries = host.querySelectorAll(".work-entry").length;
    expect(mountedEntries).toBe(1);

    // Stream 60 tool.output chunks + 60 assistant reply tokens inside this 200-tool mega-turn
    const ts0 = performance.now();
    for (let i = 0; i < 60; i += 1) {
      tab = applyToTab(tab, { type: "tool.output", sessionId: "sess-mega", provider: "claude", toolId: "live-shell", chunk: `pass ${i}\n`, timestamp: i }, true);
      act(() => root.render(<ChatView {...makeChatViewProps(tab, true)} />));
    }
    for (let i = 0; i < 60; i += 1) {
      tab = applyToTab(tab, { type: "message.delta", sessionId: "sess-mega", provider: "claude", text: `word${i} `, timestamp: 100 + i }, true);
      act(() => root.render(<ChatView {...makeChatViewProps(tab, true)} />));
    }
    const streamMs = performance.now() - ts0;

    expect(host.textContent).toContain("word59");
    console.info(
      `[bench ChatView 200-tool mega-turn] mount=${mountMs.toFixed(1)}ms, mountedWorkEntries=${mountedEntries}/201, ` +
        `120 stream frames=${streamMs.toFixed(1)}ms (${(streamMs / 120).toFixed(2)}ms/frame)`,
    );
    if (process.env["KLEIN_BENCHMARK"] === "1") expect(streamMs / 120).toBeLessThan(1.5);

    act(() => root.unmount());
    host.remove();
  });
});

describe("TimelineMeta and streaming across 20 tabs with 300 turns in the active tab", () => {
  it("keeps attention, approvals, promptHistory, and closed ContextButton O(1) across streaming frames", () => {
    setupDomGlobals();
    const tabs: Tab[] = Array.from({ length: 20 }, (_, idx) => ({
      ...draftTab("p1", "local"),
      id: `tab-${idx}`,
      chatId: `chat-${idx}`,
      sessionId: `sess-${idx}`,
      provider: "claude",
      status: "live",
      running: idx === 0,
      items: makeMultiTurnTimeline(idx === 0 ? 300 : 100), // 2,102 items in active tab + 19 x 702 items
    }));

    // Warm up meta cache once on initial arrays
    for (const t of tabs) getTimelineMeta(t.items);
    const initialMeta = getTimelineMeta(tabs[0]!.items);
    const baseSubVersion = initialMeta.subagentVersion;

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);

    // Mount closed ContextButton once
    act(() =>
      root.render(
        <ContextButton git={null} refreshKey={0} tab={tabs[0]!} target={null} onOpenFile={STABLE_NOOP} onReview={STABLE_NOOP} />,
      ),
    );

    // Pre-generate 200 streaming tab snapshots so we compare pure per-frame App hot-path
    const snapshots: Tab[] = [];
    let curTab = tabs[0]!;
    for (let f = 0; f < 200; f += 1) {
      curTab = applyToTab(
        curTab,
        { type: "message.delta", sessionId: "sess-0", provider: "claude", text: `tok${f} `, timestamp: f },
        true,
      );
      snapshots.push(curTab);
    }

    // Each frame must reuse the metadata from before streaming. Otherwise,
    // repeated timings could hide an expensive first lookup for every frame.
    expect(snapshots.every((snap) => getTimelineMeta(snap.items) === initialMeta)).toBe(true);
    expect(initialMeta.subagentVersion).toBe(baseSubVersion);

    const optimizedMetaMs = medianMs(() => {
      for (const snap of snapshots) {
        tabs[0] = snap;
        openApprovals(tabs);
        for (const t of tabs) attentionOf(t);
        pendingPermission(snap.items);
        lastTurnEnd(snap);
        promptHistory(snap.items);
        getTimelineMeta(snap.items);
      }
    });

    // Compare against the full scan that ContextButton used to run per frame.
    const oldDetailsScanMs = medianMs(() => {
      for (const snap of snapshots) {
        const oldTurns = splitTurns(groupTimeline(snap.items), true);
        listAgents(oldTurns);
        chatFiles(snap.items);
      }
    });
    const speedup = oldDetailsScanMs / Math.max(optimizedMetaMs, 0.001);

    // Verify closed ContextButton renders cleanly across streaming frames without mounting popover
    for (let f = 0; f < 20; f += 1) {
      act(() =>
        root.render(
          <ContextButton git={null} refreshKey={0} tab={snapshots[f]!} target={null} onOpenFile={STABLE_NOOP} onReview={STABLE_NOOP} />,
        ),
      );
    }
    expect(host.querySelector(".details-pop")).toBeNull();

    console.info(
      `[bench 300-turn x 20-tab App+Details hot-path (200 frames)] median old Details scan alone=${oldDetailsScanMs.toFixed(2)}ms vs ` +
        `all O(1) meta checks=${optimizedMetaMs.toFixed(3)}ms (${speedup.toFixed(1)}x faster)`,
    );
    expect(speedup).toBeGreaterThan(15);
    expect(optimizedMetaMs).toBeLessThan(5);

    act(() => root.unmount());
    host.remove();
  });
});

describe("hidden background tab zero-work bailout", () => {
  it("skips reconciliation for inactive tabs while streaming and catches up immediately when activated", () => {
    setupDomGlobals();
    const hosts = Array.from({ length: 5 }, () => {
      const el = document.createElement("div");
      document.body.appendChild(el);
      return { el, root: createRoot(el) };
    });
    const tabs: Tab[] = Array.from({ length: 5 }, (_, i) => ({
      ...draftTab("p1", "local"),
      id: `bg-${i}`,
      chatId: `chat-bg-${i}`,
      sessionId: `sess-bg-${i}`,
      provider: "claude",
      status: "live",
      running: true,
      items: makeMultiTurnTimeline(120),
    }));

    // Initial mount as inactive
    for (let i = 0; i < 5; i += 1) {
      act(() => hosts[i]!.root.render(<ChatView {...makeChatViewProps(tabs[i]!, false)} />));
    }

    // Stream 60 frames to all 5 hidden tabs (300 total ChatView renders with active=false)
    const t0 = performance.now();
    for (let f = 0; f < 60; f += 1) {
      for (let i = 0; i < 5; i += 1) {
        tabs[i] = applyToTab(
          tabs[i]!,
          { type: "message.delta", sessionId: `sess-bg-${i}`, provider: "claude", text: `bg${i}_${f} `, timestamp: f },
          false,
        );
        act(() => hosts[i]!.root.render(<ChatView {...makeChatViewProps(tabs[i]!, false)} />));
      }
    }
    const hiddenMs = performance.now() - t0;

    // Hidden tab did not waste DOM updates yet
    expect(hosts[0]!.el.textContent).not.toContain("bg0_59");

    // Activating the tab immediately catches up to the exact latest streamed content
    act(() => hosts[0]!.root.render(<ChatView {...makeChatViewProps(tabs[0]!, true)} />));
    expect(hosts[0]!.el.textContent).toContain("bg0_59");

    console.info(`[bench 5 hidden 120-turn tabs x 60 frames (300 updates)] ${hiddenMs.toFixed(2)}ms (${(hiddenMs / 300).toFixed(4)}ms/update)`);
    expect(hiddenMs).toBeLessThan(30);

    for (const h of hosts) {
      act(() => h.root.unmount());
      h.el.remove();
    }
  });
});

describe("incremental streaming <Markdown> DOM (code blocks & plain prose)", () => {
  it("keeps wrapping local to the selected fence as it streams and gains highlighting", () => {
    setupDomGlobals();
    const host = document.createElement("div");
    const root = createRoot(host);
    const code = "function a(b) { return b + 1; }\nconst x = () => 2;";
    const start = "```text\nfirst\n```\n\n```\n";
    const buttons = () => host.querySelectorAll<HTMLButtonElement>(".code-wrap");
    const pressed = () => Array.from(buttons(), (button) => button.getAttribute("aria-pressed"));

    act(() => root.render(<Markdown streaming text={start + code.slice(0, 20)} />));
    expect(pressed()).toEqual(["false", "false"]);
    act(() => buttons()[1]!.querySelector("span")!.click());
    act(() => root.render(<Markdown streaming text={start + code} />));
    expect(pressed()).toEqual(["false", "true"]);

    act(() => root.render(<Markdown text={start + code + "\n```"} />));
    expect(host.querySelector(".hljs-keyword")).not.toBeNull();
    expect(pressed()).toEqual(["false", "true"]);
    expect(host.querySelectorAll("pre")[1]!.textContent).toBe(code);
    act(() => buttons()[1]!.click());
    expect(pressed()).toEqual(["false", "false"]);
    act(() => root.unmount());
  });

  it("streams a 150-line TypeScript code block incrementally in the DOM and matches fresh render identically", () => {
    setupDomGlobals();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);

    const lines = Array.from(
      { length: 150 },
      (_, i) => `export function compute${i}(x: number): number { return x * ${i} + 1; }`,
    );

    const t0 = performance.now();
    let initialBlockEl: Element | null = null;
    for (let l = 1; l <= lines.length; l += 1) {
      const md = "Streaming code:\n\n```typescript\n" + lines.slice(0, l).join("\n");
      act(() => root.render(<Markdown streaming text={md} />));
      if (l === 1) initialBlockEl = host.querySelector(".code-block");
    }
    const streamDomMs = performance.now() - t0;

    // Same `.code-block` wrapper element survived the entire 150-line stream without replacement!
    expect(host.querySelector(".code-block")).toBe(initialBlockEl);

    // Settle and compare DOM innerHTML against a fresh non-streaming render
    const finalMd = "Streaming code:\n\n```typescript\n" + lines.join("\n") + "\n```\n";
    act(() => root.render(<Markdown streaming={false} text={finalMd} />));
    // The boxes that hold its finished lines stay, so a selection in them does too; all else must be equal.
    const settled = host.cloneNode(true) as HTMLElement;
    expect(settled.querySelectorAll(".code-lines").length).toBeGreaterThan(1);
    for (const box of settled.querySelectorAll(".code-lines")) box.replaceWith(...box.childNodes);
    const settledHtml = settled.innerHTML;

    const freshHost = document.createElement("div");
    document.body.appendChild(freshHost);
    const freshRoot = createRoot(freshHost);
    act(() => freshRoot.render(<Markdown streaming={false} text={finalMd} />));
    expect(settledHtml).toBe(freshHost.innerHTML);

    console.info(`[bench <Markdown> 150-line TS code DOM stream] ${streamDomMs.toFixed(1)}ms (${(streamDomMs / 150).toFixed(2)}ms/frame)`);
    if (process.env["KLEIN_BENCHMARK"] === "1") expect(streamDomMs).toBeLessThan(250);

    act(() => {
      root.unmount();
      freshRoot.unmount();
    });
    host.remove();
    freshHost.remove();
  });

  it("updates streaming plain prose in-place via Text.data and transitions cleanly to inline markdown & XSS fencing", () => {
    setupDomGlobals();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);

    act(() => root.render(<Markdown streaming text="Hello" />));
    const p = host.querySelector("p");
    expect(p?.textContent).toBe("Hello");

    act(() => root.render(<Markdown streaming text="Hello world from Klein" />));
    // Reused exact same <p> DOM node in place!
    expect(host.querySelector("p")).toBe(p);
    expect(p?.textContent).toBe("Hello world from Klein");

    // Transition to inline bold + script attempt -> falls back to DOMPurify cleanly
    act(() => root.render(<Markdown streaming text="Hello **world** <script>alert(1)</script>" />));
    expect(host.querySelector("strong")?.textContent).toBe("world");
    expect(host.querySelector("script")).toBeNull();

    // Code block containing HTML/XSS payloads stays strictly escaped text with zero injected elements
    act(() =>
      root.render(
        <Markdown
          streaming={false}
          text={'```html\n<img src=x onerror="alert(1)"><script>evil()</script>\n```'}
        />,
      ),
    );
    expect(host.querySelector("img")).toBeNull();
    expect(host.querySelector("script")).toBeNull();
    expect(host.querySelector("code.hljs")?.textContent).toContain('<img src=x onerror="alert(1)">');

    act(() => root.unmount());
    host.remove();
  });
});

describe("O(1) WorkEntry collapsed predicates & WorkGroup unmount", () => {
  it("hasEditDiffs and hasExtraInput match editDiffs and extraInput across all input shapes", () => {
    const cases: ToolItem[] = [
      { kind: "tool", id: "1", toolId: "1", name: "Read", toolKind: "file_read", input: { path: "a.ts" }, output: "", status: "success" },
      { kind: "tool", id: "2", toolId: "2", name: "Read", toolKind: "file_read", input: { path: "a.ts", limit: 50 }, output: "", status: "success" },
      { kind: "tool", id: "3", toolId: "3", name: "Edit", toolKind: "file_edit", input: { file_path: "a.ts", old_string: "a", new_string: "b" }, output: "", status: "success" },
      { kind: "tool", id: "4", toolId: "4", name: "Write", toolKind: "file_edit", input: { file_path: "a.ts", content: "hello" }, output: "", status: "success" },
      { kind: "tool", id: "5", toolId: "5", name: "Edit", toolKind: "file_edit", input: { edits: [{ old_string: "x", new_string: "y" }] }, output: "", status: "success" },
      { kind: "tool", id: "6", toolId: "6", name: "Edit", toolKind: "file_edit", input: { changes: [{ path: "a.ts", diff: "hello", kind: { type: "add" } }] }, output: "", status: "success" },
      { kind: "tool", id: "7", toolId: "7", name: "Edit", toolKind: "file_edit", input: { foo: "bar" }, output: "", status: "success" },
      { kind: "tool", id: "8", toolId: "8", name: "Bash", toolKind: "shell", input: null, output: "", status: "success" },
    ];
    for (const item of cases) {
      expect(hasEditDiffs(item.input), item.id).toBe(editDiffs(item.input) !== undefined);
      expect(hasExtraInput(item), item.id).toBe(extraInput(item) !== "");
    }
  });

  it("WorkGroup keeps collapsed multi-tool children unmounted until opened", () => {
    setupDomGlobals();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);

    const row: WorkGroupRow = {
      kind: "group",
      id: "g-1",
      entries: Array.from({ length: 12 }, (_, i) => ({
        kind: "tool",
        id: `t-${i}`,
        toolId: `t-${i}`,
        name: "Read",
        toolKind: "file_read",
        input: { path: `src/f-${i}.ts` },
        output: "ok",
        status: "success",
      })),
    };

    // Still at work, it stays a line until it's opened too.
    const running = { ...row, entries: row.entries.map((entry, i) => (i === 11 ? { ...entry, status: "running" as const } : entry)) } as WorkGroupRow;
    act(() => root.render(<WorkGroup row={running} />));
    expect(host.querySelectorAll(".work-entry").length).toBe(0);
    act(() => root.render(<WorkGroup row={row} />));
    expect(host.querySelectorAll(".work-entry").length).toBe(0);

    const head = host.querySelector<HTMLButtonElement>(".workgroup-head")!;
    act(() => head.click());
    expect(host.querySelectorAll(".work-entry").length).toBe(12);

    act(() => root.unmount());
    host.remove();
  });
});
