// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatView } from "../src/renderer/chat.js";
import { holdPrompt } from "../src/renderer/held-prompts.js";
import { MessageStashProvider } from "../src/renderer/message-stash.js";
import { draftTab, type Tab } from "../src/renderer/state.js";

let host: HTMLDivElement;
let root: Root;
let frames: FrameRequestCallback[] = [];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("klein", {});
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => frames.push(run));
  Element.prototype.scrollIntoView = () => undefined;
  host = document.body.appendChild(document.createElement("div"));
  host.className = "panes";
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  frames = [];
  host.remove();
  vi.unstubAllGlobals();
});

const noop = () => undefined;
type Props = ComponentProps<typeof ChatView>;

const cold: Tab = { ...draftTab("p", "local"), id: "tab", chatId: "chat", provider: "claude", status: "cold", modeUnknown: true, title: "Chat" };
const live = (tab: Tab): Tab => ({ ...tab, status: "live", sessionId: "s", attachmentsSupported: true });

function show(tab: Tab, extra: Partial<Props> = {}) {
  const props: Props = {
    active: true, builtins: [], connection: undefined, cwd: "/repo", providers: null, tab, vimMode: false,
    onBuiltin: () => true, onCancelQueued: noop, onCheckAgents: noop, onComputerControl: noop, onEdit: noop,
    onHoldQueued: async () => true, onEditQueued: async () => true, onQueuedEditMissed: noop, onEffortChange: noop, onFastModeChange: noop, onFork: noop, onInterrupt: noop,
    onModeChange: noop, onModelChange: noop, onAccountChange: noop, onContinueWith: noop, onPickProvider: noop, onOpenFile: noop, onPrefillApplied: noop,
    onProjectSettings: noop, onReplySummary: noop, onRespondComputer: noop, onRespondPermission: noop,
    onRestart: noop, onRestoreTurn: noop, onRetry: noop, onRetryModels: noop, onReview: noop,
    onSend: async () => undefined, onSentAway: noop, onShowRun: noop, onSteerQueued: noop, onUndoRestore: noop,
    ...extra,
  };
  act(() => root.render(<MessageStashProvider initial={[]} tabId={tab.id}><ChatView {...props} /></MessageStashProvider>));
}

const field = () => host.querySelector<HTMLTextAreaElement>("textarea")!;
const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label^="${label}"]`)!;
const type = (text: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field(), text);
  field().dispatchEvent(new Event("input", { bubbles: true }));
});
const enter = () => act(async () => {
  field().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
});

describe("a chat whose agent isn't up", () => {
  it("has its message box, focused and with the saved draft, from the first frame, and keeps the same one", () => {
    const tab: Tab = { ...cold, reopened: { draft: "half a thought" } };
    show(tab);
    const box = field();
    expect(document.activeElement).toBe(box);
    expect(box.value).toBe("half a thought");
    show({ ...tab, status: "starting" });
    type("a whole one");
    show(live(tab));
    expect(field()).toBe(box);
    expect(box.value).toBe("a whole one");
    expect(document.activeElement).toBe(box);
  });

  it("says the agent is starting, sends what is typed, and leaves what needs a session until it is up", async () => {
    const onSend = vi.fn(async () => undefined);
    const starting: Tab = { ...cold, status: "starting" };
    show(starting, { onSend });
    expect(field().placeholder).toBe("Ask a follow-up while Claude Code starts…");
    expect(host.querySelector(".chat > [role=status]")!.textContent).toBe("Starting Claude Code…");
    for (const label of ["Attach files", "Model", "Permissions", "Dictate"]) expect(button(label).disabled).toBe(true);
    // A chat from before modes were kept: it isn't known yet, so none is claimed.
    expect(button("Permissions").getAttribute("aria-label")).toBe("Permissions");
    type("fix the date");
    await enter();
    expect(onSend).toHaveBeenCalledExactlyOnceWith("tab", expect.objectContaining({ text: "fix the date" }), undefined);
    expect(field().value).toBe("");
    show(live(starting), { onSend });
    for (const label of ["Attach files", "Model", "Permissions", "Dictate"]) expect(button(label).disabled).toBe(false);
  });

  it("shows a held message over the box, with what it waits for", () => {
    show(holdPrompt({ ...cold, status: "starting" }, "1", { text: "fix the date", attachments: [] }));
    const head = host.querySelector(".queue-tray .tab-head")!;
    expect(head.textContent).toBe("Queued until Claude Code starts");
    expect(head.getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelector(".queue-text")!.textContent).toBe("fix the date");
    expect(button("Edit queued message")).not.toBeNull();
    expect(button("Remove from queue")).not.toBeNull();
    expect(button("Steer")).toBeNull();
  });

  it("keeps the text beside the error and Try again when the agent doesn't start", () => {
    const onRestart = vi.fn();
    const onPrefillApplied = vi.fn();
    show({ ...cold, status: "starting" });
    type("typed since");
    act(() => field().setSelectionRange(5, 5));
    show({ ...cold, status: "error", error: "Not signed in", prefill: { text: "sent", quiet: true, nonce: 1 } }, { onRestart, onPrefillApplied });
    act(() => { for (const run of frames.splice(0)) run(0); });
    expect(field().value).toBe("sent\n\ntyped since");
    expect(field().selectionStart).toBe("sent\n\ntyped".length);
    expect(onPrefillApplied).toHaveBeenCalledOnce();
    const alert = host.querySelector(".composer-shell [role=alert]")!;
    expect(alert.textContent).toContain("Claude Code is signed out.");
    act(() => [...alert.querySelectorAll("button")].find((entry) => entry.textContent!.includes("Try again"))!.click());
    expect(onRestart).toHaveBeenCalledExactlyOnceWith("tab");
  });

  it("doesn't take the focus from a field elsewhere when text comes back", () => {
    show({ ...cold, status: "starting" });
    const search = document.body.appendChild(document.createElement("input"));
    search.focus();
    show({ ...cold, status: "error", error: "No", prefill: { text: "sent", quiet: true, nonce: 1 } });
    expect(field().value).toBe("sent");
    expect(document.activeElement).toBe(search);
    search.remove();
  });

  it("works the same for a chat on another computer, whose connection may still be coming up", async () => {
    const onSend = vi.fn(async () => undefined);
    const connection = { id: "server", kind: "remote" as const, label: "Workshop", status: "reconnecting" as const };
    show({ ...cold, connectionId: "server", local: false, status: "starting" }, { onSend, connection });
    type("over there");
    await enter();
    expect(onSend).toHaveBeenCalledExactlyOnceWith("tab", expect.objectContaining({ text: "over there" }), undefined);
    expect(host.querySelector(".connection-notice")).toBeNull();
  });

  it("holds nothing while the chat switches agents: the message on its way there stays put", async () => {
    const onSend = vi.fn(async () => undefined);
    const handoff = { provider: "codex" as const, model: null, models: [], effort: null, effortSupported: false };
    show({ ...live(cold), status: "starting", handoff }, { onSend });
    expect(field().disabled).toBe(true);
    expect(field().placeholder).toBe("Switching agents…");
    expect(host.querySelector(".queue-tray")).toBeNull();
  });

  it("still offers Resume instead of a box for a chat that ended", () => {
    show({ ...live(cold), ended: true });
    expect(field()).toBeNull();
    expect(host.querySelector(".ended-bar")!.textContent).toContain("Resume");
  });
});
