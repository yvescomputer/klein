import { closeSync, existsSync, fsync, fsyncSync, mkdirSync, openSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname } from "node:path";
import type { DatabaseSync, SQLInputValue, SQLOutputValue, StatementSync } from "node:sqlite";
import { promisify } from "node:util";

/** Vite and older bundlers don't know `node:sqlite` as a built-in yet. */
const sqlite = (): typeof import("node:sqlite") => process.getBuiltinModule("node:sqlite");

const fsyncAsync = promisify(fsync);

/** The write-ahead log is folded into the database once it is this long. */
export const FOLD_BYTES = 4 * 1024 * 1024;

/** Another process's write, or the maintenance worker's, is waited for this long. */
const BUSY_MS = 5_000;

export type Row = Record<string, SQLOutputValue>;

/** The database is from a newer Klein: it is left alone. */
export class NewerDatabase extends Error {}

/** Something that isn't a sound database is in the file. */
export function isDamaged(error: unknown): boolean {
  const code = (error as { errcode?: number } | undefined)?.errcode;
  // SQLITE_CORRUPT and SQLITE_NOTADB, with their extended codes.
  return code !== undefined && ((code & 0xff) === 11 || (code & 0xff) === 26);
}

/** Moved to `<name>.corrupt-<time>`, its log with it, so nothing overwrites what can still be recovered. */
export function setAside(path: string): string {
  let stamp = Date.now();
  while (existsSync(`${path}.corrupt-${stamp}`)) stamp += 1;
  const target = `${path}.corrupt-${stamp}`;
  renameSync(path, target);
  for (const suffix of ["-wal", "-shm"]) if (existsSync(path + suffix)) renameSync(path + suffix, target + suffix);
  return target;
}

/**
 * One SQLite file. Reads and writes run where they are called: they take well
 * under a millisecond, as nothing waits for the disk. `synced` does, off the
 * main thread, and once it resolves what was written survives a power cut.
 * A crash of Klein alone loses nothing that was written, synced or not.
 */
export class Database {
  readonly #db: DatabaseSync;
  readonly #statements = new Map<string, StatementSync>();
  #log: number | undefined;
  #sync: Promise<void> | undefined;
  #syncing = false;
  #closed = false;
  #again = false;
  #depth = 0;
  /** Folds a long log into the database away from the main thread; without it SQLite does so itself. */
  onLongLog: (() => void) | undefined;

  constructor(readonly path: string, version: number, schema: string, worker = false) {
    mkdirSync(dirname(path), { recursive: true });
    // Chats are private: SQLite gives its log the same mode as the database.
    if (!existsSync(path)) closeSync(openSync(path, "a", 0o600));
    this.#db = new (sqlite().DatabaseSync)(path, { timeout: BUSY_MS });
    try {
      const found = Number(this.get("PRAGMA user_version")?.["user_version"]);
      if (found > version) throw new NewerDatabase("The saved chats need a newer version of Klein.");
      // Before the first table, or it has no effect.
      // Rows and bodies often are 1 to 6 KB: they leave a third of the default 4 KB pages empty.
      if (found === 0) this.#db.exec("PRAGMA page_size = 8192; PRAGMA auto_vacuum = INCREMENTAL");
      // What is deleted is overwritten, not only marked as free.
      this.#db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA secure_delete = ON; PRAGMA cache_size = -4000");
      if (worker) this.#db.exec("PRAGMA wal_autocheckpoint = 0");
      if (found < version) this.transaction(() => {
        // The worker and window can open a new database together.
        const current = Number(this.get("PRAGMA user_version")?.["user_version"]);
        if (current > version) throw new NewerDatabase("The saved chats need a newer version of Klein.");
        if (current < version) this.#db.exec(`${schema}; PRAGMA user_version = ${version}`);
      });
    } catch (error) {
      this.#db.close();
      throw error;
    }
  }

  #prepare(sql: string): StatementSync {
    let statement = this.#statements.get(sql);
    if (statement === undefined) this.#statements.set(sql, (statement = this.#db.prepare(sql)));
    return statement;
  }

  run(sql: string, ...values: SQLInputValue[]): number {
    return Number(this.#prepare(sql).run(...values).lastInsertRowid);
  }

  get(sql: string, ...values: SQLInputValue[]): Row | undefined {
    return this.#prepare(sql).get(...values);
  }

  all(sql: string, ...values: SQLInputValue[]): Row[] {
    return this.#prepare(sql).all(...values);
  }

  exec(sql: string): void {
    this.#db.exec(sql);
  }

  /** All of `work` or, when it throws, none of it. */
  transaction<T>(work: () => T, mode: "IMMEDIATE" | "DEFERRED" = "IMMEDIATE"): T {
    if (this.#depth > 0) return work();
    this.#db.exec(`BEGIN ${mode}`);
    this.#depth += 1;
    try {
      const result = work();
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      // A full disk can have ended it already.
      if (this.#db.isTransaction) this.#db.exec("ROLLBACK");
      throw error;
    } finally {
      this.#depth -= 1;
    }
  }

  /** Reclaim freed pages in bounded steps when the freelist exceeds a fifth of the database. */
  reclaim(): void {
    const pages = Number(this.get("PRAGMA page_count")?.["page_count"]);
    const free = Number(this.get("PRAGMA freelist_count")?.["freelist_count"]);
    // In steps: nothing else can write during one.
    if (free > pages / 5) this.all("PRAGMA incremental_vacuum(1000)");
  }

  /** Current size of the write-ahead log in bytes, or 0 when absent. */
  walBytes(): number {
    return statSync(`${this.path}-wal`, { throwIfNoEntry: false })?.size ?? 0;
  }

  /** SQLite reports a blocked checkpoint as a result, even when the log still holds deleted rows. */
  fold(): void {
    this.all("PRAGMA wal_checkpoint(PASSIVE)");
    if (this.get("PRAGMA wal_checkpoint(TRUNCATE)")?.["busy"]) throw new Error("The saved history is still in use.");
  }

  /** Everything written so far is on the disk once this resolves. */
  synced(): Promise<void> {
    if (this.#closed) return Promise.resolve();
    if (this.#sync !== undefined) {
      // The sync under way may have started before the newest write.
      this.#again = true;
      return this.#sync;
    }
    const run = (async () => {
      do {
        this.#again = false;
        await this.#syncLog();
      } while (this.#again && !this.#closed);
    })().finally(() => (this.#sync = undefined));
    this.#sync = run;
    return run;
  }

  /** Like `synced`, on the spot: for quitting. */
  syncNow(): void {
    if (this.#closed) return;
    const log = this.#openLog();
    if (log !== undefined) fsyncSync(log);
  }

  #openLog(): number | undefined {
    if (this.#closed) return undefined;
    if (this.#log !== undefined) return this.#log;
    try {
      // Windows only flushes a file opened for writing.
      return (this.#log = openSync(`${this.path}-wal`, "r+"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  async #syncLog(): Promise<void> {
    const log = this.#openLog();
    if (log === undefined) return;
    this.#syncing = true;
    try {
      await fsyncAsync(log);
    } finally {
      this.#syncing = false;
      if (this.#closed && this.#log === log) {
        this.#log = undefined;
        try { closeSync(log); } catch { /* already closed */ }
      }
    }
    if (this.#closed) return;
    const size = this.walBytes();
    if (size > FOLD_BYTES) this.onLongLog?.();
  }

  close(): void {
    this.#closed = true;
    if (this.#log !== undefined && !this.#syncing) {
      const fd = this.#log;
      this.#log = undefined;
      closeSync(fd);
    }
    this.#statements.clear();
    if (this.#db.isOpen) this.#db.close();
  }
}

/** A database's files, for a copy that takes the place of a damaged one. */
export function removeDatabase(path: string): void {
  for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
}
