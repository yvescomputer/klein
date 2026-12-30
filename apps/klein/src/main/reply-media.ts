// What belongs under a reply, for clients that don't have this computer's
// files: a phone gets the list with the finished turn and downloads each by id.

import type { AgentEvent, ReplyMedia } from "@klein-kit/core";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, mkdir, open, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { imageInputPath } from "../shared/image-reads.js";
import { hasVizResult, isVizId, shownViz, vizArguments, vizSnapshotUrl, vizToolOf } from "../shared/visualizations.js";
import { imageSize } from "./image-size.js";
import { mediaResponse } from "./media.js";
import { MAX_TOOL_IMAGE_BYTES, sniffImage } from "./tool-images.js";
import { portablePage } from "./viz-frame.js";

/** Images kept of those one turn looked at, the last ones: a turn can go through thousands of frames. */
const MAX_SEEN = 60;
/** Copies of looked-at images are kept up to this in all; the oldest go. */
const MAX_SEEN_BYTES = 500 * 1024 * 1024;
/** Enough of a file to find a JPEG's size behind its colour profile. */
const HEAD_BYTES = 256 * 1024;

type Found = Promise<ReplyMedia | undefined>;

export interface ReplyMediaOptions {
  /** Where snapshots live (userData/visualizations). */
  root: string;
  /** What a call was answered, for agents that don't pass it on. */
  takeShown: (chatId: string, tool: string, input: unknown) => string | undefined;
  maxSeenBytes?: number;
}

export class ReplyMediaStore {
  readonly #root: string;
  readonly #seen: string;
  readonly #options: ReplyMediaOptions;
  #pruning: Promise<void> | undefined;

  constructor(options: ReplyMediaOptions) {
    this.#options = options;
    this.#root = options.root;
    this.#seen = join(options.root, "seen");
  }

  /**
   * A session's events. The result of each show_visualization or show_media
   * call its agent didn't pass on (Antigravity sends none for MCP calls) is
   * put back from what Klein answered, so the chat can draw it, and a
   * finished turn carries what it showed and the images it looked at.
   * `cwd`: the chat's folder, when its files are on this computer.
   */
  async *follow(events: AsyncIterable<AgentEvent>, chatId: string, cwd?: string): AsyncGenerator<AgentEvent> {
    const calls = new Map<string, { tool: string | undefined; image: string | undefined; input: unknown; output: string }>();
    /** By call, in the order called, even when a later one finishes first. */
    const shown = new Map<string, Found>();
    /** By file: an image read again after a change is the newer one. */
    const seen = new Map<string, Found>();
    /** Files shown under the reply, which needn't be there twice. */
    const sources = new Set<string>();
    const drop = (path: string) => {
      const old = seen.get(path);
      seen.delete(path);
      void old?.then((media) => media && this.#remove(media.id));
    };
    try {
      for await (const event of events) {
        if (event.type === "tool.started") {
          const { id, name, kind, input } = event.tool;
          const tool = vizToolOf(name);
          const path = cwd !== undefined && kind === "file_read" ? imageInputPath(input) : undefined;
          if (tool !== undefined || path !== undefined) {
            calls.set(id, { tool, image: path !== undefined ? resolve(cwd!, path) : undefined, input, output: "" });
          }
          if (tool !== undefined) shown.set(id, Promise.resolve(undefined));
        } else if (event.type === "tool.output") {
          const call = calls.get(event.toolId);
          if (call?.tool !== undefined) call.output += event.chunk;
        } else if (event.type === "tool.completed") {
          const call = calls.get(event.toolId);
          calls.delete(event.toolId);
          if (call !== undefined && event.outcome === "success") {
            if (call.image !== undefined && !sources.has(call.image)) {
              // Copied now: the next screenshot often overwrites this one.
              const next = this.#look(call.image, chatId);
              const before = seen.get(call.image);
              seen.set(call.image, next.then((media) => {
                if (media === undefined) return before;
                void before?.then((old) => old && this.#remove(old.id));
                return media;
              }));
              if (seen.size > MAX_SEEN) drop(seen.keys().next().value!);
            } else if (call.tool !== undefined) {
              const text = hasVizResult(call.output) ? undefined : this.#options.takeShown(chatId, call.tool, call.input);
              shown.set(event.toolId, this.#describe(call.input, text ?? call.output));
              const source = vizArguments(call.input)["source"];
              if (cwd !== undefined && typeof source === "string") {
                const path = resolve(cwd, source);
                sources.add(path);
                drop(path);
              }
              if (text !== undefined) {
                const { type: _type, outcome: _outcome, result: _result, ...base } = event;
                yield { ...base, type: "tool.output", chunk: call.output ? `\n${text}` : text };
              }
            }
          }
        } else if (event.type === "turn.completed") {
          const media = unique(await Promise.all([...shown.values(), ...seen.values()]));
          if (seen.size > 0) this.#prune();
          shown.clear();
          seen.clear();
          sources.clear();
          if (media.length > 0) {
            yield { ...event, result: { ...event.result, media } };
            continue;
          }
        } else if (event.type === "turn.failed" && event.error.code !== "QUEUE_CANCELED") {
          shown.clear();
          sources.clear();
          for (const path of [...seen.keys()]) drop(path);
        }
        yield event;
      }
    } finally {
      for (const path of [...seen.keys()]) drop(path);
    }
  }

  /**
   * What the turns of a saved timeline showed and looked at, by turn, for
   * chats from before turns carried it. An image is only taken if its file
   * hasn't changed since the turn ended: a wrong picture is worse than none.
   */
  async restore(items: readonly unknown[], chatId: string, cwd: string): Promise<Map<string, ReplyMedia[]>> {
    const turns = new Map<string, { end: number; shown: Found[]; seen: Set<string>; sources: Set<string> }>();
    let turn: { end: number; shown: Found[]; seen: Set<string>; sources: Set<string> } | undefined;
    const visit = (rows: readonly unknown[], nested: boolean) => {
      for (const row of rows) {
        if (typeof row !== "object" || row === null) continue;
        const item = row as Record<string, unknown>;
        if (item["kind"] === "user" && !nested) {
          turn = undefined;
          if (typeof item["turnId"] === "string") {
            turn = { end: typeof item["turnEndedAt"] === "number" ? item["turnEndedAt"] : 0, shown: [], seen: new Set(), sources: new Set() };
            turns.set(item["turnId"], turn);
          }
        } else if (item["kind"] === "subagent" && Array.isArray(item["items"])) {
          visit(item["items"], true);
        } else if (turn && item["kind"] === "tool" && item["status"] === "success" && typeof item["name"] === "string") {
          const path = item["toolKind"] === "file_read" ? imageInputPath(item["input"]) : undefined;
          if (path !== undefined) {
            turn.seen.add(resolve(cwd, path));
          } else if (vizToolOf(item["name"]) !== undefined && typeof item["output"] === "string") {
            turn.shown.push(this.#describe(item["input"], item["output"]));
            const source = vizArguments(item["input"])["source"];
            if (typeof source === "string") turn.sources.add(resolve(cwd, source));
          }
        }
      }
    };
    visit(items, false);
    const found = new Map<string, ReplyMedia[]>();
    let copied = false;
    for (const [turnId, { end, shown, seen, sources }] of turns) {
      const images: (ReplyMedia | undefined)[] = [];
      for (const path of [...seen].filter((path) => !sources.has(path)).slice(-MAX_SEEN)) images.push(await this.#look(path, chatId, end));
      copied ||= images.some((image) => image !== undefined);
      const media = unique([...(await Promise.all(shown)), ...images]);
      if (media.length > 0) found.set(turnId, media);
    }
    if (copied) this.#prune();
    return found;
  }

  /** The file behind `id`. The caller has checked that a reply shows it. */
  async response(id: string): Promise<Response> {
    if (!isVizId(id)) return new Response(null, { status: 404 });
    const request = new Request(`klein-media://files/${id}`);
    for (const root of [this.#root, this.#seen]) {
      const media = await mediaResponse(root, request);
      if (media.status === 200) return media;
    }
    const html = await readFile(join(this.#root, `${id}.html`), "utf8").catch(() => undefined);
    if (html === undefined) return new Response(null, { status: 404 });
    return new Response(portablePage(html), {
      headers: { "content-type": "text/html; charset=utf-8", "x-content-type-options": "nosniff" },
    });
  }

  async #describe(input: unknown, output: string): Found {
    const shown = shownViz(input, output);
    if (shown === undefined) return undefined;
    const { id, title } = shown;
    if (shown.media === undefined) return { id, title, kind: "page", source: vizSnapshotUrl(id), caption: "" };
    const { kind, source, caption } = shown.media;
    const file = source.startsWith("klein-media:") ? await inspect(join(this.#root, `${id}.media`)) : undefined;
    return { id, title, kind, source, caption, ...file?.about };
  }

  /** Keeps a copy of an image as it is now; undefined when there is none to keep, or it changed after `until`. */
  async #look(path: string, chatId: string, until = Infinity): Found {
    const id = randomUUID();
    try {
      const file = await inspect(path);
      if (file === undefined || file.changed > until || file.about.bytes > MAX_TOOL_IMAGE_BYTES) return undefined;
      const mime = sniffImage(file.head);
      if (mime === undefined) return undefined;
      const title = basename(path);
      await mkdir(this.#seen, { recursive: true });
      // Costs no space where the file system can share it.
      await copyFile(path, join(this.#seen, `${id}.media`), constants.COPYFILE_FICLONE);
      await writeFile(join(this.#seen, `${id}.media.json`), JSON.stringify({ id, chatId, title, caption: "", kind: "image", mime, createdAt: Date.now() }));
      return { id, title, kind: "image", source: `klein-media://files/${id}`, caption: "", seen: true, ...file.about };
    } catch {
      void this.#remove(id);
      return undefined;
    }
  }

  async #remove(id: string): Promise<void> {
    await Promise.all([".media", ".media.json"].map((end) => rm(join(this.#seen, id + end), { force: true }).catch(() => undefined)));
  }

  #prune(): void {
    this.#pruning ??= this.pruned().catch(() => undefined).finally(() => { this.#pruning = undefined; });
  }

  /** Removes the oldest copies of looked-at images past the limit. */
  async pruned(): Promise<void> {
    const names = (await readdir(this.#seen)).filter((name) => name.endsWith(".media"));
    const files: { id: string; size: number; at: number }[] = [];
    for (const name of names) {
      const info = await stat(join(this.#seen, name)).catch(() => undefined);
      if (info) files.push({ id: name.slice(0, -".media".length), size: info.size, at: info.birthtimeMs || info.ctimeMs });
    }
    files.sort((a, b) => b.at - a.at);
    let total = 0;
    for (const { id, size } of files) {
      total += size;
      if (total > (this.#options.maxSeenBytes ?? MAX_SEEN_BYTES)) await this.#remove(id);
    }
  }
}

function unique(media: readonly (ReplyMedia | undefined)[]): ReplyMedia[] {
  return [...new Map(media.flatMap((item) => (item ? [[item.id, item] as const] : []))).values()];
}

async function inspect(path: string) {
  const handle = await open(path, "r").catch(() => undefined);
  if (handle === undefined) return undefined;
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size === 0) return undefined;
    const buffer = Buffer.alloc(Math.min(HEAD_BYTES, info.size));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const head = buffer.subarray(0, bytesRead);
    return { head, changed: info.mtimeMs, about: { bytes: info.size, ...(sniffImage(head) ? imageSize(head) : undefined) } };
  } finally {
    await handle.close();
  }
}
