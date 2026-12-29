import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent, ReplyMedia } from "@klein-kit/core";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("electron", () => ({ protocol: {} }));
import { imageSize } from "../src/main/image-size.js";
import { ReplyMediaStore } from "../src/main/reply-media.js";
import { VizHost } from "../src/main/visualizations.js";

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });
async function temp() { const dir = await mkdtemp(join(tmpdir(), "klein-reply-media-")); dirs.push(dir); return dir; }

/** A PNG's start, `tag` telling one version from the next. */
function png(width: number, height: number, tag = 0): Buffer {
  const file = Buffer.alloc(40, tag);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]).copy(file);
  file.writeUInt32BE(width, 16);
  file.writeUInt32BE(height, 20);
  return file;
}

async function setup(maxSeenBytes?: number) {
  const root = await temp(), work = await temp();
  const viz = new VizHost({ root, mcpScript: "unused" });
  const store = new ReplyMediaStore({
    root, takeShown: (...args) => viz.takeShown(...args), ...(maxSeenBytes !== undefined ? { maxSeenBytes } : {}),
  });
  let id = 0;
  const event = (type: string, more: object) => ({ type, provider: "claude", sessionId: "s", timestamp: 1, ...more }) as unknown as AgentEvent;
  /** One tool call's events; `then` runs once it is done, before anything else happens. */
  async function* tool(kind: string, name: string, input: unknown, output = "", more: object = {}, outcome = "success") {
    const toolId = `t${++id}`;
    yield event("tool.started", { tool: { id: toolId, kind, name, input }, ...more });
    if (output) yield event("tool.output", { toolId, chunk: output, ...more });
    yield event("tool.completed", { toolId, outcome, ...more });
  }
  const read = (path: string, more = {}, outcome = "success") => tool("file_read", "Read", { file_path: path }, "[image]", more, outcome);
  async function* show(args: Record<string, unknown>, silent = false, name = "show_media") {
    const result = await viz.call("chat", name, args, work);
    const text = result.content.map((part) => ("text" in part ? part.text : "")).join("");
    yield* tool("mcp", silent ? `mcp_klein_visualize_${name}` : `mcp__klein-visualize__${name}`, args, silent ? "" : text);
  }
  const done = () => event("turn.completed", { turnId: "turn", result: { turnId: "turn", text: "Done", stopReason: "completed", filesChanged: [] } });
  async function run(events: () => AsyncGenerator<AgentEvent>, cwd: string | undefined = work) {
    const out: AgentEvent[] = [];
    for await (const item of store.follow(events(), "chat", cwd)) out.push(item);
    const end = out.findLast((item) => item.type === "turn.completed");
    return { out, media: end?.type === "turn.completed" ? end.result.media : undefined };
  }
  const bytes = async (media: ReplyMedia) => Buffer.from(await (await store.response(media.id)).arrayBuffer());
  return { root, work, store, viz, event, tool, read, show, done, run, bytes };
}

describe("media under a reply", () => {
  it("lists what a turn showed, then the images it looked at, with their sizes", async () => {
    const { work, read, show, done, run, bytes } = await setup();
    await writeFile(join(work, "a.png"), png(640, 480, 1));
    await writeFile(join(work, "b.png"), png(300, 900, 2));
    const { media } = await run(async function* () {
      yield* read("a.png");
      yield* read("notes.txt");
      yield* read("a.png", {}, "error");
      yield* show({ source: "b.png", title: "The page", caption: "Before the fix" });
      yield done();
    });
    expect(media).toEqual([
      { id: expect.any(String), title: "The page", caption: "Before the fix", kind: "image", source: expect.stringMatching(/^klein-media:/), bytes: 40, width: 300, height: 900 },
      { id: expect.any(String), title: "a.png", caption: "", kind: "image", source: expect.stringMatching(/^klein-media:/), seen: true, bytes: 40, width: 640, height: 480 },
    ]);
    expect(await bytes(media![0]!)).toEqual(png(300, 900, 2));
    expect(await bytes(media![1]!)).toEqual(png(640, 480, 1));
  });

  it("keeps each turn's picture when the next one overwrites the file, and only the last look within a turn", async () => {
    const { root, work, read, done, run, bytes } = await setup();
    const file = join(work, "shot.png");
    const turn = (tags: number[]) => run(async function* () {
      for (const tag of tags) {
        await writeFile(file, png(10, 10, tag));
        yield* read(file);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      yield done();
    });
    const first = await turn([1, 2]), second = await turn([3]);
    await rm(file);
    expect(first.media).toHaveLength(1);
    expect(await bytes(first.media![0]!)).toEqual(png(10, 10, 2));
    expect(await bytes(second.media![0]!)).toEqual(png(10, 10, 3));
    await vi.waitFor(async () => expect((await readdir(join(root, "seen"))).filter((name) => name.endsWith(".media"))).toHaveLength(2));
  });

  it("includes a subagent's work and shows a picture once when it was both looked at and shown", async () => {
    const { work, read, show, done, run } = await setup();
    await writeFile(join(work, "a.png"), png(1, 1));
    await writeFile(join(work, "b.png"), png(1, 1));
    const { media } = await run(async function* () {
      yield* read("a.png");
      yield* show({ source: "a.png", title: "A" });
      yield* read(join(work, "a.png"));
      yield* read("b.png", { subagentId: "helper" });
      yield done();
    });
    expect(media?.map(({ title, seen }) => [title, seen === true])).toEqual([["A", false], ["b.png", true]]);
  });

  it("answers for an agent that keeps its tools' results to itself, and starts each turn empty", async () => {
    const { work, show, done, run } = await setup();
    await writeFile(join(work, "a.png"), png(1, 1));
    const { out } = await run(async function* () {
      yield* show({ source: "a.png", title: "A" }, true);
      yield done();
      yield done();
    });
    expect(out.map((item) => item.type)).toEqual(["tool.started", "tool.output", "tool.completed", "turn.completed", "turn.completed"]);
    const ends = out.filter((item) => item.type === "turn.completed").map((item) => item.result.media?.length);
    expect(ends).toEqual([1, undefined]);
  });

  it("never copies a file when the chat runs on another computer", async () => {
    const { root, work, store, read, done } = await setup();
    await writeFile(join(work, "a.png"), png(1, 1));
    const events = async function* () { yield* read(join(work, "a.png")); yield done(); };
    for await (const event of store.follow(events(), "chat")) if (event.type === "turn.completed") expect(event.result.media).toBeUndefined();
    expect(await readdir(root)).toEqual([]);
  });

  it("passes web media on by address and gives a page its limits before any script", async () => {
    const { show, done, run, store } = await setup();
    const { media } = await run(async function* () {
      yield* show({ source: "https://example.com/a.mp4", title: "Clip" });
      yield* show({ title: "Rain", html: "<script>draw()</script>" }, false, "show_visualization");
      yield done();
    });
    expect(media).toMatchObject([{ kind: "video", source: "https://example.com/a.mp4" }, { kind: "page", title: "Rain" }]);
    const page = await store.response(media![1]!.id);
    expect(page.headers.get("content-type")).toContain("text/html");
    const html = await page.text();
    expect(html).toMatch(/^<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'/);
    expect(html).toContain("draw()");
    expect((await store.response("../../etc/passwd")).status).toBe(404);
    expect((await store.response("d489ff0c-e11c-456d-a57d-fcd510461211")).status).toBe(404);
  });

  it("finds the media of older turns, except images that changed or are gone", async () => {
    const { work, store, viz } = await setup();
    await mkdir(join(work, "shots"));
    for (const name of ["kept.png", "changed.png"]) await writeFile(join(work, "shots", name), png(5, 6));
    await utimes(join(work, "shots/kept.png"), 100, 100);
    await utimes(join(work, "shots/changed.png"), 900, 900);
    const output = (await viz.call("chat", "show_media", { source: "shots/kept.png", title: "Shown" }, work)).content.map((part) => ("text" in part ? part.text : "")).join("");
    const read = (path: string) => ({ kind: "tool", toolKind: "file_read", name: "Read", status: "success", input: { file_path: path }, output: "" });
    const found = await store.restore([
      { kind: "user", turnId: "one", turnEndedAt: 500_000 },
      read("shots/kept.png"), read("shots/changed.png"), read("shots/gone.png"),
      { kind: "user", turnId: "two", turnEndedAt: 500_000 },
      { kind: "subagent", items: [read("shots/changed.png"), { kind: "tool", name: "mcp__klein-visualize__show_media", status: "success", input: { source: "shots/kept.png" }, output }] },
      { kind: "user", turnId: "three" },
      read("shots/kept.png"),
    ], "chat", work);
    expect([...found].map(([turn, media]) => [turn, media.map((item) => item.title)])).toEqual([["one", ["kept.png"]], ["two", ["Shown"]]]);
  });

  it("removes the oldest copies past its limit", async () => {
    const { root, work, store, read, done, run } = await setup(100);
    for (const name of ["1.png", "2.png", "3.png"]) {
      await writeFile(join(work, name), png(1, 1));
      await run(async function* () { yield* read(name); yield done(); });
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    await store.pruned();
    expect((await readdir(join(root, "seen"))).filter((name) => name.endsWith(".media"))).toHaveLength(2);
  });

  it("cleans up uncommitted seen copies if a turn stream aborts before completing", async () => {
    const { root, work, store, read } = await setup();
    await writeFile(join(work, "shot.png"), png(10, 10, 1));
    async function* aborted() {
      yield* read("shot.png");
      throw new Error("connection lost");
    }
    await expect((async () => {
      for await (const _ of store.follow(aborted(), "chat", work)) {
        // drain
      }
    })()).rejects.toThrow("connection lost");
    await vi.waitFor(async () => expect((await readdir(join(root, "seen"))).filter((name) => name.endsWith(".media"))).toHaveLength(0));
  });
});

describe("imageSize", () => {
  it("reads PNG, GIF, WebP and JPEG, and gives up on the rest", () => {
    expect(imageSize(png(1206, 2622))).toEqual({ width: 1206, height: 2622 });
    expect(imageSize(Buffer.from("47494638396140012c010000", "hex"))).toEqual({ width: 320, height: 300 });
    const webp = Buffer.alloc(30);
    webp.write("RIFF"); webp.write("WEBPVP8X", 8); webp.writeUIntLE(1919, 24, 3); webp.writeUIntLE(1079, 27, 3);
    expect(imageSize(webp)).toEqual({ width: 1920, height: 1080 });
    const jpeg = Buffer.from("ffd8ffe000044a46ffdb0003aaffc2000b080438078003", "hex");
    expect(imageSize(jpeg)).toEqual({ width: 1920, height: 1080 });
    expect(imageSize(Buffer.from("ffd8ffe1000a457869660000", "hex"))).toBeUndefined();
    expect(imageSize(jpeg.subarray(0, 14))).toBeUndefined();
    expect(imageSize(Buffer.from("plain text, not a picture"))).toBeUndefined();
  });
});
