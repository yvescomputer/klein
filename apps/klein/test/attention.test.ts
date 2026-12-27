import { describe, expect, it } from "vitest";
import {
  attentionOf,
  attentionQueue,
  awaitingAnswer,
  markJump,
  nextAttention,
  notificationExcerpt,
  openApprovals,
  windowTitle,
} from "../src/renderer/attention.js";
import { markUnread, noteTabs, resetVisits } from "../src/renderer/chat-visits.js";
import { coldTab, draftTab, readOnActivation, toPersisted, type Tab } from "../src/renderer/state.js";

it("says a chat failed when its agent didn't start for a message sent and left", () => {
  const items = [{ kind: "user" as const, id: "u", text: "hi", at: 1, turnId: "t", turnEndedAt: 2 }];
  const tab: Tab = { ...draftTab("p", "local"), chatId: "c", status: "error", items, unread: true };
  expect(attentionOf(tab)).toBe("failed");
  expect(attentionOf({ ...tab, status: "live" })).toBe("done");
  expect(attentionOf({ ...tab, unread: false })).toBeUndefined();
});

describe("notificationExcerpt", () => {
  it("strips Markdown down to its words", () => {
    const reply = [
      "## Summary",
      "",
      "I **fixed** the `useComposer` bug in [composer.tsx](src/composer.tsx):",
      "",
      "- *one* change",
      "1. another",
      "> quoted",
      "```ts",
      "const x = 1;",
      "```",
    ].join("\n");
    expect(notificationExcerpt(reply)).toBe(
      "Summary I fixed the useComposer bug in composer.tsx: one change another quoted const x = 1;",
    );
  });

  it("keeps snake_case and arithmetic intact", () => {
    expect(notificationExcerpt("Renamed snake_case_name; 2 * 3 * 4 = 24")).toBe("Renamed snake_case_name; 2 * 3 * 4 = 24");
  });

  it("cuts long text at a word, never inside an emoji", () => {
    const long = `${"word ".repeat(40)}end`;
    const excerpt = notificationExcerpt(long, 22);
    expect(excerpt).toBe("word word word word…");
    const emoji = notificationExcerpt("🎉".repeat(30), 10);
    expect(Array.from(emoji)).toHaveLength(11);
    expect(emoji.endsWith("🎉…")).toBe(true);
  });
});

describe("unread chats", () => {
  const chat = {
    id: "chat", projectId: "p", connectionId: "local", provider: "claude", title: "Build",
    createdAt: 1, updatedAt: 2, messageCount: 2,
  } as const;
  function finished(turnOutcome?: "failed" | "limit"): Tab {
    return {
      ...draftTab("p", "local"), chatId: chat.id, provider: chat.provider, status: "live", unread: true,
      items: [
        { kind: "user", id: "u", text: "build", turnEndedAt: 2, ...(turnOutcome ? { turnOutcome } : {}) },
        { kind: "assistant", id: "a", text: "**Built** the\napp", streaming: false },
      ],
    };
  }

  it.each([
    [undefined, "done"], ["failed", "failed"], ["limit", "stopped"],
  ] as const)("keeps %s through two cold starts until opened", (outcome, expected) => {
    const [saved] = toPersisted([finished(outcome)]);
    const cold = coldTab(saved!, chat);
    expect(cold.items).toEqual([]);
    expect(attentionOf(cold)).toBe(expected);
    expect(toPersisted([cold])).toEqual([saved]);
    const again = coldTab(toPersisted([cold])[0]!, chat);
    const read = readOnActivation(again, "another");
    expect(attentionOf(read)).toBeUndefined();
    expect(toPersisted([read])[0]).toEqual({ id: again.id, projectId: "p", connectionId: "local", chatId: chat.id, provider: "claude" });
  });

  it("keeps a manual mark on the open chat until leaving and returning", () => {
    const front = { ...finished(), unread: false };
    const marked = markUnread(front);
    expect(attentionOf(marked)).toBe("done");
    expect(readOnActivation(marked, front.id)).toBe(marked);
    const restored = coldTab(toPersisted([marked])[0]!, chat);
    expect(readOnActivation(restored, front.id).unread).toBe(true);
    expect(readOnActivation(restored, "elsewhere").unread).toBe(false);
    expect(markUnread({ ...front, running: true }).unread).toBe(false);
    expect(markUnread(draftTab("p", "local")).unread).toBe(false);
  });

  it("recovers a cold chat's outcome on a manual mark without opening the history", () => {
    resetVisits();
    const read = { ...finished("failed"), unread: false };
    noteTabs([read]);
    const cold = coldTab(toPersisted([read])[0]!, chat);
    expect(attentionOf(cold)).toBeUndefined();
    expect(attentionOf(markUnread(cold))).toBe("failed");
    resetVisits();
  });
});

describe("window title", () => {
  const waiting = (): Tab => ({
    ...draftTab("p", "local"),
    title: "Fix the build",
    status: "live",
    running: true,
    items: [{ kind: "permission", id: "1", request: { id: "r1", title: "Run pnpm test" } as never }],
  });

  it("names the chat in front", () => {
    const tab = { ...draftTab("p", "local"), title: "Refactor" };
    expect(windowTitle([tab], tab)).toBe("Refactor — Klein");
    expect(windowTitle([], undefined)).toBe("Klein");
  });

  it("is marked while any chat waits on an approval", () => {
    const front = { ...draftTab("p", "local"), title: "Refactor" };
    const blocked = waiting();
    expect(awaitingAnswer(blocked)).toBe(true);
    expect(windowTitle([front, blocked], front)).toBe("● Refactor — Klein");
  });

  it("ignores approvals left over from a turn that ended", () => {
    const stale = { ...waiting(), running: false };
    expect(awaitingAnswer(stale)).toBe(false);
    const answered = { ...waiting(), items: [{ ...waiting().items[0]!, resolved: "allow" } as never] };
    expect(awaitingAnswer(answered)).toBe(false);
  });

  it("lists the open approvals by the chat that asks, so stale notifications can go", () => {
    const blocked = { ...waiting(), sessionId: "s1" };
    expect(openApprovals([blocked])).toEqual([{ owner: "s1", requestId: "r1" }]);
    expect(openApprovals([{ ...blocked, running: false }])).toEqual([]);
  });
});

describe("needs you", () => {
  let n = 0;
  const tab = (patch: Partial<Tab> = {}): Tab => ({
    ...draftTab("p", "local"),
    id: `t${(n += 1)}`,
    status: "live",
    ...patch,
  });
  const permission = (kind: string, resolved?: "allow") =>
    ({ kind: "permission", id: `i${(n += 1)}`, request: { id: `r${n}`, kind, title: "Run" }, ...(resolved ? { resolved } : {}) }) as never;
  const approval = (patch: Partial<Tab> = {}) => tab({ running: true, items: [permission("shell")], ...patch });
  const question = (patch: Partial<Tab> = {}) => tab({ running: true, items: [permission("question")], ...patch });
  const done = (patch: Partial<Tab> = {}) => tab({ unread: true, ...patch });
  const ended = (turnOutcome?: string) => (patch: Partial<Tab> = {}) =>
    tab({
      unread: true,
      items: [{ kind: "user", id: "u", text: "go", at: 1, turnEndedAt: 2, ...(turnOutcome ? { turnOutcome } : {}) } as never],
      ...patch,
    });
  const failed = ended("failed");

  it("names why a chat needs you", () => {
    expect(attentionOf(approval())).toBe("approval");
    expect(attentionOf(question())).toBe("question");
    expect(attentionOf(done())).toBe("done");
    expect(attentionOf(failed())).toBe("failed");
    expect(attentionOf(tab())).toBeUndefined();
  });

  it("says a turn cut short by a limit or an interrupt stopped, as the chat does", () => {
    expect(attentionOf(ended("limit")())).toBe("stopped");
    expect(attentionOf(ended("interrupted")())).toBe("stopped");
    expect(attentionOf(ended()())).toBe("done");
  });

  it("goes by the last turn: a retry that worked is done, not failed", () => {
    const retried = failed();
    retried.items = [...retried.items, { kind: "user", id: "u2", text: "again", at: 3, turnEndedAt: 4 } as never];
    expect(attentionOf(retried)).toBe("done");
  });

  it("clears once answered, and isn't done while still running", () => {
    expect(attentionOf(tab({ running: true, items: [permission("shell", "allow")] }))).toBeUndefined();
    expect(attentionOf(done({ running: true }))).toBeUndefined();
    // A card its failed turn left open isn't waiting on anyone.
    expect(attentionOf(tab({ running: false, items: [permission("shell")] }))).toBeUndefined();
  });

  it("queues approvals and questions first, then finished chats, each in tab order", () => {
    const tabs = [done(), approval(), tab(), failed(), question()];
    expect(attentionQueue(tabs).map((entry) => entry.tab.id)).toEqual([tabs[1]!.id, tabs[4]!.id, tabs[0]!.id, tabs[3]!.id]);
  });

  it("jumps to the first in line from a chat that doesn't need you", () => {
    const tabs = [tab(), done(), approval()];
    expect(nextAttention(tabs, tabs[0]!.id)?.tab.id).toBe(tabs[2]!.id);
    expect(nextAttention(tabs, undefined)?.tab.id).toBe(tabs[2]!.id);
  });

  it("walks the queue from a waiting chat and wraps around, never landing where it is", () => {
    const tabs = [approval(), approval(), done()];
    expect(nextAttention(tabs, tabs[0]!.id)?.tab.id).toBe(tabs[1]!.id);
    expect(nextAttention(tabs, tabs[1]!.id)?.tab.id).toBe(tabs[2]!.id);
    expect(nextAttention([tabs[0]!, tabs[1]!], tabs[1]!.id)?.tab.id).toBe(tabs[0]!.id);
    expect(nextAttention([tabs[0]!], tabs[0]!.id)).toBeUndefined();
    expect(nextAttention([tab()], undefined)).toBeUndefined();
  });

  it("goes on from a finished chat it just showed, though seeing it took it out of line", () => {
    const tabs = [approval(), done(), done(), done()];
    // The jump landed on the second finished chat, and showing it cleared its badge.
    const seen = { ...tabs[2]!, unread: false };
    const now = [tabs[0]!, tabs[1]!, seen, tabs[3]!];
    const mark = markJump(tabs, { tab: tabs[2]!, kind: "done" });
    // The approval was already waiting when the jump walked past it.
    expect(nextAttention(now, seen.id, mark)?.tab.id).toBe(tabs[3]!.id);
    // Without the last jump to go on, the line starts over.
    expect(nextAttention(now, seen.id)?.tab.id).toBe(tabs[0]!.id);
    // A last jump to some other chat says nothing about this one.
    expect(nextAttention(now, seen.id, markJump(tabs, { tab: tabs[1]!, kind: "done" }))?.tab.id).toBe(tabs[0]!.id);
  });

  it("puts an approval asked since the last jump ahead of the finished chats", () => {
    const x = done();
    const later = done();
    const before = [tab(), x, later];
    const mark = markJump(before, { tab: x, kind: "done" });
    const seen = { ...x, unread: false };
    // A starts waiting while the user is on X.
    const asking = approval();
    const now = [asking, seen, later];
    expect(nextAttention(now, seen.id, mark)?.tab.id).toBe(asking.id);
    // A new request in a chat that was already waiting counts too.
    const again = { ...asking, items: [...asking.items.map((item) => ({ ...(item as object), resolved: "allow" }) as never), permission("shell")] };
    const marked = markJump([asking, x, later], { tab: x, kind: "done" });
    expect(nextAttention([asking, seen, later], seen.id, marked)?.tab.id).toBe(later.id);
    expect(nextAttention([again, seen, later], seen.id, marked)?.tab.id).toBe(again.id);
  });

  it("goes through waiting chats alone when asked to", () => {
    const tabs = [approval(), done(), question(), failed()];
    expect(nextAttention(tabs, tabs[0]!.id, undefined, true)?.tab.id).toBe(tabs[2]!.id);
    expect(nextAttention(tabs, tabs[2]!.id, undefined, true)?.tab.id).toBe(tabs[0]!.id);
    expect(nextAttention(tabs, tabs[1]!.id, undefined, true)?.tab.id).toBe(tabs[0]!.id);
    // On the only one waiting, there is nowhere to go.
    expect(nextAttention([tabs[0]!, tabs[1]!], tabs[0]!.id, undefined, true)).toBeUndefined();
    expect(nextAttention([tabs[0]!, tabs[1]!], tabs[0]!.id)?.tab.id).toBe(tabs[1]!.id);
  });

  it("counts a workflow's open approval or question, and how its run ended", () => {
    const workflow = (patch: object) => ({ runId: "w", phase: "running", steps: [], log: [], ...patch }) as never;
    const waiting = tab({
      running: true,
      workflow: workflow({ steps: [{ items: [permission("shell")] }] }),
    });
    expect(attentionOf(waiting)).toBe("approval");
    // A read-only step can only ask questions.
    const asking = tab({
      running: true,
      workflow: workflow({ steps: [{ items: [permission("shell", "allow")] }, { items: [permission("question")] }] }),
    });
    expect(attentionOf(asking)).toBe("question");
    const broke = tab({ unread: true, workflow: workflow({ phase: "done", finished: { status: "failed" } }) });
    expect(attentionOf(broke)).toBe("failed");
    const canceled = tab({ unread: true, workflow: workflow({ phase: "done", finished: { status: "canceled" } }) });
    expect(attentionOf(canceled)).toBe("stopped");
    const finished = tab({ unread: true, workflow: workflow({ phase: "done", finished: { status: "completed" } }) });
    expect(attentionOf(finished)).toBe("done");
  });
});
