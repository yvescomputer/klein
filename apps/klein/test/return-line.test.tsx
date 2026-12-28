// @vitest-environment jsdom
import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatVisits, NEWS_AFTER, noteTabs, noteVisits, resetVisits, RETURN_AFTER, useReturn, type Return } from "../src/renderer/chat-visits.js";
import { draftTab, type Tab } from "../src/renderer/state.js";
import { ReturnLine } from "../src/renderer/ui/thread/return-line.js";

const step = { id: "s", text: "Update the docs", status: "pending" as const, updatedAt: 0 };
const checklist = { items: [step] } as never;
const items = [
  { kind: "user", id: "ask", text: "Fix the login", at: 1, turnEndedAt: 2 },
  { kind: "changes", id: "c", turnId: "t", files: [{ path: "a" }], source: "git", restorable: false },
] as unknown as Tab["items"];
const chat = (extra: Partial<Tab> = {}): Tab => ({ ...draftTab("p", "local"), id: "tab", chatId: "chat", status: "live", items, ...extra });

describe("coming back to a chat", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as Record<string, unknown>)["IS_REACT_ACT_ENVIRONMENT"] = true;
    Element.prototype.scrollIntoView = vi.fn();
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    resetVisits();
    localStorage.clear();
    vi.restoreAllMocks();
  });

  function draw(tab: Tab, list: never | undefined = checklist) {
    const props = { onLeaveEnd: vi.fn(), onReview: vi.fn(), onRunStep: vi.fn(), onDismiss: vi.fn() };
    const thread = createRef<HTMLDivElement>();
    act(() => root.render(
      <div ref={thread}>
        <p data-find="ask">Fix the login</p>
        <ReturnLine checklist={list} since={Date.now() - 3 * 3_600_000} tab={tab} thread={thread} {...props} />
      </div>,
    ));
    return props;
  }
  const button = (label: string) => [...host.querySelectorAll("button")].find((item) => item.textContent === label || item.ariaLabel === label);
  const press = (label: string) => act(() => button(label)!.click());

  it("says what was asked, how it went and what is next, and leads to each", () => {
    const calls = draw(chat());
    expect([...host.querySelectorAll("dt, dd")].map((item) => item.textContent)).toEqual([
      "You asked", "Fix the login", "Since then", "Finished, 1 fileLast here 3h ago", "Next", "Update the docsContinue",
    ]);
    press("Fix the login");
    expect(calls.onLeaveEnd).toHaveBeenCalledOnce();
    expect(vi.mocked(Element.prototype.scrollIntoView).mock.contexts[0]).toBe(host.querySelector("[data-find]"));
    // A smooth scroll starts at the end of the chat, which would hold on to it.
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({ block: "center", behavior: "instant" });
    press("Finished, 1 file");
    expect(calls.onReview).toHaveBeenCalledOnce();
    press("Continue");
    expect(calls.onRunStep).toHaveBeenCalledWith("tab", step);
    press("Dismiss");
    expect(calls.onDismiss).toHaveBeenCalledOnce();
  });

  it("offers no changes of another computer to review, and no step while a request is open", () => {
    draw(chat({ local: false }));
    expect(button("Finished, 1 file")).toBeUndefined();
    const request = { kind: "permission", id: "p", request: { id: "r", kind: "shell", title: "Run", command: "pnpm db:migrate" } } as Tab["items"][number];
    draw(chat({ running: true, items: [...items, request] }));
    expect(host.textContent).toContain("Allow or deny “pnpm db:migrate”");
    expect(button("Continue")).toBeUndefined();
  });

  it("notices an absence of an hour, and says when it was a long one", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    let back: Return | undefined;
    const Probe = ({ id }: { id: string }) => { back = useReturn(id); return null; };
    const now = Date.now();
    noteVisits([["short", { seen: now - NEWS_AFTER / 2 }], ["hours", { seen: now - 2 * NEWS_AFTER }], ["days", { seen: now - 2 * RETURN_AFTER }]]);
    act(() => root.render(<Probe id="short" />));
    expect(back).toBeUndefined();
    act(() => root.render(<Probe id="hours" />));
    expect(back).toEqual({ chatId: "hours", since: now - 2 * NEWS_AFTER, long: false });
    act(() => root.render(<Probe id="days" />));
    expect(back?.long).toBe(true);
  });

  it("keeps what a chat's last turn left behind as counts, and drops it when the next leaves nothing", () => {
    noteTabs([chat()]);
    resetVisits();
    expect(chatVisits().get("chat")?.result).toEqual({ files: 1 });
    expect(localStorage.getItem("klein.chats.visits.v1")).not.toContain("login");
    noteTabs([chat({ items: [...items, { kind: "user", id: "u2", text: "Thanks", at: 3, turnEndedAt: 4 }] })]);
    resetVisits();
    expect(chatVisits().get("chat")?.result).toBeUndefined();
  });
});
