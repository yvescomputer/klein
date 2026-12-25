import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("electron", () => ({ protocol: {} }));
import { mediaRange, mediaResponse, showMedia } from "../src/main/media.js";
import { shownViz } from "../src/shared/visualizations.js";
import { VizHost } from "../src/main/visualizations.js";
import { turnVisualizations } from "../src/renderer/visualizations.js";

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });
async function temp() { const dir = await mkdtemp(join(tmpdir(), "klein-media-")); dirs.push(dir); return dir; }
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);

describe("show_media", () => {
  it("keeps local images independently of the source and serves ranges", async () => {
    const root = await temp(); const work = await temp();
    await writeFile(join(work, "test.png"), png);
    const output = await showMedia(root, "chat", work, { source: "test.png", caption: "Example" });
    const shown = shownViz({}, output)!;
    expect(shown.media).toMatchObject({ kind: "image", caption: "Example" });
    await writeFile(join(work, "test.png"), "changed");
    const response = await mediaResponse(root, new Request(shown.media!.source));
    expect(Buffer.from(await response.arrayBuffer())).toEqual(png);
    const ranged = await mediaResponse(root, new Request(shown.media!.source, { headers: { range: "bytes=2-5" } }));
    expect(ranged.status).toBe(206);
    expect(ranged.headers.get("content-range")).toBe("bytes 2-5/12");
    expect(Buffer.from(await ranged.arrayBuffer())).toEqual(png.subarray(2, 6));
    expect(JSON.parse(await readFile(join(root, `${shown.id}.media.json`), "utf8"))).toMatchObject({ chatId: "chat" });
  });
  it("routes the MCP tool and snapshots videos with seekable and HEAD responses", async () => {
    const root = await temp(); const work = await temp();
    const video = Buffer.from([0, 0, 0, 20, 102, 116, 121, 112, 105, 115, 111, 109]);
    await writeFile(join(work, "demo.mp4"), video);
    const host = new VizHost({ root, mcpScript: "unused" });
    const result = await host.call("c", "show_media", { source: "demo.mp4", title: "Demo" }, work);
    expect(result.isError).toBeUndefined();
    const output = result.content.map((part) => "text" in part ? part.text : "").join("");
    const shown = shownViz({}, output)!;
    expect(shown.media?.kind).toBe("video");
    const head = await mediaResponse(root, new Request(shown.media!.source, { method: "HEAD" }));
    expect(head.headers.get("content-type")).toBe("video/mp4");
    expect(await head.text()).toBe("");
    const tail = await mediaResponse(root, new Request(shown.media!.source, { headers: { range: "bytes=-4" } }));
    expect(Buffer.from(await tail.arrayBuffer())).toEqual(video.subarray(-4));
    expect((await mediaResponse(root, new Request(shown.media!.source, { headers: { range: "bytes=999-" } }))).status).toBe(416);
    expect((await host.call("c", "show_media", { source: "missing.mp4" }, work)).isError).toBe(true);
  });
  it("accepts data URLs and direct remote URLs without fetching them", async () => {
    const root = await temp();
    expect(shownViz({}, await showMedia(root, "c", undefined, { source: `data:image/png;base64,${png.toString("base64")}` }))?.media?.kind).toBe("image");
    const output = await showMedia(root, "c", undefined, { source: "https://example.com/watch?id=1", kind: "video" });
    expect(shownViz({}, output)?.media).toMatchObject({ kind: "video", source: "https://example.com/watch?id=1" });
    expect(turnVisualizations([{ kind: "tool", id: "t", toolId: "t", name: "klein-visualize/show_media", toolKind: "other", input: {}, output, status: "success" }])).toHaveLength(1);
  });
  it("rejects invalid sources and mismatched types", async () => {
    const root = await temp();
    for (const args of [{ source: "javascript:alert(1)" }, { source: "https://example.com/watch" }, { source: "data:image/png;base64,YmFk" }, { source: "https://example.com/a.png", kind: "video" }]) {
      await expect(showMedia(root, "c", undefined, args)).rejects.toThrow();
    }
    expect((await mediaResponse(root, new Request("klein-media://files/../secret"))).status).toBe(404);
  });
});
it("handles open, closed, suffix, and invalid ranges", () => {
  expect(mediaRange(null, 10)).toBeNull();
  expect(mediaRange("bytes=3-", 10)).toEqual({ start: 3, end: 9 });
  expect(mediaRange("bytes=-3", 10)).toEqual({ start: 7, end: 9 });
  expect(mediaRange("bytes=0-99", 10)).toEqual({ start: 0, end: 9 });
  for (const value of ["bytes=10-", "bytes=-0", "bytes=5-2", "bytes=0-1,3-4", "bytes=-"]) expect(mediaRange(value, 10)).toBe(false);
});
