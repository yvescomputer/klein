import { expect, it, vi } from "vitest";
import { RemoteFinder } from "../src/main/remote-finder.js";

it("answers from the folders listed so far when a computer is slow, and from all of them later", async () => {
  vi.useFakeTimers();
  try {
    let release = () => {};
    const slow = new Promise<void>((resolve) => { release = resolve; });
    const list = vi.fn(async (path: string) => {
      if (path === "") return { entries: [{ name: "plan.md", folder: false }, { name: "deep", folder: true }, { name: ".git", folder: true }] };
      await slow;
      return { entries: [{ name: "plan.ts", folder: false }] };
    });
    const finder = new RemoteFinder();
    const first = finder.find("studio", list, "plan");
    await vi.advanceTimersByTimeAsync(2_000);
    expect((await first).map(({ path }) => path)).toEqual(["plan.md"]);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect((await finder.find("studio", list, "plan")).map(({ path }) => path).sort()).toEqual(["deep/plan.ts", "plan.md"]);
    expect(list.mock.calls).toEqual([[""], ["deep"]]);
  } finally {
    vi.useRealTimers();
  }
});

it("asks again after the folder couldn't be listed", async () => {
  const list = vi.fn(async (_path: string) => ({ entries: [{ name: "a.ts", folder: false }] }));
  list.mockRejectedValueOnce(new Error("offline"));
  const finder = new RemoteFinder();
  await expect(finder.find("studio", list, "")).rejects.toThrow("offline");
  expect(await finder.find("studio", list, "")).toHaveLength(1);
});
