import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentEvent, SessionHistory } from "@klein-kit/core";

vi.mock("electron", () => ({
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (value: string) => Buffer.from(value),
    decryptString: (value: Buffer) => value.toString(),
  },
}));

const { WorkspaceStore } = await import("../src/main/store.js");
const { TimelineStore } = await import("../src/main/timelines.js");
const { AttachmentStore } = await import("../src/main/attachments.js");
const { ChatImports, foldHistory } = await import("../src/main/imports.js");

const event = (fields: Record<string, unknown>, turnId?: string, timestamp = 0): { type: "event"; event: AgentEvent } => ({
  type: "event",
  event: { provider: "claude", sessionId: "s", timestamp, ...(turnId !== undefined ? { turnId } : {}), ...fields } as AgentEvent,
});

describe("folding a read session into a chat", () => {
  it("keeps each prompt with its turn, the agent's work, the transcript and the changes it reported", () => {
    const history: SessionHistory = {
      provider: "claude",
      nativeSessionId: "s",
      cwd: "/repo",
      createdAt: 1,
      updatedAt: 9,
      steps: [
        { type: "prompt", turnId: "t1", at: 1_000, text: "Fix it", attachments: [], quotes: [{ text: "the bug", note: "this one" }] },
        event({ type: "turn.started" }, "t1", 1_000),
        event({ type: "tool.started", tool: { id: "e1", name: "Edit", kind: "file_edit", input: {} } }, "t1"),
        event({ type: "tool.completed", toolId: "e1", outcome: "success" }, "t1"),
        event({ type: "file.changed", changes: [{ path: "/repo/a.ts", kind: "modify", diff: "--- a\n+++ b\n@@ -1 +1 @@\n-x\n+y" }] }, "t1"),
        { type: "steer", turnId: "t1b", at: 2_000, text: "also b", attachments: [] },
        event({ type: "message.completed", text: "Fixed." }, "t1"),
        event({ type: "turn.completed", result: { turnId: "t1", text: "Fixed.", stopReason: "completed", filesChanged: [] } }, "t1", 5_000),
        { type: "prompt", turnId: "t2", at: 6_000, text: "More", attachments: [] },
        event({ type: "turn.started" }, "t2", 6_000),
        event({ type: "turn.completed", result: { turnId: "t2", text: "", stopReason: "interrupted", filesChanged: [] } }, "t2", 7_000),
      ],
    };
    const folded = foldHistory(history);
    expect(folded.title).toBe("Fix it");
    expect(folded.items.map((item) => item.kind)).toEqual(["user", "tool", "steer", "assistant", "changes", "user"]);
    expect(folded.items[0]).toMatchObject({ text: "Fix it", at: 1_000, turnId: "t1", turnEndedAt: 5_000, references: [{ text: "the bug", note: "this one" }] });
    expect(folded.items[4]).toMatchObject({ kind: "changes", turnId: "t1", source: "agent", restorable: false, files: [{ path: "a.ts", additions: 1, deletions: 1 }] });
    expect(folded.items[5]).toMatchObject({ turnEndedAt: 7_000, turnOutcome: "interrupted" });
    expect(folded.transcript.map((message) => [message.role, message.text, message.turnId])).toEqual([
      ["user", "Fix it", "t1"],
      ["user", "also b", "t1b"],
      ["assistant", "Fixed.", "t1"],
      ["user", "More", "t2"],
    ]);
  });

  it("takes the session's own title over the first prompt", () => {
    const history: SessionHistory = {
      provider: "codex", nativeSessionId: "x", cwd: "/r", title: "Named", createdAt: 0, updatedAt: 0,
      steps: [{ type: "prompt", turnId: "t", at: 0, text: "hello", attachments: [] }],
    };
    expect(foldHistory(history).title).toBe("Named");
  });
});

describe("importing chats", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "klein-imports-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("brings a Claude Code session in as a chat that resumes it, once", async () => {
    const id = "11111111-2222-3333-4444-555555555555";
    const project = join(dir, "repo");
    mkdirSync(project);
    const claude = join(dir, "claude");
    mkdirSync(join(claude, "-repo"), { recursive: true });
    const line = (fields: object) => JSON.stringify({ sessionId: id, cwd: project, isSidechain: false, timestamp: "2026-10-01T10:00:00Z", ...fields });
    writeFileSync(join(claude, "-repo", `${id}.jsonl`), [
      line({ type: "user", uuid: "u1", parentUuid: null, message: { role: "user", content: [{ type: "text", text: "Look [Image #1]" }, { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } }] } }),
      line({ type: "assistant", uuid: "a1", parentUuid: "u1", timestamp: "2026-10-01T10:00:05Z", message: { id: "m1", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: "A cat." }] } }),
    ].join("\n"));
    const profile = join(dir, "profile");
    mkdirSync(profile);
    const store = new WorkspaceStore(profile);
    const timelines = new TimelineStore(profile);
    const imports = new ChatImports({ store, timelines, attachments: new AttachmentStore(profile), codexBinary: async () => undefined, claudeDir: claude });

    const listed = await imports.list();
    expect(listed.chats.map((chat) => [chat.provider, chat.nativeSessionId, chat.title, chat.chatId])).toEqual([["claude", id, "Look", undefined]]);

    const first = await imports.import([{ provider: "claude", nativeSessionId: id }]);
    expect(first.failed).toEqual([]);
    const chat = store.chat(first.chats[0]!.chat.id)!;
    expect(chat).toMatchObject({ provider: "claude", nativeSessionId: id, model: "claude-opus-5-5", title: "Look", connectionId: "local" });
    expect(store.project(chat.projectId)?.path).toBe(project);
    expect(chat.transcript.map((message) => [message.role, message.text])).toEqual([["user", "Look"], ["assistant", "A cat."]]);
    const image = chat.transcript[0]!.attachments?.[0];
    expect(image).toMatchObject({ kind: "image", mimeType: "image/png" });
    expect(readFileSync(image!.path).subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const saved = await timelines.read(chat.id);
    expect(saved?.items.map((item) => (item as { kind: string }).kind)).toEqual(["user", "assistant"]);

    // Asked again, it opens the chat it already made.
    const again = await imports.import([{ provider: "claude", nativeSessionId: id }]);
    expect(again.chats[0]!.chat.id).toBe(chat.id);
    expect(store.chats()).toHaveLength(1);
    expect((await imports.list()).chats[0]?.chatId).toBe(chat.id);
  });

  it("says why a chat can't come in, and goes on with the rest", async () => {
    const profile = join(dir, "profile");
    mkdirSync(profile);
    const imports = new ChatImports({
      store: new WorkspaceStore(profile),
      timelines: new TimelineStore(profile),
      attachments: new AttachmentStore(profile),
      codexBinary: async () => undefined,
      claudeDir: join(dir, "nothing"),
    });
    const result = await imports.import([
      { provider: "codex", nativeSessionId: "t" },
      { provider: "claude", nativeSessionId: "11111111-2222-3333-4444-555555555555" },
    ]);
    expect(result.chats).toEqual([]);
    expect(result.failed.map((miss) => miss.message)).toEqual(["Codex isn't installed.", "Claude Code no longer has this chat."]);
  });
});
