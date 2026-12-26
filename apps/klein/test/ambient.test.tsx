// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AMBIENT_FPS, adoptAmbientAnimations, onAmbientTick, untilNextStep } from "../src/renderer/ambient.js";

const STEP = 1000 / AMBIENT_FPS;
/** A 240 Hz screen: a frame every ~4 ms for whoever asked. `false` is a hidden window, which gets none. */
let screen = true;
/** Whether Klein's window has the keyboard. */
let focused = true;
let frames: Map<number, FrameRequestCallback>;
let asked = 0;
let refresh: ReturnType<typeof setInterval>;
let observers: FakeObserver[];
const counts = new WeakMap<Element, string>();

class FakeObserver {
  targets = new Set<Element>();
  constructor(readonly report: (entries: { target: Element; isIntersecting: boolean }[]) => void) { observers.push(this); }
  observe(target: Element) { this.targets.add(target); }
  unobserve(target: Element) { this.targets.delete(target); }
  disconnect() { this.targets.clear(); }
}
class FakeEffect {
  constructor(readonly target: Element, readonly iterations: number, readonly pseudoElement: string | null = null) {}
  getTiming() { return { iterations: this.iterations }; }
}
class FakeAnimation extends EventTarget {
  playState = "running";
  currentTime: number | null = null;
  timeline: unknown = (document as unknown as { timeline: unknown }).timeline;
  constructor(readonly animationName: string, readonly effect: FakeEffect) { super(); }
  pause() { this.playState = "paused"; }
  play() { this.playState = "running"; }
}

function start(target: Element, animations: FakeAnimation[], name: string, pseudoElement = "") {
  const lookup = vi.fn(() => animations);
  (target as unknown as { getAnimations: () => FakeAnimation[] }).getAnimations = lookup;
  counts.set(target, animations.map((animation) => (animation.effect.iterations === Infinity ? "infinite" : String(animation.effect.iterations))).join(", "));
  target.dispatchEvent(Object.assign(new Event("animationstart", { bubbles: true }), { animationName: name, pseudoElement }));
  return lookup;
}
const show = (target: Element, isIntersecting: boolean) => {
  for (const observer of observers) if (observer.targets.has(target)) observer.report([{ target, isIntersecting }]);
};
const element = () => document.body.appendChild(document.createElement("span"));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"] });
  screen = true;
  focused = true;
  vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
  const style = window.getComputedStyle.bind(window);
  vi.stubGlobal("getComputedStyle", (target: Element) => counts.has(target) ? { animationIterationCount: counts.get(target) } : style(target));
  frames = new Map();
  asked = 0;
  observers = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => (frames.set(++asked, callback), asked));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  vi.stubGlobal("IntersectionObserver", FakeObserver);
  vi.stubGlobal("CSSAnimation", FakeAnimation);
  vi.stubGlobal("KeyframeEffect", FakeEffect);
  Object.defineProperty(document, "timeline", { configurable: true, value: {} });
  refresh = setInterval(() => {
    if (!screen) return;
    const due = [...frames.values()];
    frames.clear();
    for (const callback of due) callback(performance.now());
  }, 4);
});
afterEach(() => {
  clearInterval(refresh);
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the ambient clock", () => {
  it("ticks at its own rate, not the screen's, and all together", () => {
    const one = vi.fn(), two = vi.fn();
    const stops = [onAmbientTick(one), onAmbientTick(two)];
    vi.advanceTimersByTime(1000);
    expect(one.mock.calls.length).toBeGreaterThanOrEqual(AMBIENT_FPS - 2);
    expect(one.mock.calls.length).toBeLessThanOrEqual(AMBIENT_FPS);
    expect(two.mock.calls).toEqual(one.mock.calls);
    expect(asked).toBe(one.mock.calls.length);
    for (const stop of stops) stop();
  });

  it("does not run a step twice when a timer fires just before it", () => {
    expect(untilNextStep(10 * STEP - 0.4)).toBeCloseTo(STEP + 0.4);
    expect(untilNextStep(10 * STEP + 3)).toBeCloseTo(STEP - 3);
  });

  it("stops while the window gets no frames, and goes on when it does", () => {
    const tick = vi.fn();
    const stop = onAmbientTick(tick);
    vi.advanceTimersByTime(500);
    screen = false;
    vi.advanceTimersByTime(STEP * 2);
    const before = tick.mock.calls.length;
    vi.advanceTimersByTime(60_000);
    expect(tick.mock.calls.length).toBe(before);
    screen = true;
    vi.advanceTimersByTime(500);
    expect(tick.mock.calls.length).toBeGreaterThan(before + AMBIENT_FPS / 4);
    stop();
  });

  it("rests while another window is in use, and goes on when Klein is", () => {
    const tick = vi.fn();
    const stop = onAmbientTick(tick);
    vi.advanceTimersByTime(500);
    focused = false;
    vi.advanceTimersByTime(STEP * 2);
    const before = [tick.mock.calls.length, asked];
    expect(document.documentElement.hasAttribute("data-resting")).toBe(true);
    const late = vi.fn();
    const stopLate = onAmbientTick(late);
    vi.advanceTimersByTime(60_000);
    expect([tick.mock.calls.length, asked]).toEqual(before);
    expect(late).not.toHaveBeenCalled();
    focused = true;
    window.dispatchEvent(new Event("focus"));
    expect(document.documentElement.hasAttribute("data-resting")).toBe(false);
    vi.advanceTimersByTime(1000);
    expect(tick.mock.calls.length).toBeGreaterThanOrEqual(before[0]! + AMBIENT_FPS - 2);
    expect(late.mock.calls.length).toBeGreaterThanOrEqual(AMBIENT_FPS - 2);
    stop();
    stopLate();
  });

  it("wakes nothing once the last one leaves", () => {
    const tick = vi.fn();
    const stop = onAmbientTick(tick);
    vi.advanceTimersByTime(100);
    stop();
    const before = [tick.mock.calls.length, asked];
    vi.advanceTimersByTime(5000);
    expect([tick.mock.calls.length, asked]).toEqual(before);
  });
});

describe("endless animations", () => {
  it("are paused and moved by the clock", () => {
    const release = adoptAmbientAnimations();
    const spinner = element();
    const spin = new FakeAnimation("spin", new FakeEffect(spinner, Infinity));
    start(spinner, [spin], "spin");
    vi.advanceTimersByTime(500);
    expect(spin.playState).toBe("paused");
    const at = spin.currentTime!;
    vi.advanceTimersByTime(500);
    expect(spin.currentTime! - at).toBeGreaterThan(400);
    release();
    expect(spin.playState).toBe("running");
  });

  it("rest as they start, not halfway through a pulse", () => {
    const release = adoptAmbientAnimations();
    const dot = element();
    const pulse = new FakeAnimation("pulse-dot", new FakeEffect(dot, Infinity));
    start(dot, [pulse], "pulse-dot");
    vi.advanceTimersByTime(500);
    expect(pulse.currentTime).toBeGreaterThan(0);
    focused = false;
    vi.advanceTimersByTime(STEP * 2);
    expect(pulse.currentTime).toBe(0);
    focused = true;
    window.dispatchEvent(new Event("focus"));
    vi.advanceTimersByTime(500);
    expect(pulse.currentTime).toBeGreaterThan(0);
    release();
  });

  it("are not looked for when a finite one starts", () => {
    const release = adoptAmbientAnimations();
    const row = element();
    expect(start(row, [new FakeAnimation("row-in", new FakeEffect(row, 1))], "row-in")).not.toHaveBeenCalled();
    release();
  });

  it("leave finite and scroll-driven animations to the screen", () => {
    const release = adoptAmbientAnimations();
    const row = element();
    const enter = new FakeAnimation("row-in", new FakeEffect(row, 1));
    const scroll = new FakeAnimation("strip", new FakeEffect(row, Infinity));
    scroll.timeline = {};
    start(row, [enter, scroll], "row-in");
    vi.advanceTimersByTime(200);
    expect([enter.playState, scroll.playState]).toEqual(["running", "running"]);
    expect(asked).toBe(0);
    release();
  });

  it("move on a pseudo-element, as the dot after a streaming reply does", () => {
    const release = adoptAmbientAnimations();
    const line = element();
    const dot = new FakeAnimation("pulse-dot", new FakeEffect(line, Infinity, "::after"));
    start(line, [dot], "pulse-dot", "::after");
    vi.advanceTimersByTime(200);
    expect(dot.currentTime).not.toBeNull();
    release();
  });

  it("cost nothing while none can be seen, and move again when one can", () => {
    const release = adoptAmbientAnimations();
    const spinner = element();
    const spin = new FakeAnimation("spin", new FakeEffect(spinner, Infinity));
    start(spinner, [spin], "spin");
    vi.advanceTimersByTime(200);
    show(spinner, false);
    const before = [asked, spin.currentTime];
    vi.advanceTimersByTime(5000);
    expect([asked, spin.currentTime]).toEqual(before);
    show(spinner, true);
    vi.advanceTimersByTime(200);
    expect(spin.currentTime).toBeGreaterThan(5000);
    release();
  });

  it("are let go when their class or element goes", () => {
    const release = adoptAmbientAnimations();
    const [a, b] = [element(), element()];
    const one = new FakeAnimation("spin", new FakeEffect(a, Infinity)), two = new FakeAnimation("spin", new FakeEffect(b, Infinity));
    start(a, [one], "spin");
    start(b, [two], "spin");
    vi.advanceTimersByTime(100);
    one.dispatchEvent(new Event("cancel"));
    b.remove();
    two.dispatchEvent(new Event("cancel"));
    vi.advanceTimersByTime(100);
    const before = asked;
    vi.advanceTimersByTime(1000);
    expect(asked).toBe(before);
    expect(observers[0]!.targets.size).toBe(0);
    release();
  });
});

describe("an orb", () => {
  it("draws on the clock, and holds still in a pane that isn't open", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    const context = new Proxy({ clearRect: vi.fn() } as Record<string, unknown>, { get: (target, key: string) => (target[key] ??= vi.fn()), set: () => true });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as never);
    const { OrbIcon, PaneActiveContext } = await import("../src/renderer/orb.js");
    const root = createRoot(element());
    const drawn = () => (context["clearRect"] as ReturnType<typeof vi.fn>).mock.calls.length;
    const render = (active: boolean) => act(async () => root.render(<PaneActiveContext.Provider value={active}><OrbIcon state="working" /></PaneActiveContext.Provider>));
    await render(true);
    vi.advanceTimersByTime(1000);
    expect(drawn()).toBeGreaterThanOrEqual(AMBIENT_FPS - 2);
    expect(drawn()).toBeLessThanOrEqual(AMBIENT_FPS + 2);
    await render(false);
    const before = drawn();
    vi.advanceTimersByTime(1000);
    expect(drawn()).toBe(before);
    await act(async () => root.unmount());
  });
});
