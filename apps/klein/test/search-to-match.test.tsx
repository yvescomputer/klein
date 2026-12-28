// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChatView, type ChatViewProps } from "../src/renderer/chat.js";
import { draftTab, type Tab } from "../src/renderer/state.js";
import type { TimelineItem } from "../src/renderer/timeline.js";
import { searchSnippet } from "../src/shared/search-snippet.js";

const none = () => undefined;
let host: HTMLDivElement;
let root: Root;
let shown: ReturnType<typeof vi.fn<(tabId: string) => void>>;

beforeEach(() => {
  (globalThis as Record<string, unknown>)["IS_REACT_ACT_ENVIRONMENT"] = true;
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  window.matchMedia = vi.fn().mockReturnValue({ matches: true, addEventListener: none, removeEventListener: none });
  Element.prototype.scrollIntoView = vi.fn();
  Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 10, 10);
  Object.defineProperty(window, "klein", {
    configurable: true,
    value: new Proxy({}, { get: () => vi.fn().mockResolvedValue([]) }),
  });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  shown = vi.fn<(tabId: string) => void>();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const reply = (i: number) => `Step ${i} is done.${[3, 14, 30].includes(i) ? ` The heron ${i} is fixed.` : ""}`;
function history(prefix: string, turns: number, tools = 0): TimelineItem[] {
  return Array.from({ length: turns }, (_, i): TimelineItem[] => [
    { kind: "user", id: `${prefix}u${i}`, text: `Step ${i}, please.`, at: i, turnId: `t${i}`, turnEndedAt: i + 1 },
    ...Array.from({ length: tools }, (_, k): TimelineItem => ({
      kind: "tool", id: `${prefix}t${i}-${k}`, toolId: `t${i}-${k}`, name: "Bash", toolKind: "shell",
      input: { command: "ls" }, output: "", status: "success",
    })),
    { kind: "assistant", id: `${prefix}a${i}`, text: reply(i), streaming: false },
  ]).flat();
}
const at = (i: number) => ({
  query: "heron", role: "assistant" as const, snippet: searchSnippet(reply(i), reply(i).indexOf("heron"), 5),
});
const base = (over: Partial<Tab>): Tab => ({
  ...draftTab("p1", "local"), id: "tab", chatId: "chat", provider: "claude", sessionId: "s", status: "live", ...over,
});

async function show(tab: Tab) {
  const handlers = new Proxy({}, { get: () => none }) as ChatViewProps;
  const names = [
    "onBuiltin", "onCancelQueued", "onCheckAgents", "onComputerControl", "onEdit", "onEditQueued", "onEffortChange",
    "onFastModeChange", "onFork", "onInterrupt", "onModeChange", "onModelChange", "onPickProvider", "onOpenFile",
    "onPrefillApplied", "onProjectSettings", "onReplySummary", "onRespondComputer", "onRespondPermission", "onRestart",
    "onRestoreTurn", "onRetry", "onRetryModels", "onReview", "onSend", "onSentAway", "onShowRun", "onSteerQueued", "onUndoRestore",
  ] as const;
  const props = Object.fromEntries(names.map((name) => [name, handlers[name]])) as unknown as ChatViewProps;
  await act(async () => {
    root.render(
      <ChatView {...props} active builtins={[]} connection={undefined} providers={null} tab={tab} vimMode={false} onFoundShown={shown} />,
    );
  });
}
/** Waits for the page to come to it: the search is deferred, and rows mount a frame or two after they're asked for. */
async function until(check: () => void) {
  for (let left = 150; ; left -= 1) {
    try { return check(); } catch (error) { if (left === 0) throw error; }
    await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
  }
}
const bar = () => host.querySelector<HTMLInputElement>(".find-input");
const count = () => host.querySelector(".find-count")?.textContent;
const drawn = (id: string) => host.querySelector(`[data-find="${id}"]`) !== null;

it("opens a chat at the match, laying out the old turn it is in", async () => {
  await show(base({ items: history("", 40), found: at(14) }));
  expect(bar()?.value).toBe("heron");
  await until(() => expect(count()).toBe("2 of 3"));
  await until(() => expect(drawn("a14")).toBe(true));
  expect(document.activeElement).not.toBe(bar());
  expect(shown).toHaveBeenCalledWith("tab");
});

it("lays out the turn in a shorter chat with much work too", async () => {
  await show(base({ items: history("", 26, 7), found: at(14) }));
  await until(() => expect(drawn("a14")).toBe(true));
});

it("shows the message the result was for, not the newest match", async () => {
  await show(base({ items: history("", 40), found: at(30) }));
  await until(() => expect(count()).toBe("3 of 3"));
});

it("shows the match in a chat already open, and again for the same search", async () => {
  const items = history("", 40);
  await show(base({ items }));
  expect(bar()).toBeNull();
  await show(base({ items, found: at(3) }));
  await until(() => expect(count()).toBe("1 of 3"));
  await show(base({ items }));
  await show(base({ items, found: at(30) }));
  await until(() => expect(count()).toBe("3 of 3"));
});

it("keeps to the match when the server's history replaces the saved one", async () => {
  const found = at(30);
  await show(base({ status: "starting", items: history("old-", 40), found }));
  await until(() => expect(count()).toBe("3 of 3"));
  expect(shown).not.toHaveBeenCalled();
  await show(base({ items: history("new-", 40), found }));
  await until(() => expect(count()).toBe("3 of 3"));
  expect(shown).toHaveBeenCalledWith("tab");
});

it("isn't pulled back to the end by a scroll reported late", async () => {
  await show(base({ status: "starting", items: history("", 40), found: at(3) }));
  const jump = () => host.querySelector(".jump-latest");
  await until(() => expect(jump()).not.toBeNull());
  const thread = host.querySelector<HTMLElement>(".thread")!;
  Object.defineProperties(thread, { scrollHeight: { value: 5000 }, clientHeight: { value: 500 } });
  thread.scrollTop = 4500;
  act(() => { thread.dispatchEvent(new Event("scroll")); });
  expect(jump()).not.toBeNull();
});

it("opens as usual when the match can't be found", async () => {
  await show(base({ items: history("", 40), found: { query: "egret", role: "user", snippet: "egret" } }));
  await act(async () => { await new Promise((done) => setTimeout(done, 100)); });
  expect(bar()).toBeNull();
  expect(host.querySelector(".jump-latest")).toBeNull();
  expect(shown).toHaveBeenCalledWith("tab");
});
