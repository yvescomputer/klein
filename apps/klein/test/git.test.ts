import { mkdtemp, mkdir, readFile, rename, rm, utimes, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  addWorktree,
  Checkpoints,
  commit,
  discard,
  existingPr,
  git,
  gitErrorMessage,
  clipPatch,
  mergePreview,
  mergeTreeReadable,
  mergeWorktree,
  parseMergeLog,
  parseMergeTree,
  outsideGaps,
  parseDiffListing,
  parseUnifiedDiff,
  prInfo,
  push,
  remoteDefaultBranch,
  removeWorktree,
  reportedFiles,
  stage,
  status,
  workingDiff,
  worktreeDirty,
} from "../src/main/git.js";

let dir: string;

async function repo(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "klein-git-"));
  await git(root, ["init", "-q", "-b", "main"]);
  await git(root, ["config", "user.email", "test@example.com"]);
  await git(root, ["config", "user.name", "Test"]);
  // Windows runners default to core.autocrlf=true, which would hand back
  // CRLF from every checkout these tests compare byte for byte.
  await git(root, ["config", "core.autocrlf", "false"]);
  await writeFile(join(root, "a.txt"), "one\ntwo\n");
  await writeFile(join(root, ".gitignore"), "ignored/\n");
  await git(root, ["add", "-A"]);
  await git(root, ["commit", "-q", "-m", "init"]);
  return root;
}

beforeEach(async () => {
  dir = await repo();
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("Checkpoints", () => {
  it("diffs a turn exactly, including new and deleted files", async () => {
    const checkpoints = (await Checkpoints.open(dir, "chat-1"))!;
    const before = await checkpoints.snapshot("before");
    await writeFile(join(dir, "a.txt"), "one\nTWO\nthree\n");
    await writeFile(join(dir, "new.txt"), "fresh\n");
    await rm(join(dir, ".gitignore"));
    const after = await checkpoints.snapshot("after");
    const files = await checkpoints.diff(before, after);
    const byPath = Object.fromEntries(files.map((file) => [file.path, file]));
    expect(byPath["a.txt"]).toMatchObject({ status: "modified", additions: 2, deletions: 1 });
    expect(byPath["new.txt"]).toMatchObject({ status: "added", additions: 1, deletions: 0 });
    expect(byPath[".gitignore"]).toMatchObject({ status: "deleted" });
    expect(byPath["a.txt"]?.patch).toContain("+TWO");
  });

  it("leaves the user's staged changes alone", async () => {
    await writeFile(join(dir, "a.txt"), "staged\n");
    await git(dir, ["add", "a.txt"]);
    await writeFile(join(dir, "loose.txt"), "x");
    const checkpoints = (await Checkpoints.open(dir, "chat-1"))!;
    await checkpoints.snapshot("s");
    const after = await status(dir);
    expect(after.files.find((file) => file.path === "a.txt")).toMatchObject({ staged: true });
    expect(after.files.find((file) => file.path === "loose.txt")).toMatchObject({ untracked: true });
  });

  it("sees an edit that leaves a file's size and time as they were when it was staged", async () => {
    // As happens within one second of the clock, which is as fine as git looks.
    const then = new Date("2026-01-02T03:04:05Z");
    await git(dir, ["config", "core.trustctime", "false"]);
    await writeFile(join(dir, "a.txt"), "one\nTWO\n");
    await utimes(join(dir, "a.txt"), then, then);
    await git(dir, ["add", "a.txt"]);
    await writeFile(join(dir, "a.txt"), "one\nSIX\n");
    await utimes(join(dir, "a.txt"), then, then);
    await utimes(join(dir, ".git/index"), then, then);
    const checkpoints = (await Checkpoints.open(dir, "chat-1"))!;
    const tree = await checkpoints.snapshot("now");
    expect(await git(dir, ["show", `${tree}:a.txt`])).toBe("one\nSIX\n");
    // With something untracked the changes are read through a scratch index too.
    await writeFile(join(dir, "new.txt"), "new\n");
    expect((await workingDiff(dir)).find((file) => file.path === "a.txt")?.patch).toContain("+SIX");
  });

  it("restores files, removing ones created since, and never touches ignored files", async () => {
    const checkpoints = (await Checkpoints.open(dir, "chat-1"))!;
    const before = await checkpoints.snapshot("before");
    await writeFile(join(dir, "a.txt"), "changed\n");
    await writeFile(join(dir, "created.txt"), "new\n");
    await mkdir(join(dir, "ignored"));
    await writeFile(join(dir, "ignored", "cache"), "keep me");
    const after = await checkpoints.snapshot("after");
    await checkpoints.restore(before, await checkpoints.changedPaths([{ before, after }]));
    expect(await readFile(join(dir, "a.txt"), "utf8")).toBe("one\ntwo\n");
    expect(existsSync(join(dir, "created.txt"))).toBe(false);
    expect(await readFile(join(dir, "ignored", "cache"), "utf8")).toBe("keep me");
  });

  it("restores only what the turns changed, leaving the user's own edits and files alone", async () => {
    const checkpoints = (await Checkpoints.open(dir, "chat-1"))!;
    await writeFile(join(dir, "b.txt"), "b\n");
    const before = await checkpoints.snapshot("before");
    // The agent's turn: a new file, an edit, a rename.
    await writeFile(join(dir, "hello.txt"), "hi\n");
    await writeFile(join(dir, "a.txt"), "agent\n");
    await rename(join(dir, "b.txt"), join(dir, "c.txt"));
    const after = await checkpoints.snapshot("after");
    // Then the user, by hand.
    await writeFile(join(dir, ".gitignore"), "ignored/\nmine/\n");
    await writeFile(join(dir, "later.txt"), "mine\n");
    await writeFile(join(dir, "a.txt"), "agent, then me\n");
    const paths = await checkpoints.changedPaths([{ before, after }]);
    expect(paths).toEqual(["a.txt", "b.txt", "c.txt", "hello.txt"]);
    expect(await checkpoints.changedSince(after, paths)).toEqual(["a.txt"]);
    await checkpoints.restore(before, paths);
    expect(existsSync(join(dir, "hello.txt"))).toBe(false);
    expect(existsSync(join(dir, "c.txt"))).toBe(false);
    expect(await readFile(join(dir, "b.txt"), "utf8")).toBe("b\n");
    expect(await readFile(join(dir, "a.txt"), "utf8")).toBe("one\ntwo\n");
    expect(await readFile(join(dir, "later.txt"), "utf8")).toBe("mine\n");
    expect(await readFile(join(dir, ".gitignore"), "utf8")).toBe("ignored/\nmine/\n");
  });

  it("can undo a restore", async () => {
    const checkpoints = (await Checkpoints.open(dir, "chat-1"))!;
    const before = await checkpoints.snapshot("before");
    await writeFile(join(dir, "a.txt"), "agent work\n");
    await writeFile(join(dir, "new.txt"), "agent file\n");
    const after = await checkpoints.snapshot("after");
    const paths = await checkpoints.changedPaths([{ before, after }]);
    const undo = await checkpoints.restore(before, paths);
    expect(existsSync(join(dir, "new.txt"))).toBe(false);
    await checkpoints.restore(undo, paths);
    expect(await readFile(join(dir, "a.txt"), "utf8")).toBe("agent work\n");
    expect(await readFile(join(dir, "new.txt"), "utf8")).toBe("agent file\n");
  });

  it("keeps one ref per chat, with parentless commits out of git log --all", async () => {
    const checkpoints = (await Checkpoints.open(dir, "chat-1"))!;
    for (let turn = 0; turn < 3; turn += 1) {
      await checkpoints.snapshot(`before ${turn}`);
      await writeFile(join(dir, "a.txt"), `turn ${turn}\n`);
      await checkpoints.snapshot(`after ${turn}`);
    }
    expect((await git(dir, ["for-each-ref", "--format=%(refname)", "refs/klein/"])).trim()).toBe(
      "refs/klein/snapshots/chat-1",
    );
    // The initial commit, plus one for the chat's snapshots.
    expect((await git(dir, ["rev-list", "--all"])).trim().split("\n")).toHaveLength(2);
  });

  it("keeps a fork's snapshots alive after its source is dropped, and prunes what nothing needs", async () => {
    const source = (await Checkpoints.open(dir, "source"))!;
    const before = await source.snapshot("before");
    await writeFile(join(dir, "big.txt"), "only in a snapshot\n");
    const after = await source.snapshot("after");
    await rm(join(dir, "big.txt"));
    const [forkBefore, forkAfter] = await Checkpoints.pin(dir, "fork", [before, after]);
    expect([forkBefore, forkAfter]).toEqual([before, after]);
    await Checkpoints.drop(dir, "source");
    await git(dir, ["gc", "-q", "--prune=now"]);
    const fork = (await Checkpoints.open(dir, "fork"))!;
    expect(await fork.diff(before, after)).toEqual([expect.objectContaining({ path: "big.txt", status: "added" })]);
    // Nothing keeps `after` but the most-recent window; past it, gc reclaims it.
    for (let i = 0; i < 10; i += 1) {
      await writeFile(join(dir, "a.txt"), `filler ${i}\n`);
      await fork.snapshot(`filler ${i}`);
    }
    await Checkpoints.prune(dir, "fork", new Set([before]));
    await git(dir, ["gc", "-q", "--prune=now"]);
    expect(await git(dir, ["cat-file", "-e", before]).then(() => true, () => false)).toBe(true);
    expect(await git(dir, ["cat-file", "-e", after]).then(() => true, () => false)).toBe(false);
    // Two gc runs and a dozen snapshots take longer than the default 5 s on Windows runners.
  }, 30_000);

  it("drops a chat's refs", async () => {
    const checkpoints = (await Checkpoints.open(dir, "chat-9"))!;
    await checkpoints.snapshot("s");
    await Checkpoints.drop(dir, "chat-9");
    expect((await git(dir, ["for-each-ref", "refs/klein/"])).trim()).toBe("");
  });

  it("drops a chat's refs only after a snapshot still being pinned", async () => {
    const checkpoints = (await Checkpoints.open(dir, "chat-9"))!;
    const { tree, pinned } = await checkpoints.capture("s");
    await Checkpoints.drop(dir, "chat-9");
    await pinned;
    expect((await git(dir, ["for-each-ref", "refs/klein/"])).trim()).toBe("");
    expect((await git(dir, ["cat-file", "-t", tree])).trim()).toBe("tree");
  });

  it("flags a file the user edited between two turns that a restore would take back", async () => {
    const checkpoints = (await Checkpoints.open(dir, "chat-1"))!;
    const before1 = await checkpoints.snapshot("before 1");
    await writeFile(join(dir, "a.txt"), "one\ntwo\nx\n");
    const after1 = await checkpoints.snapshot("after 1");
    // The user, by hand, before the next message.
    await writeFile(join(dir, "a.txt"), "one\ntwo\nx\nuser-edit\n");
    const before2 = await checkpoints.snapshot("before 2");
    await writeFile(join(dir, "b.txt"), "b\n");
    const after2 = await checkpoints.snapshot("after 2");
    const turns = [
      { turnId: "t1", before: before1, after: after1 },
      { turnId: "t2", before: before2, after: after2 },
    ];
    const paths = await checkpoints.changedPaths(turns);
    expect(paths).toEqual(["a.txt", "b.txt"]);
    expect(await checkpoints.editedBetween(outsideGaps(turns, paths))).toEqual(["a.txt"]);
    // Only the second turn's own file, which nobody edited since.
    expect(await checkpoints.editedBetween(outsideGaps(turns.slice(1), ["b.txt"]))).toEqual([]);
  });

  it("doesn't count a restore's own changes as edits since, but does count edits after it", async () => {
    const checkpoints = (await Checkpoints.open(dir, "chat-1"))!;
    const before1 = await checkpoints.snapshot("before 1");
    await writeFile(join(dir, "a.txt"), "turn 1\n");
    const after1 = await checkpoints.snapshot("after 1");
    await writeFile(join(dir, "a.txt"), "turn 1, then me\n");
    const before2 = await checkpoints.snapshot("before 2");
    await writeFile(join(dir, "b.txt"), "turn 2\n");
    const after2 = await checkpoints.snapshot("after 2");
    const turns = [
      { turnId: "t1", before: before1, after: after1 },
      { turnId: "t2", before: before2, after: after2 },
    ];
    // Restore to before turn 2: b.txt goes.
    const snapshot = await checkpoints.restore(before2, ["b.txt"]);
    const last = { snapshot, paths: ["b.txt"], turnId: "t2", result: await checkpoints.snapshot("after restore") };
    const paths = await checkpoints.changedPaths(turns);
    expect(await checkpoints.editedBetween(outsideGaps(turns, paths, last))).toEqual(["a.txt"]);
    await writeFile(join(dir, "b.txt"), "mine\n");
    expect(await checkpoints.editedBetween(outsideGaps(turns, paths, last))).toEqual(["a.txt", "b.txt"]);

    // A restore that went back past the user's edit has already taken it back.
    await rm(join(dir, "b.txt"));
    const deeper = await checkpoints.restore(before1, paths);
    const past = { snapshot: deeper, paths, turnId: "t1", result: await checkpoints.snapshot("after restore") };
    expect(await checkpoints.editedBetween(outsideGaps(turns, paths, past))).toEqual([]);
  });

  it("is unavailable outside a repository", async () => {
    const plain = await mkdtemp(join(tmpdir(), "klein-plain-"));
    expect(await Checkpoints.open(plain, "c")).toBeUndefined();
    await rm(plain, { recursive: true, force: true });
  });
});

describe("status and staging", () => {
  it("reports branch, staged, unstaged and untracked files", async () => {
    await writeFile(join(dir, "a.txt"), "edit\n");
    await writeFile(join(dir, "b.txt"), "new\n");
    const result = await status(dir);
    expect(result.branch).toBe("main");
    expect(result.files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "a.txt", unstaged: true, staged: false }),
        expect.objectContaining({ path: "b.txt", untracked: true }),
      ]),
    );
    await stage(dir, ["a.txt", "b.txt"], true);
    const staged = await status(dir);
    expect(staged.files.every((file) => file.staged)).toBe(true);
    await stage(dir, ["b.txt"], false);
    expect((await status(dir)).files.find((file) => file.path === "b.txt")?.untracked).toBe(true);
  });

  it("diffs the working tree against HEAD including untracked files", async () => {
    await writeFile(join(dir, "b.txt"), "new\n");
    await writeFile(join(dir, "a.txt"), "one\n");
    const files = await workingDiff(dir);
    expect(files.map((file) => file.path).sort()).toEqual(["a.txt", "b.txt"]);
    // The real index was not touched.
    expect((await status(dir)).files.find((file) => file.path === "b.txt")?.untracked).toBe(true);
  });

  it("discards tracked edits and untracked files", async () => {
    await writeFile(join(dir, "a.txt"), "edit\n");
    await writeFile(join(dir, "b.txt"), "new\n");
    await discard(dir, ["a.txt", "b.txt"]);
    expect((await status(dir)).files).toEqual([]);
  });

  it("doesn't hash untracked files into the object store", async () => {
    await writeFile(join(dir, "huge.txt"), "never stored\n");
    const blob = (await git(dir, ["hash-object", "huge.txt"])).trim();
    const files = await workingDiff(dir);
    expect(files.find((file) => file.path === "huge.txt")).toMatchObject({ status: "added", additions: 1 });
    expect(await git(dir, ["cat-file", "-e", blob]).then(() => true, () => false)).toBe(false);
  });

  it("parses diffs whatever the user's prefix config says", async () => {
    await git(dir, ["config", "diff.noprefix", "true"]);
    await writeFile(join(dir, "a.txt"), "one\n");
    expect((await workingDiff(dir)).map((file) => file.path)).toEqual(["a.txt"]);
  });

  it("has nothing to diff outside a repository", async () => {
    const plain = await mkdtemp(join(tmpdir(), "klein-plain-"));
    expect(await workingDiff(plain)).toEqual([]);
    await rm(plain, { recursive: true, force: true });
  });

  it("speaks paths relative to a project in a subfolder", async () => {
    await mkdir(join(dir, "sub"));
    await writeFile(join(dir, "sub", "tracked.txt"), "t\n");
    await commit(dir, "sub", true);
    const sub = join(dir, "sub");
    await writeFile(join(sub, "tracked.txt"), "edited\n");
    await writeFile(join(sub, "new.txt"), "new\n");
    await writeFile(join(dir, "outside.txt"), "not ours\n");
    const result = await status(sub);
    const paths = result.files.map((file) => file.path).sort();
    expect(paths).toEqual(["new.txt", "tracked.txt"]);
    expect((await workingDiff(sub)).map((file) => file.path).sort()).toEqual(paths);
    await stage(sub, ["tracked.txt"], true);
    expect((await status(sub)).files.find((file) => file.path === "tracked.txt")?.staged).toBe(true);
    await discard(sub, ["new.txt", "tracked.txt"]);
    expect((await status(sub)).files).toEqual([]);
    expect(existsSync(join(dir, "outside.txt"))).toBe(true);
  });

  it("discards a staged rename back to the original file", async () => {
    await git(dir, ["mv", "a.txt", "b.txt"]);
    await discard(dir, ["b.txt"]);
    expect(await readFile(join(dir, "a.txt"), "utf8")).toBe("one\ntwo\n");
    expect(existsSync(join(dir, "b.txt"))).toBe(false);
    expect((await status(dir)).files).toEqual([]);
  });

  it("stages and unstages both halves of a rename", async () => {
    await git(dir, ["mv", "a.txt", "b.txt"]);
    await stage(dir, ["b.txt"], false);
    // Unstaged, git status splits it in two; the diff (and Klein's status) still pair them.
    const [row] = await workingDiff(dir);
    expect(row).toMatchObject({ path: "b.txt", oldPath: "a.txt", status: "renamed" });
    await stage(dir, [row!.path, row!.oldPath!], true);
    expect((await status(dir)).files).toEqual([expect.objectContaining({ path: "b.txt", oldPath: "a.txt", staged: true })]);
  });

  it("says when there's nothing to commit instead of echoing the message", async () => {
    await expect(commit(dir, "secret message", false)).rejects.toThrow(/^Nothing to commit/);
  });

  it("leaves the counts unknown when the upstream branch was deleted on the remote", async () => {
    const remote = await mkdtemp(join(tmpdir(), "klein-remote-"));
    await git(remote, ["init", "-q", "--bare"]);
    await git(dir, ["remote", "add", "origin", remote]);
    await git(dir, ["push", "-q", "-u", "origin", "main"]);
    await git(remote, ["branch", "-D", "main"]);
    await git(dir, ["fetch", "-q", "--prune", "origin"]);
    await writeFile(join(dir, "b.txt"), "new\n");
    await commit(dir, "add b", true);
    const current = await status(dir);
    expect(current).toMatchObject({ upstream: "origin/main", upstreamGone: true });
    expect(current.ahead).toBeUndefined();
    await rm(remote, { recursive: true, force: true });
  });

  it("says a folder that's gone is gone, not that git is missing", async () => {
    const gone = join(dir, "nowhere");
    expect((await status(gone)).gitMissing).toBeUndefined();
    await expect(git(gone, ["status"])).rejects.toThrow(/no longer exists/);
  });

  it("refuses to push without a remote", async () => {
    await expect(push(dir)).rejects.toThrow(/no remote to push to/);
    expect((await status(dir)).hasRemote).toBe(false);
  });

  it("pushes a new branch to the only remote, whatever it's called", async () => {
    const remote = await mkdtemp(join(tmpdir(), "klein-remote-"));
    await git(remote, ["init", "-q", "--bare"]);
    await git(dir, ["remote", "add", "github", remote]);
    expect((await status(dir)).pushRemote).toBe("github");
    expect(await push(dir)).toBe("main");
    expect((await status(dir)).upstream).toBe("github/main");
    await rm(remote, { recursive: true, force: true });
  });

  it("asks which remote to push to when several are set and none is origin", async () => {
    await git(dir, ["remote", "add", "fork", "https://example.com/fork.git"]);
    await git(dir, ["remote", "add", "upstream", "https://example.com/upstream.git"]);
    expect((await status(dir)).pushRemote).toBeUndefined();
    await expect(push(dir)).rejects.toThrow(/remote\.pushDefault/);
    await git(dir, ["config", "remote.pushDefault", "fork"]);
    expect((await status(dir)).pushRemote).toBe("fork");
  });

  it("reads the remote's default branch from its HEAD", async () => {
    expect(await remoteDefaultBranch(dir, "origin")).toBeUndefined();
    await git(dir, ["update-ref", "refs/remotes/origin/trunk", "HEAD"]);
    await git(dir, ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk"]);
    expect(await remoteDefaultBranch(dir, "origin")).toBe("trunk");
  });

  it("lists an unstaged rename once, and discarding it brings the original back", async () => {
    await writeFile(join(dir, "c.txt"), "untouched\n");
    await rename(join(dir, "a.txt"), join(dir, "b.txt"));
    const current = await status(dir);
    expect(current.files).toEqual([
      expect.objectContaining({ path: "b.txt", oldPath: "a.txt", staged: false, unstaged: true }),
      expect.objectContaining({ path: "c.txt", untracked: true }),
    ]);
    await discard(dir, ["b.txt"]);
    expect(await readFile(join(dir, "a.txt"), "utf8")).toBe("one\ntwo\n");
    expect(existsSync(join(dir, "b.txt"))).toBe(false);
    expect((await status(dir)).files.map((file) => file.path)).toEqual(["c.txt"]);
  });

  it("shows a rename staged on one side only as partly staged", async () => {
    await rename(join(dir, "a.txt"), join(dir, "b.txt"));
    await git(dir, ["add", "b.txt"]);
    expect((await status(dir)).files).toEqual([
      expect.objectContaining({ path: "b.txt", oldPath: "a.txt", staged: true, unstaged: true }),
    ]);
    await stage(dir, ["b.txt"], true);
    expect((await status(dir)).files).toEqual([
      expect.objectContaining({ path: "b.txt", oldPath: "a.txt", code: "R ", staged: true, unstaged: false }),
    ]);
  });

  it("lists a staged change the working tree has since undone", async () => {
    await writeFile(join(dir, "a.txt"), "staged\n");
    await git(dir, ["add", "a.txt"]);
    await writeFile(join(dir, "a.txt"), "one\ntwo\n");
    const [row] = await workingDiff(dir);
    expect(row).toMatchObject({ path: "a.txt", status: "modified", additions: 1, deletions: 2 });
    expect((await status(dir)).files).toEqual([expect.objectContaining({ path: "a.txt", staged: true, unstaged: true })]);
  });

  it("keeps a staged deletion apart from the untracked file left at its path", async () => {
    await git(dir, ["rm", "--cached", "-q", "a.txt"]);
    const files = (await status(dir)).files;
    expect(files).toHaveLength(2);
    expect(files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "a.txt", code: "D ", staged: true, untracked: false }),
        expect.objectContaining({ path: "a.txt", code: "??", untracked: true, staged: false }),
      ]),
    );
  });

  it("discards an untracking back to the committed file instead of deleting it", async () => {
    await git(dir, ["rm", "--cached", "-q", "a.txt"]);
    await writeFile(join(dir, "a.txt"), "edit\n");
    await discard(dir, ["a.txt"]);
    expect(await readFile(join(dir, "a.txt"), "utf8")).toBe("one\ntwo\n");
    expect((await status(dir)).files).toEqual([]);
  });

  it("commits everything", async () => {
    await writeFile(join(dir, "b.txt"), "new\n");
    await commit(dir, "add b", true);
    expect((await status(dir)).files).toEqual([]);
    expect((await git(dir, ["log", "-1", "--format=%s"])).trim()).toBe("add b");
  });
});

describe("worktrees", () => {
  it("cuts a branch, merges it back and cleans up", async () => {
    const target = join(await mkdtemp(join(tmpdir(), "klein-wt-")), "tree");
    const { path, base } = await addWorktree(dir, target, "klein/test");
    expect(base).toBe("main");
    await writeFile(join(path, "feature.txt"), "feature\n");
    await expect(mergeWorktree(dir, path, "klein/test", base)).rejects.toThrow(/Commit/);
    await commit(path, "feature", true);
    await mergeWorktree(dir, path, "klein/test", base);
    expect(await readFile(join(dir, "feature.txt"), "utf8")).toBe("feature\n");
    expect(await removeWorktree(dir, path, "klein/test")).toEqual({});
    expect(existsSync(target)).toBe(false);
    expect((await git(dir, ["branch", "--list", "klein/test"])).trim()).toBe("");
    // A fork sharing the worktree, deleted after it: nothing left to keep.
    expect(await removeWorktree(dir, path, "klein/test")).toEqual({});
  });
});

describe("worktrees of a project in a subfolder", () => {
  it("keeps a worktree with uncommitted work outside the project's folder", async () => {
    await mkdir(join(dir, "apps", "a"), { recursive: true });
    await mkdir(join(dir, "packages"), { recursive: true });
    await writeFile(join(dir, "apps", "a", "x.txt"), "x\n");
    await writeFile(join(dir, "packages", "core.txt"), "core\n");
    await commit(dir, "layout", true);
    const project = join(dir, "apps", "a");
    const target = join(await mkdtemp(join(tmpdir(), "klein-wt-")), "tree");
    const { path, base } = await addWorktree(project, target, "klein/sub");
    expect(resolve(path)).toBe(join(target, "apps", "a"));
    await writeFile(join(target, "packages", "core.txt"), "edited by the agent\n");
    expect(await worktreeDirty(path)).toBe(true);
    await expect(mergeWorktree(project, path, "klein/sub", base)).rejects.toThrow(/Commit/);
    // (git names the worktree in its own spelling: forward slashes, symlinks resolved.)
    expect(await removeWorktree(project, path, "klein/sub")).toEqual({
      worktree: expect.stringMatching(/tree$/),
      branch: "klein/sub",
    });
    expect(await readFile(join(target, "packages", "core.txt"), "utf8")).toBe("edited by the agent\n");
    // Committed but unmerged: the worktree goes, the branch stays.
    await commit(target, "agent work", true);
    expect(await removeWorktree(project, path, "klein/sub")).toEqual({ branch: "klein/sub" });
    expect(existsSync(target)).toBe(false);
    expect((await git(dir, ["branch", "--list", "klein/sub"])).trim()).toBe("klein/sub");
  });

  it("reads both lanes and a conflict without merging", async () => {
    const parent = await mkdtemp(join(tmpdir(), "klein-wt-"));
    const target = join(parent, "tree");
    try {
      const { path, base } = await addWorktree(dir, target, "klein/preview");
      await writeFile(join(path, "a.txt"), "theirs\n");
      await commit(path, "theirs", true);
      let seen = await mergePreview(dir, path, "klein/preview", base);
      expect(seen).toMatchObject({ state: "clean", ahead: 1, behind: 0, dirty: false, conflictCount: 0 });
      expect(seen.commits[0]).toMatchObject({ lane: "branch", subject: "theirs" });

      await writeFile(join(path, "loose.txt"), "x\n");
      expect(await mergePreview(dir, path, "klein/preview", base)).toMatchObject({ dirty: true, state: "clean" });

      await writeFile(join(dir, "a.txt"), "ours\n");
      await commit(dir, "ours", true);
      seen = await mergePreview(dir, path, "klein/preview", base);
      expect(seen.state).toBe("conflict");
      expect(seen.conflictCount).toBe(1);
      expect(seen.conflicts[0]).toMatchObject({ path: "a.txt", author: "Test" });
      expect(seen.conflicts[0]?.patch).toContain("-ours");
      expect(seen.conflicts[0]?.patch).toContain("+theirs");
      expect(seen.commits.map((commit) => commit.lane).sort()).toEqual(["base", "branch"]);
      expect((await status(dir)).files).toEqual([]);
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });

  it("names the conflicting files when a merge fails", async () => {
    const target = join(await mkdtemp(join(tmpdir(), "klein-wt-")), "tree");
    const { path, base } = await addWorktree(dir, target, "klein/conflict");
    await writeFile(join(path, "a.txt"), "theirs\n");
    await commit(path, "theirs", true);
    await writeFile(join(dir, "a.txt"), "ours\n");
    await commit(dir, "ours", true);
    await expect(mergeWorktree(dir, path, "klein/conflict", base)).rejects.toThrow(/conflicts in a\.txt/);
    expect((await status(dir)).files).toEqual([]);
  });
});

// Forking a session host of 1 GB takes 5-15 ms, and a branch refresh starts dozens of these at once.
it.runIf(process.platform === "linux")("never forks on the thread that asked", async () => {
  const running = Promise.all([git(dir, ["-c", "alias.nap=!sleep 0.2", "nap"]), prInfo(dir)]);
  const seen = new Set<string>();
  const timer = setInterval(() => process.getActiveResourcesInfo().forEach((name) => seen.add(name)), 5);
  await running;
  clearInterval(timer);
  expect([...seen]).not.toContain("ProcessWrap");
});

describe("network command limits", () => {
  // Shell aliases stand in for a slow push; sleep's fractions need a POSIX shell.
  it.skipIf(process.platform === "win32")("stops a command that goes quiet", async () => {
    await expect(git(dir, ["-c", "alias.stall=!sleep 3", "stall"], { idleMs: 300 })).rejects.toThrow(/made no progress/);
  });

  it.skipIf(process.platform === "win32")("lets a command run long while it keeps reporting", async () => {
    const steps = "!for i in 1 2 3 4 5 6; do echo step >&2; sleep 0.15; done; echo done";
    expect((await git(dir, ["-c", `alias.slow=${steps}`, "slow"], { idleMs: 400 })).trim()).toBe("done");
  });
});

describe("existingPr", () => {
  it("reads the PR gh says the branch already has", () => {
    const stderr =
      'a pull request for branch "feature" into branch "main" already exists:\nhttps://github.com/o/r/pull/12\n';
    expect(existingPr(stderr)).toEqual({ url: "https://github.com/o/r/pull/12", existed: true });
    expect(existingPr("GraphQL: Head sha can't be blank")).toBeUndefined();
  });
});

describe("gitErrorMessage", () => {
  it("keeps the cause of a rejected push, not its hints", () => {
    const stderr = [
      "To ../r.git",
      " ! [rejected]        main -> main (fetch first)",
      "error: failed to push some refs to '../r.git'",
      "hint: Updates were rejected because the remote contains work that you do not",
      "hint: have locally.",
    ].join("\n");
    expect(gitErrorMessage(stderr, "", "x")).toBe(
      "! [rejected]        main -> main (fetch first)\nerror: failed to push some refs to '../r.git'",
    );
  });

  it("reads a conflict from stdout and drops rerere's chatter", () => {
    expect(
      gitErrorMessage("Recorded preimage for 'f'\n", "Auto-merging f\nCONFLICT (content): Merge conflict in f\n", "x"),
    ).toBe("CONFLICT (content): Merge conflict in f");
  });

  it("falls back without echoing the command", () => {
    expect(gitErrorMessage("", "", "git commit failed (exit 1).")).toBe("git commit failed (exit 1).");
  });
});

describe("parseDiffListing", () => {
  it("lists every file with its counts, renames and binaries included", () => {
    const output = [
      ":100644 100644 aaa bbb M",
      "a.txt",
      ":100644 100644 ccc ccc R100",
      "old.txt",
      "new.txt",
      ":000000 100644 000 ddd A",
      "img.png",
      "2\t1\ta.txt",
      "0\t0\t",
      "old.txt",
      "new.txt",
      "-\t-\timg.png",
      "",
    ].join("\0");
    expect(parseDiffListing(output)).toEqual([
      { path: "a.txt", status: "modified", additions: 2, deletions: 1, patch: "" },
      { path: "new.txt", oldPath: "old.txt", status: "renamed", additions: 0, deletions: 0, patch: "" },
      { path: "img.png", status: "added", additions: 0, deletions: 0, patch: "", binary: true },
    ]);
  });

  it("says a repository needs a first commit, rather than git's own error", async () => {
    const empty = await mkdtemp(join(tmpdir(), "klein-git-empty-"));
    try {
      await git(empty, ["init", "-q", "-b", "main"]);
      expect((await status(empty)).noCommits).toBe(true);
      expect((await status(dir)).noCommits).toBeUndefined();
      await expect(addWorktree(empty, join(empty, "..", "never"), "klein/never")).rejects.toThrow(
        "Make a first commit: the worktree is cut from it.",
      );
    } finally {
      await rm(empty, { recursive: true, force: true });
    }
  });
});

describe("parseUnifiedDiff", () => {
  it("reads renames and binary files", () => {
    const files = parseUnifiedDiff(
      [
        "diff --git a/old.txt b/new.txt",
        "similarity index 100%",
        "rename from old.txt",
        "rename to new.txt",
        "diff --git a/img.png b/img.png",
        "index 1..2 100644",
        "Binary files a/img.png and b/img.png differ",
        "",
      ].join("\n"),
    );
    expect(files[0]).toMatchObject({ path: "new.txt", oldPath: "old.txt", status: "renamed" });
    expect(files[1]).toMatchObject({ path: "img.png", binary: true, patch: "" });
  });

  it("reads a header without a/ and b/ prefixes", () => {
    const files = parseUnifiedDiff(
      ["diff --git t.txt t.txt", "index 1..2 100644", "--- t.txt", "+++ t.txt", "@@ -1 +1 @@", "-a", "+b", ""].join("\n"),
    );
    expect(files[0]).toMatchObject({ path: "t.txt", additions: 1, deletions: 1 });
  });
});

describe("reportedFiles", () => {
  it("keeps paths relative to the chat's folder and every edit to a file", () => {
    const files = reportedFiles(
      [
        { path: "/w/src/a.ts", kind: "modify", diff: "--- /w/src/a.ts\n+++ /w/src/a.ts\n@@ -1,2 +1,1 @@\n-one\n-two\n+2" },
        { path: "/w/notes.txt", kind: "create", diff: "--- /dev/null\n+++ /w/notes.txt\n@@ -0,0 +1,2 @@\n+hi\n+there" },
        { path: "/w/src/a.ts", kind: "modify", diff: "--- /w/src/a.ts\n+++ /w/src/a.ts\n@@ -9,1 +9,2 @@\n-x\n+y\n+z" },
        { path: "/elsewhere/b.ts", kind: "modify" },
      ],
      "/w/",
    );
    expect(files.map(({ path, status, additions, deletions }) => [path, status, additions, deletions])).toEqual([
      ["src/a.ts", "modified", 3, 3],
      ["notes.txt", "added", 2, 0],
      ["/elsewhere/b.ts", "modified", 0, 0],
    ]);
    // The second edit's hunk follows the first, with no second file header to misread as lines.
    expect(files[0]?.patch).toBe("--- /w/src/a.ts\n+++ /w/src/a.ts\n@@ -1,2 +1,1 @@\n-one\n-two\n+2\n@@ -9,1 +9,2 @@\n-x\n+y\n+z");
  });
});

describe("merge preview parsing", () => {
  it("reads a commit line, a conflict record and the hunks of a diff", () => {
    expect(parseMergeLog("abc\x1fRefresh sessions\x1fSam\x1f1700000000\n\nnope\n", "branch")).toEqual([
      { hash: "abc", subject: "Refresh sessions", author: "Sam", at: 1700000000, lane: "branch" },
    ]);
    const tree = [
      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "100644 bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb 2\ta.txt",
      "100644 cccccccccccccccccccccccccccccccccccccccc 3\ta.txt",
      "",
      "CONFLICT (content): Merge conflict in a.txt",
    ].join("\n");
    expect(mergeTreeReadable(tree)).toBe(true);
    expect(mergeTreeReadable("fatal: not a tree")).toBe(false);
    expect(parseMergeTree(tree)).toEqual([
      {
        path: "a.txt",
        base: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        branch: "cccccccccccccccccccccccccccccccccccccccc",
      },
    ]);
    expect(clipPatch("diff --git a/x b/y\n@@ -1 +1 @@\n-old\n+new\n")).toBe("@@ -1 +1 @@\n-old\n+new\n");
    expect(clipPatch("Binary files a/x and b/x differ\n")).toBe("");
  });
});
