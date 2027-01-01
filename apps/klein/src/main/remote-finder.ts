// The @ file picker for a folder on another computer, which lists one folder at a time.
import type { FileMatch } from "../shared/ipc.js";
import { bestMatches, fileCandidates, type FileCandidate } from "./file-match.js";
import { mentionable } from "./finder.js";

type ListFolder = (path: string) => Promise<{ entries: readonly { name: string; folder: boolean }[] }>;

const CONCURRENCY = 8;
const MAX_FOLDERS = 500;
const MAX_FILES = 20_000;
const MAX_DEPTH = 8;
/** How long a search waits for the rest of the folders; later ones also match what came in since. */
const WAIT_MS = 1_500;
const CACHE_MS = 30_000;

interface Walk {
  at: number;
  files: string[];
  candidates?: FileCandidate[];
  done: Promise<void>;
}

/** Every file a person would mention, nearest folders first. Rejects only when the folder itself can't be listed. */
async function walk(list: ListFolder, files: string[]): Promise<void> {
  let level = [""];
  let left = MAX_FOLDERS;
  for (let depth = 0; depth <= MAX_DEPTH && level.length > 0; depth += 1) {
    const folders = level.slice(0, left);
    left -= folders.length;
    const next: string[] = [];
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, folders.length) }, async () => {
      for (let path = folders.shift(); path !== undefined && files.length < MAX_FILES; path = folders.shift()) {
        const { entries } = await list(path).catch((error: unknown) => {
          if (depth === 0) throw error;
          return { entries: [] };
        });
        for (const { name, folder } of entries) {
          if (!mentionable(name, folder)) continue;
          const at = path === "" ? name : `${path}/${name}`;
          if (folder) next.push(at);
          else if (files.length < MAX_FILES) files.push(at);
        }
      }
    }));
    level = next.sort();
  }
}

export class RemoteFinder {
  #walks = new Map<string, Walk>();

  /** `key` names the folder and its computer. */
  async find(key: string, list: ListFolder, query: string, limit = 40): Promise<FileMatch[]> {
    for (const [other, { at }] of this.#walks) if (Date.now() - at >= CACHE_MS) this.#walks.delete(other);
    let found = this.#walks.get(key);
    if (found === undefined) {
      const files: string[] = [];
      const started: Walk = { at: Date.now(), files, done: walk(list, files) };
      started.done.catch(() => { if (this.#walks.get(key) === started) this.#walks.delete(key); });
      this.#walks.set(key, started);
      found = started;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([found.done, new Promise<void>((resolve) => { timer = setTimeout(resolve, WAIT_MS); })])
      .finally(() => clearTimeout(timer));
    if (found.candidates?.length !== found.files.length) found.candidates = fileCandidates(found.files);
    return bestMatches(found.candidates, query, limit);
  }
}
