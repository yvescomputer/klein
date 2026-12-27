import { NO_PROJECT, type ChatSummary, type ConnectionInfo, type Project } from "../shared/ipc.js";
import { groupOf } from "./project-groups.js";
import type { Tab } from "./state.js";

/**
 * When the user last used each project: the last time they stayed on one of
 * its chats. A chat they never opened here counts when something was last said
 * in it, unless an agent started it. `project.lastOpenedAt` can't say on its
 * own: it moves whenever a chat's agent starts, also at launch and for another
 * agent. New-chat pages don't count, or stepping through projects would
 * reorder them.
 */
function lastUsed(tabs: readonly Tab[], chats: readonly ChatSummary[], activeTabId: string | undefined): Map<string, number> {
  const used = new Map<string, number>();
  const note = (projectId: string, at: number) => {
    if (at > (used.get(projectId) ?? -Infinity)) used.set(projectId, at);
  };
  const visited = new Set<string>();
  for (const tab of tabs) {
    if (tab.chatId === undefined && tab.workflow === undefined) continue;
    const at = tab.id === activeTabId ? Infinity : tab.openedAt;
    if (at === undefined) continue;
    note(tab.projectId, at);
    if (tab.chatId !== undefined) visited.add(tab.chatId);
  }
  for (const chat of chats) {
    if (visited.has(chat.id) || chat.startedBy !== undefined || chat.spawnedFrom !== undefined) continue;
    note(chat.projectId, chat.updatedAt);
  }
  return used;
}

/** Projects by when the user last used them, then, for those without chats, by when the folder was opened. */
export function recentProjects(
  projects: readonly Project[],
  tabs: readonly Tab[],
  chats: readonly ChatSummary[],
  activeTabId: string | undefined,
): Project[] {
  const used = lastUsed(tabs, chats, activeTabId);
  const at = new Map(projects.map((project) => [project.id, used.get(project.id) ?? project.lastOpenedAt]));
  // Infinity less Infinity is not a number.
  const order = (a: number, b: number) => (a === b ? 0 : b > a ? 1 : -1);
  return [...projects].sort((a, b) => order(at.get(a.id)!, at.get(b.id)!));
}

/**
 * Where New chat goes, in order: `recent` without projects on servers that
 * were removed or refuse this computer, one folder for each project cloned on
 * several machines, then no project.
 */
export function newChatOrder(recent: readonly Project[], connections: readonly ConnectionInfo[]): string[] {
  const usable = new Set(connections.filter((entry) => entry.status !== "blocked" && entry.status !== "closed").map((entry) => entry.id));
  const seen = new Set<string>();
  const order: string[] = [];
  for (const project of recent) {
    if (project.connectionId !== undefined && !usable.has(project.connectionId)) continue;
    const group = groupOf(project.id);
    if (seen.has(group)) continue;
    seen.add(group);
    order.push(project.id);
  }
  return [...order, NO_PROJECT];
}

/** The one after `projectId`, round to the first again; the first when it isn't in the order. */
export function nextInOrder(order: readonly string[], projectId: string): string | undefined {
  const group = groupOf(projectId);
  return order[(order.findIndex((id) => groupOf(id) === group) + 1) % order.length];
}
