// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const picture = vi.hoisted(() => ({ canvas: undefined as HTMLCanvasElement | undefined, listeners: new Set<() => void>() }));
vi.mock("../src/renderer/backdrop.js", () => ({
  paintedBackdrop: () => picture.canvas,
  onBackdropPainted: (listener: () => void) => {
    picture.listeners.add(listener);
    return () => void picture.listeners.delete(listener);
  },
}));
import { ThreadScrim } from "../src/renderer/ui/thread/scrim.js";

const box = (left: number, top: number, width: number, height: number) => () => new DOMRect(left, top, width, height);
let root: Root;
let host: HTMLElement;
let resized: () => void;
let blurs: string[];
let drawnAt: Array<[number, number]>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("DOMRect", class { constructor(public left: number, public top: number, public width: number, public height: number) {} });
  vi.stubGlobal("ResizeObserver", class { constructor(callback: () => void) { resized = callback; } observe() {} disconnect() {} });
  blurs = [];
  drawnAt = [];
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => ({
    set filter(value: string) { blurs.push(value); },
    drawImage: (_image: unknown, x: number, y: number) => void drawnAt.push([x, y]),
  })) as never);
  picture.canvas = document.createElement("canvas");
  picture.canvas.width = 3840;
  picture.canvas.style.opacity = "1";
  picture.canvas.getBoundingClientRect = box(0, 0, 2560, 1440);
  document.body.append(picture.canvas);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const show = (active: boolean) => {
  act(() => root.render(<ThreadScrim active={active} />));
  const band = host.querySelector<HTMLElement>(".thread-scrim")!;
  band.getBoundingClientRect = box(800, 0, 928, 1440);
  return { band, canvas: band.querySelector("canvas")! };
};

describe("ThreadScrim", () => {
  it("draws its part of the wallpaper blurred once the window is still", () => {
    const { band, canvas } = show(true);
    expect(band.dataset.still).toBeUndefined();
    act(() => void vi.advanceTimersByTime(1_000));
    expect(band.dataset.still).toBe("");
    expect([canvas.width, canvas.height]).toEqual([1392, 2160]);
    expect(blurs).toEqual(["blur(6px)"]);
    expect(drawnAt).toEqual([[-1200, 0], [-1200, 0]]);
  });

  it("goes back to the live blur at once when it moves or the picture changes, then draws again", () => {
    const { band } = show(true);
    act(() => void vi.advanceTimersByTime(1_000));
    for (const change of [() => resized(), () => picture.listeners.forEach((listener) => listener()), () => window.dispatchEvent(new Event("resize"))]) {
      act(change);
      expect(band.dataset.still).toBeUndefined();
      act(() => void vi.advanceTimersByTime(1_000));
      expect(band.dataset.still).toBe("");
    }
  });

  it("waits out the picture's fade-in without being told that it ended", () => {
    picture.canvas!.style.opacity = "0.5";
    const { band } = show(true);
    act(() => void vi.advanceTimersByTime(1_000));
    expect(band.dataset.still).toBeUndefined();
    picture.canvas!.style.opacity = "1";
    act(() => void vi.advanceTimersByTime(1_000));
    expect(band.dataset.still).toBe("");
  });

  it("stays live, and sleeps, without a picture", () => {
    picture.canvas = undefined;
    const { band } = show(true);
    act(() => void vi.advanceTimersByTime(1_000));
    expect(band.dataset.still).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("holds no picture for a chat behind the open one", () => {
    const { band, canvas } = show(true);
    act(() => void vi.advanceTimersByTime(1_000));
    show(false);
    act(() => void vi.advanceTimersByTime(1_000));
    expect(band.dataset.still).toBeUndefined();
    expect(canvas.width).toBe(0);
    expect(picture.listeners.size).toBe(0);
  });
});
