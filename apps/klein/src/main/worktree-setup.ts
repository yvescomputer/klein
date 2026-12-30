import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { cleanPatterns, privateFile } from "@klein-kit/server";
import {
  DEFAULT_WORKTREE_SETUP,
  WORKTREE_SETUP_FILE,
  type Project,
  type ProjectSetupInfo,
  type WorktreeSetup,
} from "../shared/ipc.js";
import { copiedList } from "../shared/worktree-setup.js";

const MAX_COMMAND_LENGTH = 4_096;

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

/**
 * What the project settings show: Klein's own setting wins, then the repository's file, then the default.
 * `committed` is that file's text for a project on another computer, when it has one.
 */
export async function projectSetupInfo(project: Project, committed?: string): Promise<ProjectSetupInfo> {
  const repo = project.connectionId === undefined ? await readRepoSetup(project.path)
    : committed !== undefined ? parseSetupFile(committed) : undefined;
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

/** What another computer accepts beside a worktree's files: so many, and so many bytes in all. */
const MAX_SENT = 32;
const MAX_SENT_BYTES = 2 * 1024 * 1024;

/** `.envrc`, `.env-prod` and the like, also as a folder. Git ignores these files, so they hold secrets as often as `.env` does. */
const ENV = /(?:^|\/)\.env/i;

/** Named like secrets, but made to be shared. */
const TEMPLATE = /(?:^|\/)\.env\.(?:example|sample|template|dist)$/i;

/**
 * Of what a snapshot of `folder` leaves out, the files that can go along to
 * another computer: plain ones, and those that look like secrets, which only
 * go once the user has said so.
 */
export async function filesToSend(folder: string, paths: readonly string[]): Promise<{ files: string[]; secrets: string[]; failed: string[] }> {
  const files: string[] = [];
  const secrets: string[] = [];
  const failed: string[] = [];
  /** The files in there, or undefined once there are more than can be sent. */
  const collect = async (path: string, found: string[]): Promise<string[] | undefined> => {
    const entry = await lstat(join(folder, path));
    if (entry.isFile()) found.push(path);
    else if (entry.isDirectory()) {
      for (const name of await readdir(join(folder, path))) if (!await collect(`${path}/${name}`, found)) return undefined;
    } else failed.push(`${path}: only files can be sent`);
    return found.length > MAX_SENT ? undefined : found;
  };
  for (const path of paths) {
    try {
      const found = await collect(path, []);
      if (found === undefined) failed.push(`${path}: another computer gets at most ${MAX_SENT} ignored files`);
      else for (const file of found) ((privateFile(file) || ENV.test(file)) && !TEMPLATE.test(file) ? secrets : files).push(file);
    } catch (error) {
      failed.push(`${path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { files, secrets, failed };
}

/** As many of `paths` as another computer takes at once, in order, and what stays behind. */
export async function withinLimit(folder: string, paths: readonly string[]): Promise<{ fits: string[]; failed: string[] }> {
  const fits: string[] = [];
  const left: string[] = [];
  let bytes = 0;
  for (const path of paths) {
    const size = (await lstat(join(folder, path)).catch(() => undefined))?.size;
    if (size === undefined) continue;
    if (fits.length >= MAX_SENT || bytes + size > MAX_SENT_BYTES) {
      left.push(path);
      continue;
    }
    bytes += size;
    fits.push(path);
  }
  return { fits, failed: left.length > 0 ? [`${copiedList(left)}: another computer gets at most ${MAX_SENT} ignored files, 2 MB in all`] : [] };
}

/** A file path as a pattern that names just that file. */
const patternFor = (path: string) => `/${path.replace(/[*?[]/g, "[$&]")}`;

/**
 * A project's setup from the days when copies on other computers had their
 * own: its files and its command, on top of what every project copies.
 */
export function setupFromEarlier({ extras, setup }: { extras: readonly string[]; setup?: string }): WorktreeSetup {
  return { copy: cleanPatterns([...DEFAULT_WORKTREE_SETUP.copy, ...extras.map(patternFor)]), command: (setup ?? "").slice(0, MAX_COMMAND_LENGTH) };
}
