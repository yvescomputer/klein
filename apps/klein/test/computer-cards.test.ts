import { describe, expect, it } from "vitest";
import { draftTab, placeComputerPrompts } from "../src/renderer/state.js";
import { computerPromptTitle } from "../src/renderer/timeline.js";
import type { Tab } from "../src/renderer/state.js";
import type { ChatSummary, ComputerPrompt } from "../src/shared/ipc.js";

const chat = (id: string, projectId = "p1"): ChatSummary => ({
  id,
  projectId,
  connectionId: "local",
  provider: "claude",
  title: `Chat ${id}`,
  createdAt: 0,
  updatedAt: 0,
  messageCount: 3,
});

const tabOf = (chatId: string, projectId = "p1"): Tab => ({ ...draftTab(projectId, "local"), chatId, status: "cold", title: `Chat ${chatId}` });

const card = (id: string, chatId: string): ComputerPrompt => ({ id, chatId, kind: "handoff", reason: "Log in to github.com" });

const cards = (tab: Tab | undefined) => (tab?.items ?? []).flatMap((item) => (item.kind === "permission" && item.computer ? [item.computer.id] : []));

describe("Klein Computer cards waiting in main", () => {
  it("go into their chats' tabs, marking the ones in the background", () => {
    const active = tabOf("c1");
    const other = tabOf("c2");
    const placed = placeComputerPrompts([active, other], [card("k1", "c1"), card("k2", "c2"), card("k3", "c2")], [chat("c1"), chat("c2")], active.id);
    expect(placed.map((tab) => tab.id)).toEqual([active.id, other.id]);
    expect(cards(placed[0])).toEqual(["k1"]);
    expect(placed[0]!.unread).toBe(false);
    expect(cards(placed[1])).toEqual(["k2", "k3"]);
    expect(placed[1]!.unread).toBe(true);
    // Placing them again (a reload, a tab restarting) adds nothing twice.
    expect(placeComputerPrompts(placed, [card("k2", "c2")], [], active.id).map(cards)).toEqual([["k1"], ["k2", "k3"]]);
  });

  it("open a tab in the background for a chat that has none, next to its project's", () => {
    const active = tabOf("c1");
    const elsewhere = tabOf("c9", "p2");
    const placed = placeComputerPrompts([active, elsewhere], [card("k1", "c3")], [chat("c3")], active.id);
    expect(placed).toHaveLength(3);
    const opened = placed[1]!;
    expect(opened).toMatchObject({ chatId: "c3", projectId: "p1", provider: "claude", title: "Chat c3", status: "cold", unread: true });
    expect(cards(opened)).toEqual(["k1"]);
    expect(placed[2]).toBe(elsewhere);
  });

  it("leave out cards of chats Klein does not know", () => {
    const tabs = [tabOf("c1")];
    expect(placeComputerPrompts(tabs, [card("k1", "gone")], [chat("c1")], tabs[0]!.id)).toBe(tabs);
  });
});

describe("an access card's question", () => {
  const access = (scope: "agent" | "user", platform?: "macos"): ComputerPrompt => ({
    id: "k1",
    chatId: "c1",
    kind: "access",
    app: { id: "com.apple.TextEdit", name: "TextEdit" },
    scope,
    ...(platform ? { platform } : {}),
  });

  it("names the agent's own copy on Linux, and the user's own app on macOS", () => {
    expect(computerPromptTitle(access("agent"))).toBe("Let the agent use TextEdit on its own desktop?");
    expect(computerPromptTitle(access("user"))).toBe("Let the agent act in your TextEdit window (buttons and fields only)?");
    expect(computerPromptTitle(access("user", "macos"))).toBe("Let the agent use TextEdit?");
  });
});
