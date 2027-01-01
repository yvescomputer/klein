// Cases for what the window's tests only reach through its pages, drawn at random: the side panel's tabs, the sidebar's
// groups and their order, search in documents and the names of times. Written as `tools/record.mjs` writes calls.
//   node tools/more-cases.mjs [rounds] [seed] [file]
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { MODEL, load } from "./bundle.mjs";

const [rounds = "20", seed = "1", file = join(MODEL, "tests/data/more-cases.jsonl")] = process.argv.slice(2);
// One with summer time.
process.env.TZ = "America/New_York";
const NOW = Date.UTC(2026, 2, 5, 15, 20);
Date.now = () => NOW;
globalThis.document = { body: { dataset: {} } };
globalThis.window = globalThis;

const ts = await load(`
  export { EMPTY_PANEL, reducePanel, restorePanel } from "./panel-surfaces.js";
  export { filterPaths } from "./panel-files.js";
  export { findMatches } from "./document-links.js";
  export { greeting } from "./ui/greeting.js";
  export { inboxSections, holdSections, nextUp, SECTIONS } from "./ui/list/inbox.js";
  export { shelfOf, familyShelf, wakeLabel, wakeNote } from "./sidebar-shelves.js";
  export { sortSidebarTabs } from "./chat-sort.js";
  export { recentOrder } from "./chat-walk.js";
  export { draftTab, subthreadGroups } from "./state.js";
  export { untilTime } from "./until-time.js";
`);

let state = Number(seed) * 7919 + 1;
const random = (n) => (state = (state * 48271) % 2147483647) % n;
const pick = (list) => list[random(list.length)];
const some = (chance) => random(100) < chance;

const lines = [];
const write = (fn, args, result) => lines.push(JSON.stringify({ fn, now: NOW, zone: process.env.TZ, projects: [], args, result: result ?? null }));

// ---- the side panel ----------------------------------------------------------------

const KINDS = ["review", "run", "checklist", "workflow", "computer", "document", "files"];
const PATHS = ["src/a.ts", "src/b.ts", "README.md", "docs/guide.md"];
function panelAction(panel) {
  const id = some(8) ? "gone" : panel.surfaces.length ? pick(panel.surfaces).id : "files";
  return pick([
    () => ({ type: "show", kind: pick(KINDS) }),
    () => ({ type: "open-browser", ...(some(60) ? { url: `https://example.com/${random(5)}` } : {}), ...(some(50) ? { reuse: true } : {}) }),
    () => ({ type: "open-file", path: pick(PATHS), ...(some(30) ? { keep: true } : {}) }),
    () => ({ type: "activate", id }),
    () => ({ type: "close-surface", id }),
    () => ({ type: "close-surface", id }),
    () => (some(30) ? { type: "close-others", id } : { type: "keep", id }),
    () => ({ type: "move", id, to: random(7) }),
    () => ({ type: "stack", id: some(20) ? null : id }),
    () => ({ type: "maximize", ...(some(50) ? { on: some(50) } : {}) }),
    () => ({ type: "split", ratio: random(120) / 100 }),
    () => ({ type: "browser-meta", id, url: `https://example.com/${random(5)}`, title: pick(["Home", "Docs"]) }),
    () => ({ type: "set-open", open: some(60) }),
  ])();
}
for (let round = 0; round < rounds; round += 1) {
  const steps = [];
  let panel = ts.EMPTY_PANEL;
  for (let i = 0; i < 25; i += 1) {
    const action = panelAction(panel);
    panel = ts.reducePanel(panel, action);
    steps.push([action, panel]);
  }
  // A tab's id is made anew, so the Rust side answers the whole run itself and finds its own by their place.
  write("panel-surfaces.reducePanel", [steps.map(([action], i) => {
    const before = i === 0 ? ts.EMPTY_PANEL : steps[i - 1][1];
    const at = before.surfaces.findIndex((surface) => surface.id === action.id);
    return at < 0 ? action : { ...action, id: at };
  })], steps.map(([, after]) => after));
  const broken = [null, 4, { kind: "custom", id: "custom" }, { kind: "file" }, { kind: "browser", id: "x" }, { kind: "files", id: "files" }];
  const saved = {
    ...panel, surfaces: [...panel.surfaces, pick(broken), pick(broken)],
    ...(some(20) ? { active: "custom" } : {}), ...(some(20) ? { split: pick(["a", 4, null]) } : {}), ...(some(10) ? { surfaces: "none" } : {}),
  };
  write("panel-surfaces.restorePanel", [saved], ts.restorePanel(saved));
}

// ---- the sidebar -------------------------------------------------------------------

const SHELVES = ["Needs you", "Ready to review", "Pinned", "Working", "Active", "Snoozed"];
const NAMES = { "Needs you": "NeedsYou", "Ready to review": "ReadyToReview" };
const shelfName = (shelf) => NAMES[shelf] ?? shelf;
function sidebarTab(i, parents) {
  const running = some(25);
  const items = [{ kind: "user", id: `u${i}`, text: "Go", at: 1, ...(running ? {} : { turnEndedAt: 2, ...(some(20) ? { turnOutcome: "failed" } : {}) }) }];
  if (running && some(50)) items.push({ kind: "permission", id: `p${i}`, request: { id: `r${i}`, kind: pick(["shell", "question"]), title: "Run", ...(some(50) ? { questions: [] } : {}) } });
  return {
    ...ts.draftTab("p", "local"), id: `t${i}`, chatId: `c${i}`, provider: "claude", status: pick(["live", "live", "cold", "error"]),
    title: `Chat ${i}`, items, running, unread: !running && some(40), ...(some(15) ? { pinned: true } : {}), ...(some(70) ? { openedAt: random(40) } : {}),
    ...(parents.length > 0 && some(25) ? { startedBy: pick(parents) } : {}),
  };
}
for (let round = 0; round < rounds; round += 1) {
  const tabs = [];
  for (let i = 0; i < 12; i += 1) tabs.push(sidebarTab(i, tabs.filter((tab) => !tab.startedBy).map((tab) => tab.chatId)));
  const chats = Object.fromEntries(tabs.filter(() => some(80)).map((tab) => [tab.chatId, {
    id: tab.chatId, projectId: "p", connectionId: "local", provider: "claude", title: tab.title, createdAt: 1, updatedAt: random(40), messageCount: random(5),
  }]));
  const chatMap = new Map(Object.entries(chats));
  const sorted = ts.sortSidebarTabs(tabs, chatMap);
  write("chat-sort.sortSidebarTabs", [tabs, chats], sorted.map((tab) => tab.id));

  const snoozed = Object.fromEntries(tabs.filter(() => some(30)).map((tab) => [tab.chatId, {
    at: random(40), until: NOW + pick([-5, 5, 3_600_000]), ...(some(80) ? { messages: random(5) } : {}), running: some(50), unread: some(50), ...(some(20) ? { failed: true } : {}),
  }]));
  const shelves = new Map(tabs.map((tab) => [tab.id, ts.shelfOf(tab, chatMap.get(tab.chatId), snoozed[tab.chatId], NOW)]));
  write("sidebar-shelves.shelfOf", [tabs, chats, snoozed], Object.fromEntries([...shelves].map(([id, shelf]) => [id, shelfName(shelf)])));

  const groups = ts.subthreadGroups(sorted);
  const family = (tab) => [tab, ...(groups.get(tab.chatId) ?? [])];
  const roots = sorted.filter((tab) => ![...groups.values()].some((group) => group.includes(tab)));
  const placed = new Map(roots.map((tab) => [tab.id, ts.familyShelf(tab, family(tab), shelves)]));
  write("sidebar-shelves.familyShelf", [sorted, Object.fromEntries([...shelves].map(([id, shelf]) => [id, shelfName(shelf)]))], Object.fromEntries([...placed].map(([id, shelf]) => [id, shelfName(shelf)])));

  const reading = some(50) ? pick(tabs).id : undefined;
  const named = (shelf) => roots.filter((tab) => placed.get(tab.id) === shelf);
  const ids = (sections) => Object.fromEntries(Object.entries(sections).map(([name, list]) => [name, list.map((tab) => tab.id)]));
  const at = (tab) => chats[tab.chatId]?.updatedAt ?? 0;
  const inbox = ts.inboxSections(named, at, family, reading);
  write("ui/list/inbox.inboxSections", [sorted, Object.fromEntries([...placed].map(([id, shelf]) => [id, shelfName(shelf)])), chats, reading ?? null], ids(inbox));

  const split = (list) => { const at = random(list.length + 1); return [list.slice(0, at), list.slice(at)]; };
  const [chatRows, earlier] = split([...inbox.pinned, ...inbox.read]);
  const rows = { needs: inbox.needs, done: inbox.done, chats: chatRows, earlier, working: inbox.working };
  const before = { needs: [], done: [], chats: [], earlier: [], working: [] };
  for (const tab of [...roots].reverse()) if (some(80)) before[pick(ts.SECTIONS)].push(tab);
  const moving = some(50);
  const held = ts.holdSections(rows, before, moving);
  write("ui/list/inbox.holdSections", [sorted, ids(rows), ids(before), moving], ids(held));
  const active = some(80) ? pick(tabs).id : undefined;
  write("ui/list/inbox.nextUp", [sorted, ids(held), active ?? null], ts.nextUp(held, family, active)?.id);

  const visits = Object.fromEntries(tabs.filter(() => some(40)).map((tab) => [tab.id, random(60)]));
  globalThis.localStorage = { getItem: () => JSON.stringify(snoozed), setItem() {} };
  const away = new Map(Object.entries(snoozed));
  write("chat-walk.recentOrder", [tabs, active ?? null, visits, snoozed], ts.recentOrder(tabs, active, new Map(Object.entries(visits)), away));
}

// ---- files, documents and times ----------------------------------------------------

const WORDS = ["file10", "File2", "file1", "README", "readme", "über", "Uber", "zebra", "_private", ".env", "a-b", "a b", "Ångström", "angstrom", "1", "02", "10", "éclair", "ecole", "ß", "ss", "src", "Test", "test"];
const PARTS = ["src", "lib", "Main", "app.tsx", "index.ts", "über.md", "the long name.txt", "a", "b.rs"];
for (let round = 0; round < rounds; round += 1) {
  const names = WORDS.filter(() => some(70)).sort(() => random(3) - 1);
  write("panel-files.names", [names], [...names].sort((a, b) => a.localeCompare(b, "en-US", { numeric: true, sensitivity: "base" })));
  const files = [...new Set(Array.from({ length: 20 }, () => Array.from({ length: 1 + random(4) }, () => pick(PARTS)).join("/")))];
  const query = pick(["a", "ap", "src", "MAIN", "sit", "über", " lib ", "", "zzz", "b.rs", "x t"]);
  write("panel-files.filterPaths", [files, query, 200], ts.filterPaths(files, query));
  // No letter that grows in lower case: after one, the TypeScript's places are off, or it throws.
  const words = ["Gradient", "descent", " ", "\n", "  the ", "GRADIENT DESCENT", "é", "a"];
  const page = () => (some(15) ? null : ((items) => ({ items, eol: items.map(() => some(40)) }))(Array.from({ length: 8 }, () => pick(words))));
  const pages = [page(), page(), page()];
  const search = pick(["gradient descent", "a", "the", " descent  the", "é", ""]);
  write("document-links.findMatches", [pages, search], ts.findMatches(pages.map((entry) => entry ?? undefined), search));
  const when = NOW - 40 * 86_400_000 + random(80 * 86_400) * 1000;
  write("ui/greeting.greeting", [when], ts.greeting(new Date(when)));
  write("sidebar-shelves.wakeLabel", [Math.max(when, NOW), NOW], ts.wakeLabel(Math.max(when, NOW), NOW));
  write("sidebar-shelves.wakeNote", [Math.max(when, NOW), NOW], ts.wakeNote(Math.max(when, NOW), NOW));
  write("until-time.untilTime", [when, NOW], ts.untilTime(when, NOW));
}

writeFileSync(file, `${lines.join("\n")}\n`);
console.log(`${lines.length} calls`);
