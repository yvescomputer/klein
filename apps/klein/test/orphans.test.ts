import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Project } from "../src/shared/ipc.js";
import { addWorktree, git } from "../src/main/git.js";
import { claimWorktrees, findOrphans, markWorktreeOwner, parseWorktreeList, removeOrphan } from "../src/main/orphans.js";

let base: string;
let repo: string;
let root: string;
let project: Project;

async function branchExists(branch: string): Promise<boolean> {
  return git(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).then(
    () => true,
    () => false,
  );
}

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "klein-orphans-")));
  repo = join(base, "repo");
  root = join(base, "worktrees");
  await mkdir(repo);
  await mkdir(root);
  await git(repo, ["init", "-q", "-b", "main"]);
  await git(repo, ["config", "user.email", "test@example.com"]);
  await git(repo, ["config", "user.name", "Test"]);
  await writeFile(join(repo, "a.txt"), "a\n");
  await git(repo, ["add", "-A"]);
  await git(repo, ["commit", "-q", "-m", "init"]);
  project = { id: "p1", path: repo, name: "repo", color: "blue", createdAt: 0, lastOpenedAt: 0 };
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
});

describe("parseWorktreeList", () => {
  it("reads paths, branches and what git can prune", () => {
    const text = [
      "worktree /r",
      "HEAD abc",
      "branch refs/heads/main",
      "",
      "worktree /w/one",
      "HEAD def",
      "branch refs/heads/klein/one",
      "prunable gitdir file points to non-existent location",
      "",
      "worktree /w/two",
      "HEAD 123",
      "detached",
      "",
    ].join("\n");
    expect(parseWorktreeList(text)).toEqual([
      { path: "/r", branch: "main", prunable: false },
      { path: "/w/one", branch: "klein/one", prunable: true },
      { path: "/w/two", prunable: false },
    ]);
  });
});

describe("orphaned worktrees", () => {
  it("lists only worktrees nothing uses, with what they hold", async () => {
    const used = await addWorktree(repo, join(root, "used"), "klein/used");
    const clean = await addWorktree(repo, join(root, "clean"), "klein/clean");
    const dirty = await addWorktree(repo, join(root, "dirty"), "klein/dirty");
    const ahead = await addWorktree(repo, join(root, "ahead"), "klein/ahead");
    await writeFile(join(dirty.path, "a.txt"), "changed\n");
    await writeFile(join(ahead.path, "b.txt"), "b\n");
    await git(ahead.path, ["add", "-A"]);
    await git(ahead.path, ["commit", "-q", "-m", "more"]);
    // Not cut by Klein, and outside its folder: not Klein's to list.
    await git(repo, ["worktree", "add", "-q", "-b", "mine", join(base, "mine"), "HEAD"]);

    const orphans = await findOrphans(root, [project], [used.path]);
    const byName = new Map(orphans.map((orphan) => [orphan.path.slice(root.length + 1), orphan]));
    expect([...byName.keys()].sort()).toEqual(["ahead", "clean", "dirty"]);
    expect(byName.get("clean")).toMatchObject({ branch: "klein/clean", projectId: "p1", repo, dirty: false, unmerged: 0 });
    expect(byName.get("dirty")).toMatchObject({ dirty: true, unmerged: 0 });
    expect(byName.get("ahead")).toMatchObject({ dirty: false, unmerged: 1 });
  });

  it("counts a chat in a subfolder of a worktree as using it", async () => {
    const created = await addWorktree(repo, join(root, "sub"), "klein/sub");
    expect(await findOrphans(root, [project], [join(created.path, "apps", "web")])).toEqual([]);
  });

  it("finds Klein's worktrees outside its folder, and ones whose folder is gone", async () => {
    const elsewhere = await addWorktree(repo, join(base, "old-place"), "klein/old");
    const gone = await addWorktree(repo, join(root, "gone"), "klein/gone");
    await rm(gone.path, { recursive: true, force: true });
    const orphans = await findOrphans(root, [project], []);
    expect(orphans.find((orphan) => orphan.path === elsewhere.path)).toMatchObject({ branch: "klein/old" });
    expect(orphans.find((orphan) => orphan.path === gone.path)).toMatchObject({ missing: true, branch: "klein/gone" });
  });

  it("lists a folder whose repository is gone, and one that was never a worktree", async () => {
    await mkdir(join(root, "stray"));
    await writeFile(join(root, "stray", ".git"), `gitdir: ${join(base, "nowhere", ".git", "worktrees", "stray")}\n`);
    await mkdir(join(root, "plain"));
    const orphans = await findOrphans(root, [project], []);
    expect(orphans.find((orphan) => orphan.path === join(root, "stray"))).toMatchObject({
      detached: true,
      repoGone: true,
      dirty: true,
    });
    const plain = orphans.find((orphan) => orphan.path === join(root, "plain"));
    expect(plain).toMatchObject({ detached: true, dirty: true });
    expect(plain?.repoGone).toBeUndefined();
  });

  it("leaves out worktrees another Klein made, unless that Klein's data is gone", async () => {
    const self = join(base, "profile-self");
    const other = join(base, "profile-other");
    await mkdir(self);
    await mkdir(other);
    const mine = await addWorktree(repo, join(root, "mine"), "klein/mine");
    const theirs = await addWorktree(repo, join(root, "theirs"), "klein/theirs");
    const theirsGone = await addWorktree(repo, join(root, "theirs-gone"), "klein/theirs-gone");
    const old = await addWorktree(repo, join(root, "old"), "klein/old");
    await markWorktreeOwner(mine.path, self);
    await markWorktreeOwner(theirs.path, other);
    await markWorktreeOwner(theirsGone.path, other);
    await rm(theirsGone.path, { recursive: true, force: true });
    await markWorktreeOwner(old.path, join(base, "deleted-profile"));
    const names = async () => (await findOrphans(root, [project], [], self)).map((orphan) => orphan.path.slice(root.length + 1)).sort();
    // Made by a Klein whose data is gone: nobody is left to use it.
    expect(await names()).toEqual(["mine", "old"]);
    // Without a profile to compare with, everything shows.
    expect((await findOrphans(root, [project], [])).length).toBe(4);
  });

  it("asks before removing a worktree that doesn't say who made it, when another Klein is here", async () => {
    const self = join(base, "profile-self");
    const other = join(base, "profile-other");
    await mkdir(self);
    await mkdir(join(other, "workflows"), { recursive: true });
    // Made before owners were noted: the other Klein's live chat and workflow run, and one nothing uses.
    const chat = await addWorktree(repo, join(root, "their-chat"), "klein/their-chat");
    const run = await addWorktree(repo, join(root, "their-run"), "klein/their-run");
    const loose = await addWorktree(repo, join(root, "loose"), "klein/loose");
    const gone = await addWorktree(repo, join(root, "gone"), "klein/gone");
    await rm(gone.path, { recursive: true, force: true });
    await writeFile(join(other, "workspace.json"), JSON.stringify({ chats: [{ id: "c", worktree: { path: chat.path } }, { id: "d" }] }));
    await writeFile(join(other, "workflows", "r1.json"), JSON.stringify({ runId: "r1", cwd: run.path }));

    const orphans = await findOrphans(root, [project], [], self, [other]);
    const byName = new Map(orphans.map((orphan) => [orphan.path.slice(root.length + 1), orphan]));
    // What the other Klein's chats and runs work in is theirs; the rest may be.
    expect([...byName.keys()].sort()).toEqual(["gone", "loose"]);
    expect(byName.get("loose")).toMatchObject({ unowned: true, dirty: false, unmerged: 0 });
    expect(byName.get("gone")).toMatchObject({ unowned: true, missing: true });
    await expect(removeOrphan(byName.get("loose")!, root, false)).rejects.toThrow(/Another Klein/);
    expect(existsSync(loose.path)).toBe(true);
    await removeOrphan(byName.get("loose")!, root, true);
    expect(existsSync(loose.path)).toBe(false);

    // With no other Klein on this computer, an unmarked one is this one's.
    const alone = await findOrphans(root, [project], [], self);
    expect(alone.find((orphan) => orphan.path === run.path)?.unowned).toBeUndefined();
  });

  it("puts this Klein's name to the worktrees it uses that don't say who made them", async () => {
    const self = join(base, "profile-self");
    const other = join(base, "profile-other");
    await mkdir(self);
    await mkdir(other);
    const unmarked = await addWorktree(repo, join(root, "unmarked"), "klein/unmarked");
    const theirs = await addWorktree(repo, join(root, "theirs"), "klein/theirs");
    await markWorktreeOwner(theirs.path, other);
    // A person's own worktree outside Klein's folder, and the main checkout: never claimed.
    const own = join(base, "own");
    await git(repo, ["worktree", "add", "-q", "-b", "own", own, "HEAD"]);
    await claimWorktrees([join(unmarked.path, "apps"), unmarked.path, theirs.path, own, repo, join(base, "nowhere")], self, root);

    const owner = (name: string) => readFile(join(repo, ".git", "worktrees", name, "klein-owner"), "utf8").catch(() => undefined);
    expect(await owner("unmarked")).toBe(`${self}\n`);
    expect(await owner("theirs")).toBe(`${other}\n`);
    expect(await owner("own")).toBeUndefined();
    expect(existsSync(join(repo, ".git", "klein-owner"))).toBe(false);
    // Claimed, it is this Klein's even with another one beside it.
    const listed = await findOrphans(root, [project], [], self, [other]);
    expect(listed.map((orphan) => orphan.path)).toEqual([unmarked.path]);
    expect(listed[0]?.unowned).toBeUndefined();
  });

  it("removes a clean one and its merged branch", async () => {
    await addWorktree(repo, join(root, "clean"), "klein/clean");
    const [orphan] = await findOrphans(root, [project], []);
    await removeOrphan(orphan!, root, false);
    expect(existsSync(join(root, "clean"))).toBe(false);
    expect(await branchExists("klein/clean")).toBe(false);
  });

  it("refuses to throw work away unless forced", async () => {
    const ahead = await addWorktree(repo, join(root, "ahead"), "klein/ahead");
    await writeFile(join(ahead.path, "b.txt"), "b\n");
    await git(ahead.path, ["add", "-A"]);
    await git(ahead.path, ["commit", "-q", "-m", "more"]);
    await writeFile(join(ahead.path, "c.txt"), "uncommitted\n");
    const [orphan] = await findOrphans(root, [project], []);
    await expect(removeOrphan(orphan!, root, false)).rejects.toThrow(/uncommitted changes and a commit/);
    expect(existsSync(ahead.path)).toBe(true);
    await removeOrphan(orphan!, root, true);
    expect(existsSync(ahead.path)).toBe(false);
    expect(await branchExists("klein/ahead")).toBe(false);
  });

  it("forgets one whose folder is gone, and only that one, and deletes a stray folder only inside Klein's", async () => {
    const gone = await addWorktree(repo, join(root, "gone"), "klein/gone");
    await rm(gone.path, { recursive: true, force: true });
    // A person's own worktree on a drive that isn't plugged in: git could prune it too.
    const away = join(base, "drive", "mine");
    await git(repo, ["worktree", "add", "-q", "-b", "mine", away, "HEAD"]);
    await rm(join(base, "drive"), { recursive: true, force: true });
    expect(await git(repo, ["worktree", "list", "--porcelain"])).toMatch(/prunable/);
    const [missing] = await findOrphans(root, [project], []);
    expect(missing).toMatchObject({ missing: true, branch: "klein/gone" });
    await removeOrphan(missing!, root, false);
    const listed = await git(repo, ["worktree", "list"]);
    expect(listed).not.toContain("gone");
    expect(listed).toContain("mine");
    expect(await branchExists("klein/gone")).toBe(false);

    await mkdir(join(base, "outside"));
    const outside = { path: join(base, "outside"), dirty: true, unmerged: 0, detached: true };
    await expect(removeOrphan(outside, root, true)).rejects.toThrow(/Klein's own folder/);
    expect(existsSync(outside.path)).toBe(true);
    await mkdir(join(root, "stray"));
    await removeOrphan({ ...outside, path: join(root, "stray") }, root, true);
    expect(existsSync(join(root, "stray"))).toBe(false);
  });

  it("leaves branches that aren't Klein's", async () => {
    await mkdir(root, { recursive: true });
    await git(repo, ["worktree", "add", "-q", "-b", "feature", join(root, "feature"), "HEAD"]);
    const [orphan] = await findOrphans(root, [project], []);
    expect(orphan).toMatchObject({ branch: "feature" });
    await removeOrphan(orphan!, root, false);
    expect(existsSync(join(root, "feature"))).toBe(false);
    expect(await branchExists("feature")).toBe(true);
  });
});
