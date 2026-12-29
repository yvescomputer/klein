import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { readFile, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { zstdCompressSync, zstdDecompressSync, constants } from "node:zlib";
import type { TranscriptMessage } from "../shared/ipc.js";
import { applySteps, cutIds, lighten, StaleTimeline, wholeDeep, type Body, type RowChange, type TimelineChange } from "../shared/timeline-rows.js";
import { compactTimeline, MAX_ITEMS } from "../shared/timeline.js";
import { clipMiddle } from "../shared/clip.js";
import { Database, isDamaged, setAside, type Row } from "./database.js";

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

/** A timeline as a window loads it: long texts cut, to be read when a row opens. */
export interface LightTimeline extends SavedTimeline {
  /** Each item's row, to name it by in the next save. */
  rows: number[];
  /** Goes up with every save. */
  saves: number;
}

/** A body is compressed once it is longer than this; shorter ones hardly shrink. */
const COMPRESS_PAST = 400;
const FAST = { params: { [constants.ZSTD_c_compressionLevel]: 1 } };
/** The files from before the database stay this long after they were read in, to go back to an older Klein with. */
export const KEEP_FILES_MS = 30 * 24 * 60 * 60 * 1000;

const VERSION = 1;
/**
 * `rows` lie in reading order, so a chat opens with one short read. Bodies
 * never change: a row whose long text changes gets a new one.
 */
const SCHEMA = `
  CREATE TABLE timelines (id INTEGER PRIMARY KEY, chat TEXT NOT NULL UNIQUE, user_offset INTEGER NOT NULL, next_row INTEGER NOT NULL, saves INTEGER NOT NULL DEFAULT 0, from_file INTEGER);
  CREATE TABLE rows (timeline INTEGER NOT NULL, row INTEGER NOT NULL, item TEXT NOT NULL, PRIMARY KEY (timeline, row)) WITHOUT ROWID;
  CREATE TABLE bodies (id INTEGER PRIMARY KEY, timeline INTEGER NOT NULL, body BLOB NOT NULL);
  CREATE INDEX bodies_timeline ON bodies (timeline);
  CREATE TABLE next_body (id INTEGER NOT NULL);
  -- Start in a fresh range after recovery. A window can still have the old ids.
  INSERT INTO next_body VALUES (1 + abs(random() % (1 << 52)))`;

interface Timeline {
  id: number;
  userOffset: number;
  nextRow: number;
  saves: number;
}

/** Chat ids are UUIDs minted here; anything else never reaches the disk. */
const isChatId = (id: string): boolean => /^[0-9a-f-]{36}$/i.test(id);

/**
 * Each chat's rendered timeline — tool calls, subagents, plans, diffs — as
 * the renderer last folded it, in `timelines.db` beside workspace.json. The
 * text transcript stays the source for titles and search; this only makes a
 * reopened chat look the way it did.
 *
 * A save writes the rows that changed, and a window loads the rows without
 * the long texts in them (timeline-rows.ts). Klein kept one JSON file per
 * chat before: each is read in when its chat is first needed, or by the
 * maintenance worker (storage-worker.ts).
 */
export class TimelineStore {
  readonly #path: string;
  readonly #files: string;
  readonly #hasWorker: boolean;
  #open: Database | undefined;
  /** Each chat's reads, writes and delete, in order: a late save can't bring a deleted chat back. */
  readonly #queues = new Map<string, Promise<void>>();
  /** Told when the log has grown long enough to fold into the database. */
  onLongLog: (() => void) | undefined;

  constructor(userDataDir: string, { worker = false }: { worker?: boolean } = {}) {
    this.#path = join(userDataDir, "timelines.db");
    this.#files = join(userDataDir, "timelines");
    this.#hasWorker = worker;
  }

  /** Opened when first needed: a database that can't be opened fails the read or save, not the launch. */
  get #db(): Database {
    if (this.#open !== undefined) return this.#open;
    let db: Database;
    try {
      db = new Database(this.#path, VERSION, SCHEMA, this.#hasWorker);
    } catch (error) {
      if (!isDamaged(error)) throw error;
      setAside(this.#path);
      db = new Database(this.#path, VERSION, SCHEMA, this.#hasWorker);
    }
    db.onLongLog = () => this.onLongLog?.();
    this.#open = db;
    return db;
  }

  #queue<T>(chatId: string, work: () => T | Promise<T>): Promise<T> {
    if (!isChatId(chatId)) return Promise.reject(new Error("invalid chat id"));
    const run = (this.#queues.get(chatId) ?? Promise.resolve()).then(async () => {
      try {
        return await work();
      } catch (error) {
        if (!isDamaged(error)) throw error;
        // The chats themselves are elsewhere: start over, from the window's
        // copy of open chats and the transcripts of the others.
        console.error("klein: the saved timelines were damaged and set aside.", error);
        this.close();
        setAside(this.#path);
        return await work();
      }
    });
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

  #timeline(chatId: string): Timeline | undefined {
    const row = this.#db.get("SELECT id, user_offset, next_row, saves FROM timelines WHERE chat = ?", chatId);
    return row && { id: Number(row["id"]), userOffset: Number(row["user_offset"]), nextRow: Number(row["next_row"]), saves: Number(row["saves"]) };
  }

  /** Read the timeline and its rows together. A numeric id can be reused as soon as a chat goes. */
  async #read<T>(chatId: string, transcript: readonly TranscriptMessage[], read: (timeline: Timeline) => T): Promise<T | undefined> {
    if (this.#timeline(chatId) === undefined) {
      const saved = await this.#readFile(chatId);
      if (saved !== undefined) {
        const { items, userOffset } = Array.isArray(saved) ? fromLegacy(saved, transcript) : saved;
        this.#replace(chatId, items, userOffset, true);
      }
    }
    return this.#db.transaction(() => {
      const timeline = this.#timeline(chatId);
      return timeline && read(timeline);
    }, "DEFERRED");
  }

  /** What an older Klein saved: the file, or its backup when the file is damaged. */
  async #readFile(chatId: string): Promise<SavedTimeline | unknown[] | undefined> {
    const file = join(this.#files, `${chatId}.json`);
    return (await parseFile(file)) ?? (await parseFile(`${file}.bak`));
  }

  #light(timeline: Timeline): LightTimeline {
    const found = this.#db.all("SELECT row, item FROM rows WHERE timeline = ? ORDER BY row", timeline.id);
    return {
      items: JSON.parse(`[${found.map((row) => row["item"]).join(",")}]`) as unknown[],
      rows: found.map((row) => Number(row["row"])),
      userOffset: timeline.userOffset,
      saves: timeline.saves,
    };
  }

  /**
   * The saved timeline, whole. `transcript` lines up a file an older version
   * trimmed without saying how many turns it dropped.
   */
  read(chatId: string, transcript: readonly TranscriptMessage[] = []): Promise<SavedTimeline | undefined> {
    return this.#queue(chatId, () => this.#read(chatId, transcript, (timeline) => {
      const { items, userOffset } = this.#light(timeline);
      const bodies = new Map(this.#db.all("SELECT id, body FROM bodies WHERE timeline = ?", timeline.id)
        .map((row) => [Number(row["id"]), decode(row)]));
      return { items: bodies.size === 0 ? items : items.map((item) => wholeDeep(item, bodies)), userOffset };
    }));
  }

  /** The saved timeline as a window shows it. */
  readLight(chatId: string, transcript: readonly TranscriptMessage[] = []): Promise<LightTimeline | undefined> {
    return this.#queue(chatId, () => this.#read(chatId, transcript, (timeline) => this.#light(timeline)));
  }

  /** The long texts cut from rows, by the ids the rows give. One that is gone is left out. */
  bodies(ids: readonly number[]): Map<number, Body> {
    const found = new Map<number, Body>();
    for (const id of ids) {
      const body = Number.isSafeInteger(id) ? this.#body(id) : undefined;
      if (body !== undefined) found.set(id, body);
    }
    return found;
  }

  #body(id: number): Body | undefined {
    const row = this.#db.get("SELECT body FROM bodies WHERE id = ?", id);
    return row && decode(row);
  }

  /** Save a whole timeline. `offset`: prompts already trimmed off the front of `items` (a saved timeline copied to a fork). */
  write(chatId: string, items: unknown, offset = 0): Promise<number[]> {
    if (!Array.isArray(items)) throw new Error("a timeline is a list of items");
    const snapshot = items.slice();
    return this.#queue(chatId, () => this.#replace(chatId, snapshot, offset));
  }

  /** Save a timeline that was put right after it was `read`, unless it was saved or deleted meanwhile. */
  repair(chatId: string, read: LightTimeline, { items, userOffset }: SavedTimeline): Promise<void> {
    return this.#queue(chatId, () => {
      if (this.#timeline(chatId)?.saves === read.saves) this.#replace(chatId, items, userOffset);
    });
  }

  /** Save what changed since the rows it names were read or saved. Resolves with the row each of its rows is in now. */
  change(chatId: string, change: TimelineChange): Promise<number[]> {
    if (!Array.isArray(change?.rows)) throw new Error("a timeline is a list of items");
    return this.#queue(chatId, () => {
      const timeline = this.#timeline(chatId);
      if (change.take !== undefined) return this.#takeOver(chatId, timeline, change.take, change.rows);
      if (change.saves !== undefined && (timeline?.saves ?? 0) !== change.saves) throw new StaleTimeline();
      if (timeline === undefined) {
        if (change.after !== undefined) throw new StaleTimeline();
        const items = change.rows.map((row) => {
          if (typeof row === "number" || !("item" in row)) throw new StaleTimeline();
          return row.item;
        });
        return this.#replace(chatId, items, 0);
      }
      return this.#change(chatId, timeline, change);
    });
  }

  /** Ids for `count` new bodies, never given out before. */
  #reserve(count: number): number {
    if (count === 0) return 0;
    return Number(this.#db.get("UPDATE next_body SET id = id + ? RETURNING id", count)!["id"]) - count;
  }

  /**
   * Items as rows: trimmed, their long texts taken out. Ones already cut keep
   * their body when it is this timeline's (in `own`, each used once) and get a
   * copy of another's.
   */
  #encode(items: readonly unknown[], own: Set<number>) {
    const fresh: Array<string | Uint8Array> = [];
    const copies: Array<{ from: number; at: number }> = [];
    // Numbered from -1 down until their ids are known.
    const store = (body: Body): number => -fresh.push(encode(body));
    const trimmed = trimItems(items as unknown[]).map((item) => lighten(item, store, (id) => this.#body(id), trimItem));
    const kept = new Set<number>();
    const settle = (value: unknown, first: number): unknown => {
      if (value === null || typeof value !== "object") return value;
      const item = value as Record<string, unknown> & { cut?: { id: number; was?: number }; items?: unknown[] };
      if (item.kind === "subagent" && Array.isArray(item.items)) {
        return cutIds(item).length === 0 ? item : { ...item, items: item.items.map((step) => settle(step, first)) };
      }
      if (item.cut === undefined) return item;
      const { was, ...cut } = item.cut;
      const { id } = cut;
      const keepsWas = was !== undefined && was !== id && own.has(was) && !kept.has(was);
      if (keepsWas) kept.add(was);
      if (id < 0) return { ...item, cut: { ...cut, id: first - id - 1, ...(keepsWas ? { was } : {}) } };
      if (own.has(id) && !kept.has(id)) {
        kept.add(id);
        return keepsWas || was === undefined ? item : { ...item, cut };
      }
      if (this.#db.get("SELECT 1 FROM bodies WHERE id = ?", id) === undefined) {
        // Its text is lost: what the row shows is all there is.
        const { cut: _gone, ...rest } = item;
        return rest;
      }
      const at = this.#reserve(1);
      copies.push({ from: id, at });
      return { ...item, cut: { ...cut, id: at } };
    };
    const first = this.#reserve(fresh.length);
    return {
      rows: trimmed.map((item) => JSON.stringify(settle(item, first))),
      kept,
      insert: (timeline: number) => {
        fresh.forEach((body, index) => this.#db.run("INSERT INTO bodies (id, timeline, body) VALUES (?, ?, ?)", first + index, timeline, body));
        for (const { from, at } of copies) this.#db.run("INSERT INTO bodies (id, timeline, body) SELECT ?, ?, body FROM bodies WHERE id = ?", at, timeline, from);
      },
    };
  }

  /** One change to the database, then onto the disk in the background. */
  #write<T>(work: () => T): T {
    const result = this.#db.transaction(work);
    this.#db.synced().catch((error: unknown) => console.error("klein: could not flush the saved timelines.", error));
    return result;
  }

  /** Check again under the write lock. A deleted timeline's id can now belong to another chat. */
  #check(chatId: string, before: Timeline | undefined): void {
    const now = this.#timeline(chatId);
    if (now?.id !== before?.id || now?.saves !== before?.saves) throw new StaleTimeline();
  }

  /** All of a window's items in place of a save it didn't know of, if every message in that is among them. */
  #takeOver(chatId: string, timeline: Timeline | undefined, saves: number, rows: readonly RowChange[]): number[] {
    const items = rows.map((row) => {
      if (typeof row === "number" || !("item" in row)) throw new StaleTimeline();
      return row.item;
    });
    if (timeline !== undefined) {
      const missing = messagesIn(this.#light(timeline).items);
      for (const message of messagesIn(items)) {
        const at = missing.indexOf(message);
        if (at >= 0) missing.splice(at, 1);
      }
      if (missing.length > 0) throw new StaleTimeline();
    }
    return this.#replace(chatId, items, 0, false, saves);
  }

  #replace(chatId: string, items: unknown[], offset: number, fromFile = false, saves = (this.#timeline(chatId)?.saves ?? 0) + 1): number[] {
    const db = this.#db;
    const before = this.#timeline(chatId);
    const own = new Set(before ? db.all("SELECT id FROM bodies WHERE timeline = ?", before.id).map((row) => Number(row["id"])) : []);
    // Encoded first: the database is only locked while finished rows go in.
    const { rows, kept, insert } = this.#encode(compactTimeline(items), own);
    return this.#write(() => {
      // The maintenance worker can have read the same file in meanwhile.
      // Or the chat was deleted, and its file with it.
      if (fromFile && (this.#timeline(chatId) !== undefined || !this.#hasFile(chatId))) return [];
      this.#check(chatId, before);
      const first = before?.nextRow ?? 1;
      const id = before?.id ?? db.run(
        "INSERT INTO timelines (chat, user_offset, next_row, from_file) VALUES (?, 0, 1, ?)", chatId, fromFile ? Date.now() : null);
      insert(id);
      db.run("DELETE FROM rows WHERE timeline = ?", id);
      for (const body of own) if (!kept.has(body)) db.run("DELETE FROM bodies WHERE id = ?", body);
      rows.forEach((row, index) => db.run("INSERT INTO rows (timeline, row, item) VALUES (?, ?, ?)", id, first + index, row));
      db.run("UPDATE timelines SET user_offset = ?, next_row = ?, saves = ? WHERE id = ?", offset, first + rows.length, saves, id);
      return rows.map((_, index) => first + index);
    });
  }

  #change(chatId: string, timeline: Timeline, { after, rows: changes }: TimelineChange): number[] {
    const db = this.#db;
    if (after !== undefined && db.get("SELECT 1 FROM rows WHERE timeline = ? AND row = ?", timeline.id, after) === undefined) throw new StaleTimeline();
    const saved = new Map(db.all("SELECT row, item FROM rows WHERE timeline = ? AND row > ? ORDER BY row", timeline.id, after ?? -1)
      .map((row) => [Number(row["row"]), String(row["item"])]));
    const gone = new Map(saved);
    const take = (row: number): string => {
      const item = gone.get(row);
      if (item === undefined) throw new StaleTimeline();
      gone.delete(row);
      return item;
    };
    // Bodies whose rows go or are written again; the new contents may still use them.
    const loose = new Set<number>();
    const loosen = (item: string) => {
      if (item.includes('"cut"')) for (const id of cutIds(JSON.parse(item), true)) loose.add(id);
    };
    const written: unknown[] = [];
    const places: Array<{ was?: number; at?: number }> = changes.map((entry: RowChange) => {
      if (typeof entry === "number") {
        take(entry);
        return { was: entry };
      }
      if (!("row" in entry)) return { at: written.push(entry.item) - 1 };
      const item = take(entry.row);
      loosen(item);
      return { was: entry.row, at: written.push("item" in entry ? entry.item : applySteps(JSON.parse(item), entry.change)) - 1 };
    });
    for (const item of gone.values()) loosen(item);
    const { rows, kept, insert } = this.#encode(written, loose);

    return this.#write(() => {
      this.#check(chatId, timeline);
      insert(timeline.id);
      for (const row of gone.keys()) db.run("DELETE FROM rows WHERE timeline = ? AND row = ?", timeline.id, row);
      for (const body of loose) if (!kept.has(body)) db.run("DELETE FROM bodies WHERE id = ?", body);
      let last = after ?? 0;
      let next = timeline.nextRow;
      const numbers = places.map(({ was, at }) => {
        // Rows are read in the order of their numbers: one that now follows a newer row gets a new number.
        const row = was !== undefined && was > last ? was : next++;
        last = row;
        const item = at !== undefined ? rows[at]! : undefined;
        if (was === undefined) db.run("INSERT INTO rows (timeline, row, item) VALUES (?, ?, ?)", timeline.id, row, item!);
        else {
          if (row !== was) db.run("UPDATE rows SET row = ? WHERE timeline = ? AND row = ?", row, timeline.id, was);
          if (item !== undefined && item !== saved.get(was)) db.run("UPDATE rows SET item = ? WHERE timeline = ? AND row = ?", item, timeline.id, row);
        }
        return row;
      });
      db.run("UPDATE timelines SET user_offset = 0, next_row = ?, saves = saves + 1 WHERE id = ?", next, timeline.id);
      return numbers;
    });
  }

  delete(chatId: string, requireFilesGone = false): Promise<void> {
    // Nothing is saved for anything else.
    if (!isChatId(chatId)) return Promise.resolve();
    return this.#queue(chatId, async () => {
      const file = join(this.#files, `${chatId}.json`);
      // The files first: the worker may be reading one in, and looks whether it is still there.
      // A file still open on Windows can wait for the worker, which must
      // leave the deletion pending if it can't remove it either.
      let failed: unknown;
      const remove = (path: string) => rm(path, { force: true }).catch((error: unknown) => { failed ??= error; });
      for (const path of [file, `${file}.bak`]) await remove(path);
      if (existsSync(this.#files)) {
        const prefix = `.${chatId}.json.`;
        for (const name of await readdir(this.#files)) {
          if (name.startsWith(prefix) && /^(?:bak\.)?\d+\.[0-9a-f]+\.tmp$/.test(name.slice(prefix.length))) await remove(join(this.#files, name));
        }
      }
      // The log still has what was deleted until it is folded in.
      if (this.#remove(chatId)) this.onLongLog?.();
      if (requireFilesGone && failed) throw failed;
    });
  }

  #remove(chatId: string): boolean {
    return this.#db.transaction(() => {
      const timeline = this.#timeline(chatId);
      if (timeline === undefined) return false;
      for (const table of ["rows", "bodies"]) this.#db.run(`DELETE FROM ${table} WHERE timeline = ?`, timeline.id);
      this.#db.run("DELETE FROM timelines WHERE id = ?", timeline.id);
      return true;
    });
  }

  #hasFile(chatId: string): boolean {
    const file = join(this.#files, `${chatId}.json`);
    return existsSync(file) || existsSync(`${file}.bak`);
  }

  /**
   * An older Klein went on with these chats: their files are newer than what
   * is here. Done on the spot, before the chats themselves are saved as taken
   * over, so a crash in between only means doing it again.
   */
  readAgain(chatIds: readonly string[]): void {
    for (const chatId of chatIds) {
      if (!isChatId(chatId)) continue;
      const file = join(this.#files, `${chatId}.json`);
      if (!existsSync(file)) continue;
      try {
        // A half-written file's backup can be older than the rows we have.
        if (parseTimeline(readFileSync(file, "utf8")) !== undefined) this.#remove(chatId);
      } catch (error) {
        console.warn("klein: a saved timeline couldn't be read again.", error);
      }
    }
  }

  // ---- maintenance, on the worker ---------------------------------------------

  /** Chats whose files are not read in yet, the ones used last first: those are the likeliest to be opened. */
  waitingFiles(): string[] {
    const read = new Set(this.#db.all("SELECT chat FROM timelines").map((row) => String(row["chat"])));
    const names = existsSync(this.#files) ? readdirSync(this.#files) : [];
    return names.flatMap((name) => {
      const chatId = name.slice(0, -".json".length);
      if (!name.endsWith(".json") || !isChatId(chatId) || read.has(chatId)) return [];
      return [{ chatId, at: statSync(join(this.#files, name), { throwIfNoEntry: false })?.mtimeMs ?? 0 }];
    }).sort((a, b) => b.at - a.at).map((entry) => entry.chatId);
  }

  /** Read one chat's file in. One from before files said what they dropped waits for its transcript. */
  readIn(chatId: string): Promise<void> {
    return this.#queue(chatId, async () => {
      if (this.#timeline(chatId) !== undefined) return;
      const saved = await this.#readFile(chatId);
      if (saved !== undefined && !Array.isArray(saved)) this.#replace(chatId, saved.items, saved.userOffset, true);
    });
  }

  /**
   * Visualization and media ids referenced anywhere in the saved timelines of
   * surviving chats (rows, compressed bodies for cut tool/changes fields, and
   * legacy timeline files not yet migrated into SQLite). When `wanted` is
   * given, stops early as soon as every wanted id has been found. Returns
   * undefined if any surviving file or body couldn't be read or decoded, so
   * callers skip deletion rather than risk removing reachable user media.
   */
  mediaIds(
    survivingChatIds: ReadonlySet<string>,
    wanted?: ReadonlySet<string>,
    isSurviving: (chatId: string) => boolean = (chatId) => survivingChatIds.has(chatId),
  ): Set<string> | undefined {
    const ids = new Set<string>();
    const remaining = wanted !== undefined ? new Set<string>() : undefined;
    if (wanted !== undefined) {
      for (const id of wanted) remaining!.add(id.toLowerCase());
      if (remaining!.size === 0) return ids;
    }
    let pattern: RegExp | undefined;
    const matchPattern = (): RegExp => {
      if (pattern !== undefined) return pattern;
      return (pattern = remaining !== undefined
        ? new RegExp([...remaining].map((id) => id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "gi")
        : /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi);
    };
    const scanText = (text: string): boolean => {
      const re = matchPattern();
      re.lastIndex = 0;
      let hit = false;
      for (const match of text.matchAll(re)) {
        const lower = match[0].toLowerCase();
        ids.add(lower);
        if (remaining?.delete(lower)) hit = true;
      }
      if (hit) pattern = undefined;
      return remaining !== undefined && remaining.size === 0;
    };
    const stored = new Set<string>();
    try {
      for (const row of this.#db.all("SELECT chat FROM timelines")) stored.add(String(row["chat"]));
      for (const row of this.#db.all(
        `SELECT timelines.chat, rows.item FROM rows JOIN timelines ON timelines.id = rows.timeline
         WHERE rows.item LIKE '%klein-visualization:%' OR rows.item LIKE '%klein-media:%' OR rows.item LIKE '%klein-viz://v/%'`,
      )) {
        if (isSurviving(String(row["chat"])) && scanText(String(row["item"]))) return ids;
      }
      if (existsSync(this.#files)) {
        for (const name of readdirSync(this.#files)) {
          const chatId = name.endsWith(".json")
            ? name.slice(0, -".json".length)
            : name.endsWith(".json.bak")
              ? name.slice(0, -".json.bak".length)
              : undefined;
          if (chatId === undefined || !isChatId(chatId) || !isSurviving(chatId) || stored.has(chatId)) continue;
          const text = readFileSync(join(this.#files, name), "utf8");
          if (
            (text.includes("klein-visualization:") || text.includes("klein-media:") || text.includes("klein-viz://v/"))
            && scanText(text)
          ) {
            return ids;
          }
        }
      }
      // Cut tool fields (title, input, output) and changes files live compressed in `bodies`,
      // including steps inside subagents. Decode every surviving body with the existing decoder;
      // any body that fails to decode returns undefined so nothing is deleted.
      for (const row of this.#db.iterate("SELECT timelines.chat, bodies.body FROM bodies JOIN timelines ON timelines.id = bodies.timeline")) {
        if (!isSurviving(String(row["chat"]))) continue;
        const json = decodeBodyJson(row);
        if (scanText(json)) return ids;
      }
    } catch {
      return undefined;
    }
    return ids;
  }

  /** Remove files read in long enough ago, and temp files an older version left when it died mid-save. */
  removeOldFiles(now = Date.now()): void {
    for (const row of this.#db.all("SELECT chat FROM timelines WHERE from_file < ?", now - KEEP_FILES_MS)) {
      const file = join(this.#files, `${String(row["chat"])}.json`);
      for (const path of [file, `${file}.bak`]) rmSync(path, { force: true });
    }
    if (!existsSync(this.#files)) return;
    for (const name of readdirSync(this.#files)) {
      const path = join(this.#files, name);
      if (/^\..+\.tmp$/.test(name) && now - (statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? now) > 60_000) rmSync(path, { force: true });
    }
  }

  /** Fold the log into the database and give back space nothing uses. */
  fold(): void {
    const pages = Number(this.#db.get("PRAGMA page_count")?.["page_count"]);
    const free = Number(this.#db.get("PRAGMA freelist_count")?.["freelist_count"]);
    // In steps: nothing else can write during one.
    if (free > pages / 5) this.#db.all("PRAGMA incremental_vacuum(1000)");
    // Most of it while others write; the last step, which waits for them, is short then.
    this.#db.fold();
  }

  /** Once every save started so far is on the disk (or failed): quitting waits on this. */
  async settled(): Promise<void> {
    while (this.#queues.size > 0) await Promise.all(this.#queues.values());
    await this.#open?.synced().catch(() => undefined);
  }

  close(): void {
    this.#open?.close();
    this.#open = undefined;
  }
}

function encode(body: Body): string | Uint8Array {
  const json = JSON.stringify(body);
  return json.length > COMPRESS_PAST ? zstdCompressSync(json, FAST) : json;
}

/** What was said in a timeline, to tell whether another one has all of it. */
function messagesIn(items: readonly unknown[]): string[] {
  return (items as Array<{ kind?: string; text?: unknown }>)
    .filter((item) => item?.kind === "user" || item?.kind === "steer" || item?.kind === "assistant")
    .map((item) => `${item.kind === "assistant" ? "assistant" : "user"} ${String(item.text)}`);
}

function bodyJson(row: Row): string {
  const body = row["body"];
  if (typeof body === "string") return body;
  if (body instanceof Uint8Array) return zstdDecompressSync(body).toString("utf8");
  throw new Error("invalid timeline body");
}

function decodeBodyJson(row: Row): string {
  const json = bodyJson(row);
  JSON.parse(json);
  return json;
}

function decode(row: Row): Body {
  return JSON.parse(bodyJson(row)) as Body;
}

/** The file's timeline, or undefined when it is missing or doesn't parse as one. */
async function parseFile(path: string): Promise<SavedTimeline | unknown[] | undefined> {
  try {
    return parseTimeline(await readFile(path, "utf8"));
  } catch {
    return undefined;
  }
}

function parseTimeline(contents: string): SavedTimeline | unknown[] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(contents);
  } catch {
    return undefined;
  }
  if (parsed === null || typeof parsed !== "object") return undefined;
  const { version, userOffset } = parsed as Partial<SavedTimeline> & { version?: number };
  if (typeof version === "number" && version > 2) return undefined;
  const items = Array.isArray(parsed) ? parsed : (parsed as Partial<SavedTimeline>).items;
  // Old files never named bodies in this database, even in a subagent's steps.
  if (!Array.isArray(items) || !items.every((item) => typeof item?.kind === "string" && cutIds(item).length === 0)) return undefined;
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
