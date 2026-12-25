import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorkspaceStore } from "../src/main/store.js";

vi.mock("electron", () => ({ safeStorage: { isEncryptionAvailable: () => false } }));

let dir: string;
let store: WorkspaceStore;
let projectId: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "klein-search-"));
  store = new WorkspaceStore(dir);
  projectId = store.ensureProject("/example").id;
});
afterEach(() => {
  store.flush();
  rmSync(dir, { recursive: true, force: true });
});

function add(texts: string[]) {
  return store.createChat({
    projectId, connectionId: "local", provider: "claude", title: "Example",
    transcript: texts.map((text) => ({ role: "user", text })),
  });
}

it("searches unseen messages as the query narrows, and resets on backspace or a different query", () => {
  const older = add(["Rain", "Rainbow"]);
  const newer = add(["Train", "Raincoat"]);
  store.updateChat(older.id, { updatedAt: 1 });
  expect(store.searchChats("rAiN", 1).map((hit) => hit.snippet)).toEqual(["Train"]);
  expect(store.searchChats(" rainc ").map((hit) => hit.snippet)).toEqual(["Raincoat"]);
  expect(store.searchChats("rain").map((hit) => hit.chatId)).toEqual([newer.id, older.id]);
  expect(store.searchChats("bow").map((hit) => hit.snippet)).toEqual(["Rainbow"]);
});

it("finds new, replaced and edited messages even when earlier text missed", () => {
  const chat = add(["Draft"]);
  expect(store.searchChats("λ")).toEqual([]);
  chat.transcript[0]!.text = "Λογος";
  expect(store.searchChats("λο")[0]?.snippet).toBe("Λογος");
  expect(store.searchChats("tree")).toEqual([]);
  store.appendMessage(chat.id, { role: "assistant", text: "treehouse" });
  expect(store.searchChats("treeh")[0]?.role).toBe("assistant");
  store.updateChat(chat.id, { transcript: [{ role: "user", text: "treehouse" }] });
  expect(store.searchChats("treehouse")[0]?.role).toBe("user");
});

it.runIf(process.env.KLEIN_BENCHMARK)("types into the command palette over 1,042 chats", () => {
  for (let i = 0; i < 1042; i++) {
    add(Array.from({ length: 10 }, (_, j) =>
      `Example ${i} / ${j} λ\n` + "The result of a request is saved.\n".repeat(43)
      + (i % 80 === 0 && j === 7 ? "reconcile" : "")));
  }
  const queries = ["rec", "reco", "recon", "reconc", "reconci", "reconcil", "reconcile"];
  for (let run = 0; run < 3; run++) {
    const cpu = process.cpuUsage();
    const start = performance.now();
    for (const query of queries) {
      expect(store.searchChats(query)).toHaveLength(14);
    }
    const usage = process.cpuUsage(cpu);
    console.log("ms per sequence", performance.now() - start, "CPU ms", (usage.user + usage.system) / 1000);
  }
}, 30_000);
