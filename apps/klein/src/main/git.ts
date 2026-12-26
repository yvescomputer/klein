import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, type BigIntStats } from "node:fs";
import { copyFile, lstat, mkdir, readFile, rm, stat, utimes } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import type { FileChange } from "@klein-kit/core";
import type {
  BranchInfo,
  CreatedPr,
  FileDiff,
  FileDiffStatus,
  GitFile,
  GitStatus,
  MergeCommit,
  MergeConflict,
  MergeLane,
  MergePreview,
  MergeState,
  PrCheck,
  PrState,
} from "../shared/ipc.js";
import { cannotPair, onlyBinary, readTree, untrackedTree, withStandIns } from "./untracked.js";

/** Past this a single file's patch is cut, and past the total the rest are listed without one. */
const MAX_PATCH_BYTES = 256 * 1024;
const MAX_TOTAL_PATCH_BYTES = 4 * 1024 * 1024;

/**
 * Checkpoint commits need an identity, and the user's may not be configured.
 * They never land on a branch, so a fixed one is honest about who made them.
 */
const CHECKPOINT_IDENTITY = {
  GIT_AUTHOR_NAME: "Klein",
  GIT_AUTHOR_EMAIL: "checkpoints@klein.invalid",
  GIT_COMMITTER_NAME: "Klein",
  GIT_COMMITTER_EMAIL: "checkpoints@klein.invalid",
};

export class GitError extends Error {
  constructor(
    message: string,
    readonly stderr: string,
    readonly stdout = "",
  ) {
    super(message);
  }
}

/** git isn't installed, or isn't on PATH — not the same as "not a repository". */
export class GitMissingError extends GitError {
  constructor() {
    super("git isn't installed, or isn't on PATH.", "");
  }
}

/** More output than this from one command is an error (or, with a `limit`, cut short). */
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

/**
 * Network commands give up after this long without printing anything, rather
 * than spin until the app restarts. Push prints progress while it uploads, so
 * a big push (or an LFS hook) runs as long as it keeps moving; this also
 * leaves room for a credential manager's sign-in in the browser.
 */
const NETWORK_IDLE_MS = 300_000;
/** ...and after this long in all, moving or not. */
const NETWORK_MAX_MS = 30 * 60_000;

interface RunOptions {
  env?: Record<string, string>;
  /** Resolve with stdout even when git exits non-zero (e.g. `diff --exit-code`). */
  allowFailure?: boolean;
  input?: string;
  /** Stop reading after this many bytes of stdout and resolve with what arrived. */
  limit?: number;
  /**
   * Kill the command (and anything it started, like ssh) once it has printed
   * nothing for this long, or has run for `NETWORK_MAX_MS`.
   */
  idleMs?: number;
}

/**
 * Lines worth showing from a failed git command. git spreads the cause over
 * stderr and stdout (CONFLICT and "nothing to commit" arrive on stdout) and
 * pads it with hints; the argv is never echoed, as it can hold a commit message.
 */
export function gitErrorMessage(stderr: string, stdout: string, fallback: string): string {
  const noise =
    /^(hint:|Recorded preimage|Resolved '.*' using previous resolution|Auto-merging |To |Everything up-to-date|(Enumerating|Counting|Compressing|Writing) objects:|Delta compression|Total \d)/;
  // Progress meters redraw with \r; each redraw counts as a line of its own.
  const lines = [...stderr.split(/\r?\n|\r/), ...stdout.split(/\r?\n|\r/)]
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== "" && !noise.test(line.trim()));
  const causes = lines.filter((line) =>
    /^(fatal|error):|^\s*! \[|^CONFLICT|nothing to commit|no changes added|Please commit|Aborting/.test(line),
  );
  const shown = (causes.length > 0 ? causes : lines).slice(0, 4).map((line) => line.trim());
  return shown.length > 0 ? shown.join("\n") : fallback;
}

/** Total `git` subprocess spawns in this process (exported for performance tests). */
let spawnedGitCommands = 0;

export function gitSpawnCount(): number {
  return spawnedGitCommands;
}

export function resetGitSpawnCount(): void {
  spawnedGitCommands = 0;
}

/** Run a git or gh command, never letting it prompt on a terminal nobody can see. */
function run(command: string, cwd: string, args: string[], options: RunOptions): Promise<string> {
  if (command === "git") spawnedGitCommands += 1;
  return new Promise((resolvePromise, reject) => {
    // A command that may talk to the network runs in its own session: ssh then
    // can't reach a controlling terminal to ask about host keys or passphrases
    // (it fails, or uses SSH_ASKPASS), and the timeout can kill ssh with it.
    const detached = options.idleMs !== undefined && process.platform !== "win32";
    const child = spawn(command, args, {
      cwd,
      env: {
        ...process.env,
        // Never block on a credential or editor prompt nobody can see.
        GIT_TERMINAL_PROMPT: "0",
        GIT_EDITOR: "true",
        GH_PROMPT_DISABLED: "1",
        // Read-only commands (status above all) otherwise take .git/index.lock
        // to refresh stat info, failing the agent's own `git add` meanwhile.
        GIT_OPTIONAL_LOCKS: "0",
        LC_ALL: "C",
        ...options.env,
      },
      windowsHide: true,
      detached,
    });
    const limit = options.limit ?? MAX_OUTPUT_BYTES;
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let outBytes = 0;
    let errBytes = 0;
    let ended: "cut" | "overflow" | "idle" | "timeout" | undefined;
    const kill = () => {
      try {
        if (detached && child.pid !== undefined) process.kill(-child.pid, "SIGTERM");
        else child.kill("SIGTERM");
      } catch {
        // Already gone.
      }
    };
    let idle: ReturnType<typeof setTimeout> | undefined;
    const stall = () => {
      if (options.idleMs === undefined) return;
      clearTimeout(idle);
      idle = setTimeout(() => {
        ended ??= "idle";
        kill();
      }, options.idleMs);
    };
    stall();
    const timer =
      options.idleMs !== undefined
        ? setTimeout(() => {
            ended ??= "timeout";
            kill();
          }, NETWORK_MAX_MS)
        : undefined;
    const stopTimers = () => {
      clearTimeout(idle);
      clearTimeout(timer);
    };
    child.stdout.on("data", (chunk: Buffer) => {
      stall();
      if (ended !== undefined) return;
      const room = limit - outBytes;
      out.push(chunk.length > room ? chunk.subarray(0, room) : chunk);
      outBytes += Math.min(chunk.length, room);
      if (chunk.length >= room && (chunk.length > room || options.limit === undefined)) {
        ended = options.limit !== undefined ? "cut" : "overflow";
        kill();
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stall();
      if (errBytes < MAX_OUTPUT_BYTES) err.push(chunk);
      errBytes += chunk.length;
    });
    child.on("error", (error: NodeJS.ErrnoException) => {
      stopTimers();
      // Node reports a missing cwd as ENOENT too, as if git itself were missing.
      if (error.code === "ENOENT" && !existsSync(cwd)) {
        reject(new GitError(`The folder ${cwd} no longer exists.`, ""));
      } else if (error.code === "ENOENT" && command === "git") reject(new GitMissingError());
      else reject(new GitError(`${command} couldn't run: ${error.message}`, ""));
    });
    child.on("close", (code) => {
      stopTimers();
      const stdout = Buffer.concat(out).toString("utf8");
      const stderr = Buffer.concat(err).toString("utf8");
      if (ended === "cut") return resolvePromise(stdout);
      if (ended === "idle") {
        const minutes = Math.round((options.idleMs ?? 0) / 60_000);
        return reject(
          new GitError(`${command} ${args[0]} made no progress for ${minutes} minutes, so Klein stopped it. Check your network or SSH setup.`, stderr, stdout),
        );
      }
      if (ended === "timeout") {
        return reject(new GitError(`${command} ${args[0]} was still running after ${NETWORK_MAX_MS / 60_000} minutes, so Klein stopped it.`, stderr, stdout));
      }
      if (ended === "overflow") return reject(new GitError(`${command} ${args[0]} printed more than Klein can read.`, stderr));
      if (code !== 0 && !options.allowFailure) {
        const exit = code !== null ? ` (exit ${code})` : "";
        return reject(new GitError(gitErrorMessage(stderr, stdout, `${command} ${args[0]} failed${exit}.`), stderr, stdout));
      }
      resolvePromise(stdout);
    });
    // A command that exits before reading its input must not crash the app.
    child.stdin.on("error", () => undefined);
    child.stdin.end(options.input ?? "");
  });
}

export function git(cwd: string, args: string[], options: RunOptions = {}): Promise<string> {
  return run("git", cwd, args, options);
}

interface RepoMeta {
  root: string;
  prefix: string;
  gitDir: string;
  commonDir: string;
}

interface ConfigStamp {
  local: string;
  global: string;
}

interface CachedRepoConfig {
  stamp: ConfigStamp;
  remotes: string;
  remoteNames: string[];
  hasGithubRemote: boolean;
  pushDefault?: string;
  branchPushRemote: Map<string, string>;
  branchRemote: Map<string, string>;
}

const REPO_META_TTL_MS = 30_000;
const repoMetaCache = new Map<string, { at: number; meta: RepoMeta; rootIdentity: string | undefined }>();

/** Set only for an ordinary checkout: `cwd` is its root and .git a folder of its own. */
export async function checkoutIdentity(cwd: string, meta: RepoMeta): Promise<string | undefined> {
  if (resolve(meta.root) !== resolve(cwd) || resolve(meta.gitDir) !== join(resolve(cwd), ".git")
    || meta.commonDir !== meta.gitDir || process.env.GIT_DIR || process.env.GIT_WORK_TREE) return undefined;
  const info = await lstat(meta.gitDir, { bigint: true }).catch(() => undefined);
  return info?.isDirectory() ? `${info.dev}:${info.ino}:${info.uid}` : undefined;
}

// null means Git specifically ruled out a repository, undefined is inconclusive
// (e.g. --show-toplevel in a bare repo, where a branch can still be read).
type RepoProbe = RepoMeta | null | undefined;
const repoMetaInFlight = new Map<string, Promise<RepoProbe>>();
const repoConfigCache = new Map<string, CachedRepoConfig>();
/** Immutable commit-SHA -> tree-SHA cache for zero-write clean working-tree checkpoints. */
const commitTreeCache = new Map<string, string>();
const statusInFlight = new Map<string, Promise<GitStatus>>();
const diffInFlight = new Map<string, Promise<FileDiff[]>>();
const prInfoInFlight = new Map<string, Promise<Omit<BranchInfo, "branch">>>();

/** Clear cached git metadata/config lookups (for tests). */
export function clearGitCaches(): void {
  repoMetaCache.clear();
  repoConfigCache.clear();
  commitTreeCache.clear();
}

async function fileStampStr(path: string): Promise<string> {
  try {
    const info = await stat(path, { bigint: true });
    return `${info.ino}:${info.size}:${info.mtimeNs}`;
  } catch {
    return "missing";
  }
}

/**
 * Resolve repository root, subdir prefix, gitDir, and commonDir in a single
 * `git rev-parse` spawn, cached per `cwd` and verified via `stat(gitDir)`.
 */
async function probeRepo(cwd: string): Promise<RepoProbe> {
  const cached = repoMetaCache.get(cwd);
  if (cached !== undefined && Date.now() - cached.at < REPO_META_TTL_MS) {
    // Fast stat check (~0.02ms) catches deleted repos/worktrees immediately.
    const alive = await stat(cached.meta.gitDir).then(() => true, () => false);
    if (alive) return cached.meta;
    repoMetaCache.delete(cwd);
  }
  const pending = repoMetaInFlight.get(cwd);
  if (pending !== undefined) return pending;

  const probe = (async (): Promise<RepoProbe> => {
    try {
      const raw = await git(cwd, [
        "rev-parse",
        "--show-toplevel",
        "--git-dir",
        "--git-common-dir",
        "--show-prefix",
      ]);
      const lines = raw.replace(/\r\n/g, "\n").split("\n");
      const root = lines[0]?.trim() ?? "";
      const gitDirRaw = lines[1]?.trim() ?? "";
      const commonDirRaw = lines[2]?.trim() ?? "";
      const prefix = lines[3]?.trim() ?? "";
      if (!root || !gitDirRaw || !commonDirRaw) return undefined;
      const meta: RepoMeta = {
        root,
        prefix,
        gitDir: isAbsolute(gitDirRaw) ? gitDirRaw : resolve(cwd, gitDirRaw),
        commonDir: isAbsolute(commonDirRaw) ? commonDirRaw : resolve(cwd, commonDirRaw),
      };
      repoMetaCache.set(cwd, { at: Date.now(), meta, rootIdentity: await checkoutIdentity(cwd, meta) });
      return meta;
    } catch (error) {
      repoMetaCache.delete(cwd);
      if (error instanceof GitError && error.stderr.startsWith("fatal: not a git repository")) return null;
      return undefined;
    }
  })().finally(() => {
    if (repoMetaInFlight.get(cwd) === probe) repoMetaInFlight.delete(cwd);
  });

  repoMetaInFlight.set(cwd, probe);
  return probe;
}

export async function repoMeta(cwd: string): Promise<RepoMeta | undefined> {
  return (await probeRepo(cwd)) ?? undefined;
}

/** The repository `cwd` sits in, or undefined when it isn't one (or git is missing). */
export async function repoRoot(cwd: string): Promise<string | undefined> {
  return (await repoMeta(cwd))?.root;
}

async function gitPath(cwd: string, name: string): Promise<string> {
  if (name === "index") {
    const meta = await repoMeta(cwd);
    if (meta !== undefined) return join(meta.gitDir, "index");
  }
  const path = (await git(cwd, ["rev-parse", "--git-path", name])).trim();
  return isAbsolute(path) ? path : resolve(cwd, path);
}

async function repoConfig(cwd: string, meta: RepoMeta): Promise<CachedRepoConfig> {
  const localConfigPath = join(meta.commonDir, "config");
  const globalConfigPath = process.env["GIT_CONFIG_GLOBAL"] || join(homedir(), ".gitconfig");
  const [local, global] = await Promise.all([fileStampStr(localConfigPath), fileStampStr(globalConfigPath)]);
  const cached = repoConfigCache.get(meta.commonDir);
  if (cached !== undefined && cached.stamp.local === local && cached.stamp.global === global) {
    return cached;
  }
  const [remotes, configLines] = await Promise.all([
    git(cwd, ["remote", "-v"]).catch(() => ""),
    git(
      cwd,
      ["config", "--get-regexp", "^(remote\\.pushdefault|branch\\..*\\.(pushremote|remote))$"],
      { allowFailure: true },
    ).catch(() => ""),
  ]);
  const remoteNames = [
    ...new Set(remotes.split("\n").map((line) => line.split("\t")[0]?.trim() ?? "")),
  ].filter(Boolean);
  let pushDefault: string | undefined;
  const branchPushRemote = new Map<string, string>();
  const branchRemote = new Map<string, string>();
  for (const line of configLines.split("\n")) {
    if (!line) continue;
    const space = line.indexOf(" ");
    if (space <= 0) continue;
    const key = line.slice(0, space);
    const value = line.slice(space + 1).trim();
    if (!value) continue;
    const lowerKey = key.toLowerCase();
    if (lowerKey === "remote.pushdefault") {
      pushDefault = value;
    } else if (lowerKey.startsWith("branch.") && lowerKey.endsWith(".pushremote")) {
      branchPushRemote.set(key.slice("branch.".length, -".pushremote".length), value);
    } else if (lowerKey.startsWith("branch.") && lowerKey.endsWith(".remote")) {
      branchRemote.set(key.slice("branch.".length, -".remote".length), value);
    }
  }
  const entry: CachedRepoConfig = {
    stamp: { local, global },
    remotes,
    remoteNames,
    hasGithubRemote: /github\.com/.test(remotes),
    ...(pushDefault !== undefined ? { pushDefault } : {}),
    branchPushRemote,
    branchRemote,
  };
  repoConfigCache.set(meta.commonDir, entry);
  return entry;
}

function resolvePushRemote(config: CachedRepoConfig, branch: string): string | undefined {
  const names = config.remoteNames;
  const candidates = [
    config.branchPushRemote.get(branch),
    config.pushDefault,
    config.branchRemote.get(branch),
  ];
  const named = candidates.find((name) => name !== undefined && names.includes(name));
  if (named !== undefined) return named;
  if (names.length === 1) return names[0];
  return names.includes("origin") ? "origin" : undefined;
}

/** A scratch index, so snapshots never disturb what the user has staged. */
async function withTempIndex<T>(
  cwd: string,
  seed: "real" | "empty",
  body: (env: Record<string, string>) => Promise<T>,
): Promise<T> {
  const file = join(tmpdir(), `klein-index-${randomBytes(6).toString("hex")}`);
  try {
    if (seed === "real") {
      // Starting from the real index keeps its stat cache, so `add -A` only
      // re-hashes files that actually changed. Its age has to come along: git
      // compares the contents of files as new as their index, as an edit within
      // the same second can leave a file's size and times as they were, and a
      // copy that looked newer would hide that edit.
      const index = await gitPath(cwd, "index");
      // A new repository has none yet. Any other failure is one: from an empty
      // index, tracked files that are also ignored would look deleted.
      const info = await stat(index).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return undefined;
      });
      if (info !== undefined) {
        await copyFile(index, file);
        await utimes(file, info.atime, info.mtime);
      }
    }
    return await body({ GIT_INDEX_FILE: file });
  } finally {
    await rm(file, { force: true });
  }
}

/** Paths given to git exactly as written: no globs, no pathspec magic. */
const LITERAL = { GIT_LITERAL_PATHSPECS: "1" };

/**
 * Run `body` with a scratch index that has `untracked` in it as
 * intent-to-add, so that a diff lists them; git reads those files from disk,
 * each from start to end. `spare` names the ones it needn't read, which get a
 * stand-in instead. Should anything go wrong with those, git reads them all.
 */
async function withUntracked<T>(
  cwd: string,
  untracked: readonly string[],
  spare: (cwd: string, paths: readonly string[]) => Promise<Map<string, BigIntStats>>,
  body: (env: Record<string, string>) => Promise<T>,
): Promise<T> {
  const read = (paths: readonly string[], env: Record<string, string>) =>
    paths.length === 0
      ? Promise.resolve("")
      : git(cwd, ["add", "--intent-to-add", "--pathspec-from-file=-", "--pathspec-file-nul"], {
          env: { ...env, ...LITERAL },
          input: paths.map((path) => `${path}\0`).join(""),
        });
  const spared = await spare(cwd, untracked).catch(() => undefined);
  if (spared !== undefined && spared.size > 0) {
    try {
      return await withTempIndex(cwd, "real", (index) =>
        withStandIns(cwd, spared, index, async (env) => {
          await read(untracked.filter((path) => !spared.has(path)), env);
          return body(env);
        }));
    } catch {
      // Below, as if nothing had been spared.
    }
  }
  return withTempIndex(cwd, "real", async (env) => {
    await read(untracked, env);
    return body(env);
  });
}

/** Snapshots a chat keeps pinned past its turn records: in-flight turns and recent restores. */
const KEEP_RECENT_SNAPSHOTS = 8;

/** One ref per chat pins all its snapshots; see `Checkpoints`. */
function pinRef(chatId: string): string {
  return `refs/klein/snapshots/${chatId}`;
}

/** Where earlier versions pinned each snapshot under its own ref. */
function legacyRefs(chatId: string): string {
  return `refs/klein/checkpoints/${chatId}/`;
}

/** Serializes pin updates per chat inside this process; the ref update itself is compare-and-swap. */
const pinQueue = new Map<string, Promise<unknown>>();

function queued<T>(key: string, work: () => Promise<T>): Promise<T> {
  const next = (pinQueue.get(key) ?? Promise.resolve()).then(work, work);
  const settled = next.catch(() => undefined);
  pinQueue.set(key, settled);
  void settled.then(() => {
    if (pinQueue.get(key) === settled) pinQueue.delete(key);
  });
  return next;
}

/**
 * Working-tree snapshots, taken around every turn: they give an exact
 * per-turn diff regardless of what the provider reports, and a point to
 * restore files to. A snapshot is a tree object, written with a scratch
 * index so the user's staging is never touched. Scoped to `cwd`: paths
 * outside it keep whatever the index says.
 *
 * All of a chat's snapshots hang off one commit at `refs/klein/snapshots/<chat>`,
 * whose tree holds each snapshot as a subtree. That keeps them out of reach
 * of gc for as long as the chat needs them, while `git log --all`, lazygit
 * and tig show one commit per chat rather than two per turn; dropping a
 * subtree (pruning) lets gc reclaim what only it held.
 */
export class Checkpoints {
  private constructor(
    readonly cwd: string,
    readonly chatId: string,
  ) {}

  static async open(cwd: string, chatId: string): Promise<Checkpoints | undefined> {
    return (await repoRoot(cwd)) === undefined ? undefined : new Checkpoints(cwd, chatId);
  }

  /** Record the working tree as it is now; returns the snapshot's tree id, pinned for this chat. */
  async snapshot(label: string): Promise<string> {
    const { tree, pinned } = await this.capture(label);
    await pinned;
    return tree;
  }

  /**
   * Like `snapshot`, but resolves as soon as the tree is written, with
   * `pinned` settling once it is pinned: a turn's prompt needn't wait on the
   * pin, and an unpinned tree is safe from gc for its two-week grace anyway.
   * The pin is queued before this resolves, so `drop` always comes after it.
   */
  async capture(label: string): Promise<{ tree: string; pinned: Promise<void> }> {
    const tree = await this.#tree();
    return { tree, pinned: Checkpoints.#add(this.cwd, this.chatId, [tree], label) };
  }

  /** The working tree as a tree object, unpinned. */
  async #tree(): Promise<string> {
    // Fast path for a clean working tree (e.g., fresh worktrees or clean checkouts):
    // one read-only `git status --porcelain=v2 --branch` avoids copying `.git/index`,
    // running `git add -A`, and running `git write-tree` (3x fewer spawns, zero temp-file writes).
    const { clean, untracked } = await this.#cleanHeadTree();
    if (clean !== undefined) return clean;
    const scratch = <T>(body: (env: Record<string, string>) => Promise<T>) => withTempIndex(this.cwd, "real", body);
    return untracked ? untrackedTree(this.cwd, scratch) : scratch((env) => readTree(this.cwd, env));
  }

  /**
   * `clean` is `HEAD^{tree}` when the entire working tree and index match
   * `HEAD` with zero untracked files, and otherwise unset, to fall back to
   * scratch-index snapshotting; `untracked` says whether there are any.
   */
  async #cleanHeadTree(): Promise<{ clean?: string; untracked: boolean }> {
    try {
      const out = await git(this.cwd, ["status", "--porcelain=v2", "--branch", "--untracked-files=normal"]);
      let headOid: string | undefined;
      for (const line of out.split("\n")) {
        if (line === "") continue;
        if (line.startsWith("# branch.oid ")) {
          headOid = line.slice("# branch.oid ".length).trim();
          continue;
        }
        if (line.startsWith("#")) continue;
        // Any non-header line means staged, unstaged, untracked, or submodule changes exist.
        return { untracked: out.includes("\n? ") };
      }
      if (headOid === undefined || !/^[0-9a-f]{40,64}$/i.test(headOid)) return { untracked: false };
      const cached = commitTreeCache.get(headOid);
      if (cached !== undefined) return { clean: cached, untracked: false };
      const tree = (await git(this.cwd, ["rev-parse", `${headOid}^{tree}`])).trim();
      if (!/^[0-9a-f]{40,64}$/i.test(tree)) return { untracked: false };
      if (commitTreeCache.size > 512) {
        const oldest = commitTreeCache.keys().next().value;
        if (oldest !== undefined) commitTreeCache.delete(oldest);
      }
      commitTreeCache.set(headOid, tree);
      return { clean: tree, untracked: false };
    } catch {
      return { untracked: true };
    }
  }

  diff(from: string, to: string): Promise<FileDiff[]> {
    return diffBetween(this.cwd, [from, to]);
  }

  /**
   * Every path (relative to `cwd`) that the given turns changed, each turn
   * measured only against itself: what happened between turns — the user's
   * own edits — isn't counted. Renames count as both of their paths.
   */
  async changedPaths(turns: readonly { before: string; after: string }[]): Promise<string[]> {
    const paths = new Set<string>();
    for (const turn of turns) for (const name of await this.#changed(turn.before, turn.after)) paths.add(name);
    return [...paths].sort();
  }

  /** Of `paths`, those whose content now differs from `snapshot`: edited since it was taken. */
  changedSince(snapshot: string, paths: readonly string[]): Promise<string[]> {
    return this.editedBetween([{ from: snapshot, paths }]);
  }

  /**
   * Of each gap's `paths`, those that changed across it: from one snapshot
   * to another, or (no `to`) to the files as they are now. The gaps are
   * where edits outside the chat's turns happen — between turns, and since
   * the last — so this is what a restore would take back besides the turns'.
   */
  async editedBetween(gaps: readonly Gap[]): Promise<string[]> {
    const edited = new Set<string>();
    let now: string | undefined;
    for (const gap of gaps) {
      const open = gap.paths.filter((path) => !edited.has(path));
      // A queued turn's "before" is its predecessor's "after": nothing between them.
      if (open.length === 0 || gap.from === gap.to) continue;
      const changed = new Set(await this.#changed(gap.from, gap.to ?? (now ??= await this.#tree())));
      for (const path of open) if (changed.has(path)) edited.add(path);
    }
    return [...edited];
  }

  /** Paths (relative to `cwd`) that differ between two snapshots; a rename counts as both. */
  async #changed(from: string, to: string): Promise<string[]> {
    const names = await git(this.cwd, [
      "-c",
      "core.quotepath=off",
      "diff",
      "--name-only",
      "-z",
      "--no-renames",
      "--relative",
      from,
      to,
      "--",
      ".",
    ]);
    return names.split("\0").filter(Boolean);
  }

  /**
   * Make `paths` (relative to `cwd`) match `snapshot`: changed files are
   * rewritten, files missing from it are removed. Nothing else is touched,
   * ignored files least of all. Returns a snapshot of what was there before,
   * so the restore can itself be undone over the same paths.
   */
  async restore(snapshot: string, paths: readonly string[]): Promise<string> {
    const current = await this.snapshot("before restore");
    // A path in neither tree has nothing to restore, and git would reject it.
    const known = new Set([...(await this.#files(snapshot)), ...(await this.#files(current))]);
    const targets = paths.filter((path) => known.has(path));
    if (targets.length === 0) return current;
    await withTempIndex(this.cwd, "empty", async (env) => {
      // The scratch index holds the current tree, so `restore` sees every
      // file that exists now — including new untracked ones — as tracked and
      // deletes those missing from the target.
      await git(this.cwd, ["read-tree", current], { env });
      await git(
        this.cwd,
        ["restore", `--source=${snapshot}`, "--worktree", "--pathspec-from-file=-", "--pathspec-file-nul"],
        { env: { ...env, ...LITERAL }, input: targets.join("\0") },
      );
    });
    return current;
  }

  /** Files in a snapshot under `cwd`, relative to it. */
  async #files(snapshot: string): Promise<string[]> {
    const names = await git(this.cwd, ["-c", "core.quotepath=off", "ls-tree", "-r", "-z", "--name-only", snapshot, "--", "."]);
    return names.split("\0").filter(Boolean);
  }

  /**
   * Pin snapshots (trees, or commits from older versions) for `chatId`, e.g.
   * the ones a fork carries over from its source. Returns their tree ids.
   */
  static async pin(cwd: string, chatId: string, snapshots: readonly string[], label = "pinned"): Promise<string[]> {
    if (snapshots.length === 0) return [];
    // One call for all of them: a long chat's fork carries hundreds.
    const output = await git(cwd, ["rev-parse", ...snapshots.map((snapshot) => `${snapshot}^{tree}`)]);
    const trees = output.split("\n").filter(Boolean);
    await Checkpoints.#add(cwd, chatId, trees, label);
    return trees;
  }

  /** Add trees to the chat's pin. */
  static #add(cwd: string, chatId: string, trees: readonly string[], label: string): Promise<void> {
    return Checkpoints.#rewrite(cwd, chatId, (entries) => {
      const have = new Set(entries.map((entry) => entry.tree));
      const stamp = `${Date.now()}-${randomBytes(3).toString("hex")}`;
      const added = [...new Set(trees)]
        .filter((tree) => !have.has(tree))
        .map((tree, index) => ({ tree, name: `${stamp}-${index}-${label.replace(/[^\w.-]+/g, "-").slice(0, 60)}` }));
      return added.length === 0 ? undefined : [...entries, ...added];
    });
  }

  /**
   * Unpin snapshots nothing needs any more: those not in `keep` (the chat's
   * turn records and its undoable restore), apart from the most recent few,
   * which may belong to a turn still running.
   */
  static async prune(cwd: string, chatId: string, keep: ReadonlySet<string>): Promise<void> {
    await Checkpoints.#rewrite(cwd, chatId, (entries) => {
      const recent = new Set(
        [...entries]
          .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
          .slice(-KEEP_RECENT_SNAPSHOTS)
          .map((entry) => entry.name),
      );
      const kept = entries.filter((entry) => keep.has(entry.tree) || recent.has(entry.name));
      return kept.length === entries.length ? undefined : kept;
    });
    // Snapshots pinned one ref each by earlier versions.
    const legacy = await git(cwd, ["for-each-ref", "--format=%(objectname) %(refname)", legacyRefs(chatId)]).catch(() => "");
    const stale = legacy
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split(" "))
      .filter(([commit]) => commit !== undefined && !keep.has(commit))
      .map(([, ref]) => ref);
    if (stale.length > 0) {
      await git(cwd, ["update-ref", "--stdin"], { input: stale.map((ref) => `delete ${ref}\n`).join("") });
    }
  }

  /** Replace the chat's pin with the entries `edit` returns; undefined leaves it as it is. */
  static #rewrite(
    cwd: string,
    chatId: string,
    edit: (entries: { tree: string; name: string }[]) => { tree: string; name: string }[] | undefined,
  ): Promise<void> {
    const ref = pinRef(chatId);
    return queued(`${chatId}`, async () => {
      for (let attempt = 0; ; attempt += 1) {
        const old = (await git(cwd, ["rev-parse", "-q", "--verify", `${ref}^{commit}`], { allowFailure: true })).trim();
        const listing = old ? await git(cwd, ["ls-tree", "--full-tree", "-z", old]) : "";
        const entries = listing
          .split("\0")
          .filter(Boolean)
          .map((line) => {
            const [meta = "", name = ""] = line.split("\t");
            return { tree: meta.split(" ")[2] ?? "", name };
          })
          .filter((entry) => entry.tree !== "" && entry.name !== "");
        const next = edit(entries);
        if (next === undefined) return;
        const tree = (
          await git(cwd, ["mktree", "-z"], {
            input: next.map((entry) => `040000 tree ${entry.tree}\t${entry.name}\0`).join(""),
          })
        ).trim();
        const commit = (
          await git(cwd, ["commit-tree", tree, "-m", `klein checkpoints for chat ${chatId}`], {
            env: CHECKPOINT_IDENTITY,
          })
        ).trim();
        // Compare-and-swap: another Klein updating the same chat makes us start over.
        try {
          await git(cwd, ["update-ref", ref, commit, old]);
          return;
        } catch (error) {
          if (attempt >= 4) throw error;
        }
      }
    });
  }

  /** Unpin everything the chat held, once any pin already queued for it is done. */
  static drop(cwd: string, chatId: string): Promise<void> {
    return queued(chatId, () => Checkpoints.#drop(cwd, chatId));
  }

  static async #drop(cwd: string, chatId: string): Promise<void> {
    const refs = await git(cwd, [
      "for-each-ref",
      "--format=%(refname)",
      pinRef(chatId),
      legacyRefs(chatId),
    ]).catch(() => "");
    const lines = refs.split("\n").filter(Boolean);
    if (lines.length === 0) return;
    await git(cwd, ["update-ref", "--stdin"], {
      input: lines.map((ref) => `delete ${ref}\n`).join(""),
    }).catch(() => undefined);
  }
}

/** Snapshots on either side of a stretch of time, and the paths whose edits in it count. */
export interface Gap {
  from: string;
  /** Unset: the files as they are now. */
  to?: string;
  paths: readonly string[];
}

/**
 * Where `paths` could have been edited outside a chat's turns since the
 * first of `turns` began: between each two turns, and since the last. A
 * restore to before that first turn takes back every edit to its paths
 * made since, so each gap counts — apart from what the chat's last restore
 * (`last`) already took back. A path it put back lost every edit after the
 * turn it went back to, so for it only the earlier gaps count, and then
 * only edits made after that restore.
 */
export function outsideGaps(
  turns: readonly { turnId: string; before: string; after: string }[],
  paths: readonly string[],
  last?: { snapshot: string; paths: readonly string[]; turnId?: string; result?: string },
): Gap[] {
  const latest = turns[turns.length - 1];
  if (latest === undefined) return [];
  const result = last?.result;
  const restored = new Set(result !== undefined ? last?.paths : []);
  const untouched = paths.filter((path) => !restored.has(path));
  // Gaps before the turn the last restore went back to; none when that turn
  // came before all of these.
  const reach = result === undefined ? turns.length : Math.max(0, turns.findIndex((turn) => turn.turnId === last?.turnId));
  const gaps: Gap[] = [];
  for (let i = 0; i + 1 < turns.length; i += 1) {
    gaps.push({ from: turns[i]!.after, to: turns[i + 1]!.before, paths: i < reach ? paths : untouched });
  }
  if (last === undefined || result === undefined) gaps.push({ from: latest.after, paths });
  else gaps.push({ from: latest.after, to: last.snapshot, paths: untouched }, { from: result, paths });
  return gaps;
}

/** Raw status letters → the UI's file status. */
function statusOf(letter: string): FileDiffStatus {
  if (letter === "A" || letter === "C") return "added";
  if (letter === "D") return "deleted";
  if (letter === "R") return "renamed";
  return "modified";
}

/**
 * `git diff` between two revisions (or a revision and the working tree),
 * scoped to `cwd`. The file list comes from a compact listing first, so a
 * change set too big to show in full (a vendored tree with no .gitignore)
 * still lists every file; only the patches stop at the budget.
 */
async function diffBetween(cwd: string, revisions: string[], env?: Record<string, string>): Promise<FileDiff[]> {
  const common = [
    "-c",
    "core.quotepath=off",
    "diff",
    "--no-color",
    "--no-ext-diff",
    // Whatever the user's diff.noprefix / srcPrefix says, the parser reads a/ and b/.
    "--src-prefix=a/",
    "--dst-prefix=b/",
    "-M",
    "--relative",
  ];
  const listing = await git(cwd, [...common, "--raw", "--numstat", "-z", ...revisions, "--", "."], {
    ...(env ? { env } : {}),
  });
  const listed = parseDiffListing(listing);
  if (listed.length === 0) return [];
  const limit = MAX_TOTAL_PATCH_BYTES + MAX_PATCH_BYTES;
  const patch = await git(cwd, [...common, ...revisions, "--", "."], { ...(env ? { env } : {}), limit });
  const parsed = parseUnifiedDiff(patch);
  // Stopped reading mid-way: the last file's patch is incomplete.
  const last = parsed[parsed.length - 1];
  if (Buffer.byteLength(patch) >= limit - 4 && last !== undefined) parsed[parsed.length - 1] = { ...last, truncated: true };
  const byPath = new Map(parsed.map((file) => [file.path, file]));
  return listed.map((file) => {
    const full = byPath.get(file.path);
    if (full !== undefined) return { ...full, additions: file.additions, deletions: file.deletions };
    return { ...file, patch: "", ...(file.binary ? {} : { truncated: true }) };
  });
}

/** `git diff --raw --numstat -z`: every changed file with its status and line counts, no patches. */
export function parseDiffListing(output: string): FileDiff[] {
  const tokens = output.split("\0");
  const files: FileDiff[] = [];
  const counts: { additions: number; deletions: number; binary: boolean }[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i] ?? "";
    if (token === "") continue;
    if (token.startsWith(":")) {
      const letter = token.split(" ").pop()?.[0] ?? "M";
      if (letter === "R" || letter === "C") {
        const oldPath = tokens[i + 1] ?? "";
        const path = tokens[i + 2] ?? "";
        i += 2;
        files.push({ path, ...(letter === "R" ? { oldPath } : {}), status: statusOf(letter), additions: 0, deletions: 0, patch: "" });
      } else {
        files.push({ path: tokens[i + 1] ?? "", status: statusOf(letter), additions: 0, deletions: 0, patch: "" });
        i += 1;
      }
      continue;
    }
    // numstat: "adds\tdels\tpath", or "adds\tdels\t" followed by old and new paths.
    const [adds = "0", dels = "0", path = ""] = token.split("\t");
    if (path === "") i += 2;
    counts.push({ additions: Number(adds) || 0, deletions: Number(dels) || 0, binary: adds === "-" });
  }
  return files.map((file, index) => {
    const count = counts[index];
    if (count === undefined) return file;
    return { ...file, additions: count.additions, deletions: count.deletions, ...(count.binary ? { binary: true } : {}) };
  });
}

/**
 * A turn's changes as the agent reported them, for chats without
 * checkpoints: one entry per file, its path relative to the chat's folder,
 * and a file edited twice keeping both edits' hunks.
 */
export function reportedFiles(changes: FileChange[], cwd?: string): FileDiff[] {
  const byPath = new Map<string, FileDiff>();
  for (const change of changes) {
    const path = relativeTo(change.path, cwd);
    const patch = change.diff ?? "";
    const firstHunk = patch.search(/^@@/m);
    const hunks = firstHunk < 0 ? "" : patch.slice(firstHunk);
    let additions = 0;
    let deletions = 0;
    for (const line of hunks.split("\n")) {
      if (line.startsWith("+")) additions += 1;
      else if (line.startsWith("-")) deletions += 1;
    }
    const status: FileDiffStatus =
      change.kind === "create"
        ? "added"
        : change.kind === "delete"
          ? "deleted"
          : change.kind === "rename"
            ? "renamed"
            : "modified";
    const prior = byPath.get(path);
    if (prior === undefined) {
      byPath.set(path, {
        path,
        ...(change.fromPath !== undefined ? { oldPath: relativeTo(change.fromPath, cwd) } : {}),
        status,
        additions,
        deletions,
        patch,
      });
      continue;
    }
    byPath.set(path, {
      ...prior,
      // Created then edited is still new; anything then deleted is gone.
      status: prior.status === "added" && status !== "deleted" ? "added" : status,
      additions: prior.additions + additions,
      deletions: prior.deletions + deletions,
      patch: prior.patch === "" ? patch : hunks === "" ? prior.patch : `${prior.patch.replace(/\n$/, "")}\n${hunks}`,
    });
  }
  return [...byPath.values()];
}

/** A path inside `cwd` relative to it; anything else as given. */
function relativeTo(path: string, cwd: string | undefined): string {
  const base = cwd?.replace(/[\\/]+$/, "");
  if (base && (path.startsWith(`${base}/`) || path.startsWith(`${base}\\`))) return path.slice(base.length + 1);
  return path;
}

/** Split a multi-file unified diff into per-file entries with line counts. */
export function parseUnifiedDiff(patch: string): FileDiff[] {
  const files: FileDiff[] = [];
  let budget = MAX_TOTAL_PATCH_BYTES;
  // Scan chunk boundaries via indexOf instead of multiline lookahead regex split.
  const marker = "\ndiff --git ";
  let pos = patch.startsWith("diff --git ") ? 0 : patch.indexOf(marker);
  if (pos > 0) pos += 1;
  while (pos >= 0 && pos < patch.length) {
    const nextMarker = patch.indexOf(marker, pos + 11);
    const end = nextMarker < 0 ? patch.length : nextMarker + 1;
    const chunk = patch.slice(pos, end);
    pos = nextMarker < 0 ? -1 : nextMarker + 1;
    const lines = chunk.split("\n");
    const header = lines[0] ?? "";
    const match = /^diff --git (?:"?a\/)(.+?)"? (?:"?b\/)(.+?)"?$/.exec(header);
    let path = match?.[2] ?? headerPath(header.slice("diff --git ".length), lines);
    let oldPath: string | undefined;
    let status: FileDiffStatus = "modified";
    let binary = false;
    let additions = 0;
    let deletions = 0;
    let inHunk = false;
    for (let i = 1; i < lines.length; i += 1) {
      const line = lines[i]!;
      if (!inHunk) {
        if (line.startsWith("new file mode")) status = "added";
        else if (line.startsWith("deleted file mode")) status = "deleted";
        else if (line.startsWith("rename from ")) {
          status = "renamed";
          oldPath = line.slice("rename from ".length);
        } else if (line.startsWith("rename to ")) path = line.slice("rename to ".length);
        else if (line.startsWith("Binary files")) binary = true;
        else if (line.startsWith("@@")) inHunk = true;
        continue;
      }
      const ch = line.charCodeAt(0);
      if (ch === 43 /* + */) additions += 1;
      else if (ch === 45 /* - */) deletions += 1;
    }
    let body = chunk;
    let truncated = false;
    if (body.length > MAX_PATCH_BYTES || body.length > budget) {
      body = budget > 0 ? body.slice(0, Math.min(MAX_PATCH_BYTES, budget)) : "";
      truncated = true;
    }
    budget -= body.length;
    files.push({
      path,
      ...(oldPath !== undefined ? { oldPath } : {}),
      status,
      additions,
      deletions,
      patch: binary ? "" : body,
      ...(binary ? { binary } : {}),
      ...(truncated ? { truncated } : {}),
    });
  }
  return files;
}

/**
 * The path of a diff whose header lacks a/ and b/ (diff.noprefix, or an
 * agent's own diff): the `+++` line, else a header naming one path twice.
 */
function headerPath(rest: string, lines: string[]): string {
  const target = lines.find((line) => line.startsWith("+++ ") && line !== "+++ /dev/null");
  const source = lines.find((line) => line.startsWith("--- ") && line !== "--- /dev/null");
  const named = (target ?? source)?.slice(4).replace(/^"|"$/g, "");
  if (named !== undefined) {
    return named.startsWith("b/") && (source === undefined || source.slice(4).startsWith("a/")) ? named.slice(2) : named;
  }
  const half = (rest.length - 1) / 2;
  if (Number.isInteger(half) && rest[half] === " " && rest.slice(0, half) === rest.slice(half + 1)) return rest.slice(0, half);
  return rest;
}

// ---- status, staging, commits ------------------------------------------------------

export function status(cwd: string): Promise<GitStatus> {
  const pending = statusInFlight.get(cwd);
  if (pending !== undefined) return pending;
  const runStatus = statusUncached(cwd).finally(() => {
    if (statusInFlight.get(cwd) === runStatus) statusInFlight.delete(cwd);
  });
  statusInFlight.set(cwd, runStatus);
  return runStatus;
}

async function statusUncached(cwd: string): Promise<GitStatus> {
  const meta = await repoMeta(cwd);
  if (meta === undefined) {
    const missing = await git(cwd, ["--version"]).then(
      () => false,
      (error: unknown) => error instanceof GitMissingError,
    );
    return { isRepo: false, files: [], canCreatePr: false, ...(missing ? { gitMissing: true } : {}) };
  }
  const { root, prefix } = meta;
  // Porcelain paths are relative to the repository root, whatever the
  // config says; the rest of the panel speaks paths relative to `cwd`.
  const relative = (path: string): string | undefined =>
    path.startsWith(prefix) ? path.slice(prefix.length) : undefined;
  const [output, config] = await Promise.all([
    git(cwd, [
      "-c",
      "core.quotepath=off",
      "status",
      "--porcelain=v1",
      "-z",
      "--branch",
      "--untracked-files=all",
      "--",
      ".",
    ]),
    repoConfig(cwd, meta),
  ]);
  const entries = output.split("\0");
  const files: GitFile[] = [];
  let branch: string | undefined;
  let upstream: string | undefined;
  let ahead: number | undefined;
  let behind: number | undefined;
  let noCommits = false;
  let upstreamGone = false;
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (!entry) continue;
    if (entry.startsWith("## ")) {
      // "main...origin/main [ahead 1, behind 2]", "No commits yet on main",
      // "HEAD (no branch)". Branch names may contain dots, so split on "...".
      noCommits = entry.startsWith("## No commits yet on ");
      let head = entry.slice(3).replace(/^No commits yet on /, "");
      const bracket = / \[(.*)\]$/.exec(head);
      const counts = bracket?.[1] ?? "";
      if (bracket) head = head.slice(0, bracket.index);
      const [local, remote] = head.split("...");
      branch = head.startsWith("HEAD (no branch)") ? "detached" : local;
      upstream = remote;
      const aheadMatch = /ahead (\d+)/.exec(counts);
      const behindMatch = /behind (\d+)/.exec(counts);
      // "[gone]": the remote branch was deleted (say, after its PR merged), so
      // there is nothing to count against and a push would recreate it.
      if (upstream !== undefined && counts === "gone") upstreamGone = true;
      else if (upstream !== undefined) {
        ahead = aheadMatch ? Number(aheadMatch[1]) : 0;
        behind = behindMatch ? Number(behindMatch[1]) : 0;
      }
      continue;
    }
    const code = entry.slice(0, 2);
    const path = relative(entry.slice(3));
    let oldPath: string | undefined;
    if (code[0] === "R" || code[0] === "C") {
      // A rename's source may lie outside the folder; then it isn't ours to show.
      oldPath = relative(entries[i + 1] ?? "");
      i += 1;
    }
    if (path === undefined) continue;
    const untracked = code === "??";
    files.push({
      path,
      ...(oldPath !== undefined ? { oldPath } : {}),
      code,
      untracked,
      staged: !untracked && code[0] !== " ",
      unstaged: untracked || code[1] !== " ",
    });
  }
  const names = config.remoteNames;
  // Only a first push picks the remote; after that the upstream says where.
  const remote =
    branch !== undefined && branch !== "detached" && upstream === undefined
      ? resolvePushRemote(config, branch)
      : undefined;
  const canCreatePr = config.hasGithubRemote && (await hasGh());
  const [pairedFiles, defaultBranch] = await Promise.all([
    pairRenames(cwd, files),
    canCreatePr ? remoteDefaultBranch(cwd, upstream?.split("/")[0] ?? remote, meta) : Promise.resolve(undefined),
  ]);
  return {
    isRepo: true,
    root,
    ...(branch !== undefined ? { branch } : {}),
    ...(upstream !== undefined ? { upstream } : {}),
    ...(ahead !== undefined ? { ahead } : {}),
    ...(behind !== undefined ? { behind } : {}),
    ...(upstreamGone ? { upstreamGone } : {}),
    files: pairedFiles,
    ...(noCommits ? { noCommits } : {}),
    hasRemote: names.length > 0,
    ...(remote !== undefined ? { pushRemote: remote } : {}),
    ...(defaultBranch !== undefined ? { defaultBranch } : {}),
    canCreatePr,
  };
}

/**
 * git status lists a rename it hasn't staged as a deletion plus a new file,
 * where the diff (and so the panel) shows one renamed row. Fold such pairs
 * into one entry, as status does for a staged rename, so counts agree and
 * staging or discarding the row takes both halves.
 */
async function pairRenames(cwd: string, files: GitFile[]): Promise<GitFile[]> {
  const gone = files.filter((file) => file.code === " D" || file.code === "D ");
  const fresh = files.filter((file) => file.untracked || (file.code[0] === "A" && file.code[1] !== "D"));
  if (gone.length === 0 || fresh.length === 0) return files;
  const untracked = fresh.filter((file) => file.untracked).map((file) => file.path);
  const listing = await withUntracked(cwd, untracked, cannotPair, (env) =>
    git(cwd, ["diff", "--no-ext-diff", "--raw", "-z", "-M", "--diff-filter=R", "--relative", "HEAD", "--", "."], { env }),
  ).catch(() => "");
  // One path can be listed twice (a staged deletion plus an untracked file
  // after `git rm --cached`), so look each half up in its own group and swap
  // entries by identity, not by path.
  const goneByPath = new Map(gone.map((file) => [file.path, file]));
  const freshByPath = new Map(fresh.map((file) => [file.path, file]));
  const replaced = new Map<GitFile, GitFile>();
  const folded = new Set<GitFile>();
  for (const pair of parseDiffListing(listing)) {
    const old = pair.oldPath !== undefined ? goneByPath.get(pair.oldPath) : undefined;
    const added = freshByPath.get(pair.path);
    if (old === undefined || added === undefined || folded.has(old) || replaced.has(added)) continue;
    replaced.set(added, {
      ...added,
      oldPath: old.path,
      staged: added.staged || old.staged,
      unstaged: added.unstaged || old.unstaged,
    });
    folded.add(old);
  }
  return files.filter((file) => !folded.has(file)).map((file) => replaced.get(file) ?? file);
}

/** The branch a remote's HEAD points at (its default branch), when the clone recorded it. */
export async function remoteDefaultBranch(
  cwd: string,
  remote: string | undefined,
  knownMeta?: RepoMeta,
): Promise<string | undefined> {
  if (remote === undefined) return undefined;
  // Fast path: read loose symbolic ref directly without spawning git.
  const meta = knownMeta ?? (await repoMeta(cwd));
  if (meta !== undefined) {
    const loose = await readFile(join(meta.commonDir, "refs", "remotes", remote, "HEAD"), "utf8").catch(() => undefined);
    if (loose !== undefined) {
      const trimmed = loose.trim();
      const targetPrefix = `ref: refs/remotes/${remote}/`;
      if (trimmed.startsWith(targetPrefix)) return trimmed.slice(targetPrefix.length) || undefined;
    }
  }
  const ref = (await git(cwd, ["symbolic-ref", "--quiet", "--short", `refs/remotes/${remote}/HEAD`]).catch(() => "")).trim();
  return ref.startsWith(`${remote}/`) ? ref.slice(remote.length + 1) : undefined;
}

let ghAvailable: Promise<boolean> | undefined;
/** Whether gh is installed. Only a yes is remembered, so installing it mid-session is noticed. */
function hasGh(): Promise<boolean> {
  ghAvailable ??= new Promise<boolean>((resolvePromise) => {
    execFile("gh", ["--version"], { windowsHide: true }, (error) => resolvePromise(!error));
  }).then((found) => {
    if (!found) ghAvailable = undefined;
    return found;
  });
  return ghAvailable;
}

/**
 * Everything that differs from HEAD, untracked files included. Untracked
 * files go into a scratch index as intent-to-add, so git reads them straight
 * from disk: nothing is hashed into .git/objects, and the user's real index
 * never gets `git add -N` marks. A staged change the working tree has since
 * undone is listed too, with its staged diff: a commit would still take it.
 */
export function workingDiff(cwd: string): Promise<FileDiff[]> {
  const pending = diffInFlight.get(cwd);
  if (pending !== undefined) return pending;
  const runDiff = workingDiffUncached(cwd).finally(() => {
    if (diffInFlight.get(cwd) === runDiff) diffInFlight.delete(cwd);
  });
  diffInFlight.set(cwd, runDiff);
  return runDiff;
}

async function workingDiffUncached(cwd: string): Promise<FileDiff[]> {
  if ((await repoMeta(cwd)) === undefined) return [];
  const [hasHead, untracked] = await Promise.all([
    git(cwd, ["rev-parse", "--verify", "HEAD"]).then(
      () => true,
      () => false,
    ),
    git(cwd, ["ls-files", "-z", "--others", "--exclude-standard", "--", "."]),
  ]);
  const base = hasHead ? "HEAD" : (await git(cwd, ["hash-object", "-t", "tree", "--stdin"], { input: "" })).trim();
  // When there are no untracked files (common case), skip copying `.git/index` to a temp index
  // and run the read-only diff and staged-file check directly in parallel.
  const [files, stagedRaw] = await Promise.all([
    untracked === ""
      ? diffBetween(cwd, [base])
      : withUntracked(cwd, untracked.split("\0").filter(Boolean), hasHead ? onlyBinary : () => Promise.resolve(new Map()), (env) => diffBetween(cwd, [base], env)),
    git(cwd, ["diff", "--cached", "--name-only", "-z", "--relative", base, "--", "."]),
  ]);
  const listed = new Set(files.flatMap((file) => (file.oldPath !== undefined ? [file.path, file.oldPath] : [file.path])));
  const staged = stagedRaw.split("\0").filter(Boolean);
  if (staged.every((path) => listed.has(path))) return files;
  const hidden = (await diffBetween(cwd, ["--cached", base])).filter(
    (file) => !listed.has(file.path) && (file.oldPath === undefined || !listed.has(file.oldPath)),
  );
  return [...files, ...hidden];
}

/**
 * The paths a request names, plus the other half of any rename among them,
 * so a renamed file is staged, unstaged or discarded as one change.
 */
function withRenames(paths: readonly string[], files: readonly GitFile[]): string[] {
  const out = new Set(paths);
  for (const file of files) {
    if (file.oldPath === undefined) continue;
    if (out.has(file.path)) out.add(file.oldPath);
    else if (out.has(file.oldPath)) out.add(file.path);
  }
  return [...out];
}

export async function stage(cwd: string, paths: string[], staged: boolean): Promise<void> {
  if (paths.length === 0) return;
  const all = withRenames(paths, (await status(cwd)).files);
  if (staged) await git(cwd, ["add", "-A", "--", ...all], { env: LITERAL });
  else {
    await git(cwd, ["restore", "--staged", "--", ...all], { env: LITERAL }).catch(() =>
      git(cwd, ["rm", "--cached", "-r", "-q", "--", ...all], { env: LITERAL }),
    );
  }
}

/** Throw away changes: tracked files go back to HEAD, untracked ones are deleted. */
export async function discard(cwd: string, paths: string[]): Promise<void> {
  if (paths.length === 0) return;
  const current = await status(cwd);
  const all = withRenames(paths, current.files);
  // A path can be listed twice: after `git rm --cached` it's both a staged
  // deletion and an untracked file, and HEAD has to bring it back.
  const entries = (path: string) => current.files.filter((file) => file.path === path);
  const untracked = all.filter((path) => {
    const listed = entries(path);
    return listed.length > 0 && listed.every((file) => file.untracked);
  });
  const added = all.filter((path) => entries(path).some((file) => file.code[0] === "A"));
  // Everything else, a rename's old path included, comes back from HEAD.
  const tracked = all.filter((path) => !untracked.includes(path) && !added.includes(path));
  if (added.length > 0) {
    await git(cwd, ["rm", "-f", "-q", "--", ...added], { env: LITERAL });
  }
  if (tracked.length > 0) {
    await git(cwd, ["restore", "--source=HEAD", "--staged", "--worktree", "--", ...tracked], { env: LITERAL });
  }
  for (const path of untracked) {
    await rm(resolve(cwd, path), { force: true, recursive: true });
  }
}

export async function commit(cwd: string, message: string, all: boolean): Promise<void> {
  if (!message.trim()) throw new Error("Write a commit message first.");
  if (all) await git(cwd, ["add", "-A", "--", "."]);
  const staged = await git(cwd, ["diff", "--cached", "--name-only", "-z"]);
  if (staged === "") throw new Error("Nothing to commit. The changes may already be committed.");
  await git(cwd, ["commit", "-m", message]);
}

export async function push(cwd: string): Promise<string> {
  const current = await status(cwd);
  if (current.branch === undefined || current.branch === "detached") {
    throw new Error("Check out a branch before pushing.");
  }
  if (current.upstream === undefined && current.pushRemote === undefined) {
    throw new Error(
      current.hasRemote === true
        ? "There are several remotes and none is named origin. Pick one with git config remote.pushDefault <name>."
        : "This repository has no remote to push to. Add one with git remote add origin <url>.",
    );
  }
  const args =
    current.upstream === undefined
      ? ["push", "--progress", "--set-upstream", current.pushRemote!, current.branch]
      : ["push", "--progress"];
  // --progress keeps git reporting while it uploads (stderr isn't a terminal),
  // which is what tells a slow push from a stuck one.
  await git(cwd, args, { idleMs: NETWORK_IDLE_MS });
  return current.branch;
}

/**
 * Open a PR with gh, against `base` when given (else the repository's
 * default branch). A branch that already has an open PR gets that one back.
 */
export async function createPr(cwd: string, title: string, body: string, base?: string): Promise<CreatedPr> {
  const stdout = await run(
    "gh",
    cwd,
    [
      "pr",
      "create",
      "--title",
      title || "Changes from Klein",
      "--body",
      body,
      ...(base !== undefined ? ["--base", base] : []),
    ],
    { idleMs: NETWORK_IDLE_MS },
  ).catch((error: unknown) => {
    const existing = error instanceof GitError ? existingPr(`${error.stderr}\n${error.stdout}`) : undefined;
    if (existing === undefined) throw error;
    return existing;
  });
  return typeof stdout === "string" ? { url: stdout.trim().split("\n").pop() ?? "", existed: false } : stdout;
}

/** gh's "a pull request for branch … already exists:" refusal, read for the PR it names. */
export function existingPr(output: string): CreatedPr | undefined {
  const match = /already exists:?\s*(https:\/\/\S+\/pull\/\d+)/.exec(output);
  return match?.[1] !== undefined ? { url: match[1], existed: true } : undefined;
}

interface GhCheck {
  __typename?: string;
  /** CheckRun. */
  name?: string;
  /** StatusContext. */
  context?: string;
  status?: string;
  conclusion?: string;
  /** StatusContext (commit statuses) report `state` instead of status/conclusion. */
  state?: string;
}

interface GhPr {
  number?: number;
  state?: string;
  mergeable?: string;
  statusCheckRollup?: GhCheck[];
}

const FAILED = new Set(["FAILURE", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE", "ERROR"]);

/** `gh pr view --json number,state,mergeable,statusCheckRollup` → the badge's state. */
export function prStateOf(pr: GhPr): PrState {
  if (pr.state === "MERGED") return "merged";
  if (pr.state === "CLOSED") return "closed";
  if (pr.state !== "OPEN") return "none";
  const checks = pr.statusCheckRollup ?? [];
  if (pr.mergeable === "CONFLICTING" || checks.some((c) => FAILED.has(c.conclusion ?? c.state ?? ""))) {
    return "failing";
  }
  const pending = checks.some((c) =>
    c.__typename === "StatusContext" || c.state !== undefined
      ? c.state === "PENDING" || c.state === "EXPECTED"
      : c.status !== "COMPLETED",
  );
  return pending ? "pending" : "open";
}

const PASSED = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);

/** A check's own state, named, for the ticks beside a branch. Unnamed ones are dropped. */
export function prChecksOf(checks: GhCheck[] | undefined): PrCheck[] {
  const out: PrCheck[] = [];
  const seen = new Set<string>();
  for (const check of checks ?? []) {
    const name = (check.name ?? check.context ?? "").trim();
    if (name === "" || seen.has(name)) continue;
    seen.add(name);
    const conclusion = check.conclusion ?? check.state ?? "";
    const state: PrCheck["state"] = FAILED.has(conclusion)
      ? "failed"
      : (check.__typename === "StatusContext" || check.state !== undefined
            ? conclusion === "PENDING" || conclusion === "EXPECTED" || conclusion === ""
            : check.status !== "COMPLETED") && !PASSED.has(conclusion)
        ? "pending"
        : "passed";
    out.push({ name, state });
    if (out.length === 8) break;
  }
  return out;
}

/** The checked-out branch; undefined outside a repo or on a detached HEAD. */
export async function currentBranch(cwd: string): Promise<string | undefined> {
  // Sidebar refreshes outlive the metadata TTL. At an ordinary checkout root
  // the paths are fixed as long as .git is still a directory. Keep reading
  // HEAD afresh. Subdirectories and linked worktrees still need discovery.
  const known = repoMetaCache.get(cwd);
  const local = known?.rootIdentity !== undefined && Date.now() - known.at >= REPO_META_TTL_MS
    && await checkoutIdentity(cwd, known.meta) === known.rootIdentity;
  const meta = local ? known.meta : await probeRepo(cwd);
  if (meta === null) return undefined;
  if (meta !== undefined) {
    const head = (await readFile(join(meta.gitDir, "HEAD"), "utf8").catch(() => "")).trim();
    if (head.startsWith("ref: refs/heads/")) {
      const branch = head.slice("ref: refs/heads/".length);
      if (branch !== "") {
        // Verify the loose ref exists (avoids misreporting an unborn branch before first commit).
        const exists = await stat(join(meta.commonDir, "refs", "heads", branch)).then(() => true, () => false);
        if (exists) return branch;
      }
    } else if (/^[0-9a-f]{40}([0-9a-f]{24})?$/i.test(head)) {
      return undefined;
    }
  }
  const branch = (await git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]).catch(() => "")).trim();
  return branch === "" || branch === "HEAD" ? undefined : branch;
}

/** The checked-out branch's PR, as the badge shows it (single-flight deduplicated per cwd). */
export function prInfo(cwd: string): Promise<Omit<BranchInfo, "branch">> {
  const pending = prInfoInFlight.get(cwd);
  if (pending !== undefined) return pending;
  const runPr = (async (): Promise<Omit<BranchInfo, "branch">> => {
    const pr = await new Promise<GhPr | undefined>((resolvePromise) => {
      execFile(
        "gh",
        ["pr", "view", "--json", "number,state,mergeable,statusCheckRollup"],
        { cwd, timeout: 15_000, windowsHide: true, env: { ...process.env, GH_PROMPT_DISABLED: "1" } },
        (error, stdout) => {
          // No PR for the branch, gh missing or signed out: all just "no PR" here.
          if (error) return resolvePromise(undefined);
          try {
            resolvePromise(JSON.parse(stdout) as GhPr);
          } catch {
            resolvePromise(undefined);
          }
        },
      );
    });
    if (!pr) return { pr: "none" };
    const checks = prChecksOf(pr.statusCheckRollup);
    return {
      pr: prStateOf(pr),
      ...(typeof pr.number === "number" ? { prNumber: pr.number } : {}),
      ...(checks.length > 0 ? { checks } : {}),
    };
  })().finally(() => {
    if (prInfoInFlight.get(cwd) === runPr) prInfoInFlight.delete(cwd);
  });
  prInfoInFlight.set(cwd, runPr);
  return runPr;
}

/** The checked-out branch and its PR, if any; undefined outside a repo or on a detached HEAD. */
export async function branchInfo(cwd: string): Promise<BranchInfo | undefined> {
  const branch = await currentBranch(cwd);
  return branch === undefined ? undefined : { branch, ...(await prInfo(cwd)) };
}

// ---- worktrees ------------------------------------------------------------------------

/** Cut a new branch and worktree from `cwd`'s HEAD; returns where it lives. */
export async function addWorktree(
  cwd: string,
  directory: string,
  branch: string,
): Promise<{ path: string; base: string }> {
  const root = await repoRoot(cwd);
  if (root === undefined) throw new Error("Worktrees need a git repository.");
  // Without this, a repository with no commits fails below with git's own three lines.
  const head = await git(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"], { allowFailure: true });
  if (!head.trim()) throw new Error("Make a first commit: the worktree is cut from it.");
  const base = (await git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
  if (base === "HEAD") throw new Error("Check out a branch first: the worktree is cut from it.");
  await mkdir(resolve(directory, ".."), { recursive: true });
  await git(root, ["worktree", "add", "-b", branch, directory, "HEAD"]);
  // The project may be a folder inside the repository; the chat runs in the
  // same folder inside the worktree.
  const prefix = (await git(cwd, ["rev-parse", "--show-prefix"])).trim();
  return { path: prefix ? join(directory, prefix) : directory, base };
}

/**
 * A worktree for a branch whose earlier one was deleted: the branch checked
 * out again, commits and all, or cut afresh from HEAD when it is gone too
 * (`fresh`). `base` is the branch it was first cut from, when the branch
 * still exists.
 */
export async function reopenWorktree(
  cwd: string,
  directory: string,
  branch: string,
  base: string,
): Promise<{ path: string; base: string; fresh: boolean }> {
  const root = await repoRoot(cwd);
  if (root === undefined) throw new Error("Worktrees need a git repository.");
  const exists = await git(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).then(
    () => true,
    () => false,
  );
  if (!exists) return { ...(await addWorktree(cwd, directory, branch)), fresh: true };
  // Git still lists a worktree deleted by hand, and won't check its branch out twice.
  await git(root, ["worktree", "prune"]).catch(() => undefined);
  await mkdir(resolve(directory, ".."), { recursive: true });
  await git(root, ["worktree", "add", directory, branch]);
  const prefix = (await git(cwd, ["rev-parse", "--show-prefix"])).trim();
  return { path: prefix ? join(directory, prefix) : directory, base, fresh: false };
}

/**
 * Whether a worktree holds uncommitted work anywhere — not just in the
 * project's folder, as a chat in a subfolder project often edits siblings.
 * When git can't tell, it counts as dirty.
 */
export async function worktreeDirty(worktreePath: string): Promise<boolean> {
  const top = await repoRoot(worktreePath);
  if (top === undefined) return true;
  const output = await git(top, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]).catch(() => undefined);
  return output !== "";
}

/** What deleting a worktree chat left on disk, and why. */
export interface WorktreeLeftovers {
  /** The worktree has uncommitted work (or couldn't be checked), so it stays. */
  worktree?: string;
  /** The branch has commits its base doesn't, so it stays. */
  branch?: string;
}

/**
 * Remove a worktree and its branch, but only what holds nothing unsaved: a
 * worktree with uncommitted work anywhere stays, as does a branch that isn't
 * merged. Returns what was kept.
 */
export async function removeWorktree(projectPath: string, worktreePath: string, branch: string): Promise<WorktreeLeftovers> {
  const root = await repoRoot(projectPath);
  if (root === undefined) return {};
  const top = (await repoRoot(worktreePath)) ?? (existsSync(worktreePath) ? worktreePath : undefined);
  if (top === undefined) {
    // Already deleted by hand: forget it, then see to the branch.
    await git(root, ["worktree", "prune"]).catch(() => undefined);
  } else {
    if (await worktreeDirty(top)) return { worktree: top, branch };
    // No --force: git still refuses if something changed since the check.
    const removed = await git(root, ["worktree", "remove", top]).then(
      () => true,
      () => false,
    );
    if (!removed) return { worktree: top, branch };
  }
  // Gone already (deleted by hand, or by removing a fork sharing this worktree).
  const exists = await git(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).then(
    () => true,
    () => false,
  );
  if (!exists) return {};
  // Only a branch whose work is merged goes quietly; anything else is kept.
  const deleted = await git(root, ["branch", "-d", branch]).then(
    () => true,
    () => false,
  );
  return deleted ? {} : { branch };
}

/**
 * Merge a worktree's branch into its base in the main checkout. Refuses when
 * the worktree has uncommitted work, which the merge would silently leave out.
 */
export async function mergeWorktree(
  projectPath: string,
  worktreePath: string,
  branch: string,
  base: string,
): Promise<string> {
  if (await worktreeDirty(worktreePath)) {
    throw new Error("Commit the worktree's changes first — the merge only takes committed work.");
  }
  const root = await repoRoot(projectPath);
  if (root === undefined) throw new Error("The project is no longer a git repository.");
  const current = (await git(root, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
  if (current !== base) {
    throw new Error(`The project folder is on "${current}", not "${base}". Switch it back to merge.`);
  }
  const output = await git(root, ["merge", "--no-edit", branch]).catch(async (error: unknown) => {
    // Name the conflicting files before the abort clears them.
    const conflicted = (await git(root, ["diff", "--name-only", "--diff-filter=U"]).catch(() => ""))
      .split("\n")
      .filter(Boolean);
    await git(root, ["merge", "--abort"]).catch(() => undefined);
    if (conflicted.length > 0) {
      const more = conflicted.length > 5 ? ` and ${conflicted.length - 5} more` : "";
      throw new Error(
        `Merging into ${base} hit conflicts in ${conflicted.slice(0, 5).join(", ")}${more}, so it was aborted. ` +
          `Merge ${base} into ${branch} in the worktree (or ask the agent to), then try again.`,
      );
    }
    throw error instanceof Error ? new Error(`Merge failed and was aborted: ${error.message}`) : error;
  });
  if (/Already up to date/i.test(output)) return `${base} already has everything on ${branch}.`;
  return `Merged ${branch} into ${base}.`;
}

/** Commits drawn per lane before the rest are counted and left off the graph. */
const MAX_MERGE_COMMITS = 12;
/** Conflicted files that get a patch; the count still includes the rest. */
const MAX_MERGE_CONFLICTS = 4;
const MAX_CONFLICT_LINES = 40;

/** `%h%x1f%s%x1f%an%x1f%at`, one commit a line. A line that isn't one is skipped. */
export function parseMergeLog(output: string, lane: MergeLane): MergeCommit[] {
  const commits: MergeCommit[] = [];
  for (const line of output.split("\n")) {
    if (line === "") continue;
    const [hash, subject, author, at] = line.split("\x1f");
    const seconds = Number(at);
    if (hash === undefined || subject === undefined || author === undefined || !Number.isFinite(seconds)) continue;
    commits.push({ hash, subject: subject || "(no message)", author, at: seconds, lane });
  }
  return commits;
}

/**
 * `git merge-tree --write-tree --messages` conflict records:
 * `<mode> <oid> <stage>\t<path>`. Stage 2 is the base, stage 3 the worktree branch.
 */
export function parseMergeTree(output: string): { path: string; base?: string; branch?: string }[] {
  const sides = new Map<string, { path: string; base?: string; branch?: string }>();
  for (const line of output.split("\n")) {
    const match = /^\d{6} ([0-9a-f]{40}) ([123])\t(.+)$/.exec(line);
    if (match?.[1] === undefined || match[2] === undefined || match[3] === undefined) continue;
    const side = sides.get(match[3]) ?? { path: match[3] };
    if (match[2] === "2") side.base = match[1];
    else if (match[2] === "3") side.branch = match[1];
    sides.set(match[3], side);
  }
  return [...sides.values()];
}

/** A merge-tree result starts with the tree it wrote; anything else isn't one. */
export function mergeTreeReadable(output: string): boolean {
  return /^[0-9a-f]{40}(?:\n|$)/.test(output);
}

/** The hunks of a blob diff, cut short. Empty when the diff has no hunks. */
export function clipPatch(patch: string): string {
  const lines = patch.split("\n");
  const start = lines.findIndex((line) => line.startsWith("@@"));
  if (start < 0) return "";
  return lines.slice(start, start + MAX_CONFLICT_LINES).join("\n");
}

/**
 * How `branch` sits against `base`, without checking either out or merging.
 * `merge-tree` writes the result to a tree object and leaves the worktree
 * alone, so a conflict can be shown instead of started and aborted.
 */
export async function mergePreview(
  projectPath: string,
  worktreePath: string,
  branch: string,
  base: string,
): Promise<MergePreview> {
  const root = await repoRoot(projectPath);
  if (root === undefined) throw new Error("The project is no longer a git repository.");
  const format = ["log", "--format=%h%x1f%s%x1f%an%x1f%at", `--max-count=${MAX_MERGE_COMMITS}`];
  const [dirty, branchLog, baseLog, aheadRaw, behindRaw] = await Promise.all([
    worktreeDirty(worktreePath),
    git(root, [...format, `${base}..${branch}`]),
    git(root, [...format, `${branch}..${base}`]),
    git(root, ["rev-list", "--count", `${base}..${branch}`]),
    git(root, ["rev-list", "--count", `${branch}..${base}`]),
  ]);
  const ahead = Number(aheadRaw.trim()) || 0;
  const behind = Number(behindRaw.trim()) || 0;
  const commits = [...parseMergeLog(branchLog, "branch"), ...parseMergeLog(baseLog, "base")]
    .sort((a, b) => b.at - a.at || (a.lane === b.lane ? 0 : a.lane === "branch" ? -1 : 1))
    .slice(0, MAX_MERGE_COMMITS);
  const preview: MergePreview = {
    branch,
    base,
    commits,
    ahead,
    behind,
    omitted: Math.max(0, ahead + behind - commits.length),
    state: ahead === 0 ? "contained" : "clean",
    conflictCount: 0,
    conflicts: [],
    dirty,
  };
  if (ahead === 0) return preview;
  let tree: string;
  try {
    tree = await git(root, ["merge-tree", "--write-tree", "--messages", base, branch], { allowFailure: true });
  } catch {
    return { ...preview, state: "unknown" };
  }
  if (!mergeTreeReadable(tree)) return { ...preview, state: "unknown" };
  const sides = parseMergeTree(tree);
  if (sides.length === 0) return /CONFLICT/.test(tree) ? { ...preview, state: "unknown" } : preview;
  const shown = sides.slice(0, MAX_MERGE_CONFLICTS);
  const conflicts: MergeConflict[] = await Promise.all(
    shown.map(async (side) => {
      const [patch, author] = await Promise.all([
        side.base !== undefined && side.branch !== undefined
          ? git(root, ["diff", "--unified=2", side.base, side.branch]).then(clipPatch, () => "")
          : Promise.resolve(""),
        git(root, ["log", "-1", "--format=%an", base, "--", side.path]).then(
          (name) => name.trim(),
          () => "",
        ),
      ]);
      return { path: side.path, ...(author !== "" ? { author } : {}), patch };
    }),
  );
  const state: MergeState = "conflict";
  return { ...preview, state, conflictCount: sides.length, conflicts };
}
