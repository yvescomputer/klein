import { open, readdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { TranscriptMessage } from "../shared/ipc.js";
import { compactTimeline, MAX_ITEMS } from "../shared/timeline.js";
import { clipMiddle } from "../shared/clip.js";
import { writeAtomicAsync } from "./store.js";

/**
 * Tool output past this is cut from the middle when saved, keeping its start
 * and the end where summaries and errors are; the live view has it all.
 */
const TOOL_OUTPUT_HEAD = 4 * 1024;
const TOOL_OUTPUT_TAIL = 12 * 1024;
/** Longer strings in a tool's input or an approval (a Write's whole file) are cut to this when saved. */
const MAX_SAVED_STRING = 16 * 1024;
/** A saved diff keeps this much of each file's patch, and this much across one turn's files. */
const MAX_SAVED_PATCH = 64 * 1024;
const MAX_SAVED_PATCHES = 256 * 1024;

/** A chat's saved timeline, and how many of its prompts were trimmed off the front. */
export interface SavedTimeline {
  items: unknown[];
  /** User turns before the first saved item; the transcript still has them, as text. */
  userOffset: number;
}

/** Max cached chat timelines kept in memory (LRU) for instant tab/history reads. */
const CACHE_MAX_ENTRIES = 24;
const CACHE_MAX_BYTES = 16 * 1024 * 1024;
/** A saved file is compared with what would replace it this much at a time. */
const COMPARE_BYTES = 1024 * 1024;

interface FileStamp {
  ino: bigint;
  size: bigint;
  mtimeNs: bigint;
}

interface CachedTimeline {
  stamp: FileStamp;
  saved: SavedTimeline;
  bytes: number;
}

interface PendingWrite {
  items: unknown[];
  offset: number;
  waiters: Array<{ resolve: () => void; reject: (error: unknown) => void }>;
}

/**
 * Each chat's rendered timeline — tool calls, subagents, plans, diffs — as
 * the renderer last folded it, one file per chat beside workspace.json. The
 * text transcript in the workspace stays the source for titles and search;
 * this only makes a reopened chat look the way it did.
 *
 * Writes coalesce per chat (latest-wins while a write is in flight) and leave
 * a file that already holds the same bytes alone; reads use an mtime+inode-
 * validated LRU cache so reopening tabs avoids re-reading and parsing JSON.
 */
export class TimelineStore {
  readonly #dir: string;
  /** Each chat's reads, writes and delete, in order: a late save can't bring a deleted file back. */
  readonly #queues = new Map<string, Promise<void>>();
  /** Latest-wins pending write per chat waiting for the current disk operation to finish. */
  readonly #pending = new Map<string, PendingWrite>();
  /** Each chat's file as this process last left it: known to be sound while it looks the same. */
  readonly #lastWritten = new Map<string, FileStamp>();
  /** Bounded LRU cache of parsed timelines, validated by file (ino, size, mtimeNs). */
  readonly #cache = new Map<string, CachedTimeline>();
  #cacheBytes = 0;

  constructor(userDataDir: string) {
    this.#dir = join(userDataDir, "timelines");
  }

  #file(chatId: string): string {
    // Chat ids are UUIDs minted here; anything else never reaches the disk.
    if (!/^[0-9a-f-]{36}$/i.test(chatId)) throw new Error("invalid chat id");
    return join(this.#dir, `${chatId}.json`);
  }

  #cachePut(chatId: string, entry: CachedTimeline): void {
    const prev = this.#cache.get(chatId);
    if (prev !== undefined) {
      this.#cacheBytes -= prev.bytes;
      this.#cache.delete(chatId);
    }
    if (entry.bytes > CACHE_MAX_BYTES) return;
    this.#cache.set(chatId, entry);
    this.#cacheBytes += entry.bytes;
    while (this.#cache.size > CACHE_MAX_ENTRIES || this.#cacheBytes > CACHE_MAX_BYTES) {
      const oldestKey = this.#cache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.#cache.get(oldestKey)!;
      this.#cache.delete(oldestKey);
      this.#cacheBytes -= oldest.bytes;
    }
  }

  #cacheDelete(chatId: string): void {
    const prev = this.#cache.get(chatId);
    if (prev === undefined) return;
    this.#cacheBytes -= prev.bytes;
    this.#cache.delete(chatId);
  }

  #queue<T>(chatId: string, work: () => Promise<T>): Promise<T> {
    const run = (this.#queues.get(chatId) ?? Promise.resolve()).then(work);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.#queues.set(chatId, tail);
    void tail.then(() => {
      if (this.#queues.get(chatId) === tail) this.#queues.delete(chatId);
    });
    return run;
  }

  /**
   * The saved timeline, from its backup when the file itself is damaged.
   * `transcript` lines up a file an older version trimmed without saying
   * how many turns it dropped.
   */
  read(chatId: string, transcript: readonly TranscriptMessage[] = []): Promise<SavedTimeline | undefined> {
    const file = this.#file(chatId);
    return this.#queue(chatId, async () => {
      const cached = this.#cache.get(chatId);
      const stamp = await fileStamp(file);
      if (cached !== undefined && stamp !== undefined && sameStamp(cached.stamp, stamp)) {
        // Refresh LRU recency.
        this.#cache.delete(chatId);
        this.#cache.set(chatId, cached);
        return cached.saved;
      }
      const primary = await parseFile(file);
      const saved = primary ?? (await parseFile(`${file}.bak`));
      if (saved === undefined) {
        this.#cacheDelete(chatId);
        return undefined;
      }
      const normalized = Array.isArray(saved) ? fromLegacy(saved, transcript) : saved;
      if (primary !== undefined && !Array.isArray(primary) && stamp !== undefined) {
        this.#cachePut(chatId, { stamp, saved: normalized, bytes: Number(stamp.size) });
      } else {
        this.#cacheDelete(chatId);
      }
      return normalized;
    });
  }

  /** `offset`: prompts already trimmed off the front of `items` (a saved timeline copied to a fork). */
  write(chatId: string, items: unknown, offset = 0): Promise<void> {
    if (!Array.isArray(items)) throw new Error("a timeline is a list of items");
    const file = this.#file(chatId);

    // Coalesce onto an already-queued (not-yet-started) write BEFORE trimming/stringifying,
    // so intermediate bursts skip both main-thread JSON.stringify and disk I/O completely.
    const existingPending = this.#pending.get(chatId);
    if (existingPending !== undefined) {
      existingPending.items = items.slice();
      existingPending.offset = offset;
      return new Promise<void>((resolve, reject) => {
        existingPending.waiters.push({ resolve, reject });
      });
    }

    const commit = async (rawItems: unknown[], userOffset: number): Promise<void> => {
      const trimmed = trimItems(compactTimeline(rawItems));
      const contents = JSON.stringify({ version: 2, userOffset, items: trimmed });
      const before = await fileStamp(file);
      const last = this.#lastWritten.get(chatId);
      const unchanged = before && last && sameStamp(last, before);
      const bytes = Buffer.from(contents);
      // Compared with the file itself: keeping every saved chat's text in memory adds up to hundreds of MB.
      if (before?.size === BigInt(bytes.length) && (await holds(file, bytes))) {
        this.#lastWritten.set(chatId, before);
        return;
      }
      // Check the file again if it changed outside this process. An interrupted
      // save must leave both the damaged version and the good backup in place.
      const sound = unchanged || (await parseFile(file, true)) !== undefined;
      await writeAtomicAsync(file, sound ? `${file}.bak` : undefined, bytes);
      this.#lastWritten.delete(chatId);
      const stamp = await fileStamp(file);
      if (stamp !== undefined) {
        this.#lastWritten.set(chatId, stamp);
        this.#cachePut(chatId, { stamp, saved: { items: trimmed, userOffset }, bytes: contents.length });
      }
    };

    const snapshot = items.slice();
    // If nothing is queued for this chat, start this write immediately (never dropped by a following delete).
    if (!this.#queues.has(chatId)) {
      return this.#queue(chatId, async () => {
        try {
          await commit(snapshot, offset);
        } catch (error) {
          this.#lastWritten.delete(chatId);
          this.#cacheDelete(chatId);
          throw error;
        }
      });
    }

    // Another operation is already in flight: park in a single latest-wins slot until it finishes.
    return new Promise<void>((resolve, reject) => {
      const pending: PendingWrite = { items: snapshot, offset, waiters: [{ resolve, reject }] };
      this.#pending.set(chatId, pending);
      void this.#queue(chatId, async () => {
        const job = this.#pending.get(chatId);
        if (job !== pending) return;
        this.#pending.delete(chatId);
        try {
          await commit(job.items, job.offset);
          for (const waiter of job.waiters) waiter.resolve();
        } catch (error) {
          this.#lastWritten.delete(chatId);
          this.#cacheDelete(chatId);
          for (const waiter of job.waiters) waiter.reject(error);
        }
      });
    });
  }

  delete(chatId: string): Promise<void> {
    let file: string;
    try {
      file = this.#file(chatId);
    } catch {
      // Nothing saved for it.
      return Promise.resolve();
    }
    // Cancel any not-yet-started coalesced write (it is superseded by this delete).
    const pending = this.#pending.get(chatId);
    if (pending !== undefined) {
      this.#pending.delete(chatId);
      for (const waiter of pending.waiters) waiter.resolve();
    }
    return this.#queue(chatId, async () => {
      this.#lastWritten.delete(chatId);
      this.#cacheDelete(chatId);
      // Best effort, as forgetting the chat goes on regardless (Windows can hold a file just written).
      await rm(file, { force: true }).catch(() => undefined);
      await rm(`${file}.bak`, { force: true }).catch(() => undefined);
    });
  }

  /** Temp files a save left when the process died mid-write; this process's own are still in flight. */
  async sweep(): Promise<void> {
    const names = await readdir(this.#dir).catch(() => [] as string[]);
    const stale = names.filter((name) => {
      const pid = /^\..+\.(\d+)\.[0-9a-f]+\.tmp$/.exec(name)?.[1];
      return pid !== undefined && Number(pid) !== process.pid;
    });
    await Promise.all(stale.map((name) => rm(join(this.#dir, name), { force: true }).catch(() => undefined)));
  }

  /** Once every save started so far has landed (or failed): quitting waits on this. */
  async settled(): Promise<void> {
    while (this.#queues.size > 0) await Promise.all(this.#queues.values());
  }
}

async function fileStamp(path: string): Promise<FileStamp | undefined> {
  try {
    const info = await stat(path, { bigint: true });
    return { ino: info.ino, size: info.size, mtimeNs: info.mtimeNs };
  } catch {
    return undefined;
  }
}

function sameStamp(a: FileStamp, b: FileStamp): boolean {
  return a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs;
}

/** Whether the file is exactly these bytes, read piece by piece up to the first difference. One that can't be read isn't. */
async function holds(path: string, bytes: Buffer): Promise<boolean> {
  const handle = await open(path).catch(() => undefined);
  if (handle === undefined) return false;
  try {
    const piece = Buffer.allocUnsafe(Math.min(COMPARE_BYTES, bytes.length + 1));
    let at = 0;
    for (;;) {
      const { bytesRead } = await handle.read(piece, 0, piece.length, at);
      if (bytesRead === 0) return at === bytes.length;
      if (!piece.subarray(0, bytesRead).equals(bytes.subarray(at, at + bytesRead))) return false;
      at += bytesRead;
    }
  } catch {
    return false;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/** The file's timeline, or undefined when it is missing or doesn't parse as one. */
async function parseFile(path: string, beforeWrite = false): Promise<SavedTimeline | unknown[] | undefined> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (beforeWrite && !(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw new Error("The existing timeline couldn't be read.");
    }
    return undefined;
  }
  if (parsed === null || typeof parsed !== "object") return undefined;
  const { version, userOffset } = parsed as Partial<SavedTimeline> & { version?: number };
  if (typeof version === "number" && version > 2) {
    if (beforeWrite) throw new Error("The timeline needs a newer version of Klein.");
    return undefined;
  }
  const items = Array.isArray(parsed) ? parsed : (parsed as Partial<SavedTimeline>).items;
  if (!Array.isArray(items) || !items.every((item) => typeof item?.kind === "string")) return undefined;
  if (Array.isArray(parsed)) return items;
  return {
    items,
    userOffset: typeof userOffset === "number" && Number.isInteger(userOffset) && userOffset > 0 ? userOffset : 0,
  };
}

const isUser = (item: unknown): boolean =>
  item !== null && typeof item === "object" && (item as { kind?: unknown }).kind === "user";

/**
 * A bare list from before the offset was saved. One at the cap was trimmed
 * from the front, so it's placed by its prompts' text against the
 * transcript's: the offset that lines up the longest run, latest first. An
 * older version also appended turns it already had, as text; everything
 * from the first prompt that stops lining up goes, and comes back from the
 * transcript instead.
 */
export function fromLegacy(items: unknown[], transcript: readonly TranscriptMessage[]): SavedTimeline {
  if (items.length < MAX_ITEMS) return { items, userOffset: 0 };
  const first = items.findIndex(isUser);
  const kept = first < 0 ? [] : items.slice(first);
  const saved = kept.filter(isUser).map((item) => (item as { text?: unknown }).text);
  const asked = transcript.filter((message) => message.role === "user").map((message) => message.text);
  let best = { offset: asked.length, run: 0 };
  for (let offset = asked.length - 1; offset >= 0; offset -= 1) {
    let run = 0;
    while (run < saved.length && offset + run < asked.length && asked[offset + run] === saved[run]) run += 1;
    if (run > best.run) best = { offset, run };
  }
  if (best.run === 0) return { items: [], userOffset: asked.length };
  let users = 0;
  const cut = kept.findIndex((item) => isUser(item) && ++users > best.run);
  return { items: cut < 0 ? kept : kept.slice(0, cut), userOffset: best.offset };
}

/** A workflow step's timeline cut to what is worth keeping on disk: its newest items, each trimmed as a chat's are. */
export function trimForDisk(items: unknown[]): unknown[] {
  return trimItems(items.length > MAX_ITEMS ? items.slice(-MAX_ITEMS) : items);
}

/** Trim an array of timeline items with copy-on-write so settled items allocate nothing. */
function trimItems(items: unknown[]): unknown[] {
  let out: unknown[] | undefined;
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const next = trimItem(item);
    if (next !== item) {
      if (out === undefined) out = items.slice();
      out[i] = next;
    }
  }
  return out ?? items;
}

function trimItem(item: unknown): unknown {
  if (item === null || typeof item !== "object") return item;
  const src = item as Record<string, unknown>;
  let record: Record<string, unknown> | undefined;
  const ensureCopy = (): Record<string, unknown> => (record ??= { ...src });

  // Nothing is streaming any more once it is on disk.
  if (src["streaming"] === true) ensureCopy()["streaming"] = false;
  if (src["status"] === "running") ensureCopy()["status"] = "canceled";
  const output = src["output"];
  if (typeof output === "string" && output.length > TOOL_OUTPUT_HEAD + TOOL_OUTPUT_TAIL) {
    const clipped = clipMiddle(output, TOOL_OUTPUT_HEAD, TOOL_OUTPUT_TAIL);
    if (clipped !== output) ensureCopy()["output"] = clipped;
  }
  const nested = src["items"];
  if (Array.isArray(nested)) {
    const nextNested = trimItems(nested);
    if (nextNested !== nested) ensureCopy()["items"] = nextNested;
  }
  const kind = src["kind"];
  if (kind === "tool" && "input" in src) {
    const capped = capStrings(src["input"], MAX_SAVED_STRING);
    if (capped !== src["input"]) ensureCopy()["input"] = capped;
  }
  // A saved approval is settled: its native payload is never needed again.
  if (kind === "permission" && src["request"] !== null && typeof src["request"] === "object") {
    const req = src["request"] as Record<string, unknown>;
    if ("raw" in req) {
      const { raw: _raw, ...rest } = req;
      ensureCopy()["request"] = capStrings(rest, MAX_SAVED_STRING);
    } else {
      const capped = capStrings(req, MAX_SAVED_STRING);
      if (capped !== req) ensureCopy()["request"] = capped;
    }
  }
  if (kind === "changes" && Array.isArray(src["files"])) {
    const capped = capPatches(src["files"]);
    if (capped !== src["files"]) ensureCopy()["files"] = capped;
  }
  return record ?? src;
}

/** `value` with every string longer than `max`, however deep, cut and ellipsed. Zero-copy when clean. */
function capStrings(value: unknown, max: number): unknown {
  if (typeof value === "string") return value.length > max ? `${value.slice(0, max)}…` : value;
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    let out: unknown[] | undefined;
    for (let i = 0; i < value.length; i += 1) {
      const entry = value[i];
      const next = capStrings(entry, max);
      if (next !== entry) {
        if (out === undefined) out = value.slice();
        out[i] = next;
      }
    }
    return out ?? value;
  }
  const obj = value as Record<string, unknown>;
  let out: Record<string, unknown> | undefined;
  for (const key in obj) {
    if (!Object.prototype.hasOwnProperty.call(obj, key)) continue;
    const entry = obj[key];
    const next = capStrings(entry, max);
    if (next !== entry) {
      if (out === undefined) out = { ...obj };
      out[key] = next;
    }
  }
  return out ?? obj;
}

/** Patches cut at a line, marked `truncated` so the diff says so. Zero-copy when within budget. */
function capPatches(files: unknown[]): unknown[] {
  let budget = MAX_SAVED_PATCHES;
  let out: unknown[] | undefined;
  for (let i = 0; i < files.length; i += 1) {
    const file = files[i];
    if (file === null || typeof file !== "object") continue;
    const src = file as Record<string, unknown>;
    const patch = src["patch"];
    if (typeof patch !== "string") continue;
    const room = Math.max(0, Math.min(MAX_SAVED_PATCH, budget));
    if (patch.length > room) {
      const end = room > 0 ? patch.lastIndexOf("\n", room - 1) : -1;
      const clipped = end < 0 ? "" : patch.slice(0, end + 1);
      const diff = { ...src, patch: clipped, truncated: true };
      if (out === undefined) out = files.slice();
      out[i] = diff;
      budget -= clipped.length;
    } else {
      budget -= patch.length;
    }
  }
  return out ?? files;
}
