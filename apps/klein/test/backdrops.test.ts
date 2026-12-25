import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WallhavenWallpaper } from "../src/shared/ipc.js";

vi.mock("electron", () => ({
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
}));

const { BackdropLibrary } = await import("../src/main/backdrops.js");
const { compositeBackdrop, parseRgb } = await import("../src/renderer/backdrop.js");

let dir: string;
let current: string;
const library = () => new BackdropLibrary(dir, () => current);
const root = () => join(dir, "backdrops");

function wallpaper(id: string): WallhavenWallpaper {
  return {
    id,
    pageUrl: `https://wallhaven.cc/w/${id}`,
    fullUrl: `https://w.wallhaven.cc/full/${id.slice(0, 2)}/wallhaven-${id}.jpg`,
    thumb: `https://th.wallhaven.cc/small/${id.slice(0, 2)}/${id}.jpg`,
    resolution: "1920x1080",
    colors: [],
    category: "general",
    favorites: 0,
  };
}

function image(bytes = 16): Response {
  return new Response(new Uint8Array(bytes), { headers: { "content-type": "image/jpeg" } });
}

/** A response whose headers arrive but whose body then fails with `error`. */
function failingBody(contentType: string, error: unknown): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(8));
    },
    pull(controller) {
      controller.error(error);
    },
  });
  return new Response(stream, { headers: { "content-type": contentType } });
}

const timeout = () => new DOMException("The operation was aborted due to timeout", "TimeoutError");
const fullDownloads = (fetch: ReturnType<typeof vi.fn>) =>
  fetch.mock.calls.filter(([url]) => String(url).includes("w.wallhaven.cc/full")).length;

const search = { query: "", sorting: "toplist", page: 1, landscape: true } as const;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "klein-backdrops-"));
  current = "";
});

afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

describe("BackdropLibrary errors", () => {
  it("says wallhaven is unreachable instead of 'fetch failed'", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed")));
    await expect(library().search(search)).rejects.toThrow("Couldn't reach wallhaven.cc. Check your connection.");
  });

  it("says a slow answer took too long", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(timeout()));
    await expect(library().search(search)).rejects.toThrow("Wallhaven took too long to answer. Try again.");
  });

  it("says an image that stalls after its headers took too long", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(failingBody("image/jpeg", timeout())));
    await expect(library().preview(wallpaper("abc123"))).rejects.toThrow(
      "Wallhaven took too long to answer. Try again.",
    );
  });

  it("says wallhaven is unreachable when an image download drops", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(failingBody("image/jpeg", new TypeError("terminated"))));
    await expect(library().preview(wallpaper("abc123"))).rejects.toThrow(
      "Couldn't reach wallhaven.cc. Check your connection.",
    );
  });

  it("doesn't blame a login page for search results that stall", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(failingBody("application/json", timeout())));
    await expect(library().search(search)).rejects.toThrow("Wallhaven took too long to answer. Try again.");
  });

  it("refuses a login page in place of search results", async () => {
    const portal = new Response("<html>Sign in</html>", { headers: { "content-type": "text/html" } });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(portal));
    await expect(library().search(search)).rejects.toThrow("Wallhaven sent an unexpected answer.");
  });

  it("refuses a page in place of an image", async () => {
    const portal = new Response("<html>Sign in</html>", { headers: { "content-type": "text/html" } });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(portal));
    await expect(library().preview(wallpaper("abc123"))).rejects.toThrow("isn't an image");
  });
});

describe("BackdropLibrary changes", () => {
  it("stars an image once when asked twice at the same time", async () => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => image()));
    const backdrops = library();
    const [first, second] = await Promise.all([
      backdrops.star(wallpaper("abc123")),
      backdrops.star(wallpaper("abc123")),
    ]);
    expect(first.id).toBe("wh-abc123");
    expect(second.id).toBe("wh-abc123");
    expect(await backdrops.list()).toHaveLength(1);
    const stored = JSON.parse(readFileSync(join(root(), "library.json"), "utf8")) as unknown[];
    expect(stored).toHaveLength(1);
    expect(readdirSync(root()).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("stars a tried image by moving it, once", async () => {
    const fetch = vi.fn().mockImplementation(async () => image());
    vi.stubGlobal("fetch", fetch);
    const backdrops = library();
    await backdrops.preview(wallpaper("abc123"));
    await Promise.all([backdrops.star(wallpaper("abc123")), backdrops.star(wallpaper("abc123"))]);
    expect(existsSync(join(root(), "wh-abc123.jpg"))).toBe(true);
    expect(existsSync(join(root(), "cache", "wh-abc123.jpg"))).toBe(false);
    // Only the try fetched the full image.
    expect(fullDownloads(fetch)).toBe(1);
    expect(await backdrops.list()).toHaveLength(1);
  });

  it("downloads a tried image again when it left the cache before starring", async () => {
    const fetch = vi.fn().mockImplementation(async () => image());
    vi.stubGlobal("fetch", fetch);
    const backdrops = library();
    await backdrops.preview(wallpaper("abc123"));
    rmSync(join(root(), "cache", "wh-abc123.jpg"));
    await backdrops.star(wallpaper("abc123"));
    expect(existsSync(join(root(), "wh-abc123.jpg"))).toBe(true);
    expect(fullDownloads(fetch)).toBe(2);
  });

  it("lets other changes through while a star downloads", async () => {
    let finishSlow: (response: Response) => void = () => undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: URL) =>
        String(url).includes("full/sl") ? new Promise<Response>((resolve) => (finishSlow = resolve)) : image(),
      ),
    );
    const backdrops = library();
    await backdrops.star(wallpaper("abc123"));
    const slow = backdrops.star(wallpaper("slow111"));
    await backdrops.remove("wh-abc123");
    expect(await backdrops.list()).toEqual([]);
    finishSlow(image());
    expect((await slow).id).toBe("wh-slow111");
    expect((await backdrops.list()).map((entry) => entry.id)).toEqual(["wh-slow111"]);
  });

  it("keeps a newer try when an older, slower one finishes", async () => {
    let finishSlow: (response: Response) => void = () => undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: URL) =>
        String(url).includes("slow111") ? new Promise<Response>((resolve) => (finishSlow = resolve)) : image(),
      ),
    );
    const backdrops = library();
    const slow = backdrops.preview(wallpaper("slow111"));
    await backdrops.preview(wallpaper("fast222"));
    // Nothing prunes an image still on its way in, nor leaves a stale one from an earlier run.
    mkdirSync(join(root(), "cache"), { recursive: true });
    writeFileSync(join(root(), "cache", "wh-slow111.jpg.1.part"), "");
    writeFileSync(join(root(), "cache", "wh-gone333.jpg.2.part"), "");
    await backdrops.pruneCache(["wh-fast222"]);
    expect(readdirSync(join(root(), "cache"))).toContain("wh-slow111.jpg.1.part");
    expect(readdirSync(join(root(), "cache"))).not.toContain("wh-gone333.jpg.2.part");
    finishSlow(image());
    await slow;
    const cache = readdirSync(join(root(), "cache"));
    expect(cache).toContain("wh-fast222.jpg");
    expect(cache).toContain("wh-slow111.jpg");

    // Settling on one (saving settings) drops the rest.
    current = "wh-fast222";
    await backdrops.pruneCache();
    expect(readdirSync(join(root(), "cache"))).toEqual(["wh-fast222.jpg"]);
  });

  it("keeps a tried image a preset still names", async () => {
    const backdrops = new BackdropLibrary(dir, () => ["wh-fast222", "wh-kept444"]);
    mkdirSync(join(root(), "cache"), { recursive: true });
    writeFileSync(join(root(), "cache", "wh-fast222.jpg"), "");
    writeFileSync(join(root(), "cache", "wh-kept444.jpg"), "");
    writeFileSync(join(root(), "cache", "wh-gone333.jpg"), "");
    await backdrops.pruneCache();
    expect(readdirSync(join(root(), "cache")).sort()).toEqual(["wh-fast222.jpg", "wh-kept444.jpg"]);
  });

  it("stores a thumbnail the renderer made, and only a JPEG", async () => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => image()));
    const backdrops = library();
    await backdrops.star(wallpaper("abc123"));
    expect(await backdrops.saveThumb("wh-abc123", new Uint8Array([0x89, 0x50]), "10x10")).toBeNull();
    expect(await backdrops.saveThumb("wh-missing", new Uint8Array([0xff, 0xd8]), "10x10")).toBeNull();
    const saved = await backdrops.saveThumb("wh-abc123", new Uint8Array([0xff, 0xd8, 0xff]), "640x480");
    expect(saved?.thumb).toBe(`data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff]).toString("base64")}`);
    // A known size is kept; the renderer's only fills a gap.
    expect(saved?.resolution).toBe("1920x1080");
  });

  it("fills in the size of an imported image the main process can't decode", async () => {
    const source = join(dir, "picture.webp");
    writeFileSync(source, new Uint8Array(16));
    const backdrops = library();
    const entry = await backdrops.importFile(source);
    expect(entry).toMatchObject({ thumb: "", resolution: "" });
    const saved = await backdrops.saveThumb(entry.id, new Uint8Array([0xff, 0xd8, 0xff]), "640x480");
    expect(saved?.resolution).toBe("640x480");
    expect((await backdrops.list())[0]?.resolution).toBe("640x480");
  });
});

describe("parseRgb", () => {
  it("parses hex and rgb() colours and falls back otherwise", () => {
    expect(parseRgb("#1e1e2e", [0, 0, 0])).toEqual([30, 30, 46]);
    expect(parseRgb("#fff", [0, 0, 0])).toEqual([255, 255, 255]);
    expect(parseRgb("rgb(31, 30, 46)", [0, 0, 0])).toEqual([31, 30, 46]);
    expect(parseRgb("rgb(12 34 56 / 0.5)", [0, 0, 0])).toEqual([12, 34, 56]);
    expect(parseRgb("", [22, 22, 22])).toEqual([22, 22, 22]);
  });
});

describe("compositeBackdrop", () => {
  it("fades cleanly into the solid background without coherent vertical banding lines", () => {
    const width = 400;
    const height = 160;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < data.length; i += 4) {
      data[i] = 16;
      data[i + 1] = 14;
      data[i + 2] = 28;
      data[i + 3] = 255;
    }
    const bg = [30, 30, 46] as const;
    const out = compositeBackdrop({ width, height, data }, width, height, bg, 0.35, 0.5);

    // Outer edges match the exact background with zero noise.
    for (const [x, y] of [[0, 80], [width - 1, 80], [200, 0], [200, height - 1]] as const) {
      const i = (y * width + x) * 4;
      expect([out[i], out[i + 1], out[i + 2], out[i + 3]]).toEqual([30, 30, 46, 255]);
    }

    // Across the left 14% fade (56px) in the middle rows, no column should step coherently across rows.
    const y0 = 40;
    const y1 = 120;
    const rows = y1 - y0;
    let maxStep = 0;
    for (let x = 1; x < 70; x += 1) {
      let sumDiff = 0;
      for (let y = y0; y < y1; y += 1) {
        const cur = out[(y * width + x) * 4] ?? 0;
        const prev = out[(y * width + x - 1) * 4] ?? 0;
        sumDiff += cur - prev;
      }
      maxStep = Math.max(maxStep, Math.abs(sumDiff) / rows);
    }
    // Undithered 8-bit compositing spikes to 1.0 here; dithered float blending stays near the true slope.
    expect(maxStep).toBeLessThan(0.35);
  });

  it("clips to visibleWidth without shifting source pixels and leaves transparent ASCII gaps untouched", () => {
    const srcW = 200;
    const outW = 120;
    const height = 100;
    const data = new Uint8ClampedArray(srcW * height * 4);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < srcW; x += 1) {
        const i = (y * srcW + x) * 4;
        data[i] = x < 60 ? 200 : 40;
        data[i + 1] = 80;
        data[i + 2] = 120;
        data[i + 3] = y === 50 && x === 50 ? 0 : 255;
      }
    }
    const bg = [20, 20, 30] as const;
    const out = compositeBackdrop({ width: srcW, height, data }, outW, height, bg, 1, 0);

    // Transparent pixel stays exact background.
    const gap = (50 * outW + 50) * 4;
    expect([out[gap], out[gap + 1], out[gap + 2]]).toEqual([20, 20, 30]);

    // Right edge of visibleWidth fades to exact background.
    const rightEdge = (50 * outW + outW - 1) * 4;
    expect([out[rightEdge], out[rightEdge + 1], out[rightEdge + 2]]).toEqual([20, 20, 30]);

    // Interior step at x = 60 stays at x = 60 (unshifted).
    expect(out[(50 * outW + 59) * 4]).toBeGreaterThan(180);
    expect(out[(50 * outW + 60) * 4]).toBeLessThan(60);
  });
});
