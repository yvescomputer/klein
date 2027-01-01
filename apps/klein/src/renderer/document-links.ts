import { isHtmlPath } from "../shared/visualizations.js";

/**
 * The document pane's plumbing that isn't drawing: which links are PDFs and
 * which page they name, asking the app to open one from anywhere in the
 * renderer, the page each file was left on, find-in-document matching, and
 * what "Ask about this" puts in the composer.
 */

/** A document to show. For PDFs, `page` is 1-based. */
export interface DocumentRequest {
  /** Absolute, `~/`, or relative to the active chat's folder. */
  path: string;
  page?: number;
}

/**
 * A file link as linkTarget (markdown.ts) gives it, for HTML or a PDF:
 * `slides.pdf`, `slides.pdf#page=14`, or `slides.pdf:14` as agents write a
 * line. Null for anything else, which opens as files always have.
 */
export function documentLink(link: string): DocumentRequest | null {
  if (isHtmlPath(link.trim())) return { path: link.trim() };
  const match = /^(.*\.pdf)(?:#page=(\d+)|:(\d+))?$/is.exec(link.trim());
  if (match === null || match[1] === undefined) return null;
  const page = Number(match[2] ?? match[3]);
  return Number.isInteger(page) && page >= 1 ? { path: match[1], page } : { path: match[1] };
}

/** A link with its `#page=N` taken off, for the actions that want the file itself (Copy path, Show in folder). */
export function withoutPage(link: string): string {
  return link.replace(/(\.pdf)#page=\d+$/i, "$1");
}

/** A file link in a reply from another computer, as a path from the folder its chat works in when it is in there. */
export function remotePath(link: string, folder: string | undefined): string {
  const windows = folder !== undefined && /^(?:[a-z]:[\\/]|\\\\)/i.test(folder);
  const slashed = (path: string) => (windows ? path.replaceAll("\\", "/") : path);
  const path = slashed(withoutPage(link).replace(/(.):\d+(?::\d+)?$/, "$1"));
  const root = folder === undefined ? undefined : `${slashed(folder).replace(/\/+$/, "")}/`;
  const inside = root !== undefined && (windows ? path.toLowerCase().startsWith(root.toLowerCase()) : path.startsWith(root));
  return (inside ? path.slice(root.length) : path).replace(/^(?:\.\/)+/, "");
}

/** Whether a file name or path is a PDF. */
export function isPdfPath(path: string): boolean {
  return /\.pdf$/i.test(path);
}

/** Dispatched on window: the app opens the pane with the PDF (see app.tsx). */
export const OPEN_DOCUMENT_EVENT = "klein:open-document";

export function openDocument(request: DocumentRequest): void {
  window.dispatchEvent(new CustomEvent<DocumentRequest>(OPEN_DOCUMENT_EVENT, { detail: request }));
}

/**
 * `@mentions` of PDFs in a sent prompt, as the composer writes them
 * (`@path` or `@"path with spaces"`), with where each sits in the text.
 */
export function pdfMentions(text: string): { start: number; end: number; path: string }[] {
  const found: { start: number; end: number; path: string }[] = [];
  for (const match of text.matchAll(/(^|\s)@(?:"([^"\n]+\.pdf)"|(\S+\.pdf))(?=$|[\s,.;:!?)])/gi)) {
    const path = match[2] ?? match[3];
    if (path === undefined || match.index === undefined) continue;
    const start = match.index + (match[1]?.length ?? 0);
    found.push({ start, end: start + 1 + (match[2] !== undefined ? path.length + 2 : path.length), path });
  }
  return found;
}

// ---- text some PDFs encode wrongly --------------------------------------------------------

/** Bytes 0x80–0xFF as Mac OS Roman reads them. */
const MAC_ROMAN =
  "ÄÅÇÉÑÖÜáàâäãåçéèêëíìîïñóòôöõúùûü†°¢£§•¶ß®©™´¨≠ÆØ∞±≤≥¥µ∂∑∏π∫ªºΩæø¿¡¬√ƒ≈∆«»… ÀÃÕŒœ–—“”‘’÷◊ÿŸ⁄€‹›ﬁﬂ‡·‚„‰ÂÊÁËÈÍÎÏÌÓÔÒÚÛÙıˆ˜¯˘˙˚¸˝˛ˇ";
/** A Latin-1 umlaut or ß read as Mac Roman, inside a word: "W‰hrend", "f¸r", "grˆsser", "‹berblick". */
const MISREAD_WORD = /[A-Za-z][‰¸ˆﬂƒ÷]|[‰¸ˆﬂ‹ƒ÷][a-z]/;

/**
 * Text from a PDF whose fonts say Mac Roman for bytes written as Latin-1
 * (slides exported from some versions of PowerPoint): pdf.js reads "Während"
 * as "W‰hrend", Poppler gets it right. When a string shows that pattern its
 * characters are mapped back one for one, so offsets into it still hold.
 */
export function repairText(text: string): string {
  if (!MISREAD_WORD.test(text)) return text;
  let repaired = "";
  for (const char of text) {
    const byte = MAC_ROMAN.indexOf(char);
    repaired += byte >= 0 ? String.fromCharCode(0x80 + byte) : char;
  }
  return repaired;
}

// ---- the page each file was left on ------------------------------------------------------

const MEMORY_KEY = "klein.documents";
/** Files remembered; the oldest go first past this. */
const MEMORY_LIMIT = 200;

export interface DocumentPlace {
  page: number;
  /** "fit" follows the pane's width; a number is a fixed zoom. */
  zoom: "fit" | number;
  at: number;
}

type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;

function readMemory(storage: Storage): Record<string, DocumentPlace> {
  try {
    const parsed: unknown = JSON.parse(storage.getItem(MEMORY_KEY) ?? "{}");
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, DocumentPlace>) : {};
  } catch {
    return {};
  }
}

/** Where `path` was left last time, if it was opened before. */
export function recallPlace(path: string, storage: Storage = localStorage): DocumentPlace | undefined {
  const place = readMemory(storage)[path];
  if (place === undefined || !Number.isInteger(place.page) || place.page < 1) return undefined;
  const zoom = place.zoom === "fit" || (typeof place.zoom === "number" && place.zoom >= ZOOM_MIN && place.zoom <= ZOOM_MAX) ? place.zoom : "fit";
  return { page: place.page, zoom, at: place.at };
}

export function rememberPlace(path: string, place: Omit<DocumentPlace, "at">, storage: Storage = localStorage, now = Date.now()): void {
  const memory = readMemory(storage);
  memory[path] = { ...place, at: now };
  const kept = Object.entries(memory)
    .sort((a, b) => (b[1].at ?? 0) - (a[1].at ?? 0))
    .slice(0, MEMORY_LIMIT);
  try {
    storage.setItem(MEMORY_KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    // Storage full or off: the place is simply not remembered.
  }
}

// ---- the document each chat had open -----------------------------------------------------

const CHATS_KEY = "klein.documents.chats";

function readChats(storage: Storage): Record<string, { path: string; at: number }> {
  try {
    const parsed: unknown = JSON.parse(storage.getItem(CHATS_KEY) ?? "{}");
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, { path: string; at: number }>)
      : {};
  } catch {
    return {};
  }
}

/** The document a chat last had open in the pane, as an absolute path. */
export function chatDocument(chat: string, storage: Storage = localStorage): string | undefined {
  const entry = readChats(storage)[chat];
  return typeof entry?.path === "string" && entry.path !== "" ? entry.path : undefined;
}

/** Records (or, with null, forgets) the document open in a chat, to reopen it after a restart. */
export function setChatDocument(chat: string, path: string | null, storage: Storage = localStorage, now = Date.now()): void {
  const chats = readChats(storage);
  if (path === null) delete chats[chat];
  else chats[chat] = { path, at: now };
  const kept = Object.entries(chats)
    .sort((a, b) => (b[1].at ?? 0) - (a[1].at ?? 0))
    .slice(0, MEMORY_LIMIT);
  try {
    storage.setItem(CHATS_KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    // Not remembered: the pane opens on its list instead.
  }
}

// ---- zoom ---------------------------------------------------------------------------------

export const ZOOM_MIN = 0.25;
export const ZOOM_MAX = 5;
const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];

/** The next zoom step in `direction` from `current`. */
export function stepZoom(current: number, direction: 1 | -1): number {
  if (direction > 0) return ZOOM_STEPS.find((step) => step > current + 0.001) ?? ZOOM_MAX;
  return [...ZOOM_STEPS].reverse().find((step) => step < current - 0.001) ?? ZOOM_MIN;
}

// ---- find in document ---------------------------------------------------------------------

/** A page's text as pdf.js lays it out: one string per text item. */
export interface PageText {
  items: string[];
  /** Whether each item ends its line, so words either side of a break don't run together. */
  eol: boolean[];
}

/** One hit: the page, and where it starts and ends as (item, offset) pairs. */
export interface DocumentMatch {
  page: number;
  start: { item: number; offset: number };
  end: { item: number; offset: number };
}

/**
 * Every place `query` occurs, page by page, case and spacing ignored (a
 * search for "gradient descent" finds it across a line break). Ends are
 * exclusive offsets, ready for a DOM Range over the text layer's spans.
 */
export function findMatches(pages: readonly (PageText | undefined)[], query: string, limit = 2000): DocumentMatch[] {
  const needle = query.trim().replace(/\s+/g, " ").toLowerCase();
  if (needle === "") return [];
  const matches: DocumentMatch[] = [];
  pages.forEach((text, index) => {
    if (text === undefined || matches.length >= limit) return;
    // The page as one string, spaces collapsed, with where each character came from.
    let flat = "";
    const origin: { item: number; offset: number }[] = [];
    let space = true;
    text.items.forEach((item, itemIndex) => {
      for (let offset = 0; offset < item.length; offset += 1) {
        const char = item[offset]!;
        if (/\s/.test(char)) {
          if (!space) {
            flat += " ";
            origin.push({ item: itemIndex, offset });
          }
          space = true;
        } else {
          flat += char.toLowerCase();
          origin.push({ item: itemIndex, offset });
          space = false;
        }
      }
      if (text.eol[itemIndex] === true && !space) {
        flat += " ";
        origin.push({ item: itemIndex, offset: item.length });
        space = true;
      }
    });
    let from = 0;
    for (;;) {
      const at = flat.indexOf(needle, from);
      if (at < 0 || matches.length >= limit) break;
      const first = origin[at]!;
      const last = origin[at + needle.length - 1]!;
      matches.push({ page: index + 1, start: first, end: { item: last.item, offset: last.offset + 1 } });
      from = at + needle.length;
    }
  });
  return matches;
}

// ---- asking about a passage or a region ---------------------------------------------------

/**
 * How the composer names the file: relative to the chat's folder when it is
 * inside it, otherwise the whole path, so the agent can open it either way.
 */
export function documentLabel(path: string, folder: string | undefined): string {
  if (folder !== undefined && folder !== "") {
    const base = folder.endsWith("/") ? folder : `${folder}/`;
    if (path.startsWith(base)) return path.slice(base.length);
  }
  return path;
}

/** Where a quote came from, as its last line: the agent reads it under the quote. */
export function sourceLine(label: string, page: number): string {
  return `— ${label}, page ${page}`;
}

/** A selection in the pane as the quote it becomes: the text, tidied, then its source. */
export function passageQuote(selected: string, label: string, page: number): string {
  const text = selected
    .replace(/­/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return `${text}\n${sourceLine(label, page)}`;
}

/** The quote that rides with a region's image, so the agent knows what it is looking at. */
export function regionQuote(label: string, page: number): string {
  return `[The attached image: a region of ${label}, page ${page}]`;
}

/** A region's image file name: `slides-p14.png`. */
export function regionFileName(name: string, page: number): string {
  const stem = name.replace(/\.pdf$/i, "").replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^-+|-+$/g, "") || "document";
  return `${stem}-p${page}.png`;
}

/** A dragged box, in page units (fractions of the page's width and height). */
export interface Region {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The box between two points on a page, both as fractions, clamped to the page. */
export function regionBetween(a: { x: number; y: number }, b: { x: number; y: number }): Region {
  const clamp = (value: number) => Math.min(1, Math.max(0, value));
  const [x1, x2] = [clamp(Math.min(a.x, b.x)), clamp(Math.max(a.x, b.x))];
  const [y1, y2] = [clamp(Math.min(a.y, b.y)), clamp(Math.max(a.y, b.y))];
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}
