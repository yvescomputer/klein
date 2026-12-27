import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorkspaceStore } from "../src/main/store.js";

vi.mock("electron", () => ({ safeStorage: { isEncryptionAvailable: () => false } }));

let root: string;
let dir: string;
let copies = 0;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "klein-journal-"));
  dir = join(root, "live");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
});

const main = (at = dir) => join(at, "workspace.json");
const journal = (at = dir) => join(at, "workspace.journal");
/** What an older save's journal lines are made of here: Klein keeps its config in this file, and the chats in chats.db. */
const rename = (store: WorkspaceStore, title: string) => store.renameProject(store.projects()[0]!.id, title);
const name = (store: WorkspaceStore) => store.projects()[0]!.name;
const state = (store: WorkspaceStore) =>
  JSON.parse(JSON.stringify({ chats: store.chatRecords().map((chat) => ({ ...chat, transcript: chat.transcript })), projects: store.projects(), layout: store.layout(), bounds: store.windowBounds() }));
/** What the next launch would find if Klein was killed now. */
const crashed = () => {
  const copy = join(root, `copy-${copies++}`);
  cpSync(dir, copy, { recursive: true });
  return copy;
};
const saved = async (store: WorkspaceStore) => {
  store.save();
  await vi.advanceTimersByTimeAsync(1_000);
  await store.settled();
};

/** A store past its first full writes, so small changes go to the journal. */
async function open() {
  const store = new WorkspaceStore(dir);
  const projectId = store.ensureProject("/work").id;
  const chat = (title: string) => {
    const { id } = store.createChat({ projectId, connectionId: "local", provider: "claude", title, transcript: [{ role: "user", text: `${title} λ "x"\n` }] });
    store.saveLayout({ ...store.layout(), tabs: [...store.layout().tabs, { id: `tab-${id}`, projectId, connectionId: "local", chatId: id }] });
    return id;
  };
  const ids = ["one", "two", "three"].map(chat);
  store.flush();
  store.flush();
  store.flush();
  return { store, chat, ids };
}

it("adds a small change to the journal and leaves workspace.json alone", async () => {
  const { store, ids } = await open();
  const before = statSync(main()).ino;
  rename(store, "Renamed");
  await saved(store);
  expect(statSync(main()).ino).toBe(before);
  const size = statSync(journal()).size;
  // Chats have a database of their own.
  store.appendMessage(ids[1]!, { role: "assistant", text: "Done" });
  await saved(store);
  expect(statSync(journal()).size).toBe(size);
  store.saveLayout({ ...store.layout(), activeTabId: `tab-${ids[0]}` });
  await saved(store);
  expect(statSync(journal()).size - size).toBeLessThan(400);
  expect(state(new WorkspaceStore(crashed()))).toEqual(state(store));
  // Nothing changed, nothing written.
  const now = statSync(journal()).size;
  await saved(store);
  expect(statSync(journal()).size).toBe(now);
});

it("comes back exactly as it was after a crash at any save, even with a damaged workspace.json", async () => {
  const { store, chat, ids } = await open();
  let seed = 7;
  let file = 0;
  let journaled = false;
  let journalSize = 0;
  let inJournal = 0;
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  for (let step = 0; step < 150; step++) {
    const id = ids[random(ids.length)]!;
    const what = random(12);
    if (what < 4) store.appendMessage(id, { role: "assistant", text: `Reply ${step} é`.repeat(1 + random(40)) });
    else if (what === 4) ids.push(chat(`New ${step}`));
    else if (what === 5) store.saveLayout({ ...store.layout(), tabs: [...store.layout().tabs].reverse() });
    else if (what === 6) store.saveLayout({ ...store.layout(), tabs: store.layout().tabs.slice(1) });
    else if (what === 7) store.saveWindowBounds({ width: 800 + step, height: 600 });
    else if (what === 8) store.updateChat(id, { transcript: [{ role: "user", text: `Again ${step}` }] });
    else if (what === 9 && ids.length > 2) store.deleteChat(ids.splice(random(ids.length), 1)[0]!);
    else if (what === 10) store.flush();
    else rename(store, `Project ${step}`);
    await saved(store);
    const copy = crashed();
    // In use from its first line after the file was last written; saves of only chats touch neither.
    const lines = existsSync(journal()) ? statSync(journal()).size : 0;
    if (statSync(main()).ino !== file) journaled = false;
    else if (lines !== journalSize) journaled = true;
    file = statSync(main()).ino;
    journalSize = lines;
    expect(state(new WorkspaceStore(copy)), `step ${step}`).toEqual(state(store));
    // While the journal is in use, losing workspace.json costs nothing at all.
    if (!journaled) continue;
    inJournal++;
    writeFileSync(main(copy), "{");
    expect(state(new WorkspaceStore(copy)), `step ${step}, damaged`).toEqual(state(store));
    const { transcript } = store.chat(ids[0]!)!;
    expect(new WorkspaceStore(copy).chat(ids[0]!)!.transcript).toEqual(transcript);
  }
  expect(inJournal).toBeGreaterThan(50);
}, 30_000);

it("is at most one save behind when workspace.json is damaged right after the journal was folded in", async () => {
  const { store, ids } = await open();
  rename(store, "In the first journal");
  await saved(store);
  rename(store, "Folded in");
  store.appendMessage(ids[0]!, { role: "assistant", text: "Not in that file" });
  store.flush();
  const folded = crashed();
  writeFileSync(main(folded), "{");
  const behind = new WorkspaceStore(folded);
  expect(name(behind)).toBe("In the first journal");
  expect(behind.chat(ids[0]!)!.transcript.at(-1)!.text).toBe("Not in that file");
  rename(store, "In the second journal");
  await saved(store);
  const copy = crashed();
  writeFileSync(main(copy), "{");
  const reopened = new WorkspaceStore(copy);
  expect(reopened.loadState).toBe("recovered");
  expect(state(reopened)).toEqual(state(store));
});

it("keeps every whole line of a journal a crash cut short", async () => {
  const { store } = await open();
  const states = [state(store)];
  for (let i = 0; i < 4; i++) {
    rename(store, `Line ${i}`);
    await saved(store);
    states.push(state(store));
  }
  const whole = readFileSync(journal());
  const copy = crashed();
  let reached = 0;
  for (let end = 0; end <= whole.length; end += end > whole.length - 3 ? 1 : 7) {
    writeFileSync(journal(copy), whole.subarray(0, end));
    const lines = Math.max(0, whole.subarray(0, end).toString("latin1").split("\n").length - 2);
    expect(state(new WorkspaceStore(copy))).toEqual(states[lines]);
    reached = Math.max(reached, lines);
  }
  expect(reached).toBe(4);
  // A flipped byte in the middle: up to there.
  const flipped = Buffer.from(whole);
  const at = whole.indexOf("Line 2");
  flipped[at] = 77;
  writeFileSync(journal(copy), flipped);
  expect(state(new WorkspaceStore(copy))).toEqual(states[2]);
});

it("leaves the journal out once something else has written workspace.json", async () => {
  const { store } = await open();
  rename(store, "Journaled");
  await saved(store);
  const copy = crashed();
  const edited = JSON.parse(readFileSync(main(copy), "utf8"));
  edited.projects[0].name = "Written by another Klein";
  writeFileSync(main(copy), JSON.stringify(edited));
  expect(name(new WorkspaceStore(copy))).toBe("Written by another Klein");

  // While running: noticed, and written in full.
  writeFileSync(main(), JSON.stringify(edited));
  rename(store, "Later");
  await saved(store);
  expect(JSON.parse(readFileSync(main(), "utf8")).projects[0].name).toBe("Later");
  expect(state(new WorkspaceStore(crashed()))).toEqual(state(store));
});

it("removes a deleted chat's words from every file by the next save", async () => {
  const { store, ids } = await open();
  store.appendMessage(ids[0]!, { role: "assistant", text: "SECRETWORDS" });
  await saved(store);
  store.deleteChat(ids[0]!);
  await saved(store);
  store.appendMessage(ids[1]!, { role: "assistant", text: "Next" });
  await saved(store);
  for (const name of readdirSync(dir)) expect(readFileSync(join(dir, name), "latin1"), name).not.toContain("SECRETWORDS");
});

it("puts a chat's worktree in workspace.json itself, where another Klein looks before removing one", async () => {
  const { store, ids } = await open();
  store.updateChat(ids[0]!, { worktree: { path: "/wt/new", branch: "klein/new" } } as never);
  await saved(store);
  expect(JSON.parse(readFileSync(main(), "utf8")).chats[0].worktree.path).toBe("/wt/new");
});

it("ends with everything in workspace.json after a flush", async () => {
  const { store } = await open();
  rename(store, "Last words");
  await saved(store);
  expect(existsSync(journal())).toBe(true);
  store.flush();
  expect(JSON.parse(readFileSync(main(), "utf8")).projects[0].name).toBe("Last words");
});

it("keeps the newer state when a flush overtakes a journal write", async () => {
  const { store, ids } = await open();
  for (let i = 0; i < 20; i++) {
    store.appendMessage(ids[0]!, { role: "assistant", text: `Before ${i}` });
    rename(store, `Before ${i}`);
    store.save();
    vi.advanceTimersByTime(1_000);
    for (let turn = 0; turn < i % 5; turn++) await new Promise((resolve) => setImmediate(resolve));
    store.appendMessage(ids[0]!, { role: "assistant", text: `After ${i}` });
    rename(store, `After ${i}`);
    store.flush();
    expect(state(new WorkspaceStore(crashed()))).toEqual(state(store));
    await store.settled();
    expect(state(new WorkspaceStore(crashed()))).toEqual(state(store));
  }
});

it("folds the journal into workspace.json once it has grown", async () => {
  const { store } = await open();
  rename(store, "Small");
  await saved(store);
  const before = statSync(main()).ino;
  const other = store.ensureProject("/other").id;
  store.renameProject(other, "x".repeat(700 * 1024));
  await saved(store);
  expect(statSync(main()).ino).toBe(before);
  store.renameProject(other, "y".repeat(400 * 1024));
  await saved(store);
  expect(statSync(main()).ino).not.toBe(before);
  expect(store.projects().map((project) => project.name)).toContain("Small");
  expect(state(new WorkspaceStore(crashed()))).toEqual(state(store));
  // And starts a new, small one.
  store.saveWindowBounds({ width: 900, height: 600 });
  await saved(store);
  expect(statSync(journal()).size).toBeLessThan(2_000);
  expect(state(new WorkspaceStore(crashed()))).toEqual(state(store));
});
