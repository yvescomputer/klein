import { afterEach, describe, expect, it } from "vitest";
import type { Project, RepoIdentity } from "../src/shared/ipc.js";
import { DEFAULT_CHAT_FILTER } from "../src/shared/ipc.js";
import { familyMemberOn, folderName, projectFamilies, sameRepo } from "../src/shared/project-families.js";
import { arrangeTabs, projectOrder } from "../src/renderer/chat-sort.js";
import { groupOf, setGroupedProjects } from "../src/renderer/project-groups.js";
import { afterClose, draftTab, groupTabs, insertTab, regroupTabs, visibleTabs, type Tab } from "../src/renderer/state.js";

const WEBSHOP: RepoIdentity = { roots: ["a".repeat(40)], remotes: ["github.com/me/webshop"] };

function project(id: string, path: string, extra: Partial<Project> = {}): Project {
  return { id, path, name: folderName(path), color: "blue", createdAt: 0, lastOpenedAt: 0, ...extra };
}

const local = project("local", "/home/me/Work/webshop", { repo: WEBSHOP, lastOpenedAt: 1 });
const server = project("server", "/root/webshop", { repo: WEBSHOP, connectionId: "cloud", lastOpenedAt: 5 });

describe("sameRepo", () => {
  it("takes a remote or a first commit in common", () => {
    expect(sameRepo(WEBSHOP, { roots: [], remotes: ["github.com/me/webshop"] })).toBe(true);
    expect(sameRepo(WEBSHOP, { roots: ["a".repeat(40)], remotes: [] })).toBe(true);
    expect(sameRepo(WEBSHOP, { roots: ["b".repeat(40)], remotes: ["github.com/me/other"] })).toBe(false);
    expect(sameRepo({ roots: [], remotes: [] }, { roots: [], remotes: [] })).toBe(false);
  });
});

describe("projectFamilies", () => {
  it("makes one project of a folder cloned on this computer and a server, headed by this computer's", () => {
    const families = projectFamilies([server, local]);
    expect(families).toEqual(new Map([["local", "local"], ["server", "local"]]));
    expect(familyMemberOn([server, local], families, "local", "cloud")).toBe(server);
    expect(familyMemberOn([server, local], families, "server", undefined)).toBe(local);
  });

  it("needs the same folder name and the same repository", () => {
    const renamed = project("renamed", "/root/webshop-prod", { repo: WEBSHOP, connectionId: "cloud" });
    const other = project("other", "/root/webshop", { repo: { roots: ["c".repeat(40)], remotes: [] }, connectionId: "cloud" });
    const plain = project("plain", "/root/webshop", { connectionId: "cloud" });
    for (const candidate of [renamed, other, plain]) expect(projectFamilies([local, candidate]).size).toBe(0);
  });

  it("never merges two folders on one machine, but takes one per server", () => {
    const clone = project("clone", "/home/me/old/webshop", { repo: WEBSHOP });
    const second = project("second", "/srv/webshop", { repo: WEBSHOP, connectionId: "attic" });
    const families = projectFamilies([local, clone, server, second]);
    expect(families.get("server")).toBe("local");
    expect(families.get("second")).toBe("local");
    expect(families.has("clone")).toBe(false);
  });

  it("heads a family of servers with the one opened last", () => {
    const second = project("second", "/srv/webshop", { repo: WEBSHOP, connectionId: "attic", lastOpenedAt: 9 });
    expect(projectFamilies([server, second]).get("server")).toBe("second");
  });
});

function tab(id: string, projectId: string, connectionId = "local", extra: Partial<Tab> = {}): Tab {
  return { ...draftTab(projectId, connectionId), id, title: id, status: "live", chatId: `chat-${id}`, provider: "claude", ...extra };
}

describe("tabs of a folder on several machines", () => {
  const solo = project("solo", "/home/me/Work/klein");
  const projects = [local, server, solo];
  afterEach(() => setGroupedProjects([]));

  it("are listed as one group under this computer's project", () => {
    setGroupedProjects(projects);
    const tabs = [tab("a", "local"), tab("k", "solo"), tab("b", "server", "cloud", { openedAt: 50 })];
    const order = projectOrder(undefined, projects, tabs);
    expect(order).toEqual(["local", "solo"]);
    const groups = arrangeTabs(tabs, DEFAULT_CHAT_FILTER, { activeTabId: undefined, chats: new Map(), order });
    expect(groups.map((group) => `${group.projectId}:${group.tabs.map((entry) => entry.id).join(",")}`)).toEqual([
      "local:a,b",
      "solo:k",
    ]);
    // The server's folder isn't offered as a project of its own when idle either,
    // and a saved order naming a member resolves to its family's head.
    const idleOrder = projectOrder(["server", "solo"], projects, []);
    expect(idleOrder).toEqual(["local", "solo"]);
    expect(arrangeTabs([], DEFAULT_CHAT_FILTER, { activeTabId: undefined, chats: new Map(), order: idleOrder }).map((group) => group.projectId)).toEqual([
      "local",
      "solo",
    ]);
  });

  it("are put in one run once the folders are found to be one, and new ones join it", () => {
    const tabs = [tab("a", "local"), tab("k", "solo"), tab("b", "server", "cloud", { pinned: true })];
    expect(regroupTabs(tabs)).toBe(tabs);
    setGroupedProjects(projects);
    const regrouped = regroupTabs(tabs);
    expect(regrouped.map((entry) => entry.id)).toEqual(["b", "a", "k"]);
    expect(groupTabs(regrouped).map((group) => group.key)).toEqual(["local", "solo"]);
    const added = insertTab(regrouped, tab("c", "server", "cloud"));
    expect(added.map((entry) => entry.id)).toEqual(["b", "a", "c", "k"]);
  });

  it("collapse and close as one group", () => {
    setGroupedProjects(projects);
    const tabs = [tab("a", "local"), tab("b", "server", "cloud"), tab("k", "solo")];
    expect(visibleTabs(tabs, new Set(["local"])).map((entry) => entry.id)).toEqual(["k"]);
    expect(afterClose(tabs, new Set(["a"]), "a").select?.id).toBe("b");
    expect(groupOf("server")).toBe("local");
  });
});
