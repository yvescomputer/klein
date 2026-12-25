// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const draw = vi.fn();
vi.mock("../src/renderer/ui/start-line-draw.js", async (load) => ({
  ...(await load<typeof import("../src/renderer/ui/start-line-draw.js")>()),
  createLine: () => ({ draw, dispose() {} }),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe.each([60, 120, 240])("the line behind a new chat on a %i Hz screen", (hz) => {
  it("draws about 60 times a second, and not at all between two crossings", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"] });
    const waiting = new Map<number, FrameRequestCallback>();
    let id = 0;
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => (waiting.set(++id, callback), id));
    vi.stubGlobal("cancelAnimationFrame", (which: number) => waiting.delete(which));
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    let vsync = 0;
    const refresh = setInterval(() => {
      // Timers count whole milliseconds, a screen does not.
      while ((vsync + 1) * (1000 / hz) <= performance.now()) {
        vsync += 1;
        const due = [...waiting.values()];
        waiting.clear();
        for (const callback of due) callback(vsync * (1000 / hz));
      }
    }, 1);
    const { StartLine } = await import("../src/renderer/ui/start-line.js");
    const { PASS_S, REST_S } = await import("../src/renderer/ui/start-line-draw.js");
    const root = createRoot(document.createElement("div"));
    await act(async () => root.render(<StartLine shown />));

    vi.advanceTimersByTime(1000);
    const drawn = () => { const count = draw.mock.calls.length; draw.mockClear(); return count; };
    drawn();
    vi.advanceTimersByTime(2000);
    const frames = drawn();
    expect(frames).toBeGreaterThan(105);
    expect(frames).toBeLessThan(130);

    // Into the dark, and out of it again on the next curve.
    vi.advanceTimersByTime((PASS_S - 3) * 1000 + 400);
    drawn();
    const asked = id;
    vi.advanceTimersByTime((REST_S - 0.8) * 1000);
    expect([drawn(), id]).toEqual([0, asked]);
    vi.advanceTimersByTime(1500);
    expect(drawn()).toBeGreaterThan(40);

    await act(async () => root.unmount());
    const after = id;
    vi.advanceTimersByTime(3000);
    expect([drawn(), id]).toEqual([0, after]);
    clearInterval(refresh);
  });
});
