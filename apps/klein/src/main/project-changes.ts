import { posix, win32 } from "node:path";
import { PROJECT_COLORS, PROJECT_SYMBOLS } from "../shared/ipc.js";
import type { Project, ProjectColor, ProjectIcon, ProjectSymbol } from "../shared/ipc.js";
import { isPetId } from "../shared/pets.js";

export interface CheckedChanges {
  name?: string;
  color?: ProjectColor;
  icon?: ProjectIcon | null;
  additionalFolders?: string[];
  allowedCommands?: string[];
  /** A pet id, "" for none, or null for no pet of its own. */
  pet?: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * What the renderer asked to change about `project`, checked: a known color
 * and symbol, an image either the one it has or a new one (kept through
 * `saveImage`), and absolute folders other than its own, each once. A remote
 * project's folders are the server's POSIX paths, whatever this machine uses.
 */
export async function checkProjectChanges(
  project: Project,
  raw: unknown,
  saveImage: (dataUrl: string) => Promise<string>,
  platform: NodeJS.Platform = process.platform,
): Promise<CheckedChanges> {
  if (!isRecord(raw)) throw new Error("Those aren't project settings.");
  const checked: CheckedChanges = {};
  if (raw["name"] !== undefined) {
    if (typeof raw["name"] !== "string") throw new Error("A project's name is text.");
    checked.name = raw["name"];
  }
  if (raw["color"] !== undefined) {
    if (!(PROJECT_COLORS as readonly unknown[]).includes(raw["color"])) throw new Error("That isn't a project color.");
    checked.color = raw["color"] as ProjectColor;
  }
  const icon = raw["icon"];
  if (icon === null) {
    checked.icon = null;
  } else if (icon !== undefined) {
    if (!isRecord(icon)) throw new Error("That isn't a project icon.");
    if (icon["kind"] === "symbol" && (PROJECT_SYMBOLS as readonly unknown[]).includes(icon["name"])) {
      checked.icon = { kind: "symbol", name: icon["name"] as ProjectSymbol };
    } else if (icon["kind"] === "image" && typeof icon["data"] === "string") {
      checked.icon = { kind: "image", file: await saveImage(icon["data"]) };
    } else if (icon["kind"] === "image" && project.icon?.kind === "image" && icon["file"] === project.icon.file) {
      checked.icon = project.icon;
    } else {
      throw new Error("That isn't a project icon.");
    }
  }
  const commands = raw["allowedCommands"];
  if (commands !== undefined) {
    // Settings only take permissions back. One is given on the approval it came from.
    if (!Array.isArray(commands) || !commands.every((command) => project.allowedCommands?.includes(command))) {
      throw new Error("Commands are allowed from an approval, not here.");
    }
    checked.allowedCommands = commands as string[];
  }
  const pet = raw["pet"];
  if (pet !== undefined) {
    if (pet !== null && pet !== "" && !isPetId(pet)) throw new Error("That isn't a pet.");
    checked.pet = pet;
  }
  const folders = raw["additionalFolders"];
  if (folders !== undefined) {
    if (!Array.isArray(folders) || !folders.every((folder) => typeof folder === "string")) {
      throw new Error("A project's folders are a list of paths.");
    }
    const path = project.connectionId !== undefined ? posix : platform === "win32" ? win32 : posix;
    // Without a trailing separator, so the same folder is only listed once.
    const tidy = (folder: string) => {
      const normal = path.normalize(folder);
      return normal.length > path.parse(normal).root.length ? normal.replace(/[\\/]+$/, "") : normal;
    };
    const seen = new Set([tidy(project.path)]);
    const kept: string[] = [];
    for (const folder of folders) {
      if (!path.isAbsolute(folder)) throw new Error(`${folder} isn't a full path.`);
      const normal = tidy(folder);
      if (seen.has(normal)) continue;
      seen.add(normal);
      kept.push(normal);
    }
    checked.additionalFolders = kept;
  }
  return checked;
}
