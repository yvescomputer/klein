// A file of the chat's folder, read for the side panel's file viewer: only
// what really lies inside the folder (links followed), a bounded amount of
// it, and text only; images go through readToolImage.
import { open, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { PanelFile } from "../shared/ipc.js";

/** How much of a file the viewer shows; past this it says the file is cut short. */
export const MAX_PANEL_FILE_BYTES = 768 * 1024;
const SNIFF_BYTES = 8 * 1024;

function inside(path: string, folder: string): boolean {
  const rel = relative(folder, path);
  return rel !== "" && !rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel);
}

export async function readPanelFile(dir: string, path: string): Promise<PanelFile> {
  if (typeof path !== "string" || path === "" || path.includes("\0") || isAbsolute(path)) {
    throw new Error("Only files inside the chat's folder open here.");
  }
  const root = await realpath(dir);
  const file = await realpath(resolve(dir, path)).catch(() => {
    throw new Error(`${path} doesn't exist any more.`);
  });
  if (!inside(file, root)) throw new Error("Only files inside the chat's folder open here.");
  const handle = await open(file, "r");
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error(`${path} isn't a file.`);
    const length = Math.min(info.size, MAX_PANEL_FILE_BYTES);
    const bytes = Buffer.alloc(length);
    const { bytesRead } = length === 0 ? { bytesRead: 0 } : await handle.read(bytes, 0, length, 0);
    const head = bytes.subarray(0, Math.min(bytesRead, SNIFF_BYTES));
    if (head.includes(0)) return { path, size: info.size, binary: true, truncated: false, text: "" };
    return {
      path,
      size: info.size,
      binary: false,
      truncated: info.size > bytesRead,
      text: bytes.subarray(0, bytesRead).toString("utf8"),
    };
  } finally {
    await handle.close();
  }
}
