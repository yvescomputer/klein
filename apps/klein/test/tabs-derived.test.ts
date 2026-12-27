import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import { askingUser, openApprovals } from "../src/renderer/attention.js";
import { applySessionEventBatch, coldTab, draftTab, type Tab } from "../src/renderer/state.js";
import { deriveTabsSnapshot, type TabsDerived } from "../src/renderer/tabs-derived.js";
import { nextId } from "../src/renderer/timeline.js";

function makeWorkspaceTabs(count: number): Tab[] {
  const tabs: Tab[] = [];
  tabs.push({
    ...draftTab("p0", "local"),
    id: "tab-live",
    chatId: "chat-live",
    sessionId: "sess-live",
    provider: "claude",
    status: "live",
    running: true,
    title: "Streaming chat",
    items: [
      { kind: "user", id: nextId(), text: "Write a helper", at: 1, turnId: "t1" },
      { kind: "assistant", id: nextId(), text: "Start ", streaming: true },
    ],
  });
  for (let i = 1; i < count; i += 1) {
    const projectId = `p${i % 25}`;
    const chatId = `chat-${i}`;
    tabs.push(
      coldTab(
        { id: `tab-${i}`, projectId, connectionId: "local", chatId, provider: "claude" },
        {
          id: chatId,
          projectId,
          connectionId: "local",
          provider: "claude",
          title: `Chat ${i}`,
          createdAt: i,
          updatedAt: i * 10,
          messageCount: 2,
        },
      ),
    );
  }
  return tabs;
}

describe("deriveTabsSnapshot", () => {
  it("keeps every derived reference and version stable across streaming deltas on a 783-tab workspace", () => {
    let tabs = makeWorkspaceTabs(783);
    let derived: TabsDerived = deriveTabsSnapshot(undefined, tabs);
    const initial = derived;

    // Same tabs reference is O(1) identity
    expect(deriveTabsSnapshot(derived, tabs)).toBe(derived);

    const t0 = performance.now();
    for (let i = 0; i < 300; i += 1) {
      tabs = applySessionEventBatch(
        tabs,
        [
          {
            sessionId: "sess-live",
            event: {
              provider: "claude",
              sessionId: "sess-live",
              turnId: "t1",
              timestamp: i + 2,
              type: "message.delta",
              text: `tok${i} `,
            },
          },
        ],
        "tab-live",
      );
      derived = deriveTabsSnapshot(derived, tabs);
    }
    const elapsedMs = performance.now() - t0;

    expect(derived.sidebarTabs).toBe(initial.sidebarTabs);
    expect(derived.tabIdsKey).toBe(initial.tabIdsKey);
    expect(derived.projectIdsVersion).toBe(initial.projectIdsVersion);
    expect(derived.persistedVersion).toBe(initial.persistedVersion);
    expect(derived.threadAttention).toBe(initial.threadAttention);
    expect(derived.cardsAsking).toBe(false);
    expect(derived.approvals).toBe(initial.approvals);
    expect(derived.approvalsKey).toBe("");
    expect(derived.anyAwaiting).toBe(false);
    expect(derived.petWaitingTabs).toBe(initial.petWaitingTabs);
    expect(derived.noteTabsVersion).toBe(initial.noteTabsVersion);
    console.info(`[bench] deriveTabsSnapshot (300 frames x 783 tabs): ${elapsedMs.toFixed(2)}ms`);
  });

  it("updates only the affected fields when permissions, completion, title, or persisted metadata change", () => {
    let tabs = makeWorkspaceTabs(10);
    let derived = deriveTabsSnapshot(undefined, tabs);

    // Permission request flips askingUser, approvals, anyAwaiting, sidebarTabs, petWaitingTabs
    tabs = applySessionEventBatch(
      tabs,
      [
        {
          sessionId: "sess-live",
          event: {
            provider: "claude",
            sessionId: "sess-live",
            turnId: "t1",
            timestamp: 10,
            type: "permission.requested",
            request: { id: "req-1", kind: "shell", title: "Run tests" },
          },
        },
      ],
      "tab-live",
    );
    const afterPerm = deriveTabsSnapshot(derived, tabs);
    expect(afterPerm.cardsAsking).toBe(askingUser(tabs));
    expect(afterPerm.cardsAsking).toBe(true);
    expect(afterPerm.approvals).toEqual(openApprovals(tabs));
    expect(afterPerm.approvals).toHaveLength(1);
    expect(afterPerm.anyAwaiting).toBe(true);
    expect(afterPerm.petWaitingTabs).toHaveLength(1);
    expect(afterPerm.sidebarTabs).toBe(tabs);
    // Persisted layout & tab ids did not change
    expect(afterPerm.persistedVersion).toBe(derived.persistedVersion);
    expect(afterPerm.tabIdsKey).toBe(derived.tabIdsKey);
    expect(afterPerm.projectIdsVersion).toBe(derived.projectIdsVersion);
    expect(afterPerm.noteTabsVersion).toBe(derived.noteTabsVersion);

    // Turn completion updates noteTabsVersion and clears awaiting
    tabs = applySessionEventBatch(
      tabs,
      [
        {
          sessionId: "sess-live",
          event: {
            provider: "claude",
            sessionId: "sess-live",
            turnId: "t1",
            timestamp: 20,
            type: "turn.completed",
            result: { turnId: "t1", text: "done", stopReason: "completed", filesChanged: [] },
          },
        },
      ],
      "tab-live",
    );
    const afterDone = deriveTabsSnapshot(afterPerm, tabs);
    expect(afterDone.anyAwaiting).toBe(false);
    expect(afterDone.approvals).toEqual([]);
    expect(afterDone.noteTabsVersion).toBe(afterPerm.noteTabsVersion + 1);

    // Pinning bumps persistedVersion and sidebarTabs without bumping tabIdsVersion
    const pinnedTabs = tabs.slice();
    pinnedTabs[1] = { ...pinnedTabs[1]!, pinned: true };
    const afterPin = deriveTabsSnapshot(afterDone, pinnedTabs);
    expect(afterPin.persistedVersion).toBe(afterDone.persistedVersion + 1);
    expect(afterPin.sidebarTabs).toBe(pinnedTabs);
    expect(afterPin.tabIdsKey).toBe(afterDone.tabIdsKey);
    expect(afterPin.projectIdsVersion).toBe(afterDone.projectIdsVersion);

    // Moving project bumps projectIdsVersion and persistedVersion
    const movedTabs = pinnedTabs.slice();
    movedTabs[1] = { ...movedTabs[1]!, projectId: "p99" };
    const afterMove = deriveTabsSnapshot(afterPin, movedTabs);
    expect(afterMove.projectIdsVersion).toBe(afterPin.projectIdsVersion + 1);
    expect(afterMove.persistedVersion).toBe(afterPin.persistedVersion + 1);
  });

  it("saves the layout when a chat turns unread, or is read", () => {
    const tabs = makeWorkspaceTabs(3);
    const read = deriveTabsSnapshot(undefined, tabs);
    const marked = tabs.map((tab, index) => (index === 1 ? { ...tab, unread: true } : tab));
    const unread = deriveTabsSnapshot(read, marked);
    expect(unread.persistedVersion).not.toBe(read.persistedVersion);
    expect(unread.sidebarTabs).toBe(marked);
    const failed = deriveTabsSnapshot(unread, marked.map((tab, index) => (index === 1 ? { ...tab, unreadEnd: "failed" as const } : tab)));
    expect(failed.persistedVersion).not.toBe(unread.persistedVersion);
    expect(deriveTabsSnapshot(failed, tabs).persistedVersion).not.toBe(failed.persistedVersion);
  });

  it("draws the list again when a row's second line or its result changes, not for other news", () => {
    const ask = (requestId: string, command: string) => ({ kind: "permission", id: nextId(), request: { id: requestId, kind: "shell", title: "Run", command } }) as Tab["items"][number];
    const files = { kind: "changes", id: "c", turnId: "t", files: [{ path: "a" }], source: "git", restorable: false } as unknown as Tab["items"][number];
    const base = makeWorkspaceTabs(3);
    const [live, ...rest] = base as [Tab, ...Tab[]];
    const step = (from: Tab, to: Tab) => {
      const before = deriveTabsSnapshot(undefined, [from, ...rest]);
      return deriveTabsSnapshot(before, [to, ...rest]).sidebarTabs !== before.sidebarTabs;
    };
    const asking = { ...live, items: [ask("1", "pnpm test")] };
    expect(step(asking, { ...asking, items: [ask("2", "git push")] })).toBe(true);
    expect(step(asking, { ...asking, items: [...asking.items, { kind: "assistant", id: "a", text: "More", streaming: true }] })).toBe(false);
    const done = { ...live, running: false, unread: true };
    expect(step(done, { ...done, items: [...done.items, files] })).toBe(true);
    expect(step({ ...done, unread: false }, { ...done, unread: false, items: [...done.items, files] })).toBe(false);
  });
});
