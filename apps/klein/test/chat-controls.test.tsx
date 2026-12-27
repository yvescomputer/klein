// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PermissionQuestion } from "@klein-kit/core";
import { Message } from "../src/renderer/items.js";
import { Permission } from "../src/renderer/ui/thread/work.js";
import { modalOpen } from "../src/renderer/hooks.js";

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function key(target: Element, key: string) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  act(() => { target.dispatchEvent(event); });
  return event;
}

function renderQuestions(...questions: PermissionQuestion[]) {
  const answer = vi.fn();
  const request = { id: "request", kind: "question" as const, title: "Set up", questions };
  act(() => root.render(<Permission item={{ kind: "permission", id: "card", request }} onRespond={answer} />));
  return answer;
}

const color = { id: "color", question: "Which color?", options: [{ label: "Blue" }, { label: "Green" }] };

it("keeps one-click answers explicit so an arrow key cannot submit them", () => {
  const answer = renderQuestions(color);
  const option = host.querySelector<HTMLButtonElement>(".question-option")!;
  expect(option.getAttribute("role")).toBeNull();
  expect(option.getAttribute("aria-description")).toContain("immediately");
  key(option, "ArrowDown");
  expect(answer).not.toHaveBeenCalled();
  act(() => option.click());
  expect(answer).toHaveBeenCalledExactlyOnceWith("request", true, "once", { color: ["Blue"] });
});

it("supports radio navigation and moves focus only when changing question pages", () => {
  const answer = renderQuestions(color, { id: "n", question: "How many?", allowOther: true, numeric: "integer", options: [] });
  const radios = () => host.querySelectorAll<HTMLButtonElement>('[role="radio"]');
  expect(host.querySelector('[role="radiogroup"]')?.getAttribute("aria-label")).toBe(color.question);
  expect(document.activeElement).toBe(document.body);
  expect([...radios()].map((button) => button.tabIndex)).toEqual([0, -1]);
  act(() => radios()[0]!.focus());
  expect(key(radios()[0]!, "ArrowUp").defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(radios()[1]);
  expect(radios()[1]!.getAttribute("aria-checked")).toBe("true");
  expect([...radios()].map((button) => button.tabIndex)).toEqual([-1, 0]);
  act(() => host.querySelector<HTMLButtonElement>(".primary")!.click());
  const input = host.querySelector("input")!;
  expect(document.activeElement).toBe(input);
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "2.5");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(document.getElementById(input.getAttribute("aria-describedby")!)?.textContent).toContain("whole number");
  key(input, "Enter");
  expect(answer).not.toHaveBeenCalled();
  act(() => host.querySelector<HTMLButtonElement>(".permission-actions button:nth-child(2)")!.click());
  expect(document.activeElement).toBe(radios()[1]);
});

it("asks for a command on one line, with all of it a click away", () => {
  const answer = vi.fn();
  const command = "python3 - <<'EOF'\nprint('hi')\nEOF";
  const show = (extra = {}, item = {}) => act(() => root.render(
    <Permission shortcuts item={{ kind: "permission", id: "card", request: { id: "request", kind: "shell", title: "Bash", command, ...extra }, ...item }} onRespond={answer} />,
  ));
  show();
  const line = () => host.querySelector<HTMLButtonElement>(".ask-what")!;
  const full = () => host.querySelector(".permission-command");
  expect(line().textContent).toBe("Bash" + command.replaceAll("\n", " "));
  expect(line().getAttribute("aria-expanded")).toBe("false");
  expect(full()).toBeNull();
  act(() => line().click());
  expect(full()!.textContent).toBe(command);
  // Find marks one place at a time: the line's start gives way to the whole command.
  expect(host.querySelectorAll('[data-find="card:command"]')).toHaveLength(1);
  expect(answer).not.toHaveBeenCalled();
  act(() => host.querySelector<HTMLButtonElement>(".permission-actions .primary")!.click());
  // Escape answers nothing: a denial can end the turn.
  key(line(), "Escape");
  expect(answer.mock.calls).toEqual([["request", true, "once"]]);
  const deny = [...host.querySelectorAll<HTMLButtonElement>(".permission-actions button")].find((button) => button.textContent === "Deny")!;
  expect(deny.getAttribute("aria-keyshortcuts")).toBeNull();
  act(() => deny.click());
  expect(answer.mock.calls).toEqual([["request", true, "once"], ["request", false, "once"]]);

  // A title that only repeats the command leaves it the line, until it opens.
  act(() => line().click());
  show({ title: "bash: git push", command: "git push" });
  expect(line().textContent).toBe("git push");
  act(() => line().click());
  expect(line().textContent).toBe("bash: git push");

  // Answered, it is a step like the others.
  show({}, { resolved: "allow", scope: "once" });
  expect(host.querySelector(".ask")).toBeNull();
  expect(host.querySelector(".answered")!.textContent).toContain("Allowed once");
});

it("names the files an approval would change, and draws them unfolded", () => {
  act(() => root.render(<Permission onRespond={vi.fn()} item={{ kind: "permission", id: "card", request: {
    id: "request", kind: "file_edit", title: "Edit", cwd: "/x",
    changes: [{ path: "/x/a.ts", kind: "modify", diff: "@@ -1,2 +1,2 @@\n a\n-b\n+c" }, { path: "/x/b.ts", kind: "create", diff: "new" }],
  } }} />));
  const line = host.querySelector<HTMLButtonElement>(".ask-what")!;
  expect(line.textContent).toContain("a.ts, b.ts");
  expect(host.querySelector(".permission-changes")).toBeNull();
  act(() => line.click());
  expect(host.querySelectorAll(".permission-changes .work-entry")).toHaveLength(2);
});

it("keeps multi-select questions independently tabbable", () => {
  const answer = renderQuestions({ ...color, multiSelect: true });
  const boxes = host.querySelectorAll<HTMLButtonElement>('[role="checkbox"]');
  expect([...boxes].map((button) => button.tabIndex)).toEqual([0, 0]);
  act(() => boxes.forEach((button) => button.click()));
  expect(answer).not.toHaveBeenCalled();
  act(() => host.querySelector<HTMLButtonElement>(".primary")!.click());
  expect(answer).toHaveBeenCalledExactlyOnceWith("request", true, "once", { color: ["Blue", "Green"] });
});

it("keeps image previews modal and returns to the original attachment", () => {
  vi.stubGlobal("requestAnimationFrame", vi.fn());
  act(() => root.render(<Message role="user" text="" onReference={vi.fn()} attachments={[{
    id: "picture", kind: "image", path: "/pic.png", previewUrl: "file:///pic.png",
    mimeType: "image/png", name: "pic.png", size: 6,
  }]} />));
  const open = host.querySelector<HTMLButtonElement>(".message-image-button")!;
  act(() => { open.focus(); open.click(); });
  const close = document.querySelector<HTMLButtonElement>('[aria-label="Close image"]')!;
  expect(modalOpen()).toBe(true);
  expect(document.activeElement).toBe(close);
  expect(key(close, "Tab").defaultPrevented).toBe(true);
  key(close, "Escape");
  expect(modalOpen()).toBe(false);
  expect(document.activeElement).toBe(open);
});
