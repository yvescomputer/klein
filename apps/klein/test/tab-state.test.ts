import { describe, expect, it } from "vitest";
import {
  applyToTab,
  draftTab,
  dropDuplicateDrafts,
  enqueue,
  formatAge,
  groupTabs,
  handoffBlocker,
  initialTimeline,
  insertTab,
  isHeld,
  openFolderChats,
  pinProjectTabs,
  pinTab,
  pickProvider,
  replaceableDraft,
  restoreTab,
  sortChats,
  sortProjects,
  type QueuedPrompt,
  type Tab,
} from "../src/renderer/state.js";

import { codexQuestions } from "../src/main/codex-questions.js";
import { attentionOf } from "../src/renderer/attention.js";
import { codexQuestionReply, pendingPermission, resolvePermission, restoreTimeline } from "../src/renderer/timeline.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe("context handoff", () => {
  const tab: Tab = {
    ...draftTab("project", "server"),
    status: "live", chatId: "chat", sessionId: "session", provider: "claude",
    model: "sonnet", effort: "high", mode: "read-only",
    items: [{ kind: "user", id: "prompt", text: "Keep this" }],
  };

  it("shows switches made from a phone while the desktop tab was closed", () => {
    const handoff = { from: "claude", to: "codex" } as const;
    const items = initialTimeline({
      timeline: tab.items,
      transcript: [
        { role: "user", text: "Keep this" },
        { role: "user", text: "Continue", handoff },
        { role: "assistant", text: "Ready" },
      ],
    });
    expect(items).toMatchObject([
      { kind: "user", text: "Keep this" },
      { kind: "notice", handoff, message: "Context handoff · Claude Code → Codex" },
      { kind: "user", text: "Continue" },
      { kind: "assistant", text: "Ready" },
    ]);
  });

  it("stages only the next send and lets the user return to the original model and effort", () => {
    const selected = pickProvider(tab, "codex");
    expect(selected).toMatchObject({ ...tab, handoff: { provider: "codex", model: null, effort: null } });
    expect(selected.items).toBe(tab.items);
    const changed = pickProvider(selected, "pi");
    expect(changed.handoff?.provider).toBe("pi");
    expect(pickProvider(changed, "claude")).toStrictEqual(tab);
  });

  it("stages an agent with its model and level in one step, and changes them the same way", () => {
    const models = [{ id: "gpt-6.3-astra", displayName: "GPT-6.3-Astra", reasoningEfforts: ["low", "high"] }];
    const selected = pickProvider(tab, "codex", { model: "gpt-6.3-astra", effort: "high", models });
    expect(selected.handoff).toEqual({ provider: "codex", model: "gpt-6.3-astra", effort: "high", models, effortSupported: true });
    expect(pickProvider(selected, "codex", { model: "gpt-6.2-sol" }).handoff).toMatchObject({ model: "gpt-6.2-sol", effort: null });
    expect(pickProvider(selected, "claude", { model: "any" })).toStrictEqual(tab);
  });

  it.each<Partial<Tab>>([
    { running: true },
    { queue: [{ turnId: "next", text: "wait", attachments: [] }] },
    { restoring: "undo" },
    { ended: true },
    { status: "starting" },
    { items: [{ kind: "subagent", id: "1", subId: "task", status: "running", items: [], startedAt: 0, background: true, native: true }] },
  ])("leaves a busy or unavailable session alone (%j)", (state) => {
    const unavailable = { ...tab, ...state };
    expect(handoffBlocker(unavailable)).toBeTruthy();
    expect(pickProvider(unavailable, "codex")).toBe(unavailable);
  });
});

describe("formatAge", () => {
  it("rounds down at every step", () => {
    expect(formatAge(30_000)).toBe("now");
    expect(formatAge(59 * MINUTE)).toBe("59m");
    expect(formatAge(100 * MINUTE)).toBe("1h");
    expect(formatAge(47 * HOUR)).toBe("1d");
    expect(formatAge(10 * DAY)).toBe("1w");
    expect(formatAge(45 * DAY)).toBe("1mo");
  });

  it("gives the same number with or without the suffix", () => {
    expect(formatAge(30_000, true)).toBe("just now");
    expect(formatAge(100 * MINUTE, true)).toBe("1h ago");
    expect(formatAge(10 * DAY, true)).toBe("1w ago");
  });
});

describe("groupTabs", () => {
  it("keys groups by project, so opening a tab doesn't re-key the groups after it", () => {
    const a = draftTab("a", "local");
    const b = draftTab("b", "local");
    const before = groupTabs([a, b]);
    const after = groupTabs(insertTab([a, b], draftTab("a", "local")));
    expect(before.map((group) => group.key)).toEqual(["a", "b"]);
    expect(after.map((group) => group.key)).toEqual(["a", "b"]);
    expect(after.map((group) => group.offset)).toEqual([0, 2]);
  });

  it("gives a project's second run of tabs a key of its own", () => {
    const tabs = [draftTab("a", "local"), draftTab("b", "local"), draftTab("a", "local")];
    expect(groupTabs(tabs).map((group) => group.key)).toEqual(["a", "b", "a#1"]);
  });
});

describe("openFolderChats", () => {
  const local = (projectId: string) => ({ projectId, connectionId: "local" });

  it("goes back to a folder's blank new chat rather than adding another", () => {
    const front = draftTab("long", "local");
    const beta = draftTab("beta", "local");
    const opened = openFolderChats([front, beta], front.id, [local("beta")], "high");
    expect(opened.tabs).toEqual([front, beta]);
    expect(opened.activeId).toBe(beta.id);
  });

  it("points the empty draft in front at the first folder when it has no blank chat", () => {
    const front = draftTab("long", "local");
    const chat = { ...draftTab("beta", "local"), status: "live" as const, chatId: "c1" };
    const opened = openFolderChats([front, chat], front.id, [local("beta")], "high");
    expect(opened.tabs.map((tab) => [tab.id, tab.projectId])).toEqual([
      [chat.id, "beta"],
      [front.id, "beta"],
    ]);
    expect(opened.activeId).toBe(front.id);
  });

  it.each<[string, Partial<Tab>]>([
    ["a typed prompt", { typed: true }],
    ["a failed first send", { error: "No agent" }],
  ])("leaves a draft in front with %s where it is", (_, extra) => {
    const front = { ...draftTab("alpha", "local"), ...extra };
    const opened = openFolderChats([front], front.id, [local("beta")], "high");
    expect(opened.tabs.map((tab) => [tab.id === front.id, tab.projectId])).toEqual([
      [true, "alpha"],
      [false, "beta"],
    ]);
    expect(opened.tabs[0]).toEqual(front);
    expect(opened.activeId).toBe(opened.tabs[1]?.id);
  });

  it("opens the rest in new chats on the default effort, the last in front", () => {
    const front = draftTab("long", "local");
    const opened = openFolderChats([front], front.id, [local("alpha"), local("beta")], "high");
    expect(opened.tabs.map((tab) => [tab.projectId, tab.effort])).toEqual([
      ["alpha", null],
      ["beta", "high"],
    ]);
    expect(opened.activeId).toBe(opened.tabs[1]?.id);
    // Opened again, alpha goes back to the chat it already has.
    const again = openFolderChats(opened.tabs, opened.activeId, [local("alpha")], "high");
    expect(again.tabs).toEqual(opened.tabs);
    expect(again.activeId).toBe(front.id);
  });

  it("leaves a draft on another machine alone", () => {
    const remote = draftTab("server-repo", "box");
    const opened = openFolderChats([remote], remote.id, [local("alpha")], null);
    expect(opened.tabs.map((tab) => [tab.projectId, tab.connectionId])).toEqual([
      ["server-repo", "box"],
      ["alpha", "local"],
    ]);
    expect(opened.activeId).toBe(opened.tabs[1]?.id);
  });
});


describe("shared device prompts", () => {
  const event = (type: "turn.queued" | "turn.started", turnId = "phone-turn") => {
    const base = { turnId, provider: "pi" as const, sessionId: "session", timestamp: 100, raw: undefined };
    return type === "turn.queued" ? { ...base, type, position: 1 } : { ...base, type };
  };
  const input = { role: "user" as const, text: "Sent from iOS" };

  it("shows a phone prompt in an open desktop tab, without duplicating local optimistic prompts", () => {
    const tab = draftTab("project", "local");
    const started = applyToTab(tab, event("turn.started"), true, input);
    expect(started.items.filter((item) => item.kind === "user")).toMatchObject([{ text: "Sent from iOS", turnId: "phone-turn" }]);
    const again = applyToTab(started, event("turn.started"), true, input);
    expect(again.items.filter((item) => item.kind === "user")).toHaveLength(1);
  });

  it("moves a queued phone prompt into the conversation only when its turn starts", () => {
    const tab = { ...draftTab("project", "local"), running: true };
    const queued = applyToTab(tab, event("turn.queued"), true, input);
    expect(queued.queue).toMatchObject([{ text: "Sent from iOS", turnId: "phone-turn" }]);
    expect(queued.items.filter((item) => item.kind === "user")).toHaveLength(0);
    const started = applyToTab(queued, event("turn.started"), true, input);
    expect(started.queue).toEqual([]);
    expect(started.items.filter((item) => item.kind === "user")).toHaveLength(1);
  });
});

describe("messages a Stop left waiting", () => {
  const prompt = (turnId: string, rest: Partial<QueuedPrompt> = {}): QueuedPrompt => ({ turnId, text: turnId, attachments: [], ...rest });
  const queued = (turnId: string, held?: true) => ({
    type: "turn.queued" as const, provider: "pi" as const, sessionId: "session", timestamp: 100, raw: undefined,
    turnId, position: 1, ...(held ? { held } : {}),
  });
  const chat: Tab = {
    ...draftTab("project", "local"), status: "live", chatId: "chat", sessionId: "session", provider: "claude",
    queue: [prompt("a"), prompt("b")],
  };

  it("are marked by the session, and unmarked when they are up next again", () => {
    const held = applyToTab(applyToTab(chat, queued("a", true), true), queued("b", true), true);
    expect(held.queue).toEqual([prompt("a", { held: true }), prompt("b", { held: true })]);
    expect(isHeld(held)).toBe(true);
    expect(handoffBlocker(held)).toBe("Send or remove the queued messages before switching agents.");
    const released = applyToTab(held, queued("a"), true);
    expect(released.queue).toEqual([prompt("a"), prompt("b", { held: true })]);
    expect(isHeld(released)).toBe(false);
    expect(applyToTab(released, queued("a"), true)).toBe(released);
  });

  it("no longer say they are at the next step once the agent gave them back", () => {
    const joining = { ...chat, running: true, queue: [prompt("a", { joining: true })] };
    // The first word of it can come after the agent's answer.
    expect(applyToTab(joining, queued("a"), true).queue).toEqual([prompt("a", { joining: true })]);
    expect(applyToTab(joining, { ...queued("a"), returned: true }, true).queue).toEqual([prompt("a")]);
    expect(applyToTab(joining, { ...queued("a", true), returned: true }, true).queue).toEqual([prompt("a", { held: true })]);
  });

  it("stand behind the user's next message, and ahead of another chat's", () => {
    const queue = [prompt("up next"), prompt("held", { held: true })];
    expect(enqueue(queue, prompt("mine")).map((entry) => entry.turnId)).toEqual(["up next", "mine", "held"]);
    expect(enqueue(queue, prompt("theirs", { from: { title: "Other chat" } })).map((entry) => entry.turnId))
      .toEqual(["up next", "held", "theirs"]);
  });

  it("come back as they were after a lost connection", () => {
    const { tab, dropped } = restoreTab(
      { ...chat, queue: [prompt("a"), prompt("b", { held: true })] },
      { sessionId: "session", running: false, queuedTurnIds: ["a", "b"], heldTurnIds: ["a"], settledTurnIds: [] },
      0,
    );
    expect(tab.queue).toEqual([prompt("a", { held: true }), prompt("b")]);
    expect(dropped).toEqual([]);
  });

  it("run as the replay says after a lost connection, each once", () => {
    const base = { provider: "codex" as const, sessionId: "session", timestamp: 100 };
    const result = (turnId: string, text: string) => ({ turnId, text, filesChanged: [], stopReason: "completed" as const });
    const streaming = applyToTab({ ...chat, local: false, running: true, queue: [prompt("b"), prompt("c"), prompt("never sent")] },
      { ...base, type: "message.delta", turnId: "a", text: "Half " }, true);
    const { tab, dropped } = restoreTab({ ...streaming, ended: true, lost: { reason: "", reattaching: true } }, {
      sessionId: "session", running: true, activeTurnId: "b", queuedTurnIds: ["c"], settledTurnIds: ["a"], replayed: true,
    }, 0);
    expect(dropped.map((entry) => entry.turnId)).toEqual(["never sent"]);
    expect(tab).toMatchObject({ ended: false, running: true });
    expect(tab.lost).toBeUndefined();
    const done = ([
      { ...base, type: "message.delta", turnId: "a", text: "done" },
      { ...base, type: "turn.completed", turnId: "a", result: result("a", "Half done") },
      { ...base, type: "turn.started", turnId: "b" },
      { ...base, type: "message.delta", turnId: "b", text: "Next" },
    ] as Parameters<typeof applyToTab>[1][]).reduce((at, event) => applyToTab(at, event, true), tab);
    expect(done.items.filter((item) => item.kind === "assistant" || item.kind === "user").map((item) => item.text))
      .toEqual(["Half done", prompt("b").text, "Next"]);
    expect(done.queue.map((entry) => entry.turnId)).toEqual(["c"]);
    expect(done.running).toBe(true);
  });
});

describe("local Codex async questions", () => {
  const tab: Tab = { ...draftTab("project", "local"), status: "live", provider: "codex", running: true };
  const base = { provider: "codex" as const, sessionId: "session", timestamp: 100, turnId: "t1" };
  const item = { type: "agentMessage", delivery: "async", id: "call_1", questions: [
    { title: "Which?", options: ["A", "B"] }, { title: "Why?", options: null },
  ] };
  const completed = { ...base, type: "message.completed" as const, text: "Which?\n- A\n- B\nWhy?" };
  const message = { ...completed, asyncQuestion: codexQuestions({ ...completed, raw: { params: { item } } })! };
  const result = { turnId: "t1", text: "Done", filesChanged: [] };

  it("replaces streamed text once and accepts a follow-up even after the turn finishes", () => {
    const streaming = applyToTab(tab, { ...base, type: "message.delta", text: "Which?" }, true);
    expect(pendingPermission(streaming.items)).toBeUndefined();
    const asked = applyToTab(streaming, message, true);
    expect(attentionOf(asked)).toBe("question");
    const replayed = applyToTab(asked, message, true);
    expect(replayed.items).toHaveLength(1);
    const ended = applyToTab(replayed, { ...base, type: "turn.completed", result: { ...result, stopReason: "completed" } }, false);
    expect(attentionOf(ended)).toBe("question");
    const card = pendingPermission(restoreTimeline(ended.items))!;
    expect(card.replyViaPrompt).toBe(true);
    expect(card.request.questions).toEqual([
      { id: "0", question: "Which?", options: [{ label: "A" }, { label: "B" }], allowOther: true },
      { id: "1", question: "Why?", options: [], allowOther: true },
    ]);
    const answers = { "0": ["B"], "1": ['It is "better"'] };
    expect(codexQuestionReply(card.request, answers)).toEqual({
      text: `<send_user_message_question_reply>\n${JSON.stringify([
        { question: "Which?", answer: "B" }, { question: "Why?", answer: answers["1"][0] },
      ])}\n</send_user_message_question_reply>`,
      shown: 'B\nIt is "better"', attachments: [],
    });
    expect(pendingPermission(resolvePermission(ended.items, card.request.id, { resolved: "allow", answers }))).toBeUndefined();
  });

  it("expires interrupted questions and leaves remote and subagent messages as text", () => {
    const asked = applyToTab(tab, message, true);
    const stopped = applyToTab(asked, { ...base, type: "turn.completed", result: { ...result, stopReason: "interrupted" } }, true);
    expect(stopped.items[0]).toMatchObject({ kind: "permission", expired: true });
    expect(applyToTab({ ...tab, local: false }, message, true).items[0]).toMatchObject({ kind: "assistant", text: message.text });
    expect(codexQuestions({ ...completed, subagentId: "child", raw: { params: { item } } })).toBeUndefined();
    for (const questions of [null, [], [{ title: "" }]]) {
      expect(codexQuestions({ ...completed, raw: { params: { item: { ...item, questions } } } })).toBeUndefined();
    }
  });
});

describe("turns the agent starts itself", () => {
  const base = { provider: "claude" as const, sessionId: "session", raw: undefined };

  it("goes on with the last prompt's work, running, and ends with the new turn", () => {
    const tab: Tab = {
      ...draftTab("project", "local"),
      status: "live",
      items: [
        { kind: "user", id: "u1", text: "Audit it in the background", at: 1_000, turnId: "t1", turnEndedAt: 5_000 },
        { kind: "assistant", id: "a1", text: "Started an agent.", streaming: false },
      ],
    };
    const started = applyToTab(tab, { ...base, type: "turn.started", turnId: "own", timestamp: 9_000 }, true);
    expect(started.running).toBe(true);
    expect(started.items[0]).not.toHaveProperty("turnEndedAt");
    const result = { turnId: "own", text: "Done", stopReason: "completed" as const, filesChanged: [] };
    const ended = applyToTab(started, { ...base, type: "turn.completed", turnId: "own", timestamp: 12_000, result }, true);
    expect(ended.running).toBe(false);
    expect(ended.items[0]).toMatchObject({ turnEndedAt: 12_000 });
  });
});

describe("pinning tabs and projects", () => {
  const makeTab = (id: string, projectId: string, pinned = false): Tab => ({
    ...draftTab(projectId, "local"),
    id,
    title: id,
    status: "live",
    chatId: `chat-${id}`,
    ...(pinned ? { pinned: true } : {}),
  });

  it("moves a pinned tab ahead of unpinned tabs in its project and back when unpinned", () => {
    const initial = [makeTab("a1", "a", true), makeTab("a2", "a"), makeTab("a3", "a"), makeTab("b1", "b")];
    const pinned = pinTab(initial, "a3", true);
    expect(pinned.map((tab) => [tab.id, tab.pinned])).toEqual([
      ["a1", true],
      ["a3", true],
      ["a2", undefined],
      ["b1", undefined],
    ]);

    const unpinned = pinTab(pinned, "a1", false);
    expect(unpinned.map((tab) => [tab.id, tab.pinned])).toEqual([
      ["a3", true],
      ["a1", undefined],
      ["a2", undefined],
      ["b1", undefined],
    ]);
  });

  it("reorders project groups when a project is pinned or unpinned", () => {
    const tabs = [makeTab("a1", "a"), makeTab("b1", "b"), makeTab("c1", "c")];
    const afterPinB = pinProjectTabs(tabs, "b", true, new Set(["b"]));
    expect(afterPinB.map((tab) => tab.id)).toEqual(["b1", "a1", "c1"]);

    const afterPinC = pinProjectTabs(afterPinB, "c", true, new Set(["b", "c"]));
    expect(afterPinC.map((tab) => tab.id)).toEqual(["b1", "c1", "a1"]);

    const afterUnpinB = pinProjectTabs(afterPinC, "b", false, new Set(["c"]));
    expect(afterUnpinB.map((tab) => tab.id)).toEqual(["c1", "b1", "a1"]);
  });

  it("inserts pinned tabs and pinned project groups in their partitions", () => {
    const tabs = [makeTab("a1", "a", true), makeTab("a2", "a"), makeTab("b1", "b")];
    const withPinnedInA = insertTab(tabs, makeTab("a3", "a", true), "a2");
    expect(withPinnedInA.map((tab) => tab.id)).toEqual(["a1", "a3", "a2", "b1"]);

    const withNewPinnedProject = insertTab(tabs, makeTab("p1", "p"), "b1", new Set(["p"]));
    expect(withNewPinnedProject.map((tab) => tab.id)).toEqual(["p1", "a1", "a2", "b1"]);
  });

  it("protects pinned drafts from replacement and deduplication", () => {
    const pinnedDraft: Tab = { ...draftTab("a", "local"), id: "d1", pinned: true };
    const blank: Tab = { ...draftTab("a", "local"), id: "d2" };
    expect(replaceableDraft(pinnedDraft)).toBe(false);
    expect(dropDuplicateDrafts([pinnedDraft, blank]).map((tab) => tab.id)).toEqual(["d1", "d2"]);
  });

  it("sorts pinned projects and chats before newer unpinned ones", () => {
    const projects = sortProjects([
      { id: "p1", path: "/a", name: "a", color: "blue", createdAt: 0, lastOpenedAt: 200 },
      { id: "p2", path: "/b", name: "b", color: "green", createdAt: 0, lastOpenedAt: 100, pinned: true },
    ]);
    expect(projects.map((project) => project.id)).toEqual(["p2", "p1"]);

    const chats = sortChats([
      { id: "c1", projectId: "p1", connectionId: "local", provider: "claude", title: "1", createdAt: 0, updatedAt: 200, messageCount: 1 },
      { id: "c2", projectId: "p1", connectionId: "local", provider: "claude", title: "2", createdAt: 0, updatedAt: 100, messageCount: 1, pinned: true },
    ]);
    expect(chats.map((chat) => chat.id)).toEqual(["c2", "c1"]);
  });
});

