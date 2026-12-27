import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { WorkspaceStore } from "../src/main/store.js";

vi.mock("electron", () => ({ safeStorage: { isEncryptionAvailable: () => false } }));

it.runIf(process.env.KLEIN_BENCH)("saves a large workspace after one change", () => {
  const dir = mkdtempSync(join(tmpdir(), "klein-write-"));
  try {
    const store = new WorkspaceStore(dir);
    const projectId = store.ensureProject("/sample").id;
    const tabs = [];
    for (let i = 0; i < 1042; i++) {
      const { id } = store.createChat({
        projectId, connectionId: "local", provider: "claude", title: `Chat ${i}`,
        transcript: Array.from({ length: 10 }, (_, j) => ({
          role: j % 2 ? "assistant" : "user", turnId: String(j >> 1),
          text: `Example ${i} / ${j} λ\n` + 'Line "one" with some example text.\n'.repeat(39),
        })),
      });
      if (i < 783) tabs.push({ id, projectId, connectionId: "local", chatId: id });
    }
    store.saveLayout({ tabs });
    const startCold = performance.now();
    store.flush();
    console.log("first save", performance.now() - startCold);
    console.log("bytes", statSync(join(dir, "workspace.json")).size);
    for (let run = 0; run < 3; run++) {
      const cpu = process.cpuUsage();
      const start = performance.now();
      for (let i = 0; i < 12; i++) {
        if (i % 2) store.appendMessage(tabs[0]!.chatId, { role: "assistant", text: "Next" });
        else store.saveWindowBounds({ width: 800 + i, height: 600 });
        store.flush();
      }
      const usage = process.cpuUsage(cpu);
      console.log("ms/save", (performance.now() - start) / 12, "cpu", (usage.user + usage.system) / 12000);
    }
    expect(new WorkspaceStore(dir).chatRecords()).toEqual(store.chatRecords());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);

it("saves added messages, a replaced transcript and a deletion", () => {
  const dir = mkdtempSync(join(tmpdir(), "klein-write-"));
  try {
    const store = new WorkspaceStore(dir);
    const projectId = store.ensureProject("/sample").id;
    const chat = store.createChat({
      projectId, connectionId: "local", provider: "claude", title: "Sample",
      transcript: [{ role: "user", text: 'a"b\nλ', handoff: { from: "codex", to: "claude" } }],
    });
    const check = () => {
      store.flush();
      const saved = new WorkspaceStore(dir).chat(chat.id)!;
      expect(saved).toEqual(chat);
      expect(saved.transcript).toEqual(chat.transcript);
      expect(saved.transcript).toHaveLength(store.chats()[0]!.messageCount);
    };
    check();
    store.appendMessage(chat.id, { role: "assistant", text: "One" });
    check();
    store.appendMessage(chat.id, { role: "user", text: "Two" });
    store.appendMessage(chat.id, { role: "assistant", text: "Three", turnId: "t" });
    check();
    store.updateChat(chat.id, { transcript: [{ role: "assistant", text: "New" }] });
    store.appendMessage(chat.id, { role: "user", text: "And after" });
    check();
    store.updateChat(chat.id, { transcript: chat.transcript.slice(0, 1) });
    check();
    store.deleteChat(chat.id);
    store.flush();
    expect(new WorkspaceStore(dir).chatRecords()).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
