// Needs you keeps unanswered requests visible above Done and Working.
// Projects, Snoozed and Settled expand under the inbox, one at a time.

import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import { CheckCheck, ChevronRight, Clock3, Folder, FolderPlus, ListFilter, Loader2, Pin, Plus, Search, SquareCheck, SquarePen } from "../../icons/index.js";
import { ATTENTION_LABELS, attentionLine, attentionOf, attentionQueue, isWaiting, lastTurnEnd } from "../../attention.js";
import { arrangeTabs, filtering, holdGroups, listedOrder, moveProject, openProviders, type ListedOrder } from "../../chat-sort.js";
import { Button, IconButton, ItemButton } from "../../controls.js";
import { modalOpen, useMinuteClock } from "../../hooks.js";
import { ContextMenu, MENU_SEPARATOR, type MenuEntry } from "../../menu.js";
import { usePets } from "../../pets.js";
import { groupOf, projectGroups } from "../../project-groups.js";
import { ProjectIcon } from "../../project-icon.js";
import { keysFor, useShortcutHeld } from "../../shortcuts.js";
import { NEXT_CHAT_EVENT, revealActive, tabStopId } from "../../sidebar-navigation.js";
import { wakeLabel } from "../../sidebar-shelves.js";
import { coldTab, familyCut, formatAge, replaceableDraft, subthreadGroups, subthreadRows, visibleGroupTabs, type Tab } from "../../state.js";
import { agentMenu, branchKey, describeBranch, groupTitle, numberRows, showsBranch, useBranches } from "../../tab-sidebar.js";
import { chatVisits } from "../../chat-visits.js";
import { lastResult, resultFact } from "../../last-result.js";
import { resultLabel } from "../../turn-result.js";
import type { TabMenuTarget } from "../../sidebar-navigation.js";
import { DEFAULT_CHAT_FILTER, LOCAL_CONNECTION_ID, NO_PROJECT, type ChatFilter, type ChatSummary, type ConnectionInfo, type Project } from "../../../shared/ipc.js";
import { snoozeChoice, type SnoozeFor } from "../../../shared/put-away.js";
import { useMachines } from "../../machine-status.js";
import { MachineMark } from "./machine.js";
import { DrawerBody } from "./drawer.js";
import { holdSections, inboxSections, nextUp, SECTIONS, type Sections } from "./inbox.js";
import { focusPrompt, Row, type RowAct } from "./row.js";
import { useSlide } from "./slide.js";
import { useShelves } from "./use-shelves.js";

/** Chats a project lists before "more", and how many each press adds. */
const PREVIEW = 5;
const PAGE = 5;
const SETTLED_PAGE = 50;
const EARLIER_PAGE = 20;
/** A read chat stays in the list this long after its last message or visit. */
const ACTIVE_FOR = 24 * 3_600_000;
/** Read chats listed however long ago that was, so the list isn't bare after a break. */
const AT_HAND = 3;
const EARLIER_KEY = "klein.sidebar.earlier";
const WORKING_KEY = "klein.sidebar.working";
/** A pointer at rest this long isn't on its way to a row. */
const AT_REST = 1500;
const CHAT = "application/x-klein-chat";
const PROJECT = "application/x-klein-project";

type Drawer = "Settled" | "Snoozed" | "Projects";

type At = { x: number; y: number; keyboard: boolean };
type Drag = { kind: "chat" | "project"; id: string };

/** What was left open the last time. */
function wasOpen(key: string, fallback = false) {
  try {
    const value = localStorage.getItem(key);
    return value === null ? fallback : value === "1";
  } catch { return fallback; }
}
const keepOpen = (key: string, open: boolean) => { try { localStorage.setItem(key, open ? "1" : "0"); } catch { /* Session only. */ } };

function below(event: { currentTarget: HTMLElement; detail: number }): At {
  const box = event.currentTarget.getBoundingClientRect();
  // A click from the keyboard has no pointer position.
  return { x: box.left, y: box.bottom + 4, keyboard: event.detail === 0 };
}

export interface SidebarProps {
  nightly?: boolean;
  tabs: Tab[];
  /** Chats whose agent is using the computer: their rows show a small screen. */
  computerChats: ReadonlySet<string>;
  projects: Project[];
  connections: ConnectionInfo[];
  /** Stored history and each open chat’s last activity. */
  chats: ChatSummary[];
  /** Projects with a command from the Run panel still running. */
  runningProjects: ReadonlySet<string>;
  activeTabId: string | undefined;
  collapsed: ReadonlySet<string>;
  /** Chats showing the ones they started. The rest keep them behind a caret. */
  openThreads: ReadonlySet<string>;
  /** Slid away (⌘B, or a side panel on a narrow window); kept mounted so it can slide back. */
  hidden: boolean;
  onDismissOverlay?: (() => void) | undefined;
  /** The chat or project whose context menu is open, so it stays marked while the pointer is in the menu. */
  menuTabId: string | undefined;
  menuProjectId: string | undefined;
  filter: ChatFilter;
  /** Keep the order as drawn (⌃Tab or ⌃PageDown is walking the chats). */
  hold: boolean;
  /** Every project, in the user's order. */
  projectOrder: readonly string[];
  onFilterChange: (filter: ChatFilter) => void;
  onReorderProjects: (order: string[]) => void;
  onActivate: (tabId: string) => void;
  onResume: (chat: ChatSummary) => void;
  /** Close a page that isn't a chat yet. */
  onClose: (tabId: string) => void;
  /** Archive a chat with its subthreads, or bring them back. */
  onArchive: (chatId: string, archived: boolean) => void;
  /** The background service is from before an update, and archiving would stop an agent at work. */
  archiveStops: boolean;
  snoozeFor: SnoozeFor;
  /** Without a project named: the one last used. */
  onNewTab: (projectId?: string) => void;
  /** Move a project-less thread (open tab or saved chat from Recents) into a local project. */
  onMoveToProject?: ((target: { tabId?: string; chatId?: string }, projectId: string) => void) | undefined;
  onToggleCollapse: (projectId: string) => void;
  onToggleSubthreads: (chatId: string) => void;
  onMarkUnread: (id: string, savedChatId?: string) => void;
  onTabMenu: (target: TabMenuTarget) => void;
  onProjectMenu: (target: { projectId: string; x: number; y: number }) => void;
  onTogglePin: (id: string) => void;
  onPinSaved: (chatId: string, pinned: boolean) => void;
  onSearch: () => void;
  onAddProject: () => void;
  /** Only projects are available when scoped to one remote computer. */
  remoteWorkspace?: boolean;
}

/** A little loop in the line of light from New chat. */
function NightSky() {
  const trail = useId();
  return (
    <svg className="night-sky" role="img" aria-label="Klein Nightly" viewBox="0 0 164 48" fill="currentColor">
      <defs>
        <linearGradient id={trail}>
          <stop stopColor="var(--accent)" stopOpacity="0" />
          <stop offset=".55" stopColor="var(--accent)" stopOpacity=".55" />
          <stop offset="1" stopColor="currentColor" />
        </linearGradient>
      </defs>
      <path
        d="M6 27C40 36 93 25 87 13C81 2 53 43 127 18"
        stroke={`url(#${trail})`} strokeWidth="1.25" strokeLinecap="round" fill="none"
      />
      <path d="M128 9Q129 16 136 17Q129 18 128 26Q127 18 120 17Q127 16 128 9Z" />
      <path opacity=".75" d="M51 12Q51.5 16 55 16.5Q51.5 17 51 21Q50.5 17 47 16.5Q50.5 16 51 12Z" />
      <g stroke="currentColor" strokeLinecap="round">
        <path opacity=".85" strokeWidth="2" d="M31 22h0 M68 34h0 M103 15h0 M140 29h0" />
        <path opacity=".55" strokeWidth="1.5" d="M14 17h0 M42 35h0 M61 10h0 M94 33h0 M113 28h0 M143 12h0" />
      </g>
    </svg>
  );
}

export const Sidebar = memo(function Sidebar({
  nightly, tabs, computerChats, projects, connections, chats, runningProjects, activeTabId, collapsed, openThreads, hidden, onDismissOverlay,
  menuTabId, menuProjectId, filter, hold: walking, projectOrder, onFilterChange, onReorderProjects, onActivate, onResume, onClose, onArchive, archiveStops, snoozeFor,
  onNewTab, onMoveToProject, onToggleCollapse, onToggleSubthreads, onTabMenu, onMarkUnread, onProjectMenu, onTogglePin,
  onPinSaved, onSearch, onAddProject, remoteWorkspace = false,
}: SidebarProps) {
  const nav = useRef<HTMLElement>(null);
  const numbered = useShortcutHeld();
  const hold = walking || numbered;
  const scroller = useRef<HTMLDivElement>(null);
  const [scope, setScope] = useState<string>();
  const [drawer, setDrawer] = useState<Drawer | null>(null);
  const [extra, setExtra] = useState<ReadonlyMap<string, number>>(new Map());
  const [workingOpen, setWorkingOpen] = useState(() => wasOpen(WORKING_KEY, true));
  const [moving, setMoving] = useState(false);
  const rest = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(rest.current), []);
  const [earlierShown, setEarlierShown] = useState(() => (wasOpen(EARLIER_KEY) ? EARLIER_PAGE : 0));
  const [held, setHeld] = useState(false);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [over, setOver] = useState<{ key: string; after?: boolean } | null>(null);
  const [newAt, setNewAt] = useState<ReturnType<typeof below> | null>(null);
  const [viewAt, setViewAt] = useState<At | null>(null);
  const [scopeAt, setScopeAt] = useState<At | null>(null);
  const now = useMinuteClock();
  const pets = usePets();
  const machines = useMachines(connections.some((connection) => connection.kind === "remote"));
  const platforms = useMemo(() => new Map(machines?.machines.map(({ connection, health }) => [connection.id, health?.platform])), [machines]);
  const [doneOpen, setDoneOpen] = useState(true);
  // Keep the header independent of previous renders and their Undo timelines.
  const toggleDone = useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
    if (event.detail) event.currentTarget.blur();
    setDoneOpen((open) => !open);
  }, []);
  const [settledLimit, setSettledLimit] = useState(SETTLED_PAGE);
  const byChat = useMemo(() => new Map(chats.map((chat) => [chat.id, chat])), [chats]);
  const byProject = useMemo(() => new Map(projects.map((project) => [project.id, project])), [projects]);
  const scoped = scope === undefined ? undefined : byProject.get(scope);

  const settled = useMemo(() => {
    if (remoteWorkspace) return [];
    const when = (chat: ChatSummary) => chat.archivedAt ?? chat.updatedAt;
    return chats.filter((chat) => chat.archived && !(chat.startedBy && byChat.get(chat.startedBy)?.archived))
      .sort((a, b) => when(b) - when(a));
  }, [chats, byChat, remoteWorkspace]);

  // A chat with a tab and one without are the same row.
  const { all, saved, openTabs, loose } = useMemo(() => {
    const openTabs: Tab[] = [];
    const loose: Tab[] = [];
    const saved = new Map<string, ChatSummary>();
    const open = new Set<string>();
    for (const tab of tabs) {
      if (tab.chatId !== undefined) {
        if (byChat.get(tab.chatId)?.archived) continue;
        open.add(tab.chatId);
      }
      // An untouched new-chat page isn't a chat yet: New chat is where it lives.
      if (tab.error === undefined && replaceableDraft(tab)) continue;
      if (tab.projectId !== NO_PROJECT) openTabs.push(tab);
      else if (!remoteWorkspace) loose.push(tab);
    }
    const all = [...openTabs, ...loose];
    if (!remoteWorkspace) {
      for (const chat of byChat.values()) {
        if (chat.archived || open.has(chat.id)) continue;
        const id = `recent-${chat.id}`;
        saved.set(id, chat);
        const tab = coldTab({ id, projectId: chat.projectId, connectionId: chat.connectionId }, chat);
        if (chat.projectId === NO_PROJECT) loose.push(tab);
        all.push(tab);
      }
    }
    return { all, saved, openTabs, loose };
  }, [tabs, byChat, remoteWorkspace]);

  const visibleOrder = () => [...(nav.current?.querySelectorAll<HTMLElement>("[data-tab-list] [data-shelf-id]") ?? [])].map((row) => row.dataset["shelfId"]!);
  const shelves = useShelves({
    tabs: all, saved, chats: byChat, scope, activeTabId, openThreads, filter,
    hold: held || hold || drag !== null, busy: drag !== null, now, archiveStops, snoozeFor, visibleOrder,
    onActivate, onArchive, onMarkUnread, onNew: onNewTab, onResume, onToggleSubthreads,
    onPin: (tab, closed, pinned) => (closed ? onPinSaved(closed.id, pinned) : onTogglePin(tab.id)),
  });
  const { on, byId, visiting } = shelves;
  const branches = useBranches({ tabs, hidden, activeTabId, list: nav, tabOf: (id) => byId.get(id) });

  // A chat opened from Search or a notification may be outside the filter.
  useLayoutEffect(() => {
    const active = tabs.find((tab) => tab.id === activeTabId);
    if (active) setScope((id) => (id === groupOf(active.projectId) ? id : undefined));
  }, [activeTabId, remoteWorkspace]);

  // Every time the list is drawn, for rows that come or go while the numbers show.
  useLayoutEffect(() => (numbered ? numberRows() : undefined));

  useLayoutEffect(() => {
    if (!onDismissOverlay) return;
    nav.current?.querySelector<HTMLElement>(".list-nav button")?.focus({ preventScroll: true });
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || modalOpen()) return;
      event.preventDefault();
      onDismissOverlay();
      document.querySelector<HTMLElement>(".sidebar-toggle")?.focus();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [onDismissOverlay]);

  // Hiding makes the list inert, which would drop a focused row's focus on the page.
  useLayoutEffect(() => {
    if (hidden && nav.current?.contains(document.activeElement)) {
      focusPrompt();
    }
  }, [hidden]);

  // ---- the inbox ----

  const lastTouched = (tab: Tab) => Math.max(...shelves.family(tab).map((item) => byChat.get(item.chatId ?? "")?.updatedAt ?? now));
  const drawnSections = useRef<{ filter: ChatFilter; scope: string | undefined; rows: Sections; reading: string | undefined } | null>(null);
  const before = drawnSections.current;
  // A reply that was opened stays where it is until another chat is.
  const reading = before && [...before.rows.needs, ...before.rows.done].find((tab) => tab.id === activeTabId && (tab.unread || tab.id === before.reading))?.id;
  const { pinned, read, ...top } = inboxSections(on, lastTouched, shelves.family, reading ?? undefined);
  // Reading a reply doesn't end the work: what was busy or opened lately stays, however many that are.
  const active = (tab: Tab) => now - Math.max(lastTouched(tab), ...shelves.family(tab).map((item) => item.openedAt ?? 0)) < ACTIVE_FOR;
  const visited = new Set([...read].sort((a, b) => (b.openedAt ?? 0) - (a.openedAt ?? 0)).slice(0, AT_HAND));
  const atHand = (tab: Tab) => active(tab) || visited.has(tab) || tab === visiting
    || shelves.family(tab).some((item) => item.id === activeTabId);
  const own = visiting ? [visiting, ...read] : read;
  const listed = new Set(own.filter(atHand));
  const fresh: Sections = { ...top, chats: [...pinned, ...listed], earlier: own.filter((tab) => !listed.has(tab)) };
  const sections = (held || hold || drag) && before?.filter === filter && before.scope === scope
    ? holdSections(fresh, before.rows, moving || drag !== null) : fresh;
  drawnSections.current = { filter, scope, rows: sections, reading: reading ?? undefined };
  const openWorks = sections.working.some((tab) => shelves.family(tab).some((item) => item.id === activeTabId));

  // Going on after an answer follows the list as it is drawn, also while it is hidden.
  useEffect(() => {
    const next = () => {
      const target = nextUp(sections, shelves.family, activeTabId);
      if (target) onActivate(target.id);
    };
    window.addEventListener(NEXT_CHAT_EVENT, next);
    return () => window.removeEventListener(NEXT_CHAT_EVENT, next);
  });

  // ---- the projects list ----

  const pinnedProjects = new Set(projects.filter((project) => project.pinned === true).map((project) => groupOf(project.id)));
  const drawnProjects = useRef<{ filter: ChatFilter; order: ListedOrder } | null>(null);
  const sortedProjects = drawer !== "Projects" ? [] : [
    ...arrangeTabs(openTabs, filter, { activeTabId, chats: byChat, order: projectOrder, pinnedProjects }),
    ...arrangeTabs(loose, filter, { activeTabId, chats: byChat, order: [] }),
  ];
  const projectList = (held || hold) && drawnProjects.current?.filter === filter
    ? holdGroups(sortedProjects, drawnProjects.current.order) : sortedProjects;
  drawnProjects.current = { filter, order: listedOrder(projectList) };
  const heads = projects.filter((project) => groupOf(project.id) === project.id);
  const runningGroups = new Set([...runningProjects].map(groupOf));

  // ---- moving things ----

  const dragged = drag?.kind === "chat" ? byId.get(drag.id) : undefined;
  const canJoin = (tab: Tab | undefined, projectId: string) =>
    tab !== undefined && tab.projectId === NO_PROJECT && onMoveToProject !== undefined && !remoteWorkspace
    && byProject.get(projectId) !== undefined && byProject.get(projectId)!.connectionId === undefined;
  const join = (tab: Tab, projectId: string) => onMoveToProject?.({
    ...(saved.has(tab.id) ? {} : { tabId: tab.id }), ...(tab.chatId !== undefined ? { chatId: tab.chatId } : {}),
  }, projectId);
  const endDrag = () => { setDrag(null); setOver(null); };
  // A list that opens mid-drag can replace the row being dragged, and then no
  // dragend arrives. The pointer only moves again once the drag is over.
  useEffect(() => {
    if (!drag) return;
    document.addEventListener("pointermove", endDrag, { once: true });
    return () => document.removeEventListener("pointermove", endDrag);
  }, [drag]);
  /** The handlers that make an element take what is being dragged. */
  const drop = (key: string, accepts: boolean, run: (after: boolean) => void, halves = false) => ({
    onDragOver: (event: DragEvent<HTMLElement>) => {
      if (!accepts) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = "move";
      const box = event.currentTarget.getBoundingClientRect();
      const after = halves && event.clientY > box.top + box.height / 2;
      setOver((current) => (current?.key === key && (current.after ?? false) === after ? current : { key, after }));
    },
    onDragLeave: (event: DragEvent<HTMLElement>) => {
      if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setOver(null);
    },
    onDrop: (event: DragEvent<HTMLElement>) => {
      if (!accepts) return;
      event.preventDefault();
      event.stopPropagation();
      const box = event.currentTarget.getBoundingClientRect();
      run(halves && event.clientY > box.top + box.height / 2);
      endDrag();
    },
  });

  // Rows are memoised, so what they call has to stay the same function.
  const snoozeLabel = `Snooze for ${snoozeChoice(snoozeFor).label}`;
  const actRef = useRef<RowAct>(() => undefined);
  actRef.current = (what, id) => {
    const tab = byId.get(id);
    if (!tab) return;
    if (what === "pin") shelves.move(tab, tab.pinned ? "Active" : "Pinned");
    else if (what === "archive") shelves.archive(id);
    else if (what === "snooze") shelves.move(tab, "Snoozed");
    else if (what === "wake") shelves.move(tab, "Active");
    else {
      const target = shelves.jump(tab);
      if (!target) return;
      if (tab.chatId && !openThreads.has(tab.chatId)) onToggleSubthreads(tab.chatId);
      onActivate(target.tab.id);
    }
  };
  const act = useCallback<RowAct>((...args) => actRef.current(...args), []);
  const activateRef = useRef<(id: string) => void>(() => undefined);
  activateRef.current = (id) => {
    const closed = saved.get(id);
    if (closed) onResume(closed);
    else onActivate(id);
  };
  const activate = useCallback((id: string) => activateRef.current(id), []);
  const menuRef = useRef(onTabMenu);
  menuRef.current = (target) => onTabMenu({ ...target, shelving: shelving(target.tabId) });
  const openMenu = useCallback((target: Parameters<typeof onTabMenu>[0], savedChatId?: string) =>
    menuRef.current(savedChatId === undefined ? target : { ...target, savedChatId }), []);
  // Middle click and Delete archive like Ctrl+W does; only a page that isn't a chat yet closes.
  const closeRef = useRef(onClose);
  closeRef.current = (id) => { if (!shelves.archive(id)) onClose(id); };
  const close = useCallback((id: string) => closeRef.current(id), []);

  /** What a chat's menu says about putting it away. Picked later, so each item asks for the list as it is then. */
  function shelving(id: string): MenuEntry[] {
    const tab = byId.get(id);
    if (tab?.chatId === undefined) return [];
    const pick = (what: "archive" | "snooze" | "wake") => () => actRef.current(what, id);
    return [
      ...(shelves.nested(tab) ? [] : shelves.shelfById.get(id) === "Snoozed" ? [{ label: "Wake", onSelect: pick("wake") }]
        : [{ label: snoozeLabel, disabled: !shelves.canGo(tab, "Snoozed"), onSelect: pick("snooze") }]),
      {
        label: "Settle chat",
        ...(id === activeTabId ? { hint: keysFor("close-tab") } : {}),
        disabled: !shelves.canGo(tab, "Archived"),
        onSelect: pick("archive"),
      },
    ];
  }

  const serverLabel = (id: string | undefined) => (id === undefined ? undefined : connections.find((entry) => entry.id === id)?.label ?? "a server");

  function row(tab: Tab, place: "open" | "away" | "project", nested: "mid" | "last" | undefined, agents: readonly Tab[], tabStop: boolean, outside: boolean, asks = false) {
    const chat = tab.chatId === undefined ? undefined : byChat.get(tab.chatId);
    const shelf = shelves.shelfById.get(tab.id);
    const away = shelf === "Snoozed";
    const until = away && tab.chatId ? shelves.snoozed.get(tab.chatId)?.until : undefined;
    const project = byProject.get(tab.projectId);
    const head = projectGroups().has(tab.projectId) ? byProject.get(groupOf(tab.projectId)) : undefined;
    const elsewhere = tab.execution || (head !== undefined && tab.connectionId !== (head.connectionId ?? LOCAL_CONNECTION_ID));
    const branch = tab.local ? branches.get(branchKey(tab)) : undefined;
    const badged = branch != null && showsBranch(tab, chat, branch);
    const attention = attentionOf(tab);
    const child = agents.length > 0 ? shelves.jump(tab) : undefined;
    const jump = attention === undefined || (child && isWaiting(child.kind) && !isWaiting(attention)) ? child : undefined;
    const last = nested && !attention && !tab.running ? (tab.status === "error" || tab.lost ? "failed" : lastTurnEnd(tab)) : undefined;
    const collapsedFamily = agents.length > 0 && tab.chatId !== undefined && !openThreads.has(tab.chatId);
    // A failure that was just opened keeps its line, or the rows under it would move up under the pointer.
    const line = !asks ? undefined
      : attentionLine(tab, attention ?? (tab.id === reading && !tab.running && lastTurnEnd(tab) === "failed" ? "failed" : undefined))
        ?? (jump && collapsedFamily ? attentionLine(jump.tab) : undefined);
    // An unloaded chat is told from its last visit. One on a server may have gone on since.
    const result = attention !== "done" ? undefined : tab.items.length > 0 ? lastResult(tab.items)
      : tab.local && tab.chatId !== undefined ? chatVisits().get(tab.chatId)?.result : undefined;
    return (
      <Row
        key={tab.id}
        id={tab.id}
        chatId={tab.chatId}
        title={tab.title}
        status={tab.status}
        provider={tab.provider}
        running={tab.running}
        computer={tab.chatId !== undefined && computerChats.has(tab.chatId)}
        platform={platforms.get(tab.connectionId)}
        machine={elsewhere || tab.connectionId !== LOCAL_CONNECTION_ID ? (tab.connectionId === LOCAL_CONNECTION_ID ? "This computer" : serverLabel(tab.connectionId)) : undefined}
        remote={tab.connectionId !== LOCAL_CONNECTION_ID}
        pinned={tab.pinned === true}
        attention={attention}
        ended={last}
        pet={pets.settings.chatList ? pets.petFor(tab) : undefined}
        time={until !== undefined ? wakeLabel(until, now) : chat ? formatAge(now - chat.updatedAt) : ""}
        result={result && resultLabel(result)?.replaceAll(" · ", ", ")}
        fact={result && place === "open" ? resultFact(result)?.text : undefined}
        factBad={result !== undefined && resultFact(result)?.bad === true}
        line={line}
        projectName={outside ? project?.name ?? "No project" : undefined}
        branch={badged && branch.pr !== "none" ? branch.pr : undefined}
        branchLabel={badged ? describeBranch(branch) : ""}
        checks={badged && (branch.pr === "pending" || branch.pr === "failing") ? branch.checks : undefined}
        active={tab.id === activeTabId}
        tabStop={tabStop}
        menuOpen={tab.id === menuTabId}
        nested={nested}
        subthreadCount={agents.length}
        subthreadsCollapsed={collapsedFamily}
        subthreadsActive={agents.some((entry) => entry.id === activeTabId)}
        subthreadsRunning={agents.filter((entry) => entry.running).length}
        subthreadsAttention={collapsedFamily ? attentionQueue(agents)[0]?.kind : undefined}
        jumpTitle={jump?.tab.title}
        jumpLabel={jump?.label}
        jumpKind={jump?.kind}
        saved={saved.has(tab.id)}
        draggable={nested === undefined}
        canPin={nested === undefined && place === "open" && shelves.canGo(tab, tab.pinned ? "Active" : "Pinned")}
        canSnooze={nested === undefined && !away && place === "open" && shelves.canGo(tab, "Snoozed")}
        canArchive={nested === undefined && !away && place === "open" && shelves.canGo(tab, "Archived")}
        canWake={away}
        snoozeLabel={snoozeLabel}
        onActivate={activate}
        onClose={close}
        onMenu={openMenu}
        onMarkUnread={!tab.unread && !tab.running && tab.chatId ? onMarkUnread : undefined}
        onToggleSubthreads={onToggleSubthreads}
        act={act}
      />
    );
  }

  /** The read chats, behind one word that stays open or shut as it was left. */
  function earlierRows(tabs: readonly Tab[]) {
    return (
      <>
        {tabs.length > 0 && (
          <ItemButton kind="row" className="list-more list-earlier-row" data-slide="earlier" aria-expanded={earlierShown > 0} onClick={(event) => {
            if (event.detail) event.currentTarget.blur();
            keepOpen(EARLIER_KEY, earlierShown === 0);
            setEarlierShown(earlierShown > 0 ? 0 : EARLIER_PAGE);
          }}>
            <span>Earlier</span><ChevronRight className="list-caret" size={12} />
          </ItemButton>
        )}
        {earlierShown > 0 && rows(tabs.slice(0, earlierShown), "Earlier", "open", true)}
        {earlierShown > 0 && tabs.length > earlierShown && (
          <ItemButton kind="row" className="list-more" onClick={() => setEarlierShown(earlierShown + EARLIER_PAGE)}>More</ItemButton>
        )}
      </>
    );
  }

  /** Conversations with the chats they started, as one keyboard list. */
  function rows(parents: readonly Tab[], label: string, place: "open" | "away", outside = false) {
    const shown = parents.flatMap((tab) => (tab.chatId && openThreads.has(tab.chatId) ? shelves.family(tab) : [tab]));
    if (shown.length === 0) return null;
    const nested = subthreadRows(shown);
    const stop = tabStopId(shown, activeTabId);
    return (
      <div role="tablist" aria-label={label} aria-orientation="vertical">
        {shown.map((tab) => row(tab, place, nested.get(tab.id), nested.has(tab.id) ? [] : shelves.agents(tab), tab.id === stop, outside, label === "Needs you"))}
      </div>
    );
  }

  function more(key: string, total: number, shown: number, name: string) {
    const added = extra.get(key) ?? 0;
    if (total <= shown && added === 0) return null;
    const set = (count: number) => setExtra(new Map(extra).set(key, count));
    return (
      <ItemButton
        kind="row"
        className="list-more"
        data-slide={`more:${key}`}
        aria-expanded={total <= shown}
        aria-label={total > shown ? `${total - shown} more in ${name}` : `Show fewer in ${name}`}
        onClick={() => set(total > shown ? added + PAGE : 0)}
      >
        {total > shown ? `${total - shown} more` : "Show fewer"}
      </ItemButton>
    );
  }

  function projectGroup(group: ReturnType<typeof arrangeTabs>[number]) {
    const project = byProject.get(group.projectId);
    const loosely = group.projectId === NO_PROJECT;
    if (project === undefined && !loosely) return null;
    const name = project?.name ?? "No project";
    const isFolded = collapsed.has(group.projectId);
    const agents = subthreadGroups(group.tabs);
    const shown = visibleGroupTabs(group.tabs, openThreads);
    const nested = subthreadRows(shown);
    const wanted = PREVIEW + (extra.get(`project:${group.key}`) ?? 0);
    const selected = shown.findIndex((tab) => tab.id === activeTabId);
    let limit = familyCut(shown, Math.max(wanted, shown.filter((tab) => tab.pinned).length), nested);
    // The chat on screen is always listed, its own family with it.
    if (selected >= limit) limit = familyCut(shown, selected + 1, nested);
    const visible = shown.slice(0, limit);
    const stop = tabStopId(visible, activeTabId);
    const inPlace = drag?.kind === "project" && drag.id !== group.key && project !== undefined
      && pinnedProjects.has(drag.id) === pinnedProjects.has(group.key);
    const attention = isFolded ? attentionQueue(group.tabs)[0]?.kind : undefined;
    const running = group.tabs.filter((tab) => tab.running).length;
    return (
      <section
        key={group.key}
        className="list-group list-project"
        data-group-key={group.key}
        data-idle={group.tabs.length === 0 ? "" : undefined}
        data-drop={over?.key === `project:${group.key}` ? (drag?.kind === "project" ? (over.after ? "after" : "before") : "") : undefined}
        {...drop(`project:${group.key}`, inPlace || (project !== undefined && canJoin(dragged, project.id)), (after) => {
          if (drag?.kind === "project") onReorderProjects(moveProject(projectOrder, drag.id, group.key, after));
          else if (dragged && project) join(dragged, project.id);
        }, drag?.kind === "project")}
      >
        <div className="list-head" data-slide={`project:${group.key}`} data-menu-open={menuProjectId === group.key} draggable={project !== undefined}
          onDragStart={(event) => {
            if (!project) return;
            event.stopPropagation();
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData(PROJECT, project.id);
            setDrag({ kind: "project", id: group.key });
          }}
        >
          <ItemButton
            kind="trigger"
            aria-expanded={group.tabs.length > 0 ? !isFolded : undefined}
            aria-label={group.tabs.length === 0 ? `New chat in ${name}` : undefined}
            title={group.tabs.length === 0 ? `New chat in ${project?.path}` : groupTitle(project, projects, serverLabel)}
            onClick={() => (group.tabs.length === 0 ? onNewTab(group.projectId) : onToggleCollapse(group.projectId))}
            onContextMenu={(event) => {
              if (!project) return;
              event.preventDefault();
              const box = event.currentTarget.getBoundingClientRect();
              const keyboard = event.clientX === 0 && event.clientY === 0;
              onProjectMenu({ projectId: project.id, x: keyboard ? box.left + 12 : event.clientX, y: keyboard ? box.bottom : event.clientY });
            }}
          >
            {project && <ProjectIcon color={project.color} icon={project.icon} projectId={project.id} size={14} />}
            <span className="list-name">{name}</span>
            {project?.connectionId !== undefined && !remoteWorkspace && <MachineMark name={serverLabel(project.connectionId)!} platform={platforms.get(project.connectionId)} />}
            {project?.pinned && <Pin role="img" aria-label="Pinned" size={12} />}
            {runningGroups.has(group.key) && <span className="list-run" role="img" aria-label="A command is running" title="A command from Run is still running here" />}
            {attention ? <span className="row-state" data-kind={attention}>{ATTENTION_LABELS[attention]}</span>
              : group.tabs.length > 0 && <span className="list-count">{isFolded && running > 0 ? `${running} working` : group.tabs.length}</span>}
          </ItemButton>
          <IconButton size="xs" className="list-new" aria-label={`New chat in ${name}`} title={`New chat in ${name}`} onClick={() => onNewTab(group.projectId)}>
            <Plus size={14} />
          </IconButton>
        </div>
        {!isFolded && group.tabs.length > 0 && (
          <>
            <div role="tablist" aria-label={name} aria-orientation="vertical">
              {visible.map((tab) => row(tab, "project", nested.get(tab.id), tab.chatId ? agents.get(tab.chatId) ?? [] : [], tab.id === stop, false))}
            </div>
            {more(`project:${group.key}`, shown.length, visible.length, name)}
          </>
        )}
      </section>
    );
  }

  /** At most one drawer is open. */
  function drawerRow(name: Drawer, count: number, action?: ReactNode) {
    const open = drawer === name;
    const target = name === "Settled" ? "Archived" : name;
    const Mark = name === "Projects" ? Folder : name === "Settled" ? CheckCheck : Clock3;
    return (
      <div
        className="drawer-row"
        data-drop={over?.key === target ? "" : undefined}
        {...(target === "Projects"
          ? { onDragEnter: () => { if (dragged && !open) setDrawer("Projects"); } }
          : drop(target, dragged !== undefined && shelves.canGo(dragged, target), () => {
            if (target === "Archived") shelves.archive(dragged!.id);
            else shelves.move(dragged!, target);
          }))}
      >
        <ItemButton kind="disclosure" aria-expanded={open} onClick={() => setDrawer(open ? null : name)}>
          <Mark size={16} />
          <span className="list-name">{over?.key === name && name === "Snoozed" ? snoozeLabel : name}</span>
          {over?.key !== name && <span className="list-count">{count}</span>}
          <ChevronRight className="list-caret" size={12} />
        </ItemButton>
        {action}
      </div>
    );
  }

  const snoozed = on("Snoozed");
  const done = [...sections.done, ...sections.chats];
  const doneCount = done.length + sections.earlier.length;

  const order = `${doneOpen}/${earlierShown}/${workingOpen}/${[...openThreads].join()}/`
    + SECTIONS.map((name) => (name === "working" && !workingOpen ? [] : name === "earlier" ? sections.earlier.slice(0, earlierShown) : sections[name])
      .map((tab) => tab.id).join()).join("|");
  const fitKey = `${order}/${[...collapsed].join()}/${[...extra.values()].join()}`;

  // The chat on screen stays in view as it moves between shelves, unless the list was scrolled away from it.
  const following = useRef(true);
  const follow = () => {
    const box = scroller.current?.getBoundingClientRect();
    const row = activeTabId === undefined ? undefined : scroller.current?.querySelector(`[data-tab-id="${CSS.escape(activeTabId)}"]`)?.getBoundingClientRect();
    if (box && row) following.current = row.bottom > box.top && row.top < box.bottom;
  };
  useLayoutEffect(() => {
    if (nav.current && !hidden) revealActive(nav.current, activeTabId, "instant");
    following.current = true;
  }, [activeTabId, hidden]);
  useLayoutEffect(() => {
    if (nav.current && !hidden && following.current) revealActive(nav.current, activeTabId, "instant");
  }, [order]);
  // After the scroll above, which measures rows and must not find them mid-slide.
  useSlide(scroller, order, drag === null && !hidden);

  // ---- menus ----

  const names = heads.map((project) => project.name);
  const viewItems: MenuEntry[] = [
    ...agentMenu(filter, openProviders(all), onFilterChange),
    ...(heads.length > 1 ? [
      { heading: "Project" },
      { label: "Every project", checked: scoped === undefined, radio: true, onSelect: () => setScope(undefined) },
      { label: "Only one…", ...(scoped ? { hint: scoped.name } : {}), checked: scoped !== undefined, radio: true, onSelect: () => setScopeAt(viewAt) },
    ] : []),
  ];
  if (drawer === "Projects") viewItems.push(...(viewItems.length > 0 ? [MENU_SEPARATOR] : []), {
    label: "Projects without chats", checked: filter.idleProjects, onSelect: () => onFilterChange({ ...filter, idleProjects: !filter.idleProjects }),
  });
  const scopeItems: MenuEntry[] = [
    { heading: "Only from" },
    { label: "All projects", checked: scoped === undefined, radio: true, onSelect: () => setScope(undefined) },
    ...heads.map((project) => ({
      label: project.name, ...(names.filter((name) => name === project.name).length > 1 ? { hint: project.path } : {}),
      checked: project.id === scope, radio: true, onSelect: () => setScope(project.id),
    })),
  ];
  const narrowed = scoped !== undefined || filter.provider !== undefined;
  const nothing = SECTIONS.every((name) => sections[name].length === 0);

  return (
    <nav
      aria-label="Chats"
      className="list"
      id="chats-sidebar"
      data-hidden={hidden}
      data-dragging={drag?.kind}
      ref={nav}
      // React 18 passes inert through only as a string.
      {...(hidden ? { inert: "" } : {})}
      onDragStart={(event) => {
        const id = (event.target as HTMLElement).closest<HTMLElement>("[data-shelf-id]")?.dataset["shelfId"];
        if (!id) return;
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData(CHAT, id);
        // Drawing the drop targets now would move the row and cancel its drag.
        window.setTimeout(() => setDrag({ kind: "chat", id }), 0);
      }}
      onDragEnd={endDrag}
      // While the pointer or focus is in the list, rows stay where they were drawn.
      onPointerEnter={() => setHeld(true)}
      onPointerMove={() => {
        setMoving(true);
        window.clearTimeout(rest.current);
        rest.current = window.setTimeout(() => setMoving(false), AT_REST);
      }}
      onPointerLeave={() => setHeld(nav.current?.contains(document.activeElement) ?? false)}
      onFocus={() => setHeld(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget) && !event.currentTarget.matches(":hover")) setHeld(false);
      }}
    >
      <div className="list-drag">{nightly && <NightSky />}</div>
      <div className="list-nav">
        <ItemButton
          kind="row"
          data-active={tabs.some((tab) => tab.id === activeTabId && tab.error === undefined && replaceableDraft(tab))}
          onClick={() => onNewTab(scoped?.id)}
          onContextMenu={(event) => { event.preventDefault(); setNewAt(below(event)); }}
          title={`New chat${scoped ? ` in ${scoped.name}` : ""}  ${keysFor("new-tab")}`}
        >
          <SquarePen size={16} />
          <span>New chat</span>
          <kbd>{keysFor("new-tab")}</kbd>
        </ItemButton>
        <div className="list-search">
          <ItemButton kind="row" aria-label="Search chats" onClick={onSearch} title={`Search chats  ${keysFor("search")}`}>
            <Search size={16} />
            <span>Search</span>
            <kbd>{keysFor("search")}</kbd>
          </ItemButton>
          {scoped && <span className="list-filter-name">{scoped.name}</span>}
          {(viewItems.length > 0 || narrowed) && (
            <IconButton
              size="xs"
              aria-label="Filter chats"
              aria-haspopup="menu"
              aria-expanded={viewAt !== null}
              data-filtered={narrowed ? "" : undefined}
              title={narrowed ? "Filtered" : "Filter"}
              // Let the click toggle the menu before an outside press closes it.
              onPointerDown={(event) => { if (viewAt) event.stopPropagation(); }}
              onClick={(event) => setViewAt(viewAt ? null : below(event))}
            >
              <ListFilter size={14} />
            </IconButton>
          )}
        </div>
      </div>
      <div className="list-scroll" data-tab-list ref={scroller} onScroll={follow}>
        {sections.needs.length > 0 && (
          <section className="list-group" data-shelf="Needs you">
            <div className="list-head" data-slide="head:needs"><h3>Needs you</h3></div>
            {rows(sections.needs, "Needs you", "open", true)}
          </section>
        )}
        {doneCount > 0 && (
          <section className="list-group" data-shelf="Done">
            <div className="list-head" data-slide="head:done">
              <ItemButton kind="trigger" aria-expanded={doneOpen} onClick={toggleDone}>
                <SquareCheck size={16} className="list-done-icon" />
                <span className="list-name">Done</span>
                <span className="list-count">{doneCount}</span>
                <ChevronRight className="list-caret" size={12} />
              </ItemButton>
            </div>
            {doneOpen && <>
              {rows(done, "Done", "open", true)}
              {earlierRows(sections.earlier)}
            </>}
          </section>
        )}
        {sections.working.length > 0 && (
          <section className="list-group list-working" data-shelf="Working">
            <div className="list-head" data-slide="head:working">
              <ItemButton kind="trigger" aria-expanded={workingOpen} data-active={openWorks}
                title={workingOpen ? undefined : sections.working.map((tab) => tab.title).join("\n")} onClick={(event) => {
                // The focus a click leaves here would hold every row in place.
                if (event.detail) event.currentTarget.blur();
                keepOpen(WORKING_KEY, !workingOpen);
                setWorkingOpen(!workingOpen);
              }}>
                <Loader2 className="list-working-icon spin" size={16} />
                <span className="list-name">Working</span>
                <span className="list-count">{sections.working.length}</span>
                <ChevronRight className="list-caret" size={12} />
              </ItemButton>
            </div>
            {workingOpen && rows(sections.working, "Working", "open", true)}
          </section>
        )}
        {nothing && (narrowed ? (
          <div className="list-note">
            No chats match this filter.
            <Button size="sm" variant="link" onClick={() => { setScope(undefined); onFilterChange(DEFAULT_CHAT_FILTER); }}>Show all chats</Button>
          </div>
        ) : (
          <div className="list-note">
            Chats you start stay here until you settle them.
            {projects.length === 0 && <Button size="sm" variant="link" onClick={onAddProject}>Open a folder…</Button>}
          </div>
        ))}
      </div>
      {shelves.undo && (
        <div className="list-undo" role="status">
          <span>{shelves.undo.label}</span>
          {shelves.undo.run && <Button size="sm" variant="link" onClick={() => { shelves.undo!.run!(); shelves.dismissUndo(); }}>Undo</Button>}
        </div>
      )}
      <div className="list-drawers">
        {/* What a drag can reach shows up at the foot, where it moves no row from under the pointer. */}
        {dragged && shelves.canGo(dragged, "Pinned") && (
          <div className="drawer-row" data-drop={over?.key === "Pinned" ? "" : undefined}
            {...drop("Pinned", true, () => shelves.move(dragged, "Pinned"))}>
            <ItemButton kind="disclosure"><span className="list-name">Pinned</span></ItemButton>
          </div>
        )}
        {drawerRow("Projects", heads.length, drawer === "Projects" && (
          <IconButton size="xs" aria-label="Open folder" title={`Open folder…  ${keysFor("open-project")}`} onClick={onAddProject}><FolderPlus size={14} /></IconButton>
        ))}
        <DrawerBody open={drawer === "Projects"} activeId={activeTabId} fitKey={fitKey}>
          {drawer === "Projects" && (
            <>
              {projectList.map(projectGroup)}
              {projects.length === 0 && (
                <div className="list-note">No folders yet. <Button size="sm" variant="link" onClick={onAddProject}>Open a folder…</Button></div>
              )}
              {projectList.length === 0 && filtering(filter) && (
                <div className="list-note">
                  No chats match this filter.
                  <Button size="sm" variant="link" onClick={() => onFilterChange(DEFAULT_CHAT_FILTER)}>Show all chats</Button>
                </div>
              )}
            </>
          )}
        </DrawerBody>
        {drawerRow("Snoozed", snoozed.length)}
        <DrawerBody open={drawer === "Snoozed"} activeId={activeTabId} fitKey={fitKey}>
          {drawer === "Snoozed" && (rows(snoozed, "Snoozed", "away", true) ?? <div className="list-note">Nothing is snoozed.</div>)}
        </DrawerBody>
        {!remoteWorkspace && drawerRow("Settled", settled.length)}
        <DrawerBody open={drawer === "Settled"} activeId={activeTabId} fitKey={fitKey}>
          {drawer === "Settled" && <>
            {settled.length === 0 && <div className="list-note">No settled chats.</div>}
            {settled.slice(0, settledLimit).map((chat) => (
              <ItemButton key={chat.id} kind="row" className="settled-chat" title={chat.title} onClick={() => {
                setDrawer(null);
                setDoneOpen(true);
                onResume(chat);
              }}>
                <span className="row-title">{chat.title}</span>
                <span className="row-meta">
                  <span>{byProject.get(chat.projectId)?.name ?? "No project"}</span>
                  {chat.connectionId !== LOCAL_CONNECTION_ID && <>
                    <span aria-hidden="true">·</span>
                    <MachineMark name={serverLabel(chat.connectionId)!} platform={platforms.get(chat.connectionId)} />
                    <span>{serverLabel(chat.connectionId)}</span>
                  </>}
                  <span className="list-count">{formatAge(now - (chat.archivedAt ?? chat.updatedAt))}</span>
                </span>
              </ItemButton>
            ))}
            {settled.length > settledLimit && <ItemButton kind="row" className="list-more" onClick={() => setSettledLimit(settledLimit + SETTLED_PAGE)}>More</ItemButton>}
          </>}
        </DrawerBody>
      </div>

      {newAt && (
        <ContextMenu {...newAt} onClose={() => setNewAt(null)} items={[
          { heading: "New chat in" },
          ...(remoteWorkspace ? [] : [{ label: "No project", onSelect: () => onNewTab(NO_PROJECT) }]),
          ...heads.map((project) => ({
            label: project.name, ...(names.filter((name) => name === project.name).length > 1 ? { hint: project.path } : {}),
            onSelect: () => onNewTab(project.id),
          })),
          MENU_SEPARATOR,
          { label: "Open folder…", onSelect: onAddProject },
        ]} />
      )}
      {viewAt && <ContextMenu {...viewAt} items={viewItems} onClose={() => setViewAt(null)} />}
      {scopeAt && <ContextMenu {...scopeAt} items={scopeItems} onClose={() => setScopeAt(null)} />}
    </nav>
  );
});
