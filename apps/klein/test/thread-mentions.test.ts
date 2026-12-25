import { describe, expect, it } from "vitest";
import { threadContext } from "../src/main/thread-context.js";
import type { ChatRecord } from "../src/main/store.js";
import { buildComposerPayload, itemReferences, referenceItem, withContextItem } from "../src/renderer/composer-context.js";
import { activeToken } from "../src/renderer/composer-extras.js";
import { matchThreads, type ThreadOption } from "../src/renderer/thread-mentions.js";
import type { Project } from "../src/shared/ipc.js";
import { isReference, withQuotes } from "../src/shared/references.js";
import { promptTitle } from "../src/shared/title.js";

const PROJECTS: Project[] = [{ id: "p-app", path: "/home/me/app", name: "app", color: "blue", createdAt: 0, lastOpenedAt: 0 }];

function chat(id: string, patch: Partial<ChatRecord> = {}): ChatRecord {
  return {
    id,
    projectId: "p-app",
    connectionId: "local",
    provider: "claude",
    title: `Chat ${id}`,
    createdAt: 0,
    updatedAt: 0,
    transcript: [
      { role: "user", text: `hello from ${id}` },
      { role: "assistant", text: `done in ${id}` },
    ],
    ...patch,
  };
}

function lookup(chats: ChatRecord[]) {
  return {
    chat: (id: string) => chats.find((entry) => entry.id === id),
    project: (id: string) => PROJECTS.find((entry) => entry.id === id),
  };
}

describe("matchThreads", () => {
  const threads: ThreadOption[] = [
    { id: "a", title: "Fix the sidebar footer", project: "app", updatedAt: 3 },
    { id: "b", title: "Sidebar: manual project order", updatedAt: 1 },
    { id: "c", title: "Side chat for questions", updatedAt: 2 },
    { id: "d", title: "Inside the composer", updatedAt: 4 },
    { id: "self", title: "Sidebar polish", updatedAt: 5 },
  ];

  it("offers the newest few for a bare @, never the chat typing", () => {
    expect(matchThreads(threads, "", "self").map((thread) => thread.id)).toEqual(["d", "a", "c"]);
  });

  it("puts titles that start with the query first, then words that do, and skips the middle of words", () => {
    expect(matchThreads(threads, "side", "self").map((thread) => thread.id)).toEqual(["c", "b", "a"]);
    expect(matchThreads(threads, "SIDEBAR").map((thread) => thread.id)).toEqual(["self", "b", "a"]);
  });

  it("leaves a path to the files", () => {
    expect(matchThreads(threads, "src/side")).toEqual([]);
  });

  it("takes a quoted query with spaces and regex characters", () => {
    expect(matchThreads(threads, "the sidebar").map((thread) => thread.id)).toEqual(["a"]);
    expect(matchThreads([{ id: "x", title: "Why (again)?", updatedAt: 0 }], "(again")).toHaveLength(1);
  });

  it("is what an @ token asks for", () => {
    expect(activeToken('see @"the side', 14)).toEqual({ kind: "file", query: "the side", start: 4 });
  });
});

describe("thread references in the composer", () => {
  it("adds a chat once, and sends it as a reference without touching the text", () => {
    let items = withContextItem([], { kind: "thread-reference", thread: "t1", title: "Side chat" });
    items = withContextItem(items, { kind: "thread-reference", thread: "t1", title: "Side chat" });
    items = withContextItem(items, { kind: "message-reference", text: "quoted" });
    expect(items).toHaveLength(2);
    const input = buildComposerPayload(items, "same bug?");
    expect(input).toEqual({
      text: "> quoted\n\nsame bug?",
      attachments: [],
      shown: "same bug?",
      references: [{ thread: "t1", title: "Side chat" }, "quoted"],
    });
    // Main can still tell the quotes apart from what it adds for the thread.
    expect(input.text).toBe(withQuotes(input.shown ?? "", input.references ?? []));
  });

  it("comes back as the same chip from a closed tab or a queued prompt", () => {
    const items = withContextItem([], referenceItem({ thread: "t1", title: "Side chat" }));
    expect(items[0]).toMatchObject({ kind: "thread-reference", thread: "t1", title: "Side chat" });
    expect(itemReferences(items)).toEqual([{ thread: "t1", title: "Side chat" }]);
  });

  it("is accepted from the renderer only with an id and a title", () => {
    expect([{ thread: "t1", title: "x" }, { thread: "", title: "x" }, { thread: "t1" }].filter(isReference)).toEqual([
      { thread: "t1", title: "x" },
    ]);
  });

  it("titles a chat started from a reference alone after the chat it refers to", () => {
    expect(promptTitle("", [], [{ thread: "t1", title: "Side chat" }])).toBe("Side chat");
  });
});

describe("threadContext", () => {
  it("gives the agent the thread's latest messages with where it is", () => {
    const text = threadContext([{ thread: "t1", title: "old title" }], lookup([chat("t1", { title: "Side chat" })]), "self");
    expect(text).toContain("“Side chat” (thread id t1, project app, Claude Code)");
    expect(text).toContain('<message role="user">\nhello from t1\n</message>\n<message role="assistant">\ndone in t1\n</message>');
    expect(text).not.toContain("earlier ones");
  });

  it("keeps to the latest messages and clips long ones", () => {
    const transcript = Array.from({ length: 20 }, (_, index) => ({
      role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
      text: index === 19 ? "x".repeat(10_000) : `message ${index}`,
    }));
    const text = threadContext([{ thread: "t1", title: "t" }], lookup([chat("t1", { transcript })]));
    expect(text).toContain("12 earlier ones aren't shown");
    expect(text).not.toContain("message 11\n");
    expect(text).toContain("message 12");
    expect(text).toContain("more characters]");
    expect(text.length).toBeLessThan(6000);
  });

  it("says when a thread is gone or empty, and skips the chat itself and repeats", () => {
    const chats = [chat("self"), chat("t2", { transcript: [] })];
    const text = threadContext(
      [
        { thread: "self", title: "me" },
        { thread: "gone", title: "Old chat" },
        { thread: "t2", title: "Empty" },
        { thread: "t2", title: "Empty" },
      ],
      lookup(chats),
      "self",
    );
    expect(text).not.toContain("hello from self");
    expect(text).toContain("“Old chat”, which no longer exists");
    expect(text.match(/Nothing has been said in it yet/g)).toHaveLength(1);
  });

  it("is empty with no threads", () => {
    expect(threadContext([], lookup([]))).toBe("");
  });
});
