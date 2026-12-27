import { mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { compactTimeline, MAX_ITEMS } from "../src/shared/timeline.js";
import type { TranscriptMessage } from "../src/shared/ipc.js";

vi.mock("electron", () => ({
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (value: string) => Buffer.from(value),
    decryptString: (value: Buffer) => value.toString(),
  },
}));

const { TimelineStore, fromLegacy } = await import("../src/main/timelines.js");
const { initialTimeline } = await import("../src/renderer/state.js");

const CHAT = "0b3c7d4e-1f2a-4b5c-8d9e-0f1a2b3c4d5e";

let dir: string;
const file = () => join(dir, "timelines", `${CHAT}.json`);
const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "klein-timelines-"));
});

afterEach(() => {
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
    const store = new TimelineStore(dir);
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
      const saved = (await new TimelineStore(dir).read(CHAT))!;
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
    const store = new TimelineStore(dir);
    await store.write(CHAT, timeline(100, 30), 5);
    expect(readJson(file())).toMatchObject({ version: 2, userOffset: 5 });
    const saved = (await store.read(CHAT))!;
    expect(saved.items).toEqual(compactTimeline(timeline(100, 30)));
    expect(saved.userOffset).toBe(5);
  });

  it("reads a bare list from an older version", async () => {
    const store = new TimelineStore(dir);
    await store.write(CHAT, []);
    writeFileSync(file(), JSON.stringify(timeline(2, 2)));
    expect(await store.read(CHAT)).toEqual({ items: timeline(2, 2), userOffset: 0 });
  });

  it("falls back to the backup when the file is damaged, and keeps that backup through the next save", async () => {
    const store = new TimelineStore(dir);
    await store.write(CHAT, timeline(1, 1));
    await store.write(CHAT, timeline(2, 1));
    writeFileSync(file(), '[{"kind": "us');

    const reopened = new TimelineStore(dir);
    expect((await reopened.read(CHAT))?.items).toEqual(timeline(1, 1));
    await reopened.write(CHAT, timeline(3, 1));
    expect(readJson(file()).items).toEqual(timeline(3, 1));
    expect(readJson(`${file()}.bak`).items).toEqual(timeline(1, 1));
  });

  it("deletes after a save still in flight, never before it", async () => {
    const store = new TimelineStore(dir);
    const saving = store.write(CHAT, timeline(1, 1));
    const deleting = store.delete(CHAT);
    await Promise.all([saving, deleting]);
    await store.settled();
    expect(readdirSync(join(dir, "timelines"))).toEqual([]);
    expect(await store.read(CHAT)).toBeUndefined();
  });

  it("sweeps away temp files a save left when the app died mid-write", async () => {
    const store = new TimelineStore(dir);
    await store.write(CHAT, timeline(1, 1));
    const stale = `.${CHAT}.json.${process.pid + 1}.0a1b2c3d.tmp`;
    const live = `.${CHAT}.json.${process.pid}.0a1b2c3d.tmp`;
    writeFileSync(join(dir, "timelines", stale), "[]");
    writeFileSync(join(dir, "timelines", live), "[]");
    await store.sweep();
    expect(readdirSync(join(dir, "timelines")).sort()).toEqual([live, `${CHAT}.json`].sort());
  });

  it("saves tool inputs, approvals and diffs cut down to size", async () => {
    const store = new TimelineStore(dir);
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
    const [tool, permission, changes] = readJson(file()).items;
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

describe("timeline recovery during a running session", () => {
  it("repairs external corruption on a repeated save without rotating it over a valid backup", async () => {
    const store = new TimelineStore(dir);
    await store.write(CHAT, timeline(1, 1));
    await store.write(CHAT, timeline(2, 1));
    writeFileSync(file(), '{"version":2,"items":[null]}');
    expect((await store.read(CHAT))?.items).toEqual(timeline(1, 1));
    await store.write(CHAT, timeline(2, 1));
    expect(readJson(file()).items).toEqual(timeline(2, 1));
    expect(readJson(file() + ".bak").items).toEqual(timeline(1, 1));
  });

  it("refuses to overwrite a timeline saved in a newer format", async () => {
    const store = new TimelineStore(dir);
    await store.write(CHAT, timeline(1, 1));
    const future = { version: 3, items: [] };
    writeFileSync(file(), JSON.stringify(future));
    await expect(store.write(CHAT, [])).rejects.toThrow("newer");
    expect(readJson(file())).toEqual(future);
  });
});

describe("saving the same timeline again", () => {
  const written = () => statSync(file(), { bigint: true }).ino;
  const text = (value: string) => [{ kind: "assistant", id: "a", text: value }];

  it("leaves the file and its backup alone, also after other chats and in a new session", async () => {
    const store = new TimelineStore(dir);
    await store.write(CHAT, timeline(1, 1));
    await store.write(CHAT, timeline(2, 3));
    const ino = written();
    await store.write(CHAT, timeline(2, 3));
    for (let chat = 10; chat < 40; chat += 1) await store.write(CHAT.replace(/..$/, String(chat)), timeline(2, 3));
    await store.write(CHAT, timeline(2, 3));
    await new TimelineStore(dir).write(CHAT, timeline(2, 3));
    expect(written()).toBe(ino);
    expect(readJson(`${file()}.bak`).items).toEqual(timeline(1, 1));
  });

  it("does not hold the text of every chat it has saved", async () => {
    setFlagsFromString("--expose-gc");
    const gc = runInNewContext("gc") as () => void;
    const store = new TimelineStore(dir);
    gc();
    const before = process.memoryUsage().heapUsed;
    for (let chat = 10; chat < 70; chat += 1) {
      const output = `${chat} `.repeat(4_000);
      await store.write(CHAT.replace(/..$/, String(chat)), Array.from({ length: 84 }, (_, row) => ({ kind: "tool", id: `${row}`, output })));
    }
    gc();
    // 60 MB was saved; up to 16 MB of it stays for quick reads.
    expect(process.memoryUsage().heapUsed - before).toBeLessThan(32 * 1024 * 1024);
  });

  it("saves a change that keeps the length", async () => {
    const store = new TimelineStore(dir);
    await store.write(CHAT, text("one"));
    await store.write(CHAT, text("two"));
    expect(readJson(file()).items).toEqual(text("two"));
    expect(readJson(`${file()}.bak`).items).toEqual(text("one"));
    await new TimelineStore(dir).write(CHAT, text("six"));
    expect(readJson(file()).items).toEqual(text("six"));
  });

  it("finds a difference past the first piece it compares", async () => {
    const store = new TimelineStore(dir);
    const long = (end: string) => Array.from({ length: 300 }, (_, row) => ({ kind: "assistant", id: `${row}`, text: `${"é".repeat(5_000)}${end}` }));
    await store.write(CHAT, long("a"));
    const ino = written();
    await store.write(CHAT, long("a"));
    expect(written()).toBe(ino);
    const changed = [...long("a").slice(0, -1), long("b").at(-1)];
    await store.write(CHAT, changed);
    expect(readJson(file()).items).toEqual(changed);
  });

  it("puts back a file edited from outside, also at the same length", async () => {
    const store = new TimelineStore(dir);
    await store.write(CHAT, text("one"));
    writeFileSync(file(), readFileSync(file(), "utf8").replace("one", "two"));
    await store.write(CHAT, text("one"));
    expect(readJson(file()).items).toEqual(text("one"));
  });

  it("puts back a file cut short, and keeps the good backup", async () => {
    const store = new TimelineStore(dir);
    await store.write(CHAT, text("one"));
    await store.write(CHAT, text("two"));
    writeFileSync(file(), readFileSync(file(), "utf8").slice(0, -5));
    await store.write(CHAT, text("two"));
    expect(readJson(file()).items).toEqual(text("two"));
    expect(readJson(`${file()}.bak`).items).toEqual(text("one"));
  });

  it("writes a file that was removed or deleted again", async () => {
    const store = new TimelineStore(dir);
    await store.write(CHAT, text("one"));
    rmSync(file());
    await store.write(CHAT, text("one"));
    expect(readJson(file()).items).toEqual(text("one"));
    const deleting = store.delete(CHAT);
    await Promise.all([deleting, store.write(CHAT, text("one"))]);
    expect(readJson(file()).items).toEqual(text("one"));
  });

  it("tries again after a save that failed", async () => {
    const store = new TimelineStore(dir);
    const folder = join(dir, "timelines");
    await store.write(CHAT, text("one"));
    renameSync(folder, `${folder}.away`);
    writeFileSync(folder, "");
    await expect(store.write(CHAT, text("two"))).rejects.toThrow();
    rmSync(folder);
    renameSync(`${folder}.away`, folder);
    await store.write(CHAT, text("two"));
    expect(readJson(file()).items).toEqual(text("two"));
  });

  it("ends on the last of several saves in flight, also when it equals the first", async () => {
    const store = new TimelineStore(dir);
    await store.write(CHAT, text("one"));
    await Promise.all(["two", "one", "two", "one"].map((value) => store.write(CHAT, text(value))));
    expect(readJson(file()).items).toEqual(text("one"));
  });
});
