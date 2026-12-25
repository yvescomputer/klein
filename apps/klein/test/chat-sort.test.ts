import { describe, expect, it } from "vitest";
import { DEFAULT_CHAT_FILTER, NO_PROJECT, type ChatFilter, type ChatSummary, type Project } from "../src/shared/ipc.js";
import {
  arrangeTabs,
  filtering,
  holdGroups,
  holdOrder,
  listedOrder,
  moveProject,
  projectOrder,
  restoredFilter,
} from "../src/renderer/chat-sort.js";
import { draftTab, toPersisted, coldTab, type Tab } from "../src/renderer/state.js";

function tab(id: string, projectId: string, extra: Partial<Tab> = {}): Tab {
  return { ...draftTab(projectId, "local"), id, title: id, status: "live", chatId: `chat-${id}`, provider: "claude", ...extra };
}

function project(id: string, name = id): Project {
  return { id, path: `/work/${id}`, name, color: "blue", createdAt: 0, lastOpenedAt: 0 };
}

function chat(id: string, projectId: string, createdAt: number, updatedAt: number): ChatSummary {
  return { id: `chat-${id}`, projectId, connectionId: "local", provider: "claude", title: id, createdAt, updatedAt, messageCount: 1 };
}

const projects = [project("p", "Zeta"), project("q", "Alpha"), project("idle", "Beta")];
const order = ["p", "q", "idle"];

function arrange(
  tabs: Tab[],
  filter: ChatFilter = DEFAULT_CHAT_FILTER,
  chats: ChatSummary[] = [],
  activeTabId?: string,
  idle = false,
  pinnedProjects?: ReadonlySet<string>,
) {
  return arrangeTabs(
    tabs,
    { ...filter, idleProjects: idle && filter.idleProjects },
    {
      activeTabId,
      chats: new Map(chats.map((entry) => [entry.id, entry])),
      order,
      ...(pinnedProjects !== undefined ? { pinnedProjects } : {}),
    },
  ).map((group) => `${group.projectId}:${group.tabs.map((entry) => entry.id).join(",")}`);
}

describe("arrangeTabs with subthreads", () => {
  const family = [
    tab("old", "p", { openedAt: 50 }),
    tab("root", "p", { openedAt: 10 }),
    tab("sub", "p", { openedAt: 90, startedBy: "chat-root" }),
    tab("sub2", "p", { openedAt: 5, startedBy: "chat-root" }),
  ];

  it("keeps them under the chat that started them, the family placed by its newest", () => {
    expect(arrange(family)).toEqual(["p:root,sub,sub2,old"]);
  });

  it("lists one whose starter is filtered out as a chat of its own", () => {
    const mixed = family.map((entry) => (entry.id === "sub" ? { ...entry, provider: "codex" as const } : entry));
    expect(arrange(mixed, { ...DEFAULT_CHAT_FILTER, provider: "codex" })).toEqual(["p:sub"]);
  });
});

it("lists chats without a project together, outside project ordering", () => {
  const tabs = [tab("first", NO_PROJECT), tab("other", "q"), tab("pinned", NO_PROJECT, { pinned: true })];
  expect(projectOrder([], projects, tabs)).toEqual(["q", "p", "idle"]);
  expect(arrange(tabs)).toEqual(["q:other", `${NO_PROJECT}:pinned,first`]);
  expect(arrangeTabs([tabs[0]!], DEFAULT_CHAT_FILTER, { order: [], chats: new Map(), activeTabId: "first" }))
    .toMatchObject([{ projectId: NO_PROJECT, tabs: [{ id: "first" }] }]);
});

describe("arrangeTabs", () => {
  const tabs = [
    tab("a", "p", { openedAt: 10 }),
    tab("b", "p", { openedAt: 30 }),
    tab("c", "q", { openedAt: 20 }),
    tab("d", "q", { title: "Apple" }),
  ];
  const chats = [chat("a", "p", 1, 50), chat("b", "p", 2, 5), chat("c", "q", 3, 40), chat("d", "q", 4, 15)];

  it("puts the latest activity first in its project", () => {
    expect(arrange(tabs, undefined, chats)).toEqual(["p:a,b", "q:c,d"]);
  });

  it("never moves projects: they stay in the user's order", () => {
    const fresh = [tab("a", "p", { openedAt: 1 }), tab("c", "q", { openedAt: 99 })];
    expect(arrange(fresh).map((entry) => entry[0])).toEqual(["p", "q"]);
  });

  it("lists projects without chats in their place, unless filtered", () => {
    expect(arrange([tab("c", "q")], undefined, [], undefined, true)).toEqual(["p:", "q:c", "idle:"]);
    expect(arrange([tab("c", "q")], { provider: "claude", idleProjects: true }, [], undefined, true)).toEqual(["q:c"]);
  });

  it("puts pinned projects ahead of unpinned ones while keeping each partition's manual order", () => {
    expect(arrange([tab("a", "p"), tab("c", "q")], undefined, [], undefined, true, new Set(["idle", "q"]))).toEqual([
      "q:c",
      "idle:",
      "p:a",
    ]);
  });

  it("leads with a chat just made, which has no time yet", () => {
    const draft = { ...draftTab("p", "local"), id: "new" };
    expect(arrange([...tabs, draft], undefined, chats)).toEqual(["p:new,a,b", "q:c,d"]);
  });

  it("filters by agent, but always lists the chat on screen", () => {
    const mixed = [tab("one", "p"), tab("two", "q", { provider: "codex" })];
    const codex = { ...DEFAULT_CHAT_FILTER, provider: "codex" as const };
    expect(arrange(mixed, codex)).toEqual(["q:two"]);
    expect(arrange(mixed, codex, [], "one")).toEqual(["p:one", "q:two"]);
  });
});

describe("projectOrder", () => {
  it("keeps the saved order, then projects with chats as their tabs lie, then the rest", () => {
    const tabs = [tab("a", "q"), tab("b", "p")];
    expect(projectOrder(undefined, projects, tabs)).toEqual(["q", "p", "idle"]);
    expect(projectOrder(["idle", "gone", "p"], projects, tabs)).toEqual(["idle", "p", "q"]);
  });

  it("moves a project beside another", () => {
    expect(moveProject(["a", "b", "c"], "c", "a", false)).toEqual(["c", "a", "b"]);
    expect(moveProject(["a", "b", "c"], "a", "b", true)).toEqual(["b", "a", "c"]);
    expect(moveProject(["a", "b", "c"], "a", "missing", true)).toEqual(["a", "b", "c"]);
    expect(moveProject(["a", "b", "c"], "missing", "a", false)).toEqual(["a", "b", "c"]);
  });
});

describe("holdOrder", () => {
  it("keeps rows where they were, and new ones where the sort puts them", () => {
    expect(holdOrder(["b", "a", "c"], ["a", "b", "c"])).toEqual(["a", "b", "c"]);
    expect(holdOrder(["new", "b", "a"], ["a", "b"])).toEqual(["new", "a", "b"]);
    // One gone since: the rest close up in their old order.
    expect(holdOrder(["c", "a"], ["a", "b", "c"])).toEqual(["a", "c"]);
  });

  it("holds the rows in each project, but not the projects", () => {
    const context = { activeTabId: undefined, chats: new Map(), order: ["q", "p"] };
    const before = arrangeTabs([tab("a", "p", { openedAt: 2 }), tab("b", "p", { openedAt: 1 })], DEFAULT_CHAT_FILTER, context);
    const after = arrangeTabs([tab("a", "p", { openedAt: 2 }), tab("b", "p", { openedAt: 9 }), tab("c", "q")], DEFAULT_CHAT_FILTER, context);
    expect(holdGroups(after, listedOrder(before)).map((group) => `${group.key}:${group.tabs.map((entry) => entry.id).join(",")}`)).toEqual([
      "q:c",
      "p:a,b",
    ]);
  });
});

describe("restoredFilter", () => {
  it("defaults to every chat", () => {
    expect(restoredFilter(undefined)).toEqual(DEFAULT_CHAT_FILTER);
    expect(filtering(DEFAULT_CHAT_FILTER)).toBe(false);
  });

  it("keeps a saved filter and drops what this build doesn't know", () => {
    expect(restoredFilter({ provider: "codex", idleProjects: false })).toEqual({ provider: "codex", idleProjects: false });
    // An older build could also list only running chats, which no menu would undo now.
    expect(restoredFilter({ show: "running", provider: "bogus", idleProjects: true } as never)).toEqual(DEFAULT_CHAT_FILTER);
  });
});

describe("openedAt", () => {
  it("is saved with the layout and restored with the tab", () => {
    const [saved] = toPersisted([tab("a", "p", { openedAt: 42 })]);
    expect(saved?.openedAt).toBe(42);
    expect(coldTab(saved!, undefined).openedAt).toBe(42);
  });
});
