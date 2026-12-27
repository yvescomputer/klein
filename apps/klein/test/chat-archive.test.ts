import { mkdtempSync, mkdirSync, rmdirSync, readFileSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exportHistory, readHistory } from "../src/main/chat-archive.js";
import { NO_PROJECT } from "../src/shared/ipc.js";

vi.mock("electron", () => ({ safeStorage: { isEncryptionAvailable: () => false } }));
const { WorkspaceStore, removeProfile } = await import("./stores.js");

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "klein-history-")); });
afterEach(() => { removeProfile(dir); });

describe("local chat history archive", () => {
  it("uses a field allowlist in both directions and restores into Archived without modifying existing chats", async () => {
    const store = new WorkspaceStore(dir);
    const project = store.ensureProject("/private/repo");
    store.addServer({ url: "wss://private.local", label: "private", token: "private token" });
    store.saveSettings({ ...store.settings(), editorCommand: "private command" });
    const chat = store.createChat({
      projectId: project.id, connectionId: "private-host", title: "Example", provider: "pi",
      forkContext: "private context", transcript: [
        { role: "user", text: "Hello ☀️", sent: "private expansion", references: ["private quote"] },
        { role: "assistant", text: "Hi" },
      ],
    });
    store.updateChat(chat.id, { hostedSessionId: "private-id", archived: true, mode: "full-auto" });
    store.flush();
    const { count, name } = await exportHistory(store, dir);
    expect(count).toBe(1);
    const path = join(dir, name);
    if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
    const raw = readFileSync(path, "utf8");
    expect(raw).not.toContain("private");
    expect(raw).not.toContain(chat.id);
    const payload = JSON.parse(raw);
    expect(payload.chats[0]).toEqual({
      title: "Example", provider: "pi", createdAt: chat.createdAt, updatedAt: chat.updatedAt,
      transcript: [{ role: "user", text: "Hello ☀️" }, { role: "assistant", text: "Hi" }],
    });
    const modified = structuredClone(payload);
    Object.assign(modified.chats[0], { id: chat.id, projectId: project.id, mode: "full-auto", hostedSessionId: "x" });
    modified.chats[0].transcript[0].attachments = [{ path: "/outside" }];
    writeFileSync(path, JSON.stringify(modified));
    const copies = await readHistory(path);
    expect(copies).toEqual(payload.chats);
    store.restoreHistory(copies);
    const restored = new WorkspaceStore(dir);
    expect(restored.chatRecords()).toHaveLength(2);
    expect(restored.chat(chat.id)).toEqual(chat);
    const copy = restored.chatRecords()[1]!;
    expect(copy.id).not.toBe(chat.id);
    expect({ ...copy, transcript: copy.transcript }).toEqual({
      ...payload.chats[0], id: copy.id, projectId: NO_PROJECT, connectionId: "local", archived: true, mode: "ask",
    });
    expect(restored.projects()).toEqual([project]);
    expect(restored.layout().tabs).toEqual([]);
  });

  it("treats a write failure as an aborted restore", () => {
    const store = new WorkspaceStore(dir);
    mkdirSync(join(dir, "workspace.json"));
    expect(() => store.restoreHistory([{
      title: "Copy", provider: "pi", createdAt: 1, updatedAt: 1, transcript: [{ role: "user", text: "hi" }],
    }])).toThrow("couldn't save");
    expect(store.chatRecords()).toEqual([]);
    expect(store.chats()).toEqual([]);
    rmdirSync(join(dir, "workspace.json"));
    expect(new WorkspaceStore(dir).chatRecords()).toEqual([]);
  });

  it("refuses damaged, oversized and unrecognized exports without returning any message text in errors", async () => {
    const path = join(dir, "input.json");
    const good = { title: "Example", provider: "codex", createdAt: 1, updatedAt: 2, transcript: [{ role: "assistant", text: "hello" }] };
    for (const input of [
      "PRIVATE PROMPT", "{}", JSON.stringify({ format: "klein-chat-history", version: 2, chats: [good] }),
      ...[{ provider: "__proto__" }, { transcript: [null] }, { transcript: [{ role: "system", text: "PRIVATE" }] }].map(
        (bad) => JSON.stringify({ format: "klein-chat-history", version: 1, chats: [good, { ...good, ...bad }] }),
      ),
    ]) {
      writeFileSync(path, input);
      await expect(readHistory(path)).rejects.toThrow(/^Choose a valid Klein chat history export\.$/);
    }
    truncateSync(path, 128 * 1024 * 1024 + 1);
    await expect(readHistory(path)).rejects.toThrow("128 MiB");
  });
});
