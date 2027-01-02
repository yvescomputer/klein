// Where each chat belongs (needs you, pinned, working, the rest, snoozed) and
// every way to move it. The rules and the storage are Klein's own
// (sidebar-shelves); only the drawing is the list's own.

import { useEffect, useRef, useState } from "react";
import { attentionOf, attentionQueue, isWaiting, lastTurnEnd, ATTENTION_LABELS, type Attention } from "../../attention.js";
import { holdOrder, shownTab, sortSidebarTabs } from "../../chat-sort.js";
import { ARCHIVE_EVENT, focusAfterTriage, UNDO_EVENT, type Undo } from "../../sidebar-navigation.js";
import { groupOf } from "../../project-groups.js";
import { REMOTE_TAB_PREFIX } from "../../remote-workspace.js";
import { familyShelf, loadSnoozed, saveSnoozed, shelfOf, snoozeChat, wakeNote, type Shelf, type SnoozedChat } from "../../sidebar-shelves.js";
import { awaitingApproval, isCold, subthreadGroups, withSubthreads, type Tab } from "../../state.js";
import { NO_PROJECT, type ChatFilter, type ChatSummary } from "../../../shared/ipc.js";
import { snoozeChoice, type SnoozeFor } from "../../../shared/put-away.js";

export type Destination = "Pinned" | "Active" | "Snoozed" | "Archived";

export function useShelves({
  tabs, saved, chats, scope, activeTabId, openThreads, filter, hold, busy, now, archiveStops, snoozeFor, visibleOrder,
  onActivate, onArchive, onMarkUnread, onNew, onResume, onPin, onToggleSubthreads,
}: {
  tabs: readonly Tab[];
  /** Chats without a tab, by the id of the row that stands for them. */
  saved: ReadonlyMap<string, ChatSummary>;
  chats: ReadonlyMap<string, ChatSummary>;
  scope: string | undefined;
  activeTabId: string | undefined;
  openThreads: ReadonlySet<string>;
  filter: ChatFilter;
  /** Keep the order as drawn. */
  hold: boolean;
  /** A drag is under way: nothing leaves the list from the keyboard. */
  busy: boolean;
  now: number;
  /** The background service is from before an update: it ends the agent of a chat it archives. */
  archiveStops: boolean;
  snoozeFor: SnoozeFor;
  /** The rows on screen, top to bottom, to pick what to open after putting one away. */
  visibleOrder: () => string[];
  onActivate: (id: string) => void;
  /** Archive a chat with its subthreads, or bring them back. */
  onArchive: (chatId: string, archived: boolean) => void;
  onMarkUnread: (id: string, savedChatId?: string) => void;
  onNew: (projectId: string | undefined) => void;
  onResume: (chat: ChatSummary) => void;
  onPin: (tab: Tab, saved: ChatSummary | undefined, pinned: boolean) => void;
  onToggleSubthreads: (id: string) => void;
}) {
  const [snoozed, setSnoozed] = useState(loadSnoozed);
  const [undo, setUndo] = useState<Undo | null>(null);
  const byId = new Map(tabs.map((tab) => [tab.id, tab]));

  // Opening a chat reads it, which would pull its row out from under the
  // pointer. It keeps its place until another chat is opened.
  const lastShelves = useRef<ReadonlyMap<string, Shelf>>(new Map());
  const reading = useRef<{ id: string | undefined; shelf?: Shelf }>({ id: undefined });
  if (reading.current.id !== activeTabId) {
    const from = activeTabId ? lastShelves.current.get(activeTabId) : undefined;
    reading.current = { id: activeTabId, ...(from === "Ready to review" || from === "Needs you" ? { shelf: from } : {}) };
  }

  const shelfById = new Map<string, Shelf>();
  const expired = new Set<string>();
  const waking = new Set<string>();
  const finished: Tab[] = [];
  for (const tab of tabs) {
    const chat = tab.chatId ? chats.get(tab.chatId) : undefined;
    const entry = tab.chatId ? snoozed.get(tab.chatId) : undefined;
    const current = shelfOf(tab, chat, entry, now);
    if (tab.id === activeTabId && current !== "Active" && current !== reading.current.shelf) delete reading.current.shelf;
    const shelf = tab.id === activeTabId ? reading.current.shelf ?? current : current;
    if (entry && tab.chatId) {
      if (shelf !== "Snoozed") {
        expired.add(tab.chatId);
        waking.add(tab.startedBy ?? tab.chatId);
      } else if (entry.running && !tab.running) finished.push(tab);
    }
    shelfById.set(tab.id, shelf);
  }
  lastShelves.current = new Map(shelfById);

  // Archived in any way there is, a chat keeps no time to come back at.
  const archived = [...snoozed.keys()].filter((id) => chats.get(id)?.archived);
  useEffect(() => {
    if (!expired.size && !finished.length && !archived.length) return;
    const next = new Map(snoozed);
    // A request in one member wakes the whole family, so an old reminder
    // can't put the parent back to sleep when that child closes.
    for (const tab of tabs) {
      if (tab.chatId && next.has(tab.chatId) && waking.has(tab.startedBy ?? tab.chatId)) expired.add(tab.chatId);
    }
    // A snoozed turn may finish quietly, but its next turn must wake the chat.
    for (const tab of finished) {
      const id = tab.chatId!;
      const entry = next.get(id)!;
      next.set(id, { ...snoozeChat(tab, chats.get(id), entry.until), at: entry.at });
    }
    for (const id of [...expired, ...archived]) next.delete(id);
    setSnoozed(next);
    // One whose time is up is unread again: it comes back where new replies do.
    for (const tab of tabs) {
      if (tab.chatId && expired.has(tab.chatId) && snoozed.get(tab.chatId)!.until <= now && tab.id !== activeTabId && !nested(tab)) {
        onMarkUnread(tab.id, saved.has(tab.id) ? tab.chatId : undefined);
      }
    }
  }, [tabs, chats, now, snoozed, saved]);
  useEffect(() => saveSnoozed(snoozed), [snoozed]);
  useEffect(() => {
    if (!undo) return;
    const timer = window.setTimeout(() => setUndo(null), 6000);
    return () => window.clearTimeout(timer);
  }, [undo]);

  // Families before shelves, and filters match a whole conversation: a chat
  // that matches always comes with the one that started it.
  const drawn = useRef<{ filter: ChatFilter; ids: string[] } | null>(null);
  const ids = sortSidebarTabs(tabs, chats).map((tab) => tab.id);
  const order = hold && drawn.current?.filter === filter ? holdOrder(ids, drawn.current.ids) : ids;
  drawn.current = { filter, ids: order };
  const everything = withSubthreads(order.map((id) => byId.get(id)!));
  const children = subthreadGroups(everything);
  const ordered = scope === undefined ? everything : everything.filter((tab) => groupOf(tab.projectId) === scope);
  const agents = (tab: Tab) => (tab.chatId ? children.get(tab.chatId) ?? [] : []);
  const family = (tab: Tab) => [tab, ...agents(tab)];
  const nested = (tab: Tab) => tab.startedBy !== undefined && children.get(tab.startedBy)?.includes(tab);

  const shelves = new Map<Shelf, Tab[]>();
  const on = (shelf: Shelf) => {
    let list = shelves.get(shelf);
    if (!list) shelves.set(shelf, (list = []));
    return list;
  };
  const read = new Set<string>();
  /** The snoozed chat on screen: it keeps a row in the open list while it is there. */
  let visiting: Tab | undefined;
  for (let i = 0; i < ordered.length;) {
    const parent = ordered[i]!;
    const members = family(parent);
    i += members.length;
    if (!members.some((tab) => shownTab(tab, filter, activeTabId))) continue;
    const shelf = familyShelf(parent, members, shelfById);
    if (members.length > 1) {
      for (const tab of members) shelfById.set(tab.id, shelf);
      const group = agents(parent);
      if (parent.chatId && group.some((tab) => tab.completedTurnId || tab.ended) && group.every((tab) =>
        tab.id !== activeTabId && !tab.running && !tab.unread && tab.status !== "error" && !tab.lost
        && (tab.completedTurnId || tab.ended || isCold(tab)) && lastTurnEnd(tab) === "done",
      )) read.add(parent.chatId);
    }
    if (shelf === "Snoozed" && members.some((tab) => tab.id === activeTabId)) visiting = parent;
    on(shelf).push(parent);
  }

  // Fold a family once its last result has been read; opening it again by hand
  // lasts until another turn finishes.
  const previousRead = useRef(read);
  useEffect(() => {
    for (const id of read) {
      if (!previousRead.current.has(id) && openThreads.has(id)) onToggleSubthreads(id);
    }
    previousRead.current = read;
  });

  const waits = (tab: Tab) => family(tab).some(awaitingApproval);
  const kept = (tab: Tab) => archiveStops && family(tab).some((item) => item.running);

  function canGo(tab: Tab, target: Destination): boolean {
    const shelf = shelfById.get(tab.id);
    if (shelf === target) return false;
    // One on another computer that was never opened here is that computer's to archive.
    if (target === "Archived") return tab.chatId !== undefined && !tab.id.startsWith(REMOTE_TAB_PREFIX) && !waits(tab) && !kept(tab);
    const pinned = family(tab).some((item) => item.pinned);
    // A synthesized remote row has no local tab to pin or unpin yet.
    if (tab.id.startsWith(REMOTE_TAB_PREFIX) && (target === "Pinned" || tab.pinned)) return false;
    if (target === "Active") return pinned || shelf === "Snoozed";
    if (target === "Pinned") return !pinned;
    return tab.chatId !== undefined && !waits(tab);
  }

  /** Open a row's chat, which may have no tab yet. */
  function show(tab: Tab) {
    const chat = saved.get(tab.id);
    if (chat) onResume(chat);
    else onActivate(tab.id);
  }
  /** From a chat that was put away to the next one worth opening, if there is any. */
  function goOn(tab: Tab, target: Destination, members = family(tab)): boolean {
    const rows = visibleOrder().map((id) => byId.get(id));
    const index = rows.indexOf(tab);
    const after = rows.slice(index + 1);
    const before = rows.slice(0, Math.max(0, index));
    const available = (item: Tab | undefined): item is Tab =>
      !!item && !members.includes(item) && shelfById.get(item.id) !== "Snoozed";
    // Only deliberately archiving the open chat reads the next reply. Follow
    // the visible order and wrap, skipping requests and agents' own replies.
    const reply = target === "Archived" && [...after, ...before].find((item) =>
      available(item) && item.unread && !item.running && !nested(item));
    // Leaving Working returns to the top of the inbox, as when Working is folded.
    const candidates = tab.running && target === "Archived" ? rows : [...after, ...before.reverse()];
    const other = reply || candidates.find((item) => available(item) && !attentionOf(item));
    if (other) show(other);
    return !!other;
  }
  /** A menu from the keyboard restores focus to the opener before committing. */
  function keepFocus(tab: Tab) {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && focused.dataset["shelfId"] === tab.id) focusAfterTriage(focused, true);
  }
  /** Take snoozes back to how they were. */
  const restoreSnoozes = (before: ReadonlyMap<string, SnoozedChat | undefined>) => setSnoozed((current) => {
    const restored = new Map(current);
    for (const [id, old] of before) {
      if (old) restored.set(id, old);
      else restored.delete(id);
    }
    return restored;
  });

  function move(tab: Tab, target: Exclude<Destination, "Archived">) {
    if (!canGo(tab, target)) return;
    const snoozing = target === "Snoozed";
    if (snoozing) keepFocus(tab);
    const from = shelfById.get(tab.id)!;
    const members = family(tab);
    const pins = target === "Pinned" ? [tab] : members.filter((item) => item.pinned);
    const unpinning = target === "Active" && pins.length > 0;
    const until = Date.now() + snoozeChoice(snoozeFor).ms;
    const next = new Map(snoozed);
    const before = new Map<string, SnoozedChat | undefined>();
    for (const member of members) {
      const id = member.chatId;
      if (!id) continue;
      before.set(id, snoozed.get(id));
      if (snoozing) next.set(id, snoozeChat(member, chats.get(id), until));
      else next.delete(id);
    }
    setSnoozed(next);
    for (const item of pins) onPin(item, saved.get(item.id), target === "Pinned");
    const selected = members.find((item) => item.id === activeTabId);
    if (snoozing) {
      if (selected) goOn(tab, target);
    } else if (target === "Active" && !unpinning) {
      show(tab);
    }
    setUndo({
      label: snoozing ? wakeNote(until, Date.now()) : target === "Pinned" ? "Chat pinned" : unpinning ? "Unpinned" : from === "Snoozed" ? "Awake" : "Reopened",
      run: () => {
        restoreSnoozes(before);
        for (const item of pins) onPin(item, saved.get(item.id), !!item.pinned);
        if (selected && snoozing) onActivate(selected.id);
      },
    });
  }

  /** Archive whole conversations, or a subthread by itself, with one way back. */
  function archive(parents: readonly Tab[], label?: string): void {
    const members = parents.flatMap(family);
    const [only] = parents;
    if (parents.length === 1) keepFocus(only!);
    const selected = members.find((item) => item.id === activeTabId);
    const before = new Map(members.map((member) => [member.chatId!, snoozed.get(member.chatId!)]));
    if (selected && !goOn(parents.find((tab) => family(tab).includes(selected))!, "Archived", members)) {
      onNew(selected.projectId === NO_PROJECT ? undefined : selected.projectId);
    }
    for (const parent of parents) onArchive(parent.chatId!, true);
    setUndo({
      label: label ?? (members.some((member) => member.running) ? "Settled, still working" : "Chat settled"),
      run: () => {
        for (const parent of parents) onArchive(parent.chatId!, false);
        restoreSnoozes(before);
        if (selected) onActivate(selected.id);
      },
    });
  }

  /** False for a page that isn't a chat yet. One that can't go says why. */
  function put(id: string | undefined): boolean {
    const tab = id === undefined ? undefined : byId.get(id);
    if (tab?.chatId === undefined) return false;
    if (canGo(tab, "Archived")) archive([tab]);
    else if (waits(tab)) setUndo({ label: "It waits for your answer first" });
    else if (kept(tab)) setUndo({ label: "Settle it when its agent is done" });
    return true;
  }

  // The list stays mounted when hidden. Keep the command on the same family,
  // permissions and Undo path as a click, even when the composer has focus.
  useEffect(() => {
    const onArchiveEvent = (event: Event) => {
      const project = (event as CustomEvent<string | null>).detail;
      if (project === null) {
        // Mid-drag nothing moves, and nothing closes instead.
        if (busy || put(activeTabId)) event.preventDefault();
        return;
      }
      const due = everything.filter((tab) => groupOf(tab.projectId) === project && !nested(tab)
        && !family(tab).some((item) => item.pinned) && canGo(tab, "Archived"));
      if (due.length > 0) archive(due, `Settled ${due.length} ${due.length === 1 ? "chat" : "chats"}`);
    };
    const onUndoEvent = (event: Event) => {
      const { chats: gone, run, ...note } = (event as CustomEvent<Undo>).detail;
      const before = new Map([...snoozed].filter(([id]) => gone?.has(id)));
      setUndo({ ...note, ...(run ? { run: () => { run(); restoreSnoozes(before); } } : {}) });
    };
    window.addEventListener(ARCHIVE_EVENT, onArchiveEvent);
    window.addEventListener(UNDO_EVENT, onUndoEvent);
    return () => {
      window.removeEventListener(ARCHIVE_EVENT, onArchiveEvent);
      window.removeEventListener(UNDO_EVENT, onUndoEvent);
    };
  });

  /** What a parent's slot says for its subthreads, and which one it opens. */
  function jump(parent: Tab): { tab: Tab; kind: Attention; label: string } | undefined {
    const queue = attentionQueue(agents(parent));
    const request = queue.find(({ kind }) => isWaiting(kind));
    const collapsed = parent.chatId !== undefined && !openThreads.has(parent.chatId);
    const target = request ?? queue.find(({ kind }) => kind === "failed") ?? (collapsed ? queue[0] : undefined);
    if (!target) return undefined;
    const count = queue.filter((item) => (request ? isWaiting(item.kind) : item.kind === target.kind)).length;
    const mixed = request && queue.some((item) => isWaiting(item.kind) && item.kind !== target.kind);
    const word = ATTENTION_LABELS[target.kind];
    return { tab: target.tab, kind: target.kind, label: count === 1 ? word : mixed ? `${count} requests` : `${count} ${word.toLowerCase()}${isWaiting(target.kind) ? "s" : ""}` };
  }

  return {
    byId, shelfById, snoozed, children, family, agents, visiting,
    on: (shelf: Shelf): readonly Tab[] => shelves.get(shelf) ?? [],
    canGo, move, archive: put, nested, jump,
    undo, dismissUndo: () => setUndo(null),
  };
}

