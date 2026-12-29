import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readToolImage, sniffImage } from "../src/main/tool-images.js";
import { imageReadPath, loadToolImage, turnImages } from "../src/renderer/tool-images.js";
import type { TimelineRow, ToolItem } from "../src/renderer/workgroups.js";

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

describe("sniffImage", () => {
  it("names images by their bytes", () => {
    expect(sniffImage(PNG)).toBe("image/png");
    expect(sniffImage(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffImage(new TextEncoder().encode("GIF89a"))).toBe("image/gif");
    expect(sniffImage(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 "))).toBe("image/webp");
    expect(sniffImage(new TextEncoder().encode("<svg xmlns="))).toBeUndefined();
  });
});

describe("readToolImage", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "klein-tool-image-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("reads an image relative to the chat's folder, or by absolute path", async () => {
    await writeFile(join(dir, "shot.png"), PNG);
    const relative = await readToolImage(dir, "shot.png");
    expect(relative?.mime).toBe("image/png");
    expect([...relative!.bytes]).toEqual([...PNG]);
    expect((await readToolImage("/", join(dir, "shot.png")))?.mime).toBe("image/png");
  });

  it("goes by the bytes, not the name", async () => {
    await writeFile(join(dir, "really.jpg"), PNG);
    expect((await readToolImage(dir, "really.jpg"))?.mime).toBe("image/png");
    await writeFile(join(dir, "fake.png"), "not an image");
    expect(await readToolImage(dir, "fake.png")).toBeNull();
  });

  it("reads nothing that isn't named as an image", async () => {
    await writeFile(join(dir, "notes.txt"), PNG);
    expect(await readToolImage(dir, "notes.txt")).toBeNull();
    expect(await readToolImage(dir, "missing.png")).toBeNull();
    expect(await readToolImage(dir, "")).toBeNull();
  });
});

function read(input: unknown, status: ToolItem["status"] = "success"): ToolItem {
  return { kind: "tool", id: "t1", toolId: "x", name: "Read", toolKind: "file_read", input, output: "[image]", status };
}

describe("imageReadPath", () => {
  it("finds the image a finished read looked at", () => {
    expect(imageReadPath(read({ file_path: "/tmp/crop.PNG" }))).toBe("/tmp/crop.PNG");
    expect(imageReadPath(read({ path: "shots/a.webp" }))).toBe("shots/a.webp");
    expect(imageReadPath(read({ filePath: "/repo/b.jpeg" }))).toBe("/repo/b.jpeg");
  });

  it("skips other files, running reads, and other tools", () => {
    expect(imageReadPath(read({ file_path: "src/app.ts" }))).toBeUndefined();
    expect(imageReadPath(read({ file_path: "/tmp/crop.png" }, "running"))).toBeUndefined();
    expect(imageReadPath(read({ file_path: "/tmp/crop.png" }, "error"))).toBeUndefined();
    expect(imageReadPath({ ...read({ file_path: "a.png" }), toolKind: "file_edit" })).toBeUndefined();
  });
});

describe("turnImages", () => {
  const at = (id: string, path: string): ToolItem => ({ ...read({ file_path: path }), id });

  it("gathers a turn's images, subagents' too, once per path at its last read", () => {
    const rows: TimelineRow[] = [
      { kind: "group", id: "g1", entries: [at("a", "/tmp/crop.png"), at("b", "src/app.ts"), at("c", "shot.jpg")] },
      { kind: "assistant", id: "m1", text: "Cropping again.", streaming: false },
      {
        kind: "subagent",
        id: "s1",
        subId: "s1",
        native: true,
        status: "success",
        startedAt: 0,
        items: [at("d", "/tmp/crop.png"), at("e", "diagram.webp")],
      },
    ];
    expect(turnImages(rows)).toEqual([
      { id: "d", path: "/tmp/crop.png" },
      { id: "c", path: "shot.jpg" },
      { id: "e", path: "diagram.webp" },
    ]);
  });

  it("is empty for a turn that looked at no images", () => {
    expect(turnImages([{ kind: "group", id: "g1", entries: [at("a", "README.md")] }])).toEqual([]);
  });
});

describe("loadToolImage encoding", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function stubImageGlobals(width: number, height: number) {
    const encodedSizes: Array<{ width: number; height: number }> = [];
    let urlCounter = 0;
    vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width, height, close: vi.fn() })));
    vi.stubGlobal(
      "OffscreenCanvas",
      class {
        width: number;
        height: number;
        constructor(w: number, h: number) {
          this.width = w;
          this.height = h;
        }
        getContext() {
          return { imageSmoothingQuality: "", drawImage: vi.fn() };
        }
        async convertToBlob() {
          encodedSizes.push({ width: this.width, height: this.height });
          return new Blob(["webp"], { type: "image/webp" });
        }
      },
    );
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:mock-${++urlCounter}`);
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    return encodedSizes;
  }

  it("skips eager 2400px WebP re-encoding for standard 2560x1440 screenshots up to 1 MB", async () => {
    const encoded = stubImageGlobals(2560, 1440);
    const bytes = new Uint8Array(200_000);
    const view = await loadToolImage("row-1440p", "/tmp/shot.png", async () => ({ mime: "image/png", bytes }));
    expect(view).not.toBeNull();
    expect(view!.width).toBe(2560);
    expect(view!.height).toBe(1440);
    expect(view!.thumb).not.toBe(view!.full);
    // Only the 480px thumbnail should be encoded; full reuses the raw PNG blob directly.
    expect(encoded).toEqual([{ width: 480, height: 270 }]);
  });

  it("reuses the raw blob without encoding for small images already within 480px", async () => {
    const encoded = stubImageGlobals(320, 200);
    const bytes = new Uint8Array(24_000);
    const view = await loadToolImage("row-small", "/tmp/icon.png", async () => ({ mime: "image/png", bytes }));
    expect(view).not.toBeNull();
    expect(view!.thumb).toBe(view!.full);
    expect(encoded).toEqual([]);
  });

  it.each([
    ["a large file", 6000, 4000, 5 * 1024 * 1024, { width: 2400, height: 1600 }],
    ["a small file with huge dimensions", 20_000, 10_000, 200_000, { width: 2400, height: 1200 }],
    ["a large file within the viewer's size", 2000, 1000, 5 * 1024 * 1024, { width: 2000, height: 1000 }],
  ])("still encodes a full-size copy of %s", async (name, width, height, size, full) => {
    const encoded = stubImageGlobals(width, height);
    await loadToolImage(`row-${name}`, "/tmp/big.png", async () => ({ mime: "image/png", bytes: new Uint8Array(size) }));
    expect(encoded).toHaveLength(2);
    expect(encoded[1]).toEqual(full);
  });
});
