import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, mkdir, readdir, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { basename, extname, join, resolve, sep } from "node:path";
import { attachmentUrl } from "./attachment-protocol.js";
import { fileUriPaths } from "../shared/file-uris.js";
import {
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS_PER_TURN,
  MAX_ATTACHMENTS_TOTAL_BYTES,
} from "../shared/ipc.js";
import type {
  Attachment,
  AttachmentKind,
  AttachmentUpload,
  PromptInput,
} from "../shared/ipc.js";

export const IMAGE_MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  ".gif": "image/gif",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
};

const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  ...IMAGE_MIME_BY_EXTENSION,
  ".csv": "text/csv",
  ".json": "application/json",
  ".md": "text/markdown",
  ".pdf": "application/pdf",
  ".svg": "image/svg+xml",
  ".txt": "text/plain",
  ".yaml": "application/yaml",
  ".yml": "application/yaml",
};

const EXTENSION_BY_IMAGE_MIME: Readonly<Record<string, string>> = {
  "image/gif": ".gif",
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
};

const MAX_STAGED_BYTES_GLOBAL = 200 * 1024 * 1024;
const MAX_STAGED_FILES_GLOBAL = 32;

interface StagedFile {
  path: string;
  size: number;
}

/** Where file managers put copied files: freedesktop, then GNOME and macOS, which Electron reads raw. */
const CLIPBOARD_FILE_TYPES = [
  "text/uri-list",
  ...["x-special/gnome-copied-files", "public.file-url"].map((format) => `electron application/osclipboard;format="${format}"`),
];

/** Just enough of Electron's ClipboardItem. */
interface ClipboardEntry {
  readonly types: readonly string[];
  getType(type: string): Promise<unknown>;
}

/** The files a file manager has on the clipboard, from `clipboard.read()`. */
export async function clipboardFilePaths(items: readonly ClipboardEntry[]): Promise<Set<string>> {
  const paths = new Set<string>();
  for (const item of items) {
    for (const type of item.types.filter((entry) => CLIPBOARD_FILE_TYPES.includes(entry))) {
      const data = await item.getType(type);
      if (data instanceof Blob) for (const path of fileUriPaths(await data.text())) paths.add(path);
    }
  }
  return paths;
}

/** Owns durable attachment files beneath Electron's userData directory. */
export class AttachmentStore {
  readonly #root: string;
  readonly #staged = new Map<string, Map<string, number>>();
  readonly #deletedChats = new Set<string>();
  #stagedBytes = 0;
  #stagedFiles = 0;

  constructor(userDataDir: string) {
    this.#root = resolve(userDataDir, "attachments");
  }

  /** `names` keeps what each file was called when the paths are Klein's own copies. */
  async importPaths(chatId: string, paths: readonly string[], names?: readonly string[]): Promise<Attachment[]> {
    if (paths.length > MAX_ATTACHMENTS_PER_TURN) {
      throw new Error(`Choose at most ${MAX_ATTACHMENTS_PER_TURN} attachments at once.`);
    }

    const sources = await Promise.all(paths.map(async (path) => ({ path, info: await stat(path) })));
    let total = 0;
    for (const source of sources) {
      if (!source.info.isFile()) throw new Error(`${basename(source.path)} is not a file.`);
      assertFileSize(source.info.size, basename(source.path));
      total += source.info.size;
    }
    assertTotalSize(total);

    const directory = this.#chatDirectory(chatId);
    const nameOf = (index: number, path: string) => displayName(names?.[index] ?? path);
    const pending = sources.map(({ path, info }, index): StagedFile => {
      const name = nameOf(index, path);
      const destination = join(directory, `${randomUUID()}${safeExtension(name)}`);
      return { path: destination, size: info.size };
    });
    this.#reserve(chatId, pending);
    const imported: Attachment[] = [];
    try {
      await mkdir(directory, { recursive: true });
      const results = await Promise.all(
        sources.map(async (source, index) => {
          const staged = pending[index];
          if (!staged) return undefined;
          await copyFile(source.path, staged.path);
          return attachmentFor(
            this.#root,
            staged.path,
            nameOf(index, source.path),
            source.info.size,
            undefined,
            await digestFile(staged.path),
          );
        }),
      );
      for (const item of results) if (item) imported.push(item);
      if (!pending.every((file) => this.#staged.get(chatId)?.has(resolve(file.path)))) {
        await this.#discardPaths(chatId, pending.map((file) => file.path));
        throw new Error("This chat was deleted while attachments were being copied.");
      }
      return imported;
    } catch (error) {
      // A failed cleanup mustn't hide why the import failed.
      await this.#discardPaths(chatId, pending.map((file) => file.path)).catch(() => undefined);
      throw error;
    }
  }

  async importUpload(chatId: string, value: unknown): Promise<Attachment> {
    const upload = parseUpload(value);
    assertFileSize(upload.data.byteLength, upload.name);
    const directory = this.#chatDirectory(chatId);
    const extension = safeExtension(upload.name) || extensionForMime(upload.mimeType);
    const destination = join(directory, `${randomUUID()}${extension}`);
    this.#reserve(chatId, [{ path: destination, size: upload.data.byteLength }]);
    try {
      await mkdir(directory, { recursive: true });
      await writeFile(destination, Buffer.from(upload.data));
      if (!this.#staged.get(chatId)?.has(resolve(destination))) {
        await this.#discardPaths(chatId, [destination]);
        throw new Error("This chat was deleted while the attachment was being copied.");
      }
      return attachmentFor(
        this.#root,
        destination,
        displayName(upload.name),
        upload.data.byteLength,
        upload.mimeType,
        createHash("sha256").update(Buffer.from(upload.data)).digest("hex"),
      );
    } catch (error) {
      await this.#discardPaths(chatId, [destination]).catch(() => undefined);
      throw error;
    }
  }

  async validatePrompt(chatId: string, value: unknown): Promise<PromptInput> {
    if (!isRecord(value) || typeof value["text"] !== "string") {
      throw new TypeError("Prompt input must contain text and attachments.");
    }
    const rawAttachments = value["attachments"];
    if (!Array.isArray(rawAttachments)) throw new TypeError("Prompt attachments must be an array.");
    if (rawAttachments.length > MAX_ATTACHMENTS_PER_TURN) {
      throw new Error(`Attach at most ${MAX_ATTACHMENTS_PER_TURN} files per turn.`);
    }

    const directory = resolve(this.#chatDirectory(chatId));
    const prefix = `${directory}${sep}`;
    const seen = new Set<string>();
    const attachments: Attachment[] = [];
    let total = 0;

    const candidates = rawAttachments.map((item) => {
      const candidate = parseAttachment(item);
      const path = resolve(candidate.path);
      if (!path.startsWith(prefix) || seen.has(path)) {
        throw new Error("An attachment is not owned by this chat.");
      }
      seen.add(path);
      return { candidate, path };
    });
    const stats = await Promise.all(candidates.map(({ path }) => stat(path)));
    for (let i = 0; i < candidates.length; i += 1) {
      const { candidate, path } = candidates[i]!;
      const info = stats[i]!;
      if (!info.isFile()) throw new Error(`${candidate.name} is no longer available.`);
      assertFileSize(info.size, candidate.name);
      total += info.size;
      attachments.push(attachmentFor(this.#root, path, candidate.name, info.size, candidate.mimeType));
    }

    assertTotalSize(total);
    const text = value["text"].trim();
    if (!text && attachments.length === 0) throw new Error("Write a message or attach a file.");
    return { text, attachments };
  }

  /**
   * Transcripts saved before previews moved off file: carry stale URLs;
   * re-derive every preview from its path on the way to the renderer.
   */
  withPreviewUrls<T extends { attachments?: Attachment[] }>(message: T): T {
    if (!message.attachments) return message;
    return {
      ...message,
      attachments: message.attachments.map((attachment) => ({
        ...attachment,
        previewUrl: attachmentUrl(this.#root, attachment.path),
      })),
    };
  }

  /** The prompt was accepted; these files now belong to persisted transcript history. */
  commit(chatId: string, prompt: PromptInput): void {
    this.#release(chatId, prompt.attachments.map((attachment) => attachment.path));
  }

  /**
   * Copy files another chat sent (a prompt being edited in a fork) into this
   * chat, staged for its composer. Only Klein's own attachment files qualify.
   */
  async copyFrom(chatId: string, values: readonly unknown[]): Promise<Attachment[]> {
    const sources = values.map(parseAttachment);
    const prefix = `${this.#root}${sep}`;
    if (sources.some((source) => !resolve(source.path).startsWith(prefix))) {
      throw new Error("An attachment is not owned by Klein.");
    }
    return this.importPaths(chatId, sources.map((source) => source.path), sources.map((source) => source.name));
  }

  /**
   * A queued prompt taken back to edit: the files it committed when it was
   * queued are drafts of this chat again, so they can be sent or discarded.
   */
  reclaim(chatId: string, attachments: readonly Attachment[]): Attachment[] {
    this.#reserve(chatId, attachments.map((attachment) => ({ path: attachment.path, size: attachment.size })));
    return attachments.map((attachment) => ({ ...attachment, previewUrl: attachmentUrl(this.#root, attachment.path) }));
  }

  /**
   * Unsent files from before a restart, staged again for the draft that kept
   * them. Only Klein's own copies that are still there; the rest are left out.
   */
  async restore(owner: string, attachments: readonly Attachment[]): Promise<Attachment[]> {
    const kept: Attachment[] = [];
    for (const attachment of attachments) {
      const path = resolve(attachment.path);
      if (!path.startsWith(`${this.#root}${sep}`)) continue;
      const info = await stat(path).catch(() => undefined);
      if (!info?.isFile()) continue;
      try {
        kept.push(...this.reclaim(owner, [{ ...parseAttachment(attachment), path, size: info.size }]));
      } catch { /* Past a limit, or malformed: the message comes back without it. */ }
    }
    return kept;
  }

  /** A queued prompt cancelled before it ran: no transcript shows its files, so they go. */
  async discardUnsent(chatId: string, attachments: readonly Attachment[]): Promise<void> {
    const prefix = `${resolve(this.#chatDirectory(chatId))}${sep}`;
    for (const attachment of attachments) {
      if (resolve(attachment.path).startsWith(prefix)) await removePath(attachment.path);
    }
  }

  /**
   * A new chat's first prompt: move the files its draft staged into the chat
   * it started, still staged, and describe them where they now are.
   */
  async adopt(draftId: string, chatId: string, values: readonly unknown[]): Promise<Attachment[]> {
    const drafted = values.map((value) => parseAttachment(value));
    const staged = this.#staged.get(draftId);
    const directory = this.#chatDirectory(chatId);
    const moves = drafted.map((attachment) => {
      const from = resolve(attachment.path);
      const size = staged?.get(from);
      if (size === undefined) throw new Error("An attachment is not owned by this draft.");
      return { from, path: join(directory, basename(from)), size };
    });
    this.#release(draftId, moves.map((move) => move.from));
    try {
      this.#reserve(chatId, moves);
    } catch (error) {
      this.#reserve(draftId, moves.map((move) => ({ path: move.from, size: move.size })));
      throw error;
    }
    try {
      await mkdir(directory, { recursive: true });
      for (const move of moves) await rename(move.from, move.path);
    } catch (error) {
      for (const move of moves) await removePath(move.from).catch(() => undefined);
      await this.#discardPaths(chatId, moves.map((move) => move.path));
      throw error;
    }
    return drafted.map((attachment, index) => {
      const move = moves[index]!;
      return attachmentFor(this.#root, move.path, attachment.name, move.size, attachment.mimeType);
    });
  }

  /** Remove one abandoned draft file. Committed transcript files cannot be discarded here. */
  async discard(chatId: string, value: unknown): Promise<void> {
    const attachment = parseAttachment(value);
    if (!this.#staged.get(chatId)?.has(resolve(attachment.path))) return;
    await this.#discardPaths(chatId, [attachment.path]);
  }

  /**
   * Delete a chat's attachment data when the chat is explicitly deleted —
   * except files another chat's transcript still shows: a fork keeps
   * pointing at the images of the chat it was forked from.
   */
  async discardChat(chatId: string, retained: ReadonlySet<string> = new Set()): Promise<void> {
    this.#deletedChats.add(chatId);
    const paths = [...(this.#staged.get(chatId)?.keys() ?? [])];
    this.#release(chatId, paths);
    const directory = resolve(this.#chatDirectory(chatId));
    const kept = new Set([...retained].map((path) => resolve(path)));
    if (![...kept].some((path) => path.startsWith(`${directory}${sep}`))) {
      await removePath(directory);
      return;
    }
    for await (const path of filesUnder(directory)) {
      if (!kept.has(resolve(path))) await removePath(path);
    }
  }

  /** Crash recovery: anything not referenced by a persisted transcript (or active draft) is an abandoned draft. */
  async cleanupOrphans(committedPaths: ReadonlySet<string> | (() => ReadonlySet<string>)): Promise<void> {
    const isLiveStaged = (resolvedPath: string): boolean => {
      for (const staged of this.#staged.values()) {
        if (staged.has(resolvedPath)) return true;
      }
      return false;
    };
    const resolveAll = (paths: ReadonlySet<string>): Set<string> => {
      const out = new Set<string>();
      for (const path of paths) out.add(resolve(path));
      return out;
    };
    try {
      const committed = resolveAll(typeof committedPaths === "function" ? committedPaths() : committedPaths);
      const entries = await readdir(this.#root, { withFileTypes: true }).catch(() => []);
      const candidates: Array<{ path: string; resolved: string }> = [];
      const directories: string[] = [];
      const CONCURRENCY = 16;
      for (let i = 0; i < entries.length; i += CONCURRENCY) {
        await Promise.all(
          entries.slice(i, i + CONCURRENCY).map(async (entry) => {
            const full = join(this.#root, entry.name);
            if (!entry.isDirectory()) {
              const resolved = resolve(full);
              if (!committed.has(resolved) && !isLiveStaged(resolved)) candidates.push({ path: full, resolved });
              return;
            }
            directories.push(full);
            for await (const path of filesUnder(full)) {
              const resolved = resolve(path);
              if (!committed.has(resolved) && !isLiveStaged(resolved)) candidates.push({ path, resolved });
            }
          }),
        );
      }
      if (candidates.length > 0) {
        // Refresh committed paths once after the walk so files committed concurrently stay intact,
        // without re-querying SQLite once per orphan file.
        const latest = typeof committedPaths === "function" ? resolveAll(committedPaths()) : committed;
        for (let i = 0; i < candidates.length; i += CONCURRENCY) {
          await Promise.all(
            candidates.slice(i, i + CONCURRENCY).map(async ({ path, resolved }) => {
              if (latest.has(resolved) || isLiveStaged(resolved)) return;
              await removePath(path).catch(() => {
                console.warn("Could not delete an abandoned attachment.");
              });
            }),
          );
        }
      }
      for (let i = 0; i < directories.length; i += CONCURRENCY) {
        await Promise.all(directories.slice(i, i + CONCURRENCY).map((dir) => rmdir(dir).catch(() => undefined)));
      }
    } catch {
      console.warn("Could not finish attachment recovery cleanup.");
    }
  }

  #chatDirectory(chatId: string): string {
    if (!/^[a-zA-Z0-9-]+$/.test(chatId)) throw new Error("Invalid chat id.");
    return join(this.#root, chatId);
  }

  #reserve(chatId: string, files: readonly StagedFile[]): void {
    if (this.#deletedChats.has(chatId)) throw new Error("This chat was deleted.");
    const current = this.#staged.get(chatId) ?? new Map<string, number>();
    const incomingBytes = files.reduce((sum, file) => sum + file.size, 0);
    const currentBytes = [...current.values()].reduce((sum, size) => sum + size, 0);
    if (current.size + files.length > MAX_ATTACHMENTS_PER_TURN) {
      throw new Error(`Attach at most ${MAX_ATTACHMENTS_PER_TURN} files per turn.`);
    }
    if (currentBytes + incomingBytes > MAX_ATTACHMENTS_TOTAL_BYTES) {
      throw new Error(`Attachments can total at most ${formatBytes(MAX_ATTACHMENTS_TOTAL_BYTES)}.`);
    }
    if (
      this.#stagedFiles + files.length > MAX_STAGED_FILES_GLOBAL
      || this.#stagedBytes + incomingBytes > MAX_STAGED_BYTES_GLOBAL
    ) {
      throw new Error("Too many attachment drafts are open. Send or remove some files first.");
    }
    for (const file of files) current.set(resolve(file.path), file.size);
    this.#staged.set(chatId, current);
    this.#stagedFiles += files.length;
    this.#stagedBytes += incomingBytes;
  }

  #release(chatId: string, paths: readonly string[]): void {
    const current = this.#staged.get(chatId);
    if (!current) return;
    for (const path of paths) {
      const key = resolve(path);
      const size = current.get(key);
      if (size === undefined) continue;
      current.delete(key);
      this.#stagedFiles -= 1;
      this.#stagedBytes -= size;
    }
    if (current.size === 0) this.#staged.delete(chatId);
  }

  async #discardPaths(chatId: string, paths: readonly string[]): Promise<void> {
    for (const path of paths) {
      try {
        await removePath(path);
      } finally {
        // A file that couldn't be deleted still mustn't hold its reservation.
        this.#release(chatId, [path]);
      }
    }
  }
}

function attachmentFor(
  root: string,
  path: string,
  name: string,
  size: number,
  suppliedMimeType?: string,
  digest?: string,
): Attachment {
  const extension = extname(path).toLowerCase();
  const mimeType = MIME_BY_EXTENSION[extension]
    ?? (validMimeType(suppliedMimeType) ? suppliedMimeType : "application/octet-stream");
  const kind: AttachmentKind = IMAGE_MIME_BY_EXTENSION[extension] !== undefined ? "image" : "file";
  return {
    id: randomUUID(),
    name,
    path,
    previewUrl: attachmentUrl(root, path),
    kind,
    mimeType,
    size,
    ...(digest !== undefined ? { digest } : {}),
  };
}

async function digestFile(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

function parseUpload(value: unknown): AttachmentUpload {
  if (!isRecord(value)) throw new TypeError("Attachment upload must be an object.");
  const name = value["name"];
  const mimeType = value["mimeType"];
  const data = value["data"];
  if (typeof name !== "string" || !name.trim()) throw new TypeError("Attachment name is required.");
  if (typeof mimeType !== "string") throw new TypeError("Attachment MIME type must be a string.");
  if (!(data instanceof ArrayBuffer)) throw new TypeError("Attachment data must be an ArrayBuffer.");
  return { name: displayName(name), mimeType, data };
}

function parseAttachment(value: unknown): Attachment {
  if (!isRecord(value)) throw new TypeError("Attachment must be an object.");
  const { id, name, path, previewUrl, kind, mimeType, size } = value;
  if (
    typeof id !== "string"
    || typeof name !== "string"
    || typeof path !== "string"
    || typeof previewUrl !== "string"
    || (kind !== "file" && kind !== "image")
    || typeof mimeType !== "string"
    || typeof size !== "number"
  ) {
    throw new TypeError("Attachment metadata is malformed.");
  }
  return { id, name: displayName(name), path, previewUrl, kind, mimeType, size };
}

function assertFileSize(size: number, name: string): void {
  if (!Number.isSafeInteger(size) || size <= 0) throw new Error(`${name} is empty.`);
  if (size > MAX_ATTACHMENT_BYTES) {
    throw new Error(`${name} is larger than ${formatBytes(MAX_ATTACHMENT_BYTES)}.`);
  }
}

function assertTotalSize(size: number): void {
  if (size > MAX_ATTACHMENTS_TOTAL_BYTES) {
    throw new Error(`Attachments total more than ${formatBytes(MAX_ATTACHMENTS_TOTAL_BYTES)}.`);
  }
}

function safeExtension(name: string): string {
  const extension = extname(name).toLowerCase();
  return /^\.[a-z0-9]{1,10}$/.test(extension) ? extension : "";
}

function extensionForMime(mimeType: string): string {
  return EXTENSION_BY_IMAGE_MIME[mimeType.toLowerCase()] ?? "";
}

function displayName(path: string): string {
  const name = basename(path).replace(/[\u0000-\u001f]/g, "").trim();
  return (name || "attachment").slice(0, 180);
}

function validMimeType(value: string | undefined): value is string {
  return typeof value === "string" && /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(value);
}

function formatBytes(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

async function* filesUnder(directory: string): AsyncGenerator<string> {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (errorCode(error) === "ENOENT") return;
    throw error;
  }
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) yield* filesUnder(path);
    else if (entry.isFile()) yield path;
  }
}

/** These are Klein's own copies, so they're deleted outright, not sent to the desktop's Trash. */
async function removePath(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true });
}

function errorCode(error: unknown): string | undefined {
  return isRecord(error) && typeof error["code"] === "string" ? error["code"] : undefined;
}
