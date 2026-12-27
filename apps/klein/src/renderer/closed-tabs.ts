/**
 * Recently closed tabs, for Reopen Closed Tab (Ctrl+Shift+T) and the
 * palette's "Recently closed" section. Kept apart from the app so the stack's
 * rules can be tested: one close is one batch, so Close these chats or Remove
 * project comes back whole, newest first.
 */
import type { PermissionMode, ProviderId, ReasoningEffort } from "@klein-kit/core";
import { LOCAL_CONNECTION_ID, NO_PROJECT, type ChatSummary, type Project, type WorkflowUpdate } from "../shared/ipc.js";
import { draftTab, type ReopenedView, type Tab } from "./state.js";
import { referenceText, type Reference } from "../shared/references.js";
import { itemReferences } from "./composer-context.js";
import { titleFrom } from "../shared/title.js";
import { applyWorkflowUpdate, type WorkflowState } from "./workflow-state.js";

/** Closes Ctrl+Shift+T can undo; a removed project's batch is kept past this, until Klein quits. */
export const MAX_CLOSED = 20;

/** What a chat's pane held as it closed: the unsent prompt, its quoted replies, and where it was read. */
export interface PaneSnapshot {
  context?: import("./composer-context.js").ComposerContextItem[];
  draft: string;
  references: Reference[];
  scroll?: { top: number; pinned: boolean };
}

/** One closed tab, as much of it as can come back. */
export interface ClosedTab {
  /** Unique within the stack, for the palette's rows. */
  key: string;
  projectId: string;
  connectionId: string;
  title: string;
  chatId?: string;
  provider?: ProviderId;
  /** A new chat's page: the agent, model and settings picked on it. */
  draft?: {
    model: string | null;
    effort: ReasoningEffort | null;
    fastMode?: boolean;
    mode?: PermissionMode;
    isolate?: boolean;
  };
  /** A saved workflow run to reopen. */
  workflow?: WorkflowState;
  view?: ReopenedView;
  /** It was the selected tab: reopening the batch selects it again. */
  active: boolean;
  /** Where it sat in its project's group, to go back there. */
  groupIndex?: number;
  pinned?: boolean;
}

export interface ClosedBatch {
  id: string;
  closedAt: number;
  tabs: ClosedTab[];
  /** What closed them, when it was more than closing a tab: "Closed Atlas", say. */
  cause?: string;
  /** The project removed with these tabs; reopening adds it back first. */
  removedProject?: Project;
}

let keyCounter = 0;

function closedKey(): string {
  keyCounter += 1;
  return `closed-${keyCounter}`;
}

/** Why a running workflow is shown stopped when its tab comes back. */
export const CLOSED_WHILE_RUNNING = "Stopped when the chat was closed.";

/**
 * A tab as it closes, or undefined when nothing about it is worth bringing
 * back: a blank new-chat page.
 */
export function closedTab(
  tab: Tab,
  active: boolean,
  snapshot?: PaneSnapshot,
  groupIndex?: number,
): ClosedTab | undefined {
  const base = {
    key: closedKey(),
    projectId: tab.projectId,
    connectionId: tab.connectionId,
    title: tab.title,
    active,
    ...(groupIndex !== undefined ? { groupIndex } : {}),
    ...(tab.provider !== undefined ? { provider: tab.provider } : {}),
    ...(tab.pinned === true ? { pinned: true } : {}),
  };
  const view = viewOf(snapshot);
  if (tab.workflow !== undefined) {
    const workflow = settledWorkflow(tab.workflow);
    return workflow === undefined ? undefined : { ...base, workflow };
  }
  if (tab.chatId !== undefined) {
    return { ...base, chatId: tab.chatId, ...(view !== undefined ? { view } : {}) };
  }
  if (tab.status !== "draft") return undefined;
  // A new chat's page: only what was typed on it makes it worth reopening.
  const references = itemReferences(tab.draftContext ?? []);
  const typed = snapshot?.draft ?? "";
  if (typed.trim() === "" && references.length === 0) return undefined;
  return {
    ...base,
    // Named by what was typed, as its chat would have been.
    title: titleFrom(typed) || (references[0] !== undefined ? referenceText(references[0]).slice(0, 80) : "") || tab.title,
    draft: {
      model: tab.model,
      effort: tab.effort,
      ...(tab.fastMode !== undefined ? { fastMode: tab.fastMode } : {}),
      ...(tab.draftMode !== undefined ? { mode: tab.draftMode } : {}),
      ...(tab.isolate !== undefined ? { isolate: tab.isolate } : {}),
    },
    view: { draft: typed, ...(references.length > 0 ? { references } : {}) },
  };
}

function viewOf(snapshot: PaneSnapshot | undefined): ReopenedView | undefined {
  if (snapshot === undefined) return undefined;
  const view: ReopenedView = {
    ...(snapshot.draft !== "" ? { draft: snapshot.draft } : {}),
    ...(snapshot.references.length > 0 ? { references: snapshot.references } : {}),
    ...(snapshot.scroll !== undefined ? { scroll: snapshot.scroll } : {}),
  };
  return Object.keys(view).length > 0 ? view : undefined;
}

/** Closing a running workflow stops it. Reopen the stopped run. */
function settledWorkflow(workflow: WorkflowState): WorkflowState | undefined {
  if (workflow.runId === undefined) return undefined;
  if (workflow.phase === "done" && workflow.finished !== undefined) return workflow;
  return applyWorkflowUpdate(workflow, {
    runId: workflow.runId,
    finished: { status: "canceled", error: CLOSED_WHILE_RUNNING },
  });
}

/**
 * The stack with a new close on top, and the batches that fell off its
 * bottom. A removed project's batch never falls off: it is the only way back
 * to its chats until Klein quits.
 */
export function pushClosed(
  stack: readonly ClosedBatch[],
  batch: ClosedBatch,
  max = MAX_CLOSED,
): { stack: ClosedBatch[]; dropped: ClosedBatch[] } {
  if (batch.tabs.length === 0 && batch.removedProject === undefined) return { stack: [...stack], dropped: [] };
  const next = [...stack, batch];
  const dropped: ClosedBatch[] = [];
  let excess = next.filter((entry) => entry.removedProject === undefined).length - max;
  for (let index = 0; excess > 0 && index < next.length; ) {
    const entry = next[index]!;
    if (entry.removedProject !== undefined) {
      index += 1;
      continue;
    }
    next.splice(index, 1);
    dropped.push(entry);
    excess -= 1;
  }
  return { stack: next, dropped };
}

/**
 * The newest close that still has something to bring back, cut to the tabs
 * `reopenable` allows, and the stack without it. Batches passed over on the
 * way (every tab in them open again, or gone) are dropped and returned.
 */
export function takeLatest(
  stack: readonly ClosedBatch[],
  reopenable: (tab: ClosedTab, batch: ClosedBatch) => boolean,
): { batch?: ClosedBatch; stack: ClosedBatch[]; dropped: ClosedBatch[] } {
  const next = [...stack];
  const dropped: ClosedBatch[] = [];
  for (let batch = next.pop(); batch !== undefined; batch = next.pop()) {
    const tabs = batch.tabs.filter((tab) => reopenable(tab, batch!));
    if (tabs.length > 0 || batch.removedProject !== undefined) {
      const skipped = batch.tabs.filter((tab) => !tabs.includes(tab));
      if (skipped.length > 0) dropped.push({ ...batch, tabs: skipped });
      return { batch: { ...batch, tabs }, stack: next, dropped };
    }
    dropped.push(batch);
  }
  return { stack: next, dropped };
}

/** One batch, by id, out of the stack. */
export function takeBatch(
  stack: readonly ClosedBatch[],
  batchId: string,
): { batch?: ClosedBatch; stack: ClosedBatch[] } {
  const batch = stack.find((entry) => entry.id === batchId);
  return batch !== undefined ? { batch, stack: stack.filter((entry) => entry !== batch) } : { stack: [...stack] };
}

/**
 * The closed tab showing this chat, out of the stack, with the batch it was
 * in, so opening the chat any other way still gets back its draft and place.
 * A batch left with nothing to bring back goes too.
 */
export function takeChat(
  stack: readonly ClosedBatch[],
  chatId: string,
): { tab?: ClosedTab; batch?: ClosedBatch; stack: ClosedBatch[] } {
  for (let index = stack.length - 1; index >= 0; index -= 1) {
    const batch = stack[index]!;
    const tab = batch.tabs.find((entry) => entry.chatId === chatId);
    if (tab === undefined) continue;
    const rest = batch.tabs.filter((entry) => entry !== tab);
    const next = [...stack];
    if (rest.length > 0 || batch.removedProject !== undefined) next[index] = { ...batch, tabs: rest };
    else next.splice(index, 1);
    return { tab, batch, stack: next };
  }
  return { stack: [...stack] };
}

/** The stack without these chats (deleted): they can't come back. */
export function forgetChats(stack: readonly ClosedBatch[], chatIds: ReadonlySet<string>): ClosedBatch[] {
  return stack.flatMap((batch) => {
    const tabs = batch.tabs.filter((tab) => tab.chatId === undefined || !chatIds.has(tab.chatId));
    if (tabs.length === batch.tabs.length) return [batch];
    return tabs.length > 0 || batch.removedProject !== undefined ? [{ ...batch, tabs }] : [];
  });
}

/**
 * The stack with a stopped run's late report (the files it changed, a note
 * for its log) folded into its closed tab, so reopened it shows them.
 */
export function foldClosedWorkflow(stack: readonly ClosedBatch[], update: WorkflowUpdate): ClosedBatch[] {
  return stack.map((batch) => {
    if (!batch.tabs.some((tab) => tab.workflow?.runId === update.runId)) return batch;
    return {
      ...batch,
      tabs: batch.tabs.map((tab) =>
        tab.workflow?.runId === update.runId ? { ...tab, workflow: applyWorkflowUpdate(tab.workflow, update) } : tab),
    };
  });
}

/** A project removed this session, as the close Reopen Closed Tab brings it back from: after a reload, its tabs are gone. */
export function removedBatch(project: Project, removedAt: number): ClosedBatch {
  return { id: `removed-${project.id}`, closedAt: removedAt, tabs: [], cause: "Removed project", removedProject: project };
}

/** The stack once a removed project is back: its batch is an ordinary close from then on. */
export function projectRestored(stack: readonly ClosedBatch[], projectId: string): ClosedBatch[] {
  return stack.flatMap((batch) => {
    if (batch.removedProject?.id !== projectId) return [batch];
    const { removedProject: _back, ...rest } = batch;
    return rest.tabs.length > 0 ? [rest] : [];
  });
}

/**
 * A closed tab as a tab again. A chat comes back cold, waking when it is
 * selected, with its draft and place in the conversation waiting for its
 * pane; a new chat's page gets its typed prompt back as a prefill.
 */
export function reopenedTab(entry: ClosedTab, now = Date.now()): Tab {
  const base: Tab = {
    ...draftTab(entry.projectId, entry.connectionId),
    title: entry.title,
    ...(entry.pinned === true ? { pinned: true } : {}),
  };
  const provider = entry.provider !== undefined ? { provider: entry.provider } : {};
  if (entry.workflow !== undefined) {
    return {
      ...base,
      status: "live",
      workflow: entry.workflow,
      ...(entry.workflow.worktreeInfo !== undefined ? { worktree: entry.workflow.worktreeInfo } : {}),
    };
  }
  if (entry.chatId !== undefined) {
    return {
      ...base,
      ...provider,
      chatId: entry.chatId,
      status: "cold",
      ...(entry.view !== undefined ? { reopened: entry.view } : {}),
    };
  }
  const draft = entry.draft;
  const view = entry.view;
  return {
    ...base,
    ...provider,
    title: "New chat",
    model: draft?.model ?? null,
    effort: draft?.effort ?? null,
    fastMode: draft?.fastMode,
    ...(draft?.mode !== undefined ? { draftMode: draft.mode } : {}),
    ...(draft?.isolate !== undefined ? { isolate: draft.isolate } : {}),
    ...(view !== undefined
      ? {
          prefill: {
            text: view.draft ?? "",
            ...(view.references !== undefined ? { references: view.references } : {}),
            nonce: now,
          },
        }
      : {}),
  };
}

/** A tab's place in its project's group, counting only the tabs of that project. */
export function groupIndexOf(tabs: readonly Tab[], tabId: string): number | undefined {
  const tab = tabs.find((entry) => entry.id === tabId);
  if (tab === undefined) return undefined;
  return tabs.filter((entry) => entry.projectId === tab.projectId).indexOf(tab);
}

/**
 * Put reopened tabs back where they sat in their groups, as far as the group
 * still reaches; a group that's gone starts again at the end. Tabs go in
 * from the front of each group, so a batch lands in its old order.
 */
export function placeReopened(
  tabs: readonly Tab[],
  reopened: ReadonlyArray<{ tab: Tab; groupIndex?: number }>,
  pinnedProjects?: ReadonlySet<string>,
): Tab[] {
  const order = [...reopened].sort((a, b) => (a.groupIndex ?? Infinity) - (b.groupIndex ?? Infinity));
  let next = [...tabs];
  for (const { tab, groupIndex } of order) {
    const group = next.flatMap((entry, index) => (entry.projectId === tab.projectId ? [index] : []));
    if (group.length === 0) {
      if (pinnedProjects?.has(tab.projectId)) {
        const firstUnpinned = next.findIndex((entry) => !pinnedProjects.has(entry.projectId));
        if (firstUnpinned >= 0) {
          next = [...next.slice(0, firstUnpinned), tab, ...next.slice(firstUnpinned)];
          continue;
        }
      }
      next.push(tab);
      continue;
    }
    const pinnedCount = group.filter((index) => next[index]?.pinned === true).length;
    const minSlot = tab.pinned === true ? 0 : pinnedCount;
    const maxSlot = tab.pinned === true ? pinnedCount : group.length;
    const slot = Math.max(minSlot, Math.min(maxSlot, groupIndex ?? maxSlot));
    const at = slot < group.length ? group[slot]! : group[group.length - 1]! + 1;
    next = [...next.slice(0, at), tab, ...next.slice(at)];
  }
  return next;
}

/**
 * How a batch reads as one row: the project it removed, or its tabs' titles.
 */
export function batchLabel(batch: ClosedBatch): string {
  if (batch.removedProject !== undefined) return batch.removedProject.name;
  const [first, ...rest] = batch.tabs;
  if (first === undefined) return "";
  if (rest.length === 0) return first.title;
  return `${rest.length + 1} chats: ${batch.tabs.map((tab) => tab.title).join(", ")}`;
}

/** What a reopen checks a closed tab against: what is open, and where things can run. */
export interface ReopenWorld {
  tabs: readonly Tab[];
  projects: readonly Project[];
  connectionIds: readonly string[];
}

/**
 * Whether a closed tab can come back: not when it is open again since, or
 * has nowhere to run (its project or connection gone). A removed project's
 * own tabs can; reopening them adds it back first.
 */
export function reopenable(entry: ClosedTab, batch: ClosedBatch, world: ReopenWorld): boolean {
  if (entry.chatId !== undefined && world.tabs.some((tab) => tab.chatId === entry.chatId)) return false;
  const runId = entry.workflow?.runId;
  if (runId !== undefined && world.tabs.some((tab) => tab.workflow?.runId === runId)) return false;
  if (entry.connectionId !== LOCAL_CONNECTION_ID && !world.connectionIds.includes(entry.connectionId)) return false;
  if (entry.projectId === NO_PROJECT) return entry.connectionId === LOCAL_CONNECTION_ID;
  return batch.removedProject?.id === entry.projectId || world.projects.some((project) => project.id === entry.projectId);
}

/**
 * The tabs a taken batch brings back, each with the entry it came from. A
 * removed project's entries move to the project it came back as (the
 * folder's, if it was added again meanwhile), and go when it didn't come
 * back. A chat comes back as the store has it now; one deleted since, or
 * dropped as empty, or open again, stays closed.
 */
export function planReopen(
  entries: readonly ClosedTab[],
  context: {
    open: readonly Tab[];
    /** The store's chats; undefined when they couldn't be read, so no chat comes back. */
    chats: readonly ChatSummary[] | undefined;
    removed?: { id: string; back: Project | undefined };
    now?: number;
  },
): Array<{ entry: ClosedTab; tab: Tab }> {
  const { removed } = context;
  return entries.flatMap((closed): Array<{ entry: ClosedTab; tab: Tab }> => {
    let entry = closed;
    if (removed !== undefined && entry.projectId === removed.id) {
      if (removed.back === undefined) return [];
      entry = { ...entry, projectId: removed.back.id };
    }
    if (entry.chatId === undefined) return [{ entry, tab: reopenedTab(entry, context.now) }];
    if (context.open.some((tab) => tab.chatId === entry.chatId)) return [];
    const chat = context.chats?.find((summary) => summary.id === entry.chatId);
    if (chat === undefined) return [];
    const { pinned: _old, ...restEntry } = entry;
    const tab = reopenedTab({
      ...restEntry,
      title: chat.title,
      provider: chat.provider,
      connectionId: chat.connectionId,
      ...(chat.pinned === true ? { pinned: true } : {}),
    });
    return [{
      entry,
      tab: { ...tab, model: chat.model ?? null, ...(chat.worktree !== undefined ? { worktree: chat.worktree } : {}) },
    }];
  });
}

/**
 * A queue that runs what it is given one at a time: a reopen asked for while
 * another is still going waits for it, so two quick presses take two
 * closes, in order.
 */
export function oneAtATime(): (run: () => Promise<void>) => Promise<void> {
  let queue: Promise<void> = Promise.resolve();
  return (run) => {
    const next = queue.then(run);
    queue = next.catch(() => undefined);
    return next;
  };
}
