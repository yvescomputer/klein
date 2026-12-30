// @vitest-environment jsdom
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "../src/renderer/app.js";
import { DEFAULT_SETTINGS, type Layout } from "../src/shared/ipc.js";

const project = { id: "app", name: "app", path: "/app", color: "slate", createdAt: 1, lastOpenedAt: 1 };
const chat = { id: "kept", projectId: "app", connectionId: "local", provider: "claude", title: "Fix the login page", createdAt: 1, updatedAt: 2, messageCount: 2 };
const tab = { projectId: "app", connectionId: "local" };
const run = { ...tab, id: "tab-run", workflowRunId: "3f0c1c9e-6f0e-4d53-9d8e-0a1b2c3d4e5f", unread: true, pinned: true };

let saved: Layout[];
let layout: Layout;
const answers: Record<string, (...args: never[]) => unknown> = {
  bootstrap: () => ({
    homeDir: "/", platform: "linux", projects: [project], chats: [chat], layout,
    connections: [{ id: "local", kind: "local", label: "Desktop", status: "connected" }],
    mobile: { running: false }, update: null, settings: { ...DEFAULT_SETTINGS, onboarded: true },
    computer: { paused: false, chats: [] }, computerPrompts: [], themes: [], pets: [],
    // An older background process still sends the runs its tabs show.
    workflowRuns: { [run.workflowRunId]: { summary: { runId: run.workflowRunId, projectId: "app" } } },
  }),
  listChats: () => [chat],
  detectProviders: () => [{ provider: "claude", installed: true, authenticated: true }],
  probeModels: () => ({ models: [], modelChangeSupported: true, effortSupported: true }),
  gitStatus: () => ({ isRepo: false, files: [] }),
  "machines.call": () => ({ machines: [], pending: [], jobs: [], transfers: [] }),
  chatHistory: () => null,
  startSession: () => new Promise(() => {}),
  saveLayout: (next: Layout) => void saved.push(next),
};
const api = (path: string): unknown => new Proxy(() => undefined, {
  get: (_, name) => (typeof name !== "string" || name === "then" ? undefined : api(path === "" ? name : `${path}.${name}`)),
  apply: (_target, _this, args: unknown[]) =>
    /(^|\.)(on[A-Z]\w*|subscribe)$/.test(path) ? () => undefined : Promise.resolve(answers[path] !== undefined ? answers[path](...args as never[]) : []),
});

let mount: HTMLDivElement;
let root: Root;
beforeEach(() => {
  const quietObserver = class { observe() {} unobserve() {} disconnect() {} };
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("ResizeObserver", quietObserver);
  vi.stubGlobal("IntersectionObserver", quietObserver);
  vi.stubGlobal("klein", api(""));
  Element.prototype.scrollIntoView = () => undefined;
  Element.prototype.animate = () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
  HTMLCanvasElement.prototype.getContext = () => null;
  saved = [];
  mount = document.body.appendChild(document.createElement("div"));
  root = createRoot(mount);
});
afterEach(() => {
  root.unmount();
  mount.remove();
  vi.unstubAllGlobals();
});
async function start(tabs: object[], activeTabId: string): Promise<Layout> {
  layout = { tabs, activeTabId, chatsHidden: false, collapsed: [] } as unknown as Layout;
  root.render(<App />);
  await vi.waitFor(() => expect(saved.length).toBeGreaterThan(0), { timeout: 8_000 });
  return saved.at(-1)!;
}

it("opens a profile whose open tab showed a workflow run on its chats, without that tab", async () => {
  const next = await start([run, { ...tab, id: "tab-kept", chatId: "kept" }], run.id);
  expect(next.tabs.map((entry) => entry.id)).toEqual(["tab-kept"]);
  expect(next.activeTabId).toBe("tab-kept");
  expect(mount.textContent).toContain("Fix the login page");
});

it("opens on a new chat when workflow runs were all there was", async () => {
  const next = await start([run], run.id);
  expect(next.tabs).toHaveLength(1);
  expect(next.tabs[0]).not.toHaveProperty("workflowRunId");
  expect(next.tabs[0]?.id).not.toBe(run.id);
  expect(mount.querySelector("#workspace")).not.toBeNull();
});
