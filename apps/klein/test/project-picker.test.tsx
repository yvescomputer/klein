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

function open(patch: Partial<ComposerSetup> = {}) {
  const onPickProject = vi.fn();
  const onAddProject = vi.fn();
  const setup: ComposerSetup = {
    projects: [project("atlas"), project("harbor"), project("notes")], projectId: NO_PROJECT,
    connections: [{ id: "local", kind: "local", label: "Desktop", status: "connected" }], connectionId: "local", homeDir: "/home/me",
    recentProjectIds: () => ["notes", "atlas", "harbor"],
    onPickProject, onAddProject, serverFolders: [], onAddServerFolder: vi.fn(), onPickConnection: vi.fn(), onManageServers: vi.fn(),
    ...patch,
  };
  act(() => root.render(<ComposerTray setup={setup} onPicked={() => undefined} />));
  act(() => host.querySelector<HTMLButtonElement>('[aria-label^="Project:"]')!.click());
  return { onPickProject, onAddProject };
}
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

it("lists the project last used first and no project last", () => {
  open();
  expect(names()).toEqual(["notes", "atlas", "harbor", "No project"]);
  expect(document.activeElement).toBe(field());
});

it("keeps pinned projects on top, as the sidebar does", () => {
  open({ projects: [project("atlas"), project("harbor", { pinned: true }), project("notes")] });
  expect(names()).toEqual(["harbor", "notes", "atlas", "No project"]);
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
  expect(host.querySelector('.tray-menu [role="status"]')?.textContent).toBe("No project matches");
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
  expect(names()).toHaveLength(4);
  press("Escape");
  expect(host.querySelector(".tray-menu")).toBeNull();
});

it("offers no project before a folder is opened, without a field to search one row", () => {
  open({ projects: [], recentProjectIds: () => [] });
  expect(names()).toEqual(["No project"]);
  expect(field()).toBeNull();
});
