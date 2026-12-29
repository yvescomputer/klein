// The @ file picker and custom slash commands: plain Node, no Electron, so
// `klein chat` (src/chat) finds the same files and commands the app does.
import { type Dirent } from "node:fs";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, relative, sep } from "node:path";
import type { CustomCommand, FileMatch } from "../shared/ipc.js";
import { isHtmlPath } from "../shared/visualizations.js";
import { bestMatches, fileCandidates, type FileCandidate } from "./file-match.js";
import { git, repoRoot } from "./git.js";

// ---- @ file picker ---------------------------------------------------------------------

const FILE_CACHE_MS = 5_000;
const COMMAND_CACHE_MS = 5_000;
/** Cap for git ls-files listings: high enough for 100k+ monorepos without silent truncation. */
const MAX_GIT_FILES = 500_000;
/** Cap for non-git filesystem walks so opening a huge folder (e.g. ~) stays bounded. */
const MAX_WALK_FILES = 100_000;
const GIT_LS_LIMIT_BYTES = 64 * 1024 * 1024;
const WALK_CONCURRENCY = 16;
const SKIPPED_DIRS = new Set([".git", "node_modules", "dist", "build", ".next", "target", ".venv", "__pycache__"]);

interface FileListing {
  files: string[];
  truncated: boolean;
}

const fileCache = new Map<string, { at: number; listing: Promise<FileListing> }>();
const commandCache = new Map<string, { at: number; commands: Promise<CustomCommand[]> }>();
/** Each listing's candidates, built once rather than on every keystroke. */
const candidateCache = new WeakMap<Promise<FileListing>, Promise<FileCandidate[]>>();

/** Clear cached file and command listings (used in tests). */
export function clearFinderCache(): void {
  fileCache.clear();
  commandCache.clear();
}

/** Every file under `dir` a person would mention: git's view when it is a repo, a bounded parallel walk otherwise. */
function listAll(dir: string): Promise<FileListing> {
  const cached = fileCache.get(dir);
  if (cached && Date.now() - cached.at < FILE_CACHE_MS) return cached.listing;
  const listing = (async (): Promise<FileListing> => {
    if ((await repoRoot(dir)) !== undefined) {
      const [output, deleted] = await Promise.all([
        git(dir, ["-c", "core.quotepath=off", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
          limit: GIT_LS_LIMIT_BYTES,
        }),
        // The index still lists a tracked file deleted from disk until the deletion is staged.
        git(dir, ["-c", "core.quotepath=off", "ls-files", "-z", "--deleted"], { limit: GIT_LS_LIMIT_BYTES }),
      ]);
      const hitByteLimit = Buffer.byteLength(output, "utf8") >= GIT_LS_LIMIT_BYTES;
      // Drop any partial trailing path if stdout was cut at the byte limit.
      const trimmed = hitByteLimit ? output.slice(0, Math.max(0, output.lastIndexOf("\0"))) : output;
      const gone = deleted === "" ? undefined : new Set(deleted.split("\0").filter(Boolean));
      const parts = trimmed.split("\0");
      const out: string[] = [];
      let hitCountLimit = false;
      for (let i = 0; i < parts.length; i += 1) {
        const path = parts[i];
        if (!path || (gone !== undefined && gone.has(path))) continue;
        if (out.length >= MAX_GIT_FILES) {
          hitCountLimit = true;
          break;
        }
        out.push(path);
      }
      return { files: out, truncated: hitByteLimit || hitCountLimit };
    }
    const found: string[] = [];
    let truncated = false;
    const queue: Array<{ path: string; depth: number }> = [{ path: dir, depth: 0 }];
    let active = 0;
    await new Promise<void>((resolve) => {
      const pump = () => {
        while (active < WALK_CONCURRENCY && queue.length > 0 && found.length < MAX_WALK_FILES) {
          const next = queue.pop()!;
          active += 1;
          void readdir(next.path, { withFileTypes: true })
            .catch(() => [] as Dirent[])
            .then((entries) => {
              for (const entry of entries) {
                if (entry.name.startsWith(".") && entry.name !== ".github") continue;
                const full = join(next.path, entry.name);
                if (entry.isDirectory()) {
                  if (next.depth < 8 && !SKIPPED_DIRS.has(entry.name)) {
                    queue.push({ path: full, depth: next.depth + 1 });
                  }
                } else if (entry.isFile()) {
                  if (found.length >= MAX_WALK_FILES) {
                    truncated = true;
                    break;
                  }
                  found.push(relative(dir, full).split(sep).join("/"));
                }
              }
            })
            .finally(() => {
              active -= 1;
              if (active === 0 && (queue.length === 0 || truncated)) {
                resolve();
              } else {
                pump();
              }
            });
        }
        if (active === 0) resolve();
      };
      pump();
    });
    return { files: found, truncated };
  })();
  fileCache.set(dir, { at: Date.now(), listing });
  listing.catch(() => fileCache.delete(dir));
  return listing;
}

function listCandidates(dir: string): Promise<FileCandidate[]> {
  const listing = listAll(dir);
  let candidates = candidateCache.get(listing);
  if (candidates === undefined) {
    candidates = listing.then((entry) => fileCandidates(entry.files));
    candidateCache.set(listing, candidates);
  }
  return candidates;
}

export async function findFiles(dir: string, query: string, limit = 40): Promise<FileMatch[]> {
  return bestMatches(await listCandidates(dir), query, limit);
}

/** Every file in the folder, for the side panel's Files tree; `truncated` when the listing hit its cap. */
export async function listFolderFiles(dir: string): Promise<{ files: string[]; truncated: boolean }> {
  return listAll(dir);
}

/** The PDFs and HTML files in the folder, for the document pane's list: shallowest first, then by path. */
export async function findDocuments(dir: string, limit = 300): Promise<string[]> {
  const depth = (path: string) => path.split("/").length;
  return (await listAll(dir)).files
    .filter((path) => path.toLowerCase().endsWith(".pdf") || isHtmlPath(path))
    .sort((a, b) => depth(a) - depth(b) || a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }))
    .slice(0, limit);
}

// ---- custom slash commands -----------------------------------------------------------------

/**
 * The top-level `key: value` fields of a Markdown file's YAML header. A `|` or `>`
 * block scalar takes the indented lines under it, folded into one line, since
 * the picker shows a single line anyway.
 */
export function frontmatter(text: string): { fields: Record<string, string>; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!match) return { fields: {}, body: text };
  const fields: Record<string, string> = {};
  const lines = (match[1] ?? "").split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const field = /^([A-Za-z_-]+):\s*(.*)$/.exec(lines[index] ?? "");
    if (field?.[1] === undefined) continue;
    let value = (field[2] ?? "").trim();
    if (/^[|>][-+]?\d*$/.test(value)) {
      const block: string[] = [];
      while (index + 1 < lines.length && /^(\s|$)/.test(lines[index + 1] ?? "")) {
        index += 1;
        block.push(lines[index] ?? "");
      }
      value = block.join(" ");
    }
    value = value.replace(/\s+/g, " ").trim().replace(/^["']|["']$/g, "");
    if (value) fields[field[1]] = value;
  }
  return { fields, body: text.slice(match[0].length) };
}

/** What a directory entry is, following a symlink to what it points at; undefined when it dangles. */
async function entryType(dir: string, entry: Dirent): Promise<"directory" | "file" | undefined> {
  if (entry.isDirectory()) return "directory";
  if (entry.isFile()) return "file";
  if (!entry.isSymbolicLink()) return undefined;
  const target = await stat(join(dir, entry.name)).catch(() => undefined);
  return target?.isDirectory() ? "directory" : target?.isFile() ? "file" : undefined;
}

/** Markdown files under `dir`, named the way Claude Code names them (`sub:name`). */
async function commandFiles(
  dir: string,
  prefix = "",
  depth = 0,
  seen = new Set<string>(),
): Promise<{ name: string; path: string }[]> {
  // Each folder is read once, so a symlink back up the tree adds no copies.
  const real = await realpath(dir).catch(() => dir);
  if (seen.has(real)) return [];
  seen.add(real);
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const found: { name: string; path: string }[] = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    const type = await entryType(dir, entry);
    // Bounded as well, as a backstop.
    if (type === "directory" && depth < 8) {
      found.push(...(await commandFiles(full, `${prefix}${entry.name}:`, depth + 1, seen)));
    } else if (type === "file" && entry.name.endsWith(".md")) {
      found.push({ name: `${prefix}${entry.name.slice(0, -3)}`, path: full });
    }
  }
  return found;
}

async function readCommands(
  dir: string,
  source: CustomCommand["source"],
  kind: "command" | "prompt",
): Promise<CustomCommand[]> {
  const files = await commandFiles(dir);
  const loaded = await Promise.all(
    files.map(async (file): Promise<CustomCommand | undefined> => {
      const text = await readFile(file.path, "utf8").catch(() => undefined);
      if (text === undefined) return undefined;
      const { fields, body } = frontmatter(text);
      const description = fields["description"] ?? body.trim().split("\n")[0]?.replace(/^#+\s*/, "");
      return {
        name: kind === "prompt" ? `prompts:${file.name}` : file.name,
        ...(description ? { description: description.slice(0, 120) } : {}),
        source,
        kind,
        readByClaude: kind === "command",
        body,
      };
    }),
  );
  return loaded.filter((entry): entry is CustomCommand => entry !== undefined);
}

async function readSkills(
  dir: string,
  source: CustomCommand["source"],
  readByClaude: boolean,
): Promise<CustomCommand[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const loaded = await Promise.all(
    entries.map(async (entry): Promise<CustomCommand | undefined> => {
      // Omarchy, among others, installs skills as symlinks to a shared folder.
      if ((await entryType(dir, entry)) !== "directory") return undefined;
      const text = await readFile(join(dir, entry.name, "SKILL.md"), "utf8").catch(() => undefined);
      if (text === undefined) return undefined;
      const { fields, body } = frontmatter(text);
      return {
        name: fields["name"] ?? entry.name,
        ...(fields["description"] ? { description: fields["description"].slice(0, 120) } : {}),
        source,
        kind: "skill",
        readByClaude,
        body: source === "builtin" ? `Skill directory: ${join(dir, entry.name)}\n\n${body}` : body,
      };
    }),
  );
  return loaded.filter((entry): entry is CustomCommand => entry !== undefined);
}

/**
 * Commands a person has written for their agents: Claude Code commands and
 * skills, Codex prompts and skills, and shared `.agents` skills (project and
 * user). Project entries win over user ones of the same name, as they do in
 * the CLIs, and Claude's own copy of a skill wins over another agent's.
 */
export function findCommands(projectPath: string, home = homedir()): Promise<CustomCommand[]> {
  const codexHome = process.env["CODEX_HOME"] ?? join(home, ".codex");
  const key = `${projectPath}\0${home}\0${codexHome}`;
  const cached = commandCache.get(key);
  if (cached !== undefined && Date.now() - cached.at < COMMAND_CACHE_MS) return cached.commands;
  const commands = (async (): Promise<CustomCommand[]> => {
    const lists = await Promise.all([
      readCommands(join(projectPath, ".claude", "commands"), "project", "command"),
      readSkills(join(projectPath, ".claude", "skills"), "project", true),
      readSkills(join(projectPath, ".codex", "skills"), "project", false),
      readSkills(join(projectPath, ".agents", "skills"), "project", false),
      readCommands(join(home, ".claude", "commands"), "user", "command"),
      readSkills(join(home, ".claude", "skills"), "user", true),
      readCommands(join(codexHome, "prompts"), "user", "prompt"),
      readSkills(join(codexHome, "skills"), "user", false),
      readSkills(join(home, ".agents", "skills"), "user", false),
    ]);
    const seen = new Set<string>();
    const out: CustomCommand[] = [];
    for (const command of lists.flat()) {
      if (seen.has(command.name)) continue;
      seen.add(command.name);
      out.push(command);
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  })();
  commandCache.set(key, { at: Date.now(), commands });
  commands.catch(() => {
    if (commandCache.get(key)?.commands === commands) commandCache.delete(key);
  });
  return commands;
}

/** Local chats can invoke bundled skills even without a project. Personal commands take precedence. */
export async function desktopCommands(projectPath: string | undefined, skillsDir: string): Promise<CustomCommand[]> {
  const [commands, bundled] = await Promise.all([
    projectPath === undefined ? [] : findCommands(projectPath),
    readSkills(skillsDir, "builtin", false),
  ]);
  const names = new Set(commands.map((entry) => entry.name));
  return [...commands, ...bundled.filter((entry) => !names.has(entry.name))].sort((a, b) => a.name.localeCompare(b.name));
}
