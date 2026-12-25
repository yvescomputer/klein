import { describe, expect, it } from "vitest";
import { Backoff } from "../src/main/backoff.js";

describe("Backoff", () => {
  it("doubles from the base up to the ceiling", () => {
    const backoff = new Backoff({ baseMs: 1000, maxMs: 8000, random: () => 0.999999 });
    const delays = Array.from({ length: 6 }, () => backoff.next());
    expect(delays).toEqual([1000, 2000, 4000, 8000, 8000, 8000]);
    expect(backoff.attempt).toBe(6);
  });

  it("jitters into the upper half of each step", () => {
    const low = new Backoff({ baseMs: 1000, maxMs: 30_000, random: () => 0 });
    expect([low.next(), low.next(), low.next()]).toEqual([500, 1000, 2000]);
  });

  it("starts over after reset", () => {
    const backoff = new Backoff({ baseMs: 100, maxMs: 1000, random: () => 0.999999 });
    backoff.next();
    backoff.next();
    backoff.reset();
    expect(backoff.attempt).toBe(0);
    expect(backoff.next()).toBe(100);
  });

  it("never overflows on long outages", () => {
    const backoff = new Backoff({ baseMs: 1000, maxMs: 30_000, random: () => 0.999999 });
    for (let i = 0; i < 2000; i += 1) backoff.next();
    expect(backoff.next()).toBe(30_000);
  });
});
