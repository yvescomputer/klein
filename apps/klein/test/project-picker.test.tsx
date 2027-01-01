// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ComposerTray, type ComposerSetup } from "../src/renderer/composer.js";
import { NO_PROJECT, type Project } from "../src/shared/ipc.js";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  HTMLElement.prototype.scrollTo = () => {};
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const project = (id: string, extra: Partial<Project> = {}): Project =>
  ({ id, path: `/home/me/code/${id}`, name: id, color: "blue", createdAt: 0, lastOpenedAt: 0, ...extra });

function show(patch: Partial<ComposerSetup> = {}) {
  const onPickProject = vi.fn();
  const onAddProject = vi.fn();
  const onManageServers = vi.fn();
  const onPicked = vi.fn();
  const setup: ComposerSetup = {
    projects: [project("atlas"), project("harbor"), project("notes")], projectId: NO_PROJECT,
    connections: [{ id: "local", kind: "local", label: "Desktop", status: "connected" }], connectionId: "local", homeDir: "/home/me",
    recentProjectIds: () => ["notes", "atlas", "harbor"],
    onPickProject, onAddProject, serverFolders: [], onAddServerFolder: vi.fn(), onPickConnection: vi.fn(), onManageServers, worktree: false,
    ...patch,
  };
  act(() => root.render(<ComposerTray setup={setup} onPicked={onPicked} />));
  return { onPickProject, onAddProject, onManageServers, onPicked };
}
const click = (element: Element | undefined | null) => act(() => (element as HTMLButtonElement).click());
function open(patch: Partial<ComposerSetup> = {}) {
  const calls = show(patch);
  click(pickers()[0]);
  return calls;
}
const SERVER = { id: "build", kind: "remote", label: "Build box", status: "connected" } as const;
const LOCAL = { id: "local", kind: "local", label: "Desktop", status: "connected" } as const;
const pickers = () => [...host.querySelectorAll<HTMLButtonElement>(".composer-tray-item")];
const labels = () => pickers().map((button) => button.getAttribute("aria-label"));
const actions = () => [...host.querySelectorAll<HTMLButtonElement>("[data-menu-item]")];
const field = () => host.querySelector<HTMLInputElement>('[role="combobox"]')!;
const names = () => [...host.querySelectorAll('[role="option"] .mode-option-label')].map((item) => item.textContent);
function type(text: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field(), text);
    field().dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function press(key: string) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  act(() => { document.activeElement!.dispatchEvent(event); });
  return event;
}

it("lists the project last used first", () => {
  open();
  expect(names()).toEqual(["notes", "atlas", "harbor"]);
  expect(document.activeElement).toBe(field());
});

it("keeps pinned projects on top, as the sidebar does", () => {
  open({ projects: [project("atlas"), project("harbor", { pinned: true }), project("notes")] });
  expect(names()).toEqual(["harbor", "notes", "atlas"]);
});

it("filters as you type, and Enter takes the first", () => {
  const { onPickProject, onAddProject } = open();
  // Nothing typed, nothing picked by accident.
  press("Enter");
  expect(onPickProject).not.toHaveBeenCalled();
  type("AT");
  expect(names()).toEqual(["atlas"]);
  // Every folder is under "code": that finds them all only when no name has it.
  type("code");
  expect(names()).toEqual(["notes", "atlas", "harbor"]);
  type("nothing like it");
  expect(host.querySelector('.tray-menu [role="status"]')?.textContent).toBe("No folder matches");
  press("Enter");
  expect(onPickProject).not.toHaveBeenCalled();
  expect(onAddProject).not.toHaveBeenCalled();
  type("harb");
  expect(document.getElementById(field().getAttribute("aria-activedescendant")!)?.textContent).toContain("harbor");
  press("Enter");
  expect(onPickProject).toHaveBeenCalledExactlyOnceWith("harbor");
  expect(host.querySelector(".tray-menu")).toBeNull();
});

it("moves through the rows with the arrows, and typing there goes on in the field", () => {
  open();
  press("ArrowDown");
  expect(document.activeElement?.textContent).toContain("notes");
  press("h");
  expect(document.activeElement).toBe(field());
});

it("clears what was typed on the first Escape and closes on the second", () => {
  open();
  type("atlas");
  expect(press("Escape").defaultPrevented).toBe(true);
  expect(field().value).toBe("");
  expect(names()).toHaveLength(3);
  press("Escape");
  expect(host.querySelector(".tray-menu")).toBeNull();
});

it("asks for a folder before one is opened, without a field to search nothing", () => {
  const { onAddProject } = open({ projects: [], recentProjectIds: () => [] });
  expect(names()).toEqual([]);
  expect(field()).toBeNull();
  expect(host.querySelector(".tray-menu-empty")?.textContent).toBe("No folders yet");
  expect(document.activeElement).toBe(actions()[0]);
  click(actions()[0]);
  expect(onAddProject).toHaveBeenCalledOnce();
});

it("offers to add a folder, and to take the picked one away", () => {
  show();
  expect(labels()).toEqual(["Add folder"]);
  expect(host.querySelector(".composer-tray-remove")).toBeNull();
  const { onPickProject, onPicked } = show({ projectId: "atlas" });
  expect(labels()).toEqual(["Folder: atlas"]);
  const remove = host.querySelector('[aria-label="Remove folder atlas"]');
  click(remove);
  expect(onPickProject).toHaveBeenCalledExactlyOnceWith(NO_PROJECT);
  // Back to the message: the button that was pressed is gone.
  expect(onPicked).toHaveBeenCalledOnce();
});

it("leaves the computer out while there is only this one, and says where to add another", () => {
  const { onManageServers } = open();
  expect(labels()).toEqual(["Add folder"]);
  expect(actions().map((item) => item.textContent)).toEqual(["Open folder…", "Use another computer…"]);
  // Reached with the arrows too: past the folders, then past Open folder.
  for (let i = 0; i < 5; i++) press("ArrowDown");
  expect(document.activeElement).toBe(actions()[1]);
  click(actions()[1]);
  expect(onManageServers).toHaveBeenCalledOnce();
});

it("shows the computer once there are two, and marks a chat that goes to the other", () => {
  open({ connections: [LOCAL, SERVER] });
  expect(labels()).toEqual(["Add folder", "Computer: This computer"]);
  expect(pickers()[1]!.dataset.away).toBeUndefined();
  expect(actions().map((item) => item.textContent)).toEqual(["Open folder…"]);
  // A chat there needs a folder, so that one can be changed and not taken away.
  show({ connections: [LOCAL, SERVER], connectionId: "build", projects: [project("harbor", { connectionId: "build" })], projectId: "harbor" });
  expect(labels()).toEqual(["Folder: harbor", "Computer: Build box"]);
  expect(pickers()[1]!.dataset.away).toBe("true");
  expect(host.querySelector(".composer-tray-remove")).toBeNull();
  show({ connections: [LOCAL, SERVER], connectionId: "build", projectId: "" });
  expect(labels()).toEqual(["Choose a folder", "Computer: Build box"]);
});

it("keeps the computer in sight when the chat's own is no longer known", () => {
  show({ connectionId: "gone", projectId: "" });
  expect(pickers()).toHaveLength(2);
});

it("has one worktree control, there whenever the folder can have one", () => {
  const onWorktree = vi.fn();
  const control = () => [...host.querySelectorAll("button")].find((button) => /worktree/i.test(button.textContent ?? ""));
  show({ projectId: "atlas", onWorktree });
  expect(control()?.textContent).toBe("No worktree");
  click(control());
  expect(onWorktree).toHaveBeenCalledWith(true);
  show({ projectId: "atlas", onWorktree, worktree: true });
  expect(control()?.getAttribute("aria-pressed")).toBe("true");
  // Not a repository, or no folder at all.
  show({ projectId: "atlas" });
  expect(control()).toBeUndefined();
  show({ onWorktree });
  expect(control()).toBeUndefined();
});
