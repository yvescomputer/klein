import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, posix, resolve, sep, win32 } from "node:path";
import type { PermissionMode, ProviderId, ReasoningEffort } from "@klein-kit/core";
import { defaultChatMode } from "../shared/chat-modes.js";
import { isPermissionMode, LOCAL_CONNECTION_ID, normalizeModelSelection } from "../shared/ipc.js";
import { isEffort, isProvider } from "./args.js";

/** Electron's userData for Klein, where the desktop app keeps workspace.json. */
export function kleinDataDir(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): string {
  if (platform === "darwin") return posix.join(home, "Library", "Application Support", "Klein");
  if (platform === "win32") return win32.join(env["APPDATA"] ?? win32.join(home, "AppData", "Roaming"), "Klein");
  return posix.join(env["XDG_CONFIG_HOME"] || posix.join(home, ".config"), "Klein");
}

/** What a new chat in the desktop app would start with, for `klein chat` to start the same way. */
export interface DesktopDefaults {
  provider?: ProviderId;
  /** The selected provider’s model. */
  model?: string;
  mode?: PermissionMode;
  effort?: ReasoningEffort;
}

interface SavedChat {
  projectId?: unknown;
  connectionId?: unknown;
  provider?: unknown;
  model?: unknown;
  updatedAt?: unknown;
}

function inside(folder: string, project: string): boolean {
  const root = resolve(project);
  return folder === root || folder.startsWith(root.endsWith(sep) ? root : root + sep);
}

interface CliDefaultsFile {
  version?: unknown;
  mode?: unknown;
  effort?: unknown;
  provider?: unknown;
  model?: unknown;
  projects?: unknown;
}

function readFastCliDefaults(folder: string, dataDir: string): DesktopDefaults | undefined {
  let raw: CliDefaultsFile;
  try {
    raw = JSON.parse(readFileSync(join(dataDir, "cli-defaults.json"), "utf8")) as CliDefaultsFile;
  } catch {
    return undefined;
  }
  if (raw === null || typeof raw !== "object" || raw.version !== 1) return undefined;
  const defaults: DesktopDefaults = {};
  if (typeof raw.mode === "string" && isPermissionMode(raw.mode)) defaults.mode = defaultChatMode(raw.mode);
  if (typeof raw.effort === "string" && isEffort(raw.effort)) defaults.effort = raw.effort;

  const here = resolve(folder);
  let matched: { provider?: unknown; model?: unknown } | undefined;
  if (raw.projects !== null && typeof raw.projects === "object" && !Array.isArray(raw.projects)) {
    let bestLen = -1;
    for (const [path, entry] of Object.entries(raw.projects as Record<string, unknown>)) {
      if (entry === null || typeof entry !== "object") continue;
      if (inside(here, path) && path.length > bestLen) {
        bestLen = path.length;
        matched = entry as { provider?: unknown; model?: unknown };
      }
    }
  }
  const source = matched ?? raw;
  if (typeof source.provider === "string" && isProvider(source.provider)) {
    defaults.provider = source.provider;
    if (typeof source.model === "string" && source.model) defaults.model = source.model;
  }
  return defaults;
}

/**
 * The configured default, else the latest local chat in this project (or the
 * latest local chat anywhere), and the default mode and effort from
 * Settings. Read-only, and empty when Klein never ran here: the file is the
 * app's, and a CLI that can't read it just starts with less.
 */
export function readDesktopDefaults(folder: string, dataDir = kleinDataDir()): DesktopDefaults {
  const fast = readFastCliDefaults(folder, dataDir);
  if (fast !== undefined) return fast;

  let data: { projects?: unknown; chats?: unknown; settings?: unknown };
  try {
    data = JSON.parse(readFileSync(join(dataDir, "workspace.json"), "utf8")) as typeof data;
  } catch {
    return {};
  }
  const defaults: DesktopDefaults = {};
  const settings = (data.settings ?? {}) as { defaultMode?: unknown; defaultEffort?: unknown; defaultModel?: unknown };
  if (typeof settings.defaultMode === "string" && isPermissionMode(settings.defaultMode)) defaults.mode = defaultChatMode(settings.defaultMode);
  if (typeof settings.defaultEffort === "string" && isEffort(settings.defaultEffort)) defaults.effort = settings.defaultEffort;

  const selected = normalizeModelSelection(settings.defaultModel);
  if (selected) return { ...defaults, ...selected };

  const projects = Array.isArray(data.projects) ? (data.projects as { id?: unknown; path?: unknown }[]) : [];
  const here = resolve(folder);
  // The deepest project holding the folder: a package's own project over its monorepo's.
  const project = projects
    .filter((entry) => typeof entry.path === "string" && inside(here, entry.path))
    .sort((a, b) => (b.path as string).length - (a.path as string).length)[0];
  const chats = (Array.isArray(data.chats) ? (data.chats as SavedChat[]) : [])
    .filter((chat) => chat.connectionId === LOCAL_CONNECTION_ID && typeof chat.provider === "string" && isProvider(chat.provider))
    .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
  const latest = (project !== undefined ? chats.find((chat) => chat.projectId === project.id) : undefined) ?? chats[0];
  if (latest !== undefined) {
    defaults.provider = latest.provider as ProviderId;
    if (typeof latest.model === "string" && latest.model) defaults.model = latest.model;
  }
  return defaults;
}
