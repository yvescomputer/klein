import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { compactTimeline, MAX_ITEMS } from "../src/shared/timeline.js";
import { cutIds, type Body } from "../src/shared/timeline-rows.js";
import type { TranscriptMessage } from "../src/shared/ipc.js";

vi.mock("electron", () => ({
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (value: string) => Buffer.from(value),
    decryptString: (value: Buffer) => value.toString(),
  },
}));

const { TimelineStore, fromLegacy } = await import("../src/main/timelines.js");
const { Database } = await import("../src/main/database.js");
const { initialTimeline } = await import("../src/renderer/state.js");

const CHAT = "0b3c7d4e-1f2a-4b5c-8d9e-0f1a2b3c4d5e";

let dir: string;
const file = () => join(dir, "timelines", `${CHAT}.json`);
/** What a Klein from before the database left. */
const leave = (path: string, contents: unknown) => {
  mkdirSync(join(dir, "timelines"), { recursive: true });
  writeFileSync(path, typeof contents === "string" ? contents : JSON.stringify(contents));
};
const stores: InstanceType<typeof TimelineStore>[] = [];
const open = () => {
  const store = new TimelineStore(dir);
  stores.push(store);
  return store;
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "klein-timelines-"));
});

afterEach(async () => {
  for (const store of stores.splice(0)) {
    await store.settled();
    store.close();
  }
  rmSync(dir, { recursive: true, force: true });
});

/** `turns` turns of a prompt and `perTurn - 1` tool rows each. */
function timeline(turns: number, perTurn: number): unknown[] {
  const items: unknown[] = [];
  for (let turn = 1; turn <= turns; turn += 1) {
    items.push({ kind: "user", id: `u${turn}`, text: `prompt ${turn}` });
    for (let row = 1; row < perTurn; row += 1) {
      items.push({ kind: "tool", id: `t${turn}.${row}`, input: {}, output: "", status: "success" });
    }
  }
  return items;
}

function transcript(turns: number): TranscriptMessage[] {
  return Array.from({ length: turns }, (_, index) => [
    { role: "user" as const, text: `prompt ${index + 1}` },
    { role: "assistant" as const, text: `reply ${index + 1}` },
  ]).flat();
}

describe("compactTimeline", () => {
  it("keeps a short timeline whole", () => {
    const items = timeline(3, 4);
    expect(compactTimeline(items)).toBe(items);
  });

  it("retains the conversation and the latest activity even across a turn boundary", () => {
    const items = timeline(100, 30);
    const kept = compactTimeline(items);
    expect(kept.slice(-MAX_ITEMS)).toEqual(items.slice(-MAX_ITEMS));
    expect(kept.slice(0, -MAX_ITEMS)).toEqual(timeline(34, 1));
    expect(compactTimeline(kept)).toEqual(kept);
  });
});

describe("fromLegacy", () => {
  it("takes a list under the cap as starting at the first turn", () => {
    const items = timeline(3, 2);
    expect(fromLegacy(items, transcript(5))).toEqual({ items, userOffset: 0 });
  });

  it("places a list an older version trimmed by its prompts, dropping a half-kept turn", () => {
    // What the old slice(-2000) left: the tail of turn 34, then turns 35–100.
    const items = timeline(100, 30).slice(-MAX_ITEMS);
    expect(items[0]).toMatchObject({ kind: "tool" });
    const restored = fromLegacy(items, transcript(100));
    expect(restored.userOffset).toBe(34);
    expect(restored.items[0]).toMatchObject({ kind: "user", text: "prompt 35" });

    // Two turns ran from a phone after the last save: still placed by text.
    expect(fromLegacy(items, transcript(102)).userOffset).toBe(34);
  });

  it("keeps only the turns that line up in a list an older version topped up with ones it had", () => {
    // The old reopen appended the turns it counted as missing — 67–100 again,
    // as text — and saved that, trimmed; then one more turn ran.
    const opened = timeline(100, 30).slice(-MAX_ITEMS);
    for (let turn = 67; turn <= 100; turn += 1) {
      opened.push({ kind: "user", id: `s${turn}`, text: `prompt ${turn}` });
      opened.push({ kind: "assistant", id: `r${turn}`, text: `reply ${turn}` });
    }
    const items = [...opened.slice(-MAX_ITEMS), ...timeline(101, 30).slice(-30)].slice(-MAX_ITEMS);

    const restored = fromLegacy(items, transcript(101));
    // Turns 38–100 as they were; 1–37 and 101 come back from the transcript.
    expect(restored.userOffset).toBe(37);
    const prompts = restored.items.filter((item) => (item as { kind: string }).kind === "user");
    expect(prompts.map((item) => (item as { text: string }).text)).toEqual(
      Array.from({ length: 63 }, (_, index) => `prompt ${index + 38}`),
    );
    expect(restored.items.at(-1)).toMatchObject({ kind: "tool", id: "t100.29" });

    // Reopened, every prompt shows once, in order.
    const reopened = initialTimeline({ timeline: restored.items, timelineOffset: restored.userOffset, transcript: transcript(101) });
    expect(reopened.flatMap((item) => (item.kind === "user" ? [item.text] : []))).toEqual(
      Array.from({ length: 101 }, (_, index) => `prompt ${index + 1}`),
    );
  });

  it("leaves a list that lines up nowhere to the transcript", () => {
    const items = timeline(100, 30).slice(-MAX_ITEMS);
    expect(fromLegacy(items, transcript(20).map((message) => ({ ...message, text: `other ${message.text}` })))).toEqual(
      { items: [], userOffset: 20 },
    );
  });
});

describe("TimelineStore", () => {
  it("reopens an oversized interrupted turn with its partial replies, even after another save", async () => {
    const store = open();
    const prompts: TranscriptMessage[] = [{ role: "user", text: "start" }, { role: "user", text: "continue" }];
    const items = [
      { kind: "user", id: "u", text: "start", turnId: "1", at: 1, turnOutcome: "interrupted" },
      { kind: "assistant", id: "a", text: "first update", streaming: false },
      { kind: "steer", id: "s", text: "continue", at: 2 },
      ...timeline(1, MAX_ITEMS + 20).slice(1),
      { kind: "assistant", id: "b", text: "last update", streaming: true },
    ];
    await store.write(CHAT, items);
    for (let pass = 0; pass < 2; pass++) {
      const saved = (await open().read(CHAT))!;
      expect(saved.userOffset).toBe(0);
      const reopened = initialTimeline({ timeline: saved.items, timelineOffset: saved.userOffset, transcript: prompts });
      expect(reopened.filter(item => item.kind !== "tool")).toMatchObject([
        { kind: "user", turnId: "1", turnOutcome: "interrupted" },
        { kind: "assistant", text: "first update" },
        { kind: "steer", text: "continue" },
        { kind: "assistant", text: "last update", streaming: false },
      ]);
      expect(reopened.filter(item => item.kind === "tool")).toHaveLength(MAX_ITEMS - 1);
      await store.write(CHAT, reopened);
    }
  });

  it("preserves a copied legacy offset without counting compacted prompts twice", async () => {
    const store = open();
    await store.write(CHAT, timeline(100, 30), 5);
    const saved = (await store.read(CHAT))!;
    expect(saved.items).toEqual(compactTimeline(timeline(100, 30)));
    expect(saved.userOffset).toBe(5);
    // Saved from the window, which has put those prompts back.
    await store.write(CHAT, saved.items);
    expect((await store.read(CHAT))!.userOffset).toBe(0);
  });

  it("removes interrupted saves for the deleted chat alone", async () => {
    const other = CHAT.replace("0b", "1b");
    for (const name of [CHAT, other]) {
      for (const suffix of ["", ".bak"]) leave(join(dir, "timelines", `.${name}.json${suffix}.37.abcdef.tmp`), "unfinished");
    }
    await open().delete(CHAT);
    expect(readdirSync(join(dir, "timelines")).sort()).toEqual([`.${other}.json.37.abcdef.tmp`, `.${other}.json.bak.37.abcdef.tmp`]);
  });

  it("keeps a deletion pending when an old file can't be removed", async () => {
    const store = open();
    await store.write(CHAT, timeline(1, 2));
    mkdirSync(file(), { recursive: true });
    await expect(store.delete(CHAT, true)).rejects.toThrow();
    expect(await store.read(CHAT)).toBeUndefined();
    rmSync(file(), { recursive: true });
    await store.delete(CHAT, true);
  });

  it("deletes after a save still in flight, never before it", async () => {
    const store = open();
    leave(file(), { version: 2, userOffset: 0, items: timeline(1, 1) });
    leave(`${file()}.bak`, { version: 2, userOffset: 0, items: timeline(1, 1) });
    const saving = store.write(CHAT, timeline(1, 1));
    const deleting = store.delete(CHAT);
    await Promise.all([saving, deleting]);
    await store.settled();
    expect(readdirSync(join(dir, "timelines"))).toEqual([]);
    expect(await store.read(CHAT)).toBeUndefined();
  });

  it("saves tool inputs, approvals and diffs cut down to size", async () => {
    const store = open();
    const big = "x".repeat(40 * 1024);
    const patch = Array.from({ length: 10_000 }, (_, line) => `+line ${line}`).join("\n");
    await store.write(CHAT, [
      { kind: "tool", id: "t", input: { file_path: "a.ts", content: big }, output: "", status: "running" },
      {
        kind: "permission",
        id: "p",
        request: { id: "r", kind: "file_edit", title: "Edit a.ts", raw: { huge: big }, changes: [{ path: "a.ts", kind: "modify", diff: big }] },
        resolved: "allow",
      },
      {
        kind: "changes",
        id: "c",
        turnId: "turn",
        files: [
          { path: "a.ts", status: "modified", additions: 10_000, deletions: 0, patch },
          { path: "b.ts", status: "modified", additions: 1, deletions: 0, patch: "+b\n" },
        ],
        source: "git",
        restorable: true,
      },
    ]);
    const [tool, permission, changes] = (await store.read(CHAT))!.items as any[];
    expect(tool.input.file_path).toBe("a.ts");
    expect(tool.input.content.length).toBe(16 * 1024 + 1);
    expect(tool.status).toBe("canceled");
    expect(permission.request.raw).toBeUndefined();
    expect(permission.request.changes[0].diff.length).toBe(16 * 1024 + 1);
    const [cut, small] = changes.files;
    expect(cut.truncated).toBe(true);
    expect(cut.patch.length).toBeLessThanOrEqual(64 * 1024);
    expect(cut.patch.endsWith("\n")).toBe(true);
    expect(patch.startsWith(cut.patch)).toBe(true);
    expect(small).toEqual({ path: "b.ts", status: "modified", additions: 1, deletions: 0, patch: "+b\n" });
  });
});

/** Items as a chat has them, long and short, nested and not. */
function busy(): any[] {
  const patch = "@@ -1 +1 @@\n" + "-old line\n+new line\n".repeat(200);
  return [
    { kind: "user", id: "u1", text: "Fix the tests" },
    { kind: "tool", id: "t1", toolId: "1", name: "Bash", toolKind: "shell", input: { command: `cd ${"deep/".repeat(80)}app && pnpm test`, cwd: "/work" }, output: "FAIL one 🙂\n".repeat(300), status: "error" },
    { kind: "tool", id: "t2", toolId: "2", name: "Read", toolKind: "file_read", input: { file_path: `/work/${"deep/".repeat(80)}a.ts` }, output: "short", status: "success" },
    {
      kind: "subagent", id: "s1", name: "Explore", status: "success", summary: "Found it. ".repeat(100),
      items: [
        { kind: "tool", id: "n1", toolId: "3", name: "Grep", toolKind: "search", input: { pattern: "x" }, output: "match\n".repeat(500), status: "success" },
        { kind: "subagent", id: "s2", name: "Deeper", status: "success", items: [{ kind: "tool", id: "n2", toolId: "4", name: "Bash", toolKind: "shell", input: { command: "ls" }, output: "file\n".repeat(500), status: "success" }] },
      ],
    },
    { kind: "tool", id: "t3", toolId: "5", name: "mcp__klein-visualize__show_visualization", toolKind: "mcp", input: { html: "<p>".repeat(1_000) }, output: "", status: "success" },
    { kind: "changes", id: "c1", turnId: "1", source: "git", restorable: true, files: [{ path: "a.ts", status: "modified", additions: 200, deletions: 200, patch }] },
    { kind: "assistant", id: "a1", text: "Fixed. ".repeat(200), streaming: false },
  ];
}

describe("rows and bodies", () => {
  it("opens a chat without its long texts, and has them by id", async () => {
    const store = open();
    await store.write(CHAT, busy());
    expect((await open().read(CHAT))!.items).toEqual(busy());
    const { items, rows } = (await store.readLight(CHAT))!;
    const [, tests, read, agent, shown, changes, reply] = items as any[];
    expect(rows).toHaveLength(items.length);
    expect(JSON.stringify(items).length).toBeLessThan(JSON.stringify(busy()).length / 2);
    expect(tests.output.length).toBeLessThanOrEqual(200);
    expect(tests.input.command.length).toBeLessThanOrEqual(200);
    // What only the whole command tells.
    expect(tests.cut.tests).toBe("failed");
    // Drawn without being opened: whole.
    expect([read, shown, reply]).toEqual([busy()[2], busy()[4], busy()[6]]);
    expect(agent.summary).toBe(busy()[3].summary);
    expect(changes.files[0]).toMatchObject({ path: "a.ts", additions: 200, deletions: 200 });
    const bodies = store.bodies([...cutIds(agent), changes.cut.id, 999, Number.NaN, "1" as never]);
    expect([...bodies.values()].map((body: Body) => Object.keys(body))).toEqual([["output"], ["output"], ["files"]]);
    expect(bodies.get(changes.cut.id)).toEqual({ files: busy()[5].files });
  });

  it("keeps a folded edit's input when the result adds its changes", async () => {
    const store = open();
    const input = { content: "x".repeat(1_000) };
    const changes = [{ path: "a", patch: "y".repeat(1_000) }];
    const edit = { kind: "tool", id: "edit", toolKind: "file_edit", input };
    await store.write(CHAT, [edit]);
    const { items, rows } = (await store.readLight(CHAT))!;
    const light = items[0] as typeof edit;
    await store.change(CHAT, { rows: [{ row: rows[0]!, item: { ...light, input: { ...light.input, changes } } }] });
    expect((await store.read(CHAT))!.items).toEqual([{ ...edit, input: { ...input, changes } }]);
  });

  it("applies the output limit to the whole text when a folded row grows", async () => {
    const store = open();
    const output = "a".repeat(15_000);
    const more = "b".repeat(10_000);
    await store.write(CHAT, [{ kind: "tool", id: "edit", output }]);
    const { items, rows } = (await store.readLight(CHAT))!;
    const light = items[0] as { output: string };
    await store.change(CHAT, { rows: [{ row: rows[0]!, item: { ...light, output: light.output + more } }] });
    const saved = (await store.read(CHAT))!.items[0] as { output: string };
    expect(saved.output.length).toBeLessThan(17_000);
    expect(saved.output.endsWith(more)).toBe(true);
  });

  it("keeps every text through saves of rows that came without them", async () => {
    const store = open();
    await store.write(CHAT, busy());
    const { items } = (await store.readLight(CHAT))! as { items: any[] };
    // As a fork, or a window that lost track of the rows, sends them.
    await store.write(CHAT, items);
    expect((await store.read(CHAT))!.items).toEqual(busy());
    const light = (await store.readLight(CHAT))!;
    // Changed while cut: a name, more output, and a whole new output.
    const changed = light.items.map((item: any) =>
      item.id === "t1" ? { ...item, turnId: "9", output: item.output + "and more" }
        : item.id === "c1" ? { ...item, reverted: true } : item);
    await store.change(CHAT, { rows: light.rows.map((row, at) => (changed[at] === light.items[at] ? row : { row, item: changed[at] })) });
    const whole = (await store.read(CHAT))!.items as any[];
    expect(whole[1]).toEqual({ ...busy()[1], turnId: "9", output: busy()[1].output + "and more" });
    expect(whole[5]).toEqual({ ...busy()[5], reverted: true });
    expect(whole.filter((_, at) => at !== 1 && at !== 5)).toEqual(busy().filter((_, at) => at !== 1 && at !== 5));
  });

  it("keeps the whole text of an item that grows save after save in a window that loaded it cut", async () => {
    const store = open();
    const fork = CHAT.replace("0b", "1b");
    const start = `BEGIN ${"x".repeat(3_000)} END`;
    const step = { kind: "tool", id: "n", toolId: "n", name: "Bash", toolKind: "shell", input: { command: `make ${"target ".repeat(60)}` }, output: start, status: "success" };
    await store.write(CHAT, [{ kind: "subagent", id: "s", status: "success", items: [step] }]);
    const { items, rows } = (await store.readLight(CHAT))! as { items: any[]; rows: number[] };
    const { items: _steps, ...card } = items[0];
    let mine = items[0].items[0];
    let grown = start;
    const saved = async (chat: string) => ((await store.read(chat))!.items as any[])[0].items[0];
    for (const more of [" one", " two", " three"]) {
      // The window goes on from what it loaded: it is never told of the new text's id.
      mine = { ...mine, output: mine.output + more };
      grown += more;
      await store.change(CHAT, { rows: [{ row: rows[0]!, change: { card, steps: [{ item: mine }] } }] });
      expect(await saved(CHAT)).toEqual({ ...step, output: grown });
      await store.write(fork, [{ ...card, items: [mine] }]);
      expect(await saved(fork)).toEqual({ ...step, output: grown });
    }
    // Its end replaces the output with a short one.
    mine = { ...mine, output: "ok" };
    await store.change(CHAT, { rows: [{ row: rows[0]!, change: { card, steps: [{ item: mine }] } }] });
    await store.change(CHAT, { rows: [{ row: rows[0]!, change: { card, steps: [{ item: { ...mine, turnId: "9" } }] } }] });
    expect(await saved(CHAT)).toEqual({ ...step, output: "ok", turnId: "9" });
    // A window that loads it again goes on from there, and the texts before it go.
    const again = (await store.readLight(CHAT))! as { items: any[] };
    await store.write(CHAT, [{ ...again.items[0], items: [{ ...again.items[0].items[0], output: "z".repeat(900) }] }]);
    expect(await saved(CHAT)).toEqual({ ...step, output: "z".repeat(900), turnId: "9" });
    await store.write(fork, []);
    store.close();
    const db = new Database(join(dir, "timelines.db"), 1, "");
    expect(db.get("SELECT count(*) AS n FROM bodies")).toEqual({ n: 2 });
    db.close();
  });

  it("repairs what was read, unless it was saved or deleted meanwhile", async () => {
    const store = open();
    await store.write(CHAT, timeline(2, 1), 1);
    const read = (await store.readLight(CHAT))!;
    await store.repair(CHAT, read, { items: timeline(3, 1), userOffset: 0 });
    expect(await store.read(CHAT)).toEqual({ items: timeline(3, 1), userOffset: 0 });
    // Changed in place: the same rows, but not the same timeline.
    await store.repair(CHAT, read, { items: timeline(1, 1), userOffset: 0 });
    const { rows } = (await store.readLight(CHAT))!;
    const later = (await store.readLight(CHAT))!;
    await store.change(CHAT, { rows: [...rows.slice(0, 2), { row: rows[2]!, item: { kind: "user", id: "u3", text: "edited" } }] });
    await store.repair(CHAT, later, { items: [], userOffset: 0 });
    expect((await store.read(CHAT))!.items.at(-1)).toMatchObject({ text: "edited" });
    await store.delete(CHAT);
    await store.repair(CHAT, later, { items: timeline(1, 1), userOffset: 0 });
    expect(await store.read(CHAT)).toBeUndefined();
  });

  it("gives a fork texts of its own", async () => {
    const store = open();
    const fork = CHAT.replace("0b", "1b");
    await store.write(CHAT, busy());
    await store.write(fork, (await store.readLight(CHAT))!.items);
    await store.delete(CHAT);
    expect((await store.read(fork))!.items).toEqual(busy());
    await store.write(fork, []);
    store.close();
    const db = new Database(join(dir, "timelines.db"), 1, "");
    expect(db.get("SELECT count(*) AS n FROM bodies")).toEqual({ n: 0 });
    db.close();
  });

  it("writes only what a change names, and drops texts nothing uses", async () => {
    const store = open();
    const rows = await store.write(CHAT, busy());
    const added = { kind: "tool", id: "t9", toolId: "9", name: "Bash", toolKind: "shell", input: { command: "ls" }, output: "y".repeat(5_000), status: "success" };
    const next = await store.change(CHAT, { after: rows.at(-1)!, rows: [{ item: { kind: "user", id: "u2", text: "And?" } }, { item: added }] });
    expect(next).toEqual([rows.at(-1)! + 1, rows.at(-1)! + 2]);
    // Rows in another order, one gone, one changed inside.
    const [first, second, third, agent] = rows as [number, number, number, number];
    const light = (await store.readLight(CHAT))!.items as any[];
    const { items: _steps, ...card } = light[3];
    const step = { kind: "tool", id: "n3", toolId: "6", name: "Read", toolKind: "file_read", input: {}, output: "z".repeat(3_000), status: "success" };
    await store.change(CHAT, { after: first, rows: [third, second, { row: agent, change: { card: { ...card, summary: "Done" }, steps: [0, { item: step }] } }] });
    const whole = busy();
    expect((await store.read(CHAT))!.items).toEqual([whole[0], whole[2], whole[1], { ...whole[3], summary: "Done", items: [whole[3].items[0], step] }]);
    store.close();
    const db = new Database(join(dir, "timelines.db"), 1, "");
    expect(db.get("SELECT count(*) AS n FROM bodies")).toEqual({ n: 3 });
    db.close();
  });

  it("reads a chat's rows from the same snapshot as its timeline id", async () => {
    const store = open();
    const other = CHAT.replace("0b", "1b");
    await store.write(CHAT, timeline(1, 1));
    const db = new Database(join(dir, "timelines.db"), 1, "");
    const original = Database.prototype.all;
    const spy = vi.spyOn(Database.prototype, "all").mockImplementationOnce(function (this: InstanceType<typeof Database>, sql, ...args) {
      db.run("UPDATE timelines SET chat = ?", other);
      db.run("UPDATE rows SET item = ?", JSON.stringify({ kind: "user", text: "other" }));
      return original.call(this, sql, ...args);
    });
    try {
      expect((await store.readLight(CHAT))!.items).toEqual(timeline(1, 1));
      expect(await store.readLight(CHAT)).toBeUndefined();
    } finally {
      spy.mockRestore();
      db.close();
    }
  });

  it("never writes into another chat that took a deleted timeline's place", async () => {
    const store = open();
    const other = CHAT.replace("0b", "1b");
    const [row] = await store.write(CHAT, timeline(1, 1));
    const db = new Database(join(dir, "timelines.db"), 1, "");
    // Another connection deletes this chat and creates another just before the write lock.
    const original = Database.prototype.transaction;
    const spy = vi.spyOn(Database.prototype, "transaction").mockImplementationOnce(function (this: InstanceType<typeof Database>, work) {
      db.exec("DELETE FROM timelines; DELETE FROM rows");
      db.run("INSERT INTO timelines VALUES (1, ?, 0, 2, 1, NULL)", other);
      db.run("INSERT INTO rows VALUES (1, 1, ?)", JSON.stringify({ kind: "user", text: "other" }));
      return original.call(this, work);
    });
    try {
      await expect(store.change(CHAT, { after: row!, rows: [{ item: { kind: "user", text: "late" } }] })).rejects.toThrow("changed");
      expect((await store.read(other))!.items).toEqual([{ kind: "user", text: "other" }]);
    } finally {
      spy.mockRestore();
      db.close();
    }
  });

  it("lets the window that has everything said take over, and no other", async () => {
    const store = open();
    const say = (kind: "user" | "assistant", text: string) => ({ item: { kind, text } });
    await store.write(CHAT, [{ kind: "user", text: "one" }, { kind: "assistant", text: "two" }, { kind: "tool", output: "x" }]);
    await expect(store.change(CHAT, { take: 900, rows: [say("user", "one"), say("user", "one")] })).rejects.toThrow("changed");
    expect((await store.read(CHAT))!.items).toHaveLength(3);
    const rows = await store.change(CHAT, { take: 900, rows: [say("user", "one"), say("assistant", "two"), say("user", "three")] });
    expect((await store.readLight(CHAT))!.saves).toBe(900);
    await store.change(CHAT, { saves: 900, after: rows.at(-1)!, rows: [say("assistant", "four")] });
    expect((await store.read(CHAT))!.items.map((item) => (item as { text: string }).text)).toEqual(["one", "two", "three", "four"]);
    // Its timeline can also have been dropped meanwhile.
    await store.delete(CHAT);
    await store.change(CHAT, { take: 7, rows: [say("user", "one")] });
    expect(await store.readLight(CHAT)).toMatchObject({ saves: 7, items: [{ text: "one" }] });
  });

  it("rejects a stale window's save even when its last row still exists", async () => {
    const first = open(), second = open();
    const [row] = await first.write(CHAT, timeline(1, 1));
    const { saves } = (await second.readLight(CHAT))!;
    const change = { after: row!, saves, rows: [{ item: { kind: "user", text: "newer" } }] };
    await first.change(CHAT, change);
    await expect(second.change(CHAT, { ...change, rows: [] })).rejects.toThrow("changed");
    expect((await first.read(CHAT))!.items.at(-1)).toMatchObject({ text: "newer" });
  });

  it("refuses a change made to rows that are no longer there, and leaves everything as it was", async () => {
    const store = open();
    const rows = await store.write(CHAT, busy());
    await store.write(CHAT, busy());
    for (const change of [{ after: rows[0]!, rows: [] }, { rows: [rows[0]!] }, { rows: [{ row: rows[3]!, change: { card: {}, steps: [] } }] }]) {
      await expect(store.change(CHAT, change)).rejects.toThrow("changed");
    }
    const now = (await store.readLight(CHAT))!.rows;
    await expect(store.change(CHAT, { rows: [{ row: now[3]!, change: { card: {}, steps: [7] } }] })).rejects.toThrow("changed");
    await expect(store.change(CHAT.replace("0b", "2b"), { after: 3, rows: [] })).rejects.toThrow("changed");
    expect((await store.read(CHAT))!.items).toEqual(busy());
  });

  it("takes items it doesn't know as they are", async () => {
    const store = open();
    const odd = [null, 4, { kind: "tool" }, { kind: "later", id: "x", output: "o".repeat(900) }];
    await store.write(CHAT, odd);
    expect((await store.read(CHAT))!.items).toEqual(odd);
  });
});

describe("timelines from before the database", () => {
  it("reads a bare list from an older version", async () => {
    leave(file(), timeline(2, 2));
    expect(await open().read(CHAT)).toEqual({ items: timeline(2, 2), userOffset: 0 });
  });

  it("falls back to the backup when the file is damaged", async () => {
    leave(file(), '[{"kind": "us');
    leave(`${file()}.bak`, { version: 2, userOffset: 3, items: timeline(1, 1) });
    expect(await open().read(CHAT)).toEqual({ items: timeline(1, 1), userOffset: 3 });
  });

  it("reads each in once, leaves the files, and goes on in the database", async () => {
    leave(file(), { version: 2, userOffset: 0, items: busy() });
    const store = open();
    expect(store.waitingFiles()).toEqual([CHAT]);
    expect((await store.readLight(CHAT))!.items).toHaveLength(busy().length);
    expect(store.waitingFiles()).toEqual([]);
    await store.write(CHAT, timeline(1, 1));
    await store.readIn(CHAT);
    expect((await open().read(CHAT))!.items).toEqual(timeline(1, 1));
    expect(JSON.parse(readFileSync(file(), "utf8")).items).toEqual(busy());
  });

  it("does not replace a working timeline with a damaged file on the way back from an older version", async () => {
    const store = open();
    await store.write(CHAT, timeline(2, 1));
    leave(file(), '{"version":2,"items":[');
    leave(`${file()}.bak`, { version: 2, items: timeline(1, 1) });
    store.readAgain([CHAT]);
    expect((await store.read(CHAT))!.items).toEqual(timeline(2, 1));
  });

  it("does not take another chat's body number from a legacy file", async () => {
    const store = open();
    const other = CHAT.replace("0b", "1b");
    await store.write(other, [{ kind: "tool", output: "x".repeat(800) }]);
    const copied = (await store.readLight(other))!.items;
    leave(file(), { version: 2, items: copied });
    leave(`${file()}.bak`, { version: 2, items: timeline(1, 1) });
    expect((await store.read(CHAT))!.items).toEqual(timeline(1, 1));
  });

  it("reads one again that an older Klein went on with", async () => {
    leave(file(), { version: 2, userOffset: 0, items: timeline(1, 1) });
    const store = open();
    await store.read(CHAT);
    leave(file(), { version: 2, userOffset: 0, items: timeline(2, 1) });
    store.readAgain([CHAT, CHAT.replace("0b", "2b")]);
    expect((await store.read(CHAT))!.items).toEqual(timeline(2, 1));
  });

  it("never reads in the file of a chat that is being deleted", async () => {
    const items = Array.from({ length: 300 }, (_, i) => ({ kind: "user", id: `${i}`, text: "y".repeat(2_000) }));
    for (let round = 0; round < 12; round += 1) {
      leave(file(), { version: 2, userOffset: 0, items });
      const [main, worker] = [open(), open()];
      await Promise.all([main.read(CHAT.replace("0b", "2b")), worker.read(CHAT.replace("0b", "2b"))]);
      const reading = worker.readIn(CHAT);
      await new Promise((resolve) => setTimeout(resolve, round * 0.25));
      await main.delete(CHAT);
      await reading;
      expect(await main.read(CHAT), `round ${round}`).toBeUndefined();
    }
  });

  it("removes files a month after they were read in, never one that wasn't", async () => {
    const other = CHAT.replace("0b", "2b");
    leave(file(), { version: 2, userOffset: 0, items: timeline(1, 1) });
    leave(join(dir, "timelines", `${other}.json`), timeline(1, 1));
    const temp = join(dir, "timelines", `.${CHAT}.json.1.0a1b2c3d.tmp`);
    leave(temp, "[]");
    utimesSync(temp, 1, 1);
    utimesSync(file(), 5, 5);
    const store = open();
    expect(store.waitingFiles()).toEqual([other, CHAT]);
    await store.readIn(CHAT);
    // Without saying how many turns it dropped: waits for its transcript.
    await store.readIn(other);
    store.removeOldFiles();
    expect(readdirSync(join(dir, "timelines")).sort()).toEqual([`${CHAT}.json`, `${other}.json`].sort());
    store.removeOldFiles(Date.now() + 31 * 24 * 60 * 60 * 1000);
    expect(readdirSync(join(dir, "timelines"))).toEqual([`${other}.json`]);
  });
});

describe("the database file", () => {
  it("opens a database that the worker finished creating while the window waited for the lock", async () => {
    const path = join(dir, "timelines.db");
    const schema = "CREATE TABLE sample (id INTEGER)";
    const original = Database.prototype.transaction;
    const spy = vi.spyOn(Database.prototype, "transaction").mockImplementationOnce(function (this: InstanceType<typeof Database>, work) {
      new Database(path, 1, schema).close();
      return original.call(this, work);
    });
    try {
      new Database(path, 1, schema).close();
    } finally {
      spy.mockRestore();
    }
  });

  it("does not reuse body numbers still held by windows after database recovery", async () => {
    const store = open();
    await store.write(CHAT, busy());
    const ids = (await store.readLight(CHAT))!.items.flatMap((item) => cutIds(item));
    expect(ids.length).toBeGreaterThan(0);
    await store.settled();
    store.close();
    writeFileSync(join(dir, "timelines.db"), "broken".repeat(500));
    const next = open();
    await next.write(CHAT.replace("0b", "1b"), busy());
    expect(next.bodies(ids).size).toBe(0);
  });

  it("is set aside when damaged, and saving goes on", async () => {
    const store = open();
    await store.write(CHAT, busy());
    await store.settled();
    store.close();
    writeFileSync(join(dir, "timelines.db"), "not a database, but long enough to look at".repeat(100));
    for (const suffix of ["-wal", "-shm"]) rmSync(join(dir, `timelines.db${suffix}`), { force: true });
    const next = open();
    expect(await next.read(CHAT)).toBeUndefined();
    await next.write(CHAT, timeline(1, 1));
    expect((await next.read(CHAT))!.items).toEqual(timeline(1, 1));
    expect(readdirSync(dir).filter((name) => name.includes(".corrupt-"))).not.toEqual([]);
  });

  it("is left alone when a newer Klein made it", async () => {
    new Database(join(dir, "timelines.db"), 9, "CREATE TABLE later (id INTEGER)").close();
    await expect(open().write(CHAT, timeline(1, 1))).rejects.toThrow("newer");
    const db = new Database(join(dir, "timelines.db"), 9, "");
    expect(db.get("SELECT name FROM sqlite_master")).toEqual({ name: "later" });
    db.close();
  });

  it("holds nothing of a deleted chat once its log is folded in", async () => {
    const store = open();
    const secret = [{ kind: "user", id: "u", text: "SECRETWORDS" }, { kind: "tool", id: "t", name: "Bash", input: {}, output: "SECRETWORDS ".repeat(20), status: "success" }];
    await store.write(CHAT, secret);
    await store.write(CHAT.replace("0b", "2b"), busy());
    store.fold();
    await store.delete(CHAT);
    store.fold();
    for (const name of readdirSync(dir)) if (existsSync(join(dir, name)) && statSync(join(dir, name)).isFile()) {
      expect(readFileSync(join(dir, name), "latin1"), name).not.toContain("SECRETWORDS");
    }
  });

  it.skipIf(process.platform === "win32")("can only be read by the user", async () => {
    const store = open();
    await store.write(CHAT, busy());
    for (const name of readdirSync(dir)) expect(statSync(join(dir, name)).mode & 0o077, name).toBe(0);
  });

  it("still reads a legacy timeline file when writing to timelines.db fails (e.g. full disk)", async () => {
    const items = timeline(2, 2);
    leave(file(), { version: 2, userOffset: 3, items });
    const store = open();
    // Works even if timelines.db hasn't been created yet and creation fails on a full disk.
    const spyOpen = vi.spyOn(Database.prototype, "transaction").mockImplementationOnce(() => {
      const error = new Error("database or disk is full") as Error & { errcode?: number };
      error.errcode = 13;
      throw error;
    });
    try {
      expect(await store.read(CHAT)).toEqual({ items, userOffset: 3 });
    } finally {
      spyOpen.mockRestore();
    }
    // And when timelines.db is already open and #replace fails with SQLITE_FULL.
    expect(await store.read(CHAT.replace("0b", "9b"))).toBeUndefined();
    const spyLight = vi.spyOn(Database.prototype, "transaction").mockImplementationOnce(() => {
      const error = new Error("database or disk is full") as Error & { errcode?: number };
      error.errcode = 13;
      throw error;
    });
    try {
      expect(await store.readLight(CHAT)).toEqual({ items, userOffset: 3, rows: [], saves: 0 });
    } finally {
      spyLight.mockRestore();
    }
  });
});
