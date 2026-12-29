import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { AttachmentStore } from "../src/main/attachments.js";
import { DraftStore } from "../src/main/drafts.js";
import type { SavedDraft } from "../src/shared/ipc.js";

let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "klein-drafts-")); });
afterEach(() => rm(dir, { recursive: true, force: true }));
const draft = (text: string, extra: Partial<SavedDraft> = {}): SavedDraft => ({ draft: text, context: [], stash: [], ...extra });

it("brings unsent messages and stashes back after a restart, and forgets sent ones", async () => {
  const path = join(dir, "drafts.json");
  const first = new DraftStore(path);
  const stash = [{ id: "s", text: "later", createdAt: 1, context: [], owner: "chat", start: 0, end: 5 }];
  // A passage of a reply, in the text as its label.
  const context = [{ id: "p", kind: "message-reference" as const, text: "held", note: "why?", label: "“held” → why?" }];
  await Promise.all([first.set("chat", draft("half a thou", { stash, context })), first.set("other", draft("x"))]);
  await first.set("other", draft(""));
  const next = new DraftStore(path);
  await next.load();
  expect(next.snapshot()).toEqual({ chat: draft("half a thou", { stash, context }) });
  if (process.platform !== "win32") expect((await stat(path)).mode & 0o777).toBe(0o600);
});

it("rejects malformed drafts and sets an unreadable file aside", async () => {
  const path = join(dir, "drafts.json");
  await writeFile(path, "{nope");
  const store = new DraftStore(path);
  await store.load();
  expect(store.snapshot()).toEqual({});
  expect(await readFile(`${path}.corrupt`, "utf8")).toBe("{nope");
  expect(() => store.set("../x", draft("a"))).toThrow();
  expect(() => store.set("chat", { draft: 1 })).toThrow();
});

it("keeps attached files through the orphan cleanup, and never touches files outside its folder", async () => {
  const source = join(dir, "note.txt");
  await writeFile(source, "hello");
  const [file] = await new AttachmentStore(dir).importPaths("chat", [source]);
  const outside = { ...file!, id: "outside", path: source };
  const gone = { ...file!, id: "gone", path: join(dir, "attachments", "chat", "gone.txt") };
  const store = new DraftStore(join(dir, "drafts.json"));
  await store.set("chat", draft("", { context: [file!, outside, gone].map((attachment) => ({ id: attachment.id, kind: "attachment", attachment })) }));

  const attachments = new AttachmentStore(dir);
  await mkdir(join(dir, "attachments", "stray"), { recursive: true });
  await writeFile(join(dir, "attachments", "stray", "x.txt"), "x");
  await store.restoreFiles((owner, files) => attachments.restore(owner, files));
  expect(store.snapshot()["chat"]!.context.map((item) => item.id)).toEqual([file!.id]);
  await attachments.cleanupOrphans(() => new Set(store.paths()));
  expect(await readFile(file!.path, "utf8")).toBe("hello");
  await expect(stat(join(dir, "attachments", "stray", "x.txt"))).rejects.toThrow();
  // Staged again: it can be taken off the message.
  await attachments.discard("chat", file);
  await expect(stat(file!.path)).rejects.toThrow();
  expect(await readFile(source, "utf8")).toBe("hello");
});

it("does not clobber concurrent edits or resurrect deleted drafts during restoreFiles", async () => {
  const path = join(dir, "drafts.json");
  const store = new DraftStore(path);
  const file = { id: "f1", name: "a.txt", path: join(dir, "a.txt"), kind: "file" as const, previewUrl: "", size: 1, mimeType: "text/plain" };
  await store.set("edited", draft("old", { context: [{ id: "f1", kind: "attachment", attachment: file }] }));
  await store.set("deleted", draft("gone", { context: [{ id: "f1", kind: "attachment", attachment: file }] }));
  await store.set("only-missing", draft("", { context: [{ id: "f1", kind: "attachment", attachment: file }] }));

  await store.restoreFiles(async (owner, files) => {
    if (owner === "edited") await store.set("edited", draft("newer"));
    if (owner === "deleted") await store.set("deleted", null);
    return owner === "only-missing" ? [] : files;
  });

  expect(store.snapshot()).toEqual({ edited: draft("newer") });
});

it("does not fail unrelated no-op clears after a transient write error", async () => {
  // Point path inside a regular file so mkdir/writeFile fails.
  const blocker = join(dir, "not-a-dir");
  await writeFile(blocker, "x");
  const store = new DraftStore(join(blocker, "drafts.json"));
  await expect(store.set("chat", draft("hi"))).rejects.toThrow();
  await expect(store.set("missing", null)).resolves.toBeUndefined();
});
