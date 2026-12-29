import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Attachment, SavedDraft, SavedDraftItem } from "../shared/ipc.js";
import { isMention, isReference } from "../shared/references.js";

const MAX_BYTES = 8 * 1024 * 1024;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDraft(value: unknown): value is SavedDraft {
  return record(value) && typeof value["draft"] === "string" && Array.isArray(value["context"]) && value["context"].every(isItem)
    && Array.isArray(value["stash"]) && value["stash"].every((message) => record(message)
      && typeof message["id"] === "string" && typeof message["text"] === "string" && typeof message["owner"] === "string"
      && Number.isFinite(message["createdAt"]) && Number.isFinite(message["start"]) && Number.isFinite(message["end"])
      && Array.isArray(message["context"]) && message["context"].every(isItem));
}

function isItem(value: unknown): boolean {
  if (!record(value) || typeof value["id"] !== "string") return false;
  if (value["kind"] === "attachment") {
    const file = value["attachment"];
    return record(file) && typeof file["path"] === "string" && typeof file["id"] === "string";
  }
  if (value["kind"] === "mention") return isReference(value["reference"]) && isMention(value["reference"]);
  if (value["kind"] === "thread-reference") return typeof value["thread"] === "string" && typeof value["title"] === "string";
  return value["kind"] === "message-reference" && typeof value["text"] === "string"
    && (value["label"] === undefined || isReference({ text: value["text"], label: value["label"] }));
}

function empty(draft: SavedDraft): boolean {
  return draft.draft === "" && draft.context.length === 0 && draft.stash.length === 0;
}

/**
 * Unsent messages and stashes, kept through a quit or a crash. One private
 * file, since they are few and small; the files attached to them stay in the
 * attachment store, which asks here before it clears any away.
 */
export class DraftStore {
  readonly #path: string;
  readonly #drafts = new Map<string, SavedDraft>();
  #writing: Promise<void> = Promise.resolve();
  #dirty = false;

  constructor(path: string) {
    this.#path = path;
  }

  async load(): Promise<void> {
    let text: string;
    try {
      text = await readFile(this.#path, "utf8");
    } catch {
      return;
    }
    try {
      const saved: unknown = JSON.parse(text);
      if (!record(saved)) return;
      for (const [key, draft] of Object.entries(saved)) if (isDraft(draft)) this.#drafts.set(key, draft);
    } catch {
      // Unreadable: set aside rather than overwritten by the next draft.
      await rename(this.#path, `${this.#path}.corrupt`).catch(() => undefined);
    }
  }

  snapshot(): Record<string, SavedDraft> {
    return Object.fromEntries(this.#drafts);
  }

  /** Paths of the files unsent messages hold. */
  *paths(): Iterable<string> {
    for (const draft of this.#drafts.values()) {
      for (const item of [...draft.context, ...draft.stash.flatMap((message) => message.context)]) {
        if (item.kind === "attachment") yield item.attachment.path;
      }
    }
  }

  set(key: unknown, value: unknown): Promise<void> {
    if (typeof key !== "string" || !/^[a-zA-Z0-9-]{1,200}$/.test(key)) throw new TypeError("Invalid draft owner.");
    if (value === null || (isDraft(value) && empty(value))) {
      if (!this.#drafts.delete(key)) return this.#writing.catch(() => undefined);
    } else {
      if (!isDraft(value)) throw new TypeError("That isn't a draft.");
      if (JSON.stringify(value).length > MAX_BYTES) throw new Error("This draft is too long to keep.");
      this.#drafts.set(key, value);
    }
    return this.#save();
  }

  /** Writes queued behind one another; a burst of changes is one write. */
  #save(): Promise<void> {
    if (this.#dirty) return this.#writing;
    this.#dirty = true;
    this.#writing = this.#writing.catch(() => undefined).then(async () => {
      this.#dirty = false;
      await mkdir(dirname(this.#path), { recursive: true });
      const next = `${this.#path}.tmp`;
      await writeFile(next, JSON.stringify(this.snapshot()), { mode: 0o600 });
      await rename(next, this.#path);
    });
    return this.#writing;
  }

  /** After a start: each draft's files staged again, and what's gone taken out of it. */
  async restoreFiles(restore: (owner: string, files: Attachment[]) => Promise<Attachment[]>): Promise<void> {
    for (const [key, draft] of [...this.#drafts]) {
      const present = async (owner: string, context: readonly SavedDraftItem[]): Promise<SavedDraftItem[]> => {
        const files = context.flatMap((item) => (item.kind === "attachment" ? [item.attachment] : []));
        if (files.length === 0) return [...context];
        const kept = new Map((await restore(owner, files)).map((file) => [file.id, file]));
        return context.flatMap((item): SavedDraftItem[] => {
          if (item.kind !== "attachment") return [item];
          const file = kept.get(item.attachment.id);
          return file !== undefined ? [{ ...item, attachment: file }] : [];
        });
      };
      const context = await present(key, draft.context);
      const stash = [];
      for (const message of draft.stash) stash.push({ ...message, context: await present(message.owner, message.context) });
      // Never overwrite a newer draft or resurrect one deleted while files were restoring.
      if (this.#drafts.get(key) !== draft) continue;
      const next = { ...draft, context, stash };
      if (empty(next)) this.#drafts.delete(key);
      else this.#drafts.set(key, next);
    }
  }
}
