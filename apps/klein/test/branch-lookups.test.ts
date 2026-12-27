import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BranchLookups, type Branches } from "../src/renderer/branch-lookups.js";
import type { BranchInfo, DirTarget } from "../src/shared/ipc.js";

const info = (branch: string, pr: BranchInfo["pr"] = "none"): BranchInfo => ({ branch, pr });

describe("BranchLookups", () => {
  let seen: string[];
  let waiting: { key: string; answer: (info: BranchInfo | null) => Promise<void>; fail: () => Promise<void> }[];
  let asked: string[];
  let published: Branches[];
  let lookups: BranchLookups;

  beforeEach(() => {
    vi.useFakeTimers({ now: 1_000_000 });
    seen = [];
    waiting = [];
    asked = [];
    published = [];
    lookups = new BranchLookups({
      ask: (target: DirTarget) => new Promise((resolve, reject) => {
        const key = target.projectId;
        asked.push(key);
        const settle = async (run: () => void) => {
          waiting = waiting.filter((entry) => entry !== own);
          run();
          await vi.advanceTimersByTimeAsync(0);
        };
        const own = { key, answer: (value: BranchInfo | null) => settle(() => resolve(value)), fail: () => settle(() => reject(new Error("gone"))) };
        waiting.push(own);
      }),
      target: (key) => (key === "unknown" ? undefined : { projectId: key }),
      seen: () => seen,
      publish: (branches) => published.push(branches),
    });
  });
  afterEach(() => {
    lookups.dispose();
    vi.useRealTimers();
  });

  const answer = (key: string, value: BranchInfo | null = info("main")) => waiting.find((entry) => entry.key === key)!.answer(value);
  async function answerAll(value: BranchInfo | null = info("main")) {
    while (waiting[0]) await waiting[0].answer(value);
  }
  const take = () => asked.splice(0);

  it("asks about what is in sight, four at a time", async () => {
    seen = ["a", "b", "c", "d", "e", "f", "unknown"];
    lookups.start();
    expect(take()).toEqual(["a", "b", "c", "d"]);
    await answer("b");
    expect(take()).toEqual(["e"]);
    await answerAll();
    expect(take()).toEqual(["f"]);
  });

  it("draws the answers together, and not at all when nothing changed", async () => {
    seen = ["a", "b", "c", "d", "e", "f"];
    lookups.start();
    await answerAll();
    expect(published).toHaveLength(1);
    expect(published[0]!.size).toBe(6);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asked).toHaveLength(6 + 4);
    await answerAll();
    expect(asked).toHaveLength(12);
    expect(published).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(60_000);
    await answer("a", info("main", "merged"));
    await answerAll();
    expect(published).toHaveLength(2);
    expect(published[1]!.get("a")).toEqual(info("main", "merged"));
  });

  it("doesn't hold an answer back for a slow one", async () => {
    seen = ["a", "slow"];
    lookups.start();
    await answer("a");
    expect(published).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(500);
    expect(published).toHaveLength(1);
    await answer("slow");
    expect(published).toHaveLength(2);
  });

  it("asks again each minute, but only about what is still in sight", async () => {
    seen = ["a", "b"];
    lookups.start();
    await answerAll();
    take();
    seen = ["b"];
    lookups.seenChanged();
    await vi.advanceTimersByTimeAsync(59_000);
    expect(take()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(take()).toEqual(["b"]);
    await answerAll();
    // Back in sight, with an answer older than a minute.
    seen = ["a", "b"];
    lookups.seenChanged();
    await vi.advanceTimersByTimeAsync(150);
    expect(take()).toEqual(["a"]);
  });

  it("asks for rows that come into sight even while the list keeps moving", async () => {
    lookups.start();
    seen = ["a"];
    for (let i = 0; i < 5; i++) {
      lookups.seenChanged();
      await vi.advanceTimersByTimeAsync(50);
    }
    expect(take()).toEqual(["a"]);
  });

  it("asks at once when something happened, in sight or not, though four are out", async () => {
    seen = ["a", "b", "c", "d", "e"];
    lookups.start();
    take();
    lookups.askNow("turned");
    expect(take()).toEqual(["turned"]);
    // Asked about already, but that answer may be from before it happened.
    lookups.askNow("a");
    lookups.askNow("a");
    expect(take()).toEqual([]);
    await answer("a");
    expect(take()).toEqual(["a"]);
  });

  it("starts eight at most when many turns end together", async () => {
    lookups.start();
    for (let i = 0; i < 12; i++) lookups.askNow(`t${i}`);
    expect(take()).toHaveLength(8);
    await answerAll();
    expect(take()).toEqual(["t8", "t9", "t10", "t11"]);
  });

  it("repeats nothing it just asked when the window is focused again", async () => {
    seen = ["a"];
    lookups.start();
    await answerAll();
    take();
    await vi.advanceTimersByTimeAsync(3_000);
    lookups.refresh();
    lookups.refresh();
    expect(take()).toEqual([]);
    // Late, not never: a branch may have been switched in between.
    await vi.advanceTimersByTimeAsync(7_000);
    expect(take()).toEqual(["a"]);
    await answerAll();
    await vi.advanceTimersByTimeAsync(30_000);
    lookups.refresh();
    expect(take()).toEqual(["a"]);
  });

  it("asks nothing while stopped, and catches up after", async () => {
    seen = ["a"];
    lookups.start();
    lookups.stop();
    await answer("a", info("main", "open"));
    expect(published).toHaveLength(1);
    take();
    lookups.askNow("a");
    lookups.refresh();
    lookups.seenChanged();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(take()).toEqual([]);
    lookups.start();
    expect(take()).toEqual(["a"]);
  });

  it("keeps the last answer when a lookup fails, and tries again in a minute", async () => {
    seen = ["a"];
    lookups.start();
    await answer("a", info("main", "open"));
    await vi.advanceTimersByTimeAsync(60_000);
    await waiting[0]!.fail();
    expect(published).toHaveLength(1);
    take();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(take()).toEqual(["a"]);
  });

  it("doesn't let lookups that never answer stop the rest", async () => {
    seen = ["s1", "s2", "s3", "s4", "a"];
    lookups.start();
    expect(take()).toEqual(["s1", "s2", "s3", "s4"]);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(take()).toEqual(["a"]);
    await answer("a");
    expect(published).toHaveLength(1);
    // Those aren't started a second time on top.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(take()).toEqual(["a"]);
  });

  it("publishes nothing once disposed", async () => {
    seen = ["a"];
    lookups.start();
    lookups.dispose();
    await answerAll();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(published).toHaveLength(0);
    expect(asked).toEqual(["a"]);
  });
});
