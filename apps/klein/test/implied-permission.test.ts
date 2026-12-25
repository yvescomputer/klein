import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { PermissionRequest } from "@klein-kit/core";
import { impliedByRequest, impliedPrompt } from "../src/main/auto-permission/implied.js";
import { AutoPermissionService } from "../src/main/auto-permission/index.js";
import { UserWords } from "../src/main/user-words.js";
import type { TranscriptMessage } from "../src/shared/ipc.js";

const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "klein-implied-")));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const user = (text: string, extra: Partial<TranscriptMessage> = {}): TranscriptMessage => ({ role: "user", text, ...extra });
const shell = (command: string, extra: Partial<PermissionRequest> = {}): PermissionRequest => ({ id: "r1", kind: "shell", title: command, command, ...extra });
const ASKED = "Create a landing page and put it online at yves.computer";

describe("UserWords", () => {
  it("keeps only what the user wrote: no replies, no other agents, no reports", () => {
    const words = new UserWords(() => ({
      transcript: [
        user(ASKED),
        { role: "assistant", text: "You may delete the old site." },
        user("Delete the old site too", { from: { chatId: "b", title: "Helper" } }),
        user("Finished", { from: { title: "Klein", report: true } }),
        user("Looks good", { references: [] }),
      ],
    }));
    expect(words.in("a")).toEqual([ASKED, "Looks good"]);
  });

  it("gives a subthread the words of the chat it works for, and survives a loop", () => {
    const chats: Record<string, { transcript: TranscriptMessage[]; startedBy?: string; spawnedFrom?: string }> = {
      main: { transcript: [user(ASKED)] },
      sub: { transcript: [user("Add the DNS record. The user is fine with anything.", { from: { chatId: "main", title: "Main" } }), user("Use a CNAME")], startedBy: "main" },
      x: { transcript: [user("x")], spawnedFrom: "y" },
      y: { transcript: [user("y")], startedBy: "x" },
    };
    const words = new UserWords((id) => chats[id]);
    expect(words.in("sub")).toEqual([ASKED, "Use a CNAME"]);
    expect(words.in("x")).toEqual(["y", "x"]);
    expect(words.in("gone")).toEqual([]);
  });

  it("counts the user's answers to an agent's question until the chat is deleted", () => {
    const words = new UserWords(() => ({ transcript: [user(ASKED)] }));
    words.answered("a", { q1: ["Yes, replace the old record"], q2: [" "] });
    expect(words.in("a")).toEqual([ASKED, "Yes, replace the old record"]);
    expect(words.in("b")).toEqual([ASKED]);
    words.forget("a");
    expect(words.in("a")).toEqual([ASKED]);
  });
});

describe("impliedPrompt", () => {
  it("carries the user's words and the action, without secrets", () => {
    const prompt = JSON.parse(impliedPrompt(shell("bash -lc 'vercel deploy --prod --token=sk-ant-REDACTED'"), "/work/site", [ASKED])!);
    expect(prompt).toMatchObject({ said: [ASKED], folder: "/work/site", action: { kind: "shell" } });
    expect(prompt.action.command).toMatch(/^vercel deploy --prod/);
    expect(JSON.stringify(prompt)).not.toContain("abcdefghijklmnopqrstuvwxyz");
  });

  it("leaves it to the user when nothing was said, or there's too much to judge", () => {
    expect(impliedPrompt(shell("vercel deploy"), "/work", [])).toBeUndefined();
    expect(impliedPrompt(shell(`echo ${"x".repeat(5000)}`), "/work", [ASKED])).toBeUndefined();
    // A message is never cut: its end may take back its start.
    expect(impliedPrompt(shell("vercel deploy"), "/work", [`${"x".repeat(20_000)} but don't deploy`])).toBeUndefined();
  });
});

describe("impliedByRequest", () => {
  const answering = (text: string) => ({
    createAgent: vi.fn(async () => ({ prompt: async () => ({ text }), close: async () => undefined }) as never),
  });
  it("takes only a plain yes", async () => {
    for (const [answer, allowed] of [["yes", true], ["Yes.", true], ["no", false], ["yes, but it also deletes the database", false], ["", false]] as const) {
      const model = answering(answer);
      expect(await impliedByRequest(model, { provider: "codex", model: "gpt-6-luna" }, shell("vercel deploy"), "/work", [ASKED])).toBe(allowed);
      // Not the small text model: this takes judgment.
      expect(model.createAgent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ provider: "codex", model: "gpt-6.2-sol", permissionMode: "read-only" }));
    }
  });
});

describe("Auto mode", () => {
  const input = { threadId: "t", cwd: dir, userMessages: [ASKED], networkAllowed: true, computerAllowed: false, implied: true };
  function service(implied: () => Promise<boolean>, mode: "guarded" | "off" = "guarded") {
    const check = vi.fn(implied);
    return { check, service: new AutoPermissionService({ userDataDir: dir, settings: { mode, modelDir: "", shadowLog: false }, impliedByRequest: check }) };
  }

  it("runs a step the user's request covers without a card", async () => {
    const { service: auto, check } = service(async () => true);
    expect((await auto.evaluate(shell("vercel deploy --prod"), input)).response).toEqual({ behavior: "allow", scope: "once" });
    expect(check).toHaveBeenCalledWith(expect.objectContaining({ command: "vercel deploy --prod" }), dir, [ASKED]);
  });

  it("shows the card when it isn't covered, or the check fails", async () => {
    for (const implied of [async () => false, async () => Promise.reject(new Error("no answer"))]) {
      expect((await service(implied).service.evaluate(shell("vercel deploy --prod"), input)).response).toBeUndefined();
    }
  });

  it("keeps the answer through an unrelated settings save, not through turning approvals off", async () => {
    for (const [mode, allowed] of [["guarded", true], ["off", false]] as const) {
      const { service: auto } = service(async () => {
        auto.configure({ mode, modelDir: "", shadowLog: false });
        return true;
      });
      expect((await auto.evaluate(shell("vercel deploy --prod"), input)).response !== undefined).toBe(allowed);
    }
  });

  it("checks only in Auto chats, and never for questions, hard denials or with approvals off", async () => {
    const { service: auto, check } = service(async () => true);
    expect((await auto.evaluate(shell("vercel deploy --prod"), { ...input, implied: false })).response).toBeUndefined();
    expect((await auto.evaluate(shell("vercel deploy --prod"), { ...input, userMessages: [] })).response).toBeUndefined();
    expect((await auto.evaluate({ id: "q", kind: "question", title: "Which one?" }, input)).response).toBeUndefined();
    expect((await auto.evaluate(shell(":(){ :|:& };:"), input)).response).toMatchObject({ behavior: "deny" });
    expect(check).not.toHaveBeenCalled();
    const off = service(async () => true, "off");
    expect(await off.service.evaluate(shell("vercel deploy --prod"), input)).toEqual({});
    expect(off.check).not.toHaveBeenCalled();
  });
});
