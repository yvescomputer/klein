import { createHash } from "node:crypto";
import { readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { isVizId, vizSnapshotUrl } from "../shared/visualizations.js";

/** A visualization frame's saved state file, by its URL key. */
export function vizStatePath(root: string, key: string): string {
  return join(root, "state", `${createHash("sha256").update(key).digest("hex").slice(0, 32)}.json`);
}

interface OwnedEntry {
  id: string;
  kind: "viz" | "media" | "seen";
  paths: string[];
}

/**
 * Remove visualizations, copied media, saved viz state and seen-image copies
 * belonging to explicitly deleted chats (`chatIds`), keeping any id still
 * referenced by a surviving chat (e.g. a fork or removed-but-restorable
 * project). If `referencedIds()` returns undefined (something couldn't be
 * read), nothing is deleted.
 */
export async function discardChatVisualizations(
  root: string,
  chatIds: ReadonlySet<string> | ((chatId: string) => boolean),
  referencedIds: (wanted: ReadonlySet<string>) => ReadonlySet<string> | undefined,
): Promise<number> {
  const isDeleted = typeof chatIds === "function" ? chatIds : (id: string) => chatIds.has(id);
  if (typeof chatIds !== "function" && chatIds.size === 0) return 0;
  const candidates: OwnedEntry[] = [];
  const scanDir = async (dir: string, seenOnly: boolean): Promise<boolean> => {
    let names: string[];
    try {
      names = await readdir(dir);
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT";
    }
    for (const name of names) {
      const isMediaMeta = name.endsWith(".media.json");
      const isVizMeta = !seenOnly && !isMediaMeta && name.endsWith(".json");
      if (!isMediaMeta && !isVizMeta) continue;
      const metaPath = join(dir, name);
      const record = await readFile(metaPath, "utf8")
        .then((text) => JSON.parse(text) as Record<string, unknown>)
        .catch(() => undefined);
      const id = typeof record?.["id"] === "string" && isVizId(record["id"]) ? record["id"] : undefined;
      const owner = typeof record?.["chatId"] === "string" ? record["chatId"] : undefined;
      if (id === undefined || owner === undefined || !isDeleted(owner)) continue;
      if (isMediaMeta) {
        candidates.push({ id, kind: seenOnly ? "seen" : "media", paths: [metaPath, join(dir, `${id}.media`)] });
      } else {
        candidates.push({ id, kind: "viz", paths: [metaPath, join(dir, `${id}.html`)] });
      }
    }
    return true;
  };
  if (!(await scanDir(root, false)) || !(await scanDir(join(root, "seen"), true))) return 0;
  if (candidates.length === 0) return 0;

  const wanted = new Set<string>();
  for (const entry of candidates) wanted.add(entry.id.toLowerCase());

  let rawKept: ReadonlySet<string> | undefined;
  try {
    rawKept = referencedIds(wanted);
  } catch {
    return 0;
  }
  if (rawKept === undefined) return 0;
  const kept = new Set<string>();
  for (const id of rawKept) kept.add(id.toLowerCase());

  let removed = 0;
  for (const entry of candidates) {
    if (kept.has(entry.id.toLowerCase())) continue;
    const targets = entry.kind === "viz" ? [...entry.paths, vizStatePath(root, vizSnapshotUrl(entry.id))] : entry.paths;
    await Promise.all(targets.map((path) => rm(path, { force: true }).catch(() => undefined)));
    removed += 1;
  }
  return removed;
}
