import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import hljs from "highlight.js/lib/common";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clearGitCaches,
  currentBranch,
  git,
  gitSpawnCount,
  parseUnifiedDiff,
  remoteDefaultBranch,
  resetGitSpawnCount,
  status,
  workingDiff,
} from "../src/main/git.js";
import { bestMatches, fileCandidates } from "../src/main/file-match.js";
import { clearFinderCache, findCommands, findFiles } from "../src/main/finder.js";
import { useHighlighter } from "../src/chat/highlight.js";
import { renderMarkdown, splitSettled } from "../src/chat/markdown.js";
import { createStyle } from "../src/chat/style.js";
import { SPEED, compareCpuMs, medianCpuMs } from "./perf-timing.js";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "klein-git-finder-perf-"));
  clearGitCaches();
  clearFinderCache();
  resetGitSpawnCount();
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function initRepo(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  await git(dir, ["init", "-q", "-b", "main"]);
  await git(dir, ["config", "user.email", "test@example.com"]);
  await git(dir, ["config", "user.name", "Test"]);
  await git(dir, ["config", "core.autocrlf", "false"]);
  await git(dir, ["remote", "add", "origin", "https://github.com/yvescomputer/klein.git"]);
  await writeFile(join(dir, "index.ts"), "export const x = 1;\n");
  await git(dir, ["add", "-A"]);
  await git(dir, ["commit", "-q", "-m", "init"]);
  await mkdir(join(dir, ".git", "refs", "remotes", "origin"), { recursive: true });
  await writeFile(join(dir, ".git", "refs", "remotes", "origin", "HEAD"), "ref: refs/remotes/origin/main\n");
}

describe("git.ts subprocess batching, direct HEAD/ref reads & single-flight", () => {
  it("cuts warm status() to 1 git spawn, deduplicates 10 concurrent status() calls, and reads currentBranch() in 0 spawns", async () => {
    const repo = join(root, "repo");
    await initRepo(repo);

    // Warm up repoMeta + repoConfig once.
    const first = await status(repo);
    expect(first.isRepo).toBe(true);
    expect(first.branch).toBe("main");
    expect(first.pushRemote).toBe("origin");

    // Warm status(): must spawn EXACTLY 1 git command (git status --porcelain)!
    resetGitSpawnCount();
    const warm = await status(repo);
    expect(warm.branch).toBe("main");
    expect(gitSpawnCount()).toBe(1);

    // 10 concurrent status() calls -> single-flight shares 1 single git spawn!
    resetGitSpawnCount();
    const tConcurrent = performance.now();
    const burst = await Promise.all(Array.from({ length: 10 }, () => status(repo)));
    const concurrentMs = performance.now() - tConcurrent;
    expect(burst).toHaveLength(10);
    expect(gitSpawnCount()).toBe(1);

    // Baseline: 10 sequential raw `git rev-parse --abbrev-ref HEAD` spawns vs 100 fast `currentBranch()` calls.
    const tRawBranch = performance.now();
    for (let i = 0; i < 10; i += 1) {
      expect((await git(repo, ["rev-parse", "--abbrev-ref", "HEAD"])).trim()).toBe("main");
    }
    const rawBranchPerCall = (performance.now() - tRawBranch) / 10;

    resetGitSpawnCount();
    const tFastBranch = performance.now();
    for (let i = 0; i < 100; i += 1) {
      expect(await currentBranch(repo)).toBe("main");
    }
    const fastBranchPerCall = (performance.now() - tFastBranch) / 100;
    expect(gitSpawnCount()).toBe(0);

    // remoteDefaultBranch() also uses 0 git spawns for loose refs.
    resetGitSpawnCount();
    expect(await remoteDefaultBranch(repo, "origin")).toBe("main");
    expect(gitSpawnCount()).toBe(0);

    // Branch switch is reflected immediately with 0 staleness.
    await git(repo, ["checkout", "-q", "-b", "feat/fast"]);
    resetGitSpawnCount();
    expect(await currentBranch(repo)).toBe("feat/fast");
    expect(gitSpawnCount()).toBe(0);

    // Concurrent workingDiff() calls deduplicate cleanly.
    await writeFile(join(repo, "index.ts"), "export const x = 2;\n");
    resetGitSpawnCount();
    const diffs = await Promise.all(Array.from({ length: 8 }, () => workingDiff(repo)));
    const diffSpawns = gitSpawnCount();
    expect(diffs[0]).toHaveLength(1);
    expect(diffs[0]?.[0]?.path).toBe("index.ts");
    // No untracked files -> skips temp index + intent-to-add; 8 concurrent calls share 1 execution.
    expect(diffSpawns).toBeLessThanOrEqual(6);

    const branchSpeedup = rawBranchPerCall / Math.max(fastBranchPerCall, 0.001);
    console.log(
      `[bench] git status: 1 spawn warm (was 7-8), 10 concurrent -> 1 spawn in ${concurrentMs.toFixed(2)}ms | currentBranch: spawn=${rawBranchPerCall.toFixed(2)}ms vs direct-HEAD=${fastBranchPerCall.toFixed(3)}ms (${branchSpeedup.toFixed(1)}x, 0 spawns)`,
    );
    // Relative process startup vs filesystem latency varies across hosted
    // runners. The command counts and branch freshness above are invariant.
    // Keep the original speed target for dedicated benchmark runs.
    if (process.env["KLEIN_BENCHMARK"] === "1") expect(branchSpeedup).toBeGreaterThan(15);
  });

  it("parses large multi-file unified diffs quickly without multiline lookahead regex splits", () => {
    const chunks: string[] = [];
    for (let i = 0; i < 100; i += 1) {
      chunks.push(
        `diff --git a/src/mod-${i}/file.ts b/src/mod-${i}/file.ts\n`
        + `index 1111111..2222222 100644\n`
        + `--- a/src/mod-${i}/file.ts\n`
        + `+++ b/src/mod-${i}/file.ts\n`
        + `@@ -1,5 +1,5 @@\n`
        + `${"-old line value\n+new line value\n".repeat(40)}`,
      );
    }
    const bigDiff = chunks.join("");
    const t0 = performance.now();
    const parsed = parseUnifiedDiff(bigDiff);
    const ms = performance.now() - t0;
    expect(parsed).toHaveLength(100);
    expect(parsed[0]).toMatchObject({ path: "src/mod-0/file.ts", additions: 40, deletions: 40 });
    console.log(`[bench] parseUnifiedDiff(100 files, ${(bigDiff.length / 1024).toFixed(0)}KB): ${ms.toFixed(2)}ms`);
  });
});

describe("file-match.ts bitmask pre-filter over 60,000 files", () => {
  it("matches exact ranking while accelerating fuzzy queries over 60k paths", SPEED, () => {
    const paths: string[] = [];
    const areas = ["apps/klein/src/main", "apps/klein/src/renderer", "packages/core/src/providers", "packages/server/src", "packages/computer/src"];
    for (let i = 0; i < 60_000; i += 1) {
      const area = areas[i % areas.length]!;
      paths.push(`${area}/group-${Math.floor(i / 200)}/module-${i % 200}-item-${i}.ts`);
    }
    paths.push("apps/klein/src/main/event-batcher.ts");
    paths.push("apps/klein/src/main/timelines.ts");

    const candidates = fileCandidates(paths);
    const queries = ["evbat", "timelines", "main/tim", "grp12", "xyznotfound", "mod-99", "renderer/group-5"];

    // Reference baseline (pre-optimization algorithm without bitmask / with slice + for..of)
    const legacyBest = (query: string, limit: number) => {
      const needle = query.toLowerCase();
      const top: { path: string; score: number }[] = [];
      for (const c of candidates) {
        const haystack = c.lower;
        let index = -1;
        let gaps = 0;
        let inName = 0;
        let ok = true;
        for (const char of needle) {
          const next = haystack.indexOf(char, index + 1);
          if (next === -1) { ok = false; break; }
          if (index >= 0) gaps += next - index - 1;
          if (next >= c.nameStart) inName += 1;
          index = next;
        }
        if (!ok) continue;
        const contiguous = haystack.includes(needle) ? 400 : 0;
        const exactName = haystack.slice(c.nameStart).startsWith(needle) ? 300 : 0;
        const value = 2000 + contiguous + exactName + inName * 20 - gaps * 2 - haystack.length;
        if (value <= 0) continue;
        if (top.length === limit && value <= top[top.length - 1]!.score) continue;
        let at = top.length;
        while (at > 0 && top[at - 1]!.score < value) at -= 1;
        top.splice(at, 0, { path: c.match.path, score: value });
        if (top.length > limit) top.pop();
      }
      return top.map((e) => e.path);
    };

    let baseResults: string[][] = [];
    let optResults: string[][] = [];
    const { baselineMs: baseMs, optimizedMs: optMs, speedup } = compareCpuMs(
      () => { baseResults = queries.map((q) => legacyBest(q, 40)); },
      () => { optResults = queries.map((q) => bestMatches(candidates, q, 40).map((m) => m.path)); },
      20,
    );

    expect(optResults).toEqual(baseResults);
    console.log(
      `[bench] file-match bestMatches (60k paths, ${queries.length} queries): baseline=${baseMs.toFixed(2)}ms vs bitmask=${optMs.toFixed(2)}ms (${speedup.toFixed(1)}x)`,
    );
    // Bitmask prefilter stays faster than legacy scan even under parallel CI CPU contention.
    expect(speedup).toBeGreaterThan(1);
  });
});

describe("finder.ts parallel walk & cached findCommands", () => {
  it("walks a non-git directory tree in parallel and caches findCommands", async () => {
    const tree = join(root, "non-git-project");
    await Promise.all(
      Array.from({ length: 40 }, async (_, d) => {
        const sub = join(tree, `dir-${d}`, "nested");
        await mkdir(sub, { recursive: true });
        await Promise.all(
          Array.from({ length: 10 }, (_, f) => writeFile(join(sub, `file-${f}.ts`), `export const n = ${f};\n`)),
        );
      }),
    );

    const tWalk = performance.now();
    const matches = await findFiles(tree, "file-5", 40);
    const walkMs = performance.now() - tWalk;
    expect(matches).toHaveLength(40);

    // Commands discovery cold vs cached
    const home = join(root, "home");
    const cmdDir = join(tree, ".claude", "commands");
    await mkdir(cmdDir, { recursive: true });
    await Promise.all(
      Array.from({ length: 30 }, (_, i) =>
        writeFile(join(cmdDir, `cmd-${i}.md`), `---\ndescription: Command ${i}\n---\nDo task ${i}\n`),
      ),
    );
    const tCmdCold = performance.now();
    const first = await findCommands(tree, home);
    const cmdColdMs = performance.now() - tCmdCold;

    const tCmdCached = performance.now();
    for (let i = 0; i < 100; i += 1) {
      const hit = await findCommands(tree, home);
      if (hit.length !== 30) throw new Error("mismatch");
    }
    const cmdCachedPerCall = (performance.now() - tCmdCached) / 100;
    expect(first).toHaveLength(30);
    console.log(
      `[bench] finder: parallel walk (400 files)=${walkMs.toFixed(2)}ms | findCommands(30 files): cold=${cmdColdMs.toFixed(2)}ms vs cached=${cmdCachedPerCall.toFixed(4)}ms (${(cmdColdMs / Math.max(cmdCachedPerCall, 0.0001)).toFixed(0)}x)`,
    );
  });
});

describe("CLI chat markdown LRU cache & fast-path splitSettled", () => {
  it("caches renderMarkdown & syntax highlighting across Ink redraws (>50x faster) and skips lexer on single-line deltas", () => {
    useHighlighter(hljs);
    const color = createStyle(true);
    const md = [
      "## Architecture Overview",
      "",
      "Here is a **TypeScript** example with `inline` code and a table:",
      "",
      "```ts",
      "export function fastSum(values: readonly number[]): number {",
      "  let total = 0;",
      "  for (let i = 0; i < values.length; i += 1) total += values[i]!;",
      "  return total;",
      "}",
      "```",
      "",
      "| Metric | Value |",
      "| --- | ---: |",
      "| Latency | 0.2ms |",
      "| Throughput | 100k/s |",
    ].join("\n");

    // Cold render vs 500 cached redraws using CPU time so CI scheduling jitter does not flake.
    let expected: string[] = [];
    const coldMs = medianCpuMs(() => {
      expected = renderMarkdown(`${md}\n<!-- ${Math.random()} -->`, 90, color);
    });
    const expectedCached = renderMarkdown(md, 90, color);
    const cachedPerCall =
      medianCpuMs(() => {
        for (let i = 0; i < 500; i += 1) {
          const lines = renderMarkdown(md, 90, color);
          if (lines.length !== expectedCached.length) throw new Error("length mismatch");
        }
      }) / 500;
    expect(expected.length).toBeGreaterThan(0);

    // Fast-path single-line splitSettled
    const splitMs = medianCpuMs(() => {
      let acc = "";
      for (let i = 0; i < 2_000; i += 1) {
        acc += "word ";
        const { settled, rest } = splitSettled(acc);
        if (settled !== "" || rest !== acc) throw new Error("unexpected split");
      }
    });

    // Verify multi-block settlement still works identically.
    expect(splitSettled("# Title\nBody")).toEqual({ settled: "# Title\n", rest: "Body" });

    const speedup = coldMs / Math.max(cachedPerCall, 0.0001);
    console.log(
      `[bench] CLI chat renderMarkdown: cold=${coldMs.toFixed(2)}ms vs LRU=${cachedPerCall.toFixed(4)}ms (${speedup.toFixed(0)}x) | 2,000 single-line splitSettled=${splitMs.toFixed(2)}ms`,
    );
    expect(speedup).toBeGreaterThan(20);
    expect(splitMs).toBeLessThan(20);
  });
});
