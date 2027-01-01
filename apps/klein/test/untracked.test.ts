import { execFileSync } from "node:child_process";
import { statfsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, realpath, copyFile, readdir, readFile, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Checkpoints, git, gitSpawnCount, resetGitSpawnCount, status, workingDiff } from "../src/main/git.js";
import { cannotPair, onlyBinary, recall, sparing } from "../src/main/untracked.js";
import { RandomRepo } from "./git-walk.js";

const windows = process.platform === "win32";
const usual = { ...sparing };
/** Files of any size and nearly any age, on whatever the temporary folder is on. */
const eager = { worthBytes: 0, quickMs: 0, settledMs: 10, fileSystems: new Set([statfsSync(tmpdir()).type]) };
afterEach(() => {
  Object.assign(sparing, usual);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** What git says when it is made to read every file, as it did before any of this. */
async function readingAll<T>(work: () => Promise<T>): Promise<T> {
  Object.assign(sparing, { worthBytes: Infinity });
  try {
    return await work();
  } finally {
    Object.assign(sparing, usual, eager);
  }
}

/** The folder as a tree, by the three git commands that always read it all. */
async function plainTree(dir: string): Promise<string> {
  const env = { GIT_INDEX_FILE: join(await mkdtemp(join(tmpdir(), "klein-plain-")), "index") };
  try {
    const index = join(dir, ".git/index");
    await copyFile(index, env.GIT_INDEX_FILE);
    const { atime, mtime } = await stat(index);
    await utimes(env.GIT_INDEX_FILE, atime, mtime);
    await git(dir, ["add", "-A", "--", "."], { env });
    return (await git(dir, ["write-tree"], { env })).trim();
  } finally {
    await rm(dirname(env.GIT_INDEX_FILE), { recursive: true, force: true });
  }
}
const snapshot = async (dir: string) => (await Checkpoints.open(dir, "chat"))!.snapshot("now");

const orError = <T>(work: Promise<T>) => work.catch((error: unknown) => `failed: ${String(error)}`);

/**
 * `KLEIN_GIT_WALK=<first seed>:<seeds>:<steps>` for a longer walk by hand;
 * a failure names the seed and the steps that led to it.
 */
const [firstSeed = 1, seeds = windows ? 1 : 3, steps = windows ? 12 : 20] = (process.env["KLEIN_GIT_WALK"] ?? "").split(":").filter(Boolean).map(Number);

describe("sparing git untracked files", () => {
  it("answers as git does when it reads them all, whatever happens to the folder", async () => {
    for (let seed = firstSeed; seed < firstSeed + seeds; seed += 1) {
      const repo = await RandomRepo.create(seed);
      const taken: string[] = [];
      try {
        for (let step = 0; step < steps; step += 1) {
          taken.push(await repo.step());
          // Ours first: what git reads here it would otherwise have stored already.
          const tree = await orError(snapshot(repo.dir));
          expect(tree, `seed ${seed}: ${taken.slice(-12).join(", ")}`).toBe(await orError(plainTree(repo.dir)));
          const look = async () => ({ status: await orError(status(repo.dir)), diff: await orError(workingDiff(repo.dir)) });
          const expected = await readingAll(look);
          const got = await look();
          expect(got, `seed ${seed}: ${taken.slice(-12).join(", ")}`).toEqual(expected);
        }
      } finally {
        await repo.remove();
      }
    }
  }, 60_000 + seeds * steps * 1000);
});

/** A folder to put first on PATH, with a git that refuses `command` and notes that it did. */
async function brokenGit(command: string): Promise<string> {
  const bin = join(dir, ".git/bin");
  await mkdir(bin, { recursive: true });
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  await writeFile(join(bin, "git"), `#!/bin/sh\ncase " $* " in *" ${command} "*) echo "$*" >> "${bin}/refused"; exit 1;; esac\nexec "${real}" "$@"\n`);
  await chmod(join(bin, "git"), 0o755);
  return bin;
}

let dir: string;
beforeEach(async () => {
  Object.assign(sparing, eager);
  dir = await realpath(await mkdtemp(join(tmpdir(), "klein-untracked-")));
  await git(dir, ["init", "-q", "-b", "main"]);
  await git(dir, ["config", "user.email", "test@example.com"]);
  await git(dir, ["config", "user.name", "Test"]);
  await git(dir, ["config", "core.autocrlf", "false"]);
  await git(dir, ["config", "core.ignorecase", "false"]);
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const lines = (from: number, to: number, end = "\n") => Array.from({ length: to - from }, (_, i) => `line ${from + i}${end}`).join("");
async function files(contents: Record<string, string>): Promise<void> {
  for (const [name, content] of Object.entries(contents)) {
    await mkdir(dirname(join(dir, name)), { recursive: true });
    await writeFile(join(dir, name), content);
  }
}
async function committed(contents: Record<string, string>): Promise<void> {
  await files(contents);
  await git(dir, ["add", "-A"]);
  await git(dir, ["commit", "-q", "-m", "start"]);
}
const film = "\0".repeat(50_000);

describe("which untracked files a rename can't involve", () => {
  /** The renames status finds, after checking that git finds the same when it reads every file. */
  async function renames(): Promise<string[]> {
    const all = await readingAll(() => status(dir));
    expect((await status(dir)).files).toEqual(all.files);
    return all.files.flatMap((file) => (file.oldPath === undefined ? [] : [`${file.oldPath} > ${file.path}`]));
  }
  const spared = async (...paths: string[]) => [...(await cannotPair(dir, paths)).keys()];

  it("spares files too big or too small to be a deleted one, and none in a small folder", async () => {
    await committed({ "old.txt": lines(0, 100) });
    await rm(join(dir, "old.txt"));
    await files({ "new.txt": lines(0, 110), "film.mp4": "\0".repeat(50_000), "tiny.txt": "x" });
    expect(await spared("new.txt", "film.mp4", "tiny.txt")).toEqual(["film.mp4", "tiny.txt"]);
    expect(await renames()).toEqual(["old.txt > new.txt"]);
    Object.assign(sparing, usual);
    expect(await spared("new.txt", "film.mp4", "tiny.txt")).toEqual([]);
  });

  it("still counts them, so a name two files share is no hint which was renamed", async () => {
    await committed({ "x/index.ts": lines(0, 100) });
    await rm(join(dir, "x/index.ts"));
    await files({ "p/index.ts": lines(0, 85), "q/index.ts": lines(1000, 3000), "r/best.ts": lines(0, 99) });
    expect(await spared("p/index.ts", "q/index.ts", "r/best.ts")).toEqual(["q/index.ts"]);
    expect(await renames()).toEqual(["x/index.ts > r/best.ts"]);
  });

  it("allows for line endings git would convert", async () => {
    await git(dir, ["config", "core.autocrlf", "input"]);
    await committed({ "old.txt": "x\n".repeat(100) });
    await rm(join(dir, "old.txt"));
    await files({ "new.txt": "x\r\n".repeat(190) });
    expect(await renames()).toEqual(["old.txt > new.txt"]);
  });

  it("leaves a filtered file to git, whatever its size", async () => {
    await git(dir, ["config", "filter.cut.clean", "head -c 100"]);
    await committed({ "old.txt": lines(0, 100).slice(0, 100), ".gitattributes": "*.big filter=cut\n" });
    await rm(join(dir, "old.txt"));
    await files({ "new.big": lines(0, 5000) });
    expect(await renames()).toEqual(["old.txt > new.big"]);
  });

  it("keeps a file that is only no longer tracked, which isn't gone at all", async () => {
    await committed({ "a.txt": lines(0, 100), "b.txt": lines(500, 600) });
    await git(dir, ["rm", "-q", "--cached", "a.txt"]);
    await files({ "a.txt": lines(0, 1000), "c.txt": lines(0, 100) });
    expect(await renames()).toEqual([]);
  });

  it("keeps a file git may fail to open", async () => {
    if (windows || process.getuid?.() === 0) return;
    await committed({ "old.txt": lines(0, 100) });
    await rm(join(dir, "old.txt"));
    await files({ "new.txt": lines(0, 100), "locked.bin": "x".repeat(50_000) });
    await chmod(join(dir, "locked.bin"), 0);
    expect(await spared("new.txt", "locked.bin")).toEqual([]);
    await renames();
  });

  it("still counts them towards the number of comparisons git gives up at", async () => {
    await git(dir, ["config", "diff.renameLimit", "1"]);
    await committed({ "old.txt": lines(0, 100) });
    await rm(join(dir, "old.txt"));
    await files({ "new.txt": lines(0, 90), "film.mp4": "\0".repeat(50_000) });
    expect(await spared("new.txt", "film.mp4")).toEqual(["film.mp4"]);
    expect(await renames()).toEqual([]);
    await rm(join(dir, "film.mp4"));
    expect(await renames()).toEqual(["old.txt > new.txt"]);
  });

  /** The diff of the working tree, after checking that git gives the same when it reads every file. */
  async function diff() {
    const all = await readingAll(() => workingDiff(dir));
    expect(await workingDiff(dir)).toEqual(all);
    return all;
  }
  it("lists a new binary file without reading it, or writing anything into the repository", async () => {
    await committed({ "a.txt": lines(0, 10) });
    await files({ "film.mp4": film, "dir/b.mp4": `text first ${film}`, "note.txt": "hello\n", "a.txt": lines(0, 11) });
    expect([...(await onlyBinary(dir, ["film.mp4", "dir/b.mp4", "note.txt"])).keys()]).toEqual(["film.mp4", "dir/b.mp4"]);
    const changes = await diff();
    const state = async () => [await git(dir, ["count-objects", "-v"]), await readFile(join(dir, ".git/index"))];
    const before = await state();
    const temporary = join(dir, ".git/tmp");
    await mkdir(temporary);
    vi.stubEnv("TMPDIR", temporary);
    await workingDiff(dir);
    vi.unstubAllEnvs();
    expect(await state()).toEqual(before);
    expect(await readdir(temporary)).toEqual([]);
    expect(changes.map((file) => [file.path, file.status, file.additions, file.binary === true])).toEqual([
      ["a.txt", "modified", 1, false], ["dir/b.mp4", "added", 0, true], ["film.mp4", "added", 0, true], ["note.txt", "added", 1, false],
    ]);
  });

  it("lets git show what only it can judge", async () => {
    await git(dir, ["config", "diff.words.textconv", "wc -c <"]);
    await committed({ ".gitattributes": "*.pdf diff=words\n*.log diff\n", "old.mp4": film, "kept.mp4": film });
    await rm(join(dir, "old.mp4"));
    await git(dir, ["rm", "-q", "--cached", "kept.mp4"]);
    const big = film.repeat(3);
    const late = `${"text\n".repeat(1600)}${big}`;
    await files({ "a.pdf": big, "b.log": big, "late.mp4": late, "moved.mp4": film, "kept.mp4": big });
    expect([...(await onlyBinary(dir, ["a.pdf", "b.log", "late.mp4", "moved.mp4", "kept.mp4"])).keys()]).toEqual([]);
    expect((await diff()).map((file) => file.oldPath ?? file.path)).toContain("old.mp4");
  });

  it("cuts long patches short at the same place", async () => {
    await committed({ "a.txt": "a\n" });
    const text = lines(0, 20_000);
    await files(Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`${"deep/".repeat(20)}${i}${i % 2 ? ".mp4" : ".txt"}`, i % 2 ? film : text])));
    const changes = await diff();
    expect(changes.filter((file) => file.truncated).length).toBeGreaterThan(5);
    expect(changes.filter((file) => file.binary).length).toBe(30);
  }, 20_000);

  it("reads everything when a stand-in can't be put in place", async () => {
    if (windows) return;
    await committed({ "a.txt": "a\n" });
    await files({ "film.mp4": film });
    const bin = await brokenGit("update-index");
    vi.stubEnv("PATH", `${bin}:${process.env["PATH"]}`);
    expect(await workingDiff(dir)).toMatchObject([{ path: "film.mp4", status: "added", binary: true }]);
    expect(await readFile(join(bin, "refused"), "utf8")).toContain("update-index");
  });

  it("stands back from anything but an ordinary checkout", async () => {
    await committed({ "old.txt": lines(0, 100), "sub/old.txt": lines(0, 100) });
    await rm(join(dir, "old.txt"));
    await rm(join(dir, "sub/old.txt"));
    await files({ "film.mp4": "\0".repeat(50_000), "sub/film.mp4": "\0".repeat(50_000) });
    const film = () => spared("film.mp4");
    expect(await film()).toEqual(["film.mp4"]);

    expect([...(await cannotPair(join(dir, "sub"), ["film.mp4"])).keys()]).toEqual([]);
    for (const [key, value] of [["core.sparseCheckout", "true"], ["core.splitIndex", "true"], ["core.fsmonitor", "true"], ["core.untrackedCache", "true"], ["remote.origin.promisor", "true"], ["submodule.x.url", "y"]] as const) {
      await git(dir, ["config", key, value]);
      expect(await film(), key).toEqual([]);
      await git(dir, ["config", "--unset", key]);
    }
    await writeFile(join(dir, ".git/MERGE_HEAD"), "");
    expect(await film()).toEqual([]);
    await rm(join(dir, ".git/MERGE_HEAD"));
    await files({ ".gitmodules": "" });
    expect(await film()).toEqual([]);
    await rm(join(dir, ".gitmodules"));
    expect(await film()).toEqual(["film.mp4"]);

    const linked = `${dir}-linked`;
    try {
      await git(dir, ["worktree", "add", "-q", linked]);
      await rm(join(linked, "old.txt"));
      await writeFile(join(linked, "film.mp4"), "\0".repeat(50_000));
      expect([...(await cannotPair(linked, ["film.mp4"])).keys()]).toEqual([]);
    } finally {
      await rm(linked, { recursive: true, force: true });
    }
  });
});

// Only Linux file systems are known to be trustworthy here, so elsewhere every snapshot reads everything.
describe.runIf(process.platform === "linux")("snapshots of untracked files", () => {
  const settle = () => new Promise((done) => setTimeout(done, 40));
  /** The untracked files the next snapshot won't read again. */
  const known = async () => [...((await recall(dir, {}))?.known.keys() ?? [])].sort();
  /** Take a snapshot, which must be what git makes of the folder when it reads everything. */
  async function checked(): Promise<string> {
    const tree = await snapshot(dir);
    expect(tree).toBe(await plainTree(dir));
    // Every object it names is there.
    expect(await git(dir, ["rev-list", "--objects", "--missing=print", tree])).not.toMatch(/^\?/m);
    return tree;
  }

  it("reads only what changed since the last one", async () => {
    await committed({ "a.txt": "a\n" });
    await files({ "one.mp4": film, "two.mp4": `${film}2`, "dir/three.mp4": `${film}3` });
    const then = new Date("2026-01-02T03:04:05Z");
    await utimes(join(dir, "one.mp4"), then, then);
    await settle();
    expect(await known()).toEqual([]);
    const index = await readFile(join(dir, ".git/index"));
    const first = await checked();
    expect(await known()).toEqual(["dir/three.mp4", "one.mp4", "two.mp4"]);
    expect(await checked()).toBe(first);

    // Same size, same time, another content.
    await files({ "one.mp4": `${film.slice(1)}x`, "four.mp4": `${film}4` });
    await utimes(join(dir, "one.mp4"), then, then);
    await rm(join(dir, "dir/three.mp4"));
    await chmod(join(dir, "two.mp4"), 0o755);
    expect(await known()).toEqual([]);
    const second = await checked();
    expect(second).not.toBe(first);
    expect(await readFile(join(dir, ".git/index"))).toEqual(index);

    // What it says is what Undo brings back.
    const checkpoints = (await Checkpoints.open(dir, "chat"))!;
    await checkpoints.restore(first, ["one.mp4", "dir/three.mp4", "four.mp4"]);
    expect(await readFile(join(dir, "one.mp4"), "utf8")).toBe(film);
    expect(await readFile(join(dir, "dir/three.mp4"), "utf8")).toBe(`${film}3`);
    expect(await readdir(dir)).not.toContain("four.mp4");
    expect(await snapshot(dir)).not.toBe(second);
  });

  it("notices objects that git has pruned", async () => {
    await committed({ "a.txt": "a\n" });
    await files({ "one.mp4": film, "dir/two.mp4": `${film}2` });
    await settle();
    const tree = await checked();
    expect(await known()).toHaveLength(2);
    await Checkpoints.drop(dir, "chat");
    await git(dir, ["gc", "--quiet", "--prune=now"]);
    await expect(git(dir, ["cat-file", "-e", tree])).rejects.toThrow();
    expect(await checked()).toBe(tree);
    expect(await checked()).toBe(tree);

    // One object alone, its tree still there.
    const id = (await git(dir, ["rev-parse", `${tree}:dir/two.mp4`])).trim();
    await rm(join(dir, ".git/objects", id.slice(0, 2), id.slice(2)), { force: true });
    expect(await known()).toHaveLength(2);
    expect(await checked()).toBe(tree);

    // Another repository in the same place.
    await rm(join(dir, ".git"), { recursive: true });
    await git(dir, ["init", "-q"]);
    await git(dir, ["config", "core.autocrlf", "false"]);
    await git(dir, ["add", "a.txt"]);
    expect(await checked()).toBe(tree);
  });

  it("follows ignore rules, staging and untracking", async () => {
    await committed({ "a.txt": "a\n", "kept.mp4": film });
    await files({ "one.mp4": `${film}1`, "two.mp4": `${film}2` });
    await settle();
    await checked();
    for (const change of [
      () => files({ ".gitignore": "one.mp4\n" }),
      () => git(dir, ["add", "-f", "one.mp4"]),
      () => git(dir, ["rm", "-q", "--cached", "one.mp4"]),
      () => files({ ".gitignore": "" }),
      () => writeFile(join(dir, ".git/info/exclude"), "two.mp4\n"),
      () => git(dir, ["rm", "-q", "--cached", "kept.mp4"]),
      () => git(dir, ["config", "core.excludesFile", join(dir, "mine")]),
      () => files({ mine: "one.mp4\nkept.mp4\n" }),
      () => files({ mine: "" }),
      () => git(dir, ["add", "-A"]),
      () => git(dir, ["update-index", "--assume-unchanged", "a.txt"]),
      () => files({ "a.txt": "not looked at\n", "three.mp4": film }),
      () => git(dir, ["update-index", "--skip-worktree", "kept.mp4"]),
      () => rm(join(dir, "kept.mp4")),
    ]) {
      await change();
      await settle();
      await checked();
      await checked();
    }
    // Thirty snapshots, each in several git processes: over the default 5s on a busy runner.
  }, 20_000);

  it("reads again what git would now store differently", async () => {
    await committed({ "a.txt": "a\n" });
    await files({ "notes.big": "one\r\ntwo\r\n".repeat(100) });
    await settle();
    const crlf = await checked();
    expect(await known()).toEqual(["notes.big"]);
    await git(dir, ["config", "core.autocrlf", "input"]);
    expect(await known()).toEqual([]);
    const lf = await checked();
    expect(lf).not.toBe(crlf);
    await git(dir, ["config", "core.autocrlf", "false"]);
    expect(await checked()).toBe(crlf);
    await writeFile(join(dir, ".git/info/attributes"), "*.big text\n");
    expect(await known()).toEqual([]);
    expect(await checked()).toBe(lf);
    expect(await known()).toEqual(["notes.big"]);
    // What a filter program makes of a file is its own business, every time.
    await git(dir, ["config", "filter.cut.clean", "head -c 10"]);
    await writeFile(join(dir, ".git/info/attributes"), "*.big filter=cut\n");
    await checked();
    expect(await known()).toEqual([]);
    await git(dir, ["config", "filter.cut.clean", "head -c 20"]);
    await checked();
  });

  it("puts files where folders were, and folders where files were", async () => {
    await committed({ "a": "a\n", "b/c": "c\n" });
    await rm(join(dir, "a"));
    await rm(join(dir, "b"), { recursive: true });
    await files({ "a/film.mp4": film, "b": `${film}b` });
    await settle();
    await checked();
    expect(await known()).toEqual(["a/film.mp4", "b"]);
    await checked();
    await rm(join(dir, "a"), { recursive: true });
    await symlink("b", join(dir, "a"));
    await checked();
  });

  it("keeps several at once apart", async () => {
    await committed({ "a.txt": "a\n" });
    await files({ "one.mp4": film, "two.mp4": `${film}2` });
    await settle();
    const trees = await Promise.all(Array.from({ length: 6 }, () => snapshot(dir)));
    expect(new Set(trees)).toEqual(new Set([await plainTree(dir)]));
    for (let round = 0; round < 5; round += 1) {
      const running = Array.from({ length: 3 }, () => snapshot(dir));
      await files({ "one.mp4": `${film}${round}` });
      await Promise.all(running);
      await checked();
    }
  });

  it("starts over when git fails with what it remembers, and says so when git fails anyway", async () => {
    await committed({ "a.txt": "a\n" });
    await files({ "one.mp4": film });
    await settle();
    const tree = await checked();
    vi.stubEnv("PATH", `${await brokenGit("update-index")}:${process.env["PATH"]}`);
    expect(await snapshot(dir)).toBe(tree);
    vi.unstubAllEnvs();
    expect(await known()).toEqual([]);
    vi.stubEnv("PATH", `${await brokenGit("write-tree")}:${process.env["PATH"]}`);
    await expect(snapshot(dir)).rejects.toThrow("write-tree");
    vi.unstubAllEnvs();
  });

  it("trusts neither a recent change, nor an old memory, nor a file system it doesn't know", async () => {
    await committed({ "a.txt": "a\n" });
    await files({ "one.mp4": film });
    await settle();
    await checked();
    expect(await known()).toEqual(["one.mp4"]);
    Object.assign(sparing, { settledMs: usual.settledMs });
    expect(await known()).toEqual([]);
    Object.assign(sparing, eager);

    const now = Date.now();
    const clock = vi.spyOn(Date, "now");
    // A clock set back makes every change look recent.
    clock.mockReturnValue(now - 3_600_000);
    expect(await known()).toEqual([]);
    clock.mockReturnValue(now + 6 * 86_400_000);
    expect(await known()).toEqual(["one.mp4"]);
    // Git keeps an object nothing refers to for two weeks.
    clock.mockReturnValue(now + 8 * 86_400_000);
    expect(await known()).toEqual([]);
    clock.mockRestore();

    Object.assign(sparing, { fileSystems: new Set() });
    expect(await recall(dir, {})).toBeUndefined();
    expect(usual.fileSystems.has(0x01021994), "tmpfs").toBe(false);
  });

  it("leaves small folders and unusual checkouts to git", async () => {
    await committed({ "a.txt": "a\n", "sub/b.txt": "b\n" });
    await files({ "one.mp4": film, "sub/two.mp4": film });
    await settle();
    await checked();
    expect(await recall(dir, {})).toBeDefined();
    expect(await recall(join(dir, "sub"), {})).toBeUndefined();
    await writeFile(join(dir, ".git/MERGE_HEAD"), "");
    expect(await recall(dir, {})).toBeUndefined();
    await checked();
    await rm(join(dir, ".git/MERGE_HEAD"));
    Object.assign(sparing, { worthBytes: usual.worthBytes });
    expect(await recall(dir, {})).toBeUndefined();
  });

  it("costs a folder git is quick with nothing, until git is slow there", async () => {
    await committed({ "a.txt": "a\n" });
    await files({ "note.txt": "note\n" });
    await settle();
    const commands = async () => {
      resetGitSpawnCount();
      const tree = await snapshot(dir);
      const count = gitSpawnCount();
      expect(tree).toBe(await plainTree(dir));
      return count;
    };
    Object.assign(sparing, { worthBytes: usual.worthBytes, quickMs: Infinity });
    const first = await commands();
    await files({ "note.txt": "another note\n" });
    const second = await commands();
    expect(second).toBeLessThan(first);

    // From here on every read counts as slow, and as worth remembering.
    Object.assign(sparing, eager);
    await settle();
    await commands();
    await commands();
    expect(await known()).toEqual(["note.txt"]);
  });
});
