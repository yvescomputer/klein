import { open } from "node:fs/promises";
import { extname, isAbsolute, resolve } from "node:path";
import { IMAGE_MIME_BY_EXTENSION } from "./attachments.js";
import type { ToolImage } from "../shared/ipc.js";

/** Past this an image a tool read isn't shown: a thumbnail isn't worth reading that much. */
export const MAX_TOOL_IMAGE_BYTES = 40 * 1024 * 1024;

/** The image type its first bytes say, whatever the name claims. */
export function sniffImage(head: Uint8Array): string | undefined {
  const starts = (...bytes: number[]) => bytes.every((byte, index) => head[index] === byte);
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
  if (starts(0x47, 0x49, 0x46, 0x38)) return "image/gif";
  const ascii = (from: number, to: number) => String.fromCharCode(...head.subarray(from, to));
  if (head.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  return undefined;
}

/**
 * An image file a tool call read (an agent looking at a screenshot, say), for
 * its row's thumbnail. `path` is taken relative to the chat's folder `dir`.
 * Null for anything that isn't a readable PNG, JPEG, GIF or WebP of sensible size.
 */
export async function readToolImage(dir: string, path: string): Promise<ToolImage | null> {
  if (typeof path !== "string" || path === "" || path.includes("\0")) return null;
  const file = isAbsolute(path) ? path : resolve(dir, path);
  if (IMAGE_MIME_BY_EXTENSION[extname(file).toLowerCase()] === undefined) return null;
  const handle = await open(file, "r").catch(() => undefined);
  if (handle === undefined) return null;
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size === 0 || info.size > MAX_TOOL_IMAGE_BYTES) return null;
    const bytes = new Uint8Array(info.size);
    const { bytesRead } = await handle.read(bytes, 0, info.size, 0);
    const mime = sniffImage(bytes.subarray(0, Math.min(bytesRead, 16)));
    return mime === undefined ? null : { bytes: bytes.subarray(0, bytesRead), mime };
  } catch {
    return null;
  } finally {
    await handle.close();
  }
}
