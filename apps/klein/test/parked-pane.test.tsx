// @vitest-environment jsdom
import { act, useRef, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatLayout } from "../src/renderer/ui/thread/layout.js";
import { Folded } from "../src/renderer/items.js";

/** Told by hand, as the browser would after laying the page out. */
class Observer {
  static all = new Set<Observer>();
  readonly seen = new Set<Element>();
  constructor(readonly tell: (entries: unknown[], observer: Observer) => void) { Observer.all.add(this); }
  observe(element: Element) { this.seen.add(element); }
  unobserve(element: Element) { this.seen.delete(element); }
  disconnect() { this.seen.clear(); Observer.all.delete(this); }
}
const resized = (element: Element) => act(() => {
  for (const observer of [...Observer.all]) if (observer.seen.has(element)) observer.tell([{ target: element }], observer);
});

class Effect { constructor(readonly target: Element, readonly endTime: number) {} getComputedTiming() { return { endTime: this.endTime }; } }
const animation = (target: Element, endTime: number, timeline: unknown = document.timeline) => ({ effect: new Effect(target, endTime), finish: vi.fn(), timeline });

let root: Root;
let host: HTMLElement;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", Observer);
  vi.stubGlobal("KeyframeEffect", Effect);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  Observer.all.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function Pane({ active, children }: { active: boolean; children: ReactNode }) {
  const pane = useRef<HTMLDivElement>(null);
  return <ChatLayout active={active} announce={null} findBar={null} footer={null} hasHistory={false} jump={null} rootRef={pane} sideChat={null} thread={children} />;
}
const show = (active: boolean, children: ReactNode = <p>words</p>) => {
  act(() => root.render(<Pane active={active}>{children}</Pane>));
  return host.querySelector<HTMLElement>(".chat")!;
};

describe("a pane behind the open one", () => {
  it("leaves layout, and comes back with only its own entrance to play", () => {
    const pane = show(true);
    expect(pane.hasAttribute("data-parked")).toBe(false);
    show(false);
    expect(pane.hasAttribute("data-parked")).toBe(true);

    show(true);
    expect(pane.hasAttribute("data-parked")).toBe(false);
    expect(pane.hasAttribute("data-back")).toBe(true);
    const row = pane.querySelector("p")!;
    const [own, entrance, spinner, fade] = [animation(pane, 180), animation(row, 180), animation(row, Infinity), animation(row, 100, {})];
    pane.getAnimations = () => [own, entrance, spinner, fade] as unknown as Animation[];
    resized(pane);
    expect([own, entrance, spinner, fade].map((each) => each.finish.mock.calls.length)).toEqual([0, 1, 0, 0]);
    act(() => void vi.advanceTimersToNextFrame());
    expect(pane.hasAttribute("data-back")).toBe(false);
    // Told once: what arrives from here on plays as it always did.
    resized(pane);
    expect(entrance.finish).toHaveBeenCalledTimes(1);
  });

  it.each(["iframe", "video"] as const)("keeps the layout of a pane with an %s, which would lose its place", (Frame) => {
    const pane = show(true, <Frame />);
    show(false, <Frame />);
    expect(pane.hasAttribute("data-parked")).toBe(false);
    show(true, <Frame />);
    expect(pane.hasAttribute("data-back")).toBe(false);
  });

  it("gets its layout back when a frame is drawn in it while hidden, by whatever draws it", async () => {
    show(true);
    const pane = show(false);
    expect(pane.hasAttribute("data-parked")).toBe(true);
    pane.querySelector("p")!.append(document.createElement("iframe"));
    await Promise.resolve();
    expect(pane.hasAttribute("data-parked")).toBe(false);
    // It was without layout for a while all the same.
    show(true);
    expect(pane.hasAttribute("data-back")).toBe(true);
  });

  it("plays its entrances the first time it is shown", () => {
    const pane = show(false);
    expect(pane.hasAttribute("data-parked")).toBe(true);
    show(true);
    expect([pane.hasAttribute("data-parked"), pane.hasAttribute("data-back")]).toEqual([false, false]);
  });

  it("draws a settled turn it left off screen as it was, once that is scrolled to", () => {
    const turns = <><div className="turn-block" data-settled="true"><p>old</p></div><div className="turn-block"><p>live</p></div></>;
    show(true, turns);
    show(false, turns);
    const pane = show(true, turns);
    pane.getAnimations = () => [];
    const [old, live] = [...pane.querySelectorAll<HTMLElement>(".turn-block")] as [HTMLElement, HTMLElement];
    resized(pane);
    act(() => void vi.advanceTimersToNextFrame());
    expect([pane, old, live].map((each) => each.hasAttribute("data-back"))).toEqual([false, true, false]);

    const drawn = (turn: HTMLElement, skipped: boolean) => {
      const entrance = animation(turn.querySelector("p")!, 180);
      turn.getAnimations = () => [entrance] as unknown as Animation[];
      turn.dispatchEvent(Object.assign(new Event("contentvisibilityautostatechange", { bubbles: true }), { skipped }));
      act(() => void vi.advanceTimersToNextFrame());
      return entrance.finish.mock.calls.length;
    };
    expect(drawn(old, true)).toBe(0);
    expect(drawn(old, false)).toBe(1);
    expect(old.hasAttribute("data-back")).toBe(false);
    // One that settles in front of the reader folds its work as it always did.
    expect(drawn(live, false)).toBe(0);
  });

  it("can be left again before its first frame", () => {
    show(true);
    const pane = show(false);
    show(true);
    show(false);
    expect([pane.hasAttribute("data-parked"), pane.hasAttribute("data-back")]).toEqual([true, false]);
    act(() => void vi.advanceTimersToNextFrame());
    expect(pane.hasAttribute("data-parked")).toBe(true);
  });

  it("doesn't take the size of nothing for a size", () => {
    const text = <Folded className="msg-user" lines={2}>long text</Folded>;
    const pane = show(true, text);
    const body = pane.querySelector<HTMLElement>(".folded")!;
    let height = 400;
    Object.defineProperty(body, "scrollHeight", { get: () => height });
    Object.defineProperty(body, "clientHeight", { get: () => height / 4 });
    resized(body);
    expect(pane.querySelector(".fold-toggle")).not.toBeNull();
    show(false, text);
    height = 0;
    resized(body);
    expect(pane.querySelector(".fold-toggle")).not.toBeNull();
    // Back, and by now short enough.
    show(true, text);
    resized(body);
    expect(pane.querySelector(".fold-toggle")).toBeNull();
  });
});
