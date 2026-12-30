import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TranscriptMessage } from "../shared/ipc.js";
import { Database, removeDatabase, setAside } from "./database.js";

const VERSION = 1;
const deletionKey = (id: string) => createHash("sha256").update(id).digest();
/**
 * A chat's record is one JSON text, its transcript one row per message.
 * `found` indexes every three letters of the messages, as search matches
 * inside words; it only narrows down where to look, so it needn't know
 * places (`detail=none`, a third of the size).
 */
const INDEX_ADDED = "CREATE TRIGGER messages_added AFTER INSERT ON messages BEGIN INSERT INTO found (rowid, text) VALUES (new.id, new.text); END";
const SCHEMA = `
  CREATE TABLE chats (id INTEGER PRIMARY KEY, chat TEXT NOT NULL UNIQUE, record TEXT NOT NULL);
  CREATE TABLE messages (id INTEGER PRIMARY KEY, chat INTEGER NOT NULL, place INTEGER NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL, more TEXT, files INTEGER NOT NULL);
  CREATE TABLE forgotten (chat TEXT PRIMARY KEY) WITHOUT ROWID;
  CREATE UNIQUE INDEX messages_place ON messages (chat, place);
  CREATE INDEX messages_files ON messages (chat) WHERE files = 1;
  CREATE VIRTUAL TABLE found USING fts5(text, content='messages', content_rowid='id', tokenize='trigram', detail=none);
  INSERT INTO found (found, rank) VALUES ('secure-delete', 1);
  ${INDEX_ADDED};
  CREATE TRIGGER messages_removed AFTER DELETE ON messages BEGIN INSERT INTO found (found, rowid, text) VALUES ('delete', old.id, old.text); END`;

/** A copy of the chats is made at most this often, unless one was deleted since. */
const COPY_EVERY_MS = 24 * 60 * 60 * 1000;

export const chatDatabasePath = (userDataDir: string): string => join(userDataDir, "chats.db");
/** The workspace as the last Klein that kept chats in workspace.json left it, to go back to that Klein with. */
export const oldWorkspacePath = (userDataDir: string): string => join(userDataDir, "workspace.json.before-sqlite");

export interface ChatSave {
  id: string;
  /** Everything about the chat but its transcript, as JSON. */
  record: string;
  /** Messages from place `from` on; ones already there are replaced when `replace` is set. */
  messages?: { from: number; replace: boolean; list: readonly TranscriptMessage[] };
}

/**
 * Whether SQLite and JavaScript lower-case into this letter the same way: not
 * so for a Turkish İ, a final ς, or letters newer than SQLite's tables.
 */
const foldsAlike = (letter: string): boolean =>
  /[\u0000-\u007f\u00e0-\u00fe\u03b1-\u03c1\u03c4-\u03c9\u0430-\u045f]/.test(letter)
  || (letter.toLowerCase() === letter.toUpperCase() && !/\p{M}/u.test(letter));

// Node's SQLite text can stop at a null, and UTF-8 loses unpaired surrogates.
// Keep the original in the message's JSON too in those cases.
const needsJson = (text: string): boolean => /[\0\ud800-\udfff]/u.test(text);

function readMessage(row: Record<string, unknown>): TranscriptMessage {
  return { role: row["role"], text: row["text"], ...(row["more"] !== null ? (JSON.parse(String(row["more"])) as object) : {}) } as TranscriptMessage;
}

/** Chats and their transcripts, in `chats.db`. */
export class ChatDatabase {
  readonly db: Database;

  constructor(path: string, worker = false) {
    this.db = new Database(path, VERSION, SCHEMA, worker);
    this.db.exec("CREATE TABLE IF NOT EXISTS deleted (key BLOB PRIMARY KEY) WITHOUT ROWID");
  }

  /** An old workspace or a late save can still have a chat long after its copies were cleaned up. */
  deleted(id: string): boolean {
    return this.db.get("SELECT 1 FROM deleted WHERE key = ?", deletionKey(id)) !== undefined;
  }

  /** Every chat's record, oldest first, and how many messages it has. */
  load(): Array<{ record: Record<string, unknown>; messages: number }> {
    const counts = new Map(this.db.all("SELECT chat, count(*) AS messages FROM messages GROUP BY chat").map((row) => [row["chat"], Number(row["messages"])]));
    return this.db.all("SELECT id, record FROM chats ORDER BY id")
      .map((row) => ({ record: JSON.parse(String(row["record"])) as Record<string, unknown>, messages: counts.get(row["id"]) ?? 0 }));
  }

  transcript(chatId: string): TranscriptMessage[] {
    return this.db.all("SELECT role, text, more FROM messages WHERE chat = (SELECT id FROM chats WHERE chat = ?) ORDER BY place", chatId)
      .map(readMessage);
  }

  /** What was said to the agent in a chat, oldest first. */
  userMessages(chatId: string): TranscriptMessage[] {
    return this.db.all("SELECT role, text, more FROM messages WHERE chat = (SELECT id FROM chats WHERE chat = ?) AND role = 'user' ORDER BY place", chatId)
      .map(readMessage);
  }

  /** All of it or, when it throws, none of it. */
  save(chats: readonly ChatSave[], deleted: readonly string[]): void {
    if (chats.length === 0 && deleted.length === 0) return;
    this.db.transaction(() => {
      // A whole workspace moving in: indexed once at the end, in half the time.
      const movesIn = chats.length > 100 && this.db.get("SELECT 1 FROM messages LIMIT 1") === undefined;
      if (movesIn) this.db.exec("DROP TRIGGER messages_added");
      for (const id of deleted) {
        this.db.run("DELETE FROM messages WHERE chat = (SELECT id FROM chats WHERE chat = ?)", id);
        this.db.run("DELETE FROM chats WHERE chat = ?", id);
        this.db.run("INSERT OR IGNORE INTO forgotten VALUES (?)", id);
        this.db.run("INSERT OR IGNORE INTO deleted VALUES (?)", deletionKey(id));
      }
      for (const { id, record, messages } of chats) {
        if (this.deleted(id)) continue;
        const chat = Number(this.db.get(
          "INSERT INTO chats (chat, record) VALUES (?, ?) ON CONFLICT (chat) DO UPDATE SET record = excluded.record RETURNING id", id, record)!["id"]);
        if (messages === undefined) continue;
        if (messages.replace) this.db.run("DELETE FROM messages WHERE chat = ? AND place >= ?", chat, messages.from);
        messages.list.forEach(({ role, text, ...more }, index) => {
          this.db.run("INSERT INTO messages (chat, place, role, text, more, files) VALUES (?, ?, ?, ?, ?, ?)", chat, messages.from + index, role, text,
            needsJson(text) ? JSON.stringify({ ...more, text }) : Object.keys(more).length > 0 ? JSON.stringify(more) : null, more.attachments?.length ? 1 : 0);
        });
      }
      if (movesIn) this.db.exec(`INSERT INTO found (found) VALUES ('rebuild'); ${INDEX_ADDED}`);
    });
  }

  /** Every chat id currently in the database (including chats in removed projects kept aside). */
  chatIds(): Set<string> {
    return new Set(this.db.all("SELECT chat FROM chats").map((row) => String(row["chat"])));
  }

  /** Files attached to any message, by chat. */
  attachments(): Array<{ chatId: string; paths: string[] }> {
    return this.db.all("SELECT chats.chat, more FROM messages JOIN chats ON chats.id = messages.chat WHERE files = 1").map((row) => ({
      chatId: String(row["chat"]),
      paths: ((JSON.parse(String(row["more"])) as TranscriptMessage).attachments ?? []).map((file) => file.path),
    }));
  }

  /** Visualization and media ids referenced by any message's reply media, by chat. */
  mediaIds(): Array<{ chatId: string; ids: string[] }> {
    return this.db.all("SELECT chats.chat, more FROM messages JOIN chats ON chats.id = messages.chat WHERE more IS NOT NULL AND more LIKE '%\"media\"%'").flatMap((row) => {
      const media = (JSON.parse(String(row["more"])) as TranscriptMessage).media;
      if (!Array.isArray(media) || media.length === 0) return [];
      const ids = media.map((entry) => entry.id).filter((id): id is string => typeof id === "string" && id !== "");
      return ids.length > 0 ? [{ chatId: String(row["chat"]), ids }] : [];
    });
  }

  /**
   * The messages that may contain `needle` (in lower case), by chat, first
   * ones first; undefined when the index can't tell.
   */
  candidates(needle: string): Map<string, number[]> | undefined {
    // By character, as the index counts them: an emoji is one.
    const letters = [...needle];
    if (letters.length < 3 || needsJson(needle)) return undefined;
    const parts = new Set(letters.slice(2).map((_, at) => letters.slice(at, at + 3)).filter((three) => three.every(foldsAlike))
      .map((three) => `"${three.join("").replaceAll('"', '""')}"`));
    if (parts.size === 0) return undefined;
    const found = new Map<string, number[]>();
    const rows = this.db.all(
      `SELECT chats.chat, messages.id FROM messages JOIN chats ON chats.id = messages.chat
       WHERE messages.id IN (SELECT rowid FROM found WHERE found MATCH ?) ORDER BY messages.chat, place`,
      // Longer queries gain nothing from more of them.
      [...parts].slice(0, 40).join(" AND "));
    for (const row of rows) {
      const chatId = String(row["chat"]);
      const list = found.get(chatId);
      if (list === undefined) found.set(chatId, [Number(row["id"])]);
      else list.push(Number(row["id"]));
    }
    return found;
  }

  message(chatId: string, id: number): { role: TranscriptMessage["role"]; text: string } | undefined {
    const row = this.db.get("SELECT role, text, more FROM messages WHERE id = ? AND chat = (SELECT id FROM chats WHERE chat = ?)", id, chatId);
    return row && readMessage(row);
  }

  /**
   * Copy the database beside itself, for when it is damaged one day: once a
   * day, or right away when a chat was deleted, so it leaves the copy too.
   */
  copy(cleaned: readonly string[] = []): void {
    const now = cleaned.length > 0;
    const target = `${this.db.path}.bak`;
    const made = statSync(target, { throwIfNoEntry: false })?.mtimeMs ?? 0;
    if (!now && Date.now() - made < COPY_EVERY_MS) return;
    // Nothing in it, and nobody deleted anything: something is wrong, and the copy may be all there is.
    if (!now && this.db.get("SELECT 1 FROM chats LIMIT 1") === undefined) return;
    // A damaged database must not replace a good copy.
    if (this.db.get("PRAGMA quick_check(1)")?.["quick_check"] !== "ok") throw new Error("The saved chats failed their integrity check.");
    const temp = `${target}.tmp`;
    removeDatabase(temp);
    // Made before SQLite writes to it, for its mode.
    writeFileSync(temp, "", { mode: 0o600 });
    this.db.run("VACUUM INTO ?", temp);
    if (now) {
      // The pending list itself still names the chats, including in the copy.
      const copy = new Database(temp, VERSION, SCHEMA);
      try {
        clearPending(copy, cleaned);
      } finally {
        copy.close();
      }
    }
    renameSync(temp, target);
  }

  /** Chats deleted from here that copies of it, the old workspace or a timeline may still have. */
  forgotten(): string[] {
    return this.db.all("SELECT chat FROM forgotten WHERE chat NOT IN (SELECT chat FROM chats)").map((row) => String(row["chat"]));
  }

  /** Take deleted chats out of the old workspace and the copy. They stay noted until that is done. */
  forget(userDataDir: string, chatIds: readonly string[]): void {
    if (chatIds.length === 0) return;
    forgetInOldWorkspace(userDataDir, new Set(chatIds));
    this.fold();
    this.copy(chatIds);
    clearPending(this.db, chatIds);
  }

  /** Fold the log into the database. */
  fold(): void {
    // The slow part first, which nothing has to wait for.
    this.db.fold();
  }

  close(): void {
    this.db.close();
  }
}

function clearPending(db: Database, chatIds: readonly string[]): void {
  db.transaction(() => {
    for (const id of chatIds) db.run("DELETE FROM forgotten WHERE chat = ?", id);
  });
  db.fold();
}

/** Take chats out of the old workspace kept for going back: what the user deletes is gone everywhere. */
export function forgetInOldWorkspace(userDataDir: string, chatIds: ReadonlySet<string>): void {
  const legacy = join(userDataDir, "sessions.json");
  if (existsSync(legacy)) {
    const contents = readFileSync(legacy, "utf8");
    let history: Array<{ id: string }>;
    try {
      history = JSON.parse(contents);
      if (!Array.isArray(history) || !history.every((chat) => typeof chat?.id === "string")) throw new Error("Invalid legacy history");
    } catch {
      setAside(legacy);
      history = [];
    }
    const kept = history.filter((chat) => !chatIds.has(chat.id));
    if (kept.length !== history.length) {
      writeFileSync(`${legacy}.tmp`, JSON.stringify(kept), { mode: 0o600 });
      renameSync(`${legacy}.tmp`, legacy);
    }
  }
  const path = oldWorkspacePath(userDataDir);
  if (!existsSync(path)) return;
  let old: { chats: Array<{ id: string }>; layout?: { tabs?: Array<{ chatId?: string }> }; removedProjects?: Array<{ chats: Array<{ id: string }> }> };
  const contents = readFileSync(path, "utf8");
  try {
    old = JSON.parse(contents);
    old.chats = old.chats.filter((chat) => !chatIds.has(chat.id));
    for (const entry of old.removedProjects ?? []) entry.chats = entry.chats.filter((chat) => !chatIds.has(chat.id));
    if (old.layout?.tabs) old.layout.tabs = old.layout.tabs.filter((tab) => tab.chatId === undefined || !chatIds.has(tab.chatId));
  } catch {
    // Nothing can be read back from it: it has no use, and may still name them.
    return rmSync(path, { force: true });
  }
  writeFileSync(`${path}.tmp`, JSON.stringify(old), { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
}
