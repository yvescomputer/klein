// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatView, estimateTurnHeight } from "../src/renderer/chat.js";
import { draftTab, type Tab } from "../src/renderer/state.js";
import { nextId, type TimelineItem } from "../src/renderer/timeline.js";
import { groupTimeline, splitTurns } from "../src/renderer/workgroups.js";

const STABLE_BUILTINS: readonly never[] = [];
const STABLE_NOOP = () => undefined;
const STABLE_ASYNC_NOOP = async () => undefined;
const STABLE_BUILTIN_HANDLER = () => true as const;

function setupDomGlobals() {
  (globalThis as Record<string, unknown>)["IS_REACT_ACT_ENVIRONMENT"] = true;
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
    },
  });
}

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

function makeLongChatItems(turnCount: number): TimelineItem[] {
  const items: TimelineItem[] = [];
  for (let t = 0; t < turnCount; t += 1) {
    const turnId = `turn-${t}`;
    const longReply = t % 2 === 0;
    const code = Array.from({ length: longReply ? 35 : 5 }, (_, i) => `const line_${t}_${i} = ${i};`).join("\n");
    items.push({
      kind: "user",
      id: `u-${t}`,
      turnId,
      at: t * 10_000,
      turnEndedAt: t * 10_000 + 2_000,
      text: longReply ? `Turn ${t}: refactor module ${t} with full error handling` : `Turn ${t}: ok?`,
    });
    items.push({
      kind: "tool",
      id: nextId(),
      toolId: `tool-${t}`,
      name: "Read",
      toolKind: "file_read",
      input: { path: `src/mod_${t}.ts` },
      output: "ok",
      status: "success",
    });
    items.push({
      kind: "assistant",
      id: `a-${t}`,
      streaming: false,
      text: longReply ? `### Turn ${t}\n\nUpdated module ${t}.\n\n\`\`\`ts\n${code}\n\`\`\`` : `Done ${t}.`,
    });
  }
  return items;
}

describe("long chat scroll virtualization", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("estimates content-proportional placeholder heights instead of a flat 180px guess", () => {
    const items = makeLongChatItems(4);
    const turns = splitTurns(groupTimeline(items), false);
    const longHeight = estimateTurnHeight(turns[0]!);
    const shortHeight = estimateTurnHeight(turns[1]!);

    expect(longHeight).toBeGreaterThan(600);
    expect(shortHeight).toBeLessThan(260);
    expect(longHeight).toBeGreaterThan(shortHeight * 2.5);
  });

  it("syncs viewport on first wheel-up so turn 0 is not mounted when scrolling up from the bottom", () => {
    setupDomGlobals();
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    const items = makeLongChatItems(60);
    const tab: Tab = {
      ...draftTab("p1", "local"),
      chatId: "chat-scroll",
      sessionId: "sess-scroll",
      provider: "claude",
      status: "live",
      running: false,
      items,
    };

    try {
      act(() => root.render(<ChatView {...makeChatViewProps(tab, true)} />));
      const thread = host.querySelector<HTMLElement>(".thread")!;
      // Placeholders should have varying content-estimated heights, not all 180px.
      const placeholders = [...host.querySelectorAll<HTMLElement>(".turn-placeholder")];
      expect(placeholders.length).toBeGreaterThan(40);
      const heights = placeholders.map((el) => parseInt(el.style.height, 10));
      expect(Math.max(...heights)).toBeGreaterThan(600);

      // Simulate being scrolled to the bottom and wheeling up once.
      Object.defineProperties(thread, {
        scrollHeight: { value: 45_000, configurable: true },
        clientHeight: { value: 900, configurable: true },
      });
      thread.scrollTop = 44_100;

      act(() => {
        thread.dispatchEvent(new WheelEvent("wheel", { deltaY: -120, bubbles: true, cancelable: true }));
      });

      const firstChild = host.querySelector(".thread-inner")?.firstElementChild;
      expect(firstChild?.classList.contains("turn-placeholder")).toBe(true);
      expect(firstChild?.classList.contains("turn-block")).toBe(false);
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it("subtracts the 24px settled overlap and ignores content-visibility-skipped ResizeObserver entries", () => {
    setupDomGlobals();
    const roByElement = new Map<Element, ResizeObserverCallback>();
    globalThis.ResizeObserver = class {
      private readonly cb: ResizeObserverCallback;
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb;
      }
      observe(el: Element) {
        roByElement.set(el, this.cb);
      }
      unobserve(el: Element) {
        roByElement.delete(el);
      }
      disconnect() {}
    };
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    const items = makeLongChatItems(45);
    const tab: Tab = {
      ...draftTab("p1", "local"),
      chatId: "chat-ro",
      sessionId: "sess-ro",
      provider: "claude",
      status: "live",
      running: false,
      items,
    };

    try {
      act(() => root.render(<ChatView {...makeChatViewProps(tab, true)} />));
      const thread = host.querySelector<HTMLElement>(".thread")!;
      Object.defineProperties(thread, {
        scrollHeight: { value: 30_000, configurable: true },
        clientHeight: { value: 900, configurable: true },
      });
      // Scroll near the top so turn 0 mounts as a settled .turn-block.
      thread.scrollTop = 500;
      act(() => {
        thread.dispatchEvent(new WheelEvent("wheel", { deltaY: -120, bubbles: true, cancelable: true }));
      });
      thread.scrollTop = 0;
      act(() => {
        thread.dispatchEvent(new Event("scroll", { bubbles: true }));
      });

      const firstBlock = host.querySelector<HTMLElement>('.turn-block[data-turn-id="u-0"]');
      expect(firstBlock).not.toBeNull();
      expect(firstBlock?.style.containIntrinsicBlockSize).toMatch(/^auto \d+px$/);
      const roCallback = roByElement.get(firstBlock!);
      expect(roCallback).toBeDefined();

      // First report a real laid-out measurement: borderBoxSize 524px => stored layout height 500px (minus 24px overlap).
      const checkVis = vi.fn().mockReturnValue(true);
      (firstBlock as unknown as { checkVisibility: typeof checkVis }).checkVisibility = checkVis;
      act(() => {
        roCallback!(
          [{ target: firstBlock!, borderBoxSize: [{ blockSize: 524, inlineSize: 700 }], contentRect: { height: 500 } } as unknown as ResizeObserverEntry],
          {} as ResizeObserver,
        );
      });

      // Then report a skipped content-visibility:auto entry (204px = 180+24): must be ignored!
      checkVis.mockReturnValue(false);
      act(() => {
        roCallback!(
          [{ target: firstBlock!, borderBoxSize: [{ blockSize: 204, inlineSize: 700 }], contentRect: { height: 180 } } as unknown as ResizeObserverEntry],
          {} as ResizeObserver,
        );
      });

      // Scroll back down to bottom so turn 0 unmounts into a placeholder and verify its stored height is 500px.
      thread.scrollTop = 29_100;
      act(() => {
        thread.dispatchEvent(new Event("scroll", { bubbles: true }));
      });
      const placeholder0 = host.querySelector<HTMLElement>('.turn-placeholder[data-turn-id="u-0"]');
      expect(placeholder0?.style.height).toBe("500px");
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });
});
