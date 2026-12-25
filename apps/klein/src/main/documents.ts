import { open, realpath, stat } from "node:fs/promises";
import { basename, extname, isAbsolute, join, resolve } from "node:path";
import { htmlDocumentUrl, isHtmlPath } from "../shared/visualizations.js";
import type { DocumentFile, HtmlDocumentFile } from "../shared/ipc.js";

// Only verified PDF bytes cross IPC. Local HTML loads through the frame protocol instead.

/** Past this a PDF isn't opened: a scanned textbook is ~100 MB, and it all crosses IPC. */
export const MAX_DOCUMENT_BYTES = 256 * 1024 * 1024;

/** PDF readers find the header within the first 1024 bytes: some writers put junk before it. */
const HEADER_WINDOW = 1024;

export function isPdfName(path: string): boolean {
  return extname(path).toLowerCase() === ".pdf";
}

/** Whether these first bytes hold a `%PDF-` header. */
export function hasPdfHeader(head: Uint8Array): boolean {
  const limit = Math.min(head.length, HEADER_WINDOW) - 5;
  for (let at = 0; at <= limit; at += 1) {
    if (head[at] === 0x25 && head[at + 1] === 0x50 && head[at + 2] === 0x44 && head[at + 3] === 0x46 && head[at + 4] === 0x2d) {
      return true;
    }
  }
  return false;
}

/**
 * The file a document link names: `~/`, absolute, or relative to the chat's
 * folder `dir` (null when there's none to be relative to). Null for anything
 * that isn't a PDF or HTML file, or that would reach another computer.
 */
export function documentPath(dir: string | undefined, link: string, home: string): string | null {
  if (typeof link !== "string" || link === "" || link.includes("\0")) return null;
  // A `//host/share` path would reach out to that host before anything else.
  if (/^[\\/]{2}/.test(link)) return null;
  const expanded = link === "~" || link.startsWith("~/") ? join(home, link.slice(1)) : link;
  const file = isAbsolute(expanded) ? resolve(expanded) : dir !== undefined ? resolve(dir, expanded) : null;
  return file !== null && (isPdfName(file) || isHtmlPath(file)) ? file : null;
}

/** Room for embedded screenshots. Check again at the protocol boundary on each load. */
export const MAX_HTML_BYTES = 32 * 1024 * 1024;

export async function htmlDocument(file: string): Promise<HtmlDocumentFile> {
  const name = basename(file);
  const real = await realpath(file).catch(() => null);
  if (!real) throw new Error(`${name} couldn't be opened.`);
  if (!isHtmlPath(file) || !isHtmlPath(real)) throw new Error(`${name} doesn't point to an HTML file.`);
  const info = await stat(real);
  if (!info.isFile()) throw new Error(`${name} isn't a file.`);
  if (info.size === 0) throw new Error(`${name} is empty.`);
  if (info.size > MAX_HTML_BYTES) throw new Error(`${name} is too big to preview (over 32 MB).`);
  return { path: file, name, src: htmlDocumentUrl(file) };
}

/** The PDF at `file` (from documentPath), or an error that says why not in words. */
export async function readDocument(file: string): Promise<DocumentFile> {
  const name = basename(file);
  const handle = await open(file, "r").catch((error: NodeJS.ErrnoException) => {
    throw new Error(error.code === "ENOENT" ? `${name} isn't there any more.` : `${name} couldn't be opened.`);
  });
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error(`${name} isn't a file.`);
    if (info.size === 0) throw new Error(`${name} is empty.`);
    if (info.size > MAX_DOCUMENT_BYTES) throw new Error(`${name} is too big to open here (over 256 MB).`);
    const bytes = new Uint8Array(info.size);
    let read = 0;
    while (read < info.size) {
      const { bytesRead } = await handle.read(bytes, read, info.size - read, read);
      if (bytesRead === 0) break;
      read += bytesRead;
    }
    const data = bytes.subarray(0, read);
    if (!hasPdfHeader(data.subarray(0, HEADER_WINDOW))) throw new Error(`${name} isn't a PDF.`);
    return { path: file, name, bytes: data, modified: info.mtimeMs };
  } finally {
    await handle.close();
  }
}
