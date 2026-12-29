// @vitest-environment jsdom
import { act, useCallback, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChatWalk } from "../src/renderer/chat-walk.js";
import { SHELF_KEY } from "../src/renderer/sidebar-shelves.js";
import { draftTab, type Tab } from "../src/renderer/state.js";

const chat = (id: string, extra: Partial<Tab> = {}): Tab => ({ ...draftTab("a", "local"), id, chatId: `chat-${id}`, status: "live", ...extra });

describe("going through the open chats", () => {
  let host: HTMLDivElement;
  let root: Root;
  let active: string | undefined;
  let walking: boolean;
  let step: ReturnType<typeof useChatWalk>["step"];
  let open: (id: string) => void;
  let tabs: Tab[];

  function Chats({ start }: { start: string }) {
    const [activeTabId, setActive] = useState(start);
    const ref = useRef(start);
    const activate = useCallback((id: string) => { ref.current = id; setActive(id); }, []);
    active = activeTabId;
    open = activate;
    ({ walking, step } = useChatWalk({
      activeTabId, activate, activeId: useCallback(() => ref.current, []),
      open: useCallback(() => tabs, []), listed: useCallback(() => tabs, []),
    }));
    return null;
  }

  beforeEach(() => {
    (globalThis as Record<string, unknown>)["IS_REACT_ACT_ENVIRONMENT"] = true;
    vi.useFakeTimers({ now: 1_000_000 });
    tabs = ["a", "b", "c", "d"].map((id) => chat(id));
    host = document.createElement("div");
    root = createRoot(host);
    act(() => root.render(<Chats start="a" />));
  });
  afterEach(() => {
    act(() => root.unmount());
    vi.useRealTimers();
    localStorage.clear();
  });

  const go = (id: string) => { vi.advanceTimersByTime(10); act(() => open(id)); };
  const key = (type: string, name: string, ctrlKey: boolean) =>
    act(() => { window.dispatchEvent(new KeyboardEvent(type, { key: name, ctrlKey })); });
  const hold = () => key("keydown", "Control", true);
  const release = () => { vi.advanceTimersByTime(10); key("keyup", "Control", false); };
  const press = (direction: 1 | -1 = 1, way: "recent" | "list" = "recent") => {
    vi.advanceTimersByTime(10);
    act(() => step(way, direction));
    return active;
  };

  it("goes to the chat before, and between the two with each short press", () => {
    for (const id of ["c", "b", "d"]) go(id);
    for (const expected of ["b", "d", "b"]) {
      hold();
      expect(press()).toBe(expected);
      release();
    }
  });

  it("goes further back while Ctrl is held, forward with Shift, and round at the end", () => {
    for (const id of ["c", "b", "d"]) go(id);
    hold();
    expect([press(), press(), press()]).toEqual(["b", "c", "a"]);
    expect(walking).toBe(true);
    expect(press(-1)).toBe("c");
    expect([press(), press()]).toEqual(["a", "d"]);
    press();
    press();
    release();
    expect(walking).toBe(false);
    // Those passed on the way were not opened: the one before is still where the walk began.
    hold();
    expect(press()).toBe("d");
    expect(press()).toBe("b");
  });

  it("ends when the window loses focus or the release went elsewhere", () => {
    for (const id of ["b", "c"]) go(id);
    hold();
    press();
    act(() => { window.dispatchEvent(new Event("blur")); });
    expect(walking).toBe(false);
    hold();
    expect(press()).toBe("c");
    key("keydown", "x", false);
    expect(walking).toBe(false);
  });

  it("makes one step at a time of the menu bar's item, with no key held", () => {
    for (const id of ["b", "c"]) go(id);
    expect([press(), press(), press()]).toEqual(["b", "c", "b"]);
    expect(walking).toBe(false);
  });

  it("takes the saved times for chats not opened since the start", () => {
    tabs = [chat("a"), chat("b", { openedAt: 5 }), chat("c", { openedAt: 9 }), chat("d")];
    hold();
    expect([press(), press(), press()]).toEqual(["c", "b", "d"]);
  });

  it("leaves out what was snoozed since and an empty new-chat page, not a snoozed chat that was opened again", () => {
    tabs = [...tabs, draftTab("a", "local")];
    const snooze = (id: string) => localStorage.setItem(SHELF_KEY, JSON.stringify({ [`chat-${id}`]: { at: Date.now(), until: Date.now() + 9_000_000, running: false, unread: false } }));
    go("b");
    vi.advanceTimersByTime(10);
    snooze("b");
    go("c");
    hold();
    expect([press(), press(), press()]).toEqual(["a", "d", "c"]);
    release();
    go("b");
    go("d");
    hold();
    expect(press()).toBe("b");
  });

  it("walks the list as it was when the walk began", () => {
    go("b");
    hold();
    expect(press(1, "list")).toBe("c");
    tabs = [tabs[2]!, tabs[0]!, tabs[1]!, tabs[3]!];
    expect(press(1, "list")).toBe("d");
    expect(press(1, "list")).toBe("a");
    expect(press(-1, "list")).toBe("d");
    release();
    hold();
    expect(press()).toBe("b");
  });
});
