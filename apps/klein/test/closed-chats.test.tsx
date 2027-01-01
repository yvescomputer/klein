// @vitest-environment jsdom
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/renderer/app.js";
import { SHELF_KEY } from "../src/renderer/sidebar-shelves.js";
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
    mobile: { running: false }, update: null, settings: { ...DEFAULT_SETTINGS, onboarded: true },
    computer: { paused: false, chats: [] }, computerPrompts: [], themes: [], pets: [], archiveKeepsWorking: true,
  }),
  listChats: () => chats,
  archiveChat: (id: string, archived: boolean) => {
    chats = chats.map((entry) => {
      if (entry.id !== id) return entry;
      const { archived: _was, archivedAt: _at, ...rest } = entry;
      return archived ? { ...rest, archived, archivedAt: Date.now() } : rest;
    });
  },
  deleteChat: (id: string) => {
    chats = chats.filter((entry) => entry.id !== id);
    return [];
  },
  releaseSession: () => true,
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
  localStorage.clear();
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
const idle = (id: string) => emit("onAgentIdle", { sessionId: `session-${id}`, messages: 0, unseenSince: Number.MAX_SAFE_INTEGER });
/** Ctrl+W on the chat in front, whose agent ends later for being idle. */
async function archive(id: string): Promise<void> {
  await emit("onMenuCommand", "close-tab");
  await until(() => expect(chats.find((entry) => entry.id === id)?.archived).toBe(true));
  await until(() => expect(paneOf(id)?.getAttribute("data-active")).not.toBe("true"));
  await idle(id);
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
  // So does the note, while Undo can still bring the last ones back.
  await vi.waitFor(() => expect(mount.querySelector(".list-undo")).toBeNull(), { timeout: 10_000 });
  await workABit();
  await until(async () => {
    collect();
    await pause(10);
    expect(ids.filter((id) => timelines.get(id)!.deref() !== undefined)).toEqual([]);
  });
  // The check itself works: an open chat's timeline is still there.
  expect(timelines.get("kept")!.deref()).toBeDefined();
}

it("lets go of a chat's timeline once it is archived and its agent ended, and brings the chat back from the store", async () => {
  await open("kept");
  for (const id of CLOSING) {
    await open(id);
    await workABit();
  }
  for (const id of CLOSING) {
    await open(id);
    await workABit();
    await archive(id);
    await until(() => expect(paneOf(id)).toBeUndefined());
  }
  await expectReleased(CLOSING);
  // Ctrl+Shift+T brings them back, the last one first.
  await emit("onMenuCommand", "reopen-tab");
  await until(() => expect(paneOf("five")?.getAttribute("data-active")).toBe("true"));
  await until(() => expect(chats.find((entry) => entry.id === "five")).not.toHaveProperty("archived"));
  await emit("onMenuCommand", "reopen-tab");
  await until(() => expect(paneOf("four")?.getAttribute("data-active")).toBe("true"));
}, 60_000);

it("lets go of archived, deleted and moved chats' timelines", async () => {
  await open("kept");
  for (const id of CLOSING) {
    await open(id);
    await workABit();
  }
  const [archived, deleted, moved, ...closed] = CLOSING as [string, string, string, ...string[]];
  // On a phone, whose workspace update follows.
  answers["archiveChat"]!(...[archived, true] as never[]);
  await emit("onChatChanged", { chatId: archived, archived: true });
  await idle(archived);
  await workABit();
  await open(deleted);
  await emit("onMenuCommand", "close-tab");
  await emit("onMenuCommand", "settings");
  const button = (find: (entry: HTMLElement) => boolean) => until(() => {
    const found = [...document.querySelectorAll<HTMLElement>("button")].find(find);
    expect(found).toBeDefined();
    return found!;
  });
  (await button((entry) => entry.textContent === "Archived chats")).click();
  (await button((entry) => entry.ariaLabel === `Delete “${deleted}” permanently`)).click();
  (await button((entry) => entry.textContent === "Delete permanently")).click();
  await until(() => expect(chats.some((entry) => entry.id === deleted)).toBe(false));
  (await button((entry) => entry.ariaLabel === "Close settings")).click();
  await workABit();
  const before = timelines.get(moved)!;
  await emit("onChatChanged", { chatId: moved, relocation: { label: "Server", result: session(moved, "server") } });
  await workABit();
  await open(moved);
  for (const id of [moved, ...closed]) {
    await open(id);
    await archive(id);
    await workABit();
  }
  timelines.set("moved, before", before);
  await expectReleased([...CLOSING, "moved, before"]);
}, 60_000);

it("lets go of a server's chats archived in its workspace", async () => {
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
    await archive(id);
    await workABit();
  }
  await pick("This computer");
  await expectReleased(CLOSING);
}, 60_000);

it("still acts on the chat in front once others are archived", async () => {
  const prompt = vi.fn(() => ({}));
  answers["prompt"] = prompt;
  await open("kept");
  for (const id of ["one", "two", "three"]) await open(id);
  // "one" and "two" are asleep, their agents ended for being idle, when "two" is archived.
  await idle("two");
  await open("two");
  await idle("one");
  await archive("two");
  await open("three");
  await archive("three");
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

const listed = () => [...mount.querySelectorAll<HTMLElement>(".row")].map((row) => row.querySelector(".row-title")?.textContent);
const note = () => mount.querySelector(".list-undo span")?.textContent;
async function restart(): Promise<void> {
  root.unmount();
  listeners.clear();
  root = createRoot(mount);
  root.render(<App />);
  await until(() => expect(mount.querySelector("#workspace")).not.toBeNull());
}

it("leaves an archived chat's agent at work, and lists the chat again once main brings it back", async () => {
  const closeSession = vi.fn();
  answers["closeSession"] = closeSession;
  chats = chats.map((entry) => ({ ...entry, updatedAt: Date.now() }));
  await restart();
  await open("one");
  await emit("onEvents", [{ sessionId: "session-one", event: { type: "turn.started", turnId: "turn" } }]);
  await emit("onMenuCommand", "close-tab");
  await until(() => expect(note()).toBe("Archived, still working"));
  expect(listed()).not.toContain("one");
  expect(closeSession).not.toHaveBeenCalled();
  await emit("onEvents", [{ sessionId: "session-one", event: { type: "turn.completed", turnId: "turn", result: { stopReason: "end_turn", text: "Done" } } }]);
  answers["archiveChat"]!(...["one", false] as never[]);
  await emit("onChatChanged", { chatId: "one", archived: false });
  await until(() => expect(listed()).toContain("one"));
  await open("one");
  // One this window never had open comes back too, unread.
  answers["archiveChat"]!(...["later", true] as never[]);
  await emit("onChatChanged", { chatId: "later", archived: true });
  await until(() => expect(listed()).not.toContain("later"));
  answers["archiveChat"]!(...["later", false] as never[]);
  await emit("onChatChanged", { chatId: "later", archived: false });
  await until(() => expect(mount.querySelector('.row[data-unread="true"] .row-title')?.textContent).toBe("later"));
  delete answers["closeSession"];
}, 30_000);

it("opens on another chat when the one in front was archived meanwhile, and keeps a tab only for an agent at work or a draft", async () => {
  const before = answers["bootstrap"]!;
  chats = chats.map((entry) => (["one", "two", "three"].includes(entry.id) ? { ...entry, archived: true, archivedAt: 5 } : entry));
  const start = vi.fn(answers["startSession"]);
  answers["bootstrap"] = () => ({
    ...(before as () => object)(), liveChats: ["two"], drafts: { three: { draft: "Half a thought", context: [], stash: [] } },
    layout: { chatsHidden: false, collapsed: [], activeTabId: "t-one", tabs: ["one", "two", "three"].map((id) => ({ id: `t-${id}`, projectId: "here", connectionId: "local", chatId: id, provider: "claude" })) },
  });
  const saveLayout = vi.fn();
  answers["saveLayout"] = saveLayout;
  try {
    await restart();
    await until(() => expect(saveLayout).toHaveBeenCalled());
    const saved = saveLayout.mock.lastCall![0] as { tabs: { chatId?: string }[] };
    expect(saved.tabs.map((tab) => tab.chatId)).toEqual(["two", "three", undefined]);
    // None of them was opened, which would bring it back.
    expect(chats.filter((entry) => entry.archived)).toHaveLength(3);
    expect(listed().filter((title) => ["one", "two", "three"].includes(title!))).toEqual([]);
  } finally {
    answers["bootstrap"] = before;
    delete answers["saveLayout"];
  }
}, 30_000);

it("archives what the version before kept under Settled, once, and leaves the rest and every snooze", async () => {
  const later = { at: 5, until: Date.now() + 9_000_000, messages: 2, running: false, unread: false };
  localStorage.clear();
  localStorage.setItem(SHELF_KEY, JSON.stringify({ one: { at: 5, messages: 2, running: false, unread: false }, two: later }));
  const layout = (answers["bootstrap"] as () => { layout: { tabs: unknown[] } })().layout;
  const before = answers["bootstrap"]!;
  const boot = (keeps: boolean) => {
    answers["bootstrap"] = () => ({
      ...(before as () => object)(), archiveKeepsWorking: keeps,
      layout: { ...layout, activeTabId: "t-kept", tabs: ["kept", "one", "two"].map((id) => ({ id: `t-${id}`, projectId: "here", connectionId: "local", chatId: id, provider: "claude" })) },
    });
  };
  try {
    expect(chats.filter((entry) => entry.archived)).toEqual([]);
    // A window on the background service from before the update leaves them for later.
    boot(false);
    await restart();
    await pause(30);
    expect(chats.filter((entry) => entry.archived)).toEqual([]);
    boot(true);
    await restart();
    // "one" by hand, the others for being closed.
    await until(() => expect(chats.filter((entry) => entry.archived).map((entry) => entry.id).sort()).toEqual(["five", "four", "later", "one", "three"]));
    expect(Object.keys(JSON.parse(localStorage.getItem(SHELF_KEY)!))).toEqual(["two"]);
    await until(() => expect(listed()).toEqual(["kept"]));
  } finally {
    answers["bootstrap"] = before;
    localStorage.clear();
  }
}, 30_000);

it("says what deleting takes along: subthreads, an agent at work and uncommitted changes", async () => {
  const worktree = { path: "/trees/one", branch: "klein/one", base: "main" };
  answers["gitUncommitted"] = () => true;
  chats = chats.map((entry) => (entry.id === "one" ? { ...entry, worktree, archived: true, archivedAt: 5 }
    : entry.id === "two" ? { ...entry, startedBy: "one", archived: true, archivedAt: 5 } : entry));
  await restart();
  await emit("onMenuCommand", "settings");
  const find = (test: (entry: HTMLElement) => boolean) => until(() => {
    const found = [...document.querySelectorAll<HTMLElement>("button")].find(test);
    expect(found).toBeDefined();
    return found!;
  });
  (await find((entry) => entry.textContent === "Archived chats")).click();
  (await find((entry) => entry.ariaLabel === "Delete “one” permanently")).click();
  const confirm = await until(() => {
    const dialog = document.querySelector("[role=alertdialog]");
    expect(dialog).not.toBeNull();
    return dialog!;
  });
  expect(confirm.textContent).toContain("Delete “one”?");
  expect(confirm.textContent).toContain("1 subthread");
  expect(confirm.textContent).toContain("uncommitted work (klein/one)");
  (await find((entry) => entry.textContent === "Delete permanently")).click();
  await until(() => expect(chats.map((entry) => entry.id)).not.toContain("two"));
  expect(chats.map((entry) => entry.id)).not.toContain("one");
  delete answers["gitUncommitted"];
});

describe("removing a project", () => {
  const button = (test: (entry: HTMLElement) => boolean) => until(() => {
    const found = [...document.querySelectorAll<HTMLElement>("button,[role=menuitem]")].find(test);
    expect(found).toBeDefined();
    return found!;
  });
  const named = (label: string) => button((entry) => entry.textContent === label);
  const dialog = () => document.querySelector("[role=alertdialog]");
  const away = () => chats.filter((entry) => entry.archived).map((entry) => entry.id).sort();
  const names = () => [...mount.querySelectorAll<HTMLElement>(".list-project .list-name")].map((entry) => entry.textContent);
  async function openProjects(): Promise<void> {
    (await button((entry) => entry.textContent!.startsWith("Projects"))).click();
    await until(() => expect(names()).toContain("there"));
  }
  let removed: { project: Project; removedAt: number }[];
  const kept = { ...answers };

  /** Main's side of it, and the list with its Projects open. */
  beforeEach(async () => {
    removed = [];
    const before = answers["bootstrap"] as () => object;
    const listedProjects = () => projects.filter((project) => !removed.some((entry) => entry.project.id === project.id));
    chats = chats.map((entry) => ({ ...entry, updatedAt: Date.now(), ...(entry.id === "five" ? { archived: true, archivedAt: 5 } : {}) }));
    chats.push({ ...chat("elsewhere", "server"), startedBy: "one", updatedAt: Date.now() });
    answers["bootstrap"] = () => ({ ...before(), projects: listedProjects(), removedProjects: removed });
    answers["removeProject"] = (id: string) => {
      const removedAt = Date.now();
      removed.push({ project: projects.find((project) => project.id === id)!, removedAt });
      const own = new Set(chats.filter((entry) => entry.projectId === id).map((entry) => entry.id));
      chats = chats.map((entry) => ((own.has(entry.id) || own.has(entry.startedBy ?? "")) && !entry.archived ? { ...entry, archived: true, archivedAt: removedAt } : entry));
    };
    answers["restoreProject"] = (id: string) => {
      const at = removed.find((entry) => entry.project.id === id)?.removedAt;
      removed = removed.filter((entry) => entry.project.id !== id);
      chats = chats.map(({ archived, archivedAt, ...entry }) => (archived && archivedAt !== at ? { ...entry, archived, archivedAt: archivedAt! } : entry));
      return projects.find((project) => project.id === id) ?? null;
    };
    await restart();
    await openProjects();
  });
  afterEach(() => {
    for (const name of Object.keys(answers)) if (!(name in kept)) delete answers[name];
    Object.assign(answers, kept);
  });

  async function remove(): Promise<void> {
    const head = await button((entry) => entry.querySelector(".list-name")?.textContent === "here" && entry.closest(".list-project") !== null);
    head.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 5, clientY: 5 }));
    (await named("Remove project")).click();
    await pause(5);
  }

  it("archives its chats without a question, and Undo brings exactly those back", async () => {
    await open("one");
    await remove();
    expect(dialog()).toBeNull();
    await until(() => expect(away()).toEqual(["elsewhere", "five", "four", "kept", "later", "one", "three", "two"]));
    expect(names()).not.toContain("here");
    expect(listed()).toEqual([]);
    expect(note()).toBe("Removed, chats archived");
    (await named("Undo")).click();
    await until(() => expect(away()).toEqual(["five"]));
    await until(() => expect(paneOf("one")?.getAttribute("data-active")).toBe("true"));
    expect(names()).toContain("here");
    // Every one has its row under the project again.
    const rows = [...mount.querySelectorAll<HTMLElement>(".list-project .list-count")].map((entry) => entry.textContent);
    expect(rows).toContain("6");
  }, 30_000);

  it("comes back with Ctrl+Shift+T and from the search, after a restart too", async () => {
    await remove();
    await until(() => expect(removed).toHaveLength(1));
    await restart();
    expect(listed()).toEqual([]);
    await openProjects();
    await emit("onMenuCommand", "reopen-tab");
    await until(() => expect(away()).toEqual(["five"]));

    await remove();
    await until(() => expect(removed).toHaveLength(1));
    await emit("onMenuCommand", "search");
    (await until(() => {
      const row = [...document.querySelectorAll<HTMLElement>("[role=option]")].find((entry) => entry.textContent!.includes("Bring back here"));
      expect(row).toBeDefined();
      return row!;
    })).click();
    await until(() => expect(away()).toEqual(["five"]));
    // Listed again, it is no longer the next thing Ctrl+Shift+T brings back.
    await emit("onMenuCommand", "reopen-tab");
    await until(() => expect(away()).toEqual([]));
  }, 30_000);

  it("is the same project once its folder is opened again, its chats still archived", async () => {
    await remove();
    await until(() => expect(removed).toHaveLength(1));
    removed = [];
    await emit("onWorkspaceChanged", { projects, chats });
    await until(() => expect(names()).toContain("here"));
    await emit("onMenuCommand", "search");
    await until(() => expect(document.querySelectorAll("[role=option]").length).toBeGreaterThan(0));
    expect(document.body.textContent).not.toContain("Bring back here");
    expect(away()).toHaveLength(8);
    // Ctrl+Shift+T takes the chat archived last, not the project.
    await until(async () => {
      if (document.querySelector(".palette-list") !== null) await emit("onMenuCommand", "search");
      expect(document.querySelector(".palette-list")).toBeNull();
    });
    await emit("onMenuCommand", "reopen-tab");
    await until(() => expect(away()).toHaveLength(7));
  }, 30_000);

  it("asks before it stops agents, and says that one waits for an answer", async () => {
    await open("one");
    await emit("onEvents", [{ sessionId: "session-one", event: { type: "turn.started", turnId: "turn" } }]);
    await open("two");
    await emit("onEvents", [
      { sessionId: "session-two", event: { type: "turn.started", turnId: "turn" } },
      { sessionId: "session-two", event: { type: "permission.requested", turnId: "turn", request: { id: "ask", kind: "command", title: "Run a command", command: "make" } } },
    ]);
    await remove();
    const question = await until(() => {
      expect(dialog()).not.toBeNull();
      return dialog()!.textContent!;
    });
    expect(question).toContain("Remove here?");
    expect(question).toContain("One of its chats is still working. One of its chats is waiting for your answer. Removing the project stops them.");
    expect(question).toContain("move to Archived chats");
    expect(away()).toEqual(["five"]);
    (await named("Cancel")).click();
    await until(() => expect(dialog()).toBeNull());
    expect(away()).toEqual(["five"]);
    await remove();
    (await named("Stop and remove")).click();
    await until(() => expect(away()).toHaveLength(8));
  }, 30_000);

  it("names the project in Archived chats, and lists it again once one of its chats is restored", async () => {
    await remove();
    await until(() => expect(away()).toHaveLength(8));
    await emit("onMenuCommand", "settings");
    (await named("Archived chats")).click();
    const row = await until(() => {
      const found = [...document.querySelectorAll(".archived-row")].find((entry) => entry.textContent!.startsWith("two"));
      expect(found?.textContent).toContain("here");
      return found!;
    });
    row.querySelector<HTMLElement>("[aria-label^=Restore]")!.click();
    await until(() => expect(away()).not.toContain("two"));
    await until(() => expect(names()).toContain("here"));
    expect(away()).toHaveLength(7);
  }, 30_000);
});
