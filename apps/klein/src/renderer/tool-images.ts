import type { ToolImage } from "../shared/ipc.js";
import type { TimelineItem } from "./timeline.js";
import type { TimelineRow, ToolItem } from "./workgroups.js";
import { imageInputPath } from "../shared/image-reads.js";

/** A tool-read image as its row shows it: a small copy inline, a larger one for the viewer. */
export interface ToolImageView {
  thumb: string;
  full: string;
  width: number;
  height: number;
}

export type ToolImageLoader = (path: string) => Promise<ToolImage | null>;

/** The image file a finished read looked at, if that's what it read. */
export function imageReadPath(item: ToolItem): string | undefined {
  if (item.toolKind !== "file_read" || item.status !== "success") return undefined;
  return imageInputPath(item.input);
}

/** An image a turn looked at, for the board under its reply: the path, and the row whose snapshot shows it. */
export interface BoardImage {
  id: string;
  path: string;
}

/**
 * Every image a turn's work read, subagents' included: one per path, in the
 * order first read, showing the last read of it.
 */
export function turnImages(rows: readonly TimelineRow[]): BoardImage[] {
  const latest = new Map<string, string>();
  const visit = (item: TimelineRow | TimelineItem) => {
    if (item.kind === "group") item.entries.forEach(visit);
    else if (item.kind === "subagent") item.items.forEach(visit);
    else if (item.kind === "tool") {
      const path = imageReadPath(item);
      if (path !== undefined) latest.set(path, item.id);
    }
  };
  rows.forEach(visit);
  return [...latest].map(([path, id]) => ({ id, path }));
}

/** Long side of the inline copy: twice what the row shows, for sharp HiDPI. */
const THUMB_EDGE = 480;
const FULL_EDGE = 2400;
/** A file up to this size and long side is its own full-size copy: encoding it again costs more than it saves. */
const RAW_BYTES = 1024 * 1024;
const RAW_EDGE = 4096;
/** Snapshots kept this session; the oldest go past it. */
const MAX_CACHED = 200;

/**
 * Snapshots by tool row, taken when the row first shows finished: an agent
 * that rewrites the file and reads it again sees each version in its own row.
 * After a restart a row shows the file as it is now.
 */
const cache = new Map<string, Promise<ToolImageView | null>>();

export function loadToolImage(rowId: string, path: string, load: ToolImageLoader): Promise<ToolImageView | null> {
  const cached = cache.get(rowId);
  if (cached !== undefined) return cached;
  const pending: Promise<ToolImageView | null> = load(path).then(
    (image) => (image === null ? null : snapshot(image).catch(() => null)),
    () => {
      // The chat's computer was out of reach: the row asks again when it's next shown.
      if (cache.get(rowId) === pending) cache.delete(rowId);
      return null;
    },
  );
  cache.set(rowId, pending);
  while (cache.size > MAX_CACHED) {
    const [oldest, view] = cache.entries().next().value as [string, Promise<ToolImageView | null>];
    cache.delete(oldest);
    void view.then((value) => {
      if (value === null) return;
      URL.revokeObjectURL(value.thumb);
      if (value.full !== value.thumb) URL.revokeObjectURL(value.full);
    });
  }
  return pending;
}

async function snapshot(image: ToolImage): Promise<ToolImageView | null> {
  const rawBlob = new Blob([image.bytes as Uint8Array<ArrayBuffer>], { type: image.mime });
  const bitmap = await createImageBitmap(rawBlob);
  try {
    const { width, height } = bitmap;
    if (width === 0 || height === 0) return null;
    const edge = Math.max(width, height);
    const keepRaw = rawBlob.size <= RAW_BYTES && edge <= RAW_EDGE;
    if (keepRaw && edge <= THUMB_EDGE) {
      const url = URL.createObjectURL(rawBlob);
      return { thumb: url, full: url, width, height };
    }
    const [thumb, full] = await Promise.all([scaled(bitmap, THUMB_EDGE), keepRaw ? rawBlob : scaled(bitmap, FULL_EDGE)]);
    return { thumb: URL.createObjectURL(thumb), full: URL.createObjectURL(full), width, height };
  } finally {
    bitmap.close();
  }
}

async function scaled(bitmap: ImageBitmap, edge: number): Promise<Blob> {
  const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
  const context = canvas.getContext("2d");
  if (context === null) throw new Error("No 2D canvas.");
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  // WebP keeps transparency at a fraction of PNG's size.
  return canvas.convertToBlob({ type: "image/webp", quality: 0.92 });
}
