import { useEffect, useRef, useState } from "react";
import type { ProviderId } from "@klein-kit/core";
import { NO_PROJECT, type BranchInfo, type ChatFilter, type ChatSummary, type DirTarget, type PrState, type Project } from "../shared/ipc.js";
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

const BRANCH_REFRESH_MS = 60_000;

/**
 * Branch and PR state for every local chat, one lookup per working tree.
 * Refreshed each minute, when the window regains focus, when a turn ends —
 * that's when an agent may have pushed or opened a PR — and when the Changes
 * panel commits, pushes, opens a PR or merges. Paused while the sidebar is
 * hidden, and read afresh when it comes back.
 */
export function useBranches(tabs: Tab[], hidden: boolean): ReadonlyMap<string, BranchInfo | null> {
  const [byKey, setByKey] = useState<ReadonlyMap<string, BranchInfo | null>>(new Map());
  const targets = new Map<string, DirTarget>();
  for (const tab of tabs) {
    if (!tab.local || tab.projectId === NO_PROJECT || tab.status === "draft" || tab.workflow !== undefined) continue;
    const key = branchKey(tab);
    if (targets.has(key)) continue;
    targets.set(key, (tab.execution || tab.worktree) && tab.chatId ? { projectId: tab.projectId, chatId: tab.chatId } : { projectId: tab.projectId });
  }
  const targetsRef = useRef(targets);
  targetsRef.current = targets;
  const signature = [...targets.keys(), "|", ...tabs.filter((tab) => tab.running).map((tab) => tab.id)].join("\n");

  useEffect(() => {
    if (hidden) return;
    let live = true;
    const load = () => {
      for (const [key, target] of targetsRef.current) {
        window.klein.gitBranch(target).then(
          (info) => {
            if (live) setByKey((current) => new Map(current).set(key, info));
          },
          () => undefined,
        );
      }
    };
    load();
    const timer = window.setInterval(load, BRANCH_REFRESH_MS);
    window.addEventListener("focus", load);
    window.addEventListener("klein:git-changed", load);
    return () => {
      live = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", load);
      window.removeEventListener("klein:git-changed", load);
    };
  }, [signature, hidden]);

  return byKey;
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
 * groups (as the keyboard does): ⌘1–9 and ⌃Tab go by what is shown.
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
