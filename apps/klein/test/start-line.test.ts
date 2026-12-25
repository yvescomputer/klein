import { describe, expect, it } from "vitest";
import { PASS_S, poseAt, REST_S, travel } from "../src/renderer/ui/start-line-draw.js";

const cycle = PASS_S + REST_S;

describe("the line behind a new chat", () => {
  it("runs from one side to the other, slowest in the middle", () => {
    expect(travel(0)).toBe(-1);
    expect(travel(1)).toBe(1);
    const step = (u: number) => travel(u + 0.05) - travel(u);
    for (let u = 0; u < 0.45; u += 0.05) expect(step(u + 0.05)).toBeLessThan(step(u));
    expect(step(0)).toBeGreaterThan(3 * step(0.475));
  });

  it("starts and ends each crossing dark, and rests between two", () => {
    for (let pass = 0; pass < 5; pass += 1) {
      expect(poseAt(pass * cycle).level).toBe(0);
      expect(poseAt(pass * cycle + PASS_S / 2).level).toBe(1);
      expect(poseAt(pass * cycle + PASS_S + REST_S / 2).level).toBe(0);
    }
  });

  it("takes another curve, the other way, each time", () => {
    const poses = [0, 1, 2, 3].map((pass) => poseAt(pass * cycle + PASS_S / 2));
    expect(new Set(poses.map((pose) => `${pose.offset} ${pose.bend}`)).size).toBe(4);
    expect(poses.map((pose) => pose.way)).toEqual([1, -1, 1, -1]);
  });

  it("never jumps while it can be seen", () => {
    for (let t = 0; t < 4 * cycle; t += 1 / 60) {
      const a = poseAt(t), b = poseAt(t + 1 / 60);
      if (a.level === 0 || b.level === 0) continue;
      for (const key of ["angle", "offset", "bend", "head", "swell"] as const) expect(Math.abs(a[key] - b[key])).toBeLessThan(0.01);
    }
  });
});
