// Where each chat belongs (needs you, pinned, working, the rest, snoozed,
// settled) and every way to move it. The rules and the storage are Klein's own
// (sidebar-shelves, chat-visits); only the drawing is the list's own.

import { useEffect, useRef, useState } from "react";
import { attentionOf, attentionQueue, isWaiting, lastTurnEnd, ATTENTION_LABELS, type Attention } from "../../attention.js";
import { holdOrder, shownTab, sortSidebarTabs } from "../../chat-sort.js";
import { hasOwnCopy, noteVisits, readyToSettle, useVisits } from "../../chat-visits.js";
import { focusAfterTriage, REOPEN_SETTLED_EVENT, SETTLE_CHAT_EVENT } from "../../sidebar-navigation.js";
import { groupOf } from "../../project-groups.js";
import { REMOTE_TAB_PREFIX } from "../../remote-workspace.js";
import { deferChat, familyShelf, loadDeferred, PUT_AWAY_SHELVES, SHELF_KEY, shelfOf, type DeferredChat, type Shelf } from "../../sidebar-shelves.js";
import { branchKey } from "../../tab-sidebar.js";
import { awaitingApproval, isCold, subthreadGroups, withSubthreads, type Tab } from "../../state.js";
import { NO_PROJECT, type ChatFilter, type ChatSummary } from "../../../shared/ipc.js";

export type Destination = "Pinned" | "Active" | "Snoozed" | "Settled";
/** How long what git said about a chat's own copy of the files holds. */
const LOOKED_FOR = 3_600_000;
export type Undo = { label: string; run: () => void; unasked?: boolean };

export function useShelves({
  tabs, saved, chats, scope, activeTabId, openThreads, filter, hold, busy, now, visibleOrder,
  onActivate, onNew, onResume, onPin, onToggleSubthreads,
}: {
  tabs: readonly Tab[];
  /** Closed chats, by the id of the row that stands for them. */
  saved: ReadonlyMap<string, ChatSummary>;
  chats: ReadonlyMap<string, ChatSummary>;
  scope: string | undefined;
  activeTabId: string | undefined;
  openThreads: ReadonlySet<string>;
  filter: ChatFilter;
  /** Keep the order as drawn. */
  hold: boolean;
  /** A drag or a menu is open: nothing leaves the list by itself. */
  busy: boolean;
  now: number;
  /** The rows on screen, top to bottom, to pick what to open after putting one away. */
  visibleOrder: () => string[];
  onActivate: (id: string) => void;
  onNew: (projectId: string | undefined) => void;
  onResume: (chat: ChatSummary) => void;
  onPin: (tab: Tab, saved: ChatSummary | undefined, pinned: boolean) => void;
  onToggleSubthreads: (id: string) => void;
}) {
  const [deferred, setDeferred] = useState(loadDeferred);
  const [woken, setWoken] = useState<ReadonlySet<string>>(new Set());
  const [undo, setUndo] = useState<Undo | null>(null);
  /** Chats settled by hand, the latest last, for Ctrl+Shift+T. */
  const settledByHand = useRef<{ chatId: string; at: number; run: () => void }[]>([]);
  const visits = useVisits();
  /** Whether a chat's own copy of the files had uncommitted changes, and when git was asked, by folder. */
  const [copies, setCopies] = useState<ReadonlyMap<string, { at: number; uncommitted: boolean }>>(new Map());
  const asking = useRef(false);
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
  /** Rows a long group always lists: something just brought them back. */
  const fresh = new Set(woken);
  const finished: Tab[] = [];
  for (const tab of tabs) {
    const chat = tab.chatId ? chats.get(tab.chatId) : undefined;
    const entry = tab.chatId ? deferred.get(tab.chatId) : undefined;
    const current = shelfOf(tab, chat, entry, now);
    if (tab.id === activeTabId && current !== "Active" && current !== reading.current.shelf) delete reading.current.shelf;
    const shelf = tab.id === activeTabId ? reading.current.shelf ?? current : current;
    if (entry && tab.chatId) {
      // For a closed chat the expired reminder is what tells it from ordinary
      // history. It is used up only when the chat reopens.
      if (saved.has(tab.id) && shelf === "Active") fresh.add(tab.chatId);
      else if (shelf !== "Snoozed" && shelf !== "Settled") {
        expired.add(tab.chatId);
        fresh.add(tab.chatId);
        waking.add(tab.startedBy ?? tab.chatId);
      } else if (entry.running && !tab.running) finished.push(tab);
    }
    // Closed chats stay findable without swelling the list.
    const history = saved.has(tab.id) && !entry && !tab.pinned && !woken.has(tab.chatId!);
    shelfById.set(tab.id, history ? "Settled" : shelf);
  }
  lastShelves.current = new Map(shelfById);

  const selectedChat = activeTabId ? byId.get(activeTabId)?.chatId : undefined;
  useEffect(() => {
    if (!expired.size && !finished.length) return;
    const next = new Map(deferred);
    // A request in one member wakes the whole family, so an old reminder
    // can't put the parent back to sleep when that child closes.
    for (const tab of tabs) {
      if (tab.chatId && next.has(tab.chatId) && waking.has(tab.startedBy ?? tab.chatId)) expired.add(tab.chatId);
    }
    // A snoozed turn may finish quietly, but its next turn must wake the chat.
    for (const tab of finished) {
      const id = tab.chatId!;
      const entry = next.get(id)!;
      next.set(id, { ...deferChat(tab, chats.get(id), entry.until), at: entry.at });
    }
    for (const id of expired) next.delete(id);
    setDeferred(next);
    noteVisits([...expired].map((id) => [id, { seen: Date.now() }] as const));
    if (expired.size) setWoken((current) => new Set([...current, ...expired]));
  }, [tabs, chats, now, deferred, saved]);
  useEffect(() => {
    if (selectedChat && woken.has(selectedChat)) {
      const next = new Set(woken);
      next.delete(selectedChat);
      setWoken(next);
    }
  }, [selectedChat, woken]);
  useEffect(() => {
    try { localStorage.setItem(SHELF_KEY, JSON.stringify(Object.fromEntries(deferred))); }
    catch { /* Keep changes in memory if storage is unavailable. */ }
  }, [deferred]);
  useEffect(() => {
    if (!undo) return;
    const timer = window.setTimeout(() => setUndo(null), undo.unasked ? 20_000 : 6000);
    return () => window.clearTimeout(timer);
  }, [undo]);

  // Families before shelves, and filters match a whole conversation: a chat
  // that matches always comes with the one that started it.
  const drawn = useRef<{ filter: ChatFilter; ids: string[] } | null>(null);
  const scoped = scope === undefined ? tabs : tabs.filter((tab) => groupOf(tab.projectId) === scope);
  const ids = sortSidebarTabs(scoped, chats).map((tab) => tab.id);
  const order = hold && drawn.current?.filter === filter ? holdOrder(ids, drawn.current.ids) : ids;
  drawn.current = { filter, ids: order };
  const ordered = withSubthreads(order.map((id) => byId.get(id)!));
  const children = subthreadGroups(ordered);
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
  /** The put-away chat on screen: it keeps a row in the open list while it is there. */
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
    if (PUT_AWAY_SHELVES.includes(shelf) && members.some((tab) => tab.id === activeTabId)) visiting = parent;
    on(shelf).push(parent);
  }
  const settledAt = (tab: Tab) => (tab.chatId ? deferred.get(tab.chatId)?.at ?? chats.get(tab.chatId)?.updatedAt ?? 0 : 0);
  on("Settled").sort((a, b) => settledAt(b) - settledAt(a));

  /** Settle several conversations at once, with one way back. */
  function settleTogether(parents: readonly Tab[], label: string) {
    const members = parents.flatMap(family).filter((tab) => tab.chatId !== undefined);
    setDeferred((current) => {
      const next = new Map(current);
      for (const member of members) next.set(member.chatId!, deferChat(member, chats.get(member.chatId!)));
      return next;
    });
    setUndo({
      label,
      unasked: true,
      run: () => {
        noteVisits(members.map((member) => [member.chatId!, { seen: Date.now() }] as const));
        setDeferred((current) => {
          const next = new Map(current);
          for (const member of members) next.delete(member.chatId!);
          return next;
        });
      },
    });
  }

  // Quiet chats leave by themselves, a whole conversation at a time, and only
  // while someone is there to see it and take it back.
  const listed = new Set(ordered.map((tab) => tab.chatId));
  const due = busy ? [] : ordered.filter((tab) => {
    if (tab.chatId === undefined || (tab.startedBy !== undefined && listed.has(tab.startedBy))) return false;
    return family(tab).every((member) => member.id !== activeTabId && !saved.has(member.id)
      && shelfById.get(member.id) === "Active"
      && readyToSettle(member, chats.get(member.chatId!), visits.get(member.chatId!), now));
  });
  // Uncommitted changes in a chat's own copy are easily forgotten with the
  // chat, so it stays. All of them are asked about before any chat leaves:
  // one note has to take the whole lot back.
  const ownCopies = new Map(due.flatMap(family).filter((tab) => tab.local && hasOwnCopy(tab)).map((tab) => [branchKey(tab), tab]));
  const unasked = [...ownCopies].filter(([folder]) => now - (copies.get(folder)?.at ?? 0) >= LOOKED_FOR);
  const unaskedKey = unasked.map(([folder]) => folder).join("\n");
  useEffect(() => {
    if (unaskedKey === "" || asking.current || !document.hasFocus()) return;
    asking.current = true;
    void (async () => {
      const answers = new Map<string, { at: number; uncommitted: boolean }>();
      for (const [folder, tab] of unasked) {
        let uncommitted = true;
        try {
          uncommitted = await window.klein.gitUncommitted({ projectId: tab.projectId, chatId: tab.chatId! });
        } catch { /* It can't be told, so the chat stays. */ }
        answers.set(folder, { at: Date.now(), uncommitted });
      }
      asking.current = false;
      setCopies((current) => new Map([...current, ...answers]));
    })();
  }, [unaskedKey, now]);
  const quiet = unasked.length > 0 ? [] : due.filter((tab) =>
    !family(tab).some((member) => ownCopies.has(branchKey(member)) && copies.get(branchKey(member))!.uncommitted));
  const quietKey = quiet.map((tab) => tab.id).join();
  useEffect(() => {
    if (quietKey === "" || !document.hasFocus()) return;
    settleTogether(quiet, `Settled ${quiet.length} quiet ${quiet.length === 1 ? "chat" : "chats"}`);
  }, [quietKey, now]);

  // Fold a family once its last result has been read; opening it again by hand
  // lasts until another turn finishes.
  const previousRead = useRef(read);
  useEffect(() => {
    for (const id of read) {
      if (!previousRead.current.has(id) && openThreads.has(id)) onToggleSubthreads(id);
    }
    previousRead.current = read;
  });

  function canGo(tab: Tab, target: Destination): boolean {
    const shelf = shelfById.get(tab.id);
    if (shelf === target) return false;
    const pinned = family(tab).some((item) => item.pinned);
    // A synthesized remote row has no local tab to pin or unpin yet.
    if (tab.id.startsWith(REMOTE_TAB_PREFIX) && (target === "Pinned" || tab.pinned)) return false;
    if (target === "Active") return pinned || PUT_AWAY_SHELVES.includes(shelf!);
    if (target === "Pinned") return !pinned;
    return tab.chatId !== undefined && !family(tab).some(awaitingApproval);
  }

  /** From a chat that was put away to the next one worth opening, if there is any. */
  function goOn(tab: Tab, target: Destination): boolean {
    const members = family(tab);
    const rows = visibleOrder().map((id) => byId.get(id));
    const index = rows.indexOf(tab);
    const after = rows.slice(index + 1);
    const before = rows.slice(0, Math.max(0, index));
    const available = (item: Tab | undefined): item is Tab =>
      !!item && !members.includes(item) && !PUT_AWAY_SHELVES.includes(shelfById.get(item.id)!);
    // Only deliberately settling the open chat reads the next reply. Follow
    // the visible order and wrap, skipping requests and agents' own replies.
    const reply = target === "Settled" && [...after, ...before].find((item) =>
      available(item) && item.unread && !item.running && !nested(item));
    const other = reply || [...after, ...before.reverse()].find((item) => available(item) && !attentionOf(item));
    if (other) onActivate(other.id);
    return !!other;
  }
  const leave = (tab: Tab) => { if (!goOn(tab, "Settled")) onNew(tab.projectId === NO_PROJECT ? undefined : tab.projectId); };

  function move(tab: Tab, target: Destination, until?: number, leaving = false) {
    if (!canGo(tab, target)) return;
    // A menu from the keyboard restores focus to the opener before committing.
    const focused = document.activeElement;
    if ((target === "Snoozed" || target === "Settled") && focused instanceof HTMLElement && focused.dataset["shelfId"] === tab.id) {
      focusAfterTriage(focused, true);
    }
    const closed = saved.get(tab.id);
    const from = shelfById.get(tab.id)!;
    const members = family(tab);
    const pins = target === "Pinned" ? [tab] : members.filter((item) => item.pinned);
    const puttingAway = target === "Settled" || target === "Snoozed";
    const unpinning = target === "Active" && pins.length > 0;
    if (!puttingAway) noteVisits(members.flatMap((item) => (item.chatId ? [[item.chatId, { seen: Date.now() }] as const] : [])));
    const next = new Map(deferred);
    const before = new Map<string, DeferredChat | undefined>();
    for (const member of members) {
      const id = member.chatId;
      if (!id) continue;
      const history = saved.get(member.id);
      before.set(id, deferred.get(id) ?? (history && from === "Settled" ? deferChat(member, history) : undefined));
      if (puttingAway) next.set(id, deferChat(member, chats.get(id), until));
      else next.delete(id);
    }
    setDeferred(next);
    for (const item of pins) onPin(item, saved.get(item.id), target === "Pinned");
    const selected = members.find((item) => item.id === activeTabId);
    if (!puttingAway) {
      if (target === "Active") {
        if (closed && tab.pinned) setWoken((current) => new Set([...current, closed.id]));
        else if (closed) onResume(closed);
        else if (!unpinning) onActivate(tab.id);
      }
    } else if (selected) {
      if (leaving) leave(tab);
      else goOn(tab, target);
    }
    const forget = () => {
      settledByHand.current = settledByHand.current.filter((entry) => !members.some((member) => member.chatId === entry.chatId));
    };
    forget();
    const note: Undo = {
      label: target === "Settled" && members.some((member) => member.running) ? "Settled, still working"
        : target !== "Active" ? `Chat ${target.toLowerCase()}` : unpinning ? "Unpinned" : from === "Snoozed" ? "Awake" : "Reopened",
      run: () => {
        forget();
        setDeferred((current) => {
          const restored = new Map(current);
          for (const [id, old] of before) {
            if (old) restored.set(id, old);
            else restored.delete(id);
          }
          return restored;
        });
        for (const item of pins) onPin(item, saved.get(item.id), !!item.pinned);
        if (selected && puttingAway) onActivate(selected.id);
      },
    };
    setUndo(note);
    if (target === "Settled") settledByHand.current.push({ chatId: tab.chatId!, at: Date.now(), run: note.run });
  }

  /** Settle a chat, or say that this one can't be: one not sent yet, a subthread, one that waits for an answer. `leaving` also goes on from one that is away already. */
  function settle(id: string | undefined, leaving = false): boolean {
    const tab = id === undefined ? undefined : byId.get(id);
    if (!tab || nested(tab)) return false;
    if (PUT_AWAY_SHELVES.includes(shelfById.get(tab.id)!)) {
      if (leaving) leave(tab);
      return leaving;
    }
    if (!canGo(tab, "Settled")) return false;
    move(tab, "Settled", undefined, leaving);
    return true;
  }

  // The list stays mounted when hidden. Keep the command on the same family,
  // permissions and Undo path as a click, even when the composer has focus.
  useEffect(() => {
    const settleOpen = (event: Event) => {
      // Mid-drag or with the snooze times open nothing moves, and nothing closes instead.
      if (busy || settle(activeTabId, event instanceof CustomEvent)) event.preventDefault();
    };
    const reopen = (event: Event) => {
      for (let last = settledByHand.current.at(-1); last && last.at > (event as CustomEvent<number>).detail; last = settledByHand.current.at(-1)) {
        settledByHand.current.pop();
        const tab = tabs.find((item) => item.chatId === last!.chatId);
        // Back by itself since, archived or deleted: on to the one before it.
        if (!tab || shelfById.get(tab.id) !== "Settled") continue;
        event.preventDefault();
        last.run();
        setUndo(null);
        const closed = saved.get(tab.id);
        if (closed) onResume(closed);
        else onActivate(tab.id);
        return;
      }
    };
    window.addEventListener(SETTLE_CHAT_EVENT, settleOpen);
    window.addEventListener(REOPEN_SETTLED_EVENT, reopen);
    return () => {
      window.removeEventListener(SETTLE_CHAT_EVENT, settleOpen);
      window.removeEventListener(REOPEN_SETTLED_EVENT, reopen);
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
    byId, shelfById, deferred, fresh, children, family, agents, visiting,
    on: (shelf: Shelf): readonly Tab[] => shelves.get(shelf) ?? [],
    canGo, move, settle, nested, jump,
    undo, dismissUndo: () => setUndo(null),
  };
}

