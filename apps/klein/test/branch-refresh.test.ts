import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { clearGitCaches, currentBranch, git, gitSpawnCount, resetGitSpawnCount } from "../src/main/git.js";

let root: string;
let now: number;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "klein-branches-")));
  now = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => now);
  clearGitCaches();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { force: true, recursive: true });
});

async function init(dir: string) {
  await git(dir, ["init", "-q", "-b", "main"]);
  await git(dir, ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "start", "--allow-empty"]);
}

it.runIf(process.env.KLEIN_BENCHMARK)("refreshes sidebar branches each minute", async () => {
  const dirs = Array.from({ length: 24 }, (_, i) => join(root, String(i)));
  for (const [i, dir] of dirs.entries()) {
    await mkdir(dir);
    if (i < 16) await init(dir);
  }
  await Promise.all(dirs.map(currentBranch));
  for (let i = 0; i < 3; i++) {
    now += 60_000;
    resetGitSpawnCount();
    const cpu = process.cpuUsage();
    const start = performance.now();
    const branches = await Promise.all(dirs.map(currentBranch));
    const usage = process.cpuUsage(cpu);
    console.log("git spawns", gitSpawnCount(), "ms", performance.now() - start, "parent CPU ms", (usage.user + usage.system) / 1000);
    expect(branches.filter(Boolean)).toEqual(Array(16).fill("main"));
  }
}, 20_000);

it("refreshes the branch after the metadata expires and notices a removed checkout", async () => {
  await init(root);
  expect(await currentBranch(root)).toBe("main");
  await git(root, ["checkout", "-qb", "feature/new"]);
  now += 60_000;
  resetGitSpawnCount();
  expect(await currentBranch(root)).toBe("feature/new");
  expect(gitSpawnCount()).toBe(0);
  await rm(join(root, ".git"), { recursive: true });
  expect(await currentBranch(root)).toBeUndefined();
});

it("checks plain folders only once per refresh and notices git init immediately", async () => {
  resetGitSpawnCount();
  expect(await currentBranch(root)).toBeUndefined();
  expect(gitSpawnCount()).toBe(1);
  await init(root);
  expect(await currentBranch(root)).toBe("main");
  expect(await currentBranch(join(root, ".git"))).toBe("main");
});

it("rediscovers a nested repository after the metadata expires", async () => {
  await init(root);
  const child = join(root, "child");
  await mkdir(child);
  expect(await currentBranch(child)).toBe("main");
  await init(child);
  await git(child, ["checkout", "-qb", "inner"]);
  now += 60_000;
  expect(await currentBranch(child)).toBe("inner");
});
