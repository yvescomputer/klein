import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { ProviderId } from "@klein-kit/core";
import { NO_PROJECT, type BranchInfo, type ChatFilter, type ChatSummary, type DirTarget, type PrState, type Project } from "../shared/ipc.js";
import { BranchLookups, type Branches } from "./branch-lookups.js";
import { MENU_SEPARATOR, type MenuEntry } from "./menu.js";
import { groupOf } from "./project-groups.js";
import {
  PROVIDER_LABELS,
  type Tab,
} from "./state.js";


const PR_LABELS: Record<PrState, string> = {
  none: "",
  open: "open",
  pending: "checks running",
  failing: "failing",
  merged: "merged",
  closed: "closed",
};

export function describeBranch(info: BranchInfo): string {
  const name = info.pr === "none"
    ? info.branch
    : `${info.branch} · PR${info.prNumber === undefined ? "" : ` #${info.prNumber}`} ${PR_LABELS[info.pr]}`;
  const notable = (info.checks ?? []).filter((check) => check.state !== "passed").map((check) => check.name);
  return notable.length > 0 ? `${name} · ${notable.slice(0, 4).join(", ")}` : name;
}

/**
 * Whether a chat's row wears its folder's branch badge. A worktree chat has
 * its own branch. Chats in the project folder share one checkout, so its PR
 * is only badged on those whose last turn was on that branch, not on every
 * chat in the project (nor on a draft).
 */
export function showsBranch(
  tab: Pick<Tab, "worktree">,
  chat: Pick<ChatSummary, "branch"> | undefined,
  branch: BranchInfo,
): boolean {
  if (tab.worktree !== undefined) return true;
  return branch.pr !== "none" && chat?.branch === branch.branch;
}

/** Chats in the project folder share its branch; a worktree chat has its own. */
export function branchKey(tab: Tab): string {
  return tab.execution?.cwd ?? tab.worktree?.path ?? `project:${tab.projectId}`;
}

/** Rows this close to the edge count as in sight, so a badge is there before its row is. */
const NEAR_PX = 120;

/** The rows of the list that can be seen. Measured when asked: watching them would cost something in every frame. */
function rowsInSight(list: HTMLElement): HTMLElement[] {
  return [...list.querySelectorAll<HTMLElement>("[data-tab-list]")].flatMap((scroller) => {
    // A drawer that is opening shows less of its rows than it will.
    const box = scroller.getBoundingClientRect();
    const around = scroller.parentElement!.getBoundingClientRect();
    const top = Math.max(box.top, around.top), bottom = Math.min(box.bottom, around.bottom);
    if (bottom <= top) return [];
    return [...scroller.querySelectorAll<HTMLElement>("[data-shelf-id]")].filter((row) => {
      const at = row.getBoundingClientRect();
      return at.bottom > top - NEAR_PX && at.top < bottom + NEAR_PX;
    });
  });
}

/** Badges wait this long for the restored chat, should its history never come. */
const FIRST_CHAT_MS = 4_000;

let showFirstChat: () => void;
const firstChat = new Promise<void>((resolve) => { showFirstChat = resolve; });

/** The window's first chat has its messages: work that only decorates the list may start. */
export function firstChatShown(): void {
  showFirstChat();
}

const whenIdle = () => new Promise<void>((resolve) => {
  if (typeof requestIdleCallback === "function") requestIdleCallback(() => resolve(), { timeout: 1_000 });
  else setTimeout(resolve, 0);
});

/**
 * Branch and PR state for the folders of the chats in sight, and of the active
 * one: one lookup per working tree, a few at a time. Refreshed each minute, as
 * a row comes into view, when the window regains focus, when a turn starts or
 * ends there (that's when an agent may have pushed or opened a PR) and when
 * the Changes panel commits, pushes, opens a PR or merges. Paused while the
 * sidebar or the window is hidden, and read afresh when it comes back.
 */
export function useBranches({ tabs, hidden, activeTabId, list, tabOf }: {
  tabs: readonly Tab[];
  hidden: boolean;
  activeTabId: string | undefined;
  /** Where the rows are, each with its `data-shelf-id`, in `data-tab-list` boxes. */
  list: RefObject<HTMLElement | null>;
  /** The chat a row stands for. */
  tabOf: (rowId: string) => Tab | undefined;
}): Branches {
  const [branches, setBranches] = useState<Branches>(new Map());
  const targets = useMemo(() => {
    const targets = new Map<string, DirTarget>();
    for (const tab of tabs) {
      if (!tab.local || tab.projectId === NO_PROJECT || tab.status === "draft" || tab.workflow !== undefined) continue;
      const key = branchKey(tab);
      if (targets.has(key)) continue;
      targets.set(key, (tab.execution || tab.worktree) && tab.chatId ? { projectId: tab.projectId, chatId: tab.chatId } : { projectId: tab.projectId });
    }
    return targets;
  }, [tabs]);
  const active = tabs.find((tab) => tab.id === activeTabId);
  const activeKey = active && branchKey(active);
  const latest = useRef({ targets, tabOf, activeKey });
  latest.current = { targets, tabOf, activeKey };

  const lookups = useRef<BranchLookups>();
  lookups.current ??= new BranchLookups({
    ask: (target) => window.klein.gitBranch(target),
    target: (key) => latest.current.targets.get(key),
    seen: () => {
      const { tabOf, activeKey } = latest.current;
      const keys = new Set(activeKey !== undefined ? [activeKey] : []);
      for (const row of list.current ? rowsInSight(list.current) : []) {
        const tab = tabOf(row.dataset["shelfId"]!);
        if (tab?.local) keys.add(branchKey(tab));
      }
      return keys;
    },
    publish: setBranches,
  });

  useEffect(() => {
    if (hidden) return;
    const asking = lookups.current!;
    let live = true;
    const start = () => { if (live && document.visibilityState !== "hidden") asking.start(); };
    void Promise.race([firstChat, new Promise((resolve) => setTimeout(resolve, FIRST_CHAT_MS))]).then(whenIdle).then(start);
    const onVisibility = () => (document.visibilityState === "hidden" ? asking.stop() : start());
    const onFocus = () => asking.refresh();
    const onGitChanged = () => {
      const { activeKey } = latest.current;
      if (activeKey !== undefined) asking.askNow(activeKey);
      asking.refresh();
    };
    const onMoved = () => asking.seenChanged();
    const onOpened = (event: TransitionEvent) => { if (event.propertyName === "height") onMoved(); };
    const nav = list.current;
    // Scrolling doesn't bubble. A drawer has all its rows in sight once it has opened.
    nav?.addEventListener("scroll", onMoved, { capture: true, passive: true });
    nav?.addEventListener("transitionend", onOpened);
    window.addEventListener("resize", onMoved);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onFocus);
    window.addEventListener("klein:git-changed", onGitChanged);
    return () => {
      live = false;
      asking.stop();
      nav?.removeEventListener("scroll", onMoved, { capture: true });
      nav?.removeEventListener("transitionend", onOpened);
      window.removeEventListener("resize", onMoved);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("klein:git-changed", onGitChanged);
    };
  }, [hidden]);

  // Rows come and go with every drawing of the list.
  useEffect(() => lookups.current!.seenChanged());

  const running = useRef<ReadonlyMap<string, string>>();
  useEffect(() => {
    const before = running.current;
    const now = new Map(tabs.filter((tab) => tab.running).map((tab) => [tab.id, branchKey(tab)]));
    running.current = now;
    if (before === undefined) return;
    const turned = [...now].filter(([id]) => !before.has(id)).concat([...before].filter(([id]) => !now.has(id)));
    for (const key of new Set(turned.map(([, key]) => key))) lookups.current!.askNow(key);
  }, [tabs]);

  useEffect(() => () => lookups.current?.dispose(), []);

  return branches;
}

/** Which agent's chats to list. Only worth asking with more than one to choose from (or one chosen before). */
export function agentMenu(filter: ChatFilter, providers: ProviderId[], onChange: (filter: ChatFilter) => void): MenuEntry[] {
  if (providers.length < 2 && filter.provider === undefined) return [];
  const { provider: _, ...anyAgent } = filter;
  return [
    { heading: "Agent" },
    { label: "Any agent", checked: filter.provider === undefined, radio: true, onSelect: () => onChange(anyAgent) },
    ...[...new Set([...providers, ...(filter.provider !== undefined ? [filter.provider] : [])])].map((value) => ({
      label: PROVIDER_LABELS[value],
      checked: filter.provider === value,
      radio: true,
      onSelect: () => onChange({ ...filter, provider: value }),
    })),
  ];
}

/**
 * The chats the sidebar lists, top to bottom, leaving out those in collapsed
 * groups (as the keyboard does): ⌘1–9 and ⌃PageDown go by what is shown.
 */
export function listedTabIds(): string[] {
  return [...listedRows().keys()];
}

function listedRows(): Map<string, HTMLElement> {
  const rows = new Map<string, HTMLElement>();
  for (const row of document.querySelectorAll<HTMLElement>('#chats-sidebar [data-tab-list] [role="tab"]')) {
    const id = row.dataset["tabId"];
    // With the projects open, a chat can be listed twice; where it comes first counts.
    if (id !== undefined && !rows.has(id) && row.closest('[aria-hidden="true"], [inert]') === null) rows.set(id, row);
  }
  return rows;
}

/**
 * Write on each row the digit that opens it with ⌘ or Ctrl: 1 to 8 from the
 * top, 9 on the last. On the rows themselves, so that what is shown is what
 * the keys count.
 */
export function numberRows(): () => void {
  const rows = [...listedRows().values()];
  const numbered = rows.length > 8 ? [...rows.slice(0, 8), rows.at(-1)!] : rows;
  numbered.forEach((row, index) => { row.dataset["digit"] = String(index + 1); });
  return () => { for (const row of numbered) delete row.dataset["digit"]; };
}

/** The projects open at the sidebar's foot, top to bottom. */
export function listedProjectIds(): string[] {
  const groups = [...document.querySelectorAll<HTMLElement>('#chats-sidebar .drawer-body[data-open="true"] [data-group-key]')];
  return groups.flatMap((group) => (group.dataset["groupKey"] !== undefined && group.dataset["groupKey"] !== NO_PROJECT ? [group.dataset["groupKey"]] : []));
}

/** The group's folder, and where else it is cloned. */
export function groupTitle(
  project: Project | undefined,
  projects: readonly Project[],
  serverLabel: (connectionId: string | undefined) => string | undefined,
): string {
  if (project === undefined) return "Project";
  const where = (member: Project) => serverLabel(member.connectionId) ?? "this computer";
  const others = projects.filter((entry) => entry.id !== project.id && groupOf(entry.id) === project.id);
  if (others.length === 0) return project.path;
  return [`${project.path} (${where(project)})`, ...others.map((member) => `${member.path} (${where(member)})`)].join("\n");
}
