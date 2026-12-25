import { describe, expect, it, vi } from "vitest";
import { startPaneDrag } from "../src/renderer/pane-drag.js";

/** A handle and window without a DOM, with frames that run when told. */
function setup(over: Partial<Parameters<typeof startPaneDrag>[0]> = {}) {
  let captured = true;
  const handle = Object.assign(new EventTarget(), {
    setPointerCapture: () => {
      captured = true;
    },
    hasPointerCapture: () => captured,
    releasePointerCapture: () => {
      captured = false;
    },
  });
  const keys = new EventTarget();
  const body = { dataset: {} as Record<string, string | undefined> };
  const queued = new Map<number, () => void>();
  let next = 0;
  const frames = {
    request: (callback: () => void) => {
      queued.set(++next, callback);
      return next;
    },
    cancel: (frame: number) => void queued.delete(frame),
  };
  const flush = () => {
    const callbacks = [...queued.values()];
    queued.clear();
    for (const callback of callbacks) callback();
  };
  const onResize = vi.fn();
  const onReset = vi.fn();
  const onEnd = vi.fn();
  const end = startPaneDrag({
    handle,
    pointerId: 1,
    startX: 500,
    edge: "left",
    width: 530,
    stored: 900,
    min: 300,
    max: 530,
    keys,
    body,
    frames,
    onResize,
    onReset,
    onEnd,
    ...over,
  });
  const move = (clientX: number) => handle.dispatchEvent(Object.assign(new Event("pointermove"), { clientX }));
  const press = (key: string) => {
    const event = Object.assign(new Event("keydown", { cancelable: true }), { key });
    keys.dispatchEvent(event);
    return event;
  };
  return { handle, body, flush, move, press, end, onResize, onReset, onEnd, captured: () => captured };
}

describe("dragging a pane's edge", () => {
  it("sets the width once a frame, within the bounds", () => {
    const drag = setup();
    drag.move(520);
    drag.move(540);
    expect(drag.onResize).not.toHaveBeenCalled();
    drag.flush();
    expect(drag.onResize).toHaveBeenCalledExactlyOnceWith(490);
    drag.move(0);
    drag.flush();
    expect(drag.onResize).toHaveBeenLastCalledWith(530);
  });

  it("gives Escape the saved width back, not the squeezed one it started from", () => {
    const drag = setup();
    const escape = drag.press("Escape");
    expect(escape.defaultPrevented).toBe(true);
    expect(drag.onResize).toHaveBeenCalledExactlyOnceWith(900);
    expect(drag.onReset).not.toHaveBeenCalled();
    expect(drag.onEnd).toHaveBeenCalledOnce();
    expect(drag.captured()).toBe(false);
    expect(drag.body.dataset["resizing"]).toBeUndefined();
  });

  it("eases the pane back to its width on Escape, for a moment", () => {
    vi.useFakeTimers();
    try {
      const drag = setup();
      expect(drag.body.dataset["easing"]).toBeUndefined();
      drag.press("Escape");
      expect(drag.body.dataset["easing"]).toBe("true");
      vi.advanceTimersByTime(250);
      expect(drag.body.dataset["easing"]).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops a pending width on Escape", () => {
    const drag = setup();
    drag.move(400);
    drag.press("Escape");
    drag.flush();
    expect(drag.onResize.mock.calls).toEqual([[900]]);
  });

  it("puts the default back on Escape when the width was the default", () => {
    const drag = setup({ stored: undefined });
    drag.move(400);
    drag.press("Escape");
    drag.flush();
    expect(drag.onReset).toHaveBeenCalledOnce();
    expect(drag.onResize).not.toHaveBeenCalled();
  });

  it("ignores other keys", () => {
    const drag = setup();
    expect(drag.press("Enter").defaultPrevented).toBe(false);
    expect(drag.onEnd).not.toHaveBeenCalled();
  });

  it("flushes the pending width once when the handle goes mid-drag", () => {
    const drag = setup();
    drag.move(450);
    drag.end();
    expect(drag.onResize).toHaveBeenCalledExactlyOnceWith(530);
    drag.flush();
    drag.handle.dispatchEvent(new Event("lostpointercapture"));
    drag.move(400);
    drag.press("Escape");
    drag.flush();
    expect(drag.onResize).toHaveBeenCalledOnce();
    expect(drag.onEnd).toHaveBeenCalledOnce();
  });

  it("ends when the pointer lets go", () => {
    const drag = setup();
    drag.move(520);
    drag.handle.dispatchEvent(new Event("lostpointercapture"));
    expect(drag.onResize).toHaveBeenCalledExactlyOnceWith(510);
    expect(drag.onEnd).toHaveBeenCalledOnce();
    expect(drag.body.dataset["resizing"]).toBeUndefined();
  });

  it("pins the one-way cursor at a limit, except on Windows", () => {
    expect(setup().body.dataset["resizing"]).toBe("e-resize");
    expect(setup({ platform: "win32" }).body.dataset["resizing"]).toBe("col-resize");
  });
});
