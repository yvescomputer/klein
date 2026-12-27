// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderStatus } from "@klein-kit/core";
import { ChatView } from "../src/renderer/chat.js";
import { CHOOSE_MODEL_EVENT } from "../src/renderer/composer-extras.js";
import { MessageStashProvider } from "../src/renderer/message-stash.js";
import { problemOf, spentLimit, startProblem, workBefore, type Problem } from "../src/renderer/problems.js";
import { SETUP_EVENT } from "../src/renderer/recovery.js";
import { applyToTab, draftTab, type Tab } from "../src/renderer/state.js";
import type { TimelineItem } from "../src/renderer/timeline.js";
import type { ConnectionInfo } from "../src/shared/ipc.js";

const HOUR = 3_600_000;

describe("what an agent's error is about", () => {
  it.each<[string, string | undefined, Problem | undefined]>([
    ["codex is not installed: install: npm i -g @openai/codex", undefined, "install"],
    ["claude is installed but not logged in", undefined, "sign-in"],
    ["Invalid API key · Please run /login", "authentication_failed", "sign-in"],
    ["OAuth token has expired", undefined, "sign-in"],
    ["There's an issue with the selected model (demo-1). It may not exist or you may not have access to it.", "invalid_request", "model"],
    ["The 'demo-1' model is not supported when using Codex with a ChatGPT account.", undefined, "model"],
    ["You've hit your limit · resets 3pm", "rate_limit", "limit"],
    ["You've hit your usage limit.", "usageLimitExceeded", "limit"],
    ["Credit balance is too low", "billing_error", "credits"],
    ["Prompt is too long", undefined, "context"],
    ["Claude turn failed", "rate_limit", "busy"],
    ["API Error: 529 overloaded_error", undefined, "busy"],
    ["stream disconnected before completion", "responseStreamDisconnected", "network"],
    ["The tests could not be run", "FAKE_FAILURE", undefined],
    ["error_during_execution", "error_during_execution", undefined],
  ])("%s", (message, code, problem) => expect(problemOf(message, code)).toBe(problem));

  it("tells a server out of reach from the agent's own trouble on it", () => {
    expect(startProblem("connect ECONNREFUSED 10.0.0.2:4600", undefined)).toBe("network");
    expect(startProblem("connect ECONNREFUSED 10.0.0.2:4600", { offline: true })).toBe("server");
    expect(startProblem("server rejected the token", { offline: true })).toBe("server");
    expect(startProblem("claude is installed but not logged in", { offline: false })).toBe("sign-in");
    expect(startProblem("No such folder", { offline: false })).toBeUndefined();
  });
});

describe("the limit a chat waits for", () => {
  const now = Date.now();

  it("is the used up one that frees last, in seconds or milliseconds", () => {
    expect(spentLimit([
      { name: "five_hour", usedPercent: 100, resetsAt: (now + 2 * HOUR) / 1000 },
      { name: "seven_day", usedPercent: 100, resetsAt: now + 50 * HOUR },
      { name: "overage", usedPercent: 40 },
    ], undefined, null)).toEqual({ name: "Weekly limit", resets: "resets in 2d" });
  });

  it("leaves out another model's, and says when the time has passed", () => {
    const opus = { name: "seven_day_opus", usedPercent: 100, resetsAt: now + HOUR };
    expect(spentLimit([opus], undefined, "claude-sonnet-5-6")).toBeUndefined();
    expect(spentLimit([opus], undefined, "claude-opus-5-6")?.name).toBe("Weekly limit (Opus)");
    expect(spentLimit([{ name: "five_hour", usedPercent: 100, resetsAt: now - HOUR }], undefined, null))
      .toEqual({ name: "5-hour limit", passed: true });
  });

  it("falls back to the account's plan", () => {
    const plan = [{ id: "primary", label: "5-hour limit", usedPercent: 100, resetsAt: now + 3 * HOUR }];
    expect(spentLimit(undefined, plan, null)).toEqual({ name: "5-hour limit", resets: "resets in 3h" });
    expect(spentLimit(undefined, [{ ...plan[0]!, usedPercent: 60 }], null)).toBeUndefined();
  });
});

const tool = (id: string, toolKind: "shell" | "file_edit", input: unknown, status: "success" | "error" | "running" = "success"): TimelineItem =>
  ({ kind: "tool", id, toolId: id, name: id, toolKind, input, output: "", status });

it("counts what a failed turn did, a file once and a failed edit not at all", () => {
  const edit = tool("a", "file_edit", { file_path: "/repo/a.ts" }) as Extract<TimelineItem, { kind: "tool" }>;
  expect(workBefore([
    { kind: "group", id: "g", entries: [edit, { ...edit, id: "b" }] },
    tool("c", "file_edit", { file_path: "/repo/c.ts" }, "error"),
    tool("d", "shell", { command: "pnpm test" }, "error"),
  ])).toBe("changed 1 file and ran 1 command");
  expect(workBefore([])).toBeUndefined();
});

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("klein", {});
  Element.prototype.scrollIntoView = () => undefined;
  host = document.body.appendChild(document.createElement("div"));
  host.className = "panes";
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const noop = () => undefined;
type Props = ComponentProps<typeof ChatView>;

const live: Tab = {
  ...draftTab("p", "local"), id: "tab", chatId: "chat", sessionId: "s", provider: "claude", status: "live", title: "Chat",
  attachmentsSupported: true, modelChangeSupported: true, running: true,
  items: [{ kind: "user", id: "u", text: "Fix the date", at: 1, turnId: "t" }],
};
const failed = (message: string, code?: string, tab: Tab = live): Tab =>
  applyToTab(tab, { type: "turn.failed", timestamp: 2, provider: "claude", raw: null, turnId: "t", error: { message, ...(code ? { code } : {}) } } as never, true);

function show(tab: Tab, extra: Partial<Props> = {}) {
  const props: Props = {
    active: true, builtins: [], connection: undefined, cwd: "/repo", providers: null, tab, vimMode: false,
    onBuiltin: () => true, onCancelQueued: noop, onCheckAgents: noop, onComputerControl: noop, onEdit: noop,
    onHoldQueued: async () => true, onEditQueued: async () => true, onQueuedEditMissed: noop, onEffortChange: noop, onFastModeChange: noop, onFork: noop, onInterrupt: noop,
    onModeChange: noop, onModelChange: noop, onPickProvider: noop, onOpenFile: noop, onPrefillApplied: noop,
    onProjectSettings: noop, onReplySummary: noop, onRespondComputer: noop, onRespondPermission: noop,
    onRestart: noop, onRestoreTurn: noop, onRetry: noop, onRetryModels: noop, onReview: noop,
    onSend: async () => undefined, onSentAway: noop, onShowRun: noop, onSteerQueued: noop, onUndoRestore: noop,
    ...extra,
  };
  act(() => root.render(<MessageStashProvider initial={[]} tabId={tab.id}><ChatView {...props} /></MessageStashProvider>));
}

const notice = () => host.querySelector<HTMLElement>(".notice")!;
const button = (label: string, within: ParentNode = host) =>
  [...within.querySelectorAll("button")].find((entry) => entry.textContent!.trim() === label);
const heard = (name: string) => {
  const listener = vi.fn();
  window.addEventListener(name, listener);
  return listener;
};

describe("a failed turn", () => {
  it("names the limit and its reset, and leaves the model and the retry to the user", () => {
    const onRetry = vi.fn(), onModelChange = vi.fn(), onPickProvider = vi.fn();
    const chooses = heard(CHOOSE_MODEL_EVENT), usage = heard("klein:usage");
    const limits = [{ name: "five_hour", usedPercent: 100, resetsAt: Date.now() + 2 * HOUR }];
    show({ ...failed("You've hit your limit", "rate_limit"), limits }, { onRetry, onModelChange, onPickProvider });
    expect(notice().textContent).toContain("Claude Code's 5-hour limit is used up. It resets in 2h.");
    expect(notice().textContent).toContain("You've hit your limit");
    act(() => button("Choose a model", notice())!.click());
    expect(chooses).toHaveBeenCalledOnce();
    act(() => button("See usage", notice())!.click());
    expect(usage).toHaveBeenCalledOnce();
    expect([onRetry, onModelChange, onPickProvider].map((spy) => spy.mock.calls.length)).toEqual([0, 0, 0]);
    act(() => button("Retry", notice())!.click());
    expect(onRetry).toHaveBeenCalledExactlyOnceWith("tab", undefined);
  });

  it("says which agent the next message goes to once another is chosen", () => {
    show({ ...failed("You've hit your limit", "rate_limit"), handoff: { provider: "codex", model: null, effort: null } as never });
    expect(notice().textContent).toContain("Your next message goes to Codex. Retry stays with Claude Code.");
  });

  it("gives the sign-in steps, looks again once per press and says what it found", async () => {
    let done: () => void = noop;
    const onRecheckAgents = vi.fn(() => new Promise<void>((resolve) => { done = () => resolve(); }));
    const setup = heard(SETUP_EVENT);
    const out: ProviderStatus = { provider: "claude", installed: true, authenticated: false };
    const tab = failed("Please run /login", "authentication_failed");
    show(tab, { onRecheckAgents, providers: [out] });
    expect(notice().textContent).toContain("Claude Code needs you to sign in.");
    expect([...notice().querySelectorAll("code")].map((code) => code.textContent)).toEqual(["claude", "/login"]);
    act(() => button("Check again", notice())!.click());
    const checking = button("Checking…", notice())!;
    expect(checking.disabled).toBe(false);
    act(() => checking.click());
    expect(onRecheckAgents).toHaveBeenCalledExactlyOnceWith("local");
    await act(async () => done());
    expect(notice().querySelector(".recovery-found")!.textContent).toBe("Claude Code still says it isn't signed in.");
    show(tab, { onRecheckAgents, providers: [{ ...out, authenticated: true }] });
    expect(notice().querySelector(".recovery-found")!.textContent).toBe("Claude Code is signed in now.");
    act(() => button("Open setup", notice())!.click());
    expect(setup).toHaveBeenCalledOnce();
  });

  it("keeps an unknown error in the agent's words, with what was done before it", () => {
    const tab: Tab = { ...live, items: [...live.items, tool("e", "file_edit", { file_path: "/repo/a.ts" }), tool("s", "shell", { command: "pnpm test" })] };
    show(failed("The sandbox went away", "FAKE_FAILURE", tab));
    expect(notice().querySelector(".recovery-title")).toBeNull();
    expect(notice().textContent).toContain("The sandbox went away");
    expect(notice().textContent).toContain("It changed 1 file and ran 1 command before that.");
    show(failed("The sandbox went away", "FAKE_FAILURE"));
    expect(notice().querySelector(".recovery")).toBeNull();
    expect(button("Retry", notice())).toBeDefined();
  });

  it("offers nothing on a failure that is behind the chat", () => {
    const tab = failed("You've hit your limit", "rate_limit");
    show({ ...tab, items: [...tab.items, { kind: "user", id: "u2", text: "Go on", at: 3, turnId: "t2" }] });
    expect(notice().textContent).toBe("You've hit your limit");
  });
});

describe("a chat that can't start", () => {
  it("shows the install step beside Try again and keeps the draft", () => {
    const onRestart = vi.fn();
    const { sessionId: _none, ...asleep } = live;
    show({
      ...asleep, running: false, status: "error", provider: "codex",
      error: "codex is not installed: install: npm i -g @openai/codex", prefill: { text: "unsent", quiet: true, nonce: 1 },
    }, { onRestart, onRecheckAgents: async () => undefined });
    const alert = host.querySelector(".composer-shell [role=alert]")!;
    expect(alert.textContent).toContain("Codex isn't installed on this computer.");
    expect(alert.querySelector("code")!.textContent).toBe("npm i -g @openai/codex");
    expect(host.querySelector("textarea")!.value).toBe("unsent");
    act(() => button("Try again", alert)!.click());
    expect(onRestart).toHaveBeenCalledExactlyOnceWith("tab");
  });
});

describe("a chat whose server is out of reach", () => {
  const server: ConnectionInfo = { id: "local", kind: "remote", label: "workshop", status: "reconnecting" };
  const working: Tab = { ...live, local: false, items: [...live.items, tool("s", "shell", { command: "pnpm sync" }, "running")] };

  it("says what its agent was last seen doing, and dials again when asked", () => {
    const onReconnect = vi.fn();
    show(working, { connection: server, onReconnect });
    const bar = host.querySelector(".connection-notice")!;
    expect(bar.textContent).toContain("workshop is reconnecting… Messages will send when it's back.");
    expect(bar.textContent).toContain("Last seen: Running pnpm sync. It may still be working there.");
    act(() => button("Reconnect now", bar)!.click());
    expect(onReconnect).toHaveBeenCalledExactlyOnceWith("local");
    show(working, { connection: { ...server, status: "connecting" }, onReconnect });
    expect(button("Reconnect now")).toBeUndefined();
  });

  it("keeps saying so once the session let go, and sends a refused token to Connections", () => {
    const opens = heard("klein:machines-open");
    show({ ...working, running: false, ended: true, lost: { reason: "", reattaching: true } }, { connection: { ...server, status: "blocked" }, onReconnect: noop });
    const bar = host.querySelector(".ended-bar")!;
    expect(bar.textContent).toContain("Connection to workshop lost.");
    expect(bar.textContent).toContain("Running pnpm sync");
    act(() => button("Open connections", bar)!.click());
    expect((opens.mock.calls[0]![0] as CustomEvent).detail).toEqual({ section: "Connections" });
  });

  it("claims nothing about a turn that had finished", () => {
    show({ ...live, local: false, running: false, items: [{ ...live.items[0]!, turnEndedAt: 5 } as TimelineItem] }, { connection: server });
    expect(host.querySelector(".connection-notice")!.textContent).not.toContain("Last seen");
  });
});
