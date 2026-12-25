import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { PetLibrary } from "../src/main/pets.js";
import { readZip } from "../src/main/zip.js";
import {
  DEFAULT_PET_SETTINGS,
  frameAt,
  lookAngle,
  lookCell,
  normalizePetSettings,
  parsePetManifest,
  petFor,
  petSlug,
  petStateFor,
  petVisible,
  sheetInfo,
  sheetProblem,
  type PetInfo,
} from "../src/shared/pets.js";

/** Just a PNG's signature and header: all Klein reads to size a sheet. */
function pngHeader(width: number, height: number): Buffer {
  const bytes = Buffer.alloc(33);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(bytes, 0);
  bytes.writeUInt32BE(13, 8);
  bytes.write("IHDR", 12, "ascii");
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

/** A lossless WebP's header (VP8L), as codex-pets.net's sheets start, with a chunk far longer than what's given. */
function webpHeader(width: number, height: number): Buffer {
  const bytes = Buffer.alloc(30);
  bytes.write("RIFF", 0, "ascii");
  bytes.writeUInt32LE(2_000_000, 4);
  bytes.write("WEBP", 8, "ascii");
  bytes.write("VP8L", 12, "ascii");
  bytes.writeUInt32LE(1_999_000, 16);
  bytes[20] = 0x2f;
  bytes.writeUInt32LE(((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14), 21);
  return bytes;
}

/** A zip of the given files, stored or deflated. */
function zip(files: Record<string, Buffer | string>, deflate = false): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content);
    const packed = deflate ? deflateRawSync(data) : data;
    const nameBytes = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(deflate ? 8 : 0, 8);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x800, 8);
    central.writeUInt16LE(deflate ? 8 : 0, 10);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, packed);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + packed.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const pet = (id: string, extra: Partial<PetInfo> = {}): PetInfo => ({
  id,
  source: id.startsWith("codex:") ? "codex" : "klein",
  folder: id.slice(id.indexOf(":") + 1),
  name: id,
  description: "",
  version: 1,
  updatedAt: 1,
  ...extra,
});

describe("pet.json", () => {
  it("reads Codex's fields, with its defaults", () => {
    expect(parsePetManifest('{"id":"miku","displayName":"Miku","description":"based on hatsune miku.","kind":"creature"}')).toEqual({
      displayName: "Miku",
      description: "based on hatsune miku.",
      version: 1,
      spritesheetPath: "spritesheet.webp",
    });
    expect(parsePetManifest('{"spriteVersionNumber":2,"spritesheetPath":"sheet.png"}')).toMatchObject({ version: 2, spritesheetPath: "sheet.png" });
  });

  it("refuses a sheet outside the pet's folder and unknown versions", () => {
    expect(() => parsePetManifest('{"spritesheetPath":"../../etc/passwd"}')).toThrow(/spritesheetPath/);
    expect(() => parsePetManifest('{"spriteVersionNumber":3}')).toThrow(/1 or 2/);
    expect(() => parsePetManifest("[]")).toThrow();
    expect(() => parsePetManifest("{")).toThrow(/JSON/);
  });

  it("makes folder names from pet names", () => {
    expect(petSlug("Miku Kimono!")).toBe("miku-kimono");
    expect(petSlug("Café Ünïcode")).toBe("cafe-unicode");
    expect(petSlug("月薪喵")).toBe("pet");
  });
});

describe("sprite sheets", () => {
  it("sizes PNGs and WebPs from their first bytes", () => {
    expect(sheetInfo(pngHeader(1536, 1872))).toEqual({ width: 1536, height: 1872, mime: "image/png" });
    expect(sheetInfo(webpHeader(1536, 2288))).toEqual({ width: 1536, height: 2288, mime: "image/webp" });
    expect(sheetInfo(Buffer.from("GIF89a................"))).toBeUndefined();
  });

  it("checks the grid against the version", () => {
    expect(sheetProblem(sheetInfo(pngHeader(1536, 1872)), 1)).toBeUndefined();
    expect(sheetProblem(sheetInfo(pngHeader(1536, 2288)), 2)).toBeUndefined();
    expect(sheetProblem(sheetInfo(pngHeader(1536, 2288)), 1)).toMatch(/version 2 sheet/);
    expect(sheetProblem(sheetInfo(pngHeader(512, 512)), 1)).toMatch(/512x512/);
    expect(sheetProblem(undefined, 1)).toMatch(/PNG or WebP/);
  });
});

describe("animation", () => {
  it("steps through a state's frames by their durations", () => {
    // idle: 280, 110, 110, 140, 140, 320
    expect(frameAt("idle", 0)).toBe(0);
    expect(frameAt("idle", 279)).toBe(0);
    expect(frameAt("idle", 280)).toBe(1);
    expect(frameAt("idle", 1100)).toBe(0);
    expect(frameAt("waving", 10_000, false)).toBe(3);
  });

  it("turns a direction into a look cell, clockwise from up", () => {
    expect(lookCell(0)).toEqual({ row: 9, column: 0 });
    expect(lookCell(90)).toEqual({ row: 9, column: 4 });
    expect(lookCell(180)).toEqual({ row: 10, column: 0 });
    expect(lookCell(270)).toEqual({ row: 10, column: 4 });
    expect(lookCell(350)).toEqual({ row: 9, column: 0 });
    expect(lookAngle(0, -10)).toBe(0);
    expect(lookAngle(10, 0)).toBe(90);
    expect(lookAngle(0, 10)).toBe(180);
    expect(lookAngle(-10, 0)).toBe(270);
  });

  it("acts out what the chat is doing", () => {
    expect(petStateFor({ running: true, waiting: true })).toBe("waiting");
    expect(petStateFor({ running: true, waiting: false })).toBe("running");
    expect(petStateFor({ running: false, waiting: false, ended: "failed" })).toBe("failed");
    expect(petStateFor({ running: false, waiting: false, ended: "done" })).toBe("review");
    expect(petStateFor({ running: false, waiting: false })).toBe("idle");
    expect(petVisible("busy", { running: false, waiting: false })).toBe(false);
    expect(petVisible("busy", { running: true, waiting: false })).toBe(true);
    expect(petVisible("always", { running: false, waiting: false })).toBe(true);
  });
});

describe("which pet", () => {
  const pets = [pet("klein:miku"), pet("klein:cat"), pet("codex:broken", { error: "missing" })];
  const settings = { ...DEFAULT_PET_SETTINGS, id: "klein:miku", byProvider: { codex: "klein:cat", cursor: "" } };

  it("takes the project's, then the agent's, then the default", () => {
    expect(petFor(settings, pets, { provider: "claude" })?.id).toBe("klein:miku");
    expect(petFor(settings, pets, { provider: "codex" })?.id).toBe("klein:cat");
    expect(petFor(settings, pets, { provider: "codex", projectPet: "klein:miku" })?.id).toBe("klein:miku");
  });

  it("lets a project or agent have none, and skips pets that can't be shown", () => {
    expect(petFor(settings, pets, { provider: "cursor" })).toBeUndefined();
    expect(petFor(settings, pets, { provider: "claude", projectPet: "" })).toBeUndefined();
    expect(petFor(settings, pets, { provider: "claude", projectPet: "codex:broken" })?.id).toBe("klein:miku");
    expect(petFor({ ...settings, id: "klein:gone" }, pets, { provider: "claude" })).toBeUndefined();
  });

  it("normalizes settings from disk", () => {
    expect(normalizePetSettings(undefined)).toEqual(DEFAULT_PET_SETTINGS);
    expect(
      normalizePetSettings({ id: "nope", size: "huge", visibility: "busy", chatList: true, byProvider: { codex: "klein:x", Bad: "klein:y", pi: 3 } }),
    ).toEqual({ ...DEFAULT_PET_SETTINGS, visibility: "busy", chatList: true, byProvider: { codex: "klein:x" } });
  });
});

describe("readZip", () => {
  it("unpacks stored and deflated entries", () => {
    const files = { "pet.json": "{}", "dir/a.txt": "hello hello hello hello" };
    for (const deflate of [false, true]) {
      const entries = readZip(zip(files, deflate), { maxEntries: 10, maxEntryBytes: 1000, maxTotalBytes: 1000 });
      expect(entries.map((entry) => [entry.name, entry.data.toString()])).toEqual(Object.entries(files));
    }
  });

  it("stops at its limits", () => {
    const big = zip({ "a.bin": Buffer.alloc(5000) }, true);
    expect(() => readZip(big, { maxEntries: 10, maxEntryBytes: 1000, maxTotalBytes: 10_000 })).toThrow(/too big/);
    expect(() => readZip(zip({ a: "1", b: "2" }), { maxEntries: 1, maxEntryBytes: 10, maxTotalBytes: 10 })).toThrow(/too many/);
    expect(() => readZip(Buffer.from("not a zip at all, not even close"), { maxEntries: 1, maxEntryBytes: 1, maxTotalBytes: 1 })).toThrow(/not a zip/);
  });
});

describe("PetLibrary", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });
  const library = async () => {
    const root = await mkdtemp(join(tmpdir(), "klein-pets-"));
    dirs.push(root);
    const changes: PetInfo[][] = [];
    const pets = new PetLibrary({ dir: join(root, "pets"), codexDir: join(root, "codex"), onChange: (list) => changes.push(list) });
    await mkdir(join(root, "codex"), { recursive: true });
    return { root, pets, changes };
  };

  it("lists both folders, flags broken pets, and skips folders still being made", async () => {
    const { root, pets } = await library();
    await mkdir(join(root, "pets", "miku"), { recursive: true });
    await writeFile(join(root, "pets", "miku", "pet.json"), '{"displayName":"Miku"}');
    await writeFile(join(root, "pets", "miku", "spritesheet.webp"), webpHeader(1536, 1872));
    await mkdir(join(root, "pets", "hatching"), { recursive: true });
    await mkdir(join(root, "codex", "wrong-size"), { recursive: true });
    await writeFile(join(root, "codex", "wrong-size", "pet.json"), '{"spritesheetPath":"s.png"}');
    await writeFile(join(root, "codex", "wrong-size", "s.png"), pngHeader(100, 100));
    const list = await pets.refresh();
    expect(list.map((entry) => [entry.id, entry.name, entry.error])).toEqual([
      ["klein:miku", "Miku", undefined],
      ["codex:wrong-size", "Wrong Size", expect.stringMatching(/100x100/)],
    ]);
    expect(await pets.sheet("klein:miku")).not.toBeNull();
    expect(await pets.sheet("codex:wrong-size")).toBeNull();
  });

  it("imports a codex-pets.net zip, a folder, and a bare sheet", async () => {
    const { root, pets, changes } = await library();
    await pets.start();
    try {
      const archive = join(root, "miku.codex-pet.zip");
      await writeFile(
        archive,
        zip({ "pet.json": '{"id":"miku","displayName":"Miku","kind":"creature"}', "spritesheet.webp": webpHeader(1536, 1872) }, true),
      );
      expect(await pets.import(archive)).toBe("klein:miku");
      // Taken: the second gets a folder of its own.
      expect(await pets.import(archive)).toBe("klein:miku-2");
      const sheet = join(root, "Cat Sheet.png");
      await writeFile(sheet, pngHeader(1536, 2288));
      expect(await pets.import(sheet)).toBe("klein:cat-sheet");
      expect(JSON.parse(await readFile(join(root, "pets", "cat-sheet", "pet.json"), "utf8"))).toMatchObject({
        displayName: "Cat Sheet",
        spriteVersionNumber: 2,
        spritesheetPath: "spritesheet.png",
      });
      expect(await pets.import(join(root, "pets", "miku"))).toBe("klein:miku-3");
      expect(pets.pets().map((entry) => entry.id)).toEqual(["klein:cat-sheet", "klein:miku", "klein:miku-2", "klein:miku-3"]);
      expect(changes.length).toBeGreaterThan(0);
    } finally {
      pets.stop();
    }
  });

  it("refuses pets it couldn't show, and only removes its own", async () => {
    const { root, pets } = await library();
    await pets.start();
    try {
      const bad = join(root, "bad.zip");
      await writeFile(bad, zip({ "pet.json": "{}", "spritesheet.webp": pngHeader(10, 10) }));
      await expect(pets.import(bad)).rejects.toThrow(/10x10/);
      await writeFile(join(root, "two.zip"), zip({ "a/pet.json": "{}", "b/pet.json": "{}" }));
      await expect(pets.import(join(root, "two.zip"))).rejects.toThrow(/more than one/);
      await mkdir(join(root, "codex", "theirs"), { recursive: true });
      await writeFile(join(root, "codex", "theirs", "pet.json"), "{}");
      await writeFile(join(root, "codex", "theirs", "spritesheet.webp"), webpHeader(1536, 1872));
      await pets.refresh();
      await expect(pets.remove("codex:theirs")).rejects.toThrow(/Klein's folder/);
    } finally {
      pets.stop();
    }
  });

  it("makes a folder to hatch a pet in", async () => {
    const { root, pets } = await library();
    await pets.start();
    try {
      const hatch = await pets.hatchery("Mochi the Capybara");
      expect(hatch).toEqual({
        folder: "mochi-the-capybara",
        path: join(root, "pets", "mochi-the-capybara"),
        workPath: join(root, "pets", ".hatchery", "mochi-the-capybara"),
      });
      // Not listed until it has a pet.json.
      expect((await pets.refresh()).map((entry) => entry.id)).toEqual([]);
    } finally {
      pets.stop();
    }
  });
});
