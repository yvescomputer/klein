import { describe, expect, it } from "vitest";
import {
  buildRemoteWorkspaceView,
  REMOTE_CHAT_PREFIX,
  REMOTE_PROJECT_PREFIX,
  REMOTE_TAB_PREFIX,
} from "../src/renderer/remote-workspace.js";
import type { ChatSummary, Project, RemoteWorkspaceSnapshot } from "../src/shared/ipc.js";
import { draftTab } from "../src/renderer/state.js";

describe("buildRemoteWorkspaceView", () => {
  const sample: RemoteWorkspaceSnapshot = {
    connectionId: "srv-omarchy",
    projects: [
      { name: "klein", path: "/home/yves/dev/klein" },
      { name: "empty-repo", path: "/home/yves/dev/empty-repo" },
    ],
    sessions: [
      {
        sessionId: "s-live",
        provider: "codex",
        status: "live",
        resumable: true,
        createdAt: 100,
        updatedAt: 300,
        cwd: "/home/yves/dev/klein",
        projectName: "klein",
        title: "Working thread",
        busy: true,
        pendingPermissions: 1,
      },
      {
        sessionId: "s-saved",
        provider: "claude",
        status: "ended",
        resumable: true,
        createdAt: 100,
        updatedAt: 200,
        cwd: "/home/yves/dev/klein",
        projectName: "klein",
        title: "Saved thread",
        pinned: true,
      },
      {
        sessionId: "s-archived",
        provider: "claude",
        status: "ended",
        resumable: true,
        createdAt: 50,
        updatedAt: 90,
        cwd: "/home/yves/dev/klein",
        projectName: "klein",
        title: "Archived thread",
        archived: true,
      },
    ],
  };

  it("projects remote projects and sessions into Klein's native Project, ChatSummary, and Tab models without leaking local data", () => {
    const localProject: Project = {
      id: "local-proj",
      path: "/Users/ada/local",
      name: "local",
      color: "blue",
      createdAt: 1,
      lastOpenedAt: 9999,
    };
    const localTab = draftTab("local-proj", "local");
    const localChat: ChatSummary = {
      id: "local-chat",
      projectId: "local-proj",
      connectionId: "local",
      provider: "claude",
      title: "Local chat",
      createdAt: 1,
      updatedAt: 9999,
      messageCount: 2,
    };

    const view = buildRemoteWorkspaceView({
      connectionId: "srv-omarchy",
      workspace: sample,
      realProjects: [localProject],
      realChats: [localChat],
      realTabs: [localTab],
      remoteChatMap: {},
    });

    // Zero local items leak in
    expect(view.projects.map((p) => p.name)).toEqual(["klein", "empty-repo"]);
    expect(view.projects.every((p) => p.id.startsWith(REMOTE_PROJECT_PREFIX))).toBe(true);
    expect(view.chats.map((c) => c.title)).toEqual(["Saved thread", "Working thread", "Archived thread"]);
    expect(view.chats.every((c) => c.id.startsWith(REMOTE_CHAT_PREFIX))).toBe(true);

    // Sidebar gets all non-archived sessions
    expect(view.sidebarTabs.map((t) => t.title)).toEqual(["Working thread", "Saved thread"]);

    // Working + pending approval maps cleanly onto native Tab flags
    const liveTab = view.sidebarTabs[0]!;
    expect(liveTab.id.startsWith(REMOTE_TAB_PREFIX)).toBe(true);
    expect(liveTab.running).toBe(true);
    expect(liveTab.items).toHaveLength(1);
    expect(view.sessionByTabId.get(liveTab.id)).toBe("s-live");
    expect(view.sessionByChatId.get(liveTab.chatId!)).toBe("s-live");
  });

  it("recognizes a saved mirror after relaunch and refreshes it when opened from history", () => {
    const chat: ChatSummary = {
      id: "adopted", hostedSessionId: "s-live", projectId: "proj-1", connectionId: sample.connectionId,
      provider: "codex", title: "Earlier title", createdAt: 100, updatedAt: 250, messageCount: 3,
    };
    const view = buildRemoteWorkspaceView({
      connectionId: sample.connectionId, workspace: sample, realProjects: [], realChats: [chat],
      realTabs: [], remoteChatMap: {},
    });
    expect(view.chats).toHaveLength(3);
    expect(view.sessionByChatId.get(chat.id)).toBe("s-live");
    expect(view.sidebarTabs[0]!.chatId).toBe(chat.id);
  });

  it("reuses already-open adopted remote tabs and projects instead of duplicating them", () => {
    const adoptedProject: Project = {
      id: "proj-1",
      path: "/home/yves/dev/klein",
      name: "klein",
      color: "green",
      connectionId: "srv-omarchy",
      createdAt: 10,
      lastOpenedAt: 50,
    };
    const adoptedChat: ChatSummary = {
      id: "chat-1",
      projectId: "proj-1",
      connectionId: "srv-omarchy",
      provider: "codex",
      title: "Working thread",
      createdAt: 100,
      updatedAt: 250,
      messageCount: 4,
    };
    const openTab = {
      ...draftTab("proj-1", "srv-omarchy"),
      id: "tab-open-1",
      chatId: "chat-1",
      sessionId: "s-live",
      status: "live" as const,
      title: "Working thread",
    };

    const view = buildRemoteWorkspaceView({
      connectionId: "srv-omarchy",
      workspace: sample,
      realProjects: [adoptedProject],
      realChats: [adoptedChat],
      realTabs: [openTab],
      remoteChatMap: { "srv-omarchy:s-live": "chat-1" },
    });

    expect(view.projects.find((p) => p.path === "/home/yves/dev/klein")?.id).toBe("proj-1");
    expect(view.sidebarTabs.filter((t) => t.title === "Working thread")).toHaveLength(1);
    expect(view.sidebarTabs[0]!.id).toBe("tab-open-1");
    expect(view.sessionByTabId.has("tab-open-1")).toBe(false);
  });
});
