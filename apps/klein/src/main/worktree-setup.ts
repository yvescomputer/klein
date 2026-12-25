import { cp, lstat, mkdir, readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  DEFAULT_WORKTREE_SETUP,
  WORKTREE_SETUP_FILE,
  type Project,
  type ProjectSetupInfo,
  type WorktreeSetup,
} from "../shared/ipc.js";
import { git } from "./git.js";

/** More patterns than anyone writes by hand; past it a setup is someone else's data. */
const MAX_PATTERNS = 64;
const MAX_PATTERN_LENGTH = 512;
const MAX_COMMAND_LENGTH = 4_096;
/** Entries copied into one worktree, at most; the rest are reported, not copied. */
const MAX_COPIES = 500;
/** Bytes copied into one worktree, at most: a folder that would pass it is left out and reported. */
export const MAX_COPY_BYTES = 256 * 1024 * 1024;
/** How deep a walk into an ignored folder goes for a pattern that names something inside it. */
const MAX_WALK_DEPTH = 8;

/** Patterns as typed: one per line, trimmed, blanks and `#` comments dropped. */
export function cleanPatterns(patterns: readonly unknown[]): string[] {
  const out: string[] = [];
  for (const pattern of patterns) {
    if (typeof pattern !== "string") continue;
    const trimmed = pattern.trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed.length > MAX_PATTERN_LENGTH) continue;
    if (!out.includes(trimmed)) out.push(trimmed);
    if (out.length >= MAX_PATTERNS) break;
  }
  return out;
}

/** A setup from the renderer or a file, made safe to keep; undefined when it isn't one. */
export function validSetup(input: unknown): WorktreeSetup | undefined {
  if (input === null || typeof input !== "object") return undefined;
  const { copy, command } = input as { copy?: unknown; command?: unknown };
  if (!Array.isArray(copy) || typeof command !== "string") return undefined;
  return { copy: cleanPatterns(copy), command: command.trim().slice(0, MAX_COMMAND_LENGTH) };
}

/**
 * A committed `.klein/worktree.json`: `{ "copy": [".env*"], "setup": "pnpm install" }`.
 * `setup` may be a list of commands, run one after another while each succeeds.
 * Either key can be left out; a missing `copy` keeps the default.
 */
export function parseSetupFile(text: string): { setup: WorktreeSetup } | { error: string } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return { error: `isn't valid JSON (${error instanceof Error ? error.message : String(error)})` };
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return { error: "should hold an object, like { \"copy\": [\".env*\"], \"setup\": \"pnpm install\" }" };
  }
  const { copy, setup } = value as { copy?: unknown; setup?: unknown };
  if (copy !== undefined && (!Array.isArray(copy) || copy.some((entry) => typeof entry !== "string"))) {
    return { error: "has a \"copy\" that isn't a list of patterns" };
  }
  let command = "";
  if (typeof setup === "string") {
    command = setup.trim();
  } else if (Array.isArray(setup) && setup.every((entry) => typeof entry === "string")) {
    command = setup
      .map((entry) => entry.trim())
      .filter(Boolean)
      .join(" && ");
  } else if (setup !== undefined) {
    return { error: "has a \"setup\" that isn't a command or a list of them" };
  }
  return {
    setup: {
      copy: copy !== undefined ? cleanPatterns(copy) : [...DEFAULT_WORKTREE_SETUP.copy],
      command: command.slice(0, MAX_COMMAND_LENGTH),
    },
  };
}

/** The repository's own setup, read from the project folder; nothing when it has no file. */
export async function readRepoSetup(projectPath: string): Promise<{ setup: WorktreeSetup } | { error: string } | undefined> {
  let text: string;
  try {
    text = await readFile(join(projectPath, ...WORKTREE_SETUP_FILE.split("/")), "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR" ? undefined : { error: `can't be read (${code ?? "unknown error"})` };
  }
  return parseSetupFile(text);
}

/** What the project settings show: Klein's own setting wins, then the repository's file, then the default. */
export async function projectSetupInfo(project: Project): Promise<ProjectSetupInfo> {
  const repo = project.connectionId === undefined ? await readRepoSetup(project.path) : undefined;
  const fromRepo = repo !== undefined && "setup" in repo ? repo.setup : undefined;
  // Kept in workspace.json, which can be edited by hand.
  const custom = validSetup(project.worktreeSetup);
  const allowed = fromRepo !== undefined && fromRepo.command !== "" && project.worktreeSetupAllowed === fromRepo.command;
  // A command allowed before the file changed it: the settings say what was allowed, and that it's different now.
  const before =
    fromRepo !== undefined && fromRepo.command !== "" && !allowed && typeof project.worktreeSetupAllowed === "string"
      ? project.worktreeSetupAllowed
      : undefined;
  return {
    ...(custom !== undefined ? { custom } : {}),
    ...(fromRepo !== undefined ? { repo: fromRepo } : {}),
    ...(repo !== undefined && "error" in repo ? { repoError: repo.error } : {}),
    ...(allowed ? { repoAllowed: true } : {}),
    ...(before !== undefined ? { repoAllowedBefore: before } : {}),
    effective: custom ?? fromRepo ?? DEFAULT_WORKTREE_SETUP,
  };
}

/**
 * What a new worktree really gets. A command the repository committed
 * runs only once it has been allowed here, since anyone who can push to
 * the repository wrote it; until then only its files are copied.
 */
export function setupToRun(info: ProjectSetupInfo): { setup: WorktreeSetup; untrusted?: string } {
  const fromRepo = info.custom === undefined && info.repo !== undefined;
  if (!fromRepo || info.effective.command === "" || info.repoAllowed === true) return { setup: info.effective };
  return { setup: { ...info.effective, command: "" }, untrusted: info.effective.command };
}

/** A command allowed from the project settings, made safe to keep; undefined when it isn't one. */
export function validAllowed(input: unknown): string | null | undefined {
  if (input === null) return null;
  return typeof input === "string" && input.trim() !== "" ? input.trim().slice(0, MAX_COMMAND_LENGTH) : undefined;
}

/** One character class `[...]`, copied into a regular expression; undefined when it isn't closed. */
function charClass(pattern: string, start: number): { source: string; end: number } | undefined {
  let at = start + 1;
  let source = "[";
  if (pattern[at] === "!" || pattern[at] === "^") {
    source += "^";
    at += 1;
  }
  // A `]` straight after the opening is a member, as in shells.
  if (pattern[at] === "]") {
    source += "\\]";
    at += 1;
  }
  for (; at < pattern.length; at += 1) {
    const char = pattern[at]!;
    if (char === "]") return { source: `${source}]`, end: at };
    source += char === "\\" || char === "[" ? `\\${char}` : char;
  }
  return undefined;
}

/**
 * A .gitignore-style pattern as a test on a slash-separated path relative to
 * the project folder. A pattern with no slash in it (a trailing one aside)
 * matches at any depth (`.env*` finds `apps/web/.env.local`); one with a
 * slash is anchored to the folder. A trailing slash matches folders only.
 * Otherwise a folder is only picked by a name spelled out (`node_modules`) or
 * a trailing `**`: a wildcard name picks files, so `.env*` takes `.env.local`
 * and leaves a `.env/` virtualenv. `*` stays within a path segment, `**`
 * crosses them.
 */
export function compilePattern(raw: string): ((path: string, directory: boolean) => boolean) | undefined {
  let pattern = raw.trim().replace(/\\/g, "/");
  if (!pattern || pattern.startsWith("#") || pattern.startsWith("!")) return undefined;
  pattern = pattern.replace(/^\.\//, "");
  const directoryOnly = pattern.endsWith("/");
  pattern = pattern.replace(/\/+$/, "");
  const anchored = pattern.includes("/");
  pattern = pattern.replace(/^\/+/, "");
  if (!pattern || pattern.split("/").includes("..")) return undefined;
  const last = pattern.slice(pattern.lastIndexOf("/") + 1);
  const folders = directoryOnly || last === "**" || !/[*?[]/.test(last);
  let source = "";
  for (let at = 0; at < pattern.length; at += 1) {
    const char = pattern[at]!;
    if (char === "*") {
      if (pattern[at + 1] === "*") {
        const before = at === 0 || pattern[at - 1] === "/";
        const after = pattern[at + 2] === "/" || at + 2 === pattern.length;
        if (before && after) {
          // `**/` is any number of folders, none included; a trailing `**` is everything inside.
          if (pattern[at + 2] === "/") {
            source += "(?:.*/)?";
            at += 2;
          } else {
            source += ".*";
            at += 1;
          }
          continue;
        }
        at += 1;
      }
      source += "[^/]*";
    } else if (char === "?") {
      source += "[^/]";
    } else if (char === "[") {
      const cls = charClass(pattern, at);
      if (cls === undefined) {
        source += "\\[";
      } else {
        source += cls.source;
        at = cls.end;
      }
    } else {
      source += char.replace(/[.+^${}()|\\]/g, "\\$&");
    }
  }
  const regex = new RegExp(anchored ? `^${source}$` : `^(?:.*/)?${source}$`);
  return (path, directory) => (directory ? folders : !directoryOnly) && regex.test(path);
}

/** Every pattern compiled into one test; nothing matches when there are none. */
export function patternMatcher(patterns: readonly string[]): (path: string, directory: boolean) => boolean {
  const tests = patterns.map(compilePattern).filter((test) => test !== undefined);
  return (path, directory) => tests.some((test) => test(path, directory));
}

/**
 * Whether a pattern could match something inside `folder` (a folder git
 * listed whole, because all of it is ignored): only an anchored pattern
 * that spells the folder out. `.env*` never reaches into node_modules.
 */
function reachesInto(patterns: readonly string[], folder: string): boolean {
  return patterns.some((raw) => {
    const pattern = raw.trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
    return pattern.startsWith(`${folder}/`) && pattern.replace(/\/+$/, "").length > folder.length + 1;
  });
}

/**
 * The ignored files and folders under `projectPath` that the patterns pick,
 * relative to it with forward slashes: what a fresh checkout doesn't have.
 * Git lists a wholly ignored folder as one entry; it is matched as a folder,
 * and only walked into for a pattern that names something inside it.
 */
export async function ignoredMatches(projectPath: string, patterns: readonly string[]): Promise<string[]> {
  const cleaned = cleanPatterns(patterns);
  if (cleaned.length === 0) return [];
  const matches = patternMatcher(cleaned);
  const listing = await git(projectPath, [
    "-c",
    "core.quotepath=off",
    "ls-files",
    "-z",
    "--others",
    "--ignored",
    "--exclude-standard",
    "--directory",
  ]);
  const picked: string[] = [];
  const walk = async (folder: string, depth: number): Promise<void> => {
    if (depth > MAX_WALK_DEPTH || picked.length >= MAX_COPIES) return;
    const entries = await readdir(join(projectPath, ...folder.split("/")), { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const path = `${folder}/${entry.name}`;
      const directory = entry.isDirectory();
      if (matches(path, directory)) picked.push(path);
      else if (directory && reachesInto(cleaned, path)) await walk(path, depth + 1);
    }
  };
  for (const raw of listing.split("\0")) {
    if (!raw) continue;
    const directory = raw.endsWith("/");
    const path = raw.replace(/\/$/, "");
    if (matches(path, directory)) picked.push(path);
    else if (directory && reachesInto(cleaned, path)) await walk(path, 1);
  }
  // A folder copied whole brings what's inside it along.
  const folders = picked.filter((path, index, all) => all.indexOf(path) === index).sort();
  return folders.filter((path) => !folders.some((other) => other !== path && path.startsWith(`${other}/`)));
}

/** Bytes under `path`, symlinks not followed; counting stops once it passes `limit`. */
async function sizeOf(path: string, limit: number): Promise<number> {
  const entry = await lstat(path);
  if (!entry.isDirectory()) return entry.size;
  let total = 0;
  for (const child of await readdir(path)) {
    total += await sizeOf(join(path, child), limit - total);
    if (total > limit) break;
  }
  return total;
}

function megabytes(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

/**
 * Copy the ignored files and folders the patterns pick from the project
 * folder into the same place in a new worktree. Nothing already there is
 * overwritten, and symlinks stay links. Past `maxBytes` in all, the rest is
 * left out and reported.
 */
export async function copyIgnored(
  projectPath: string,
  worktreePath: string,
  patterns: readonly string[],
  maxBytes = MAX_COPY_BYTES,
): Promise<{ copied: string[]; failed: string[] }> {
  const copied: string[] = [];
  const failed: string[] = [];
  let paths: string[];
  try {
    paths = await ignoredMatches(projectPath, patterns);
  } catch (error) {
    return { copied, failed: [`couldn't list the project's ignored files: ${message(error)}`] };
  }
  let room = maxBytes;
  for (const [index, path] of paths.entries()) {
    if (index >= MAX_COPIES) {
      failed.push(`${paths.length - MAX_COPIES} more left out: more than ${MAX_COPIES} matches`);
      break;
    }
    const parts = path.split("/");
    const target = join(worktreePath, ...parts);
    try {
      const size = await sizeOf(join(projectPath, ...parts), room);
      if (size > room) {
        failed.push(`${path}: left out, as it would take the copy past ${megabytes(maxBytes)}`);
        continue;
      }
      room -= size;
      await mkdir(dirname(target), { recursive: true });
      await cp(join(projectPath, ...parts), target, {
        recursive: true,
        force: false,
        errorOnExist: false,
        preserveTimestamps: true,
        verbatimSymlinks: true,
      });
      copied.push(path);
    } catch (error) {
      failed.push(`${path}: ${message(error)}`);
    }
  }
  return { copied, failed };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
