import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatDatabase } from "../src/main/chat-database.js";
import { Database } from "../src/main/database.js";
import { WorkspaceStore, type ChatRecord } from "../src/main/store.js";
import type { TranscriptMessage } from "../src/shared/ipc.js";

vi.mock("electron", () => ({ safeStorage: { isEncryptionAvailable: () => false } }));

let root: string;
let dir: string;
let stores: WorkspaceStore[] = [];
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "klein-chats-"));
  dir = join(root, "live");
});
afterEach(() => {
  for (const store of stores) store.close();
  stores = [];
  rmSync(root, { recursive: true, force: true });
});

const open = (at = dir) => {
  const store = new WorkspaceStore(at);
  stores.push(store);
  return store;
};
const at = (name: string, folder = dir) => join(folder, name);
const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const chats = (store: WorkspaceStore) =>
  Object.fromEntries(store.chatRecords().map((chat) => [chat.id, JSON.parse(JSON.stringify({ ...chat, transcript: chat.transcript }))]));
const everyFile = (folder = dir) => readdirSync(folder).filter((name) => statSync(join(folder, name)).isFile());

const said = (text: string, role: "user" | "assistant" = "user"): TranscriptMessage => ({ role, text });
const record = (id: string, fields: Partial<ChatRecord> = {}): ChatRecord => ({
  id, projectId: "p", connectionId: "local", provider: "claude", title: `Chat ${id}`, createdAt: 1, updatedAt: 10,
  transcript: [said(`Hello from ${id}`), { ...said("Hi!", "assistant"), turnId: "t1" }], ...fields,
} as ChatRecord);

/** A workspace as the last Klein that kept everything in one file left it. */
function before(fields: Record<string, unknown> = {}) {
  const old = {
    version: 2,
    projects: [{ id: "p", name: "alpha", path: "/work/alpha", createdAt: 1, lastOpenedAt: 1 }],
    chats: [record("a"), record("b", { worktree: { path: "/wt/b", branch: "klein/b" } } as never), record("empty", { transcript: [] })],
    servers: [{ id: "s", label: "Box", url: "wss://10.0.0.5:12199/ws", token: "SECRETTOKEN", encrypted: false }],
    layout: { tabs: [{ id: "tab", projectId: "p", connectionId: "local", chatId: "a" }] },
    ...fields,
  };
  rmSync(dir, { recursive: true, force: true });
  cpSync(mkdtempSync(join(root, "empty-")), dir, { recursive: true });
  writeFileSync(at("workspace.json"), JSON.stringify(old));
  return old;
}

describe("moving a workspace's chats into their database", () => {
  it("keeps every chat, message and tab, and the old file's contents without its secrets", () => {
    const old = before();
    const store = open();
    const expected = Object.fromEntries(old.chats.map((chat) => [chat.id, chat]));
    expect(chats(store)).toEqual(expected);
    store.flush();
    store.flush();
    expect(chats(open())).toEqual(expected);
    expect(open().layout().tabs).toEqual(old.layout.tabs);
    expect(open().servers()).toHaveLength(1);

    const file = readJson(at("workspace.json"));
    expect(file.version).toBe(3);
    // What another Klein needs, to leave a worktree in use alone.
    expect(file.chats).toEqual([{ id: "b", worktree: { path: "/wt/b", branch: "klein/b" } }]);
    const kept = readJson(at("workspace.json.before-sqlite"));
    expect(kept.version).toBe(2);
    expect(kept.chats).toEqual(old.chats);
    expect(readFileSync(at("workspace.json.before-sqlite"), "utf8")).not.toContain("SECRETTOKEN");
    if (process.platform !== "win32") for (const name of everyFile()) expect(statSync(at(name)).mode & 0o077, name).toBe(name === "workspace.json" ? 0o044 & statSync(at(name)).mode : 0);
  });

  it("can be cut short at any point and starts over", () => {
    const old = before();
    const original = join(root, "original.json");
    copyFileSync(at("workspace.json"), original);
    const store = open();
    store.flush();
    // The database has them, workspace.json was not replaced yet.
    copyFileSync(original, at("workspace.json"));
    rmSync(at("workspace.json.bak"), { force: true });
    const again = open();
    expect(Object.keys(chats(again)).sort()).toEqual(old.chats.map((chat) => chat.id).sort());
    expect(again.continuedElsewhere).toEqual([]);
    expect(chats(again)).toEqual(Object.fromEntries(old.chats.map((chat) => [chat.id, chat])));
  });

  it("keeps both of two old chats with the same id", () => {
    const old = before();
    writeFileSync(at("workspace.json"), JSON.stringify({ ...old, chats: [record("a"), record("a", { title: "another" })],
      removedProjects: [{ project: { id: "q", name: "q", path: "/work/q", createdAt: 1, lastOpenedAt: 1 }, removedAt: 1, chats: [record("a", { projectId: "q", title: "aside" })] }] }));
    const store = open();
    expect(store.loadState).toBe("loaded");
    const titles = Object.fromEntries(store.chatRecords().map((chat) => [chat.title, chat.id]));
    expect(titles["Chat a"]).toBe("a");
    expect(titles["another"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(store.chat(titles["another"]!)!.transcript).toEqual(store.chat("a")!.transcript);
    store.flush();
    store.close();
    // Read in again after a crash, they are the same chats.
    writeFileSync(at("workspace.json"), readFileSync(at("workspace.json.before-sqlite")));
    expect(open().chatRecords().map((chat) => chat.id).sort()).toEqual(Object.values(titles).sort());
  });

  it("keeps chats from the database copy when the older workspace returns without the database", () => {
    const old = before();
    const store = open();
    store.createChat({ id: "later", projectId: "p", connectionId: "local", provider: "claude", transcript: [said("later")] });
    store.flush();
    store.deleteChat("empty");
    store.flush();
    store.close();
    rmSync(at("chats.db"));
    writeFileSync(at("workspace.json"), JSON.stringify(old));
    const again = open();
    expect(again.chat("later")?.transcript).toEqual([said("later")]);
    expect(again.chat("empty")).toBeUndefined();
  });

  it.each([false, true])("leaves an older process's newer workspace intact (converted %s)", (converted) => {
    const old = before();
    const store = open();
    if (converted) store.flush();
    const changed = { ...old, chats: [...old.chats, record("added")] };
    writeFileSync(at("workspace.json"), JSON.stringify(changed));
    store.saveWindowBounds({ width: 900, height: 600 });
    store.flush();
    expect(readJson(at("workspace.json"))).toEqual(changed);
    expect(store.writeError).toBeDefined();
    store.close();
    expect(open().chat("added")!.transcript).toEqual(record("added").transcript);
  });

  it("takes the newer of each chat after an older Klein was used again", () => {
    const old = before();
    const store = open();
    store.appendMessage("a", said("Said in the new one"));
    store.flush();
    const mine = chats(store)["a"];
    const theirs = record("b", { updatedAt: Date.now() + 1_000, transcript: [said("Said in the old one")] });
    writeFileSync(at("workspace.json"), JSON.stringify({ ...old, chats: [record("a"), theirs, record("c")] }));
    const back = open();
    expect(back.continuedElsewhere).toEqual(["b"]);
    expect(chats(back)).toEqual({ a: mine, b: theirs, c: record("c"), empty: record("empty", { transcript: [] }) });
    back.flush();
    expect(chats(open())).toEqual(chats(back));
  });

  it("still opens a chat whose project only the newer Klein knew", () => {
    const old = before();
    const store = open();
    const chat = store.createChat({ projectId: store.ensureProject("/made/later").id, connectionId: "local", provider: "claude", transcript: [said("later")] });
    store.flush();
    // Back to the older Klein, and here again.
    writeFileSync(at("workspace.json"), JSON.stringify(old));
    const back = open();
    expect(back.chatProject(back.chat(chat.id)!)).toBeDefined();
    expect(back.chat(chat.id)!.transcript).toEqual([said("later")]);
    expect(back.chat("a")!.projectId).toBe("p");
  });

  /** The project taken out by the last Klein that deleted removed projects at its next launch. */
  const waiting = (chatIds: unknown) => {
    const data = readJson(at("workspace.json"));
    const [project] = data.projects.splice(0, 1);
    data.removedProjects = [{ project, chatIds, removedAt: 5 }];
    data.layout.tabs = [];
    writeFileSync(at("workspace.json"), JSON.stringify(data));
  };

  it("archives the chats of a project that waited to be deleted, and never deletes them", () => {
    before({ chats: [record("a"), record("b", { archived: true, archivedAt: 3 }), record("other", { projectId: "q" })],
      projects: [{ id: "p", name: "alpha", path: "/work/alpha", color: "rose", createdAt: 1, lastOpenedAt: 1 }, { id: "q", name: "beta", path: "/work/beta", createdAt: 1, lastOpenedAt: 1 }] });
    open().flush();
    // A list that names another project's chat takes nothing from that project.
    waiting(["a", "b", "other", "gone"]);
    const store = open();
    expect(store.projects().map((project) => project.id)).toEqual(["q"]);
    expect(store.removedProjects()).toMatchObject([{ project: { id: "p", name: "alpha", color: "rose" }, removedAt: 5 }]);
    store.flush();
    expect(readJson(at("workspace.json"))).not.toHaveProperty("removedProjects");
    open().flush();
    const later = open();
    expect(later.chat("a")).toMatchObject({ projectId: "p", archived: true, archivedAt: 5 });
    expect(later.chat("a")!.transcript).toEqual(record("a").transcript);
    expect(later.chat("b")).toMatchObject({ projectId: "p", archivedAt: 3 });
    expect(later.chat("other")!.archived).toBeUndefined();

    later.restoreProject("p");
    expect(later.projects().map((project) => project.id).sort()).toEqual(["p", "q"]);
    expect(later.chat("a")!.archived).toBeUndefined();
    expect(later.chat("b")!.archived).toBe(true);
  });

  it("puts them with their folder's project when it was opened again meanwhile", () => {
    before();
    open().flush();
    waiting(["a", "b"]);
    const data = readJson(at("workspace.json"));
    data.projects.push({ ...data.removedProjects[0].project, id: "again" });
    writeFileSync(at("workspace.json"), JSON.stringify(data));
    const store = open();
    expect(store.projects().map((project) => project.id)).toEqual(["again"]);
    expect(store.removedProjects()).toEqual([]);
    expect(store.chat("a")).toMatchObject({ projectId: "again", archived: true });
    store.flush();
    expect(open().chat("a")).toMatchObject({ projectId: "again", archived: true });
  });

  it("recovers from a malformed list of removed chats without losing one", () => {
    before();
    const store = open();
    store.flush();
    store.flush();
    waiting({ a: true });
    const again = open();
    expect(again.loadState).toBe("recovered");
    expect(again.chat("a")!.transcript).toEqual(record("a").transcript);
  });

  it("keeps removed projects' chats from before the database too", () => {
    const old = before();
    before({ removedProjects: [{ project: { ...old.projects[0], id: "q", path: "/work/beta" }, chats: [record("x", { projectId: "q" })], tabs: [], removedAt: 5 }] });
    open().flush();
    expect(readFileSync(at("workspace.json"), "utf8")).not.toContain("Hello from x");
    const next = open();
    expect(next.projects().map((project) => project.id)).toEqual(["p"]);
    expect(next.chat("x")).toMatchObject({ projectId: "q", archived: true, archivedAt: 5 });
    expect(next.chat("x")!.transcript).toEqual(record("x").transcript);
  });
});

describe("a chat database that can't be used", () => {
  const damage = () => {
    for (const store of stores) store.close();
    for (const suffix of ["-wal", "-shm"]) rmSync(at(`chats.db${suffix}`), { force: true });
    writeFileSync(at("chats.db"), "not a database, but long enough to look at".repeat(200));
  };
  /** Two chats, of which the daily copy has the first. */
  const copied = () => {
    const store = open();
    const projectId = store.ensureProject("/work").id;
    const chat = (title: string) => store.createChat({ projectId, connectionId: "local", provider: "claude", title, transcript: [said(title)] }).id;
    const first = chat("first");
    const gone = chat("gone");
    store.flush();
    store.deleteChat(gone);
    store.flush();
    expect(existsSync(at("chats.db.bak"))).toBe(true);
    chat("second");
    store.flush();
    return first;
  };

  it.each(["damaged", "missing", "truncated"])("falls back to its copy when %s", (how) => {
    const first = copied();
    damage();
    if (how === "missing") rmSync(at("chats.db"));
    if (how === "truncated") writeFileSync(at("chats.db"), "");
    const store = open();
    expect(store.loadState).toBe("recovered");
    expect(store.writable).toBe(true);
    expect(store.chatRecords().map((chat) => chat.id)).toEqual([first]);
    expect(store.chat(first)!.transcript).toEqual([said("first")]);
    expect(everyFile().some((name) => name.startsWith("chats.db.corrupt-"))).toBe(how !== "missing");
    store.appendMessage(first, said("on we go"));
    store.flush();
    expect(open().loadState).toBe("loaded");
  });

  it("keeps both damaged files when recovering both backups", () => {
    const first = copied();
    damage();
    writeFileSync(at("workspace.json"), "{");
    const store = open();
    expect(store.chat(first)!.transcript).toEqual([said("first")]);
    for (const file of ["workspace.json", "chats.db"]) {
      expect(everyFile().some((name) => name.startsWith(`${file}.corrupt-`)), file).toBe(true);
    }
  });

  it("holds off saving if the missing database's copy can't be read", () => {
    copied();
    damage();
    rmSync(at("chats.db"));
    rmSync(at("chats.db.bak"));
    mkdirSync(at("chats.db.bak"));
    expect(open().writable).toBe(false);
  });

  it("takes the copy, and keeps it, when workspace.json came from its backup too", () => {
    const first = copied();
    for (const store of stores) store.close();
    for (const suffix of ["", "-wal", "-shm"]) rmSync(at(`chats.db${suffix}`), { force: true });
    rmSync(at("workspace.json"));
    const store = open();
    expect(store.loadState).toBe("recovered");
    expect(store.chatRecords().map((chat) => chat.id)).toEqual([first]);
  });

  it("never replaces the copy with an empty database", () => {
    copied();
    const kept = readFileSync(at("chats.db.bak"));
    utimesSync(at("chats.db.bak"), 1, 1);
    const empty = new ChatDatabase(join(root, "chats.db"));
    copyFileSync(at("chats.db.bak"), join(root, "chats.db.bak"));
    utimesSync(join(root, "chats.db.bak"), 1, 1);
    empty.copy();
    empty.close();
    expect(readFileSync(join(root, "chats.db.bak"))).toEqual(kept);
  });

  it("starts without chats when there is no copy, keeping the projects", () => {
    const store = open();
    store.createChat({ projectId: store.ensureProject("/work").id, connectionId: "local", provider: "claude", transcript: [said("x")] });
    store.flush();
    damage();
    const next = open();
    expect(next.loadState).toBe("corrupt");
    expect(existsSync(next.corruptPath!)).toBe(true);
    expect(next.projects()).toHaveLength(1);
    expect(next.chatRecords()).toEqual([]);
  });

  it("changes nothing when a newer Klein made it", () => {
    const store = open();
    store.ensureProject("/work");
    store.flush();
    store.close();
    const database = new Database(at("chats.db"), 1, "");
    database.exec("PRAGMA user_version = 9");
    database.close();
    const file = readFileSync(at("workspace.json"), "utf8");
    const next = open();
    expect(next.writable).toBe(false);
    expect(next.writeError).toContain("newer");
    next.ensureProject("/another");
    next.flush();
    expect(readFileSync(at("workspace.json"), "utf8")).toBe(file);
  });

  it("still shows the chats of a workspace.json that was lost", () => {
    const first = copied();
    for (const name of everyFile()) if (name.startsWith("workspace.")) rmSync(at(name));
    writeFileSync(at("workspace.json"), "{");
    const store = open();
    expect(store.loadState).toBe("corrupt");
    expect(store.chat(first)!.transcript).toEqual([said("first")]);
    expect(store.chatProject(store.chat(first)!)).toBeDefined();
  });

  it("says so when a save fails, and catches up once one works", () => {
    const store = open();
    const errors: Array<string | undefined> = [];
    store.onWriteError = (message) => errors.push(message);
    const { id } = store.createChat({ projectId: store.ensureProject("/work").id, connectionId: "local", provider: "claude", transcript: [said("one")] });
    store.flush();
    const other = new Database(at("chats.db"), 1, "");
    other.exec("ALTER TABLE messages RENAME TO away");
    store.appendMessage(id, said("two"));
    store.flush();
    store.appendMessage(id, said("three"));
    store.flush();
    expect(errors).toHaveLength(1);
    expect(store.searchChats("three")).toMatchObject([{ chatId: id }]);
    other.exec("ALTER TABLE away RENAME TO messages");
    other.close();
    store.flush();
    expect(errors.at(-1)).toBeUndefined();
    expect(open().chat(id)!.transcript.map((message) => message.text)).toEqual(["one", "two", "three"]);
  });
});

describe("chats in the database", () => {
  it("forgets a chat deleted before the first save, including the old backup", () => {
    before({ chats: [record("a", { transcript: [said("SECRETWORDS")] }), record("b")] });
    const store = open();
    store.deleteChat("a");
    store.flush();
    for (const name of everyFile()) expect(readFileSync(at(name), "latin1"), name).not.toContain("SECRETWORDS");
    writeFileSync(at("workspace.json"), "{");
    expect(open().chat("a")).toBeUndefined();
  });

  it("does not import a deletion again if the old workspace survived the database save", () => {
    before();
    const store = open();
    store.attachmentPaths();
    store.deleteChat("a");
    store.attachmentPaths();
    store.close();
    expect(readJson(at("workspace.json")).version).toBe(2);
    const again = open();
    expect(again.chat("a")).toBeUndefined();
    expect(again.layout().tabs).toEqual([]);
    expect(again.chat("b")!.transcript).toEqual(record("b").transcript);
    expect(readJson(at("workspace.json.before-sqlite")).chats.map((chat: ChatRecord) => chat.id)).not.toContain("a");
  });

  it("does not let a stale workspace write a deleted chat back", () => {
    before();
    const store = open();
    store.flush();
    const stale = open();
    store.deleteChat("a");
    store.flush();
    stale.updateChat("a", { title: "late" });
    stale.flush();
    expect(open().chat("a")).toBeUndefined();
  });

  it("finishes deleting when a damaged flat history was left beside a working workspace", () => {
    before();
    writeFileSync(at("sessions.json"), "[{");
    const store = open();
    store.flush();
    store.deleteChat("a");
    store.flush();
    expect(store.writeError).toBeUndefined();
    expect(readJson(at("workspace.json.before-sqlite")).chats.map((chat: ChatRecord) => chat.id)).not.toContain("a");
    expect(everyFile().some((name) => name.startsWith("sessions.json.corrupt-"))).toBe(true);
  });

  it("takes deleted chats out of the flat history too", () => {
    before();
    rmSync(at("workspace.json"));
    writeFileSync(at("sessions.json"), JSON.stringify([record("a"), record("b")].map((chat) => ({ ...chat, cwd: "/work" }))));
    const store = open();
    store.flush();
    store.deleteChat("a");
    store.flush();
    expect(readJson(at("sessions.json")).map((chat: ChatRecord) => chat.id)).toEqual(["b"]);
  });

  it("keeps a deletion pending while a reader prevents clearing the log", () => {
    before();
    const store = open();
    store.flush();
    const reader = new Database(at("chats.db"), 1, "");
    const worker = new ChatDatabase(at("chats.db"));
    try {
      reader.exec("BEGIN");
      reader.all("SELECT * FROM chats");
      store.onChatsDeleted = () => undefined;
      store.deleteChat("a");
      store.flush();
      worker.db.exec("PRAGMA busy_timeout = 0");
      expect(() => worker.forget(dir, ["a"])).toThrow();
      expect(worker.forgotten()).toEqual(["a"]);
      reader.exec("COMMIT");
      worker.forget(dir, ["a"]);
      expect(worker.forgotten()).toEqual([]);
    } finally {
      reader.close();
      worker.close();
    }
  });

  it("clears the pending deletion id from the database, copy and log", () => {
    const id = "41d71ead-8a9f-466b-8feb-c1b5194e2b55";
    before({ chats: [record(id), record("b")], layout: { tabs: [{ id: "tab", projectId: "p", chatId: id }] } });
    const store = open();
    store.flush();
    store.deleteChat(id);
    store.flush();
    const remaining = everyFile().filter((name) => readFileSync(at(name), "latin1").includes(id));
    expect(remaining).toEqual([]);
  });

  it("does not show a search hit from another chat if the message id was reused", () => {
    before({ chats: [record("a", { transcript: [said("sample one")] })] });
    const store = open();
    store.flush();
    const other = new ChatDatabase(at("chats.db"));
    const original = ChatDatabase.prototype.candidates;
    const spy = vi.spyOn(ChatDatabase.prototype, "candidates").mockImplementationOnce(function (this: ChatDatabase, needle) {
      const found = original.call(this, needle);
      other.save([{ id: "b", record: "{}", messages: { from: 0, replace: true, list: [said("sample two")] } }], ["a"]);
      return found;
    });
    try {
      expect(store.searchChats("sample")).toEqual([]);
    } finally {
      spy.mockRestore();
      other.close();
    }
  });

  it("are gone from every file once deleted", () => {
    before({ chats: [record("a", { transcript: [said("SECRETWORDS")], title: "SECRETWORDS" }), record("b")] });
    const store = open();
    store.flush();
    store.flush();
    store.deleteChat("a");
    store.flush();
    store.flush();
    for (const name of everyFile()) expect(readFileSync(at(name), "latin1"), name).not.toContain("SECRETWORDS");
    expect(readJson(at("workspace.json.before-sqlite")).chats).toHaveLength(1);
  });

  it("are taken out of the copies after the next launch when Klein quit before that was done", () => {
    before({ chats: [record("a", { transcript: [said("SECRETWORDS")] }), record("b")] });
    const store = open();
    store.flush();
    // The worker never got to it.
    store.onChatsDeleted = () => undefined;
    store.deleteChat("a");
    store.flush();
    store.close();
    expect(readFileSync(at("workspace.json.before-sqlite"), "utf8")).toContain("SECRETWORDS");
    expect(readFileSync(at("workspace.json.bak"), "utf8")).not.toContain("SECRETWORDS");
    // What the worker does first.
    const chatsLeft = new ChatDatabase(at("chats.db"));
    expect(chatsLeft.forgotten()).toEqual(["a"]);
    chatsLeft.forget(dir, chatsLeft.forgotten());
    expect(chatsLeft.forgotten()).toEqual([]);
    chatsLeft.close();
    for (const name of everyFile()) expect(readFileSync(at(name), "latin1"), name).not.toContain("SECRETWORDS");
  });

  it("come back as they were after a crash at any save, however they changed", () => {
    const store = open();
    const projectId = store.ensureProject("/work").id;
    const ids: string[] = [];
    let seed = 11;
    let copies = 0;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const create = (text: string) => ids.push(store.createChat({ projectId, connectionId: "local", provider: "codex", transcript: [said(text)] }).id);
    // More than are held in memory at once.
    for (let i = 0; i < 40; i += 1) create(`Start ${i}`);
    for (let step = 0; step < 250; step += 1) {
      const id = ids[random(ids.length)]!;
      const what = random(10);
      if (what < 4) store.appendMessage(id, said(`Reply ${step} é🙂`.repeat(1 + random(30)), "assistant"));
      else if (what === 4) create(`New ${step}`);
      else if (what === 5) store.deleteChat(ids.splice(random(ids.length), 1)[0]!);
      else if (what === 6) store.updateChat(id, { transcript: store.chat(id)!.transcript.slice(0, 1 + random(3)) });
      else if (what === 7) store.pinChat(id, random(2) === 0);
      else if (what === 8) store.updateChat(id, { title: `Title ${step}` });
      else store.archiveChat(id, random(2) === 0);
      if (random(3) > 0) continue;
      store.flush();
      const copy = join(root, `copy-${copies += 1}`);
      cpSync(dir, copy, { recursive: true });
      const after = open(copy);
      expect(chats(after), `step ${step}`).toEqual(chats(store));
      expect(after.chats()).toEqual(store.chats());
      after.close();
    }
  });

  it.each(["\0", "\ud800"])("preserves and searches text around a null or unpaired surrogate (%#)", (separator) => {
    const text = `start${separator}finish`;
    before({ chats: [record("a", { transcript: [said(text)] })] });
    open().flush();
    const again = open();
    expect(again.chat("a")!.transcript).toEqual([said(text)]);
    for (const query of ["finish", `t${separator}fi`]) expect(again.searchChats(query)).toMatchObject([{ chatId: "a" }]);
  });

  it("are found by any part of a word, as reading them all would", () => {
    const store = open();
    const projectId = store.ensureProject("/work").id;
    const words = ["Größe", "naïve", "100%", "it's", '"quoted"', "日本語テスト", "🙂🙂", "snake_case", "a-b", "NEAR", "İstanbul", "foo*bar", "x", "ΟΔΟΣ", "Привет", "STRAẞE"];
    let seed = 5;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let i = 0; i < 120; i += 1) {
      // The first hundred move in together, the rest are added one by one.
      if (i > 101) store.flush();
      store.createChat({ projectId, connectionId: "local", provider: "claude",
        transcript: Array.from({ length: 4 }, () => said(Array.from({ length: 6 }, () => words[random(words.length)]).join(random(2) ? " " : ""))) });
    }
    store.deleteChat(store.chatRecords()[3]!.id);
    const scan = (needle: string) => store.chatRecords()
      .filter((chat) => chat.transcript.some((message) => message.text.toLowerCase().includes(needle))).map((chat) => chat.id).sort();
    const queries = [...words, "rö", "röße", "ïve x", "00%", "t's", "本語", "本語テ", "🙂", "🙂🙂🙂", "e_c", "FOO*", "*ba", " x ", "ear", "stan", "nothing here", "οδοσ", "οδος", "ивет", "raße", '"', '""', "-"];
    for (const query of queries) {
      expect(store.searchChats(query, 1_000).map((hit) => hit.chatId).sort(), query).toEqual(query.trim() ? scan(query.trim().toLowerCase()) : []);
    }
  });

  it("name the files attached to them, ones not saved yet too", () => {
    const store = open();
    const projectId = store.ensureProject("/work").id;
    const file = (path: string) => [{ path, name: path, kind: "file" }] as unknown as NonNullable<TranscriptMessage["attachments"]>;
    const chat = store.createChat({ projectId, connectionId: "local", provider: "claude", transcript: [{ ...said("see"), attachments: file("/one") }] });
    store.flush();
    store.appendMessage(chat.id, { ...said("and"), attachments: file("/two") });
    expect(store.attachmentPaths()).toEqual(new Set(["/one", "/two"]));
    store.deleteChat(chat.id);
    expect(store.attachmentPaths()).toEqual(new Set());
  });

  it("reclaims disk space in chats.db when fold runs after deleting chats", () => {
    const store = open();
    const projectId = store.ensureProject("/work").id;
    const body = "Reclaimable message content for vacuum verification. ".repeat(60);
    const ids: string[] = [];
    for (let i = 0; i < 120; i += 1) {
      ids.push(store.createChat({
        projectId,
        connectionId: "local",
        provider: "claude",
        transcript: [said(`prompt ${i}`), said(`${body} ${i}`, "assistant")],
      }).id);
    }
    store.flush();
    store.onChatsDeleted = () => undefined;
    for (let i = 0; i < 100; i += 1) store.deleteChat(ids[i]!);
    store.flush();
    store.close();

    const db = new ChatDatabase(at("chats.db"), true);
    try {
      const beforePages = Number(db.db.get("PRAGMA page_count")?.["page_count"]);
      const beforeFree = Number(db.db.get("PRAGMA freelist_count")?.["freelist_count"]);
      expect(beforeFree).toBeGreaterThan(beforePages / 5);
      const beforeSize = statSync(at("chats.db")).size;
      db.fold();
      const afterSize = statSync(at("chats.db")).size;
      expect(afterSize).toBeLessThan(beforeSize * 0.6);
    } finally {
      db.close();
    }
  });

  it("does not throw if Database.close() is called while synced() is in flight", async () => {
    const db = new Database(at("race.db"), 1, "CREATE TABLE t (id INTEGER PRIMARY KEY, body TEXT)");
    db.run("INSERT INTO t (body) VALUES (?)", "hello");
    const syncing = db.synced();
    db.close();
    await expect(syncing).resolves.toBeUndefined();
  });
});
