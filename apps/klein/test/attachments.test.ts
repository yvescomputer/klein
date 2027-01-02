import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Trash stands in for a plain delete here.
vi.mock("electron", () => ({
  protocol: {},
  shell: { trashItem: (path: string) => Promise.resolve(rmSync(path, { recursive: true, force: true })) },
}));

const { AttachmentStore, clipboardFilePaths } = await import("../src/main/attachments.js");

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "klein-attachments-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const upload = (name: string, text: string) => ({
  name,
  mimeType: "image/png",
  data: new TextEncoder().encode(text).buffer,
});

describe("AttachmentStore digests", () => {
  it("gives the same bytes the same digest, whichever way they were staged", async () => {
    const store = new AttachmentStore(dir);
    const source = join(dir, "shot.png");
    writeFileSync(source, "pixels");
    const pasted = await store.importUpload("chat-1", upload("pasted-image-1.png", "pixels"));
    const again = await store.importUpload("chat-1", upload("pasted-image-2.png", "pixels"));
    const [picked] = await store.importPaths("chat-1", [source]);
    const other = await store.importUpload("chat-1", upload("other.png", "other pixels"));

    expect(pasted.path).not.toBe(again.path);
    expect(pasted.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(again.digest).toBe(pasted.digest);
    expect(picked?.digest).toBe(pasted.digest);
    expect(other.digest).not.toBe(pasted.digest);
  });
});

describe("AttachmentStore.discardChat", () => {
  it("removes the chat's folder when nothing else uses it", async () => {
    const store = new AttachmentStore(dir);
    const staged = await store.importUpload("chat-1", upload("a.png", "a"));
    await store.discardChat("chat-1", new Set());
    expect(existsSync(staged.path)).toBe(false);
    expect(existsSync(join(dir, "attachments", "chat-1"))).toBe(false);
  });

  it("keeps files a fork's transcript still shows", async () => {
    const store = new AttachmentStore(dir);
    const shown = await store.importUpload("chat-1", upload("a.png", "a"));
    const draft = await store.importUpload("chat-1", upload("b.png", "b"));
    store.commit("chat-1", { text: "", attachments: [shown] });
    await store.discardChat("chat-1", new Set([shown.path]));
    expect(existsSync(shown.path)).toBe(true);
    expect(existsSync(draft.path)).toBe(false);
  });
});

describe("AttachmentStore.adopt", () => {
  it("moves a new chat's draft files into the chat its first prompt started", async () => {
    const store = new AttachmentStore(dir);
    const drafted = await store.importUpload("draft-tab-1", upload("shot.png", "pixels"));
    const [adopted] = await store.adopt("draft-tab-1", "chat-1", [drafted]);

    expect(adopted?.path).toContain(join("attachments", "chat-1"));
    expect(adopted?.name).toBe("shot.png");
    expect(existsSync(drafted.path)).toBe(false);
    expect(existsSync(adopted!.path)).toBe(true);
    // Staged for the chat now: its prompt accepts it, and the draft can't throw it away.
    await store.discard("draft-tab-1", { ...drafted, path: adopted!.path });
    expect(existsSync(adopted!.path)).toBe(true);
    await expect(store.validatePrompt("chat-1", { text: "", attachments: [adopted] })).resolves.toMatchObject({
      attachments: [{ path: adopted!.path }],
    });
  });

  it("refuses files the draft didn't stage", async () => {
    const store = new AttachmentStore(dir);
    const other = await store.importUpload("chat-2", upload("a.png", "a"));
    await expect(store.adopt("draft-tab-1", "chat-1", [other])).rejects.toThrow("not owned by this draft");
    expect(existsSync(other.path)).toBe(true);
  });
});

describe("clipboardFilePaths", () => {
  const item = (data: Record<string, string>) => ({
    types: Object.keys(data),
    getType: (type: string) => Promise.resolve(new Blob([data[type] ?? ""])),
  });

  it("lists the files a file manager copied, in any of its formats", async () => {
    const copied = item({
      "text/uri-list": "file:///home/me/a.pdf\r\n",
      'electron application/osclipboard;format="x-special/gnome-copied-files"':
        "copy\nfile:///home/me/a.pdf\nfile:///home/me/my%20b.txt",
      "text/plain": "file:///home/me/secret.txt",
    });
    expect([...await clipboardFilePaths([copied])]).toEqual(["/home/me/a.pdf", "/home/me/my b.txt"]);
  });

  it("is empty when the clipboard holds no files", async () => {
    expect((await clipboardFilePaths([item({ "text/plain": "hello" })])).size).toBe(0);
    expect((await clipboardFilePaths([])).size).toBe(0);
  });
});

describe("AttachmentStore.cleanupOrphans", () => {
  it("removes orphans without re-querying committedPaths once per orphan file, while keeping concurrently committed files", async () => {
    const store = new AttachmentStore(dir);
    const kept = await store.importUpload("chat-kept", upload("keep.png", "keep"));
    store.commit("chat-kept", { text: "", attachments: [kept] });

    // Create a file that gets committed between the initial snapshot and the post-walk refresh.
    const lateDir = join(dir, "attachments", "chat-late");
    mkdirSync(lateDir, { recursive: true });
    const latePath = join(lateDir, "late.png");
    writeFileSync(latePath, "late");

    // Create 60 abandoned orphan files.
    for (let i = 0; i < 60; i += 1) {
      const orphanDir = join(dir, "attachments", `orphan-${i}`);
      mkdirSync(orphanDir, { recursive: true });
      writeFileSync(join(orphanDir, "junk.png"), "junk");
    }

    let calls = 0;
    const committedPaths = () => {
      calls += 1;
      // On the second lookup (post-walk refresh), latePath has been committed.
      return calls >= 2 ? new Set([kept.path, latePath]) : new Set([kept.path]);
    };

    await store.cleanupOrphans(committedPaths);
    expect(calls).toBeLessThanOrEqual(2);
    expect(existsSync(kept.path)).toBe(true);
    expect(existsSync(latePath)).toBe(true);
    expect(existsSync(join(dir, "attachments", "orphan-0", "junk.png"))).toBe(false);
    expect(existsSync(join(dir, "attachments", "orphan-59", "junk.png"))).toBe(false);
  });
});
