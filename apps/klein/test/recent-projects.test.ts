import { afterEach, describe, expect, it } from "vitest";
import { NO_PROJECT, type ChatSummary, type ConnectionInfo, type Project } from "../src/shared/ipc.js";
import { setGroupedProjects } from "../src/renderer/project-groups.js";
import { newChatOrder, nextInOrder, recentProjects } from "../src/renderer/recent-projects.js";
import { draftTab, type Tab } from "../src/renderer/state.js";

function project(id: string, extra: Partial<Project> = {}): Project {
  return { id, path: `/work/${id}`, name: id, color: "blue", createdAt: 0, lastOpenedAt: 0, ...extra };
}
function chat(id: string, projectId: string, updatedAt: number, extra: Partial<ChatSummary> = {}): ChatSummary {
  return { id, projectId, connectionId: "local", provider: "claude", title: id, createdAt: 0, updatedAt, messageCount: 2, ...extra };
}
function tab(chatId: string, projectId: string, openedAt?: number): Tab {
  return { ...draftTab(projectId, "local"), id: `tab-${chatId}`, chatId, status: "live", ...(openedAt !== undefined ? { openedAt } : {}) };
}
const connection = (id: string, status: ConnectionInfo["status"] = "connected"): ConnectionInfo => ({ id, kind: id === "local" ? "local" : "remote", label: id, status });
const ids = (projects: Project[]) => projects.map((entry) => entry.id);

afterEach(() => setGroupedProjects([]));

describe("the project last used", () => {
  const projects = [project("a"), project("b"), project("c")];

  it("goes by when the user was in its chats, not by when an agent wrote", () => {
    const tabs = [tab("1", "a", 100), tab("2", "b", 300), tab("3", "c", 200)];
    // a's agent finished last, while the user was elsewhere.
    expect(ids(recentProjects(projects, tabs, [chat("1", "a", 900), chat("2", "b", 1), chat("3", "c", 1)], undefined))).toEqual(["b", "c", "a"]);
  });

  it("is the one of the chat in front, however short the visit", () => {
    expect(ids(recentProjects(projects, [tab("1", "a"), tab("2", "b", 300)], [], "tab-1"))[0]).toBe("a");
  });

  it("counts closed chats and those from a phone, but not the ones agents started", () => {
    const chats = [chat("1", "a", 100), chat("2", "b", 200), chat("3", "c", 900, { startedBy: "1" }), chat("4", "c", 800, { spawnedFrom: "1" }), chat("5", "c", 50)];
    expect(ids(recentProjects(projects, [], chats, undefined))).toEqual(["b", "a", "c"]);
  });

  it("ignores new-chat pages, so stepping through projects keeps their order", () => {
    const page = { ...draftTab("c", "local"), id: "page", openedAt: 999 };
    expect(ids(recentProjects(projects, [page, tab("1", "a", 100), tab("2", "b", 50)], [], "page"))).toEqual(["a", "b", "c"]);
  });

  it("goes by when the folder was opened while it has no chats, whether pinned or not", () => {
    const opened = [project("a", { pinned: true, lastOpenedAt: 1 }), project("b", { lastOpenedAt: 500 }), project("c", { lastOpenedAt: 999 })];
    expect(ids(recentProjects(opened, [], [chat("1", "c", 100)], undefined))).toEqual(["b", "c", "a"]);
  });
});

describe("where New chat goes", () => {
  it("ends without a project, which is all there is before a folder is opened", () => {
    expect(newChatOrder([project("a")], [connection("local")])).toEqual(["a", NO_PROJECT]);
    expect(newChatOrder([], [connection("local")])).toEqual([NO_PROJECT]);
  });

  it("leaves out projects on servers that were removed or refuse us, not on one that is reconnecting", () => {
    const list = [project("gone", { connectionId: "x" }), project("no", { connectionId: "blocked" }), project("back", { connectionId: "soon" })];
    expect(newChatOrder(list, [connection("local"), connection("blocked", "blocked"), connection("soon", "reconnecting")])).toEqual(["back", NO_PROJECT]);
  });

  it("offers a folder cloned on two machines once, where it was last used", () => {
    const repo = { roots: ["abc"], remotes: [] };
    const here = project("here", { path: "/work/app", repo });
    const there = project("there", { path: "/srv/app", repo, connectionId: "srv" });
    setGroupedProjects([here, there, project("b")]);
    const order = newChatOrder([there, project("b"), here], [connection("local"), connection("srv")]);
    expect(order).toEqual(["there", "b", NO_PROJECT]);
    // From the clone here, on to the next project.
    expect(nextInOrder(order, "here")).toBe("b");
  });

  it("steps to the one before, and round to the first", () => {
    const order = ["a", "b", NO_PROJECT];
    expect(["a", "b", NO_PROJECT, "elsewhere"].map((id) => nextInOrder(order, id))).toEqual(["b", NO_PROJECT, "a", "a"]);
    expect(nextInOrder([], "a")).toBeUndefined();
  });
});
