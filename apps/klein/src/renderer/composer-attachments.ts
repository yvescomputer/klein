import {
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS_PER_TURN,
  MAX_ATTACHMENTS_TOTAL_BYTES,
} from "../shared/ipc.js";
import type { Attachment, AttachmentOwner, DroppedFolder } from "../shared/ipc.js";
import type { Mention } from "../shared/references.js";
import { fileUriPaths } from "../shared/file-uris.js";

/** A line above the prompt: something failed, needs fixing, or is just so you know. */
export interface ComposerNotice {
  message: string;
  tone: "error" | "warning" | "note";
}

export function alreadyAttached(count: number): ComposerNotice {
  const message = count === 1 ? "That file is already attached." : "Those files are already attached.";
  return { message, tone: "note" };
}

export interface StageFilesResult {
  attachments: Attachment[];
  notice?: ComposerNotice;
}

/** Stage renderer-owned File bytes sequentially so memory stays within one-file overhead. */
export async function stageFiles(
  owner: AttachmentOwner,
  files: readonly File[],
  existing: readonly Attachment[],
  maxBytes = MAX_ATTACHMENT_BYTES,
): Promise<StageFilesResult> {
  // Caught before staging, so a full draft says so rather than that it's full.
  const fresh = files.filter((file) => !looksAttached(file, existing));
  if (files.length > 0 && fresh.length === 0) return { attachments: [], notice: alreadyAttached(files.length) };
  const validation = validateFiles(fresh, existing, maxBytes);
  if (validation !== undefined) return { attachments: [], notice: { message: validation, tone: "error" } };

  const attachments: Attachment[] = [];
  for (const [index, file] of fresh.entries()) {
    let data: ArrayBuffer;
    try {
      data = await file.arrayBuffer();
    } catch {
      // Chromium's own words blame permissions, which is rarely why.
      return { attachments, notice: { message: `Couldn't read ${file.name || "that file"}.`, tone: "error" } };
    }
    try {
      const attachment = await window.klein.stageAttachment(owner, {
        name: file.name || clipboardImageName(file.type, index),
        mimeType: file.type,
        data,
      });
      attachments.push(attachment);
    } catch (error) {
      return { attachments, notice: { message: errorText(error), tone: "error" } };
    }
  }
  return { attachments };
}

export function validateDraftAttachments(
  existing: readonly Attachment[],
  incoming: readonly Attachment[],
): string | undefined {
  if (existing.length + incoming.length > MAX_ATTACHMENTS_PER_TURN) {
    return `Attach at most ${MAX_ATTACHMENTS_PER_TURN} files per turn.`;
  }
  const total = [...existing, ...incoming].reduce((sum, attachment) => sum + attachment.size, 0);
  if (total > MAX_ATTACHMENTS_TOTAL_BYTES) {
    return `Attachments can total at most ${formatBytes(MAX_ATTACHMENTS_TOTAL_BYTES)}.`;
  }
  return undefined;
}

/** Just enough of a drop's DataTransfer. */
type Dropped = { items: ArrayLike<Pick<DataTransferItem, "kind" | "getAsFile" | "webkitGetAsEntry">> };

/**
 * A drop's files, with any folders apart: a folder has no bytes to attach.
 * Read while the drop event runs; its items are gone after.
 */
export function droppedFiles(transfer: Dropped): { files: File[]; folders: File[] } {
  const files: File[] = [];
  const folders: File[] = [];
  for (const item of Array.from(transfer.items)) {
    if (item.kind !== "file") continue;
    const file = item.getAsFile();
    if (file !== null) (item.webkitGetAsEntry()?.isDirectory === true ? folders : files).push(file);
  }
  return { files, folders };
}

/**
 * A dropped folder in the text of a message: the mention `@` makes of one in
 * the chat's folder, or the full path of one elsewhere. That is always quoted,
 * as a message that starts with a bare "/" reads as a command.
 */
export function folderText({ path, inside }: DroppedFolder): { text: string; mention?: Mention } {
  if (!inside) return { text: `"${path}"` };
  const label = /\s/.test(path) ? `"${path}"` : path;
  return { text: `@${label}`, mention: { mention: "file", label, path, directory: true } };
}

/** Why folders dropped on a chat that runs on another machine aren't in its message. */
export function foldersElsewhere(folders: readonly { name: string }[]): ComposerNotice {
  const message = folders.length === 1
    ? `${folders[0]!.name} is a folder on this computer, and this chat runs on another machine. Drop its files instead.`
    : "Those folders are on this computer, and this chat runs on another machine. Drop their files instead.";
  return { message, tone: "note" };
}

/** What a paste into the composer should do. */
export type PasteIntent =
  | { kind: "text" }
  | { kind: "files"; files: File[] }
  /** A file manager copy whose bytes Chromium didn't hand over: import them from disk. */
  | { kind: "paths"; paths: string[] };

type Clipboard = Pick<DataTransfer, "files" | "items" | "getData">;

const PASTE_TEXT: PasteIntent = { kind: "text" };

export function pasteIntent(clipboard: Clipboard | null): PasteIntent {
  if (!clipboard) return PASTE_TEXT;
  const files = Array.from(clipboard.files);
  // Only a file manager puts anything but pictures here.
  if (files.some((file) => !file.type.startsWith("image/"))) return { kind: "files", files };
  const paths = fileUriPaths(clipboard.getData("text/uri-list"));
  if (paths.length > 0) return files.length > 0 ? { kind: "files", files } : { kind: "paths", paths };

  const images = files.length > 0
    ? files
    : Array.from(clipboard.items)
      .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
      .map((item) => item.getAsFile())
      .filter((file): file is File => file !== null);
  if (images.length === 0) return PASTE_TEXT;
  // Spreadsheets, office apps and web pages put a picture of the selection
  // next to its text, and the text is what was meant. A browser's "Copy
  // image" adds at most the image's address.
  const text = clipboard.getData("text/plain").trim();
  if (text && !/^https?:\/\/\S+$/.test(text)) return PASTE_TEXT;
  return { kind: "files", files: images };
}

/** The same file staged twice: same bytes, or, for drafts staged before digests, the same copy. */
export function sameAttachment(a: Attachment, b: Attachment): boolean {
  return a.digest !== undefined && b.digest !== undefined ? a.digest === b.digest : a.path === b.path;
}

/** Splits newly staged files into those to keep and copies of what is already attached. */
export function partitionDuplicates(
  existing: readonly Attachment[],
  incoming: readonly Attachment[],
): { fresh: Attachment[]; duplicates: Attachment[] } {
  const fresh: Attachment[] = [];
  const duplicates: Attachment[] = [];
  for (const attachment of incoming) {
    const seen = [...existing, ...fresh].some((other) => sameAttachment(other, attachment));
    (seen ? duplicates : fresh).push(attachment);
  }
  return { fresh, duplicates };
}

/** Newly staged files: those to add, those to throw away, and what to say about it. */
export function planAdoption(
  existing: readonly Attachment[],
  incoming: readonly Attachment[],
): { keep: Attachment[]; discard: Attachment[]; notice?: ComposerNotice } {
  // A cancelled dialog brings nothing, and nothing needs saying.
  if (incoming.length === 0) return { keep: [], discard: [] };
  const { fresh, duplicates } = partitionDuplicates(existing, incoming);
  if (fresh.length === 0) return { keep: [], discard: duplicates, notice: alreadyAttached(incoming.length) };
  const error = validateDraftAttachments(existing, fresh);
  if (error !== undefined) return { keep: [], discard: [...incoming], notice: { message: error, tone: "error" } };
  return { keep: fresh, discard: duplicates };
}

/** A cheap guess before staging: same name and size as something attached. */
export function looksAttached(file: File, existing: readonly Attachment[]): boolean {
  return existing.some((attachment) => attachment.name === file.name && attachment.size === file.size);
}

/** IPC errors arrive as "Error invoking remote method 'x': Error: <message>". */
export function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, "");
}

function validateFiles(
  files: readonly File[],
  existing: readonly Attachment[],
  maxBytes = MAX_ATTACHMENT_BYTES,
): string | undefined {
  if (files.length === 0) return "No files were provided.";
  if (existing.length + files.length > MAX_ATTACHMENTS_PER_TURN) {
    return `Attach at most ${MAX_ATTACHMENTS_PER_TURN} files per turn.`;
  }
  const limit = Math.min(MAX_ATTACHMENT_BYTES, maxBytes);
  for (const file of files) {
    if (file.size <= 0) return `${file.name || "That file"} is empty.`;
    if (file.size > limit) {
      return `${file.name || "That file"} is larger than ${formatBytes(limit)}.`;
    }
  }
  const total = existing.reduce((sum, attachment) => sum + attachment.size, 0)
    + files.reduce((sum, file) => sum + file.size, 0);
  if (total > MAX_ATTACHMENTS_TOTAL_BYTES) {
    return `Attachments can total at most ${formatBytes(MAX_ATTACHMENTS_TOTAL_BYTES)}.`;
  }
  return undefined;
}

function clipboardImageName(mimeType: string, index: number): string {
  const extension = mimeType === "image/jpeg"
    ? "jpg"
    : mimeType === "image/gif"
      ? "gif"
      : mimeType === "image/webp"
        ? "webp"
        : "png";
  // The name shows on the chip, the message and, for an image-only prompt, the chat's title.
  return `Pasted image${index > 0 ? ` ${index + 1}` : ""}.${extension}`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${Math.round((bytes / (1024 * 1024)) * 10) / 10} MB`;
}
