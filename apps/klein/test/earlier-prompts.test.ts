import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChatDatabase } from "../src/main/chat-database.js";
import { WorkspaceStore } from "../src/main/store.js";
import { handoffChecklistPrompt, planChecklistPrompt } from "../src/shared/checklists.js";
import { NO_PROJECT, type TranscriptMessage } from "../src/shared/ipc.js";
import { passageReference } from "../src/shared/passages.js";

vi.mock("electron", () => ({ safeStorage: { isEncryptionAvailable: () => false } }));

let dir: string;
let store: WorkspaceStore;
let projectId: string;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: 1_000 });
  dir = mkdtempSync(join(tmpdir(), "klein-earlier-"));
  store = new WorkspaceStore(dir);
  projectId = store.ensureProject("/example").id;
});
afterEach(() => {
  store.flush();
  // Windows deletes no open database.
  store.close();
  rmSync(dir, { recursive: true, force: true });
  vi.useRealTimers();
});

function chat(project = projectId, transcript: TranscriptMessage[] = [], connectionId = "local") {
  return store.createChat({ projectId: project, connectionId, provider: "claude", title: "Example", transcript }).id;
}
function say(id: string, at: number, text: string, extra: Partial<TranscriptMessage> = {}) {
  vi.setSystemTime(at);
  store.appendMessage(id, { role: "user", text, ...extra });
}
const texts = (project = projectId, except = "") => store.earlierPrompts(project, except).map((prompt) => prompt.text);

it("lists the other chats' prompts in the order they were sent, not chat by chat", () => {
  const first = chat();
  const second = chat();
  const here = chat();
  say(first, 2_000, "run the tests");
  say(second, 3_000, "open a pull request");
  say(first, 4_000, "fix the lint errors");
  say(here, 5_000, "said here");
  // A reply makes a chat the latest, but its prompt is as old as it was.
  vi.setSystemTime(9_000);
  store.appendMessage(second, { role: "assistant", text: "Opened." });
  expect(texts(projectId, here)).toEqual(["fix the lint errors", "open a pull request", "run the tests"]);
});

it("gives each text once, where it was last sent", () => {
  const first = chat();
  const second = chat();
  say(first, 2_000, "continue");
  say(first, 3_000, "run the tests");
  say(second, 4_000, "continue\n");
  expect(texts()).toEqual(["continue\n", "run the tests"]);
});

it("places prompts saved without a time by their chat", () => {
  const old = chat(projectId, [{ role: "user", text: "old one" }, { role: "assistant", text: "Done." }, { role: "user", text: "old two" }]);
  const newer = chat();
  say(newer, 5_000, "new one");
  expect(texts()).toEqual(["new one", "old two", "old one"]);
  // One carried on since: what it said before goes before that, not with it.
  say(old, 6_000, "old three");
  expect(texts()).toEqual(["old three", "old two", "old one", "new one"]);
});

it("leaves out what the user didn't type", () => {
  const thread = chat();
  say(thread, 2_000, "from another thread", { from: { chatId: "other", title: "Other" } });
  say(thread, 3_000, "a report", { from: { title: "Klein", report: true } });
  say(thread, 4_000, planChecklistPrompt("ship it", { hasMcp: true }));
  say(thread, 5_000, planChecklistPrompt("", { hasMcp: false }));
  say(thread, 6_000, handoffChecklistPrompt({
    chatId: thread, title: "Ship", source: "user", version: 1, agentSyncedVersion: 1, updatedAt: 1,
    items: [{ id: "one", text: "Test it", status: "pending", updatedAt: 1 }],
  }));
  say(thread, 7_000, "typed");
  store.appendMessage(thread, { role: "assistant", text: "a reply" });
  const mirrored = chat(projectId, [{ role: "user", text: "someone else's" }]);
  store.updateChat(mirrored, { sharedSession: true });
  expect(texts()).toEqual(["typed"]);
});

it("keeps to the project, its clones on other machines and archived chats included", () => {
  const repo = { remotes: ["example.com/app"], roots: [] };
  const clone = store.ensureProject("/srv/example", "server").id;
  const other = store.ensureProject("/other").id;
  store.setProjectRepos(new Map([[projectId, repo], [clone, repo]]));
  say(chat(), 2_000, "here");
  const remote = chat(clone, [], "server");
  say(remote, 3_000, "on the server");
  store.archiveChat(remote, true);
  say(chat(other), 4_000, "elsewhere");
  say(chat(NO_PROJECT), 5_000, "no project");
  expect(texts()).toEqual(["on the server", "here"]);
  expect(texts(clone)).toEqual(["on the server", "here"]);
  expect(texts(other)).toEqual(["elsewhere"]);
  // Chats without a project are a group of their own.
  expect(texts(NO_PROJECT)).toEqual(["no project"]);
});

it("brings the passages a prompt quotes, not what else it carried", () => {
  const passage = passageReference("held until 18:00", "make it noon");
  say(chat(), 2_000, `Change ${passage.label}`, { references: ["a whole reply", passage] });
  expect(store.earlierPrompts(projectId, "")).toEqual([{ text: `Change ${passage.label}`, passages: [passage] }]);
});

it("finds them after a restart, without keeping those chats in memory or reading more of them than it needs", () => {
  const ids = Array.from({ length: 30 }, (_, i) => {
    const id = chat();
    say(id, 2_000 + i * 10, `prompt ${i}`);
    store.appendMessage(id, { role: "assistant", text: `reply ${i}` });
    return id;
  });
  store.flush();
  store.close();
  store = new WorkspaceStore(dir);
  const whole = vi.spyOn(ChatDatabase.prototype, "transcript");
  const typed = vi.spyOn(ChatDatabase.prototype, "userMessages");
  expect(store.earlierPrompts(projectId, ids[29]!, 3).map((prompt) => prompt.text)).toEqual(["prompt 28", "prompt 27", "prompt 26"]);
  expect(typed).toHaveBeenCalledTimes(3);
  expect(whole).not.toHaveBeenCalled();
  say(ids[3]!, 9_000, "just now");
  expect(texts()).toEqual(["just now", ...Array.from({ length: 30 }, (_, i) => `prompt ${29 - i}`)]);
});

it("stops at the limit", () => {
  const id = chat();
  for (let i = 0; i < 9; i += 1) say(id, 2_000 + i, `prompt ${i}`);
  expect(store.earlierPrompts(projectId, "", 2).map((prompt) => prompt.text)).toEqual(["prompt 8", "prompt 7"]);
});

it.runIf(process.env.KLEIN_BENCHMARK)("reads the prompts of 1,000 chats", () => {
  for (let i = 0; i < 1000; i += 1) {
    chat(projectId, Array.from({ length: 40 }, (_, j): TranscriptMessage =>
      ({ role: j % 2 === 0 ? "user" : "assistant", text: `${j % 6 === 0 ? "continue" : `Example ${i} / ${j}`}`, at: 1_000 + ((i * 7919 + j) % 100_000) })));
  }
  for (let run = 0; run < 5; run += 1) {
    const start = performance.now();
    expect(store.earlierPrompts(projectId, "")).toHaveLength(200);
    console.log("ms", performance.now() - start);
  }
}, 30_000);
