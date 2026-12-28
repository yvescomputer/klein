import { noteRows } from "./saved-rows.js";
import type {
  AgentEvent,
  ModelInfo,
  PermissionMode,
  ProviderId,
  RateLimit,
  ReasoningEffort,
  Usage,
} from "@klein-kit/core";
import type {
  Attachment,
  ChatSummary,
  ThreadReport,
  ComputerPrompt,
  GitStatus,
  MessageOrigin,
  ConnectionInfo,
  PersistedTab,
  SavedWorkflowRun,
  Project,
  PromptInput,
  SessionRestored,
  StartSessionResult,
  TranscriptMessage,
  WorktreeInfo,
  WorkflowUpdate,
} from "../shared/ipc.js";
import { isPermissionMode, NO_PROJECT, PROVIDER_LABELS } from "../shared/ipc.js";
import type { ComposerContextItem } from "./composer-context.js";
import type { FoundMessage } from "./find.js";
import { groupOf } from "./project-groups.js";
import { addComputerPrompt, applyEvent, DETACHED, getTimelineMeta, legacyOrigin, nextId, pendingPermission, reopenTurn, restoreTimeline, settleTurn, type TimelineItem } from "./timeline.js";
import { lastTurnEnd } from "./attention.js";
import { applyWorkflowUpdate, restoredWorkflow, workflowTitle, type WorkflowState } from "./workflow-state.js";
import { sessionGone } from "../shared/sessions.js";

import type { Reference } from "../shared/references.js";
import { titleFrom } from "../shared/title.js";
export { awaitingApproval } from "./attention.js";
export { titleFrom };
export { PROVIDER_LABELS };

// Vendor words are carried by the brand mark rendered beside the name, so
// repeating them in the label just costs width. "gemini" and "gpt" stay —
// there they name the model family, not only who made it.
const VENDOR_PREFIXES = new Set(["anthropic", "claude", "openai", "google"]);

function modelWord(word: string): string {
  if (/^o\d/.test(word)) return word; // OpenAI writes its reasoning line lowercase.
  if (word === "gpt") return "GPT";
  if (/^\d/.test(word)) return word;
  return word[0]!.toUpperCase() + word.slice(1);
}

/**
 * Model ids arrive in whatever shape the provider uses — namespaced, hyphenated,
 * sometimes date-stamped. Render them the way a person would write them:
 * `anthropic/claude-sonnet-4-5-20250929` → `Sonnet 4.5`, `gpt-5.6-sol` → `GPT-5.6 Sol`.
 */
export function formatModelName(id: string): string {
  const bare = id
    .slice(id.lastIndexOf("/") + 1)
    .replace(/[-_@](\d{8}|latest|preview)$/i, "");
  const parts = bare.split(/[-_]/).filter(Boolean);
  // Keep the vendor word when a bare version number would be left leading it
  // ("claude-3-5-haiku" reads as "Claude 3.5 Haiku", not "3.5 Haiku").
  if (
    parts.length > 1 &&
    VENDOR_PREFIXES.has(parts[0]!.toLowerCase()) &&
    !/^\d/.test(parts[1]!)
  ) {
    parts.shift();
  }

  const words: string[] = [];
  for (const part of parts) {
    const previous = words[words.length - 1];
    if (previous !== undefined && /^\d/.test(part)) {
      // "4-5" is one version number; "gpt 5" is written "GPT-5".
      if (/^\d+(\.\d+)*$/.test(previous)) {
        words[words.length - 1] = `${previous}.${part}`;
        continue;
      }
      if (previous === "GPT") {
        words[words.length - 1] = `${previous}-${part}`;
        continue;
      }
    }
    words.push(modelWord(part));
  }
  return words.join(" ") || id;
}

/** Subsequence match, scored so tighter and earlier matches float up. 0 = no match. */
export function matchScore(query: string, text: string): number {
  if (!query) return 1;
  const haystack = text.toLowerCase();
  let index = -1;
  let gaps = 0;
  for (const char of query.toLowerCase()) {
    const next = haystack.indexOf(char, index + 1);
    if (next === -1) return 0;
    if (index >= 0) gaps += next - index - 1;
    index = next;
  }
  return 1000 - gaps - index;
}

/**
 * `draft` — a new-tab page, no chat yet. `cold` — a restored tab whose chat
 * is not running; activating it resumes the session. `live` — running.
 */
export type TabStatus = "draft" | "cold" | "starting" | "live" | "error";

export interface Tab {
  execution?: { id: string; cwd: string };
  executionHint?: import("../shared/machines.js").ExecutionHint;
  id: string;
  projectId: string;
  connectionId: string;
  chatId?: string;
  /** Assigned on first send for a chat without a project. */
  scratchDir?: string;
  provider?: ProviderId;
  sessionId?: string;
  title: string;
  status: TabStatus;
  error?: string;
  items: TimelineItem[];
  running: boolean;
  /** Only a fresh, successful turn can trigger a follow-up suggestion. */
  completedTurnId?: string;
  ended: boolean;
  /** A background result or a manual reminder. Cleared on the next visit. */
  unread: boolean;
  /** How it ended, while the chat's history is unloaded. */
  unreadEnd?: "failed" | "stopped";
  /** When the user last stayed on it; unset until they do. */
  openedAt?: number;
  mode: PermissionMode;
  /** A stored chat from before Klein kept its mode: `mode` is a placeholder until it runs. */
  modeUnknown?: true;
  model: string | null;
  modelChangeSupported: boolean;
  attachmentsSupported: boolean;
  /** `null` while discovery is running; the custom model field remains available. */
  models: ModelInfo[] | null;
  modelDiscoveryError?: string;
  /** A choice for the next send. Keep the running session's settings intact until then. */
  handoff?: {
    provider: ProviderId;
    model: string | null;
    models: ModelInfo[] | null;
    modelDiscoveryError?: string;
    effort: ReasoningEffort | null;
    effortSupported: boolean;
    fastMode?: boolean;
  };
  /** `null` leaves it to the provider. */
  effort: ReasoningEffort | null;
  effortSupported: boolean;
  /** Leave unset to inherit Codex's configured service tier. */
  fastMode?: boolean | undefined;
  /** How the agent takes a steered prompt: mid-turn ("native"), or by stopping the turn for it. */
  steering?: "native" | "emulated";
  /** Enter can put a message into the running turn without any risk of stopping it. */
  joinsTurns?: boolean;
  /** Prompts sent while a turn was running, waiting their turn. */
  queue: QueuedPrompt[];
  usage?: Usage;
  limits?: RateLimit[];
  /** Runs on this machine, so git, files and checkpoints are reachable. */
  local: boolean;
  worktree?: WorktreeInfo;
  /** What to put in the composer, e.g. a message being edited in a fork; cleared once it is there. */
  prefill?: Prefill;
  /** Opened from a search result: the match to show, until it has been. */
  found?: FoundMessage;
  /** Drafts only: the composer holds text that hasn't been sent. */
  typed?: boolean;
  /** Drafts only: start the chat in its own git worktree. */
  isolate?: boolean;
  /** Drafts only: the permission mode picked before the session exists. */
  draftMode?: PermissionMode;
  /** A subthread: the chat whose agent started it to work for it (start_thread); listed under that chat. */
  startedBy?: string;
  /** Drafts only: a top-level thread this chat's agent started as one of its own, which the new chat records. */
  spawnedFrom?: string;
  /** Drafts only: the pet (a folder in Klein's pets folder) this chat hatches; its agent may write there. */
  petStudio?: string;
  /** Drafts only: files attached before the session exists, staged under `draftAttachmentsId`. */
  draftContext?: ComposerContextItem[];
  /** A saved workflow run. */
  workflow?: WorkflowState;
  /** A restore is putting the chat's files back: to before this turn, or "undo" for undoing one. */
  restoring?: string;
  /**
   * The event stream stopped without the session ending (process died,
   * connection dropped). `reattaching` — main is waiting to pick the remote
   * session back up by itself; otherwise the tab offers Resume. `removed` —
   * its server was removed, so Resume waits for it to be added back.
   */
  lost?: { reason: string; reattaching: boolean; removed?: boolean };
  /** The agent no longer has this chat's session; starting it again goes on in a new one. */
  expired?: boolean;
  /**
   * Cold because its agent was ended for being idle, not because Klein
   * restarted: everything shown is still right, unless the chat no longer
   * has this many messages.
   */
  asleep?: { messages: number };
  /** Reopened after a close: what its pane held then, put back when the pane mounts. */
  reopened?: ReopenedView;
  /** Kept at the start of its project group and protected from bulk close. */
  pinned?: boolean;
}

/** A closed chat's unsent prompt, quoted replies and place in the conversation, for when it reopens. */
export interface ReopenedView {
  context?: ComposerContextItem[];
  draft?: string;
  references?: Reference[];
  /** Where the thread was scrolled; `pinned` was following the newest output. */
  scroll?: { top: number; pinned: boolean };
}

/** A prompt handed back to the composer: its text, files and quoted replies. */
export interface Prefill {
  text: string;
  /** Staged for this tab's chat, ready to send again. */
  attachments?: Attachment[];
  references?: Reference[];
  /** It comes back by itself, while the user may be typing: the focus and the caret stay where they are. */
  quiet?: boolean;
  nonce: number;
}

export interface QueuedPrompt {
  turnId: string;
  /** What was typed; the agent gets it with any quoted replies and expanded command. */
  text: string;
  attachments: Attachment[];
  references?: Reference[];
  from?: MessageOrigin;
  /** Sent before the chat's agent was up, and still here: what goes to it once it is (held-prompts.ts). */
  unsent?: { input: PromptInput; steer?: boolean; editing?: true };
  /** The agent has it, and reads it at the running turn's next step. */
  joining?: boolean;
  /** Stop left it waiting: it goes after the user's next message, or when they send it. */
  held?: true;
}

/** Add a prompt to the queue: ahead of what a Stop left waiting, unless another chat's agent sent it. */
export function enqueue(queue: readonly QueuedPrompt[], prompt: QueuedPrompt): QueuedPrompt[] {
  const held = prompt.from === undefined ? queue.findIndex((entry) => entry.held) : -1;
  return held < 0 ? [...queue, prompt] : queue.toSpliced(held, 0, prompt);
}

/** Its agent has stopped, and only the user can send on what is queued. */
export function isHeld(tab: Tab): boolean {
  return !tab.running && tab.queue.length > 0 && tab.queue.every((entry) => entry.held);
}

let tabCounter = 0;

export function newTabId(): string {
  tabCounter += 1;
  return `tab-${tabCounter}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Where a new chat's files wait until its first prompt starts it; never a chat's id. */
export function draftAttachmentsId(tabId: string): string {
  return `draft-${tabId}`;
}

/** Add a paired client's chat without replacing a draft, selecting it, or duplicating a live tab. */
export function placeHostedChat(tabs: Tab[], chat: ChatSummary, pinnedProjects?: ReadonlySet<string>): Tab[] {
  if (chat.archived || tabs.some((tab) => tab.chatId === chat.id)) return tabs;
  const tab = coldTab({
    id: newTabId(), chatId: chat.id, projectId: chat.projectId, connectionId: chat.connectionId,
  }, chat);
  return insertTab(tabs, { ...tab, unread: true }, undefined, pinnedProjects);
}

export function draftTab(projectId: string, connectionId: string): Tab {
  return {
    id: newTabId(),
    projectId,
    connectionId,
    title: "New chat",
    status: "draft",
    items: [],
    running: false,
    ended: false,
    unread: false,
    mode: "accept-edits",
    model: null,
    modelChangeSupported: false,
    attachmentsSupported: false,
    models: [],
    effort: null,
    effortSupported: false,
    queue: [],
    local: connectionId === "local",
  };
}

export function coldTab(persisted: PersistedTab, chat: ChatSummary | undefined): Tab {
  const provider = chat?.provider ?? persisted.provider;
  const unread = chat !== undefined && persisted.unread === true;
  const pinned = chat !== undefined ? chat.pinned === true : persisted.pinned === true;
  return {
    id: persisted.id,
    projectId: persisted.projectId,
    connectionId: chat?.connectionId ?? persisted.connectionId,
    ...(chat !== undefined ? { chatId: chat.id } : {}),
    ...(provider !== undefined ? { provider } : {}),
    title: chat?.title ?? "New chat",
    status: chat ? "cold" : "draft",
    items: [],
    running: false,
    ended: false,
    unread,
    ...(unread && persisted.unreadEnd ? { unreadEnd: persisted.unreadEnd } : {}),
    mode: chat ? chat.mode ?? "ask" : "accept-edits",
    ...(chat !== undefined && chat.mode === undefined ? { modeUnknown: true as const } : {}),
    ...(chat === undefined && isPermissionMode(persisted.mode) ? { draftMode: persisted.mode } : {}),
    model: chat?.model ?? null,
    modelChangeSupported: false,
    attachmentsSupported: false,
    models: [],
    effort: null,
    effortSupported: false,
    queue: [],
    local: (chat?.connectionId ?? persisted.connectionId) === "local",
    ...(chat?.worktree !== undefined ? { worktree: chat.worktree } : {}),
    ...(chat?.execution && { execution: chat.execution }),
    ...(persisted.openedAt !== undefined ? { openedAt: persisted.openedAt } : {}),
    ...(chat?.startedBy !== undefined ? { startedBy: chat.startedBy } : {}),
    ...(pinned ? { pinned: true } : {}),
  };
}

/** Projects ordered pinned first, then most recently opened first. */
export function sortProjects(projects: readonly Project[]): Project[] {
  return [...projects].sort(
    (a, b) => Number(b.pinned === true) - Number(a.pinned === true) || b.lastOpenedAt - a.lastOpenedAt,
  );
}

/** Stored chats ordered pinned first, then most recently updated first. */
export function sortChats(chats: readonly ChatSummary[]): ChatSummary[] {
  return [...chats].sort(
    (a, b) => Number(b.pinned === true) - Number(a.pinned === true) || b.updatedAt - a.updatedAt,
  );
}

/**
 * Whether a tab shows the new-chat page: a draft, and still while its first
 * message starts the session, so the prompt stays where it was typed until
 * the conversation can show it.
 */
export function onStartPage(tab: Tab): boolean {
  return tab.status === "draft" || (tab.status === "starting" && tab.chatId === undefined && tab.workflow === undefined);
}

/**
 * Whether a tab needs a mounted DOM pane right now. Unvisited background chat
 * tabs (especially hundreds of cold restored tabs at startup) wait to mount
 * until selected, unless they already carry a restored draft/scroll view or
 * stashed messages whose snapshots must stay live. Once visited, a tab stays
 * in `mountedIds` so switching back preserves scroll and composer state.
 */
export function shouldMountTabPane(
  tab: Tab,
  activeTabId: string | undefined,
  mountedIds: ReadonlySet<string>,
  hasRestoredStash: boolean,
): boolean {
  if (tab.id === activeTabId || mountedIds.has(tab.id)) return true;
  if (onStartPage(tab) || tab.workflow !== undefined) return true;
  if (hasRestoredStash || tab.reopened !== undefined) return true;
  return false;
}

export interface TabGroup {
  projectId: string;
  /** Stable React key: opening or closing a tab elsewhere must not remount the group. */
  key: string;
  tabs: Tab[];
  /** Index of the group's first tab in the flat list, for reorder math. */
  offset: number;
}

/** Contiguous runs of same-project tabs, the way Chrome renders tab groups. */
export function groupTabs(tabs: Tab[]): TabGroup[] {
  const groups: TabGroup[] = [];
  tabs.forEach((tab, index) => {
    const last = groups[groups.length - 1];
    const projectId = groupOf(tab.projectId);
    if (last && last.projectId === projectId) {
      last.tabs.push(tab);
      return;
    }
    // A project's tabs are normally one run; a second run (an old saved
    // layout) still needs a key of its own.
    const nth = groups.filter((group) => group.projectId === projectId).length;
    const key = nth === 0 ? projectId : `${projectId}#${nth}`;
    groups.push({ projectId, key, tabs: [tab], offset: index });
  });
  return groups;
}

/**
 * Each group's tabs in one run, pinned ones first, groups in the order they
 * first appear: what a folder found on a second machine needs, once its tabs
 * and the first machine's are one group. The same array when nothing moves.
 */
export function regroupTabs(tabs: Tab[]): Tab[] {
  const runs = new Map<string, Tab[]>();
  for (const tab of tabs) {
    const group = groupOf(tab.projectId);
    const run = runs.get(group);
    if (run) run.push(tab);
    else runs.set(group, [tab]);
  }
  const next = [...runs.values()].flatMap((run) => [
    ...run.filter((tab) => tab.pinned === true),
    ...run.filter((tab) => tab.pinned !== true),
  ]);
  return next.every((tab, index) => tab === tabs[index]) ? tabs : next;
}

/** Insert next to the project's existing tabs so every group and pin section stays contiguous. */
export function insertTab(
  tabs: Tab[],
  tab: Tab,
  after?: string,
  pinnedProjects?: ReadonlySet<string>,
): Tab[] {
  const next = [...tabs];
  const anchor = after !== undefined ? next.findIndex((entry) => entry.id === after) : -1;
  const group = groupOf(tab.projectId);
  const inGroup = (entry: Tab | undefined) => entry !== undefined && groupOf(entry.projectId) === group;
  let firstOfProject = -1;
  let lastOfProject = -1;
  let lastPinnedOfProject = -1;
  next.forEach((entry, index) => {
    if (!inGroup(entry)) return;
    if (firstOfProject < 0) firstOfProject = index;
    lastOfProject = index;
    if (entry.pinned === true) lastPinnedOfProject = index;
  });
  if (lastOfProject >= 0) {
    if (tab.pinned === true) {
      if (anchor >= 0 && inGroup(next[anchor]) && next[anchor]?.pinned === true) {
        next.splice(anchor + 1, 0, tab);
      } else if (lastPinnedOfProject >= 0) {
        next.splice(lastPinnedOfProject + 1, 0, tab);
      } else {
        next.splice(firstOfProject, 0, tab);
      }
      return next;
    }
    if (anchor >= 0 && inGroup(next[anchor])) {
      const insertAt = next[anchor]?.pinned === true ? Math.max(anchor, lastPinnedOfProject) + 1 : anchor + 1;
      next.splice(insertAt, 0, tab);
      return next;
    }
    next.splice(lastOfProject + 1, 0, tab);
    return next;
  }
  if (pinnedProjects?.has(group)) {
    let lastPinnedProjectTab = -1;
    next.forEach((entry, index) => {
      if (pinnedProjects.has(groupOf(entry.projectId))) lastPinnedProjectTab = index;
    });
    next.splice(lastPinnedProjectTab + 1, 0, tab);
    return next;
  }
  next.push(tab);
  return next;
}

/**
 * Pin or unpin a tab within its project group: pinning moves it to the end of
 * the group's pinned tabs; unpinning moves it to the start of the unpinned tabs.
 */
export function pinTab(tabs: Tab[], tabId: string, pinned: boolean): Tab[] {
  const target = tabs.find((tab) => tab.id === tabId);
  if (!target || (target.pinned === true) === pinned) return tabs;
  const group = groupTabs(tabs).find((entry) => entry.tabs.some((tab) => tab.id === tabId));
  if (!group) return tabs;
  const { pinned: _old, ...rest } = target;
  const updated: Tab = pinned ? { ...rest, pinned: true } : rest;
  const others = group.tabs.filter((tab) => tab.id !== tabId);
  const reordered = [
    ...others.filter((tab) => tab.pinned === true),
    updated,
    ...others.filter((tab) => tab.pinned !== true),
  ];
  return [
    ...tabs.slice(0, group.offset),
    ...reordered,
    ...tabs.slice(group.offset + group.tabs.length),
  ];
}

/**
 * Move a project's tab group when the project is pinned or unpinned: pinned
 * project groups sit ahead of unpinned ones.
 */
export function pinProjectTabs(
  tabs: Tab[],
  projectId: string,
  pinned: boolean,
  pinnedProjects: ReadonlySet<string>,
): Tab[] {
  const group = groupOf(projectId);
  const projectTabs = tabs.filter((tab) => groupOf(tab.projectId) === group);
  if (projectTabs.length === 0) return tabs;
  const rest = tabs.filter((tab) => groupOf(tab.projectId) !== group);
  const isPinned = (tab: Tab) => pinnedProjects.has(groupOf(tab.projectId));
  return [...rest.filter(isPinned), ...projectTabs, ...rest.filter((tab) => !isPinned(tab))];
}

/** A new chat's page, with or without a message begun on it. */
export function isNewChatPage(tab: Tab): boolean {
  return (
    tab.status === "draft"
    && tab.chatId === undefined
    // A first send that failed still shows its error; that page isn't blank.
    && tab.error === undefined
    && tab.workflow === undefined
  );
}

/** An untouched new-chat page for this project and machine, if one is open. */
export function blankDraft(tabs: Tab[], projectId: string, connectionId: string): Tab | undefined {
  return tabs.find((tab) => isNewChatPage(tab) && tab.projectId === projectId && tab.connectionId === connectionId);
}

/** A new-chat page with nothing on it to lose. */
export function emptyNewChatPage(tab: Tab): boolean {
  return isNewChatPage(tab) && replaceableDraft(tab) && !tab.draftContext?.length && tab.prefill === undefined && tab.petStudio === undefined;
}

/**
 * A new-chat page with nothing on it yet — no chat, no workflow, no typed
 * prompt — so opening something else from it can take its place.
 */
export function replaceableDraft(tab: Tab | undefined): boolean {
  return (
    tab?.status === "draft"
    && tab.chatId === undefined
    && tab.workflow === undefined
    && tab.typed !== true
    && tab.pinned !== true
  );
}

/** Restored tabs keep one blank draft per project and machine; the rest were stray clicks, unless something is typed there. */
export function dropDuplicateDrafts(tabs: Tab[]): Tab[] {
  const unpinned = tabs.filter((tab) => tab.pinned !== true);
  return tabs.filter(
    (tab) => tab.status !== "draft" || tab.pinned === true || tab.typed === true || !!tab.draftContext?.length || blankDraft(unpinned, tab.projectId, tab.connectionId) === tab,
  );
}

/**
 * Folders opened from a terminal (`klein <folder>…`), each in a chat. A
 * folder goes back to its blank new-chat page if it has one, as the + button
 * does; otherwise the first takes the draft in front if nothing is on it yet
 * (no prompt typed, no workflow, no failed send), and the rest get new
 * drafts, on `effort`, beside it. The last folder's chat ends up in front.
 */
export function openFolderChats(
  tabs: Tab[],
  activeId: string | undefined,
  folders: readonly { projectId: string; connectionId: string }[],
  effort: Tab["effort"],
  pinnedProjects?: ReadonlySet<string>,
): { tabs: Tab[]; activeId: string | undefined } {
  let next = tabs;
  let active = activeId;
  folders.forEach(({ projectId, connectionId }, index) => {
    const blank = blankDraft(next, projectId, connectionId);
    const front = next.find((tab) => tab.id === active);
    if (blank !== undefined) {
      active = blank.id;
    } else if (
      index === 0
      && front !== undefined
      && replaceableDraft(front)
      && front.error === undefined
      && front.connectionId === connectionId
    ) {
      // Re-inserted, so it joins its new project's group.
      next = insertTab(next.filter((tab) => tab.id !== front.id), { ...front, projectId }, undefined, pinnedProjects);
    } else {
      const tab = { ...draftTab(projectId, connectionId), effort };
      next = insertTab(next, tab, front?.id, pinnedProjects);
      active = tab.id;
    }
  });
  return { tabs: next, activeId: active };
}

/** Closing the tab would stop work in progress: a turn, queued prompts or a workflow. One still waiting for its agent to start hasn't left, and is kept like a draft. */
export function isBusy(tab: Tab): boolean {
  return (
    tab.running
    || tab.queue.some((entry) => entry.unsent === undefined)
    || tab.workflow?.phase === "running"
  );
}

/** Whether an agent with nothing to do can end without anything in its tab changing. The active tab never asks. */
export function canSleep(tab: Tab, unseenSince: number): boolean {
  return tab.status === "live" && !tab.ended && !isBusy(tab) && tab.chatId !== undefined && tab.workflow === undefined
    && tab.handoff === undefined && tab.restoring === undefined && tab.prefill === undefined && tab.lost === undefined
    && (tab.openedAt ?? 0) <= unseenSince;
}

/** Its agent ended for being idle: the tab stays as it is, and wakes like any cold one. */
export function sleepTab(tab: Tab, messages: number): Tab {
  const { sessionId: _ended, ...rest } = tab;
  return { ...rest, status: "cold", asleep: { messages } };
}

/** A chat to keep from starting by accident. One asleep was running until Klein ended it, so it counts as running. */
export function isCold(tab: Tab): boolean {
  return tab.status === "cold" && tab.asleep === undefined;
}

export function handoffBlocker(tab: Tab): string | undefined {
  if (tab.status === "starting" && tab.handoff) return "Switching agents…";
  if (tab.status !== "live" || tab.ended || !tab.chatId || !tab.sessionId || !tab.provider) {
    return "Resume this chat before switching agents.";
  }
  if (tab.restoring) return "Wait for the restore to finish before switching agents.";
  if (isHeld(tab)) return "Send or remove the queued messages before switching agents.";
  if (isBusy(tab) || pendingPermission(tab.items)) {
    return "Wait for this chat to finish or stop it before switching agents.";
  }
  if (getTimelineMeta(tab.items).runningSubagents > 0 && tab.items.some((item) =>
    item.kind === "subagent" && item.background && item.status === "running" && item.agentKind !== "thread")) {
    return "Wait for background work to finish before switching agents.";
  }
  return undefined;
}

/** A model picked together with its agent. */
export interface AgentChoice {
  model: string;
  effort?: ReasoningEffort | null;
  /** The agent's models as last heard, to name the pick by until it answers. */
  models?: ModelInfo[];
}

/** Picking the original provider cancels the preview, including its model and effort. */
export function pickProvider(tab: Tab, provider: ProviderId, choice?: AgentChoice): Tab {
  if (tab.status !== "live") return tab;
  if (provider === tab.provider) {
    const { handoff: _cancelled, ...rest } = tab;
    return rest;
  }
  if ((tab.handoff?.provider === provider && choice === undefined) || handoffBlocker(tab)) return tab;
  const models = choice?.models ?? null;
  return {
    ...tab,
    handoff: {
      provider,
      model: choice?.model ?? null,
      models,
      effort: choice?.effort ?? null,
      // Until the agent itself has answered, its models say whether they take a level.
      effortSupported: models?.some((model) => (model.reasoningEfforts?.length ?? 0) > 0) ?? false,
    },
  };
}

/**
 * A new draft when no tab is left: in the preferred project if it still
 * exists, else the most recent one, on the machine that folder is on.
 */
export function freshDraft(projects: Project[], prefer?: string): Tab {
  if (prefer === NO_PROJECT) return draftTab(NO_PROJECT, "local");
  const project = projects.find((entry) => entry.id === prefer) ?? projects[0];
  return draftTab(project?.id ?? NO_PROJECT, project?.connectionId ?? "local");
}

/**
 * The tabs left after closing `closing`, and the one to select if the active
 * tab was among them: the nearest survivor after it, else the nearest before,
 * staying in the closed tab's own group when it has tabs left, then
 * preferring open groups and tabs that are live or drafts — like collapsing,
 * closing shouldn't open a shut group or resume a chat nobody asked for.
 * Chats in `away`, settled or snoozed, are never selected.
 */
export function afterClose(
  tabs: Tab[],
  closing: ReadonlySet<string>,
  activeId: string | undefined,
  collapsed: ReadonlySet<string> = new Set(),
  away: ReadonlySet<string> = new Set(),
): { survivors: Tab[]; select?: Tab } {
  const survivors = tabs.filter((tab) => !closing.has(tab.id));
  if (activeId === undefined || !closing.has(activeId)) return { survivors };
  const at = tabs.findIndex((tab) => tab.id === activeId);
  const nearest = [...tabs.slice(at + 1), ...tabs.slice(0, at).reverse()]
    .filter((tab) => !closing.has(tab.id) && (tab.chatId === undefined || !away.has(tab.chatId)));
  const closed = tabs[at];
  const group = closed !== undefined ? groupOf(closed.projectId) : undefined;
  const select =
    nearest.find((tab) => groupOf(tab.projectId) === group && !isCold(tab))
    ?? nearest.find((tab) => groupOf(tab.projectId) === group)
    ?? nearest.find((tab) => !collapsed.has(groupOf(tab.projectId)) && !isCold(tab))
    ?? nearest.find((tab) => !collapsed.has(groupOf(tab.projectId)))
    ?? nearest[0];
  return select !== undefined ? { survivors, select } : { survivors };
}

/**
 * Where selection goes when the active tab's group is collapsed: the nearest
 * tab after the group, else before it, in a group that is still open. Tabs
 * that are already running or drafts win over cold ones, so collapsing never
 * resumes a chat nobody asked for unless there is nothing else to show.
 * `collapsed` already includes the group being shut.
 */
export function selectionOutside(
  tabs: Tab[],
  projectId: string,
  collapsed: ReadonlySet<string>,
): Tab | undefined {
  const group = groupOf(projectId);
  let last = -1;
  let first = -1;
  tabs.forEach((tab, index) => {
    if (groupOf(tab.projectId) !== group) return;
    if (first < 0) first = index;
    last = index;
  });
  const nearest = [...tabs.slice(last + 1), ...tabs.slice(0, Math.max(first, 0)).reverse()].filter(
    (tab) => groupOf(tab.projectId) !== group && !collapsed.has(groupOf(tab.projectId)),
  );
  return nearest.find((tab) => !isCold(tab)) ?? nearest[0];
}

/**
 * The tabs keyboard navigation (⌃PageDown, ⌘1–9) moves through: those you can
 * see. Tabs inside collapsed groups are passed over, as Chrome does, so
 * cycling neither springs groups open nor lands on hidden tabs.
 */
export function visibleTabs(tabs: Tab[], collapsed: ReadonlySet<string>): Tab[] {
  const shown = tabs.filter((tab) => !collapsed.has(groupOf(tab.projectId)));
  return shown.length > 0 ? shown : tabs;
}

/**
 * Groups collapsed when the app last quit, still worth keeping shut: their
 * project still exists and doesn't hold the tab being selected.
 */
export function restoredCollapsed(
  saved: readonly string[] | undefined,
  known: ReadonlySet<string>,
  activeProjectId: string | undefined,
): ReadonlySet<string> {
  return new Set((saved ?? []).filter((id) => known.has(id) && id !== activeProjectId));
}

/**
 * `/effort <level>`: "auto" (or "default") hands it back to the agent;
 * anything else has to be one of the levels this model offers. Undefined
 * means the argument isn't one.
 */
export function parseEffort(
  args: string,
  levels: readonly ReasoningEffort[],
): { effort: ReasoningEffort | null } | undefined {
  const wanted = args.trim().toLowerCase();
  if (wanted === "auto" || wanted === "default") return { effort: null };
  const effort = levels.find((level) => level === wanted);
  return effort !== undefined ? { effort } : undefined;
}

/** Clicking the front row again only focuses the prompt. A manual mark survives it. */
export function readOnActivation(tab: Tab, previousId: string | undefined): Tab {
  if (!tab.unread || tab.id === previousId) return tab;
  const { unreadEnd: _end, ...rest } = tab;
  return { ...rest, unread: false };
}

/** Keep the outcome with the reply even if the visits cache later evicts this chat. */
function persistedReply(tab: Tab): Pick<PersistedTab, "unread" | "unreadEnd"> {
  if (!tab.unread) return {};
  if (tab.running || tab.workflow) return { unread: true };
  const end = lastTurnEnd(tab);
  return { unread: true, ...(end !== "done" ? { unreadEnd: end } : {}) };
}

export function toPersisted(tabs: Tab[]): PersistedTab[] {
  return tabs.filter((tab) => tab.workflow === undefined || tab.workflow.runId !== undefined).map((tab) => ({
    id: tab.id,
    projectId: tab.projectId,
    connectionId: tab.connectionId,
    ...(tab.chatId !== undefined ? { chatId: tab.chatId } : {}),
    ...(tab.provider !== undefined ? { provider: tab.provider } : {}),
    ...(tab.workflow?.runId !== undefined ? { workflowRunId: tab.workflow.runId } : {}),
    ...persistedReply(tab),
    ...(tab.openedAt !== undefined ? { openedAt: tab.openedAt } : {}),
    ...(tab.pinned === true ? { pinned: true } : {}),
    // Lost, the chat would fall back to the default, which may allow more than was picked.
    ...(tab.status === "draft" && tab.draftMode !== undefined ? { mode: tab.draftMode } : {}),
  }));
}

/** A workflow tab reopened from its kept run; undefined when nothing of it is left. */
export function restoredWorkflowTab(persisted: PersistedTab, saved: SavedWorkflowRun | undefined): Tab | undefined {
  if (saved === undefined) return undefined;
  const workflow = restoredWorkflow(saved.state, saved.summary);
  if (workflow === undefined) return undefined;
  return {
    ...draftTab(persisted.projectId, persisted.connectionId),
    id: persisted.id,
    ...(persisted.openedAt !== undefined ? { openedAt: persisted.openedAt } : {}),
    title: titleFrom(workflowTitle(workflow.plan.goal)),
    status: "live",
    // One still going in main (nobody stopped it) settles through its own updates.
    running: workflow.phase === "running",
    unread: persisted.unread === true,
    workflow,
    ...(workflow.worktreeInfo !== undefined ? { worktree: workflow.worktreeInfo } : {}),
    ...(persisted.pinned === true ? { pinned: true } : {}),
  };
}

/** A pipelined first prompt may already be pending or recorded when start returns. */
export function bindFirstPrompt(
  tab: Tab,
  prompt: Extract<TimelineItem, { kind: "user" }> & { turnId: string },
  notices: TimelineItem[],
): Pick<Tab, "items" | "queue"> {
  const index = tab.items.findIndex((item) => item.kind === "user" && item.turnId === prompt.turnId);
  const items = [...tab.items];
  // Keep the optimistic metadata and the prompt's position ahead of any early reply.
  items.splice(index < 0 ? items.length : index, index < 0 ? 0 : 1, ...notices, prompt);
  return { items, queue: tab.queue.filter((entry) => entry.turnId !== prompt.turnId) };
}

/** Fold one session event into a tab: timeline items plus run/model state. */
export function applyToTab(tab: Tab, event: AgentEvent, active: boolean, input?: TranscriptMessage): Tab {
  if (input !== undefined && event.turnId !== undefined &&
      (event.type === "turn.queued" || event.type === "turn.started" || event.type === "turn.steered") &&
      !tab.queue.some((entry) => entry.turnId === event.turnId) &&
      !tab.items.some((item) => item.kind === "user" && item.turnId === event.turnId)) {
    tab = { ...tab, queue: enqueue(tab.queue, {
      turnId: event.turnId, text: input.text, attachments: input.attachments ?? [],
      ...(input.references !== undefined ? { references: input.references } : {}),
      ...(input.from !== undefined ? { from: input.from } : {}),
    }) };
  }
  const next: Tab = { ...tab, items: applyEvent(tab.items, event) };
  switch (event.type) {
    case "session.started":
      if (event.model !== undefined) next.model = event.model;
      // An older remote server still sends the agent's native mode names.
      if (isPermissionMode(event.mode)) next.mode = event.mode;
      // Claude Code says how it takes a steered prompt only once it runs.
      if (event.steering !== undefined && event.steering !== "native") {
        next.steering = "emulated";
        next.joinsTurns = false;
      }
      break;
    case "model.changed":
      next.model = event.model;
      break;
    case "mode.changed":
      // Also the agent's own changes, e.g. Claude leaving plan mode.
      if (isPermissionMode(event.mode)) next.mode = event.mode;
      break;
    case "turn.queued":
      // Said again when Stop leaves it waiting and when it no longer is, when the agent gives it back unread,
      // and when its words were edited, here or on another device.
      if (tab.queue.some((entry) => entry.turnId === event.turnId
        && (entry.held !== event.held || (event.returned && entry.joining) || (input !== undefined && entry.text !== input.text)))) {
        next.queue = tab.queue.map((entry) => {
          if (entry.turnId !== event.turnId) return entry;
          const { held: _held, joining, references, ...rest } = entry;
          const said = input !== undefined && input.text !== entry.text ? input : { text: entry.text, references };
          return {
            ...rest,
            text: said.text,
            ...(said.references !== undefined ? { references: said.references } : {}),
            ...(event.held ? { held: event.held } : {}),
            ...(joining && !event.returned ? { joining } : {}),
          };
        });
      }
      break;
    case "turn.started": {
      delete next.completedTurnId;
      next.running = true;
      // A queued prompt takes its place in the conversation once it starts.
      const queued = tab.queue.find((entry) => entry.turnId === event.turnId);
      if (queued) next.queue = tab.queue.filter((entry) => entry !== queued);
      const index = next.items.findLastIndex((item) => item.kind === "user" && item.turnId === event.turnId);
      if (queued && index < 0) {
        next.items = [
          ...next.items,
          {
            kind: "user",
            id: nextId(),
            text: queued.text,
            at: event.timestamp,
            ...(tab.local ? {} : { localAt: Date.now() }),
            turnId: queued.turnId,
            ...(queued.attachments.length > 0 ? { attachments: queued.attachments } : {}),
            ...(queued.references !== undefined ? { references: queued.references } : {}),
            ...(queued.from !== undefined ? { from: queued.from } : {}),
          },
        ];
        break;
      }
      // No prompt of ours: the agent started it itself, e.g. Claude taking up
      // a background agent's report. A remote replay seeds its prompt below.
      const last = next.items.at(-1);
      const seeded = !tab.local && last?.kind === "user" && last.turnId === undefined;
      if (input === undefined && !seeded && index < 0) {
        next.items = reopenTurn(next.items);
        break;
      }
      // A prompt sent while idle was stamped by this machine, but its turn
      // ends on the agent's clock, which on a server may run differently:
      // take the start from the server too, so "Worked for" uses one clock.
      if (tab.local) break;
      const prompt = next.items[index];
      if (prompt === undefined) {
        // Replayed after a relaunch: the prompt came back from the transcript
        // without its turn, and nothing of the turn was saved after it.
        const last = next.items.length - 1;
        const seeded = next.items[last];
        if (seeded?.kind === "user" && seeded.turnId === undefined && event.turnId !== undefined) {
          next.items = next.items.with(last, { ...seeded, at: event.timestamp, turnId: event.turnId });
        }
      } else if (prompt.kind === "user") {
        const { waiting: _delivered, ...rest } = prompt;
        next.items = next.items.with(index, {
          ...rest,
          at: event.timestamp,
          // A held prompt's wait for the server isn't the agent's work.
          localAt: prompt.waiting ? Date.now() : (prompt.localAt ?? prompt.at ?? Date.now()),
        });
      }
      break;
    }
    case "turn.steered": {
      // A steered prompt joins the running turn's conversation where the agent took it.
      const steered = tab.queue.find((entry) => entry.turnId === event.turnId);
      if (steered === undefined) break;
      next.queue = tab.queue.filter((entry) => entry !== steered);
      next.items = [
        ...next.items,
        {
          kind: "steer",
          id: nextId(),
          text: steered.text,
          at: event.timestamp,
          ...(tab.local ? {} : { localAt: Date.now() }),
          ...(steered.attachments.length > 0 ? { attachments: steered.attachments } : {}),
          ...(steered.references !== undefined ? { references: steered.references } : {}),
          ...(steered.from !== undefined ? { from: steered.from } : {}),
        },
      ];
      break;
    }
    case "turn.failed":
      if (event.error.code === "QUEUE_CANCELED") {
        next.queue = tab.queue.filter((entry) => entry.turnId !== event.turnId);
        break;
      }
      // The connection went, not the turn: it keeps running on its server.
      if (event.error.code === DETACHED) break;
      next.running = false;
      if (!active) next.unread = true;
      break;
    case "turn.completed":
      if (event.result.stopReason === "completed") next.completedTurnId = event.result.turnId;
      next.running = false;
      if (!active) next.unread = true;
      break;
    case "usage.updated":
      next.usage = { ...tab.usage, ...event.usage };
      if (tab.usage !== undefined && sameFields(tab.usage, next.usage)) next.usage = tab.usage;
      break;
    case "limits.updated":
      next.limits = event.limits;
      if (tab.limits?.length === event.limits.length && event.limits.every((limit, i) => sameFields(tab.limits![i]!, limit))) {
        next.limits = tab.limits;
      }
      break;
    case "session.error":
      next.running = false;
      if (sessionGone(event.error.message)) next.expired = true;
      break;
    case "session.ended":
      next.running = false;
      next.ended = true;
      break;
    default:
      break;
  }
  // The whole app renders for a new tab, so one that says nothing new stays the old one.
  return sameFields(tab, next) ? tab : next;
}

/** Whether two records hold the same values, one level deep. */
function sameFields<T extends object>(a: T, b: T): boolean {
  const keys = Object.keys(b) as (keyof T)[];
  return keys.length === Object.keys(a).length && keys.every((key) => Object.hasOwn(a, key) && Object.is(a[key], b[key]));
}

export interface SessionEventEnvelope {
  sessionId: string;
  event: AgentEvent;
  input?: TranscriptMessage;
}

/**
 * Fold a batch of events for one tab, coalescing consecutive `message.delta`,
 * `reasoning.delta` and `tool.output` runs so a burst of streamed tokens
 * performs one array copy instead of O(batch * items).
 */
export function applyEventsToTab(
  tab: Tab,
  batch: readonly { event: AgentEvent; input?: TranscriptMessage }[],
  active: boolean,
): Tab {
  const len = batch.length;
  if (len === 0) return tab;
  if (len === 1) {
    const first = batch[0]!;
    return applyToTab(tab, first.event, active, first.input);
  }
  let next = tab;
  for (let i = 0; i < len; i += 1) {
    const entry = batch[i]!;
    const { event, input } = entry;
    if (input === undefined && (event.type === "message.delta" || event.type === "reasoning.delta")) {
      let j = i + 1;
      while (j < len) {
        const cand = batch[j]!;
        if (
          cand.input !== undefined ||
          cand.event.type !== event.type ||
          cand.event.subagentId !== event.subagentId ||
          cand.event.turnId !== event.turnId
        ) {
          break;
        }
        j += 1;
      }
      if (j === i + 1) {
        next = applyToTab(next, event, active);
      } else {
        let merged = event.text;
        for (let k = i + 1; k < j; k += 1) merged += (batch[k]!.event as typeof event).text;
        next = applyToTab(next, { ...event, text: merged }, active);
        i = j - 1;
      }
    } else if (input === undefined && event.type === "tool.output") {
      let j = i + 1;
      while (j < len) {
        const cand = batch[j]!;
        if (
          cand.input !== undefined ||
          cand.event.type !== "tool.output" ||
          cand.event.toolId !== event.toolId ||
          cand.event.subagentId !== event.subagentId ||
          cand.event.turnId !== event.turnId
        ) {
          break;
        }
        j += 1;
      }
      if (j === i + 1) {
        next = applyToTab(next, event, active);
      } else {
        let merged = event.chunk;
        for (let k = i + 1; k < j; k += 1) merged += (batch[k]!.event as typeof event).chunk;
        next = applyToTab(next, { ...event, chunk: merged }, active);
        i = j - 1;
      }
    } else {
      next = applyToTab(next, event, active, input);
    }
  }
  return next;
}

/**
 * Apply a frame's queued session events across all open tabs in O(tabs + events),
 * preserving `tabs` identity when nothing matched and coalescing per-session deltas.
 */
export function applySessionEventBatch(
  tabs: Tab[],
  events: readonly SessionEventEnvelope[],
  activeTabId: string | undefined,
): Tab[] {
  if (events.length === 0) return tabs;

  // Common case: every event in the frame belongs to a single streaming session.
  const firstSession = events[0]!.sessionId;
  let singleSession = true;
  for (let i = 1; i < events.length; i += 1) {
    if (events[i]!.sessionId !== firstSession) {
      singleSession = false;
      break;
    }
  }
  if (singleSession) {
    const idx = tabs.findIndex((tab) => tab.sessionId === firstSession);
    if (idx < 0) return tabs;
    const tab = tabs[idx]!;
    const updated = applyEventsToTab(tab, events, tab.id === activeTabId);
    if (updated === tab) return tabs;
    const next = tabs.slice();
    next[idx] = updated;
    return next;
  }

  // Multi-session batch: bucket once by sessionId so untouched tabs do zero work.
  const bySession = new Map<string, SessionEventEnvelope[]>();
  for (const envelope of events) {
    let list = bySession.get(envelope.sessionId);
    if (list === undefined) {
      list = [];
      bySession.set(envelope.sessionId, list);
    }
    list.push(envelope);
  }

  let changed = false;
  const next = tabs.map((tab) => {
    if (tab.sessionId === undefined) return tab;
    const list = bySession.get(tab.sessionId);
    if (list === undefined) return tab;
    const updated = applyEventsToTab(tab, list, tab.id === activeTabId);
    if (updated !== tab) changed = true;
    return updated;
  });
  return changed ? next : tabs;
}

/** Apply workflow updates to the tabs of their runs; `tabs` itself when they change nothing. */
export function applyWorkflowBatch(
  tabs: Tab[],
  byRun: ReadonlyMap<string, readonly WorkflowUpdate[]>,
  activeTabId: string | undefined,
): Tab[] {
  let changed = false;
  const next = tabs.map((tab) => {
    const runId = tab.workflow?.runId;
    const updates = runId !== undefined ? byRun.get(runId) : undefined;
    if (updates === undefined || tab.workflow === undefined) return tab;
    let workflow = tab.workflow;
    let unread = tab.unread;
    for (const update of updates) {
      workflow = applyWorkflowUpdate(workflow, update);
      if (update.finished !== undefined && tab.id !== activeTabId) unread = true;
    }
    if (workflow === tab.workflow && unread === tab.unread) return tab;
    changed = true;
    return { ...tab, workflow, running: workflow.phase === "running", ...(unread ? { unread: true } : {}) };
  });
  return changed ? next : tabs;
}

/**
 * A remote session reattached: the server says which turn runs, which
 * prompts it still queues and which turns it finished meanwhile. Queued
 * prompts it started take their place in the conversation; `dropped` are the
 * ones it never knew, which won't run.
 */
export function restoreTab(
  tab: Tab,
  restored: SessionRestored,
  at: number,
): { tab: Tab; dropped: QueuedPrompt[] } {
  const { lost: _cleared, ...rest } = tab;
  const queued = new Set(restored.queuedTurnIds);
  const held = new Set(restored.heldTurnIds);
  const settled = new Set(restored.settledTurnIds);
  const steered = new Set(restored.steeredTurnIds ?? []);
  const steeredEntries = rest.queue.filter((entry) => steered.has(entry.turnId));
  const started = rest.queue.filter(
    (entry) => !steered.has(entry.turnId) && (entry.turnId === restored.activeTurnId || settled.has(entry.turnId)),
  );
  let items = rest.items;
  for (const entry of steeredEntries) {
    items = [
      ...items,
      {
        kind: "steer",
        id: nextId(),
        text: entry.text,
        at,
        ...(entry.attachments.length > 0 ? { attachments: entry.attachments } : {}),
        ...(entry.references !== undefined ? { references: entry.references } : {}),
        ...(entry.from !== undefined ? { from: entry.from } : {}),
      },
    ];
  }
  // The turn that was running ended while detached, so nothing settled it.
  if (!restored.running || started.length > 0) items = settleTurn(items, at);
  for (const entry of started) {
    items = [
      ...items,
      {
        kind: "user",
        id: nextId(),
        text: entry.text,
        at,
        turnId: entry.turnId,
        ...(entry.attachments.length > 0 ? { attachments: entry.attachments } : {}),
        ...(entry.references !== undefined ? { references: entry.references } : {}),
        ...(entry.from !== undefined ? { from: entry.from } : {}),
      },
    ];
    if (settled.has(entry.turnId)) items = settleTurn(items, at);
  }
  return {
    tab: {
      ...rest,
      ended: false,
      running: restored.running,
      queue: rest.queue.filter((entry) => queued.has(entry.turnId)).map(({ held: _held, ...entry }) => ({
        ...entry, ...(held.has(entry.turnId) ? { held: true as const } : {}),
      })),
      items,
    },
    dropped: rest.queue.filter(
      (entry) => !queued.has(entry.turnId) && !steered.has(entry.turnId) && !started.includes(entry),
    ),
  };
}

/**
 * The saved timeline when there is one, behind the turns trimmed off its
 * front and topped up with any it missed (the app quit mid-turn, or the chat
 * ran from a phone), both from the transcript as text.
 */
export function initialTimeline(
  result: Pick<StartSessionResult, "timeline" | "timelineRows" | "timelineSaves" | "timelineOffset" | "transcript">,
): TimelineItem[] {
  if (result.timeline === undefined) return seedTimeline(result.transcript);
  if (result.timelineRows !== undefined) noteRows(result.timeline, result.timelineRows, result.timelineSaves);
  // Older windows saved the optimistic first row beside the started one.
  // Keep the server-stamped copy before counting prompts for transcript recovery.
  const items = restoreTimeline(result.timeline).filter((item, i, rows) => {
    const next = rows[i + 1];
    return !(item.kind === "user" && item.turnId !== undefined &&
      next?.kind === "user" && next.turnId === item.turnId);
  });
  const offset = result.timelineOffset ?? 0;
  // The transcript has steered prompts as prompts too.
  const saved = offset + items.filter((item) => item.kind === "user" || item.kind === "steer").length;
  const lastPrompt = items.findLastIndex((item) => item.kind === "user");
  const prompt = items[lastPrompt];
  const earlier: TranscriptMessage[] = [];
  const missing: TranscriptMessage[] = [];
  let seen = 0;
  for (const message of result.transcript) {
    if (message.role === "user") seen += 1;
    if (seen > saved) missing.push(message);
    else if (seen > 0 && seen <= offset) earlier.push(message);
    else if (seen === saved && message.role === "assistant" && message.turnId !== undefined &&
      prompt?.kind === "user" && prompt.turnId === message.turnId && prompt.turnEndedAt === undefined &&
      !items.slice(lastPrompt + 1).some(item => item.kind === "assistant" && item.text === message.text)) {
      // A window saved the in-progress prompt and closed before the reply.
      missing.push(message);
    }
  }
  const restored = [...seedTimeline(earlier), ...items, ...seedTimeline(missing)];
  if (result.timelineRows?.length === 0) noteRows(restored, result.timelineRows, result.timelineSaves);
  return restored;
}

export function handoffNotice(from: ProviderId, to: ProviderId, id = nextId()): TimelineItem {
  return {
    id, kind: "notice", level: "info", handoff: { from, to },
    message: `Context handoff · ${PROVIDER_LABELS[from]} → ${PROVIDER_LABELS[to]}`,
  };
}

export function seedTimeline(transcript: TranscriptMessage[]): TimelineItem[] {
  const items: TimelineItem[] = [];
  for (const message of transcript) {
    if (message.handoff) items.push(handoffNotice(message.handoff.from, message.handoff.to));
    items.push(message.role === "user"
      ? {
          kind: "user",
          id: nextId(),
          text: message.text,
          ...(message.from === undefined ? legacyOrigin(message.text, message.sent) : {}),
          ...(message.turnId !== undefined ? { turnId: message.turnId } : {}),
          ...(message.attachments !== undefined ? { attachments: message.attachments } : {}),
          ...(message.references !== undefined ? { references: message.references } : {}),
          ...(message.from !== undefined ? { from: message.from } : {}),
        }
      : { kind: "assistant", id: nextId(), text: message.text, streaming: false });
  }
  return items;
}

/**
 * A server's state in words, the same wherever it shows. A server nothing has
 * connected to yet isn't "offline": it just hasn't been tried.
 */
export function connectionStatusText(connection: ConnectionInfo): string {
  switch (connection.status) {
    case "connected":
      return "Connected";
    case "connecting":
      return "Connecting…";
    case "reconnecting":
      return "Reconnecting…";
    case "blocked":
      return connection.error ?? "Token rejected";
    default:
      return connection.error ?? "Not connected yet";
  }
}

/** The same for a chat on a server out of reach, by name and without the reason. */
export function connectionLine({ label, status }: ConnectionInfo): string {
  if (status === "blocked") return `No access to ${label}.`;
  return status === "closed" ? `Can't reach ${label}.` : `Reconnecting to ${label}…`;
}

/** `~` for the home folder, but only at a path boundary: /home/ada-old stays as it is. */
export function shortenPath(path: string, homeDir: string): string {
  const home = homeDir.replace(/[\\/]+$/, "");
  if (!home) return path;
  if (path === home) return "~";
  const rest = path.slice(home.length);
  return path.startsWith(home) && /^[\\/]/.test(rest) ? `~${rest}` : path;
}

/**
 * Why a chat or workflow in this folder can't run in its own worktree, or
 * undefined when it can — or when the folder hasn't been looked at yet.
 */
export function worktreeBlocker(git: GitStatus | null | undefined): string | undefined {
  if (git == null) return undefined;
  if (!git.isRepo) return "Not a git repository";
  if (git.noCommits === true) return "Make a first commit to use a worktree";
  if (git.branch === "detached") return "Check out a branch to use a worktree";
  return undefined;
}

/**
 * How long ago something happened, rounded down at every step so the same
 * chat reads the same age everywhere: "3h" in the sidebar, "3h ago" with
 * `suffix` on the start page and in the palette.
 */
export function formatAge(ms: number, suffix = false): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return suffix ? "just now" : "now";
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  const age =
    minutes < 60
      ? `${minutes}m`
      : hours < 24
        ? `${hours}h`
        : days < 7
          ? `${days}d`
          : days < 30
            ? `${Math.floor(days / 7)}w`
            : `${Math.floor(days / 30)}mo`;
  return suffix ? `${age} ago` : age;
}

export function projectOf(projects: Project[], id: string): Project | undefined {
  return projects.find((project) => project.id === id);
}

/**
 * Klein Computer cards waiting in main, put into their chats' tabs. Its tool
 * call waits for the card, so it must be seen: a chat with no tab (its agent
 * still runs in Klein after a reload) gets one, cold and in the background,
 * which can answer the card without a session. Tabs other than `active` that
 * get a card are marked unread. Cards of chats Klein does not know are left
 * out (there is no project to open them in).
 */
export function placeComputerPrompts(
  tabs: Tab[],
  prompts: readonly ComputerPrompt[],
  chats: readonly ChatSummary[],
  active: string | undefined,
  pinnedProjects?: ReadonlySet<string>,
): Tab[] {
  let next = tabs;
  for (const prompt of prompts) {
    let tab = next.find((entry) => entry.chatId === prompt.chatId);
    if (!tab) {
      const chat = chats.find((entry) => entry.id === prompt.chatId);
      if (!chat) continue;
      tab = {
        ...draftTab(chat.projectId, chat.connectionId),
        chatId: chat.id,
        provider: chat.provider,
        title: chat.title,
        status: "cold",
        model: chat.model ?? null,
        ...(chat.worktree !== undefined ? { worktree: chat.worktree } : {}),
        ...(chat.execution && { execution: chat.execution }),
        ...(chat.pinned === true ? { pinned: true } : {}),
      };
      next = insertTab(next, tab, active, pinnedProjects);
    }
    const id = tab.id;
    next = next.map((entry) =>
      entry.id === id
        ? { ...entry, items: addComputerPrompt(entry.items, prompt), ...(entry.id !== active ? { unread: true } : {}) }
        : entry,
    );
  }
  return next;
}

// ---- threads agents start ------------------------------------------------------

/**
 * Where a thread an agent started goes: under the chat that started it,
 * after the threads it started before, or with its project's tabs when that
 * chat has no tab.
 */
export function insertStartedChat(tabs: Tab[], tab: Tab, pinnedProjects?: ReadonlySet<string>): Tab[] {
  const parent = tab.startedBy !== undefined ? tabs.findIndex((entry) => entry.chatId === tab.startedBy) : -1;
  if (parent < 0) return insertTab(tabs, tab, undefined, pinnedProjects);
  let last = parent;
  for (let index = parent + 1; index < tabs.length; index += 1) {
    if (tabs[index]?.startedBy !== tab.startedBy) break;
    last = index;
  }
  return insertTab(tabs, tab, tabs[last]?.id, pinnedProjects);
}

/**
 * The list with each subthread moved to just after the chat that started it
 * (its siblings in the order they came), the rest where they were. A
 * subthread whose starter isn't listed stays put, as a chat of its own.
 */
export function withSubthreads(tabs: readonly Tab[]): Tab[] {
  const listed = new Set(tabs.flatMap((tab) => (tab.chatId !== undefined ? [tab.chatId] : [])));
  const children = new Map<string, Tab[]>();
  for (const tab of tabs) {
    if (tab.startedBy === undefined || tab.startedBy === tab.chatId || !listed.has(tab.startedBy)) continue;
    const siblings = children.get(tab.startedBy);
    if (siblings) siblings.push(tab);
    else children.set(tab.startedBy, [tab]);
  }
  if (children.size === 0) return [...tabs];
  const placed = new Set<Tab>();
  const out: Tab[] = [];
  const place = (tab: Tab) => {
    if (placed.has(tab)) return;
    placed.add(tab);
    out.push(tab);
    for (const child of (tab.chatId !== undefined ? children.get(tab.chatId) : undefined) ?? []) place(child);
  };
  for (const tab of tabs) {
    const parented = tab.startedBy !== undefined && children.get(tab.startedBy)?.includes(tab) === true;
    if (!parented) place(tab);
  }
  // A loop of starters (never made, but a hand-edited file could): what's left keeps its order.
  for (const tab of tabs) place(tab);
  return out;
}

/**
 * How each row hangs in the list as drawn: a subthread right under the chat
 * that started it (or under that chat's other subthreads) is drawn a step in,
 * "last" marking the one that ends the run. Anywhere else (its starter closed,
 * hidden by the filter, or dragged apart) it is a row like any other.
 */
export function subthreadRows(tabs: readonly Tab[]): Map<string, "mid" | "last"> {
  const rows = new Map<string, "mid" | "last">();
  let parent: string | undefined;
  let previous: string | undefined;
  for (const tab of tabs) {
    if (tab.startedBy !== undefined && tab.startedBy === parent) {
      rows.set(tab.id, "last");
      if (previous !== undefined && rows.has(previous)) rows.set(previous, "mid");
    } else {
      parent = tab.chatId;
    }
    previous = tab.id;
  }
  return rows;
}

/** Each parent chat's nested subthreads in `tabs` (the ones drawn right under it), keyed by its chat id. */
export function subthreadGroups(tabs: readonly Tab[]): Map<string, Tab[]> {
  const groups = new Map<string, Tab[]>();
  let parent: string | undefined;
  for (const tab of tabs) {
    if (tab.startedBy !== undefined && tab.startedBy === parent) {
      const list = groups.get(parent);
      if (list) list.push(tab);
      else groups.set(parent, [tab]);
    } else {
      parent = tab.chatId;
    }
  }
  return groups;
}

/** `tabs` without nested subthreads whose parent chat isn't opened up. */
export function visibleGroupTabs(tabs: readonly Tab[], openThreads: ReadonlySet<string>): Tab[] {
  const out: Tab[] = [];
  let parent: string | undefined;
  for (const tab of tabs) {
    if (tab.startedBy !== undefined && tab.startedBy === parent) {
      if (openThreads.has(parent)) out.push(tab);
    } else {
      parent = tab.chatId;
      out.push(tab);
    }
  }
  return out;
}

/** Where to cut a list at `limit` rows without parting a chat from its subthreads below it. */
export function familyCut(tabs: readonly Tab[], limit: number, rows: ReadonlyMap<string, unknown>): number {
  let cut = Math.min(limit, tabs.length);
  while (cut < tabs.length && rows.has(tabs[cut]!.id)) cut += 1;
  return cut;
}

const THREAD_STATUS: Record<ThreadReport["status"], "running" | "success" | "error" | "canceled"> = {
  running: "running",
  completed: "success",
  failed: "error",
  stopped: "canceled",
};

/** A started thread's card in the chat that started it: added when it starts, kept in step after. */
export function applyThreadCard(items: TimelineItem[], report: ThreadReport): TimelineItem[] {
  const verdict =
    (report.verdict !== undefined ? ` · ${report.verdict === "approve" ? "Approved" : "Revise"}` : "")
    + (report.independent === true ? " · Moved to a thread of its own" : "");
  const card = {
    name: report.title,
    task: (report.machine ? report.machine + " · " : "") +
      (report.task.length > 400 ? `${report.task.slice(0, 400)}…` : report.task) + verdict,
    status: THREAD_STATUS[report.status],
    startedAt: report.startedAt,
    ...(report.endedAt !== undefined ? { endedAt: report.endedAt } : {}),
    ...(report.summary !== undefined ? { summary: report.summary } : {}),
    chat: { id: report.chatId, provider: report.provider, ...(report.model !== undefined ? { model: report.model } : {}) },
  };
  const index = items.findIndex((item) => item.kind === "subagent" && item.agentKind === "thread" && item.subId === report.chatId);
  const found = items[index];
  if (found?.kind === "subagent") {
    const { endedAt: _ended, summary: _summary, ...rest } = found;
    return items.with(index, { ...rest, ...card });
  }
  return [
    ...items,
    { kind: "subagent", id: nextId(), subId: report.chatId, native: false, background: true, agentKind: "thread", items: [], ...card },
  ];
}

/** A thread's card under its new title; the same items when there is no card for it. */
export function renameThreadCard(items: TimelineItem[], chatId: string, title: string): TimelineItem[] {
  const index = items.findIndex((item) => item.kind === "subagent" && item.agentKind === "thread" && item.subId === chatId);
  const found = items[index];
  return found?.kind === "subagent" && found.name !== title ? items.with(index, { ...found, name: title }) : items;
}
