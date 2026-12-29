import { describe, expect, it, vi } from "vitest";
import type { Attachment, PromptInput } from "../src/shared/ipc.js";
import { editUnsent, handBackHeld, holdPrompt, letEditGo, mustHold, releaseHeld, withUnsent } from "../src/renderer/held-prompts.js";
import { draftTab, isBusy, type Tab } from "../src/renderer/state.js";

const file: Attachment = { id: "f", name: "notes.txt", path: "/notes.txt", kind: "file", previewUrl: "", size: 1, mimeType: "text/plain" };
const say = (text: string, extra: Partial<PromptInput> = {}): PromptInput => ({ text, attachments: [], ...extra });

function chat(extra: Partial<Tab> = {}): Tab {
  return { ...draftTab("p", "local"), chatId: "chat", provider: "claude", status: "starting", ...extra };
}

/** A chat as the app keeps it, with an agent that answers when told to. */
function running(tab: Tab, send = vi.fn(async (_input: PromptInput, _options: { started: Tab; steer: boolean }): Promise<void> => {})) {
  const state = { tab };
  const failed = vi.fn();
  const release = () => releaseHeld({
    read: () => state.tab,
    amend: (update) => { state.tab = update(state.tab); },
    send,
    failed,
  });
  return { state, send, failed, release };
}

describe("a message sent before the agent is up", () => {
  it("waits while the chat is asleep, waking or failed to start, and not on a live chat or a handoff", () => {
    for (const status of ["cold", "starting", "error"] as const) expect(mustHold(chat({ status }))).toBe(true);
    expect(mustHold(chat({ status: "live", sessionId: "s" }))).toBe(false);
    const handoff = { provider: "codex" as const, model: null, models: null, effort: null, effortSupported: false };
    expect(mustHold(chat({ handoff }))).toBe(false);
  });

  it("goes behind earlier ones still on their way, so a later one never overtakes", () => {
    expect(mustHold({ ...holdPrompt(chat(), "1", say("one")), status: "live", sessionId: "s" })).toBe(true);
  });

  it("shows what was typed, and doesn't make the chat busy: it is kept like a draft", () => {
    const held = holdPrompt(chat(), "1", say("> quoted\n\nwhy?", { shown: "why?" }));
    expect(held.queue).toMatchObject([{ turnId: "1", text: "why?" }]);
    expect(isBusy(held)).toBe(false);
    expect(isBusy({ ...held, queue: [{ turnId: "2", text: "x", attachments: [] }] })).toBe(true);
  });

  it("goes out once and in order, the rest behind the first one's turn", async () => {
    let tab = holdPrompt(chat(), "1", say("full one", { shown: "one" }));
    tab = holdPrompt(tab, "2", say("two"), true);
    const { state, send, release } = running({ ...tab, status: "live", sessionId: "s" });
    await release();
    await release();
    expect(send.mock.calls.map(([input, { started, steer }]) => [input.text, started.running, steer]))
      .toEqual([["full one", false, false], ["two", true, true]]);
    expect(state.tab.queue).toEqual([]);
  });

  it("doesn't go if it was taken back while an earlier one was being sent, and one added meanwhile does", async () => {
    let tab = holdPrompt(chat({ status: "live", sessionId: "s" }), "1", say("one"));
    tab = holdPrompt(tab, "2", say("two"));
    const { state, send, release } = running(tab, vi.fn(async (input: PromptInput) => {
      if (input.text !== "one") return;
      state.tab = holdPrompt({ ...state.tab, queue: [] }, "3", say("three"));
    }));
    await release();
    expect(send.mock.calls.map(([input]) => input.text)).toEqual(["one", "three"]);
  });

  it("waits on for an agent that still isn't up", async () => {
    const { state, send, release } = running(holdPrompt(chat(), "1", say("one")));
    await release();
    expect(send).not.toHaveBeenCalled();
    expect(state.tab.queue).toHaveLength(1);
  });

  it("comes back to the composer with the ones after it when sending fails", async () => {
    let tab = holdPrompt(chat({ status: "live", sessionId: "s" }), "1", say("one", { attachments: [file] }));
    tab = holdPrompt(tab, "2", say("two"));
    const error = new Error("gone");
    const { state, send, failed, release } = running(tab, vi.fn(async () => { throw error; }));
    await release();
    expect(send).toHaveBeenCalledOnce();
    expect(failed).toHaveBeenCalledExactlyOnceWith(error);
    expect(state.tab.queue).toEqual([]);
    expect(state.tab.prefill).toMatchObject({ text: "one\n\ntwo", attachments: [file], quiet: true });
  });

  it("comes back to the composer when the session ended as it started", async () => {
    const { state, send, release } = running(holdPrompt(chat({ status: "live", sessionId: "s", ended: true }), "1", say("one")));
    await release();
    expect(send).not.toHaveBeenCalled();
    expect(state.tab.prefill?.text).toBe("one");
  });

  it("waits while it is edited in its row, with those behind it, and goes with its new words", async () => {
    let tab = holdPrompt(chat({ status: "live", sessionId: "s" }), "1", say("one", { references: ["quote"] }), true);
    tab = editUnsent(holdPrompt(tab, "2", say("two")), "1");
    const { state, send, release } = running(tab);
    await release();
    expect(send).not.toHaveBeenCalled();
    state.tab = letEditGo(state.tab, "1", 1, say("> q\n\nnew", { shown: "new" }));
    expect(state.tab.queue[0]).toEqual({ turnId: "1", text: "new", attachments: [], unsent: { input: say("> q\n\nnew", { shown: "new" }), steer: true } });
    await release();
    expect(send.mock.calls.map(([input]) => input.text)).toEqual(["> q\n\nnew", "two"]);
  });

  it("keeps its open editor when the agent can't start, and goes to the composer once the edit is over", () => {
    const failed = handBackHeld({ ...editUnsent(holdPrompt(holdPrompt(chat(), "1", say("one")), "2", say("two")), "1"), status: "error" }, 1);
    expect(failed.queue.map((entry) => entry.turnId)).toEqual(["1"]);
    expect(failed.prefill?.text).toBe("two");
    expect(letEditGo(failed, "1", 2, say("one, edited"))).toMatchObject({ queue: [], prefill: { text: "two\n\none, edited" } });
    // Closed mid-edit, it is still the chat's draft.
    const pane = { draft: "", references: [], context: [], scroll: { top: 0, pinned: true } };
    expect(withUnsent(pane, failed)?.draft).toContain("one");
  });

  it("leaves other queued prompts alone, and what already waits for the composer goes first", () => {
    const queued = { turnId: "q", text: "queued", attachments: [] };
    const back = handBackHeld(holdPrompt(chat({ queue: [queued], prefill: { text: "edit", nonce: 1 } }), "1", say("one")), 2);
    expect(back.queue).toEqual([queued]);
    expect(back.prefill).toEqual({ text: "edit\n\none", nonce: 2 });
  });

  it("is saved with the chat's draft until it leaves, ahead of what was typed since", () => {
    const pane = { draft: "typing", references: [], context: [], scroll: { top: 4, pinned: false } };
    const tab = holdPrompt(chat(), "1", say("one", { attachments: [file] }));
    expect(withUnsent(pane, tab)).toMatchObject({
      draft: "one\n\ntyping", context: [{ kind: "attachment", attachment: file }], scroll: pane.scroll,
    });
    expect(withUnsent(pane, chat())).toBe(pane);
  });

  it("preserves held prompts and prefills even when the tab pane has not mounted", () => {
    const tab = holdPrompt(chat(), "1", say("unsent", { attachments: [file], references: ["quote"] }));
    expect(withUnsent(undefined, tab)).toMatchObject({
      draft: "unsent",
      references: ["quote"],
      context: expect.arrayContaining([
        expect.objectContaining({ kind: "attachment", attachment: file }),
      ]),
    });
    expect(withUnsent(undefined, chat())).toBeUndefined();
  });

  it("merges held prompts ahead of tab.reopened when a cold tab's pane has not mounted yet", () => {
    const keptFile: Attachment = { ...file, id: "kept", name: "kept.txt", path: "/kept.txt" };
    const cold = holdPrompt(
      chat({
        status: "cold",
        reopened: {
          draft: "saved before restart",
          references: ["old quote"],
          context: [{ id: "ctx-1", kind: "attachment", attachment: keptFile }],
          scroll: { top: 42, pinned: false },
        },
      }),
      "1",
      say("held prompt", { attachments: [file], references: ["new quote"] }),
    );
    expect(withUnsent(undefined, cold)).toMatchObject({
      draft: "held prompt\n\nsaved before restart",
      references: ["new quote", "old quote"],
      scroll: { top: 42, pinned: false },
      context: [
        expect.objectContaining({ kind: "message-reference", text: "new quote" }),
        expect.objectContaining({ kind: "attachment", attachment: file }),
        expect.objectContaining({ kind: "attachment", attachment: keptFile }),
      ],
    });
    // Without held prompts or prefill, an unmounted cold tab still yields undefined so saveDrafts leaves it alone.
    expect(withUnsent(undefined, chat({ status: "cold", reopened: { draft: "saved before restart" } }))).toBeUndefined();
  });

  it("passes a clean queue to send for the first released prompt so it starts immediately instead of re-queueing", async () => {
    let tab = holdPrompt(chat(), "1", say("first"));
    tab = holdPrompt(tab, "2", say("second"));
    const { send, release } = running({ ...tab, status: "live", sessionId: "s" });
    await release();
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0]![1].started.queue).toEqual([]);
    expect(send.mock.calls[0]![1].started.running).toBe(false);
    expect(send.mock.calls[1]![1].started.running).toBe(true);
  });
});
