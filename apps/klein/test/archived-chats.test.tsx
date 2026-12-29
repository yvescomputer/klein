// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ArchivedChats } from "../src/renderer/archived-chats.js";
import { NO_PROJECT, type ChatSummary, type Project } from "../src/shared/ipc.js";

let host: HTMLDivElement;
let root: Root;
const onOpen = vi.fn();
const onRestore = vi.fn();
const onDelete = vi.fn();
beforeEach(() => {
  (globalThis as Record<string, unknown>)["IS_REACT_ACT_ENVIRONMENT"] = true;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

const chat = (id: string, extra: Partial<ChatSummary> = {}): ChatSummary => ({
  id, title: id, projectId: "atlas", connectionId: "local", provider: "claude", createdAt: 1, updatedAt: 1, messageCount: 2, archived: true, ...extra,
});
const projects = [{ id: "atlas", name: "Atlas" }, { id: "birch", name: "Birch" }] as Project[];
const draw = (chats: ChatSummary[]) => act(() => root.render(
  <ArchivedChats chats={chats} projects={projects} onOpen={onOpen} onRestore={onRestore} onDelete={onDelete} />));
const titles = () => [...host.querySelectorAll(".archived-title")].map((entry) => entry.textContent);
const press = (name: string) => act(() => {
  const button = [...host.querySelectorAll<HTMLElement>("button")].find((entry) => (entry.ariaLabel ?? entry.textContent) === name);
  if (!button) throw new Error(`No button ${name}`);
  button.click();
});
const search = (text: string) => act(() => {
  const input = host.querySelector<HTMLInputElement>("input:not([type=checkbox])")!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});
const ids = (call: number, of = onDelete) => (of.mock.calls[call]![0] as ChatSummary[]).map((entry) => entry.id);

it("lists what was archived, the latest first, with its project, date and subthreads", () => {
  const now = Date.now();
  draw([
    chat("old", { archivedAt: new Date(2020, 4, 3).getTime() }), chat("here", { archived: false }), chat("new", { archivedAt: now - 2 * 3_600_000 }),
    // From a version that kept no time: when it was last written in.
    chat("before", { updatedAt: now - 86_400_000, projectId: NO_PROJECT }), chat("helper", { startedBy: "new" }), chat("alone", { startedBy: "here", projectId: "birch" }),
  ]);
  expect(titles()).toEqual(["new", "before", "old", "alone"]);
  const meta = [...host.querySelectorAll(".archived-meta")].map((entry) => entry.textContent);
  expect(meta.slice(0, 2)).toEqual(["Atlas, 1 subthread, 2h ago", "No project, 1d ago"]);
  expect(meta[2]).toContain("2020");
  press("Restore “new”");
  expect(ids(0, onRestore)).toEqual(["new"]);
  press("Delete “old” permanently");
  expect(ids(0)).toEqual(["old"]);
  act(() => host.querySelector<HTMLElement>(".archived-open")!.click());
  expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: "new" }));
});

it("searches titles and projects, and acts only on what is both selected and in sight", () => {
  draw([chat("Fix login"), chat("Fix menu", { projectId: "birch" }), chat("Write docs", { projectId: "birch" })]);
  act(() => host.querySelector<HTMLElement>(".archived-bar input")!.click());
  search("birch fix");
  expect(titles()).toEqual(["Fix menu"]);
  press("Delete permanently…");
  expect(ids(0)).toEqual(["Fix menu"]);
  search("");
  press("Restore");
  expect(ids(0, onRestore)).toHaveLength(3);
  search("nothing like it");
  expect(host.textContent).toContain("No archived chats match.");
});

it("draws a long archive a page at a time, and selects all of it", () => {
  draw(Array.from({ length: 1_200 }, (_, i) => chat(`c${i}`, { archivedAt: 5_000 - i })));
  expect(titles()).toHaveLength(50);
  press("Show 50 more");
  expect(titles()).toHaveLength(100);
  act(() => host.querySelector<HTMLElement>(".archived-bar input")!.click());
  expect(host.querySelector(".archived-bar")?.textContent).toContain("1200 selected");
  press("Delete permanently…");
  expect(ids(0)).toHaveLength(1_200);
});
