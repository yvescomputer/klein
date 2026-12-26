/**
 * Keeps git from reading all of a folder's untracked files when it needn't.
 *
 * Untracked files are in no index, so git has nothing to compare them with:
 * every command given them reads them from start to end. That is nothing for
 * source files and a minute for a folder of video. What is here only says
 * which of them git can be spared, and says none whenever it isn't sure: for a
 * small folder, an unusual checkout, or anything that fails. The callers then
 * do what they would without it.
 */
import { randomBytes } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { lstat, mkdtemp, open, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { checkoutIdentity, git, repoMeta } from "./git.js";

/** Limits, which the tests move: small files take part there, and `Infinity` leaves git to read everything. */
export const sparing = {
  /** Less untracked content than this is read about as fast as it is reasoned about. */
  worthBytes: 16 * 1024 * 1024,
};

/** Config that changes how git walks, compares or stores a checkout in ways this file doesn't follow. A folder that ignores case is one (Windows, macOS): git may then add a file under another folder's spelling. */
const UNUSUAL_WHEN_ON = ["core.sparsecheckout", "core.splitindex", "core.fsmonitor", "core.untrackedcache", "core.ignorecase", "feature.manyfiles", "index.sparse"];
const UNUSUAL_WHEN_SET = /^(core\.worktree|extensions\.partialclone|remote\..*\.(promisor|partialclonefilter)|submodule\..*|attr\..*)$/;
/** Files git keeps in its folder while a merge, rebase, cherry-pick, revert or bisect is under way, or the index is split. */
const UNUSUAL_IN_GIT_DIR = /^(MERGE_HEAD|CHERRY_PICK_HEAD|REVERT_HEAD|BISECT_LOG|rebase-merge|rebase-apply|sequencer|modules|sharedindex\..*)$/;

const isOff = (value: string) => /^(false|no|off|0*)$/i.test(value);

/**
 * The repository's config when `cwd` is the root of an ordinary checkout with
 * nothing special going on; undefined for a subfolder, a linked worktree,
 * submodules, a sparse, partial or split checkout, or a merge in progress.
 */
export async function ordinaryConfig(cwd: string): Promise<Map<string, string> | undefined> {
  const meta = await repoMeta(cwd);
  if (meta === undefined || (await checkoutIdentity(cwd, meta)) === undefined) return undefined;
  const [inGitDir, submodules, listing] = await Promise.all([
    readdir(meta.gitDir),
    lstat(join(cwd, ".gitmodules")).then(() => true, () => false),
    git(cwd, ["config", "--list", "-z"]),
  ]);
  if (submodules || inGitDir.some((name) => UNUSUAL_IN_GIT_DIR.test(name))) return undefined;
  const config = new Map<string, string>();
  for (const entry of listing.split("\0")) {
    if (entry === "") continue;
    const line = entry.indexOf("\n");
    // A key with no value at all means true.
    config.set(line < 0 ? entry : entry.slice(0, line), line < 0 ? "true" : entry.slice(line + 1));
  }
  if (UNUSUAL_WHEN_ON.some((key) => !isOff(config.get(key) ?? "false"))) return undefined;
  for (const key of config.keys()) if (UNUSUAL_WHEN_SET.test(key)) return undefined;
  return config;
}

/** Stats of the untracked files among `paths`; those that are gone, or whose name isn't valid UTF-8, are left out. */
export async function statAll(cwd: string, paths: readonly string[]): Promise<Map<string, BigIntStats>> {
  const found = await pooled(paths, (path) =>
    // Git's output was decoded as UTF-8: a name with the replacement character may be another file's.
    path.includes("\uFFFD") ? Promise.resolve(undefined) : lstat(join(cwd, path), { bigint: true }).catch(() => undefined));
  const stats = new Map<string, BigIntStats>();
  paths.forEach((path, index) => {
    const info = found[index];
    if (info !== undefined) stats.set(path, info);
  });
  return stats;
}

/** Whether there is enough in `stats` for sparing git to pay off. */
export function worthSparing(stats: ReadonlyMap<string, BigIntStats>): boolean {
  let bytes = 0;
  for (const info of stats.values()) if (info.isFile()) bytes += Number(info.size);
  return bytes >= sparing.worthBytes;
}

/** The attributes git sees on each path that has any, as `name\0value\0`... */
export async function attributesOf(cwd: string, paths: readonly string[], env?: Record<string, string>): Promise<Map<string, string>> {
  const output = await git(cwd, ["check-attr", "-z", "-a", "--stdin"], { input: paths.map((path) => `${path}\0`).join(""), ...(env ? { env } : {}) });
  const tokens = output.split("\0");
  const attributes = new Map<string, string>();
  for (let i = 0; i + 2 < tokens.length; i += 3) {
    const path = tokens[i]!;
    attributes.set(path, `${attributes.get(path) ?? ""}${tokens[i + 1]}\0${tokens[i + 2]}\0`);
  }
  return attributes;
}

function hasAttribute(attributes: string, names: readonly string[]): boolean {
  const tokens = attributes.split("\0");
  for (let i = 0; i + 1 < tokens.length; i += 2) if (names.includes(tokens[i]!) && tokens[i + 1] !== "unset") return true;
  return false;
}

/** Whether git runs the file through a program or an encoding, so that what it stores says little about the file. */
export function isFiltered(attributes: string): boolean {
  return hasAttribute(attributes, ["filter", "ident", "working-tree-encoding"]);
}

/** Run `work` over `list`, a few at a time. */
export async function pooled<T, R>(list: readonly T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(list.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(16, list.length) }, async () => {
    while (next < list.length) {
      const at = next;
      next += 1;
      out[at] = await work(list[at]!);
    }
  }));
  return out;
}

/**
 * Of the untracked `paths`, those that cannot be the new half of a rename
 * from HEAD. Git pairs a deleted and a new file only if the smaller is at
 * least half the size of the larger, and only a deleted path's own new file
 * can turn out to be no deletion at all.
 */
export async function cannotPair(cwd: string, paths: readonly string[]): Promise<Map<string, BigIntStats>> {
  const spared = new Map<string, BigIntStats>();
  const stats = await statAll(cwd, paths);
  if (!worthSparing(stats)) return spared;
  const config = await ordinaryConfig(cwd);
  if (config === undefined) return spared;

  // "<modes and ids> D", then the path.
  const deleted = (await git(cwd, ["diff", "--no-ext-diff", "--raw", "--no-abbrev", "--no-renames", "--diff-filter=D", "-z", "HEAD", "--", "."])).split("\0");
  const gone = new Map<string, string>();
  for (let i = 0; i + 1 < deleted.length; i += 2) gone.set(deleted[i + 1]!, deleted[i]!.split(" ")[2]!);
  const sizes: bigint[] = [];
  if (gone.size > 0) {
    const ids = [...new Set(gone.values())];
    const found = (await git(cwd, ["cat-file", "--batch-check=%(objecttype) %(objectsize)"], { input: ids.map((id) => `${id}\n`).join("") })).split("\n").filter(Boolean);
    if (found.length !== ids.length) return spared;
    for (const line of found) {
      const [type, size] = line.split(" ");
      // A deleted submodule, or an object that isn't here.
      if (type !== "blob") return spared;
      sizes.push(BigInt(size!));
    }
    sizes.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  }
  /** Whether a file of `least` to `most` bytes is near enough in size to a deleted one. */
  const fits = (least: bigint, most: bigint) => {
    let low = 0;
    let high = sizes.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (sizes[middle]! * 2n < least) low = middle + 1;
      else high = middle;
    }
    return low < sizes.length && sizes[low]! <= most * 2n;
  };

  const me = process.getuid?.();
  const readable = paths.filter((path) => {
    const info = stats.get(path);
    // Folders, links and whatever git might fail to open are left for it to judge.
    return info !== undefined && info.isFile() && (info.mode & 0o400n) !== 0n && (me === undefined || info.uid === BigInt(me)) && !gone.has(path);
  });
  if (readable.length === 0) return spared;
  // Line endings may be converted on the way in, which at most halves a file.
  const endings = !isOff(config.get("core.autocrlf") ?? "false");
  const attributes = await attributesOf(cwd, readable);
  for (const path of readable) {
    const info = stats.get(path)!;
    const own = attributes.get(path) ?? "";
    if (isFiltered(own)) continue;
    const least = endings || hasAttribute(own, ["text", "crlf", "eol"]) ? info.size / 2n : info.size;
    if (!fits(least, info.size)) spared.set(path, info);
  }
  return spared;
}

/** Git calls a file binary for a NUL byte this early in it. */
const BINARY_WITHIN = 8000;

async function startsBinary(path: string): Promise<boolean> {
  const file = await open(path, "r").catch(() => undefined);
  if (file === undefined) return false;
  try {
    const start = Buffer.alloc(BINARY_WITHIN);
    const { bytesRead } = await file.read(start, 0, BINARY_WITHIN, 0);
    return start.subarray(0, bytesRead).includes(0);
  } catch {
    return false;
  } finally {
    await file.close().catch(() => undefined);
  }
}

/**
 * Of the untracked `paths`, those a diff would only say are new and binary:
 * the ones above that also start like a binary file, and whose attributes
 * don't ask for them to be shown any other way.
 */
export async function onlyBinary(cwd: string, paths: readonly string[]): Promise<Map<string, BigIntStats>> {
  const alone = [...(await cannotPair(cwd, paths))];
  if (alone.length === 0) return new Map();
  const attributes = await attributesOf(cwd, alone.map(([path]) => path));
  const binary = await pooled(alone, ([path]) => ((attributes.get(path) ?? "").split("\0").some((token, at) => at % 2 === 0 && token === "diff") ? Promise.resolve(false) : startsBinary(join(cwd, path))));
  return new Map(alone.filter((_, at) => binary[at]));
}

/**
 * Put `paths` in the scratch index of `env` with a few bytes standing in for
 * their contents, and run `body` with them there. To a diff they are added
 * binary files like any other, listed, counted and compared by name, that
 * share nothing with any file; git takes our word that they are up to date
 * and never opens them. The stand-in lives in a folder of its own, so
 * nothing is written into the repository.
 */
export async function withStandIns<T>(cwd: string, paths: ReadonlyMap<string, BigIntStats>, env: Record<string, string>, body: (env: Record<string, string>) => Promise<T>): Promise<T> {
  const objects = await mkdtemp(join(tmpdir(), "klein-objects-"));
  try {
    const content = `${randomBytes(16).toString("hex")}\0`;
    const id = (await git(cwd, ["hash-object", "-w", "--stdin"], { env: { GIT_OBJECT_DIRECTORY: objects }, input: content })).trim();
    await enterUnchanged(cwd, env, [...paths].map(([path, info]) => ({ path, id, mode: (info.mode & 0o100n) === 0n ? "100644" : "100755" })));
    const others = process.env["GIT_ALTERNATE_OBJECT_DIRECTORIES"];
    return await body({ ...env, GIT_ALTERNATE_OBJECT_DIRECTORIES: others ? `${objects}${delimiter}${others}` : objects });
  } finally {
    await rm(objects, { recursive: true, force: true });
  }
}

/** Add entries to the scratch index of `env`, marked so that git doesn't compare them with the files on disk. */
async function enterUnchanged(cwd: string, env: Record<string, string>, entries: readonly { path: string; id: string; mode: string }[]): Promise<void> {
  // The user's hooks have no business with a scratch index.
  const update = ["-c", "core.hooksPath=/dev/null", "update-index", "-z"];
  await git(cwd, [...update, "--index-info"], { env, input: entries.map(({ path, id, mode }) => `${mode} ${id} 0\t${path}\0`).join("") });
  await git(cwd, [...update, "--assume-unchanged", "--stdin"], { env, input: entries.map(({ path }) => `${path}\0`).join("") });
}
