// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { MessageStashProvider } from "../src/renderer/message-stash.js";
import { coldTab, draftTab, shouldMountTabPane } from "../src/renderer/state.js";

describe("shouldMountTabPane", () => {
  const cold = coldTab(
    { id: "tab-cold", projectId: "p1", connectionId: "local", chatId: "chat-1", provider: "claude" },
    {
      id: "chat-1",
      projectId: "p1",
      connectionId: "local",
      provider: "claude",
      title: "Earlier chat",
      createdAt: 1,
      updatedAt: 2,
      messageCount: 4,
    },
  );

  it("defers unvisited cold chat tabs that have no restored view or stash", () => {
    expect(shouldMountTabPane(cold, "tab-other", new Set(), false)).toBe(false);
  });

  it("mounts the active tab and keeps previously mounted tabs mounted", () => {
    expect(shouldMountTabPane(cold, cold.id, new Set(), false)).toBe(true);
    expect(shouldMountTabPane(cold, "tab-other", new Set([cold.id]), false)).toBe(true);
  });

  it("mounts tabs with restored drafts, stashes, drafts on start page, or workflows", () => {
    expect(shouldMountTabPane({ ...cold, reopened: { draft: "wip" } }, "tab-other", new Set(), false)).toBe(true);
    expect(shouldMountTabPane(cold, "tab-other", new Set(), true)).toBe(true);
    expect(shouldMountTabPane(draftTab("p1", "local"), "tab-other", new Set(), false)).toBe(true);
  });
});

describe("MessageStashProvider inactive memoization", () => {
  it("skips re-rendering inactive pane subtrees while re-rendering on activation transitions", () => {
    (globalThis as Record<string, unknown>)["IS_REACT_ACT_ENVIRONMENT"] = true;
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const renders = vi.fn();

    function Child({ value }: { value: number }) {
      renders(value);
      return <span>{value}</span>;
    }

    act(() => {
      root.render(
        <MessageStashProvider active={false} initial={[]} tabId="t1">
          <Child value={1} />
        </MessageStashProvider>,
      );
    });
    expect(renders).toHaveBeenCalledTimes(1);

    // Staying inactive skips reconciliation even with fresh children elements.
    act(() => {
      root.render(
        <MessageStashProvider active={false} initial={[]} tabId="t1">
          <Child value={2} />
        </MessageStashProvider>,
      );
    });
    expect(renders).toHaveBeenCalledTimes(1);

    // Activating reconciles with the latest subtree immediately.
    act(() => {
      root.render(
        <MessageStashProvider active={true} initial={[]} tabId="t1">
          <Child value={3} />
        </MessageStashProvider>,
      );
    });
    expect(renders).toHaveBeenCalledTimes(2);
    expect(renders).toHaveBeenLastCalledWith(3);

    act(() => root.unmount());
    host.remove();
  });
});
