// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderStatus } from "@klein-kit/core";
import { agentSteps } from "../src/renderer/agent-setup.js";
import { ChatView } from "../src/renderer/chat.js";
import { CHOOSE_MODEL_EVENT } from "../src/renderer/composer-extras.js";
import { MessageStashProvider } from "../src/renderer/message-stash.js";
import { isBrief, problemOf, saidReset, spentLimit, startProblem, workBefore, type Problem } from "../src/renderer/problems.js";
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

it.each<[string, string | undefined]>([
  ["You've hit your limit · resets 3pm (Europe/Zurich)", "resets 3pm (Europe/Zurich)"],
  ["Usage limit reached. Resets at 3 p.m.", "Resets at 3 p.m"],
  ["You've hit your usage limit. Try again at 3:04 PM.", "Try again at 3:04 PM"],
  ["Weekly limit reached, resets on Monday", "resets on Monday"],
  ["You've hit your usage limit.", undefined],
  ["Usage limit. An admin resets the quota", undefined],
])("reads when a limit frees from %s", (message, resets) => expect(saidReset(message)).toBe(resets));

it("lets only a short single line stand for the failure", () => {
  expect(isBrief("The sandbox went away")).toBe(true);
  expect(isBrief("Failed\n  at run (index.js:3)")).toBe(false);
  expect(isBrief("x".repeat(200))).toBe(false);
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
  ])).toBe("1 file change and 1 command");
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
    onModeChange: noop, onModelChange: noop, onAccountChange: noop, onContinueWith: noop, onPickProvider: noop, onOpenFile: noop, onPrefillApplied: noop,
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
const line = () => notice().querySelector(".recovery-title")!.textContent;
const labels = (within: ParentNode = notice()) => [...within.querySelectorAll("button")].map((entry) => entry.textContent!.trim()).filter(Boolean);
const commands = (within: ParentNode = notice()) => [...within.querySelectorAll("code")].map((code) => code.textContent);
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
    expect(line()).toBe("Claude Code's 5-hour limit is used up. Resets in 2h.");
    expect(labels()).toEqual(["Add another account", "Choose a model", "Retry", "Show details"]);
    expect(notice().textContent).not.toContain("You've hit your limit");
    act(() => button("Choose a model", notice())!.click());
    expect(chooses).toHaveBeenCalledOnce();
    const toggle = button("Show details", notice())!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    act(() => toggle.click());
    expect(toggle.textContent).toBe("Hide details");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const details = document.getElementById(toggle.getAttribute("aria-controls")!)!;
    expect(details.querySelector(".recovery-message")!.textContent).toBe("You've hit your limit");
    expect(details.querySelector('[aria-label="Copy details"]')).not.toBeNull();
    act(() => button("See usage", details)!.click());
    expect(usage).toHaveBeenCalledOnce();
    expect([onRetry, onModelChange, onPickProvider].map((spy) => spy.mock.calls.length)).toEqual([0, 0, 0]);
    act(() => button("Retry", notice())!.click());
    expect(onRetry).toHaveBeenCalledExactlyOnceWith("tab", undefined);
  });

  describe("with several accounts", () => {
    const at = Date.now() + 2 * HOUR;
    const limits = [{ name: "five_hour", usedPercent: 100, resetsAt: at }];
    const personal = { id: "default", provider: "claude", name: "Personal", label: "Personal", enabled: true, preferred: true, limitedUntil: at };
    const work = { id: "work", provider: "claude", name: "Work", label: "Work", enabled: true };
    const spare = { ...work, id: "spare", name: "Spare", label: "Spare" };
    const stop = async (accounts: unknown[], account = "default", extra: Partial<Props> = {}) => {
      vi.stubGlobal("klein", { accounts: { standing: async () => ({ accounts, switching: "manual" }), subscribe: () => noop } });
      await act(async () => show({ ...failed("You've hit your limit", "rate_limit"), limits, account }, extra));
    };

    it("goes on with the next one at a press, and keeps the retry in the details", async () => {
      const onContinueWith = vi.fn(), onRetry = vi.fn();
      await stop([personal, work, spare], "default", { onContinueWith, onRetry });
      expect(line()).toBe("Claude Code's 5-hour limit on Personal is used up. Resets in 2h.");
      expect(labels()).toEqual(["Continue with Work", "Choose a model", "Show details"]);
      act(() => button("Continue with Work", notice())!.click());
      expect(onContinueWith).toHaveBeenCalledExactlyOnceWith("tab", "work");
      act(() => button("Show details", notice())!.click());
      act(() => button("Retry", notice())!.click());
      expect(onRetry).toHaveBeenCalledOnce();
    });

    it("goes on with another account of the computer the chat runs on", async () => {
      const standing = vi.fn(async (_provider: string, connectionId?: string) => ({ accounts: connectionId === "amadeus" ? [personal, work] : [], switching: "manual" }));
      vi.stubGlobal("klein", { accounts: { standing, subscribe: () => noop } });
      const onContinueWith = vi.fn();
      const remote: Tab = { ...failed("You've hit your limit", "rate_limit"), limits, connectionId: "amadeus", local: false };
      await act(async () => show(remote, { onContinueWith, connection: { id: "amadeus", kind: "remote", label: "Amadeus", status: "connected" } }));
      expect(standing).toHaveBeenCalledWith("claude", "amadeus");
      act(() => button("Continue with Work", notice())!.click());
      expect(onContinueWith).toHaveBeenCalledExactlyOnceWith("tab", "work");
    });

    it("offers the one picked since", async () => {
      await stop([personal, work, spare], "spare");
      expect(labels()[0]).toBe("Continue with Spare");
    });

    it("asks for another one when all are used up", async () => {
      await stop([personal, { ...work, limitedUntil: at }]);
      expect(labels()).toEqual(["Add another account", "Choose a model", "Retry", "Show details"]);
    });
  });

  it("has the reset time in the line when only the agent's words do", () => {
    show(failed("You've hit your limit · resets 3pm", "rate_limit"));
    expect(line()).toBe("Claude Code's plan limit is used up. Resets 3pm.");
    show(failed("You've hit your usage limit. Try again in 3 hours."));
    expect(line()).toBe("Claude Code's plan limit is used up. It said “Try again in 3 hours”.");
  });

  it("says which agent the next message goes to once another is chosen", () => {
    show({ ...failed("You've hit your limit", "rate_limit"), handoff: { provider: "codex", model: null, effort: null } as never });
    expect(notice().textContent).toContain("Retry stays with Claude Code. Your next message goes to Codex.");
  });

  it("leads to setup when signed out, with the steps, a new look and the agent's words in the details", async () => {
    let done: () => void = noop;
    const onRecheckAgents = vi.fn(() => new Promise<void>((resolve) => { done = () => resolve(); }));
    const onRetry = vi.fn(), setup = heard(SETUP_EVENT);
    const out: ProviderStatus = { provider: "claude", installed: true, authenticated: false };
    const tab = failed("Please run /login", "authentication_failed");
    show(tab, { onRecheckAgents, onRetry, providers: [out] });
    expect(line()).toBe("Claude Code is signed out.");
    expect(labels()).toEqual(["Open setup", "Retry", "Show details"]);
    act(() => button("Open setup", notice())!.click());
    expect(setup).toHaveBeenCalledOnce();
    expect(onRetry).not.toHaveBeenCalled();
    act(() => button("Show details", notice())!.click());
    expect(notice().querySelector(".recovery-message")!.textContent).toBe("Please run /login");
    expect(commands()).toEqual(agentSteps(out));
    act(() => button("Check again", notice())!.click());
    const checking = button("Checking…", notice())!;
    expect(checking.disabled).toBe(false);
    act(() => checking.click());
    expect(onRecheckAgents).toHaveBeenCalledExactlyOnceWith("local");
    await act(async () => done());
    expect(notice().querySelector(".recovery-found")!.textContent).toBe("Still signed out");
    show(tab, { onRecheckAgents, onRetry, providers: [{ ...out, authenticated: true }] });
    expect(notice().querySelector(".recovery-found")!.textContent).toBe("Signed in");
    act(() => button("Retry", notice())!.click());
    expect(onRetry).toHaveBeenCalledExactlyOnceWith("tab", undefined);
  });

  it("has the command for a server in the line, where this computer's setup doesn't reach", () => {
    const connection: ConnectionInfo = { id: "local", kind: "remote", label: "workshop", status: "connected" };
    const out: ProviderStatus = { provider: "claude", installed: true, authenticated: false };
    show({ ...failed("Please run /login", "authentication_failed"), local: false }, { connection, providers: [out], onRecheckAgents: async () => undefined });
    expect(line()).toBe(`Claude Code is signed out. Run ${agentSteps(out).join(", then ")} in a terminal on workshop.`);
    expect(labels()).toEqual(["Retry", "Show details"]);
  });

  it("keeps an unknown error in the agent's words, with what was done before it", () => {
    const tab: Tab = { ...live, items: [...live.items, tool("e", "file_edit", { file_path: "/repo/a.ts" }), tool("s", "shell", { command: "pnpm test" })] };
    show(failed("The sandbox went away", "FAKE_FAILURE", tab));
    expect(line()).toBe("The sandbox went away");
    expect(notice().querySelector(".recovery-note")!.textContent).toBe("A retry may repeat its 1 file change and 1 command.");
    expect(labels()).toEqual(["Retry"]);
    show(failed("The sandbox went away", "FAKE_FAILURE"));
    expect(notice().querySelector(".recovery")).toBeNull();
    expect(button("Retry", notice())).toBeDefined();
  });

  it("puts a long error nobody recognised behind its details, all of it", () => {
    const trace = `Unexpected end of input\n${"  at step (/repo/run.js:10)\n".repeat(30)}last line`;
    show(failed(trace, "FAKE_FAILURE"));
    expect(line()).toBe("Claude Code stopped with an error.");
    expect(notice().textContent).not.toContain("Unexpected end of input");
    act(() => button("Show details", notice())!.click());
    expect(notice().querySelector(".recovery-message")!.textContent).toBe(trace);
  });

  it("offers nothing on a failure that is behind the chat", () => {
    const tab = failed("You've hit your limit", "rate_limit");
    show({ ...tab, items: [...tab.items, { kind: "user", id: "u2", text: "Go on", at: 3, turnId: "t2" }] });
    expect(notice().textContent).toBe("You've hit your limit");
  });
});

describe("a chat that can't start", () => {
  it("leads to setup beside Try again, with the install step in the details, and keeps the draft", () => {
    const onRestart = vi.fn(), setup = heard(SETUP_EVENT);
    const { sessionId: _none, ...asleep } = live;
    show({
      ...asleep, running: false, status: "error", provider: "codex",
      error: "codex is not installed: install: npm i -g @openai/codex", prefill: { text: "unsent", quiet: true, nonce: 1 },
    }, { onRestart, onRecheckAgents: async () => undefined });
    const alert = host.querySelector(".composer-shell [role=alert]")!;
    expect(alert.querySelector(".recovery-title")!.textContent).toBe("Codex isn't installed.");
    expect(labels(alert)).toEqual(["Open setup", "Try again", "Show details"]);
    act(() => button("Open setup", alert)!.click());
    expect(setup).toHaveBeenCalledOnce();
    expect(onRestart).not.toHaveBeenCalled();
    act(() => button("Show details", alert)!.click());
    expect(commands(alert)).toEqual(agentSteps({ provider: "codex", installed: false }));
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
    expect(bar.querySelector(".queue-text")!.textContent).toBe("Reconnecting to workshop… Last seen: Running pnpm sync");
    expect(labels(bar)).toEqual(["Reconnect now"]);
    act(() => button("Reconnect now", bar)!.click());
    expect(onReconnect).toHaveBeenCalledExactlyOnceWith("local");
    show(working, { connection: { ...server, status: "connecting" }, onReconnect });
    expect(button("Reconnect now")).toBeUndefined();
  });

  it("keeps the technical reason behind its details", () => {
    show(working, { connection: { ...server, status: "closed", error: "connect ECONNREFUSED 10.0.0.2:4600" }, onReconnect: noop });
    const bar = host.querySelector(".connection-notice")!;
    expect(bar.querySelector(".queue-text")!.textContent).toBe("Can't reach workshop. Last seen: Running pnpm sync");
    expect(bar.textContent).not.toContain("ECONNREFUSED");
    act(() => button("Show details", bar)!.click());
    expect(bar.querySelector(".recovery-message")!.textContent).toBe("connect ECONNREFUSED 10.0.0.2:4600");
  });

  it("keeps saying so once the session let go, and sends a refused token to Machines", () => {
    const opens = heard("klein:machines-open");
    show({ ...working, running: false, ended: true, lost: { reason: "", reattaching: true } }, { connection: { ...server, status: "blocked" }, onReconnect: noop });
    const bar = host.querySelector(".ended-bar")!;
    expect(bar.querySelector(".ended-text")!.textContent).toBe("No access to workshop. Last seen: Running pnpm sync");
    act(() => button("Open Machines", bar)!.click());
    expect((opens.mock.calls[0]![0] as CustomEvent).detail).toEqual({});
  });

  it("claims nothing about a turn that had finished", () => {
    show({ ...live, local: false, running: false, items: [{ ...live.items[0]!, turnEndedAt: 5 } as TimelineItem] }, { connection: server });
    expect(host.querySelector(".connection-notice")!.textContent).not.toContain("Last seen");
  });
});
