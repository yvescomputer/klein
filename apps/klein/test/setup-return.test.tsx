// @vitest-environment jsdom
// The welcome opened again over something: what was there is still there after.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "../src/renderer/app.js";
import { DEFAULT_SETTINGS } from "../src/shared/ipc.js";

const until = <T,>(check: () => T | Promise<T>) => vi.waitFor(check, { timeout: 8_000 });
const project = { id: "here", name: "here", path: "/here", color: "slate", createdAt: 1, lastOpenedAt: 1 };
const chat = { id: "saved", projectId: "here", connectionId: "local", provider: "claude", title: "saved", createdAt: 1, updatedAt: 2, messageCount: 2 };
const startSession = vi.fn();
const startAndPrompt = vi.fn();
const answers: Record<string, (...args: never[]) => unknown> = {
  bootstrap: () => ({
    homeDir: "/", platform: "linux", projects: [project], chats: [chat], layout: { tabs: [], chatsHidden: false, collapsed: [] },
    connections: [{ id: "local", kind: "local", label: "Desktop", status: "connected" }],
    workflowRuns: {}, mobile: { running: false }, update: null, settings: { ...DEFAULT_SETTINGS, onboarded: true },
    computer: { paused: false, chats: [] }, computerPrompts: [], themes: [], pets: [],
  }),
  listChats: () => [chat],
  detectProviders: () => [
    { provider: "codex", installed: true, authenticated: true },
    { provider: "claude", installed: true, authenticated: true },
  ],
  probeModels: () => ({ models: [], modelChangeSupported: true, effortSupported: true }),
  gitStatus: () => ({ isRepo: false, files: [] }),
  "machines.call": () => ({ machines: [], pending: [], jobs: [], transfers: [] }),
  "agentSetup.state": () => null,
  "agentSetup.signedIn": () => undefined,
  chatHistory: () => null,
  startSession,
  startAndPrompt,
};
const listeners = new Map<string, Set<(value: unknown) => void>>();
const api = (path: string): unknown => new Proxy(() => undefined, {
  get: (_, name) => (typeof name !== "string" || name === "then" ? undefined : api(path === "" ? name : `${path}.${name}`)),
  apply: (_target, _this, args: unknown[]) => {
    if (!/(^|\.)(on[A-Z]\w*|subscribe)$/.test(path)) return Promise.resolve(answers[path] !== undefined ? answers[path](...args as never[]) : []);
    const listener = args[0] as (value: unknown) => void;
    const set = listeners.get(path) ?? new Set();
    listeners.set(path, set.add(listener));
    return () => set.delete(listener);
  },
});
const emit = (name: string, value: unknown) => act(async () => {
  for (const listener of [...listeners.get(name) ?? []]) listener(value);
});

let mount: HTMLDivElement;
let root: Root;
beforeEach(async () => {
  const quiet = class { observe() {} unobserve() {} disconnect() {} };
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("ResizeObserver", quiet);
  vi.stubGlobal("IntersectionObserver", quiet);
  vi.stubGlobal("klein", api(""));
  Element.prototype.scrollIntoView = () => undefined;
  Element.prototype.animate = () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
  HTMLCanvasElement.prototype.getContext = () => null;
  startSession.mockReset();
  startAndPrompt.mockReset();
  mount = document.body.appendChild(document.createElement("div"));
  root = createRoot(mount);
  await act(async () => root.render(<App />));
  await until(() => expect(mount.querySelector("#workspace")).not.toBeNull());
});
afterEach(() => {
  act(() => root.unmount());
  mount.remove();
  listeners.clear();
  vi.unstubAllGlobals();
});

const visibleBox = () => mount.querySelector<HTMLTextAreaElement>('[data-active="true"] .composer-shell textarea')
  ?? mount.querySelector<HTMLTextAreaElement>(".composer-shell textarea")!;
const type = (text: string) => act(async () => {
  const box = visibleBox();
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, text);
  box.dispatchEvent(new Event("input", { bubbles: true }));
});
/** What a new chat says when it couldn't start, in whatever words. */
const failure = () => mount.querySelector(".start-error[role=alert]");
const button = (name: string) => [...document.querySelectorAll("button")].find((entry) =>
  (entry.getAttribute("aria-label") ?? entry.textContent!.replace("↵", "").trim()) === name);
async function press(name: string): Promise<void> {
  await until(() => expect(button(name), name).toBeDefined());
  await act(async () => button(name)!.click());
}
async function showWelcome(): Promise<void> {
  await emit("onMenuCommand", "search");
  const entry = () => [...document.querySelectorAll<HTMLElement>(".palette-list [role=option]")].find((row) => row.textContent!.includes("Show welcome"));
  await until(() => expect(document.querySelector(".palette input")).not.toBeNull());
  await act(async () => {
    const input = document.querySelector<HTMLInputElement>(".palette input")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Show welcome");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await until(() => expect(entry()).toBeDefined());
  await act(async () => entry()!.click());
  await until(() => expect(document.querySelector(".onb")).not.toBeNull());
  await press("Begin");
}
const closed = () => until(() => expect(document.querySelector(".onb")).toBeNull());

it("goes back to the saved chat, with what is typed there", async () => {
  startSession.mockImplementation(() => ({
    ...chat, chatId: "saved", sessionId: "s", cwd: "/here", local: true, running: false, transcript: [],
    timeline: [{ kind: "user", id: "u", text: "Hello" }, { kind: "assistant", id: "a", text: "Earlier reply", streaming: false }],
  }));
  await emit("onOpenChat", { chat, project });
  await until(() => expect(mount.textContent).toContain("Earlier reply"));
  await type("not sent yet");
  await showWelcome();
  await press("Back to chat");
  await closed();
  expect(mount.querySelector('.chat[data-active="true"]')!.textContent).toContain("Earlier reply");
  expect(visibleBox().value).toBe("not sent yet");
});

it("keeps a new chat whose first message failed, now with the account picked", async () => {
  startAndPrompt.mockImplementation(() => Promise.reject(new Error("claude: not signed in")));
  await until(() => expect(visibleBox()).not.toBeNull());
  await type("my first message");
  await press("Send");
  await until(() => expect(startAndPrompt).toHaveBeenCalledOnce());
  await until(() => expect(failure()?.textContent).toMatch(/claude/i));
  expect(visibleBox().value).toBe("my first message");
  const rows = mount.querySelectorAll("[data-tab-id]").length;
  await showWelcome();
  await press("Chat with ChatGPT");
  await closed();
  expect(visibleBox().value).toBe("my first message");
  expect(failure()).toBeNull();
  expect(mount.querySelectorAll("[data-tab-id]").length).toBe(rows);
});
