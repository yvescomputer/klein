import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { recoverCodexMessages } from "../src/main/recover-codex.js";
import { initialTimeline } from "../src/renderer/state.js";
import { groupTimeline, splitTurns } from "../src/renderer/workgroups.js";

const chat = {
  provider: "codex" as const,
  connectionId: "local",
  nativeSessionId: "01a00000-0000-0000-0000-000000000000",
  transcript: ["start", "follow up", "later"].map(text => ({ role: "user" as const, text })),
};

let dir: string;
let path: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "klein-codex-"));
  vi.stubEnv("CODEX_HOME", dir);
  const sessions = join(dir, "sessions", "2026", "01", "01");
  mkdirSync(sessions, { recursive: true });
  path = join(sessions, `rollout-2026-01-01T00-00-00-${chat.nativeSessionId}.jsonl`);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true });
});

function message(role: string, text: string, phase?: string) {
  const content = [{ type: role === "user" ? "input_text" : "output_text", text }];
  return JSON.stringify({ type: "response_item", payload: { type: "message", role, phase, content } });
}

it.each([0, 2])("repairs only the missing prefix, with saved offset %i", async (userOffset) => {
  writeFileSync(path, [
    message("user", "<environment_context>cwd</environment_context>"),
    message("user", "start"),
    message("assistant", "working", "commentary"),
    message("developer", "internal"),
    message("assistant", "hidden", "analysis"),
    message("assistant", "more", "commentary"),
    message("user", "follow up"),
    message("assistant", "partial", "commentary"),
    message("user", "later"),
    message("assistant", "already here", "final_answer"),
  ].join("\n"));
  const items = [
    { kind: "user", text: "start" },
    { kind: "user", text: "follow up" },
    { kind: "user", text: "later", at: 42 },
    { kind: "assistant", text: "already here" },
  ].slice(userOffset);
  const repaired = await recoverCodexMessages(chat, { items, userOffset });
  expect(repaired.userOffset).toBe(0);
  const opened = initialTimeline({ transcript: chat.transcript, timeline: repaired.items });
  const turns = splitTurns(groupTimeline(opened), false);
  expect(turns.map(turn => turn.tail)).toMatchObject([
    [{ kind: "assistant", text: "more" }],
    [{ kind: "assistant", text: "partial" }],
    [{ kind: "assistant", text: "already here" }],
  ]);
  expect(turns[0]?.work).toMatchObject([{ kind: "assistant", text: "working" }]);
  expect(await recoverCodexMessages(chat, repaired)).toBe(repaired);
});

it("leaves divergent, missing and corrupt history alone", async () => {
  const saved = { userOffset: 3, items: [] };
  expect(await recoverCodexMessages(chat, { ...saved })).toEqual(saved);
  for (const end of [message("user", "different"), '{"type":"response_item","message":', ""]) {
    writeFileSync(path, [message("user", "start"), message("assistant", "partial", "commentary"), end].join("\n"));
    expect(await recoverCodexMessages(chat, { ...saved })).toEqual(saved);
  }
});

it("does not recover a pending prompt beyond the saved activity or use local files for remote chats", async () => {
  writeFileSync(path, [
    message("user", "start"),
    message("assistant", "partial", "commentary"),
    message("user", "follow up"),
    message("assistant", "live", "commentary"),
  ].join("\n"));
  const live = { userOffset: 0, items: [{ kind: "user", text: "start", at: 1 }, { kind: "user", text: "follow up" }] };
  expect(await recoverCodexMessages(chat, live)).toBe(live);
  const remote = { userOffset: 2, items: [] };
  expect(await recoverCodexMessages({ ...chat, connectionId: "remote" }, remote)).toBe(remote);
});

it("tries a missing history again after it arrives, even with the same number of saved rows", async () => {
  const saved = { userOffset: 0, items: [{ kind: "user", text: "start" }] };
  expect(await recoverCodexMessages(chat, saved)).toBe(saved);
  writeFileSync(path, [message("user", "start"), message("assistant", "arrived", "commentary")].join("\n"));
  const repaired = await recoverCodexMessages(chat, { ...saved });
  expect(repaired.items.at(-1)).toMatchObject({ kind: "assistant", text: "arrived" });
});
