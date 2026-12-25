// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChecklistDock } from "../src/renderer/ui/thread/checklist-dock.js";
import type { ChatChecklist, ChecklistStatus } from "../src/shared/checklists.js";

let host: HTMLElement, root: Root;
const onRunStep = vi.fn();
const list = (statuses: ChecklistStatus[], version = 1, title = "Checklist"): ChatChecklist => ({
  chatId: "c", title, source: "mcp", version, agentSyncedVersion: version, updatedAt: 0,
  items: statuses.map((status, i) => ({ id: `s${i}`, text: `Step ${i}`, status, updatedAt: 0 })),
});
const show = (checklist: ChatChecklist, running = false) => act(() => root.render(
  <ChecklistDock checklist={checklist} running={running} panelOpen={false} onToggleStep={vi.fn()} onRunStep={onRunStep} onOpenPanel={vi.fn()} />,
));
const line = () => host.querySelector(".cl-dock-title")?.textContent;
const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // jsdom has neither; the working step's orb asks for both.
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
  onRunStep.mockClear();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("is one line with the step at hand, and the list's name once opened", () => {
  show(list(["completed", "in_progress", "pending"], 1, "Move the checks"), true);
  expect(line()).toBe("Step 1");
  expect(host.querySelectorAll(".cl-dock-row")).toHaveLength(0);
  const toggle = host.querySelector<HTMLButtonElement>(".cl-dock-toggle")!;
  expect(toggle.getAttribute("aria-label")).toBe("Move the checks, 1 of 3, Step 1");
  act(() => toggle.click());
  expect(line()).toBe("Move the checks");
  expect(host.querySelectorAll(".cl-dock-row")).toHaveLength(3);
});

it("shows a blocked step as stuck only while nothing else is worked on", () => {
  show(list(["completed", "blocked", "pending"]));
  expect(line()).toBe("Step 1");
  expect(host.querySelector(".cl-dock-mark")!.hasAttribute("data-stuck")).toBe(true);
  show(list(["completed", "blocked", "in_progress"], 2), true);
  expect(line()).toBe("Step 2");
  expect(host.querySelector(".cl-dock-mark")!.hasAttribute("data-stuck")).toBe(false);
});

it("offers to go on with the step only while the agent rests", () => {
  show(list(["completed", "pending"]), true);
  expect(button('Ask agent to work on \\"Step 1\\"')).toBeNull();
  show(list(["completed", "pending"]));
  act(() => button('Ask agent to work on \\"Step 1\\"')!.click());
  expect(onRunStep.mock.calls[0]![0]).toMatchObject({ id: "s1" });
});

it("stays hidden through later turns, until the list changes", () => {
  show(list(["completed", "completed"]));
  expect(line()).toBe("Checklist done");
  act(() => button("Hide completed checklist bar")!.click());
  expect(line()).toBeUndefined();
  show(list(["completed", "completed"]), true);
  expect(line()).toBeUndefined();
  show(list(["completed", "completed", "in_progress"], 2), true);
  expect(line()).toBe("Step 2");
});
