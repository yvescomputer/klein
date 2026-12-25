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
const state = (store: WorkspaceStore) =>
  JSON.parse(JSON.stringify({ chats: store.chatRecords(), projects: store.projects(), layout: store.layout(), bounds: store.windowBounds() }));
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
  store.appendMessage(ids[1]!, { role: "assistant", text: "Done" });
  await saved(store);
  expect(statSync(main()).ino).toBe(before);
  const size = statSync(journal()).size;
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
    // Changed in place, as callers holding a record do.
    else store.chat(id)!.transcript[0]!.text += "!";
    await saved(store);
    const copy = crashed();
    const journaled = statSync(main()).ino === file;
    file = statSync(main()).ino;
    expect(state(new WorkspaceStore(copy)), `step ${step}`).toEqual(state(store));
    // While the journal is in use, losing workspace.json costs nothing at all.
    if (!journaled) continue;
    inJournal++;
    writeFileSync(main(copy), "{");
    expect(state(new WorkspaceStore(copy)), `step ${step}, damaged`).toEqual(state(store));
  }
  expect(inJournal).toBeGreaterThan(50);
}, 30_000);

it("is at most one save behind when workspace.json is damaged right after the journal was folded in", async () => {
  const { store, ids } = await open();
  store.appendMessage(ids[0]!, { role: "assistant", text: "In the first journal" });
  await saved(store);
  const journaled = state(store);
  store.appendMessage(ids[0]!, { role: "assistant", text: "Folded in" });
  store.flush();
  const folded = crashed();
  writeFileSync(main(folded), "{");
  expect(state(new WorkspaceStore(folded))).toEqual(journaled);
  store.appendMessage(ids[2]!, { role: "assistant", text: "In the second journal" });
  await saved(store);
  const copy = crashed();
  writeFileSync(main(copy), "{");
  const reopened = new WorkspaceStore(copy);
  expect(reopened.loadState).toBe("recovered");
  expect(state(reopened)).toEqual(state(store));
});

it("keeps every whole line of a journal a crash cut short", async () => {
  const { store, ids } = await open();
  const states = [state(store)];
  for (let i = 0; i < 4; i++) {
    store.appendMessage(ids[i % 3]!, { role: "assistant", text: `Line ${i}` });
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
  const { store, ids } = await open();
  store.updateChat(ids[0]!, { title: "Journaled" });
  await saved(store);
  const copy = crashed();
  const edited = JSON.parse(readFileSync(main(copy), "utf8"));
  edited.chats[0].title = "Written by an older Klein";
  writeFileSync(main(copy), JSON.stringify(edited));
  expect(new WorkspaceStore(copy).chat(ids[0]!)!.title).toBe("Written by an older Klein");

  // While running: noticed, and written in full.
  writeFileSync(main(), JSON.stringify(edited));
  store.updateChat(ids[1]!, { title: "Later" });
  await saved(store);
  expect(JSON.parse(readFileSync(main(), "utf8")).chats[1].title).toBe("Later");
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
  for (const name of readdirSync(dir)) expect(readFileSync(join(dir, name), "utf8"), name).not.toContain("SECRETWORDS");
});

it("puts a chat's worktree in workspace.json itself, where another Klein looks before removing one", async () => {
  const { store, ids } = await open();
  store.updateChat(ids[0]!, { worktree: { path: "/wt/new", branch: "klein/new" } } as never);
  await saved(store);
  expect(JSON.parse(readFileSync(main(), "utf8")).chats[0].worktree.path).toBe("/wt/new");
});

it("ends with everything in workspace.json after a flush, as an older Klein reads it", async () => {
  const { store, ids } = await open();
  store.appendMessage(ids[0]!, { role: "assistant", text: "Last words" });
  await saved(store);
  expect(existsSync(journal())).toBe(true);
  store.flush();
  expect(JSON.parse(readFileSync(main(), "utf8")).chats).toEqual(JSON.parse(JSON.stringify(store.chatRecords())));
});

it("keeps the newer state when a flush overtakes a journal write", async () => {
  const { store, ids } = await open();
  for (let i = 0; i < 20; i++) {
    store.appendMessage(ids[0]!, { role: "assistant", text: `Before ${i}` });
    store.save();
    vi.advanceTimersByTime(1_000);
    for (let turn = 0; turn < i % 5; turn++) await new Promise((resolve) => setImmediate(resolve));
    store.appendMessage(ids[0]!, { role: "assistant", text: `After ${i}` });
    store.flush();
    expect(state(new WorkspaceStore(crashed()))).toEqual(state(store));
    await store.settled();
    expect(state(new WorkspaceStore(crashed()))).toEqual(state(store));
  }
});

it("folds the journal into workspace.json once it has grown", async () => {
  const { store, ids } = await open();
  store.updateChat(ids[1]!, { title: "Small" });
  await saved(store);
  const before = statSync(main()).ino;
  store.appendMessage(ids[0]!, { role: "assistant", text: "x".repeat(3 * 1024 * 1024) });
  await saved(store);
  expect(statSync(main()).ino).toBe(before);
  store.appendMessage(ids[0]!, { role: "assistant", text: "y".repeat(1024 * 1024) });
  await saved(store);
  expect(statSync(main()).ino).not.toBe(before);
  expect(JSON.parse(readFileSync(main(), "utf8")).chats[1].title).toBe("Small");
  expect(state(new WorkspaceStore(crashed()))).toEqual(state(store));
  // And starts a new, small one.
  store.updateChat(ids[2]!, { title: "After" });
  await saved(store);
  expect(statSync(journal()).size).toBeLessThan(2_000);
  expect(state(new WorkspaceStore(crashed()))).toEqual(state(store));
});
