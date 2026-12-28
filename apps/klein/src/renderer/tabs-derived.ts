import type { PendingApproval } from "../shared/ipc.js";
import { askingUser, attentionLine, attentionOf, awaitingAnswer, isWaiting, openApprovals, openRequestIds } from "./attention.js";
import { awaitingApproval, type Tab } from "./state.js";
import { getTimelineMeta } from "./timeline.js";
import { lastResultLabel } from "./turn-result.js";
import { pendingApprovals } from "./workflow-state.js";

export interface TabsDerived {
  readonly tabs: readonly Tab[];
  /** Ordered tab ids joined by newline; rebuilt only when tab ids change. */
  readonly tabIdsKey: string;
  /** Bumped only when any tab's projectId changes (or tab count/order changes). */
  readonly projectIdsVersion: number;
  /** Bumped only when any persisted layout field of any tab changes. */
  readonly persistedVersion: number;
  /** Referentially stable tab array for memo(Sidebar): changes only when sidebar-visible fields change. */
  readonly sidebarTabs: Tab[];
  /** Serialized startedBy chatId -> attention string for ThreadChatsContext. */
  readonly threadAttention: string;
  /** True when any tab has an open approval/question card (including cold/computer cards). */
  readonly cardsAsking: boolean;
  /** Open approvals waiting on the user for main-process notification cleanup. */
  readonly approvals: PendingApproval[];
  /** Serialized approvals key (empty string when none). */
  readonly approvalsKey: string;
  /** True when any tab is awaiting an answer (for window title bullet). */
  readonly anyAwaiting: boolean;
  /** Tabs currently waiting on approval/question, for usePetEnvironment. */
  readonly petWaitingTabs: readonly Tab[];
  /** Bumped only when a non-running tab's visit-relevant state changes. */
  readonly noteTabsVersion: number;
}

function isEphemeralWorkflow(tab: Tab): boolean {
  return tab.workflow !== undefined && tab.workflow.runId === undefined;
}

function samePersistedTab(a: Tab, b: Tab): boolean {
  const ea = isEphemeralWorkflow(a);
  const eb = isEphemeralWorkflow(b);
  if (ea !== eb) return false;
  if (ea) return true;
  return (
    a.id === b.id &&
    a.projectId === b.projectId &&
    a.connectionId === b.connectionId &&
    a.chatId === b.chatId &&
    a.provider === b.provider &&
    a.workflow?.runId === b.workflow?.runId &&
    a.openedAt === b.openedAt &&
    (a.pinned === true) === (b.pinned === true) &&
    savedMode(a) === savedMode(b) &&
    savedAttention(a) === savedAttention(b)
  );
}

/** The permission the layout saves: the one picked for a chat that hasn't started. */
function savedMode(tab: Tab): Tab["draftMode"] {
  return tab.status === "draft" ? tab.draftMode : undefined;
}

/** What the layout saves of a reply nobody has read yet: that it is unread, and why. */
function savedAttention(tab: Tab): string {
  return tab.unread ? (attentionOf(tab) ?? "unread") : "";
}

/** What the row of a finished chat says it left behind. */
function unreadResult(tab: Tab): string | undefined {
  return tab.unread && !tab.running ? lastResultLabel(tab.items) : undefined;
}

function sameSidebarTab(a: Tab, b: Tab): boolean {
  return (
    a.id === b.id &&
    a.projectId === b.projectId &&
    a.connectionId === b.connectionId &&
    a.chatId === b.chatId &&
    a.provider === b.provider &&
    a.title === b.title &&
    a.status === b.status &&
    a.running === b.running &&
    a.ended === b.ended &&
    a.unread === b.unread &&
    a.openedAt === b.openedAt &&
    (a.pinned === true) === (b.pinned === true) &&
    a.startedBy === b.startedBy &&
    a.worktree?.branch === b.worktree?.branch &&
    a.execution?.id === b.execution?.id &&
    a.workflow?.phase === b.workflow?.phase &&
    (a.typed === true) === (b.typed === true) &&
    attentionOf(a) === attentionOf(b) &&
    // One request can follow another, and the files a turn changed are counted after it ended.
    attentionLine(a) === attentionLine(b) &&
    unreadResult(a) === unreadResult(b) &&
    awaitingApproval(a) === awaitingApproval(b)
  );
}

function threadAttentionEntry(tab: Tab): string | undefined {
  if (tab.startedBy === undefined || tab.chatId === undefined) return undefined;
  const attention = attentionOf(tab);
  return attention !== undefined ? `${tab.chatId}=${attention}` : undefined;
}

function computeThreadAttention(tabs: readonly Tab[]): string {
  const parts: string[] = [];
  for (let i = 0; i < tabs.length; i += 1) {
    const entry = threadAttentionEntry(tabs[i]!);
    if (entry !== undefined) parts.push(entry);
  }
  return parts.join("\n");
}

function tabAskingUser(tab: Tab): boolean {
  return tab.workflow !== undefined
    ? pendingApprovals(tab.workflow) > 0
    : getTimelineMeta(tab.items).pendingPermission !== undefined;
}

function approvalOwner(tab: Tab): string | undefined {
  return tab.workflow !== undefined ? tab.workflow.runId : tab.sessionId;
}

function sameOpenApprovalsTab(a: Tab, b: Tab): boolean {
  const aa = approvalOwner(a) !== undefined && awaitingAnswer(a);
  const ab = approvalOwner(b) !== undefined && awaitingAnswer(b);
  if (aa !== ab) return false;
  if (!aa) return true;
  if (approvalOwner(a) !== approvalOwner(b)) return false;
  const idsA = openRequestIds(a);
  const idsB = openRequestIds(b);
  return idsA.length === idsB.length && idsA.every((id, index) => id === idsB[index]);
}

function samePetWaitingTab(a: Tab, b: Tab): boolean {
  const ka = attentionOf(a);
  const kb = attentionOf(b);
  const wa = ka !== undefined && isWaiting(ka);
  const wb = kb !== undefined && isWaiting(kb);
  if (wa !== wb) return false;
  if (!wa) return true;
  return a.id === b.id && ka === kb && a.title === b.title;
}

function computePetWaitingTabs(tabs: readonly Tab[]): readonly Tab[] {
  let out: Tab[] | undefined;
  for (let i = 0; i < tabs.length; i += 1) {
    const tab = tabs[i]!;
    const kind = attentionOf(tab);
    if (kind !== undefined && isWaiting(kind)) {
      (out ??= []).push(tab);
    }
  }
  return out ?? EMPTY_TABS;
}

function sameNoteTab(a: Tab, b: Tab): boolean {
  const sa = a.chatId === undefined || a.running;
  const sb = b.chatId === undefined || b.running;
  if (sa !== sb) return false;
  if (sa) return true;
  return a.chatId === b.chatId && a.items === b.items && a.workflow === b.workflow;
}

const EMPTY_TABS: readonly Tab[] = [];

/**
 * Incrementally derives all whole-tab-list summaries `App` needs on render.
 *
 * When `tabs` has the same reference (e.g. switching active tab, opening a
 * panel) this is O(1). When a streaming delta replaces 1 tab out of hundreds,
 * unchanged tabs skip with a single pointer comparison (`===`) and zero string
 * or array allocations, and only the fields that actually changed recompute.
 */
export function deriveTabsSnapshot(prev: TabsDerived | undefined, tabs: Tab[]): TabsDerived {
  if (prev !== undefined && prev.tabs === tabs) return prev;

  if (prev !== undefined && prev.tabs.length === tabs.length) {
    let tabIdsChanged = false;
    let projectIdsChanged = false;
    let persistedChanged = false;
    let sidebarChanged = false;
    let threadAttentionChanged = false;
    let askingChanged = false;
    let approvalsChanged = false;
    let awaitingChanged = false;
    let petWaitingChanged = false;
    let noteTabsChanged = false;

    const prevTabs = prev.tabs;
    for (let i = 0; i < tabs.length; i += 1) {
      const a = prevTabs[i]!;
      const b = tabs[i]!;
      if (a === b) continue;
      if (!tabIdsChanged && a.id !== b.id) tabIdsChanged = true;
      if (!projectIdsChanged && a.projectId !== b.projectId) projectIdsChanged = true;
      if (!persistedChanged && !samePersistedTab(a, b)) persistedChanged = true;
      if (!sidebarChanged && !sameSidebarTab(a, b)) sidebarChanged = true;
      if (!threadAttentionChanged && threadAttentionEntry(a) !== threadAttentionEntry(b)) threadAttentionChanged = true;
      if (!askingChanged && tabAskingUser(a) !== tabAskingUser(b)) askingChanged = true;
      if (!approvalsChanged && !sameOpenApprovalsTab(a, b)) approvalsChanged = true;
      if (!awaitingChanged && awaitingAnswer(a) !== awaitingAnswer(b)) awaitingChanged = true;
      if (!petWaitingChanged && !samePetWaitingTab(a, b)) petWaitingChanged = true;
      if (!noteTabsChanged && !sameNoteTab(a, b)) noteTabsChanged = true;
    }

    if (
      !tabIdsChanged &&
      !projectIdsChanged &&
      !persistedChanged &&
      !sidebarChanged &&
      !threadAttentionChanged &&
      !askingChanged &&
      !approvalsChanged &&
      !awaitingChanged &&
      !petWaitingChanged &&
      !noteTabsChanged
    ) {
      return { ...prev, tabs };
    }

    const approvals = approvalsChanged ? openApprovals(tabs) : prev.approvals;
    return {
      tabs,
      tabIdsKey: tabIdsChanged ? tabs.map((tab) => tab.id).join("\n") : prev.tabIdsKey,
      projectIdsVersion: projectIdsChanged ? prev.projectIdsVersion + 1 : prev.projectIdsVersion,
      persistedVersion: persistedChanged ? prev.persistedVersion + 1 : prev.persistedVersion,
      sidebarTabs: sidebarChanged ? tabs : prev.sidebarTabs,
      threadAttention: threadAttentionChanged ? computeThreadAttention(tabs) : prev.threadAttention,
      cardsAsking: askingChanged ? askingUser(tabs) : prev.cardsAsking,
      approvals,
      approvalsKey: approvalsChanged ? (approvals.length === 0 ? "" : JSON.stringify(approvals)) : prev.approvalsKey,
      anyAwaiting: awaitingChanged ? tabs.some(awaitingAnswer) : prev.anyAwaiting,
      petWaitingTabs: petWaitingChanged ? computePetWaitingTabs(tabs) : prev.petWaitingTabs,
      noteTabsVersion: noteTabsChanged ? prev.noteTabsVersion + 1 : prev.noteTabsVersion,
    };
  }

  const approvals = openApprovals(tabs);
  const nextVersion = prev !== undefined ? 1 : 0;
  return {
    tabs,
    tabIdsKey: tabs.map((tab) => tab.id).join("\n"),
    projectIdsVersion: (prev?.projectIdsVersion ?? 0) + nextVersion,
    persistedVersion: (prev?.persistedVersion ?? 0) + nextVersion,
    sidebarTabs: tabs,
    threadAttention: computeThreadAttention(tabs),
    cardsAsking: askingUser(tabs),
    approvals,
    approvalsKey: approvals.length === 0 ? "" : JSON.stringify(approvals),
    anyAwaiting: tabs.some(awaitingAnswer),
    petWaitingTabs: computePetWaitingTabs(tabs),
    noteTabsVersion: (prev?.noteTabsVersion ?? 0) + nextVersion,
  };
}
