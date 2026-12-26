import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, realpath, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { git, status, workingDiff } from "../src/main/git.js";
import { cannotPair, onlyBinary, sparing } from "../src/main/untracked.js";
import { RandomRepo } from "./git-walk.js";

const usual = { ...sparing };
afterEach(() => { Object.assign(sparing, usual); });

/** What git says when it is made to read every file, as it did before any of this. */
async function readingAll<T>(work: () => Promise<T>): Promise<T> {
  Object.assign(sparing, { worthBytes: Infinity });
  try {
    return await work();
  } finally {
    Object.assign(sparing, usual, { worthBytes: 0 });
  }
}

const orError = <T>(work: Promise<T>) => work.catch((error: unknown) => `failed: ${String(error)}`);

/**
 * `KLEIN_GIT_WALK=<first seed>:<seeds>:<steps>` for a longer walk by hand;
 * a failure names the seed and the steps that led to it.
 */
const [firstSeed = 1, seeds = process.platform === "win32" ? 1 : 3, steps = process.platform === "win32" ? 12 : 30] = (process.env["KLEIN_GIT_WALK"] ?? "").split(":").filter(Boolean).map(Number);

describe("sparing git untracked files", () => {
  it("answers as git does when it reads them all, whatever happens to the folder", async () => {
    for (let seed = firstSeed; seed < firstSeed + seeds; seed += 1) {
      const repo = await RandomRepo.create(seed);
      const taken: string[] = [];
      try {
        for (let step = 0; step < steps; step += 1) {
          taken.push(await repo.step());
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
  const bin = await mkdtemp(join(tmpdir(), "klein-broken-git-"));
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  await writeFile(join(bin, "git"), `#!/bin/sh\ncase " $* " in *" ${command} "*) echo "$*" >> "${bin}/refused"; exit 1;; esac\nexec "${real}" "$@"\n`);
  await chmod(join(bin, "git"), 0o755);
  return bin;
}

describe("which untracked files a rename can't involve", () => {
  let dir: string;
  beforeEach(async () => {
    Object.assign(sparing, { worthBytes: 0 });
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
    if (process.platform === "win32" || process.getuid?.() === 0) return;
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
  const film = "\0".repeat(50_000);

  it("lists a new binary file without reading it, or writing anything into the repository", async () => {
    await committed({ "a.txt": lines(0, 10) });
    await files({ "film.mp4": film, "dir/b.mp4": `text first ${film}`, "note.txt": "hello\n", "a.txt": lines(0, 11) });
    expect([...(await onlyBinary(dir, ["film.mp4", "dir/b.mp4", "note.txt"])).keys()]).toEqual(["film.mp4", "dir/b.mp4"]);
    const state = async () => [await git(dir, ["count-objects", "-v"]), await readFile(join(dir, ".git/index")), (await readdir(tmpdir())).filter((name) => /^klein-(index|objects)-/.test(name) )];
    const changes = await diff();
    const before = await state();
    await workingDiff(dir);
    expect(await state()).toEqual(before);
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
    if (process.platform === "win32") return;
    await committed({ "a.txt": "a\n" });
    await files({ "film.mp4": film });
    const bin = await brokenGit("update-index");
    const path = process.env["PATH"]!;
    process.env["PATH"] = `${bin}:${path}`;
    try {
      expect(await workingDiff(dir)).toMatchObject([{ path: "film.mp4", status: "added", binary: true }]);
      expect(await readFile(join(bin, "refused"), "utf8")).toContain("update-index");
    } finally {
      process.env["PATH"] = path;
      await rm(bin, { recursive: true, force: true });
    }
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
