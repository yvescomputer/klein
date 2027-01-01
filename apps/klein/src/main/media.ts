import { randomUUID } from "node:crypto";
import { copyFile, mkdir, open, readFile, stat, writeFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { extname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { protocol } from "electron";
import { isVizId } from "../shared/visualizations.js";
import { sniffImage } from "./tool-images.js";

export const MEDIA_SCHEME_PRIVILEGES = { scheme: "klein-media", privileges: { standard: true, secure: true, stream: true } } as const;
export const MAX_MEDIA_BYTES = 512 * 1024 * 1024;
const TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm", ".ogv": "video/ogg" };

/** Whether the chat can show a file of this type. */
export function isMediaType(mime: string): boolean {
  return Object.values(TYPES).includes(mime);
}

export async function showMedia(root: string, chatId: string, cwd: string | undefined, args: Record<string, unknown>): Promise<string> {
  const source = typeof args["source"] === "string" ? args["source"].trim() : "";
  if (!source || source.includes("\0")) throw new Error("source is required.");
  const kind = args["kind"];
  if (kind !== undefined && kind !== "image" && kind !== "video") throw new Error("kind must be image or video.");
  const title = typeof args["title"] === "string" ? args["title"].trim().slice(0, 120) : "Media";
  const caption = typeof args["caption"] === "string" ? args["caption"].slice(0, 2000) : "";
  let mime: string | undefined;
  let path: string | undefined;
  let bytes: Buffer | undefined;
  let remote: string | undefined;
  if (/^https?:/i.test(source)) {
    const url = new URL(source);
    if (url.username || url.password) throw new Error("Media URLs cannot contain credentials.");
    remote = url.href;
    mime = TYPES[extname(url.pathname).toLowerCase()];
    if (!mime && !kind) throw new Error("Give kind for a media URL without a recognized extension.");
  } else if (source.startsWith("data:")) {
    const match = /^data:([^;,]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(source);
    if (!match || !Object.values(TYPES).includes(match[1]!)) throw new Error("Use a supported base64 image or video data URL.");
    if (match[2]!.length > MAX_MEDIA_BYTES * 4 / 3 + 4096) throw new Error("Media must be under 512 MB.");
    bytes = Buffer.from(match[2]!, "base64");
    mime = match[1];
  } else {
    if (/^[a-z][a-z0-9+.-]*:/i.test(source) && !/^[a-z]:[\\/]/i.test(source) && !source.startsWith("file:")) throw new Error("Unsupported media source scheme.");
    path = source.startsWith("file:") ? fileURLToPath(source) : isAbsolute(source) ? source : cwd ? resolve(cwd, source) : undefined;
    if (!path) throw new Error("Use an absolute path when the chat folder is unavailable.");
    const info = await stat(path);
    if (!info.isFile() || info.size === 0 || info.size > MAX_MEDIA_BYTES) throw new Error("Use a nonempty media file under 512 MB.");
    mime = TYPES[extname(path).toLowerCase()];
    if (!mime) throw new Error("Unsupported media file type.");
  }
  if (!remote) {
    const head = bytes ? bytes.subarray(0, 32) : await (async () => {
      const handle = await open(path!, "r");
      try { const buffer = Buffer.alloc(32); const { bytesRead } = await handle.read(buffer); return buffer.subarray(0, bytesRead); }
      finally { await handle.close(); }
    })();
    const detected = sniffImage(head);
    if (mime?.startsWith("image/")) {
      if (!detected) throw new Error("The source is not a supported image.");
      mime = detected;
    } else {
      const ascii = head.toString("latin1");
      if (!(ascii.slice(4, 8) === "ftyp" || ascii.startsWith("OggS") || head.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])))) throw new Error("The source is not a supported video container.");
    }
  }
  const inferred = mime?.startsWith("image/") ? "image" : mime?.startsWith("video/") ? "video" : kind;
  if (kind && inferred !== kind) throw new Error("kind does not match the source media type.");
  const id = randomUUID();
  const record = { id, chatId, title, caption, kind: inferred, mime, remote, createdAt: Date.now() };
  await mkdir(root, { recursive: true });
  if (bytes) await writeFile(join(root, `${id}.media`), bytes);
  else if (path) await copyFile(path, join(root, `${id}.media`));
  await writeFile(join(root, `${id}.media.json`), JSON.stringify(record));
  return `Shown to the user under your reply.\nklein-media: ${JSON.stringify({ id, title, caption, kind: inferred, source: remote ?? `klein-media://files/${id}` })}`;
}

/** Single byte ranges, including suffix ranges, for native video seeking. */
export function mediaRange(value: string | null, size: number): { start: number; end: number } | null | false {
  if (value === null) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!match || (!match[1] && !match[2])) return false;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  return Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && start <= end && start < size ? { start, end } : false;
}

export async function mediaResponse(root: string, request: Request): Promise<Response> {
  const url = new URL(request.url);
  const id = url.pathname.slice(1);
  if (url.protocol !== "klein-media:" || url.hostname !== "files" || !isVizId(id) || url.search || !["GET", "HEAD"].includes(request.method)) return new Response(null, { status: 404 });
  try {
    const record = JSON.parse(await readFile(join(root, `${id}.media.json`), "utf8")) as { mime: string };
    if (!isMediaType(record.mime)) return new Response(null, { status: 404 });
    const path = join(root, `${id}.media`);
    const { size } = await stat(path);
    const range = mediaRange(request.headers.get("range"), size);
    if (range === false) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
    const { start, end } = range ?? { start: 0, end: size - 1 };
    const headers: Record<string, string> = { "content-type": record.mime, "content-length": String(end - start + 1), "accept-ranges": "bytes", "x-content-type-options": "nosniff" };
    if (range) headers["content-range"] = `bytes ${start}-${end}/${size}`;
    const body = request.method === "HEAD" ? null : Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream<Uint8Array>;
    return new Response(body, { status: range ? 206 : 200, headers });
  } catch { return new Response(null, { status: 404 }); }
}

export function handleMediaProtocol(root: string): void {
  protocol.handle("klein-media", async (request) => {
    const own = await mediaResponse(root, request);
    // Not this computer's: what a chat on a paired one showed, once it was fetched.
    return own.status === 404 ? mediaResponse(join(root, "remote"), request) : own;
  });
}
