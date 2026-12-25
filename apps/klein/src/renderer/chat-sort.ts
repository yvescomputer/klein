import type { ProviderId } from "@klein-kit/core";
import { DEFAULT_CHAT_FILTER, NO_PROJECT, PROVIDER_LABELS, type ChatFilter, type ChatSummary, type Layout, type Project } from "../shared/ipc.js";
import { groupOf } from "./project-groups.js";
import { withSubthreads, type Tab, type TabGroup } from "./state.js";

/** Whether the filter hides anything, for the note under an empty list. */
export function filtering(filter: ChatFilter): boolean {
  return filter.provider !== undefined || !filter.idleProjects;
}

/** The filter a saved layout asked for, with anything unknown (an older or newer build's) dropped. */
export function restoredFilter(saved: Layout["chatFilter"]): ChatFilter {
  if (saved === undefined || saved === null || typeof saved !== "object") return DEFAULT_CHAT_FILTER;
  const provider = typeof saved.provider === "string" && saved.provider in PROVIDER_LABELS ? saved.provider : undefined;
  return { ...(provider !== undefined ? { provider } : {}), idleProjects: saved.idleProjects !== false };
}

/**
 * Whether the filter lists a chat. The one on screen always is, so the list
 * never loses where the user is.
 */
export function shownTab(tab: Tab, filter: ChatFilter, activeTabId: string | undefined): boolean {
  if (tab.id === activeTabId) return true;
  return filter.provider === undefined || tab.provider === filter.provider;
}

/** Newer first; a tab with no time yet is a chat just made, so it leads. */
function timeOf(tab: Tab, chats: ReadonlyMap<string, ChatSummary>): number {
  return (tab.chatId !== undefined ? chats.get(tab.chatId)?.updatedAt : undefined) ?? tab.openedAt ?? Number.MAX_SAFE_INTEGER;
}

/** Pinned chats lead their project. */
function pinFirst(a: Tab, b: Tab): number {
  return Number(b.pinned === true) - Number(a.pinned === true);
}

/** The latest activity first, keeping a family together by its newest member. */
export function sortSidebarTabs(tabs: readonly Tab[], chats: ReadonlyMap<string, ChatSummary>): Tab[] {
  const time = new Map(tabs.map((tab) => [tab.id, timeOf(tab, chats)]));
  const byChat = new Map(tabs.flatMap((tab) => (tab.chatId !== undefined ? [[tab.chatId, tab] as const] : [])));
  const at = (tab: Tab) => time.get(tab.id) ?? 0;
  for (const tab of tabs) {
    const starter = tab.startedBy !== undefined ? byChat.get(tab.startedBy) : undefined;
    if (starter) time.set(starter.id, Math.max(at(starter), at(tab)));
  }
  return withSubthreads([...tabs].sort((a, b) => pinFirst(a, b) || at(b) - at(a)));
}

/**
 * Every project in the user's order. Projects are only ever moved by hand:
 * the saved order comes first, then any it doesn't name yet, those with
 * chats open as their tabs lie, then the rest as main lists them.
 * A folder cloned on several machines is listed once, under its family's head.
 */
export function projectOrder(
  saved: readonly string[] | undefined,
  projects: readonly Project[],
  tabs: readonly Tab[],
): string[] {
  const known = new Set(projects.map((project) => groupOf(project.id)));
  const order: string[] = [];
  const placed = new Set<string>();
  const add = (id: string) => {
    const head = groupOf(id);
    if (!known.has(head) || placed.has(head)) return;
    placed.add(head);
    order.push(head);
  };
  for (const id of saved ?? []) add(id);
  for (const tab of tabs) add(tab.projectId);
  for (const project of projects) add(project.id);
  return order;
}

/** `order` with `projectId` moved to just before (or after) `target`. */
export function moveProject(order: readonly string[], projectId: string, target: string, after: boolean): string[] {
  if (projectId === target || !order.includes(projectId)) return [...order];
  const rest = order.filter((id) => id !== projectId);
  const at = rest.indexOf(target);
  if (at < 0) return [...order];
  rest.splice(after ? at + 1 : at, 0, projectId);
  return rest;
}

/**
 * The sidebar's list: each project in the user's order (pinned projects ahead
 * of unpinned ones) with the chats it lists, filtered, the latest activity
 * first. A project with none listed shows only when the filter keeps projects
 * without chats; its group is empty.
 */
export function arrangeTabs(
  tabs: readonly Tab[],
  filter: ChatFilter,
  context: {
    activeTabId: string | undefined;
    chats: ReadonlyMap<string, ChatSummary>;
    order: readonly string[];
    pinnedProjects?: ReadonlySet<string>;
  },
): TabGroup[] {
  const byProject = new Map<string, Tab[]>();
  for (const tab of tabs) {
    if (!shownTab(tab, filter, context.activeTabId)) continue;
    const projectId = groupOf(tab.projectId);
    const listed = byProject.get(projectId);
    if (listed) listed.push(tab);
    else byProject.set(projectId, [tab]);
  }

  for (const [id, listed] of byProject) {
    byProject.set(id, sortSidebarTabs(listed, context.chats));
  }

  // Narrowed to some chats, an empty project is noise.
  const busy = new Set(tabs.map((tab) => groupOf(tab.projectId)));
  const idleShown = filter.idleProjects && filter.provider === undefined;
  const pinned = context.pinnedProjects;
  const ordered =
    pinned !== undefined && pinned.size > 0
      ? [...context.order.filter((id) => pinned.has(id)), ...context.order.filter((id) => !pinned.has(id))]
      : context.order;
  // The folderless group follows the projects and never enters their saved drag order.
  const groups = byProject.has(NO_PROJECT) ? [...ordered, NO_PROJECT] : ordered;
  return groups.flatMap((projectId, offset) => {
    const listed = byProject.get(projectId);
    if (listed !== undefined) return [{ projectId, key: projectId, tabs: listed, offset }];
    return idleShown && !busy.has(projectId) ? [{ projectId, key: projectId, tabs: [], offset }] : [];
  });
}

/** Agents with a chat open, for the filter's choices. */
export function openProviders(tabs: readonly Tab[]): ProviderId[] {
  return [...new Set(tabs.flatMap((tab) => (tab.provider !== undefined ? [tab.provider] : [])))];
}

/**
 * Keep rows where they were while the user is pointing into the list: the
 * ids in `previous` take back their old order in the slots they hold in
 * `fresh`, and ids new since then keep the slots `fresh` gave them.
 */
export function holdOrder(fresh: readonly string[], previous: readonly string[]): string[] {
  const now = new Set(fresh);
  const before = new Set(previous);
  const kept = previous.filter((id) => now.has(id));
  let next = 0;
  return fresh.map((id) => (before.has(id) ? kept[next++]! : id));
}

/** Each project's chats in the order they were drawn. */
export type ListedOrder = ReadonlyMap<string, readonly string[]>;

export function listedOrder(groups: readonly TabGroup[]): ListedOrder {
  return new Map(groups.map((group) => [group.key, group.tabs.map((tab) => tab.id)]));
}

/**
 * `groups` with their chats put back in the order they were drawn in (see
 * holdOrder). Projects aren't held: they only move when the user moves them.
 */
export function holdGroups(groups: readonly TabGroup[], previous: ListedOrder): TabGroup[] {
  return groups.map((group) => {
    const before = previous.get(group.key);
    if (before === undefined) return group;
    const byId = new Map(group.tabs.map((tab) => [tab.id, tab]));
    return { ...group, tabs: holdOrder([...byId.keys()], before).map((id) => byId.get(id)!) };
  });
}
