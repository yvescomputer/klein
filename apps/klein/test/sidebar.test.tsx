// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CHAT_FILTER, NO_PROJECT, type ChatFilter, type ChatSummary, type Project } from "../src/shared/ipc.js";
import { draftTab, type Tab } from "../src/renderer/state.js";
import { noteVisits, resetVisits } from "../src/renderer/chat-visits.js";
import { SHELF_KEY } from "../src/renderer/sidebar-shelves.js";
import { archiveActiveChat, archiveProjectChats, goToNextChat, offerUndo, type TabMenuTarget } from "../src/renderer/sidebar-navigation.js";
import { firstChatShown, listedProjectIds, listedTabIds } from "../src/renderer/tab-sidebar.js";
import { HOLD_MS } from "../src/renderer/shortcuts.js";
import type { SnoozeFor } from "../src/shared/put-away.js";
import { Sidebar } from "../src/renderer/ui/list/sidebar.js";

function makeProject(id: string, name: string, pinned = false): Project {
  return {
    id,
    path: `/work/${id}`,
    name,
    color: "blue",
    createdAt: 0,
    lastOpenedAt: 0,
    ...(pinned ? { pinned: true } : {}),
  };
}

function makeTab(id: string, projectId: string, extra: Partial<Tab> = {}): Tab {
  return { ...draftTab(projectId, "local"), id, title: id, status: "live", chatId: `chat-${id}`, provider: "claude", ...extra };
}

describe("Sidebar", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as Record<string, unknown>)["IS_REACT_ACT_ENVIRONMENT"] = true;
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    window.matchMedia = vi.fn().mockReturnValue({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    Element.prototype.scrollIntoView = vi.fn();
    Object.defineProperty(window, "klein", {
      configurable: true,
      value: {
        gitBranch: vi.fn().mockResolvedValue(null),
        projectAvatar: vi.fn().mockResolvedValue(null),
        projectImage: vi.fn().mockResolvedValue(null),
      },
    });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    resetVisits();
    vi.restoreAllMocks();
    host.remove();
    localStorage.clear();
  });

  const row = (id: string) => host.querySelector<HTMLElement>(`[data-shelf-id="${id}"]`);
  /** The list a chat is in: "Needs you", "Done", "Earlier", "Working", "Snoozed"… */
  const place = (id: string) => row(id)?.closest('[role="tablist"]')?.getAttribute("aria-label");
  const names = (of: ParentNode = host) => [...of.querySelectorAll<HTMLElement>("[data-shelf-id]")].map((item) => item.dataset["shelfId"]);
  function click(selector: string, label?: string) {
    const button = [...document.querySelectorAll<HTMLElement>(selector)].find((item) =>
      label === undefined || item.textContent?.trim() === label || item.ariaLabel === label);
    if (!button) throw new Error(`No button ${selector} ${label}`);
    act(() => button.click());
  }
  const press = (id: string, action: string) => click(`[data-shelf-id="${id}"] button`, action);
  const earlier = () => host.querySelector<HTMLElement>(".list-earlier-row");
  const working = () => host.querySelector<HTMLElement>(".list-working .list-head button");
  const drawer = (name: string) => [...host.querySelectorAll<HTMLElement>(".drawer-row > button")].find((item) => item.querySelector(".list-name")?.textContent === name);
  const openDrawer = (name: string) => act(() => drawer(name)!.click());
  const undo = () => click(".list-undo button", "Undo");
  const newChat = () => host.querySelector<HTMLElement>(".list-nav > button")!;
  /** A drag the way the browser reports one: jsdom has neither DragEvent nor DataTransfer. */
  function dragEvent(type: string, target: Element, clientY = 0) {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 40, clientY });
    Object.defineProperty(event, "dataTransfer", { value: { setData: () => undefined, effectAllowed: "", dropEffect: "" } });
    act(() => { target.dispatchEvent(event); });
    return event;
  }
  async function pickUp(source: Element) {
    dragEvent("dragstart", source);
    await act(async () => { await new Promise((done) => setTimeout(done, 0)); });
  }
  /** Whether the target took it; `half` is where over it the pointer is. */
  function dropOn(target: Element, half: "top" | "bottom" = "top") {
    target.getBoundingClientRect = () => ({ top: 100, bottom: 130, height: 30, left: 0, right: 240, width: 240, x: 0, y: 100, toJSON: () => ({}) }) as DOMRect;
    const y = half === "top" ? 102 : 128;
    if (!dragEvent("dragover", target, y).defaultPrevented) return false;
    dragEvent("drop", target, y);
    return true;
  }

  function renderSidebar(props: {
    nightly?: boolean;
    projects: Project[];
    tabs: Tab[];
    chats?: ChatSummary[];
    remote?: boolean;
    onResume?: (chat: ChatSummary) => void;
    order: string[];
    activeTabId?: string;
    hidden?: boolean;
    collapsed?: ReadonlySet<string>;
    openThreads?: ReadonlySet<string>;
    filter?: ChatFilter;
    onFilterChange?: (filter: ChatFilter) => void;
    onActivate?: (tabId: string) => void;
    onMarkUnread?: (id: string, savedChatId?: string) => void;
    onTogglePin?: (tabId: string) => void;
    onPinSaved?: (chatId: string, pinned: boolean) => void;
    onReorderProjects?: (order: string[]) => void;
    onMoveToProject?: (target: { tabId?: string; chatId?: string }, projectId: string) => void;
    onToggleCollapse?: (projectId: string) => void;
    onToggleSubthreads?: (chatId: string) => void;
    onNewTab?: (projectId?: string) => void;
    onClose?: (tabId: string) => void;
    onArchive?: (chatId: string, archived: boolean) => void;
    archiveStops?: boolean;
    snoozeFor?: SnoozeFor;
    onTabMenu?: (target: TabMenuTarget) => void;
  }) {
    act(() => {
      root.render(
        <Sidebar
          nightly={props.nightly ?? false}
          onMarkUnread={props.onMarkUnread ?? (() => undefined)}
          onTogglePin={props.onTogglePin ?? (() => undefined)}
          onPinSaved={props.onPinSaved ?? (() => undefined)}
          activeTabId={props.activeTabId ?? props.tabs[0]?.id}
          chats={props.chats ?? []}
          onResume={props.onResume ?? (() => undefined)}
          collapsed={props.collapsed ?? new Set()}
          openThreads={props.openThreads ?? new Set()}
          computerChats={new Set()}
          connections={props.remote ? [{ id: "peer", kind: "remote", label: "Atlas", status: "connected" }] : []}
          hidden={props.hidden ?? false}
          hold={false}
          menuProjectId={undefined}
          menuTabId={undefined}
          projectOrder={props.order}
          projects={props.projects}
          runningProjects={new Set()}
          tabs={props.tabs}
          filter={props.filter ?? DEFAULT_CHAT_FILTER}
          onActivate={props.onActivate ?? (() => undefined)}
          onAddProject={() => undefined}
          onClose={props.onClose ?? (() => undefined)}
          onArchive={props.onArchive ?? (() => undefined)}
          archiveStops={props.archiveStops ?? false}
          snoozeFor={props.snoozeFor ?? "1h"}
          onNewTab={props.onNewTab ?? (() => undefined)}
          onProjectMenu={() => undefined}
          onMoveToProject={props.onMoveToProject}
          onReorderProjects={props.onReorderProjects ?? (() => undefined)}
          onSearch={() => undefined}
          onTabMenu={props.onTabMenu ?? (() => undefined)}
          onToggleCollapse={props.onToggleCollapse ?? (() => undefined)}
          onToggleSubthreads={props.onToggleSubthreads ?? (() => undefined)}
          onFilterChange={props.onFilterChange ?? (() => undefined)}
        />,
      );
    });
  }

  it("names no project where that is meant, since New chat alone goes to the project last used", () => {
    const onNewTab = vi.fn();
    renderSidebar({ projects: [makeProject("p1", "Alpha")], order: ["p1"], tabs: [makeTab("loose", NO_PROJECT)], onNewTab });
    openDrawer("Projects");
    click(".list-new", "New chat in No project");
    expect(onNewTab).toHaveBeenLastCalledWith(NO_PROJECT);
    act(() => { newChat().dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
    click(".menu-item", "No project");
    expect(onNewTab).toHaveBeenLastCalledWith(NO_PROJECT);
    act(() => newChat().click());
    expect(onNewTab).toHaveBeenLastCalledWith(undefined);
  });

  it("identifies a nightly in the existing drag area without adding a control", () => {
    const empty = { projects: [], order: [], tabs: [] };
    renderSidebar(empty);
    expect(host.querySelector(".night-sky")).toBeNull();
    const button = newChat();
    renderSidebar({ ...empty, nightly: true });
    expect(host.querySelector(".list-drag [role=img]")?.getAttribute("aria-label")).toBe("Klein Nightly");
    expect(newChat()).toBe(button);
  });

  describe("branch badges", () => {
    const worktree = (id: string, extra: Partial<Tab> = {}) =>
      makeTab(id, "a", { worktree: { path: `/work/${id}`, branch: `klein/${id}`, base: "main" }, ...extra });
    const base = { projects: [makeProject("a", "Work")], order: ["a"], activeTabId: "front" };
    const gitBranch = () => vi.mocked(window.klein.gitBranch);
    const asked = () => gitBranch().mock.calls.splice(0).map(([target]) => target.chatId ?? target.projectId);
    const badge = (id: string) => row(id)?.querySelector<HTMLElement>(".row-branch")?.dataset["pr"];
    let inSight: string[];
    const scrollTo = (...ids: string[]) => {
      inSight = ids;
      host.querySelector("[data-tab-list]")!.dispatchEvent(new Event("scroll"));
    };
    const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    beforeEach(() => {
      vi.useFakeTimers({ now: 1_800_000_000_000 });
      inSight = [];
      vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
        const id = (this as HTMLElement).dataset["shelfId"];
        return id === undefined ? new DOMRect(0, 0, 240, 600) : new DOMRect(0, inSight.includes(id) ? 300 : 900, 240, 30);
      });
      gitBranch().mockImplementation((target) => Promise.resolve({ branch: `klein/${target.chatId}`, pr: "open" }));
    });
    afterEach(() => { vi.useRealTimers(); });

    it("waits for the first chat's messages, but not for ever", async () => {
      renderSidebar({ ...base, tabs: [worktree("front"), worktree("near")] });
      scrollTo("front", "near");
      await pass(3_900);
      expect(asked()).toEqual([]);
      await pass(300);
      expect(asked()).toEqual(["chat-front", "chat-near"]);
      expect(badge("near")).toBe("open");
      act(() => root.render(null));
      firstChatShown();
      renderSidebar({ ...base, tabs: [worktree("front")] });
      await pass(10);
      expect(asked()).toEqual(["chat-front"]);
    });

    it("asks about the open chat and rows in sight, and others as they scroll into view", async () => {
      renderSidebar({ ...base, tabs: [worktree("front"), worktree("near"), worktree("far"), makeTab("shared", "a"), makeTab("shared2", "a")] });
      scrollTo("near");
      await pass(200);
      expect(asked().sort()).toEqual(["chat-front", "chat-near"]);
      expect(badge("far")).toBeUndefined();
      // Past the look that drawing those badges brings, so only the scroll can bring the next.
      await pass(1_000);
      scrollTo("far", "shared", "shared2");
      await pass(200);
      // Chats in the project's own folder share one lookup.
      expect(asked()).toEqual(["chat-far", "a"]);
      expect(badge("far")).toBe("open");
      await pass(60_000);
      expect(asked().sort()).toEqual(["a", "chat-far", "chat-front"]);
    });

    it("notices rows that unfold, and drops those that go", async () => {
      const tabs = [worktree("front"), worktree("child", { startedBy: "chat-front" })];
      renderSidebar({ ...base, tabs });
      scrollTo("front", "child");
      await pass(200);
      expect(asked()).toEqual(["chat-front"]);
      renderSidebar({ ...base, tabs, openThreads: new Set(["chat-front"]) });
      await pass(200);
      expect(asked()).toEqual(["chat-child"]);
      renderSidebar({ ...base, tabs });
      await pass(60_000);
      expect(asked()).toEqual(["chat-front"]);
    });

    it("finds rows that came into sight unnoticed within a minute", async () => {
      renderSidebar({ ...base, activeTabId: "none", tabs: [worktree("near")] });
      await pass(200);
      expect(asked()).toEqual([]);
      inSight = ["near"];
      await pass(60_000);
      expect(asked()).toEqual(["chat-near"]);
    });

    it("asks only about the folder a turn starts or ends in, on screen or not", async () => {
      renderSidebar({ ...base, tabs: [worktree("front"), worktree("near"), worktree("far")] });
      scrollTo("front", "near");
      await pass(200);
      asked();
      renderSidebar({ ...base, tabs: [worktree("front"), worktree("near"), worktree("far", { running: true })] });
      await pass(10);
      expect(asked()).toEqual(["chat-far"]);
      gitBranch().mockImplementation(() => Promise.resolve({ branch: "klein/far", pr: "merged" }));
      renderSidebar({ ...base, tabs: [worktree("front"), worktree("near"), worktree("far", { unread: true })] });
      await pass(10);
      expect(asked()).toEqual(["chat-far"]);
      expect(badge("far")).toBe("merged");
    });

    it("notices a merge within a minute, or at once when Klein made it", async () => {
      renderSidebar({ ...base, tabs: [worktree("front"), worktree("near")] });
      scrollTo("front", "near");
      await pass(200);
      gitBranch().mockImplementation(() => Promise.resolve({ branch: "x", pr: "merged" }));
      act(() => { window.dispatchEvent(new Event("klein:git-changed")); });
      await pass(10);
      expect(badge("front")).toBe("merged");
      expect(badge("near")).toBe("open");
      await pass(60_000);
      expect(badge("near")).toBe("merged");
    });

    it("asks nothing while hidden, and at once when it is back", async () => {
      const tabs = [worktree("front")];
      renderSidebar({ ...base, tabs });
      scrollTo("front");
      await pass(200);
      asked();
      renderSidebar({ ...base, tabs, hidden: true });
      act(() => { window.dispatchEvent(new Event("focus")); });
      await pass(180_000);
      expect(asked()).toEqual([]);
      renderSidebar({ ...base, tabs });
      await pass(10);
      expect(asked()).toEqual(["chat-front"]);
      const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
      act(() => { document.dispatchEvent(new Event("visibilitychange")); });
      await pass(180_000);
      expect(asked()).toEqual([]);
      visibility.mockReturnValue("visible");
      act(() => { document.dispatchEvent(new Event("visibilitychange")); });
      await pass(10);
      expect(asked()).toEqual(["chat-front"]);
    });
  });

  it("updates the remote OS from machine health and leaves local rows unmarked", async () => {
    let update!: (data: unknown) => void;
    const sample = (platform: string) => ({ machines: [{ connection: { id: "peer" }, health: { platform } }] });
    Object.assign(window.klein, { machines: {
      subscribe: (listener: typeof update) => { update = listener; return () => {}; },
      call: async () => sample("linux"),
    } });
    await act(async () => renderSidebar({
      projects: [makeProject("a", "Work")], order: ["a"], remote: true,
      tabs: [makeTab("local", "a"), makeTab("remote", "a", { connectionId: "peer", local: false })],
    }));
    const mark = () => row("remote")?.querySelector(".machine-mark")?.getAttribute("aria-label");
    expect(row("local")?.querySelector(".machine-mark")).toBeNull();
    expect(mark()).toBe("On Atlas · Linux");
    for (const [platform, os] of [["darwin", "macOS"], ["win32", "Windows"]] as const) {
      act(() => update(sample(platform)));
      expect(mark()).toBe("On Atlas · " + os);
    }
    act(() => update({ machines: [] }));
    expect(mark()).toBe("On Atlas");
  });

  it("offers keyboard entry to every list on screen", () => {
    const onActivate = vi.fn();
    localStorage.setItem("klein.sidebar.working", "1");
    renderSidebar({
      projects: [makeProject("a", "Work")], order: ["a"], onActivate, activeTabId: "active",
      tabs: [makeTab("active", "a"), makeTab("busy", "a", { running: true }), makeTab("other", "a"), makeTab("reply", "a", { unread: true })],
    });
    const lists = [...host.querySelectorAll('[role="tablist"]')];
    expect(lists.map((list) => list.getAttribute("aria-label"))).toEqual(["Done", "Working"]);
    for (const list of lists) expect(list.querySelectorAll('[role="tab"][tabindex="0"]')).toHaveLength(1);
    expect(row("busy")?.getAttribute("aria-description")).toContain("Working");
    act(() => row("busy")!.click());
    expect(onActivate).toHaveBeenCalledExactlyOnceWith("busy");
  });

  it("filters by agent and by project, and asks only what there is to choose", () => {
    const filterButton = () => host.querySelector<HTMLElement>('[aria-label="Filter chats"]');
    const labels = () => [...document.querySelectorAll('[role^="menuitem"]')].map((item) => item.textContent);
    const onFilterChange = vi.fn();
    const one = { projects: [makeProject("a", "Work")], order: ["a"], tabs: [makeTab("x", "a")], onFilterChange };
    renderSidebar(one);
    expect(filterButton()).toBeNull();
    const two = { projects: [...one.projects, makeProject("b", "Home")], order: ["a", "b"], onFilterChange,
      tabs: [makeTab("x", "a"), makeTab("y", "b", { provider: "codex" })] };
    renderSidebar(two);
    act(() => filterButton()!.click());
    expect(labels()).toEqual(["Any agent", "Claude Code", "Codex", "Every project", "Only one…"]);
    click('[role="menuitemradio"]', "Codex");
    expect(onFilterChange).toHaveBeenCalledWith({ provider: "codex", idleProjects: true });
    renderSidebar({ ...two, filter: { provider: "codex", idleProjects: true }, activeTabId: "y" });
    expect(names()).toEqual(["y"]);
    // Which folders to list is only asked where they are.
    openDrawer("Projects");
    act(() => filterButton()!.click());
    expect(labels().at(-1)).toBe("Projects without chats");
  });

  describe("the chats", () => {
    const base = { projects: [makeProject("a", "Work")], order: ["a"] };
    const approval = makeTab("ask", "a", {
      running: true,
      items: [{ kind: "permission", id: "approval", request: { id: "req", kind: "other", title: "Allow?" } }],
    });

    describe("in groups to go through", () => {
      const front = makeTab("front", "a");
      const busy = makeTab("busy", "a", { running: true });
      const finished = { ...busy, running: false, unread: true };
      const pointer = (type: string) => act(() => {
        row("reply")!.dispatchEvent(new MouseEvent(type, { bubbles: true, relatedTarget: document.body }));
      });
      afterEach(() => { vi.useRealTimers(); });

      it("shows running chats by default and remembers closing Working", () => {
        const tabs = [front, busy, makeTab("pin", "a", { pinned: true }), makeTab("pinned-busy", "a", { pinned: true, running: true }), makeTab("reply", "a", { unread: true }), approval];
        renderSidebar({ ...base, tabs });
        expect(names()).toEqual(["ask", "reply", "pin", "front", "pinned-busy", "busy"]);
        expect(["ask", "reply", "pin"].map(place)).toEqual(["Needs you", "Done", "Done"]);
        expect(working()?.textContent).toBe("Working2");
        expect([...host.querySelectorAll(".list-group")].at(-1)?.contains(working())).toBe(true);
        expect(["busy", "pinned-busy"].map(place)).toEqual(["Working", "Working"]);
        act(() => working()!.click());
        act(() => root.unmount());
        root = createRoot(host);
        renderSidebar({ ...base, tabs });
        expect(row("busy")).toBeNull();
      });

      it("brings a chat back under Done when it finishes, and keeps it there after reading", () => {
        renderSidebar({ ...base, tabs: [front, busy] });
        expect(place("busy")).toBe("Working");
        renderSidebar({ ...base, tabs: [front, finished] });
        expect(place("busy")).toBe("Done");
        expect(working()).toBeNull();
        const read = [front, { ...finished, unread: false }];
        renderSidebar({ ...base, tabs: read, activeTabId: "busy" });
        expect(place("busy")).toBe("Done");
        renderSidebar({ ...base, tabs: read, activeTabId: "front" });
        expect(place("busy")).toBe("Done");
      });

      it("adds a finished chat below the others once the pointer rests, not while it moves", () => {
        vi.useFakeTimers();
        const reply = makeTab("reply", "a", { unread: true });
        renderSidebar({ ...base, tabs: [front, busy, reply] });
        pointer("pointerover");
        pointer("pointermove");
        renderSidebar({ ...base, tabs: [front, finished, reply] });
        expect(names()).toEqual(["reply", "front", "busy"]);
        act(() => { vi.advanceTimersByTime(1600); });
        expect(names()).toEqual(["reply", "busy", "front"]);
        expect(place("busy")).toBe("Done");
      });
    });

    it("holds the row under a moving pointer through eight completions", () => {
      const front = makeTab("front", "a");
      const workers = Array.from({ length: 8 }, (_, i) => makeTab("w" + i, "a", { running: true }));
      const reply = makeTab("reply", "a", { unread: true });
      localStorage.setItem("klein.sidebar.working", "1");
      renderSidebar({ ...base, tabs: [front, ...workers, reply] });
      const before = names();
      const pointer = (type: string) => act(() => {
        row("reply")!.dispatchEvent(new MouseEvent(type, { bubbles: true, relatedTarget: document.body }));
      });
      pointer("pointerover");
      pointer("pointermove");
      const done = workers.map((tab) => ({ ...tab, running: false, unread: true }));
      renderSidebar({ ...base, tabs: [front, ...done, reply] });
      expect(names()).toEqual(before);
      expect(row("w0")?.dataset.unread).toBe("true");
      pointer("pointerout");
      expect(done.every((tab) => place(tab.id) === "Done")).toBe(true);
    });

    it("keeps the last three visited at hand and the rest behind Earlier, open or shut as it was left", () => {
      const tabs = Array.from({ length: 28 }, (_, i) => makeTab("c" + i, "a", { openedAt: 100 - i }));
      const chats = tabs.map((tab, i) => ({ id: tab.chatId!, title: tab.title, projectId: "a", updatedAt: 1000 - i }) as ChatSummary);
      const props = { ...base, tabs, chats, activeTabId: "c0" };
      renderSidebar(props);
      expect(names()).toEqual(["c0", "c1", "c2"]);
      expect(earlier()?.getAttribute("aria-expanded")).toBe("false");
      act(() => earlier()!.click());
      expect(names()).toHaveLength(23);
      expect(place("c3")).toBe("Earlier");
      click(".list-more", "More");
      expect(names()).toHaveLength(28);
      act(() => root.unmount());
      root = createRoot(host);
      renderSidebar(props);
      expect(names()).toHaveLength(23);
      // The chat on screen and its family are listed wherever they sort.
      act(() => earlier()!.click());
      const child = makeTab("child", "a", { startedBy: "chat-c9" });
      renderSidebar({ ...props, tabs: [...tabs, child], activeTabId: "child", openThreads: new Set(["chat-c9"]) });
      expect(listedTabIds()).toEqual(expect.arrayContaining(["c9", "child"]));
    });

    it("keeps every chat that was busy or opened within a day, however many, and folds the rest", () => {
      const hour = 3_600_000;
      const now = Date.now();
      const touched = (id: string, updated: number, opened: number) => ({
        tab: makeTab(id, "a", { openedAt: now - opened * hour }),
        chat: { id: `chat-${id}`, title: id, projectId: "a", updatedAt: now - updated * hour } as ChatSummary,
      });
      const rows = [
        ...Array.from({ length: 8 }, (_, i) => touched("today" + i, i + 1, i + 1)),
        touched("reopened", 90, 20), touched("answered", 20, 90), touched("old", 30, 30),
      ];
      const props = { ...base, tabs: rows.map((item) => item.tab), chats: rows.map((item) => item.chat), activeTabId: "today0" };
      renderSidebar(props);
      // Ordered by the last message: opening one doesn't move it.
      expect(names()).toEqual([...Array.from({ length: 8 }, (_, i) => "today" + i), "answered", "reopened"]);
      act(() => earlier()!.click());
      expect(place("old")).toBe("Earlier");
    });

    it("opens a child's approval from a pinned unread parent and keeps the parent's reply to review", () => {
      const parent = makeTab("root", "a", { pinned: true, unread: true });
      const child = { ...approval, startedBy: "chat-root" };
      const onActivate = vi.fn();
      renderSidebar({ ...base, tabs: [makeTab("front", "a"), parent, child], onActivate });
      expect(row("root")?.querySelector("button.row-state")?.textContent).toBe("Approval");
      act(() => row("root")!.querySelector<HTMLElement>("button.row-state")!.click());
      expect(onActivate).toHaveBeenCalledWith("ask");
      const answered = { ...child, items: [] };
      renderSidebar({ ...base, tabs: [parent, answered], activeTabId: "ask" });
      expect(place("root")).toBe("Done");
      renderSidebar({ ...base, tabs: [parent, { ...answered, running: false }], activeTabId: "ask" });
      expect(place("root")).toBe("Done");
      expect(row("root")?.dataset.unread).toBe("true");
      const tabs = [{ ...parent, unread: false }, { ...answered, running: false }];
      renderSidebar({ ...base, tabs, activeTabId: "root" });
      expect(place("root")).toBe("Done");
      renderSidebar({ ...base, tabs, activeTabId: "ask" });
      expect(place("root")).toBe("Done");
    });

    it("wakes a snoozed chat on failure even if the preceding success is still unread", () => {
      localStorage.setItem("klein.sidebar.working", "1");
      const show = (tab: Tab) => renderSidebar({ ...base, tabs: [makeTab("front", "a"), tab] });
      const snooze = () => {
        press("root", "Snooze chat");
        expect(row("root")).toBeNull();
      };
      show(makeTab("root", "a", { running: true }));
      snooze();
      const done = makeTab("root", "a", { unread: true });
      show(done);
      expect(row("root")).toBeNull();
      show({ ...done, items: [{ kind: "user", id: "u", text: "retry", turnEndedAt: 2, turnOutcome: "failed" }] });
      expect(row("root")?.querySelector(".row-state")?.textContent).toBe("Failed");
      expect(localStorage.getItem(SHELF_KEY)).toBe("{}");
      snooze();
    });

    it("keeps the project name and pin action in Done and folds it independently of Working", () => {
      const onTogglePin = vi.fn();
      renderSidebar({ ...base, tabs: [makeTab("plain", "a"), makeTab("busy", "a", { running: true })], onTogglePin });
      expect(row("plain")?.querySelector(".row-meta")?.textContent).toBe("Work");
      press("plain", "Pin chat");
      expect(onTogglePin).toHaveBeenCalledExactlyOnceWith("plain");
      const toggle = () => click('[data-shelf="Done"] .list-head button');
      toggle();
      expect(row("plain")).toBeNull();
      expect(place("busy")).toBe("Working");
      toggle();
      expect(place("plain")).toBe("Done");
    });

    it("routes active, pinned, working and waiting chats", () => {
      renderSidebar({ ...base, tabs: [
        makeTab("plain", "a"), makeTab("pinned", "a", { pinned: true }), makeTab("busy", NO_PROJECT, { running: true }), approval,
      ] });
      expect(listedTabIds()).toEqual(["ask", "pinned", "plain", "busy"]);
      expect(["ask", "pinned", "plain", "busy"].map(place)).toEqual(["Needs you", "Done", "Done", "Working"]);
      expect(row("ask")?.querySelector(".row-state")?.textContent).toBe("Approval");
      expect(row("ask")?.title).toContain("Work, ");
      expect(row("pinned")?.querySelector('[aria-label="Pinned"]')).not.toBeNull();
      expect([...row("plain")!.querySelectorAll("button")].map((button) => button.ariaLabel)).toEqual(["Pin chat", "Snooze chat", "Settle chat"]);
    });

    it("says under a title what a chat that needs the user asks or why it failed, and nowhere else", () => {
      const ask = { kind: "permission", id: "p", request: { id: "r", kind: "shell", title: "Run a command", command: "pnpm db:migrate" } } as Tab["items"][number];
      const error = [
        { kind: "user", id: "u", text: "Go", at: 1, turnEndedAt: 2, turnOutcome: "failed" },
        { kind: "notice", id: "n", level: "error", message: "The build ran out of disk space" },
      ] as Tab["items"];
      const tabs = [
        makeTab("asks", "test", { running: true, items: [ask] }),
        makeTab("failed", "test", { unread: true, items: error }),
        makeTab("done", "test", { unread: true }),
        makeTab("read", "test", { items: error }),
      ];
      const props = { projects: [makeProject("test", "Test")], order: ["test"], tabs };
      const line = (id: string) => row(id)!.querySelector(".row-line")?.textContent;
      renderSidebar({ ...props, activeTabId: "read" });
      expect(["asks", "failed", "done", "read"].map(line)).toEqual(["pnpm db:migrate", "The build ran out of disk space", undefined, undefined]);
      expect(row("asks")!.title).toContain("pnpm db:migrate");
      // Opening the failure reads it; the row keeps its height while it is there.
      renderSidebar({ ...props, tabs: tabs.map((tab) => (tab.id === "failed" ? { ...tab, unread: false } : tab)), activeTabId: "failed" });
      expect([place("failed"), line("failed")]).toEqual(["Needs you", "The build ran out of disk space"]);
    });

    it("says on a finished chat's row what it left behind, also before its history is loaded", () => {
      const files = (count: number) => ({ kind: "changes", id: "c", turnId: "t", files: Array(count).fill({ path: "a" }), source: "git", restorable: false }) as unknown as Tab["items"][number];
      const tests = { kind: "tool", id: "x", toolId: "x", name: "bash", toolKind: "shell", input: { command: "pnpm test" }, output: "", status: "error" } as Tab["items"][number];
      const tabs = [
        makeTab("files", "test", { unread: true, items: [files(2)] }),
        makeTab("tests", "test", { unread: true, items: [tests, files(3)] }),
        makeTab("cold", "test", { unread: true, status: "cold", local: true }),
        makeTab("server", "test", { unread: true, status: "cold", local: false }),
        makeTab("talk", "test", { unread: true }),
      ];
      noteVisits([["chat-cold", { result: { files: 1, tests: "passed" } }], ["chat-server", { result: { files: 4 } }]]);
      resetVisits();
      renderSidebar({ projects: [makeProject("test", "Test")], order: ["test"], tabs });
      const fact = (id: string) => row(id)!.querySelector(".row-state")!.textContent;
      expect(["files", "tests", "cold", "server", "talk"].map(fact)).toEqual(["2 files", "Tests failed", "1 file", "", ""]);
      expect(row("cold")!.title).toContain("1 file, tests passed");
    });

    it("says what a chat dragged to the foot will do, and pins one dropped there", async () => {
      const onTogglePin = vi.fn();
      const onArchive = vi.fn();
      renderSidebar({ ...base, onTogglePin, onArchive, snoozeFor: "3h", tabs: [makeTab("front", "a"), makeTab("pinned", "a", { pinned: true }), makeTab("other", "a")] });
      expect(["Projects", "Snoozed", "Settled"].map((name) => drawer(name)?.textContent)).toEqual(["Projects1", "Snoozed0", "Settled0"]);
      await pickUp(row("other")!);
      dragEvent("dragover", drawer("Snoozed")!.parentElement!);
      expect(host.querySelector('.drawer-row[data-drop]')?.textContent).toBe("Snooze for 3 hours");
      expect(dropOn(drawer("Pinned")!.parentElement!)).toBe(true);
      expect(onTogglePin).toHaveBeenCalledExactlyOnceWith("other");
      await pickUp(row("other")!);
      expect(dropOn(drawer("Settled")!.parentElement!)).toBe(true);
      expect(onArchive.mock.calls).toEqual([["chat-other", true]]);
      expect(drawer("Settled")).toBeDefined();
      expect(host.querySelectorAll(".drawer-row svg:not(.list-caret)")).toHaveLength(3);
    });

    it("keeps mixed subagent states together and jumps to a collapsed approval", () => {
      const parent = makeTab("root", "a", { running: true });
      const startedBy = parent.chatId!;
      const running = makeTab("running", "a", { startedBy, running: true });
      const done = makeTab("done", "a", { startedBy, unread: true });
      const onActivate = vi.fn();
      const onToggleSubthreads = vi.fn();
      localStorage.setItem("klein.sidebar.working", "1");
      const props = { ...base, onActivate, onToggleSubthreads, activeTabId: parent.id, openThreads: new Set([startedBy]) };
      const state = (id: string) => row(id)?.querySelector(".row-state")?.textContent;
      renderSidebar({ ...props, tabs: [parent, running, done] });
      expect(place("done")).toBe("Working");
      expect(row("running")?.dataset.nested).toBe("mid");
      expect(row("done")?.dataset.nested).toBe("last");
      expect(state("done")).toBe("");
      expect(state("running")).toBe("");
      expect(row("running")?.querySelector(".row-state .spin")).not.toBeNull();
      const tabs = [parent, running, done, { ...approval, startedBy }];
      renderSidebar({ ...props, tabs });
      expect(tabs.map((tab) => place(tab.id))).toEqual(Array(4).fill("Needs you"));
      expect(row("root")?.querySelector(".row-agents")?.getAttribute("aria-label")).toBe("Collapse 3 subthreads");
      expect(state("root")).toBe("Approval");
      expect(row("root")?.querySelector('[aria-label="Settle chat"], [aria-label="Snooze chat"]')).toBeNull();
      renderSidebar({ ...props, tabs, openThreads: new Set() });
      expect(listedTabIds()).toEqual(["root"]);
      act(() => row("root")!.querySelector<HTMLElement>("button.row-state")!.click());
      expect(onToggleSubthreads).toHaveBeenCalledWith(startedBy);
      expect(onActivate.mock.calls).toEqual([["ask"]]);
      renderSidebar({ ...props, tabs: [{ ...parent, pinned: true }, ...tabs.slice(1)] });
      expect(place("ask")).toBe("Needs you");
      expect(row("ask")?.dataset.nested).toBe("last");
    });

    it("folds a successful family once after leaving the last read child", () => {
      const parent = makeTab("root", "a");
      const child = makeTab("child", "a", { startedBy: "chat-root", completedTurnId: "turn" });
      const onToggleSubthreads = vi.fn();
      const props = { ...base, tabs: [parent, child], onToggleSubthreads, openThreads: new Set(["chat-root"]) };
      renderSidebar({ ...props, tabs: [parent, { ...child, unread: true }] });
      renderSidebar({ ...props, activeTabId: child.id });
      expect(onToggleSubthreads).not.toHaveBeenCalled();
      renderSidebar(props);
      expect(onToggleSubthreads.mock.calls).toEqual([["chat-root"]]);
      renderSidebar({ ...props, openThreads: new Set() });
      renderSidebar(props);
      expect(onToggleSubthreads).toHaveBeenCalledTimes(1);
      expect(row("child")).not.toBeNull();
    });

    it("moves and undoes a full family and wakes it on a child's request", () => {
      const parent = makeTab("root", "a");
      const child = makeTab("child", "a", { startedBy: "chat-root", running: true });
      const onActivate = vi.fn();
      const props = { ...base, tabs: [parent, child, makeTab("other", "a")], activeTabId: "other", onActivate, openThreads: new Set(["chat-root"]) };
      localStorage.setItem("klein.sidebar.working", "1");
      renderSidebar(props);
      press("root", "Snooze chat");
      expect(listedTabIds()).toEqual(["other"]);
      undo();
      expect([place("root"), place("child")]).toEqual(["Working", "Working"]);
      press("root", "Snooze chat");
      renderSidebar({ ...props, tabs: [parent, { ...child, items: approval.items }] });
      expect([place("root"), place("child")]).toEqual(["Needs you", "Needs you"]);
      expect(localStorage.getItem(SHELF_KEY)).toBe("{}");
    });

    it("surfaces a new failure from a snoozed family even with another agent running", () => {
      const parent = makeTab("root", "a", { running: true });
      const child = makeTab("child", "a", { startedBy: "chat-root", running: true });
      localStorage.setItem("klein.sidebar.working", "1");
      const props = { ...base, activeTabId: "other" };
      renderSidebar({ ...props, tabs: [parent, child, makeTab("other", "a")] });
      press("root", "Snooze chat");
      expect(row("root")).toBeNull();
      renderSidebar({ ...props, tabs: [parent, { ...child, running: false, unread: true,
        items: [{ kind: "user", id: "u", text: "run", turnEndedAt: 2, turnOutcome: "failed" }],
      }] });
      expect(place("root")).toBe("Needs you");
      expect(row("root")?.querySelector("button.row-state")?.textContent).toBe("Failed");
      expect(localStorage.getItem(SHELF_KEY)).toBe("{}");
    });

    it("only shows paths to tell projects of one name apart", () => {
      const projects = [makeProject("a", "Work"), makeProject("b", "Work"), makeProject("c", "Home")];
      renderSidebar({ ...base, projects, tabs: [makeTab("a", "a")] });
      act(() => { newChat().dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
      expect([...document.querySelectorAll(".menu-item-hint")].map((el) => el.textContent)).toEqual(["/work/a", "/work/b"]);
    });

    function triage(id: string, key: string, modifiers: KeyboardEventInit = {}) {
      const entry = row(id)!;
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...modifiers });
      act(() => { entry.focus(); });
      act(() => { entry.dispatchEvent(event); });
      return event.defaultPrevented;
    }

    it("archives a focused family with E and focuses the next row without opening it", () => {
      const onActivate = vi.fn();
      const onArchive = vi.fn();
      const tabs = [makeTab("front", "a"), makeTab("parent", "a"), makeTab("child", "a", { startedBy: "chat-parent" }), makeTab("next", "a")];
      renderSidebar({ ...base, tabs, onActivate, onArchive });
      expect(triage("parent", "e")).toBe(true);
      // Its subthreads go along where chats are kept.
      expect(onArchive.mock.calls).toEqual([["chat-parent", true]]);
      expect(document.activeElement).toBe(row("next"));
      expect(onActivate).not.toHaveBeenCalled();
    });

    it("snoozes with S in one step, for the time set, and says until when", () => {
      const onActivate = vi.fn();
      const tabs = [makeTab("front", "a"), makeTab("later", "a"), makeTab("next", "a")];
      renderSidebar({ ...base, tabs, onActivate, snoozeFor: "1w" });
      expect(row("later")!.querySelector<HTMLElement>('[aria-label="Snooze chat"]')!.title).toBe("Snooze for 1 week");
      const before = Date.now();
      expect(triage("later", "s")).toBe(true);
      expect(row("later")).toBeNull();
      expect(document.activeElement).toBe(row("next"));
      expect(onActivate).not.toHaveBeenCalled();
      const until = JSON.parse(localStorage.getItem(SHELF_KEY)!)["chat-later"].until;
      expect(until - before).toBeGreaterThanOrEqual(7 * 86_400_000);
      const day = new Date(until).toLocaleDateString([], { month: "short", day: "numeric" });
      expect(host.querySelector(".list-undo span")?.textContent).toContain(`Snoozed until ${day} at `);
      // Another time in Settings is for the next one.
      renderSidebar({ ...base, tabs, onActivate, snoozeFor: "30m" });
      expect(JSON.parse(localStorage.getItem(SHELF_KEY)!)["chat-later"].until).toBe(until);
      expect(drawer("Snoozed")?.textContent).toBe("Snoozed1");
      openDrawer("Snoozed");
      expect(row("later")!.querySelector(".row-state")?.textContent).toBe(day);
    });

    it("marks the focused chat unread with U and ignores modified, repeated, and unavailable actions", () => {
      const onMarkUnread = vi.fn();
      const tabs = [makeTab("front", "a"), makeTab("next", "a"), makeTab("done", "a", { unread: true }), approval];
      renderSidebar({ ...base, tabs, onMarkUnread });
      for (const key of ["e", "s", "u"]) {
        for (const modifier of ["ctrlKey", "metaKey", "altKey", "shiftKey", "repeat", "isComposing"]) {
          expect(triage("front", key, { [modifier]: true })).toBe(false);
        }
        expect(triage("ask", key)).toBe(false);
      }
      expect(triage("done", "u")).toBe(false);
      expect(triage("front", "u")).toBe(true);
      expect(onMarkUnread).toHaveBeenCalledExactlyOnceWith("front", undefined);
      expect(document.activeElement).toBe(row("next"));
    });

    it("the app command wraps past requests and idle rows to the next unread reply, with Undo", () => {
      const onActivate = vi.fn();
      const tabs = [approval, makeTab("reply", "a", { unread: true }), makeTab("front", "a"), makeTab("idle", "a")];
      const onArchive = vi.fn();
      renderSidebar({ ...base, tabs, activeTabId: "front", onActivate, onArchive });
      act(() => void archiveActiveChat());
      expect(onActivate).toHaveBeenCalledExactlyOnceWith("reply");
      undo();
      expect(onArchive.mock.calls).toEqual([["chat-front", true], ["chat-front", false]]);
      expect(onActivate).toHaveBeenLastCalledWith("front");
    });

    it("goes on to what needs the user, then to what is done, round and round", () => {
      const front = makeTab("front", "a");
      const second = { ...approval, id: "second", chatId: "chat-second" };
      const failed = makeTab("failed", "a", { unread: true, items: [{ kind: "user", id: "u", text: "run", turnEndedAt: 2, turnOutcome: "failed" }] });
      const root = makeTab("root", "a", { running: true });
      const child = { ...approval, id: "child", chatId: "chat-child", startedBy: "chat-root" };
      const reply = makeTab("reply", "a", { unread: true });
      const next = (tabs: Tab[], activeTabId: string) => {
        const onActivate = vi.fn();
        renderSidebar({ ...base, tabs, activeTabId, onActivate });
        act(goToNextChat);
        return onActivate.mock.calls.map(([id]) => id);
      };
      expect(next([front, reply, approval, second], "front")).toEqual(["ask"]);
      expect(next([front, reply, approval, second], "ask")).toEqual(["second"]);
      expect(next([front, reply, approval, second], "second")).toEqual(["ask"]);
      expect(next([front, reply, failed], "front")).toEqual(["failed"]);
      // A subthread's request is answered in the subthread.
      expect(next([front, root, child], "front")).toEqual(["child"]);
      expect(next([front, reply, approval], "ask")).toEqual(["reply"]);
      // Its result went to the chat that started it, and the one on screen is no next.
      expect(next([front, { ...root, running: false }, { ...child, running: false, unread: true, items: [] }], "front")).toEqual([]);
      expect(next([front, approval], "ask")).toEqual([]);
    });

    it("keeps the nearest available chat as fallback and never reads a reply on snooze", () => {
      const onActivate = vi.fn();
      const tabs = [makeTab("front", "a"), approval, makeTab("idle", "a")];
      renderSidebar({ ...base, tabs, onActivate });
      act(() => void archiveActiveChat());
      expect(onActivate).toHaveBeenCalledExactlyOnceWith("idle");
      undo();
      onActivate.mockClear();
      renderSidebar({ ...base, tabs: [...tabs, makeTab("reply", "a", { unread: true })], onActivate });
      triage("front", "s");
      expect(onActivate).toHaveBeenCalledExactlyOnceWith("idle");
    });

    describe("archiving", () => {
      const unsent: Tab = { ...draftTab("a", "local"), id: "unsent", typed: true };
      const archiveOpen = () => { let handled = false; act(() => { handled = archiveActiveChat(); }); return handled; };
      const note = () => host.querySelector(".list-undo span")?.textContent;

      it("offers Snooze and Settle in a row's menu, and Wake once it is snoozed", () => {
        const onArchive = vi.fn();
        const onActivate = vi.fn();
        let menu: TabMenuTarget | undefined;
        const tabs = [makeTab("front", "a"), makeTab("other", "a"), approval, makeTab("child", "a", { startedBy: "chat-front" }), unsent];
        renderSidebar({ ...base, tabs, onArchive, onActivate, openThreads: new Set(["chat-front"]), onTabMenu: (target) => { menu = target; } });
        const open = (id: string) => {
          act(() => { row(id)!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 9, clientY: 9 })); });
          return menu!.shelving!.map((item) => ("label" in item ? `${item.label}${item.disabled ? " (off)" : ""}` : ""));
        };
        const pick = (label: string) => act(() => { for (const item of menu!.shelving!) if ("label" in item && item.label === label) item.onSelect(); });
        expect(open("other")).toEqual(["Snooze for 1 hour", "Settle chat"]);
        // Neither hides a question. A subthread can be archived by itself, and a chat not sent yet has neither.
        expect(open("ask")).toEqual(["Snooze for 1 hour (off)", "Settle chat (off)"]);
        expect(open("child")).toEqual(["Settle chat"]);
        expect(open("unsent")).toEqual([]);
        open("other");
        pick("Snooze for 1 hour");
        openDrawer("Snoozed");
        expect(open("other")).toEqual(["Wake", "Settle chat"]);
        pick("Settle chat");
        expect(onArchive.mock.calls).toEqual([["chat-other", true]]);
        pick("Wake");
        expect(localStorage.getItem(SHELF_KEY)).toBe("{}");
        expect(onActivate).toHaveBeenLastCalledWith("other");
      });

      it("keeps a chat that waits for an answer, says why, and leaves a page that isn't a chat yet to close", () => {
        const onArchive = vi.fn();
        const child = makeTab("child", "a", { startedBy: "chat-front" });
        const tabs = [makeTab("front", "a"), child, approval, unsent];
        renderSidebar({ ...base, tabs, onArchive, activeTabId: "unsent" });
        expect(archiveOpen()).toBe(false);
        renderSidebar({ ...base, tabs, onArchive, activeTabId: "ask" });
        expect(archiveOpen()).toBe(true);
        expect(onArchive).not.toHaveBeenCalled();
        expect(note()).toBe("It waits for your answer first");
        expect(host.querySelector(".list-undo button")).toBeNull();
        renderSidebar({ ...base, tabs, onArchive, activeTabId: "child" });
        expect(archiveOpen()).toBe(true);
        expect(onArchive.mock.calls).toEqual([["chat-child", true]]);
      });

      it("goes on to the next chat, or to a new one when there is none", () => {
        const onActivate = vi.fn();
        const onNewTab = vi.fn();
        const last = { ...base, tabs: [makeTab("front", "a"), approval], onActivate, onNewTab };
        renderSidebar({ ...last, tabs: [...last.tabs, makeTab("idle", "a")] });
        archiveOpen();
        expect(onActivate).toHaveBeenCalledExactlyOnceWith("idle");
        expect(onNewTab).not.toHaveBeenCalled();
        onActivate.mockClear();
        renderSidebar(last);
        archiveOpen();
        expect(onNewTab).toHaveBeenCalledExactlyOnceWith("a");
        expect(onActivate).not.toHaveBeenCalled();
        // The next one may have no tab yet.
        const onResume = vi.fn();
        const saved = { id: "chat-old", projectId: "a", title: "old", createdAt: 0, updatedAt: 1, messageCount: 1, provider: "codex", connectionId: "local" } as ChatSummary;
        renderSidebar({ ...last, chats: [saved], onResume });
        archiveOpen();
        expect(onResume).toHaveBeenCalledExactlyOnceWith(saved);
      });

      it("lets an agent at work go on, unless the background service from before an update would stop it", () => {
        const onArchive = vi.fn();
        const shown = { ...base, tabs: [makeTab("front", "a"), makeTab("busy", "a", { running: true })], activeTabId: "busy", onArchive };
        renderSidebar({ ...shown, archiveStops: true });
        expect(archiveOpen()).toBe(true);
        expect(onArchive).not.toHaveBeenCalled();
        expect(note()).toBe("Settle it when its agent is done");
        renderSidebar(shown);
        archiveOpen();
        expect(onArchive).toHaveBeenCalledExactlyOnceWith("chat-busy", true);
        expect(note()).toBe("Settled, still working");
      });

      it("archives on middle click and Delete, open or not, and closes only a page not sent yet", () => {
        const onClose = vi.fn();
        const onArchive = vi.fn();
        const saved = { id: "chat-old", projectId: "a", title: "old", createdAt: 0, updatedAt: Date.now(), messageCount: 1, provider: "codex", connectionId: "local" } as ChatSummary;
        renderSidebar({ ...base, tabs: [makeTab("front", "a"), makeTab("one", "a"), makeTab("two", "a"), unsent], chats: [saved], onClose, onArchive });
        const middle = (id: string) => act(() => { row(id)!.dispatchEvent(new MouseEvent("auxclick", { bubbles: true, button: 1 })); });
        middle("one");
        triage("two", "Delete");
        middle("recent-chat-old");
        expect(onClose).not.toHaveBeenCalled();
        expect(onArchive.mock.calls.map(([id]) => id)).toEqual(["chat-one", "chat-two", "chat-old"]);
        middle("unsent");
        expect(onClose).toHaveBeenCalledExactlyOnceWith("unsent");
      });

      it("archives a project's chats at once with one Undo, except pinned and waiting ones", () => {
        const onArchive = vi.fn();
        const tabs = [makeTab("front", "b"), makeTab("one", "a"), makeTab("child", "a", { startedBy: "chat-one" }), makeTab("two", "a"),
          makeTab("pin", "a", { pinned: true }), approval];
        renderSidebar({ ...base, projects: [makeProject("a", "Work"), makeProject("b", "Home")], tabs, onArchive });
        act(() => archiveProjectChats("a"));
        expect(onArchive.mock.calls).toEqual([["chat-one", true], ["chat-two", true]]);
        expect(note()).toBe("Settled 2 chats");
        onArchive.mockClear();
        undo();
        expect(onArchive.mock.calls).toEqual([["chat-one", false], ["chat-two", false]]);
      });

      it("leaves no return time behind, except for Undo", () => {
        const front = makeTab("front", "a");
        const later = makeTab("later", "a");
        const chat = (archived: boolean) => ({ id: "chat-later", title: "later", projectId: "a", updatedAt: 1, ...(archived ? { archived: true } : {}) }) as ChatSummary;
        const draw = (archived: boolean) => renderSidebar({ ...base, tabs: [front, later], chats: [chat(archived)], onArchive: (_id, away) => draw(away) });
        const snoozed = () => Object.keys(JSON.parse(localStorage.getItem(SHELF_KEY)!));
        draw(false);
        press("later", "Snooze chat");
        openDrawer("Snoozed");
        triage("later", "Delete");
        expect(row("later")).toBeNull();
        expect(snoozed()).toEqual([]);
        undo();
        expect(snoozed()).toEqual(["chat-later"]);
        triage("later", "Delete");
        // Brought back any other way, it is simply in the list.
        draw(false);
        expect(snoozed()).toEqual([]);
        expect(place("later")).toBe("Done");
      });

      it("shows what else can be taken back in the same note", () => {
        const run = vi.fn();
        renderSidebar({ ...base, tabs: [makeTab("front", "a")] });
        act(() => offerUndo({ label: "Draft closed", run }));
        expect(note()).toBe("Draft closed");
        undo();
        expect(run).toHaveBeenCalledOnce();
        expect(note()).toBeUndefined();
      });
    });

    it("lists a new chat once something is typed in it", () => {
      const draft = draftTab("a", "local");
      renderSidebar({ ...base, tabs: [makeTab("b", "a"), draft], activeTabId: draft.id });
      expect(row(draft.id)).toBeNull();
      expect(newChat().dataset["active"]).toBe("true");
      renderSidebar({ ...base, tabs: [makeTab("b", "a"), { ...draft, typed: true }], activeTabId: draft.id });
      expect(row(draft.id)).not.toBeNull();
      expect(newChat().dataset["active"]).toBe("false");
    });

    it("keeps a closed chat visible while pinned and after a snooze expires", () => {
      const chat: ChatSummary = {
        id: "chat-b", projectId: "a", title: "b", createdAt: 0, updatedAt: 10, messageCount: 1,
        provider: "codex", connectionId: "local",
      };
      const workspace = { ...base, tabs: [makeTab("a", "a")], chats: [chat] };
      vi.useFakeTimers();
      try {
        // As in the app, the pin is gone in the same step as the chat.
        renderSidebar({ ...workspace, chats: [{ ...chat, pinned: true }], onPinSaved: () => renderSidebar(workspace) });
        expect(place("recent-chat-b")).toBe("Done");
        press("recent-chat-b", "Snooze chat");
        expect(row("recent-chat-b")).toBeNull();
        act(() => vi.advanceTimersByTime(3_600_000));
        expect(place("recent-chat-b")).toBe("Done");
        act(() => root.unmount());
        root = createRoot(host);
        renderSidebar(workspace);
        expect(place("recent-chat-b")).toBe("Done");
        renderSidebar({ ...workspace, tabs: [...workspace.tabs, makeTab("b", "a")], activeTabId: "b" });
        expect(place("b")).toBe("Done");
        expect(localStorage.getItem(SHELF_KEY)).toBe("{}");
      } finally {
        vi.useRealTimers();
      }
    });

    it("keeps a snooze by chat id over a restart, and Wake opens the chat", () => {
      const onActivate = vi.fn();
      const tabs = [makeTab("a", "a"), makeTab("b", "a")];
      renderSidebar({ ...base, tabs, onActivate });
      press("b", "Snooze chat");
      expect(listedTabIds()).toEqual(["a"]);
      expect(onActivate).not.toHaveBeenCalled();
      act(() => root.render(null));
      renderSidebar({ ...base, tabs: [tabs[0]!, makeTab("restored", "a", { chatId: "chat-b" })], onActivate });
      openDrawer("Snoozed");
      expect(place("restored")).toBe("Snoozed");
      press("restored", "Wake");
      expect(onActivate).toHaveBeenCalledWith("restored");
      expect(place("restored")).toBe("Done");
      expect(localStorage.getItem(SHELF_KEY)).toBe("{}");
    });

    it("opens Snoozed and Projects under the chats and pinned ones, one at a time", () => {
      const tabs = [makeTab("a", "a"), makeTab("pin", "a", { pinned: true }), makeTab("b", "a")];
      renderSidebar({ ...base, tabs });
      press("b", "Snooze chat");
      const list = host.querySelector(".list > .list-scroll");
      const above = () => names(host.querySelector(".list > .list-scroll")!);
      expect(above()).toEqual(["pin", "a"]);
      openDrawer("Snoozed");
      expect(drawer("Snoozed")!.getAttribute("aria-expanded")).toBe("true");
      expect(names(host.querySelector(".drawer-body")!)).toEqual(["b"]);
      expect(above()).toEqual(["pin", "a"]);
      openDrawer("Projects");
      expect(drawer("Snoozed")!.getAttribute("aria-expanded")).toBe("false");
      expect(host.querySelectorAll(".drawer-body")).toHaveLength(1);
      expect(above()).toEqual(["pin", "a"]);
      // The same element throughout, so it keeps its scroll position.
      expect(host.querySelector(".list > .list-scroll")).toBe(list);
    });

    it("offers undo, wakes a snoozed chat for approval, and never hides a pending request", () => {
      const workspace = { ...base, tabs: [makeTab("a", "a"), makeTab("ask", "a", { running: true })] };
      localStorage.setItem("klein.sidebar.working", "1");
      renderSidebar(workspace);
      press("ask", "Snooze chat");
      undo();
      expect(place("ask")).toBe("Working");
      press("ask", "Snooze chat");
      expect(row("ask")).toBeNull();
      openDrawer("Snoozed");
      expect(place("ask")).toBe("Snoozed");
      renderSidebar({ ...base, tabs: [workspace.tabs[0]!, approval] });
      // The list above never left, so it shows at once.
      expect(place("ask")).toBe("Needs you");
      expect(row("ask")?.querySelector('[aria-label="Settle chat"]')).toBeNull();
      expect(localStorage.getItem(SHELF_KEY)).toBe("{}");
    });

    it("keeps a result's row in place while it's being read", () => {
      const tabs = [makeTab("a", "a"), makeTab("done", "a", { unread: true }), makeTab("broke", "a", {
        unread: true, items: [{ kind: "user", id: "u", text: "run", turnEndedAt: 2, turnOutcome: "failed" }],
      })];
      renderSidebar({ ...base, tabs });
      expect([place("done"), place("broke"), place("a")]).toEqual(["Done", "Needs you", "Done"]);
      const read = tabs.map((tab) => ({ ...tab, unread: tab.id === "broke" }));
      renderSidebar({ ...base, tabs: read, activeTabId: "done" });
      expect(place("done")).toBe("Done");
      renderSidebar({ ...base, tabs: read, activeTabId: "a" });
      expect(place("done")).toBe("Done");
    });

    it("moves a pinned chat to Needs you while it waits", () => {
      renderSidebar({ ...base, tabs: [makeTab("a", "a"), { ...approval, pinned: true }] });
      expect(place("ask")).toBe("Needs you");
      expect(row("ask")?.querySelector('[aria-label="Pinned"]')).not.toBeNull();
    });

    it("leaves quiet chats where they are, however long ago they were read", () => {
      const old = Date.now() - 40 * 86_400_000;
      vi.spyOn(document, "hasFocus").mockReturnValue(true);
      const onArchive = vi.fn();
      const tabs = Array.from({ length: 5 }, (_, i) => makeTab(`c${i}`, "a"));
      noteVisits(tabs.map((tab) => [tab.chatId!, { seen: old, end: "done" as const }]));
      renderSidebar({ ...base, tabs, onArchive, chats: tabs.map((tab, i) => ({ id: tab.chatId!, updatedAt: old - i, title: tab.title }) as ChatSummary) });
      act(() => earlier()!.click());
      expect(names()).toHaveLength(5);
      expect(onArchive).not.toHaveBeenCalled();
      expect(host.querySelector(".list-undo")).toBeNull();
    });

    it("draws thousands of subthreads without comparing each with every chat", () => {
      const old = Date.now() - 2 * 86_400_000;
      let reads = 0;
      const tabs = Array.from({ length: 1_000 }, (_, i) =>
        Object.defineProperty(makeTab(String(i), "a", { startedBy: `chat-closed-${i}` }), "chatId", { enumerable: true, get: () => (reads++, `chat-${i}`) }));
      const chats = tabs.map((_, i) => ({ id: `chat-${i}`, updatedAt: old, title: String(i) }) as ChatSummary);
      renderSidebar({ ...base, tabs, chats });
      expect(reads / tabs.length).toBeLessThan(200);
    });

    it("wakes an idle chat at the requested time and reactivates it on new work", () => {
      vi.useFakeTimers();
      try {
        const workspace = { ...base, tabs: [makeTab("a", "a"), makeTab("b", "a")] };
        renderSidebar(workspace);
        press("b", "Snooze chat");
        act(() => vi.advanceTimersByTime(59 * 60_000));
        expect(row("b")).toBeNull();
        act(() => vi.advanceTimersByTime(60_000));
        expect(place("b")).toBe("Done");
        press("b", "Snooze chat");
        renderSidebar({ ...base, tabs: [workspace.tabs[0]!, makeTab("b", "a", { running: true })] });
        expect(place("b")).toBe("Working");
      } finally {
        vi.useRealTimers();
      }
    });

    it("brings a snooze that ran out back as unread, open, closed or asleep meanwhile, but not one already read", () => {
      vi.useFakeTimers();
      try {
        const onMarkUnread = vi.fn();
        const chat = { id: "chat-saved", projectId: "a", title: "saved", createdAt: 0, updatedAt: Date.now(), messageCount: 1, provider: "codex", connectionId: "local" } as ChatSummary;
        const shown = { ...base, tabs: [makeTab("a", "a"), makeTab("b", "a"), makeTab("c", "a")], chats: [chat], onMarkUnread };
        renderSidebar(shown);
        press("b", "Snooze chat");
        press("recent-chat-saved", "Snooze chat");
        // The computer sleeps: the clock moves on and no timer has run.
        vi.setSystemTime(Date.now() + 5 * 3_600_000);
        act(() => vi.advanceTimersByTime(60_000));
        expect(onMarkUnread.mock.calls).toEqual([["b", undefined], ["recent-chat-saved", "chat-saved"]]);
        onMarkUnread.mockClear();
        press("c", "Snooze chat");
        press("b", "Snooze chat");
        // Klein is closed when the time is up.
        act(() => root.render(null));
        vi.setSystemTime(Date.now() + 24 * 3_600_000);
        renderSidebar({ ...shown, activeTabId: "c" });
        expect(onMarkUnread.mock.calls).toEqual([["b", undefined]]);
        expect([place("b"), place("c")]).toEqual(["Done", "Done"]);
        expect(localStorage.getItem(SHELF_KEY)).toBe("{}");
      } finally {
        vi.useRealTimers();
      }
    });

    it("lists an expired snooze even when it would sort under Earlier", () => {
      vi.useFakeTimers();
      try {
        const tabs = Array.from({ length: 9 }, (_, i) => makeTab(String(i), "a", { openedAt: 9 - i }));
        const chats = tabs.map((tab) => ({ id: tab.chatId!, title: tab.title, projectId: "a", updatedAt: 1000 }) as ChatSummary);
        // As in the app, a chat that comes back is unread.
        const draw = (unread?: string) => renderSidebar({
          ...base, tabs: tabs.map((tab) => ({ ...tab, unread: tab.id === unread })), chats, onMarkUnread: (id) => draw(id),
        });
        draw();
        act(() => earlier()!.click());
        press("8", "Snooze chat");
        act(() => earlier()!.click());
        expect(row("8")).toBeNull();
        act(() => vi.advanceTimersByTime(3_600_000));
        expect(place("8")).toBe("Done");
        expect(row("7")).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    it("shows settled families once, most recent first, and reopens the selected chat", () => {
      const onResume = vi.fn();
      const chats: ChatSummary[] = ["first", "second", "child"].map((id, i) => ({
        id, projectId: "a", title: id, createdAt: 0, updatedAt: 10, messageCount: 1,
        provider: "codex", connectionId: "local", archived: true, archivedAt: i + 1,
        ...(i === 2 ? { startedBy: "second" } : {}),
      }));
      renderSidebar({ ...base, tabs: [], chats, onResume });
      expect(drawer("Settled")?.textContent).toBe("Settled2");
      openDrawer("Settled");
      expect([...host.querySelectorAll(".settled-chat .row-title")].map((item) => item.textContent)).toEqual(["second", "first"]);
      click(".settled-chat");
      expect(onResume).toHaveBeenCalledExactlyOnceWith(chats[1]);
      expect(drawer("Settled")?.getAttribute("aria-expanded")).toBe("false");
    });

    it("includes closed history once and keeps settled chats out of Done", () => {
      const onResume = vi.fn();
      const chats: ChatSummary[] = ["a", "b", "c"].map((id) => ({
        id: "chat-" + id, projectId: "a", title: id, createdAt: 0, updatedAt: 10, messageCount: 1,
        provider: "codex", connectionId: "local", archived: id === "c",
      }));
      renderSidebar({ ...base, tabs: [makeTab("a", "a")], chats, onResume });
      expect(names()).toEqual(["a", "recent-chat-b"]);
      expect(place("recent-chat-b")).toBe("Done");
      act(() => row("recent-chat-b")!.click());
      expect(onResume).toHaveBeenCalledWith(chats[1]);
    });
  });

  it("highlights New chat only while the selected tab shows the start page", () => {
    const draft = draftTab(NO_PROJECT, "local");
    const chat = makeTab("chat", NO_PROJECT);
    const workspace = { projects: [], order: [], tabs: [draft, chat] };
    renderSidebar({ ...workspace, activeTabId: draft.id });
    expect(newChat().dataset["active"]).toBe("true");
    renderSidebar({ ...workspace, activeTabId: chat.id });
    expect(newChat().dataset["active"]).toBe("false");
    expect(host.querySelector('.row[data-active="true"]')?.getAttribute("data-tab-id")).toBe(chat.id);
  });

  it("lists open and closed projectless chats once under Projects, ordered by activity", () => {
    const onResume = vi.fn();
    const chat = (id: string, updatedAt: number, extra: Partial<ChatSummary> = {}): ChatSummary => ({
      id: `chat-${id}`, title: id, projectId: NO_PROJECT, connectionId: "local", provider: "claude",
      createdAt: 1, updatedAt, messageCount: 1, ...extra,
    });
    const closed = chat("closed", 4);
    const tabs = [makeTab("a", "project"), makeTab("older", NO_PROJECT, { openedAt: 99 }), makeTab("newer", NO_PROJECT)];
    renderSidebar({
      tabs, projects: [makeProject("project", "Work")], order: ["project"], onResume,
      chats: [chat("older", 2), chat("a", 5, { projectId: "project" }), chat("newer", 3),
        closed, chat("archived", 6, { archived: true }), chat("pinned", 1, { pinned: true })],
    });
    openDrawer("Projects");
    expect(names(section(NO_PROJECT))).toEqual(["recent-chat-pinned", "recent-chat-closed", "newer", "older"]);
    expect(listedProjectIds()).toEqual(["project"]);
    // The three opened last are at hand; the fourth waits under Earlier, and is listed in its project.
    expect(listedTabIds()).toEqual(["a", "older", "newer"]);
    const saved = host.querySelector<HTMLElement>('[data-saved-chat="chat-closed"]')!;
    expect(saved.querySelector('[aria-label="Close chat"]')).toBeNull();
    act(() => saved.click());
    expect(onResume).toHaveBeenCalledWith(closed);
  });

  it("keeps an older active chat and its thread together in its project, and pages the rest", () => {
    const tabs = Array.from({ length: 10 }, (_, i) => makeTab("chat" + i, "a", { openedAt: 100 - i }));
    tabs.push(makeTab("reply", "a", { startedBy: "chat-chat9", openedAt: 1 }));
    renderSidebar({ projects: [makeProject("a", "Alpha")], tabs, order: ["a"], activeTabId: "reply", openThreads: new Set(["chat-chat9"]) });
    openDrawer("Projects");
    const more = () => section("a").querySelector<HTMLElement>(".list-more");
    expect(names(section("a"))).toEqual([...Array(10).keys()].map((i) => "chat" + i).concat("reply"));
    expect(more()).toBeNull();
    renderSidebar({ projects: [makeProject("a", "Alpha")], tabs, order: ["a"], activeTabId: "chat0" });
    expect(names(section("a"))).toEqual(["chat0", "chat1", "chat2", "chat3", "chat4"]);
    expect(more()?.textContent).toBe("5 more");
    act(() => more()!.click());
    expect(names(section("a"))).toHaveLength(10);
    expect(more()?.textContent).toBe("Show fewer");
  });

  const section = (id: string) => host.querySelector<HTMLElement>(`[data-group-key="${id}"]`)!;
  const head = (id: string) => section(id).querySelector<HTMLElement>(".list-head")!;

  it("drags a project to reorder them without folding it", async () => {
    const onReorderProjects = vi.fn();
    const onToggleCollapse = vi.fn();
    const projects = [makeProject("a", "Alpha"), makeProject("b", "Beta"), makeProject("c", "Gamma")];
    renderSidebar({ projects, tabs: [makeTab("t1", "a"), makeTab("t2", "b")], order: ["a", "b", "c"], onReorderProjects, onToggleCollapse });
    openDrawer("Projects");
    expect(listedProjectIds()).toEqual(["a", "b", "c"]);
    await pickUp(head("c"));
    expect(dropOn(section("a"))).toBe(true);
    expect(onReorderProjects).toHaveBeenLastCalledWith(["c", "a", "b"]);
    await pickUp(head("a"));
    expect(dropOn(section("b"), "bottom")).toBe(true);
    expect(onReorderProjects).toHaveBeenLastCalledWith(["b", "a", "c"]);
    expect(onToggleCollapse).not.toHaveBeenCalled();
    act(() => head("a").querySelector("button")!.click());
    expect(onToggleCollapse).toHaveBeenCalledWith("a");
  });

  it("keeps pinned and other projects apart when dragged, and drops nothing after a cancelled drag", async () => {
    const onReorderProjects = vi.fn();
    const projects = [makeProject("p1", "Pinned 1", true), makeProject("p2", "Pinned 2", true), makeProject("u1", "Unpinned 1"), makeProject("u2", "Unpinned 2")];
    renderSidebar({ projects, tabs: [], order: ["p1", "p2", "u1", "u2"], onReorderProjects });
    openDrawer("Projects");
    expect(listedProjectIds()).toEqual(["p1", "p2", "u1", "u2"]);
    await pickUp(head("u2"));
    expect(dropOn(section("p1"))).toBe(false);
    expect(dropOn(section("u1"))).toBe(true);
    expect(onReorderProjects).toHaveBeenLastCalledWith(["p1", "p2", "u2", "u1"]);
    await pickUp(head("p1"));
    dragEvent("dragend", head("p1"));
    expect(dropOn(section("p2"), "bottom")).toBe(false);
    expect(onReorderProjects).toHaveBeenCalledOnce();
  });

  it("collapses and expands a parent chat's subthreads without activating the parent", () => {
    const onActivate = vi.fn();
    const onToggleSubthreads = vi.fn();
    const tabs = [
      makeTab("root", "a", { openedAt: 20 }),
      makeTab("sub1", "a", { openedAt: 19, startedBy: "chat-root" }),
      makeTab("sub2", "a", { openedAt: 18, startedBy: "chat-root", unread: true, ended: true }),
      makeTab("other", "a", { openedAt: 10 }),
    ];
    const props = { projects: [makeProject("a", "Alpha")], tabs, order: ["a"], onActivate, onToggleSubthreads };
    const toggle = () => row("root")!.querySelector<HTMLElement>(".row-agents")!;
    renderSidebar({ ...props, activeTabId: "other", openThreads: new Set(["chat-root"]) });
    expect(listedTabIds()).toEqual(["root", "sub1", "sub2", "other"]);
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    act(() => toggle().click());
    expect(onToggleSubthreads).toHaveBeenCalledWith("chat-root");

    renderSidebar({ ...props, activeTabId: "sub1" });
    expect(listedTabIds()).toEqual(["root", "other"]);
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(toggle().textContent).toBe("2");
    expect(toggle().dataset["active"]).toBe("true");
    expect(row("root")!.getAttribute("aria-description")).toContain("Subthread");
    act(() => toggle().click());
    expect(onToggleSubthreads).toHaveBeenCalledTimes(2);
    expect(onActivate).not.toHaveBeenCalled();
  });

  it("supports ArrowLeft and ArrowRight on a parent chat row to collapse and expand subthreads", () => {
    const onToggleSubthreads = vi.fn();
    const projects = [makeProject("a", "Alpha")];
    const tabs = [
      makeTab("root", "a", { openedAt: 20 }),
      makeTab("sub1", "a", { openedAt: 19, startedBy: "chat-root" }),
    ];

    renderSidebar({ projects, tabs, order: ["a"], openThreads: new Set(["chat-root"]), onToggleSubthreads });
    const row = host.querySelector<HTMLElement>('[data-tab-id="root"]')!;
    act(() => {
      row.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    });
    expect(onToggleSubthreads).not.toHaveBeenCalled();
    act(() => {
      row.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
    });
    expect(onToggleSubthreads).toHaveBeenCalledWith("chat-root");

    renderSidebar({ projects, tabs, order: ["a"], onToggleSubthreads });
    const collapsedRow = host.querySelector<HTMLElement>('[data-tab-id="root"]')!;
    act(() => {
      collapsedRow.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    });
    expect(onToggleSubthreads).toHaveBeenCalledTimes(2);
  });

  it("drags an open chat without a project onto a local project without activating it", async () => {
    const onMoveToProject = vi.fn();
    const onActivate = vi.fn();
    const remote: Project = { ...makeProject("remote", "Remote"), connectionId: "srv-1" };
    renderSidebar({
      projects: [makeProject("a", "Alpha"), makeProject("b", "Beta"), remote], tabs: [makeTab("work", "a"), makeTab("loose", NO_PROJECT)],
      order: ["a", "b", "remote"], activeTabId: "work", onMoveToProject, onActivate,
    });
    await pickUp(row("loose")!);
    // The projects open under the drag, and only a folder on this computer takes it.
    dragEvent("dragenter", drawer("Projects")!);
    expect(listedProjectIds()).toEqual(["a", "b", "remote"]);
    expect(dropOn(section("remote"))).toBe(false);
    dragEvent("dragover", section("b"));
    expect(section("b").hasAttribute("data-drop")).toBe(true);
    expect(section("a").hasAttribute("data-drop")).toBe(false);
    expect(dropOn(section("b"))).toBe(true);
    expect(onMoveToProject).toHaveBeenCalledExactlyOnceWith({ tabId: "loose", chatId: "chat-loose" }, "b");
    expect(onActivate).not.toHaveBeenCalled();
    expect(host.querySelector("[data-drop]")).toBeNull();
  });

  it("drags a closed chat and an unsent one onto a project", async () => {
    const onMoveToProject = vi.fn();
    const onResume = vi.fn();
    const closed: ChatSummary = {
      id: "chat-closed", title: "Closed idea", projectId: NO_PROJECT, connectionId: "local", provider: "claude",
      createdAt: 1, updatedAt: 10, messageCount: 2,
    };
    const draft = { ...draftTab(NO_PROJECT, "local"), typed: true };
    renderSidebar({ projects: [makeProject("a", "Alpha")], tabs: [draft], chats: [closed], order: ["a"], onMoveToProject, onResume });
    openDrawer("Projects");
    await pickUp(host.querySelector('[data-saved-chat="chat-closed"]')!);
    expect(dropOn(section("a"))).toBe(true);
    expect(onMoveToProject).toHaveBeenLastCalledWith({ chatId: "chat-closed" }, "a");
    expect(row(draft.id)!.getAttribute("draggable")).toBe("true");
    await pickUp(row(draft.id)!);
    expect(dropOn(section("a"))).toBe(true);
    expect(onMoveToProject).toHaveBeenLastCalledWith({ tabId: draft.id }, "a");
    expect(onResume).not.toHaveBeenCalled();
  });

  describe("the numbers of Ctrl+1 to 9", () => {
    const digits = () => Object.fromEntries([...host.querySelectorAll<HTMLElement>("[data-digit]")].map((item) => [item.dataset["shelfId"], item.dataset["digit"]]));
    const key = (type: string, init: KeyboardEventInit) => act(() => { window.dispatchEvent(new KeyboardEvent(type, init)); });
    const down = () => key("keydown", { key: "Control", ctrlKey: true });
    const up = () => key("keyup", { key: "Control" });
    const pass = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
    const base = { projects: [makeProject("a", "Work")], order: ["a"] };
    const tabs = ["one", "two", "three"].map((id) => makeTab(id, "a"));
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); delete document.body.dataset["platform"]; });

    it("show after a moment of Ctrl alone, stay for a digit and go with Ctrl", () => {
      renderSidebar({ ...base, tabs });
      down();
      pass(HOLD_MS - 1);
      expect(digits()).toEqual({});
      pass(1);
      expect(digits()).toEqual({ one: "1", two: "2", three: "3" });
      key("keydown", { key: "2", code: "Digit2", ctrlKey: true });
      // Another chat opens and its message box takes the focus.
      act(() => { row("one")!.dispatchEvent(new FocusEvent("blur")); });
      expect(Object.keys(digits())).toHaveLength(3);
      up();
      expect(digits()).toEqual({});
    });

    it("stay out of the way of other shortcuts, clicks and other windows", () => {
      renderSidebar({ ...base, tabs });
      const interruptions = [
        () => key("keydown", { key: "c", code: "KeyC", ctrlKey: true }),
        () => key("keydown", { key: "1", code: "Digit1", ctrlKey: true }),
        () => act(() => { window.dispatchEvent(new Event("pointerdown")); }),
        () => act(() => { window.dispatchEvent(new Event("wheel")); }),
        () => act(() => { window.dispatchEvent(new Event("blur")); }),
        up,
      ];
      for (const interrupt of interruptions) {
        down();
        pass(HOLD_MS - 1);
        interrupt();
        pass(HOLD_MS);
        // Held down, a key repeats: that is no new press.
        key("keydown", { key: "Control", ctrlKey: true, repeat: true });
        pass(HOLD_MS);
        expect(digits()).toEqual({});
        up();
      }
      down();
      pass(HOLD_MS);
      expect(Object.keys(digits())).toHaveLength(3);
      act(() => { window.dispatchEvent(new Event("blur")); });
      expect(digits()).toEqual({});
    });

    it("wait for Command on a Mac", () => {
      document.body.dataset["platform"] = "darwin";
      renderSidebar({ ...base, tabs });
      down();
      pass(HOLD_MS);
      expect(digits()).toEqual({});
      up();
      key("keydown", { key: "Meta", metaKey: true });
      pass(HOLD_MS);
      expect(Object.keys(digits())).toHaveLength(3);
      key("keyup", { key: "Meta" });
      expect(digits()).toEqual({});
    });

    it("count what the keys count, 9 for the last, and hold the rows still", () => {
      const many = Array.from({ length: 11 }, (_, index) => makeTab(`t${index}`, "a"));
      renderSidebar({ ...base, tabs: many });
      down();
      pass(HOLD_MS);
      const before = names();
      expect(digits()).toEqual({ ...Object.fromEntries(listedTabIds().slice(0, 8).map((id, index) => [id, String(index + 1)])), [listedTabIds().at(-1)!]: "9" });
      // A reply arrives: the numbers still say what the keys open.
      renderSidebar({ ...base, tabs: many.map((tab) => (tab.id === "t5" ? { ...tab, unread: true } : tab)) });
      expect(names()).toEqual(before);
      const shown = digits();
      expect(listedTabIds().slice(0, 8).map((id) => shown[id])).toEqual(["1", "2", "3", "4", "5", "6", "7", "8"]);
      up();
      expect(names()).not.toEqual(before);
    });
  });
});
