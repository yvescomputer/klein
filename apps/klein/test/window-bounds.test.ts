import { describe, expect, it } from "vitest";
import { restoreBounds } from "../src/main/window-bounds.js";

const laptop = { x: 0, y: 0, width: 1440, height: 900 };
const external = { x: 1440, y: 0, width: 2560, height: 1440 };
const fallback = { width: 1180, height: 820 };

describe("restoreBounds", () => {
  it("uses the default size when nothing was saved", () => {
    expect(restoreBounds(undefined, [laptop], fallback)).toEqual({ width: 1180, height: 820 });
  });

  it("keeps a saved spot on a display that is still connected", () => {
    const saved = { x: 1600, y: 100, width: 1400, height: 1000 };
    expect(restoreBounds(saved, [laptop, external], fallback)).toEqual(saved);
  });

  it("drops the spot when its display is gone, keeping the size", () => {
    const saved = { x: 1600, y: 100, width: 1400, height: 1000 };
    expect(restoreBounds(saved, [laptop], fallback)).toEqual({ width: 1400, height: 1000 });
  });

  it("drops a spot that leaves only a sliver of the window on screen", () => {
    const saved = { x: 1400, y: 100, width: 1000, height: 700 };
    expect(restoreBounds(saved, [laptop], fallback)).toEqual({ width: 1000, height: 700 });
  });

  it("never opens larger than the display it lands on", () => {
    const saved = { x: 20, y: 20, width: 2400, height: 1400 };
    expect(restoreBounds(saved, [laptop, external], fallback)).toEqual({ x: 20, y: 20, width: 1440, height: 900 });
  });
});
