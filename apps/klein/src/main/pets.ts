// The pets Settings offers: Klein's own folder (<userData>/pets) and Codex's
// (~/.codex/pets), one folder per pet in Codex's format. Both are read again
// whenever they change, so a pet being hatched by an agent shows up the
// moment its files are written.

import { watch, type FSWatcher } from "node:fs";
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import {
  MAX_MANIFEST_BYTES,
  MAX_SHEET_BYTES,
  parsePetManifest,
  petSlug,
  safeFileName,
  sheetInfo,
  sheetProblem,
  SHEET_ROWS,
  CELL_HEIGHT,
  type PetInfo,
  type PetManifest,
  type PetSource,
} from "../shared/pets.js";
import { readZip } from "./zip.js";

export interface PetLibraryOptions {
  /** <userData>/pets: where imported and hatched pets go. */
  dir: string;
  /** Codex's pets folder, shown read-only; absent to leave Codex out. */
  codexDir?: string;
  onChange: (pets: PetInfo[]) => void;
  /** Moves a folder to the trash; deleted outright without one. */
  trash?: (path: string) => Promise<void>;
}

/** Working files of pets being hatched, inside the pets folder; never listed. */
export const HATCHERY = ".hatchery";

const ZIP_LIMITS = { maxEntries: 64, maxEntryBytes: MAX_SHEET_BYTES, maxTotalBytes: 2 * MAX_SHEET_BYTES };

export class PetLibrary {
  readonly dir: string;
  readonly codexDir: string | undefined;
  #onChange: (pets: PetInfo[]) => void;
  #trash: ((path: string) => Promise<void>) | undefined;
  #pets: PetInfo[] = [];
  #watchers: FSWatcher[] = [];
  /** Each pet's own folder, by path: a sheet saved in place changes only it. */
  #folderWatchers = new Map<string, FSWatcher>();
  #timer: NodeJS.Timeout | undefined;

  constructor(options: PetLibraryOptions) {
    this.dir = options.dir;
    this.codexDir = options.codexDir;
    this.#onChange = options.onChange;
    this.#trash = options.trash;
  }

  /** As last read. */
  pets(): PetInfo[] {
    return this.#pets;
  }

  async refresh(): Promise<PetInfo[]> {
    const [klein, codex] = await Promise.all([
      this.#list("klein", this.dir),
      this.codexDir !== undefined ? this.#list("codex", this.codexDir) : Promise.resolve([]),
    ]);
    this.#pets = [...klein, ...codex];
    return this.#pets;
  }

  async start(): Promise<void> {
    await mkdir(this.dir, { recursive: true }).catch(() => undefined);
    await this.refresh();
    this.#watch(this.dir);
    if (this.codexDir !== undefined) this.#watch(this.codexDir);
    await this.#watchFolders();
  }

  stop(): void {
    clearTimeout(this.#timer);
    for (const watcher of [...this.#watchers, ...this.#folderWatchers.values()]) watcher.close();
    this.#watchers = [];
    this.#folderWatchers.clear();
  }

  /** The sheet's bytes, for the renderer to draw; null when the pet is gone or broken. */
  async sheet(id: string): Promise<Uint8Array | null> {
    const pet = this.#pets.find((entry) => entry.id === id);
    if (pet === undefined || pet.error !== undefined) return null;
    const folder = this.#folderPath(pet);
    try {
      const manifest = parsePetManifest(await readFile(join(folder, "pet.json"), "utf8"));
      const bytes = await readFile(join(folder, manifest.spritesheetPath));
      return bytes.length <= MAX_SHEET_BYTES && sheetProblem(sheetInfo(bytes), manifest.version) === undefined ? bytes : null;
    } catch {
      return null;
    }
  }

  /**
   * Copies a pet into Klein's folder: a pet's folder, its `pet.json`, a zip
   * of one (as codex-pets.net hands them out), or a bare sprite sheet, which
   * gets a `pet.json` named after the file. Answers with the new pet's id.
   */
  async import(path: string): Promise<string> {
    const info = await stat(path);
    let files: Map<string, Buffer>;
    if (info.isDirectory()) files = await this.#readFolder(path);
    else if (basename(path).toLowerCase() === "pet.json") files = await this.#readFolder(dirname(path));
    else if (extname(path).toLowerCase() === ".zip") files = zipPet(await readFile(path));
    else if ([".png", ".webp"].includes(extname(path).toLowerCase())) {
      if (info.size > MAX_SHEET_BYTES) throw new Error("That sprite sheet is too big.");
      const sheet = await readFile(path);
      const sheetName = `spritesheet${extname(path).toLowerCase()}`;
      const version = versionOf(sheet);
      const manifest = { displayName: titleFrom(basename(path, extname(path))), spritesheetPath: sheetName, spriteVersionNumber: version };
      files = new Map([
        ["pet.json", Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`)],
        [sheetName, sheet],
      ]);
    } else {
      throw new Error("Pick a pet's folder, its pet.json, a .zip of one, or a sprite sheet.");
    }
    const manifestBytes = files.get("pet.json");
    if (manifestBytes === undefined) throw new Error("There's no pet.json in it.");
    const manifest = parsePetManifest(manifestBytes.toString("utf8"));
    const sheet = files.get(manifest.spritesheetPath);
    if (sheet === undefined) throw new Error(`Its sprite sheet (${manifest.spritesheetPath}) is missing.`);
    const problem = sheetProblem(sheetInfo(sheet), manifest.version);
    if (problem !== undefined) throw new Error(`It can't be used: ${problem}.`);

    const raw = JSON.parse(manifestBytes.toString("utf8")) as Record<string, unknown>;
    const wanted = typeof raw["id"] === "string" ? raw["id"] : manifest.displayName ?? basename(path, extname(path));
    const folder = await this.#freeFolder(petSlug(wanted.replace(/\.codex-pet$/, "")));
    // Written beside the folder and moved in whole, so the watcher never sees half a pet.
    const staging = join(this.dir, HATCHERY, `import-${folder}-${Date.now()}`);
    await mkdir(staging, { recursive: true });
    try {
      await writeFile(join(staging, manifest.spritesheetPath), sheet);
      await writeFile(join(staging, "pet.json"), manifestBytes);
      await rename(staging, join(this.dir, folder));
    } catch (error) {
      await rm(staging, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
    await this.refresh();
    this.#onChange(this.#pets);
    return `klein:${folder}`;
  }

  /** Moves one of Klein's pets to the trash. Codex's are Codex's to remove. */
  async remove(id: string): Promise<void> {
    const pet = this.#pets.find((entry) => entry.id === id);
    if (pet === undefined || pet.source !== "klein") throw new Error("Only pets in Klein's folder can be removed here.");
    const folder = this.#folderPath(pet);
    if (this.#trash !== undefined) await this.#trash(folder);
    else await rm(folder, { recursive: true, force: true });
    await this.refresh();
    this.#onChange(this.#pets);
  }

  /**
   * A new pet's folder and a scratch folder to make it in, for an agent
   * hatching one: the pet shows up once its `pet.json` and sheet are there.
   */
  async hatchery(name: string): Promise<{ folder: string; path: string; workPath: string }> {
    const folder = await this.#freeFolder(petSlug(name));
    const path = join(this.dir, folder);
    const workPath = join(this.dir, HATCHERY, folder);
    await mkdir(path, { recursive: true });
    await mkdir(workPath, { recursive: true });
    return { folder, path, workPath };
  }

  /** A folder name not taken yet in Klein's folder. */
  async #freeFolder(slug: string): Promise<string> {
    const taken = new Set(await readdir(this.dir).catch(() => [] as string[]));
    if (!taken.has(slug)) return slug;
    for (let n = 2; ; n += 1) if (!taken.has(`${slug}-${n}`)) return `${slug}-${n}`;
  }

  async #readFolder(path: string): Promise<Map<string, Buffer>> {
    const manifestText = await readFile(join(path, "pet.json"), "utf8").catch(() => undefined);
    if (manifestText === undefined) throw new Error("There's no pet.json in that folder.");
    if (manifestText.length > MAX_MANIFEST_BYTES) throw new Error("Its pet.json is too big.");
    const manifest = parsePetManifest(manifestText);
    const sheetPath = join(path, manifest.spritesheetPath);
    const size = await stat(sheetPath).then((entry) => entry.size, () => undefined);
    if (size === undefined) throw new Error(`Its sprite sheet (${manifest.spritesheetPath}) is missing.`);
    if (size > MAX_SHEET_BYTES) throw new Error("Its sprite sheet is too big.");
    return new Map([
      ["pet.json", Buffer.from(manifestText)],
      [manifest.spritesheetPath, await readFile(sheetPath)],
    ]);
  }

  #folderPath(pet: PetInfo): string {
    return join(pet.source === "klein" ? this.dir : this.codexDir!, pet.folder);
  }

  #changed = (): void => {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      const before = JSON.stringify(this.#pets);
      void this.refresh().then(async (pets) => {
        await this.#watchFolders();
        if (JSON.stringify(pets) !== before) this.#onChange(pets);
      });
    }, 250);
  };

  /** Not `recursive`: on Linux that follows files by inode, and saving by rename leaves it on the old file. */
  #open(dir: string): FSWatcher | undefined {
    try {
      const watcher = watch(dir, this.#changed);
      watcher.on("error", () => watcher.close());
      return watcher;
    } catch {
      return undefined;
    }
  }

  #watch(dir: string): void {
    const watcher = this.#open(dir);
    if (watcher) this.#watchers.push(watcher);
  }

  /** Every pet folder, listed or still being made, so its files arriving are noticed. */
  async #watchFolders(): Promise<void> {
    const folders = new Set<string>();
    for (const root of [this.dir, this.codexDir]) {
      if (root === undefined) continue;
      const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) if (entry.isDirectory() && !entry.name.startsWith(".")) folders.add(join(root, entry.name));
    }
    for (const [folder, watcher] of this.#folderWatchers) {
      if (folders.has(folder)) continue;
      watcher.close();
      this.#folderWatchers.delete(folder);
    }
    for (const folder of folders) {
      if (this.#folderWatchers.has(folder)) continue;
      const watcher = this.#open(folder);
      if (watcher) this.#folderWatchers.set(folder, watcher);
    }
  }

  async #list(source: PetSource, root: string): Promise<PetInfo[]> {
    const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
    const pets = await Promise.all(
      entries
        .filter((entry) => (entry.isDirectory() || entry.isSymbolicLink()) && !entry.name.startsWith("."))
        .map((entry) => readPet(source, root, entry.name)),
    );
    return pets
      .filter((pet): pet is PetInfo => pet !== undefined)
      .sort((a, b) => a.name.localeCompare(b.name));
  }
}

/** One pet folder; undefined while it has no pet.json yet (being made, or not a pet). */
async function readPet(source: PetSource, root: string, folder: string): Promise<PetInfo | undefined> {
  const path = join(root, folder);
  const manifestPath = join(path, "pet.json");
  const manifestSize = await stat(manifestPath).then((info) => (info.isFile() ? info.size : undefined), () => undefined);
  if (manifestSize === undefined) return undefined;
  const base = { id: `${source}:${folder}`, source, folder, name: titleFrom(folder), description: "", version: 1 as const, updatedAt: 0 };
  if (manifestSize > MAX_MANIFEST_BYTES) return { ...base, error: "pet.json is too big" };
  let manifest: PetManifest;
  try {
    manifest = parsePetManifest(await readFile(manifestPath, "utf8"));
  } catch (error) {
    return { ...base, error: error instanceof Error ? error.message : String(error) };
  }
  const pet: PetInfo = {
    ...base,
    name: manifest.displayName ?? base.name,
    description: manifest.description,
    version: manifest.version,
  };
  const sheetPath = join(path, manifest.spritesheetPath);
  const sheet = await stat(sheetPath).catch(() => undefined);
  if (sheet === undefined || !sheet.isFile()) return { ...pet, error: `its sprite sheet (${manifest.spritesheetPath}) is missing` };
  if (sheet.size > MAX_SHEET_BYTES) return { ...pet, error: "the sprite sheet is over 20 MB" };
  // The header is all it takes to know the size; the renderer decodes the rest.
  const head = await readHead(sheetPath, 4096);
  const problem = sheetProblem(sheetInfo(head), manifest.version);
  return { ...pet, updatedAt: Math.round(sheet.mtimeMs), ...(problem !== undefined ? { error: problem } : {}) };
}

async function readHead(path: string, bytes: number): Promise<Uint8Array> {
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.alloc(bytes);
    const { bytesRead } = await handle.read(buffer, 0, bytes, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** The files of the one pet in a zip: at its root, or in its only folder. */
function zipPet(archive: Buffer): Map<string, Buffer> {
  const entries = readZip(archive, ZIP_LIMITS).filter(
    (entry) => !entry.name.startsWith("__MACOSX/") && !entry.name.split("/").some((part) => part.startsWith(".")),
  );
  const manifests = entries.filter((entry) => entry.name === "pet.json" || entry.name.endsWith("/pet.json"));
  if (manifests.length === 0) throw new Error("There's no pet.json in that zip.");
  if (manifests.length > 1) throw new Error("That zip holds more than one pet; unpack it and add them one at a time.");
  const prefix = manifests[0]!.name.slice(0, -"pet.json".length);
  const files = new Map<string, Buffer>();
  for (const entry of entries) {
    if (!entry.name.startsWith(prefix)) continue;
    const name = entry.name.slice(prefix.length);
    if (safeFileName(name)) files.set(name, entry.data);
  }
  return files;
}

/** A sheet's version from its height; 1 when it fits neither, for the error to say so. */
function versionOf(sheet: Uint8Array): 1 | 2 {
  return sheetInfo(sheet)?.height === SHEET_ROWS[2] * CELL_HEIGHT ? 2 : 1;
}

/** "miku-kimono" → "Miku Kimono", for pets that don't name themselves. */
function titleFrom(folder: string): string {
  const words = folder.replace(/[-_]+/g, " ").trim();
  return words === "" ? "Pet" : words.replace(/\b\p{L}/gu, (letter) => letter.toUpperCase());
}
