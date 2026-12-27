// @vitest-environment jsdom
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "../src/renderer/app.js";
import { SETTLE_CHAT_EVENT } from "../src/renderer/sidebar-navigation.js";
import { DEFAULT_SETTINGS, type ChatSummary, type Project } from "../src/shared/ipc.js";

// The React people run: the development one keeps more of old renders.
vi.hoisted(() => {
  process.env["NODE_ENV"] = "production";
});
vi.mock("react/jsx-dev-runtime", async () => {
  const { Fragment, jsx } = await import("react/jsx-runtime");
  return { Fragment, jsxDEV: jsx };
});

setFlagsFromString("--expose-gc");
const collect = runInNewContext("gc") as () => void;
/** Longer than vi.waitFor's own second: Windows runners are slow. */
const until = <T,>(check: () => T | Promise<T>) => vi.waitFor(check, { timeout: 8_000 });
const pause = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

const projectOn = (id: string, connectionId?: string): Project =>
  ({ id, name: id, path: `/${id}`, color: "slate", createdAt: 1, lastOpenedAt: 1, ...(connectionId !== undefined ? { connectionId } : {}) });
const projects = [projectOn("here"), projectOn("there", "server")];
const chat = (id: string, connectionId = "local"): ChatSummary => ({
  id, projectId: connectionId === "local" ? "here" : "there", connectionId, provider: "claude", title: id, createdAt: 1, updatedAt: 2, messageCount: 2,
});
const CLOSING = ["one", "two", "three", "four", "five"];
let chats: ChatSummary[];

/** Part of each chat's timeline, by chat, as long as anything still holds it. */
const timelines = new Map<string, WeakRef<object>>();
const answers: Record<string, (...args: never[]) => unknown> = {
  bootstrap: () => ({
    homeDir: "/", platform: "linux", projects, chats, layout: { tabs: [], chatsHidden: false, collapsed: [] },
    connections: [
      { id: "local", kind: "local", label: "Desktop", status: "connected" },
      { id: "server", kind: "remote", label: "Server", status: "connected" },
    ],
    workflowRuns: {}, mobile: { running: false }, update: null, settings: { ...DEFAULT_SETTINGS, onboarded: true },
    computer: { paused: false, chats: [] }, computerPrompts: [], themes: [], pets: [],
  }),
  listChats: () => chats,
  detectProviders: () => [{ provider: "claude", installed: true, authenticated: true }],
  probeModels: () => ({ models: [], modelChangeSupported: true, effortSupported: true }),
  gitStatus: () => ({ isRepo: false, files: [] }),
  remoteWorkspace: () => ({ connectionId: "server", projects: [{ name: "there", path: "/there" }], sessions: [] }),
  "machines.call": () => ({ machines: [], pending: [], jobs: [], transfers: [] }),
  chatHistory: () => null,
  startSession: ({ chatId, connectionId }: { chatId: string; connectionId: string }) => session(chatId, connectionId),
};
function session(chatId: string, connectionId = "local") {
  const attachments: never[] = [];
  timelines.set(chatId, new WeakRef(attachments));
  return {
    ...chat(chatId, connectionId), chatId, sessionId: `session-${chatId}`, cwd: "/here", local: connectionId === "local", running: false, transcript: [],
    timeline: [
      { kind: "user", id: `${chatId}-prompt`, text: "Hello", attachments },
      { kind: "assistant", id: `${chatId}-reply`, text: `Reply in ${chatId}`, streaming: false },
    ],
  };
}

/** The preload's API: `answers`, listeners `emit` reaches, and nothing much for the rest. */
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
async function emit(name: string, value: unknown): Promise<void> {
  for (const listener of [...listeners.get(name) ?? []]) listener(value);
  await pause(5);
}

let mount: HTMLDivElement;
let root: Root;
beforeEach(async () => {
  const quietObserver = class { observe() {} unobserve() {} disconnect() {} };
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("ResizeObserver", quietObserver);
  vi.stubGlobal("IntersectionObserver", quietObserver);
  vi.stubGlobal("klein", api(""));
  Element.prototype.scrollIntoView = () => undefined;
  Element.prototype.animate = () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
  HTMLCanvasElement.prototype.getContext = () => null;
  timelines.clear();
  chats = [...CLOSING, "kept", "later"].map((id) => chat(id));
  mount = document.body.appendChild(document.createElement("div"));
  root = createRoot(mount);
  root.render(<App />);
  await until(() => expect(mount.querySelector("#workspace")).not.toBeNull());
});
afterEach(() => {
  root.unmount();
  mount.remove();
  vi.unstubAllGlobals();
});

const paneOf = (id: string) => [...mount.querySelectorAll(".chat")].find((pane) => pane.textContent!.includes(`Reply in ${id}`));
async function open(id: string): Promise<void> {
  const entry = chats.find((candidate) => candidate.id === id)!;
  await emit("onOpenChat", { chat: entry, project: projects.find((project) => project.id === entry.projectId) });
  await until(() => expect(paneOf(id)?.getAttribute("data-active")).toBe("true"));
}
/** Ctrl+W settles what it can and leaves it open; this one can't be settled, so it closes. */
async function closeTab(): Promise<void> {
  const unhandled = (event: Event) => event.stopImmediatePropagation();
  window.addEventListener(SETTLE_CHAT_EVENT, unhandled, { capture: true });
  await emit("onMenuCommand", "close-tab");
  window.removeEventListener(SETTLE_CHAT_EVENT, unhandled, { capture: true });
}
let changes = 0;
/** What changes while Klein is used, one thing per render: each renews other callbacks of App's. */
async function workABit(): Promise<void> {
  changes += 1;
  await emit("onSettingsChanged", { ...DEFAULT_SETTINGS, onboarded: true, defaultModel: { provider: "claude", model: `model-${changes}` } });
  await emit("onWorkspaceChanged", { projects: projects.map((project) => ({ ...project, lastOpenedAt: changes })), chats });
  await emit("onChatTitle", { chatId: "kept", title: `Kept ${changes}` });
  await emit("checklists.onChange", { chatId: "kept", checklist: { chatId: "kept", title: "List", items: [{ id: "a", text: `Step ${changes}`, status: "pending" }], updatedAt: changes } });
  await emit("onEvents", [{ sessionId: "session-kept", event: { type: "text.delta", turnId: "turn", text: `${changes} ` } }]);
  // The palette and a chat's menu, opened and shut.
  await emit("onMenuCommand", "search");
  await until(() => expect(document.querySelector(".palette-list")).not.toBeNull());
  await until(async () => {
    if (document.querySelector(".palette-list") !== null) await emit("onMenuCommand", "search");
    expect(document.querySelector(".palette-list")).toBeNull();
  });
  const row = mount.querySelector("[data-tab-id]");
  if (row === null) return;
  row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  await until(() => expect(document.querySelector("[role=menu]")).not.toBeNull());
  await until(() => {
    window.dispatchEvent(new Event("blur"));
    expect(document.querySelector("[role=menu]")).toBeNull();
  });
}
async function expectReleased(ids: string[]): Promise<void> {
  // React holds on to the render before; anything after it lets that go.
  await open("later");
  await workABit();
  await until(async () => {
    collect();
    await pause(10);
    expect(ids.filter((id) => timelines.get(id)!.deref() !== undefined)).toEqual([]);
  });
  // The check itself works: an open chat's timeline is still there.
  expect(timelines.get("kept")!.deref()).toBeDefined();
}

it("lets go of a chat's timeline once its tab is closed, and brings the chat back from the store", async () => {
  await open("kept");
  for (const id of CLOSING) {
    await open(id);
    await workABit();
  }
  for (const id of CLOSING) {
    await open(id);
    await workABit();
    await closeTab();
    await until(() => expect(paneOf(id)).toBeUndefined());
  }
  await expectReleased(CLOSING);
  await emit("onMenuCommand", "reopen-tab");
  await until(() => expect(paneOf("five")?.getAttribute("data-active")).toBe("true"));
}, 60_000);

it("lets go of archived, deleted and moved chats' timelines", async () => {
  await open("kept");
  for (const id of CLOSING) {
    await open(id);
    await workABit();
  }
  const [archived, deleted, moved, ...closed] = CLOSING as [string, string, string, ...string[]];
  await emit("onChatChanged", { chatId: archived, archived: true });
  await workABit();
  await emit("onChatChanged", { chatId: deleted, deleted: true });
  await workABit();
  const before = timelines.get(moved)!;
  await emit("onChatChanged", { chatId: moved, relocation: { label: "Server", result: session(moved, "server") } });
  await workABit();
  await open(moved);
  for (const id of [moved, ...closed]) {
    await open(id);
    await closeTab();
    await workABit();
  }
  timelines.set("moved, before", before);
  await expectReleased([...CLOSING, "moved, before"]);
}, 60_000);

it("lets go of a server's chats closed in its workspace", async () => {
  const pick = async (label: string) => {
    mount.querySelector<HTMLButtonElement>(".toolbar-switcher")!.click();
    await until(() => expect(mount.querySelector(".menu-item")).not.toBeNull());
    [...mount.querySelectorAll<HTMLButtonElement>(".menu-item")].find((item) => item.textContent!.startsWith(label))!.click();
    await until(() => expect(mount.querySelector(".workspace-switcher-label")!.textContent).toBe(label === "Server" ? "Server" : "Local"));
  };
  chats = chats.map((entry) => (CLOSING.includes(entry.id) ? chat(entry.id, "server") : entry));
  await open("kept");
  await pick("Server");
  for (const id of CLOSING) {
    await open(id);
    await workABit();
  }
  for (const id of CLOSING) {
    await open(id);
    await closeTab();
    await workABit();
  }
  await pick("This computer");
  await expectReleased(CLOSING);
}, 60_000);

it("still acts on the chat in front once others have closed", async () => {
  const prompt = vi.fn(() => ({}));
  answers["prompt"] = prompt;
  answers["releaseSession"] = () => true;
  await open("kept");
  for (const id of ["one", "two", "three"]) await open(id);
  // "one" and "two" are asleep, their agents ended for being idle, when "two" closes.
  await emit("onAgentIdle", { sessionId: "session-two", messages: 0, unseenSince: Number.MAX_SAFE_INTEGER });
  await open("two");
  await emit("onAgentIdle", { sessionId: "session-one", messages: 0, unseenSince: Number.MAX_SAFE_INTEGER });
  await closeTab();
  await open("three");
  await closeTab();
  await emit("onEvents", [{ sessionId: "session-three", event: { type: "text.delta", turnId: "turn", text: "Too late" } }]);
  expect(paneOf("three")).toBeUndefined();

  await expectReleased(["two", "three"]);

  const chosen = async (label: string) => {
    await emit("onMenuCommand", "search");
    const search = await until(() => {
      expect(document.querySelector(".palette-list")).not.toBeNull();
      return document.querySelector<HTMLInputElement>("[role=combobox]")!;
    });
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, label);
    search.dispatchEvent(new Event("input", { bubbles: true }));
    const row = await until(() => {
      const found = [...document.querySelectorAll<HTMLElement>(".palette-list [role=option]")].find((option) => option.textContent!.startsWith(label));
      expect(found).toBeDefined();
      return found!;
    });
    row.click();
    await pause(20);
  };
  const pinned = () => [...mount.querySelectorAll<HTMLElement>("[data-pinned=true]")].map((row) => row.textContent);
  await open("kept");
  await chosen("Pin chat");
  await until(() => expect(pinned()).toEqual([expect.stringMatching(/kept/i)]));
  await open("one");
  await chosen("Pin chat");
  await until(() => expect(pinned()).toHaveLength(2));

  const steps = (chatId: string) => ({ chatId, checklist: { chatId, title: "List", items: [{ id: "a", text: `Step of ${chatId}`, status: "pending" }], updatedAt: 1 } });
  await emit("checklists.onChange", steps("kept"));
  await emit("checklists.onChange", steps("one"));
  const next = () => until(() => {
    const button = [...mount.querySelectorAll("button")].find((entry) => entry.textContent!.includes("Continue (1)"));
    expect(button).toBeDefined();
    return button!;
  });
  for (const id of ["one", "kept"]) {
    await open(id);
    await emit("onMenuCommand", "checklist");
    await next();
  }
  await open("one");
  (await next()).click();
  await until(() => expect(prompt).toHaveBeenCalledWith("session-one", expect.objectContaining({ text: expect.stringContaining("Step of one") })));
}, 60_000);
