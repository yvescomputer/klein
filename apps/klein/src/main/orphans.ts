import { existsSync } from "node:fs";
import { readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import type { OrphanWorktree, Project } from "../shared/ipc.js";
import { orphanLosses } from "../shared/worktree-setup.js";
import { git, repoRoot, worktreeDirty } from "./git.js";

/** The branches Klein cuts its worktrees on; only these go with a worktree. */
const KLEIN_BRANCH = /^klein\//;

/**
 * Which Klein made a worktree (its userData folder), kept in the worktree's
 * own folder under the repository's .git, so git deletes it with the worktree.
 */
const OWNER_FILE = "klein-owner";

/** One `git worktree list --porcelain` entry. */
interface ListedWorktree {
  path: string;
  branch?: string;
  /** Git knows the folder is gone. */
  prunable: boolean;
}

/** `git worktree list --porcelain`, main checkout first. */
export function parseWorktreeList(text: string): ListedWorktree[] {
  const out: ListedWorktree[] = [];
  for (const block of text.split(/\n\n+/)) {
    let entry: ListedWorktree | undefined;
    for (const line of block.split("\n")) {
      if (line.startsWith("worktree ")) entry = { path: line.slice("worktree ".length), prunable: false };
      else if (entry !== undefined && line.startsWith("branch refs/heads/")) entry.branch = line.slice("branch refs/heads/".length);
      else if (entry !== undefined && (line === "prunable" || line.startsWith("prunable "))) entry.prunable = true;
    }
    if (entry !== undefined) out.push(entry);
  }
  return out;
}

/** Whether `path` is `folder` or inside it. */
function within(path: string, folder: string): boolean {
  return path === folder || path.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`);
}

/** The repository's shared git folder, as an absolute path; undefined when git can't find it. */
async function commonDir(worktree: string): Promise<string | undefined> {
  const common = await git(worktree, ["rev-parse", "--path-format=absolute", "--git-common-dir"])
    .then((output) => output.trim())
    .catch(() => "");
  return common || undefined;
}

/** The main checkout a worktree belongs to, from its shared git folder; undefined when git can't find it. */
async function mainCheckout(worktree: string): Promise<string | undefined> {
  const common = await commonDir(worktree);
  if (common === undefined) return undefined;
  return basename(common) === ".git" ? dirname(common) : common;
}

/** Note that the Klein whose data lives in `owner` made this worktree, so another Klein leaves it alone. */
export async function markWorktreeOwner(worktree: string, owner: string): Promise<void> {
  const admin = (await git(worktree, ["rev-parse", "--absolute-git-dir"])).trim();
  await writeFile(join(admin, OWNER_FILE), `${owner}\n`);
}

async function ownerIn(admin: string): Promise<string | undefined> {
  return readFile(join(admin, OWNER_FILE), "utf8").then(
    (text) => text.trim() || undefined,
    () => undefined,
  );
}

/**
 * Note this Klein as the maker of each worktree it works in that doesn't say
 * who made it yet: ones made before Klein noted owners, so another Klein
 * (a development build beside the installed one) doesn't take them for its
 * own orphans. Only linked worktrees Klein made: inside `root`, or on a
 * `klein/` branch; never a main checkout or a person's own worktree.
 */
export async function claimWorktrees(paths: readonly string[], owner: string, root: string): Promise<void> {
  for (const path of new Set(paths)) {
    if ((await exists(path)) === undefined) continue;
    const admin = await git(path, ["rev-parse", "--absolute-git-dir"]).then(
      (output) => output.trim(),
      () => "",
    );
    const common = admin ? await commonDir(path) : undefined;
    if (!admin || common === undefined || resolve(admin) === resolve(common)) continue;
    if ((await ownerIn(admin)) !== undefined) continue;
    const branch = await git(path, ["symbolic-ref", "--quiet", "--short", "HEAD"]).then(
      (output) => output.trim(),
      () => "",
    );
    if (!KLEIN_BRANCH.test(branch) && !within(resolve(path), resolve(root))) continue;
    await writeFile(join(admin, OWNER_FILE), `${owner}\n`).catch(() => undefined);
  }
}

/**
 * The folders another Klein's chats and workflow runs work in, from its data
 * folder: its workspace's chat worktrees and its runs' folders. Read so a
 * worktree it made before owners were noted isn't taken for an orphan here.
 */
export async function foldersUsedBy(profile: string): Promise<string[]> {
  const folders: string[] = [];
  const workspace = await readFile(join(profile, "workspace.json"), "utf8")
    .catch(() => readFile(join(profile, "workspace.json.bak"), "utf8"))
    .then((text) => JSON.parse(text) as unknown)
    .catch(() => undefined);
  const chats = (workspace as { chats?: unknown } | undefined)?.chats;
  for (const chat of Array.isArray(chats) ? chats : []) {
    const path = (chat as { worktree?: { path?: unknown } } | null)?.worktree?.path;
    if (typeof path === "string") folders.push(path);
  }
  const runs = join(profile, "workflows");
  for (const name of await readdir(runs).catch(() => [])) {
    if (!name.endsWith(".json")) continue;
    const record = await readFile(join(runs, name), "utf8")
      .then((text) => JSON.parse(text) as unknown)
      .catch(() => undefined);
    const cwd = (record as { cwd?: unknown } | null | undefined)?.cwd;
    if (typeof cwd === "string") folders.push(cwd);
  }
  return folders;
}

/** Which Klein made the worktree at `path` (its folder there); undefined when none said. */
async function worktreeOwner(path: string): Promise<string | undefined> {
  const admin = await git(path, ["rev-parse", "--absolute-git-dir"]).then(
    (output) => output.trim(),
    () => "",
  );
  return admin ? ownerIn(admin) : undefined;
}

/**
 * Which Klein made each of a repository's worktrees whose folder is gone,
 * by path: their admin folders under .git/worktrees are all that's left.
 */
async function missingOwners(common: string): Promise<Map<string, string>> {
  const owners = new Map<string, string>();
  const admins = await readdir(join(common, "worktrees")).catch(() => []);
  for (const name of admins) {
    const admin = join(common, "worktrees", name);
    const gitdir = await readFile(join(admin, "gitdir"), "utf8").catch(() => "");
    const owner = gitdir.trim() ? await ownerIn(admin) : undefined;
    if (owner !== undefined) owners.set(resolve(dirname(gitdir.trim())), owner);
  }
  return owners;
}

/**
 * Another Klein (a development build beside the installed one, say) made
 * this worktree, and its chats may still work there. One whose data folder
 * is gone has nobody left to use it.
 */
function madeElsewhere(owner: string | undefined, self: string | undefined): boolean {
  return self !== undefined && owner !== undefined && resolve(owner) !== resolve(self) && existsSync(owner);
}

/**
 * Whether a folder that isn't a worktree any more was one whose repository
 * is gone: its .git file points into a git folder that isn't there. Without
 * one, it was never a worktree, or git already let go of it.
 */
async function repositoryGone(folder: string): Promise<boolean> {
  const text = await readFile(join(folder, ".git"), "utf8").catch(() => "");
  const gitdir = /^gitdir:\s*(.+)$/m.exec(text)?.[1]?.trim();
  if (gitdir === undefined) return false;
  // `<repository>/.git/worktrees/<name>`: the repository's git folder is two up.
  const common = dirname(dirname(resolve(folder, gitdir)));
  return (await exists(common)) === undefined;
}

async function exists(path: string): Promise<{ modifiedAt: number } | undefined> {
  return stat(path).then(
    (entry) => (entry.isDirectory() ? { modifiedAt: entry.mtimeMs } : undefined),
    () => undefined,
  );
}

/** Commits on `branch` that the repository's checked-out HEAD doesn't have. */
async function unmergedCount(repo: string, branch: string | undefined): Promise<number> {
  if (branch === undefined) return 0;
  return git(repo, ["rev-list", "--count", `HEAD..refs/heads/${branch}`]).then(
    (count) => Number(count.trim()) || 0,
    () => 0,
  );
}

/**
 * The worktrees Klein made that no chat or workflow uses: every folder in
 * `root` (where Klein cuts them), and every `klein/…` worktree the local
 * projects' repositories list wherever it lives, less those `inUse` (the
 * folders chats and workflow runs work in, which may be a subfolder of one)
 * and those another Klein made (one whose data isn't in `self`). `others`
 * are the other Kleins' data folders on this computer: what their chats and
 * runs use is left out too, and a worktree that doesn't say who made it is
 * listed as maybe theirs (`unowned`), so it is only removed when asked.
 */
export async function findOrphans(
  root: string,
  projects: readonly Project[],
  inUse: readonly string[],
  self?: string,
  others: readonly string[] = [],
): Promise<OrphanWorktree[]> {
  // Git reports real paths; a root or a chat's folder reached through a symlink is compared the same way.
  const real = (path: string) => realpath(path).catch(() => resolve(path));
  const theirs = (await Promise.all(others.map(foldersUsedBy))).flat();
  const used = await Promise.all([...inUse, ...theirs].map(real));
  /** A worktree no Klein put its name to may be another one's, when there is another one. */
  const unowned = (owner: string | undefined) => (owner === undefined && others.length > 0 ? { unowned: true } : {});
  const candidates = new Map<string, { branch?: string; repo?: string; missing?: boolean }>();
  const names = await readdir(root, { withFileTypes: true }).catch(() => []);
  for (const entry of names) if (entry.isDirectory()) candidates.set(await real(join(root, entry.name)), {});
  // Git reports its paths with forward slashes, even on Windows: each goes through `real` before it's compared.
  const missingOwner = new Map<string, string>();

  // Which project each repository is, so an orphan can say where it came from.
  const repoProjects = new Map<string, string>();
  for (const project of projects) {
    if (project.connectionId !== undefined) continue;
    const top = await repoRoot(project.path);
    if (top === undefined) continue;
    const main = await real((await mainCheckout(top)) ?? top);
    if (!repoProjects.has(main)) repoProjects.set(main, project.id);
    const listing = await git(top, ["worktree", "list", "--porcelain"]).catch(() => "");
    const listed = parseWorktreeList(listing).slice(1);
    const common = listed.some((entry) => entry.prunable) ? await commonDir(top) : undefined;
    const owners = common !== undefined ? await missingOwners(common) : new Map<string, string>();
    for (const entry of listed) {
      if (entry.branch === undefined || !KLEIN_BRANCH.test(entry.branch)) continue;
      const path = await real(entry.path);
      const owner = entry.prunable ? owners.get(resolve(entry.path)) : undefined;
      if (owner !== undefined) missingOwner.set(path, owner);
      candidates.set(path, { branch: entry.branch, repo: main, ...(entry.prunable ? { missing: true } : {}) });
    }
  }

  const orphans: OrphanWorktree[] = [];
  for (const [path, known] of candidates) {
    if (used.some((dir) => within(dir, path))) continue;
    const folder = await exists(path);
    if (folder === undefined) {
      const owner = missingOwner.get(path);
      if (known.repo === undefined || madeElsewhere(owner, self)) continue;
      orphans.push({
        path,
        ...(known.branch !== undefined ? { branch: known.branch } : {}),
        repo: known.repo,
        ...(repoProjects.has(known.repo) ? { projectId: repoProjects.get(known.repo)! } : {}),
        dirty: false,
        unmerged: await unmergedCount(known.repo, known.branch),
        missing: true,
        ...unowned(owner),
      });
      continue;
    }
    const top = await repoRoot(path);
    const main = top !== undefined && (await real(top)) === path ? await mainCheckout(path) : undefined;
    const repo = main !== undefined ? await real(main) : undefined;
    if (repo === undefined) {
      // Not a worktree (any more): its repository moved or went, or it never was one.
      const gone = await repositoryGone(path);
      orphans.push({ path, dirty: true, unmerged: 0, detached: true, ...(gone ? { repoGone: true } : {}), modifiedAt: folder.modifiedAt });
      continue;
    }
    if (repo === path) continue;
    const owner = await worktreeOwner(path);
    if (madeElsewhere(owner, self)) continue;
    const branch = await git(path, ["symbolic-ref", "--quiet", "--short", "HEAD"]).then(
      (output) => output.trim() || undefined,
      () => undefined,
    );
    orphans.push({
      path,
      ...(branch !== undefined ? { branch } : {}),
      repo,
      ...(repoProjects.has(repo) ? { projectId: repoProjects.get(repo)! } : {}),
      dirty: await worktreeDirty(path),
      unmerged: await unmergedCount(repo, branch),
      ...unowned(owner),
      modifiedAt: folder.modifiedAt,
    });
  }
  return orphans.sort((a, b) => (b.modifiedAt ?? 0) - (a.modifiedAt ?? 0));
}

/**
 * Remove an orphaned worktree, and its branch when it is one of Klein's.
 * Without `force` it refuses one that holds work; with it, the work goes.
 * A folder whose repository is gone is only deleted from inside `root`.
 */
export async function removeOrphan(orphan: OrphanWorktree, root: string, force: boolean): Promise<void> {
  const losses = orphanLosses(orphan);
  if (losses !== undefined && !force) throw new Error(losses);
  if (orphan.detached) {
    if (!within(resolve(orphan.path), resolve(root)) || resolve(orphan.path) === resolve(root)) {
      throw new Error("Only worktrees in Klein's own folder can be deleted once their repository is gone.");
    }
    await rm(orphan.path, { recursive: true, force: true });
    return;
  }
  const repo = orphan.repo;
  if (repo === undefined) throw new Error("This worktree's repository is gone.");
  if (orphan.missing) {
    // Not `prune`, which would let go of every worktree whose folder is away, a person's own on an unplugged drive too.
    await git(repo, ["worktree", "remove", "--force", orphan.path]);
  } else {
    await git(repo, ["worktree", "remove", ...(force ? ["--force"] : []), orphan.path]);
  }
  if (orphan.branch !== undefined && KLEIN_BRANCH.test(orphan.branch)) {
    // Unmerged commits stay on their branch unless the person agreed to lose them.
    await git(repo, ["branch", force ? "-D" : "-d", orphan.branch]).catch(() => undefined);
  }
}
