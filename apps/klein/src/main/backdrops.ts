import { randomUUID } from "node:crypto";
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { nativeImage } from "electron";
import type {
  BackdropEntry,
  WallhavenPage,
  WallhavenSearch,
  WallhavenWallpaper,
} from "../shared/ipc.js";
import { IMAGE_MIME_BY_EXTENSION } from "./attachments.js";

const API = "https://wallhaven.cc/api/v1";
/** Wallhaven serves full images and thumbnails from these hosts only. */
const IMAGE_HOSTS = new Set(["w.wallhaven.cc", "th.wallhaven.cc"]);
const MAX_BYTES = 40 * 1024 * 1024;
const ENTRY_ID = /^(wh-[a-z0-9]{1,16}|local-[0-9a-f-]{36})$/;
const MAX_THUMB_BYTES = 1024 * 1024;

interface StoredEntry extends Omit<BackdropEntry, "thumb"> {
  /** Image file name inside the library directory. */
  file: string;
}

interface ApiWallpaper {
  id: string;
  url: string;
  path: string;
  resolution: string;
  colors: string[];
  category: string;
  favorites: number;
  thumbs: { large: string; small: string; original: string };
}

function toWallpaper(raw: ApiWallpaper): WallhavenWallpaper {
  return {
    id: raw.id,
    pageUrl: raw.url,
    fullUrl: raw.path,
    thumb: raw.thumbs.small,
    resolution: raw.resolution,
    colors: raw.colors,
    category: raw.category,
    favorites: raw.favorites,
  };
}

function wallhavenEntryId(wallpaper: WallhavenWallpaper): string {
  return `wh-${wallpaper.id.replace(/[^a-z0-9]/gi, "").toLowerCase()}`;
}

function imageExtension(wallpaper: WallhavenWallpaper): string {
  const extension = extname(new URL(wallpaper.fullUrl).pathname).toLowerCase();
  if (IMAGE_MIME_BY_EXTENSION[extension] === undefined) throw new Error("Unsupported image type.");
  return extension;
}

/** A network failure or timeout, as a sentence. */
function networkError(error: unknown): Error {
  const name = error instanceof Error ? error.name : "";
  if (name === "TimeoutError" || name === "AbortError") return new Error("Wallhaven took too long to answer. Try again.");
  return new Error("Couldn't reach wallhaven.cc. Check your connection.");
}

/** Fetch from wallhaven, turning network failures and timeouts into sentences. */
async function wallhavenFetch(url: string | URL, timeoutMs: number): Promise<Response> {
  try {
    return await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    throw networkError(error);
  }
}

/**
 * Read a response body the same way: the timeout covers the body too, and it can stall or drop
 * after the headers arrived.
 */
async function readBody<T>(reading: Promise<T>): Promise<T> {
  try {
    return await reading;
  } catch (error) {
    throw networkError(error);
  }
}

async function download(url: string): Promise<Buffer> {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" || !IMAGE_HOSTS.has(parsed.hostname)) {
    throw new Error("Not a wallhaven image.");
  }
  const response = await wallhavenFetch(parsed, 60_000);
  if (!response.ok) throw new Error(`Wallhaven answered ${response.status}.`);
  // A captive portal answers with its own page.
  if (!response.headers.get("content-type")?.startsWith("image/")) {
    throw new Error("Wallhaven sent something that isn't an image.");
  }
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (declared > MAX_BYTES) throw new Error("That image is too large.");
  const body = Buffer.from(await readBody(response.arrayBuffer()));
  if (body.length > MAX_BYTES) throw new Error("That image is too large.");
  return body;
}

/**
 * Background images. Searches go to wallhaven.cc. Starred images (and files
 * added from disk) live in the library, `<userData>/backdrops`, indexed by
 * `library.json`. Images that are only being tried live in `cache/`, which
 * holds the background in use, any image a preset names, and the latest one
 * tried: trying a wallpaper never fills the library.
 */
export class BackdropLibrary {
  readonly #root: string;
  readonly #cache: string;
  readonly #index: string;
  /** Images the cache must keep: the background in use, and any a preset names. */
  readonly #keep: () => readonly string[];
  #entries: StoredEntry[] | null = null;
  /** Index changes in flight, run one at a time. */
  #queue: Promise<unknown> = Promise.resolve();
  /** The two images tried last, newest first: a slow download finishing late must not prune a newer one. */
  #tried: string[] = [];
  /** Tries in flight by id: no prune may touch their images yet, and trying one twice fetches once. */
  readonly #trying = new Map<string, Promise<string>>();
  /** Stars in flight by id, so asking twice saves once. */
  readonly #starring = new Map<string, Promise<BackdropEntry>>();

  constructor(userDataDir: string, current: () => string | readonly string[]) {
    this.#root = resolve(userDataDir, "backdrops");
    this.#cache = join(this.#root, "cache");
    this.#index = join(this.#root, "library.json");
    this.#keep = () => {
      const ids = current();
      return (typeof ids === "string" ? [ids] : ids).filter((id) => id !== "");
    };
  }

  async search(request: WallhavenSearch): Promise<WallhavenPage> {
    const params = new URLSearchParams({
      q: request.query.trim(),
      categories: "111",
      // Without an API key wallhaven only serves SFW results anyway.
      purity: "100",
      sorting: request.sorting,
      order: "desc",
      page: String(Math.max(1, Math.floor(request.page))),
    });
    if (request.sorting === "toplist") params.set("topRange", "1y");
    if (request.sorting === "random" && request.seed) params.set("seed", request.seed);
    if (request.landscape) params.set("ratios", "landscape");
    const response = await wallhavenFetch(`${API}/search?${params}`, 20_000);
    if (response.status === 429) throw new Error("Wallhaven is rate limiting searches. Try again in a minute.");
    if (!response.ok) throw new Error(`Wallhaven answered ${response.status}.`);
    const unexpected = new Error("Wallhaven sent an unexpected answer. A network login page may be in the way.");
    if (!response.headers.get("content-type")?.includes("application/json")) throw unexpected;
    const text = await readBody(response.text());
    let body: {
      data: ApiWallpaper[];
      meta: { current_page: number; last_page: number; seed?: string | null };
    } | null;
    try {
      body = JSON.parse(text) as typeof body;
    } catch {
      throw unexpected;
    }
    if (!Array.isArray(body?.data) || typeof body.meta !== "object" || body.meta === null) throw unexpected;
    return {
      wallpapers: body.data.map(toWallpaper),
      page: body.meta.current_page,
      lastPage: body.meta.last_page,
      ...(body.meta.seed ? { seed: body.meta.seed } : {}),
    };
  }

  async list(): Promise<BackdropEntry[]> {
    const entries = await this.#load();
    return Promise.all(entries.map((entry) => this.#public(entry)));
  }

  /** Fetch a wallhaven image to try it, without starring it. Returns its id. */
  preview(wallpaper: WallhavenWallpaper): Promise<string> {
    const id = wallhavenEntryId(wallpaper);
    const inFlight = this.#trying.get(id);
    if (inFlight) return inFlight;
    const trying = this.#preview(id, wallpaper).finally(() => this.#trying.delete(id));
    this.#trying.set(id, trying);
    return trying;
  }

  async #preview(id: string, wallpaper: WallhavenWallpaper): Promise<string> {
    if ((await this.#load()).some((entry) => entry.id === id)) return id;
    if ((await this.#cached(id)) === null) {
      const extension = imageExtension(wallpaper);
      const image = await download(wallpaper.fullUrl);
      await mkdir(this.#cache, { recursive: true });
      // Written aside and renamed in, so the cache never holds half an image.
      const part = join(this.#cache, `${id}${extension}.${randomUUID()}.part`);
      await writeFile(part, image);
      await rename(part, join(this.#cache, `${id}${extension}`));
    }
    this.#tried = [id, ...this.#tried.filter((tried) => tried !== id)].slice(0, 2);
    // Tidying up never fails the pick.
    await this.pruneCache(this.#tried).catch(() => undefined);
    return id;
  }

  /** Star a wallhaven image: keep it in the library (no-op when it already is). */
  star(wallpaper: WallhavenWallpaper): Promise<BackdropEntry> {
    const id = wallhavenEntryId(wallpaper);
    const inFlight = this.#starring.get(id);
    if (inFlight) return inFlight;
    const starring = this.#star(id, wallpaper).finally(() => this.#starring.delete(id));
    this.#starring.set(id, starring);
    return starring;
  }

  /** Downloads run alongside other library changes; only the index update waits its turn. */
  async #star(id: string, wallpaper: WallhavenWallpaper): Promise<BackdropEntry> {
    const existing = await this.#serial(async () => (await this.#load()).find((entry) => entry.id === id));
    if (existing) return this.#public(existing);
    const extension = imageExtension(wallpaper);
    const file = `${id}${extension}`;
    await mkdir(join(this.#root, "thumbs"), { recursive: true });
    // An image already being tried moves over instead of downloading again.
    const cached = await this.#cached(id);
    const moved =
      cached !== null
      && (await rename(join(this.#cache, cached), join(this.#root, file)).then(
        () => true,
        // Pruned in the meantime: fetch it after all.
        () => false,
      ));
    if (!moved) await writeFile(join(this.#root, file), await download(wallpaper.fullUrl));
    const thumb = await download(wallpaper.thumb).catch(() => null);
    if (thumb) await writeFile(join(this.#root, "thumbs", `${id}.jpg`), thumb);
    const entry: StoredEntry = {
      id,
      file,
      source: "wallhaven",
      resolution: wallpaper.resolution,
      pageUrl: wallpaper.pageUrl,
      wallhavenId: wallpaper.id,
      savedAt: Date.now(),
    };
    return this.#serial(async () => {
      const entries = await this.#load();
      if (!entries.some((stored) => stored.id === id)) {
        entries.unshift(entry);
        await this.#persist();
      }
      return this.#public(entry);
    });
  }

  /** Copy a file from disk into the library. */
  importFile(path: string): Promise<BackdropEntry> {
    return this.#serial(() => this.#importFile(path));
  }

  async #importFile(path: string): Promise<BackdropEntry> {
    const extension = extname(path).toLowerCase();
    if (IMAGE_MIME_BY_EXTENSION[extension] === undefined) throw new Error("Pick a PNG, JPEG, WebP or GIF image.");
    if ((await stat(path)).size > MAX_BYTES) throw new Error("That image is too large.");
    const id = `local-${randomUUID()}`;
    const file = `${id}${extension}`;
    await mkdir(join(this.#root, "thumbs"), { recursive: true });
    await copyFile(path, join(this.#root, file));
    // nativeImage only decodes PNG and JPEG everywhere; the renderer sends other types' thumbnails (saveThumb).
    const image = nativeImage.createFromPath(path);
    let resolution = "";
    if (!image.isEmpty()) {
      const size = image.getSize();
      resolution = `${size.width}x${size.height}`;
      const thumb = image.resize({ width: 300, quality: "good" }).toJPEG(80);
      await writeFile(join(this.#root, "thumbs", `${id}.jpg`), thumb);
    }
    const entry: StoredEntry = { id, file, source: "local", resolution, savedAt: Date.now() };
    const entries = await this.#load();
    entries.unshift(entry);
    await this.#persist();
    return this.#public(entry);
  }

  /** Unstar: drop the image from the library. The background in use stays on screen via the cache. */
  remove(id: string): Promise<void> {
    return this.#serial(() => this.#remove(id));
  }

  async #remove(id: string): Promise<void> {
    const entries = await this.#load();
    const at = entries.findIndex((entry) => entry.id === id);
    const entry = entries[at];
    if (!entry) return;
    entries.splice(at, 1);
    await this.#persist();
    const path = join(this.#root, entry.file);
    // Still on screen, or named by a preset: keep the file in the cache.
    if (this.#keep().includes(id)) {
      await mkdir(this.#cache, { recursive: true });
      await rename(path, join(this.#cache, entry.file)).catch(() => undefined);
    } else {
      await rm(path, { force: true });
    }
    await rm(join(this.#root, "thumbs", `${entry.id}.jpg`), { force: true });
  }

  /** Store a thumbnail the renderer made for a library image, and its size when unknown. */
  saveThumb(id: string, jpeg: Uint8Array, resolution: string): Promise<BackdropEntry | null> {
    return this.#serial(async () => {
      const entry = (await this.#load()).find((candidate) => candidate.id === id);
      if (!entry || !(jpeg instanceof Uint8Array) || jpeg.length > MAX_THUMB_BYTES) return null;
      if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return null;
      await mkdir(join(this.#root, "thumbs"), { recursive: true });
      await writeFile(join(this.#root, "thumbs", `${id}.jpg`), jpeg);
      if (entry.resolution === "" && /^\d{1,5}x\d{1,5}$/.test(resolution)) {
        entry.resolution = resolution;
        await this.#persist();
      }
      return this.#public(entry);
    });
  }

  /** The image's bytes, for the renderer to decode and draw. */
  async read(id: string): Promise<Uint8Array | null> {
    if (!ENTRY_ID.test(id)) return null;
    const entry = (await this.#load()).find((candidate) => candidate.id === id);
    if (entry) return readFile(join(this.#root, entry.file)).catch(() => null);
    const cached = await this.#cached(id);
    return cached === null ? null : readFile(join(this.#cache, cached)).catch(() => null);
  }

  /** Delete tried images other than those still in use, `keep`, and those still being fetched. */
  async pruneCache(keep: string[] = []): Promise<void> {
    const kept = new Set([...this.#keep(), ...keep]);
    const names = await readdir(this.#cache).catch(() => [] as string[]);
    await Promise.all(
      names
        .filter((name) => {
          // Ids have no dots; this also catches the `.part` files of downloads in flight.
          const id = name.split(".")[0] ?? name;
          return !kept.has(id) && !this.#trying.has(id);
        })
        .map((name) => rm(join(this.#cache, name), { force: true })),
    );
  }

  /** File name of a tried image in the cache, or null. */
  async #cached(id: string): Promise<string | null> {
    const names = await readdir(this.#cache).catch(() => [] as string[]);
    return names.find((name) => name.slice(0, name.length - extname(name).length) === id) ?? null;
  }

  async #public(entry: StoredEntry): Promise<BackdropEntry> {
    const { file: _file, ...rest } = entry;
    const thumb = await readFile(join(this.#root, "thumbs", `${entry.id}.jpg`))
      .then((bytes) => `data:image/jpeg;base64,${bytes.toString("base64")}`)
      .catch(() => "");
    return { ...rest, thumb };
  }

  async #load(): Promise<StoredEntry[]> {
    if (this.#entries) return this.#entries;
    try {
      const parsed = JSON.parse(await readFile(this.#index, "utf8")) as unknown;
      this.#entries = Array.isArray(parsed)
        ? (parsed as StoredEntry[]).filter(
            (entry) =>
              entry
              && typeof entry.id === "string"
              && ENTRY_ID.test(entry.id)
              && typeof entry.file === "string"
              && !/[\\/]/.test(entry.file),
          )
        : [];
    } catch {
      this.#entries = [];
    }
    return this.#entries;
  }

  #serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(work, work);
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async #persist(): Promise<void> {
    await mkdir(this.#root, { recursive: true });
    // Unique, so two writes in flight never rename the same temp file.
    const temp = `${this.#index}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(temp, JSON.stringify(this.#entries ?? [], null, 2));
    await rename(temp, this.#index);
  }
}
