import { memo, useState } from "react";
import { ChevronDown, Monitor } from "./icons/index.js";
import { ItemButton } from "./controls.js";
import {
  LOCAL_CONNECTION_ID,
  PROJECT_COLORS,
  PROVIDER_LABELS,
  type ChatSummary,
  type ConnectionInfo,
  type MobileStatus,
  type Project,
  type ProjectColor,
  type RemoteWorkspaceSnapshot,
} from "../shared/ipc.js";
import { ContextMenu, MENU_SEPARATOR, type MenuEntry } from "./menu.js";
import { machineBrief, machineLabel, machineState, showMachines, useMachines } from "./machine-status.js";
import { mobileStatusText } from "./mobile.js";
import { coldTab, connectionStatusText, sortProjects, type Tab } from "./state.js";

export const REMOTE_PROJECT_PREFIX = "remote-proj:";
export const REMOTE_CHAT_PREFIX = "remote-chat:";
export const REMOTE_TAB_PREFIX = "remote-tab:";

function folderBasename(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  const slash = trimmed.lastIndexOf("/");
  return slash >= 0 ? trimmed.slice(slash + 1) || trimmed : trimmed;
}

/** Deterministic Klein project palette color for a remote folder path. */
function colorForPath(path: string): ProjectColor {
  let hash = 2166136261;
  for (let i = 0; i < path.length; i += 1) {
    hash ^= path.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return PROJECT_COLORS[Math.abs(hash) % PROJECT_COLORS.length] ?? "slate";
}

export interface RemoteWorkspaceView {
  /** Remote projects in Klein's exact Project shape (real adopted ones + synthesized ones for the rest). */
  projects: Project[];
  /** Remote chats in Klein's exact ChatSummary shape (real adopted ones + synthesized ones for the rest). */
  chats: ChatSummary[];
  /** Tabs for TabSidebar: real open tabs on this remote + every non-archived remote session. */
  sidebarTabs: Tab[];
  /** Project IDs ordered by most recent remote activity. */
  projectOrder: string[];
  /** Synthesized tabId -> remote sessionId (clicking opens/attaches the remote session). */
  sessionByTabId: ReadonlyMap<string, string>;
  /** Closed chatId -> remote sessionId (clicking in StartPage or ⌘K opens/attaches it). */
  sessionByChatId: ReadonlyMap<string, string>;
  /** Every projectId in this remote view -> remote folder path. */
  pathByProjectId: ReadonlyMap<string, string>;
}

/**
 * Project a remote computer's live workspace snapshot into Klein's own native
 * Project / ChatSummary / Tab data structures so TabSidebar,
 * StartPage, and CommandPalette render with Klein's exact UI — just different data.
 */
export function buildRemoteWorkspaceView({
  connectionId,
  workspace,
  realProjects,
  realChats,
  realTabs,
  remoteChatMap,
}: {
  connectionId: string;
  workspace: RemoteWorkspaceSnapshot | undefined;
  realProjects: readonly Project[];
  realChats: readonly ChatSummary[];
  realTabs: readonly Tab[];
  remoteChatMap: Readonly<Record<string, string>>;
}): RemoteWorkspaceView {
  const scopedRealProjects = realProjects.filter((project) => project.connectionId === connectionId);
  const scopedRealChats = realChats.filter((chat) => chat.connectionId === connectionId);
  const scopedRealTabs = realTabs.filter((tab) => tab.connectionId === connectionId);

  const projectByPath = new Map<string, Project>();
  const pathByProjectId = new Map<string, string>();
  for (const project of scopedRealProjects) {
    projectByPath.set(project.path, project);
    pathByProjectId.set(project.id, project.path);
  }

  const ensureProject = (path: string, preferredName?: string, activityAt?: number): Project => {
    const existing = projectByPath.get(path);
    if (existing !== undefined) {
      if (activityAt !== undefined && activityAt > existing.lastOpenedAt) {
        const updated = { ...existing, lastOpenedAt: activityAt };
        projectByPath.set(path, updated);
        return updated;
      }
      return existing;
    }
    const id = `${REMOTE_PROJECT_PREFIX}${connectionId}:${path}`;
    const created: Project = {
      id,
      path,
      name: preferredName?.trim() || folderBasename(path),
      color: colorForPath(path),
      connectionId,
      createdAt: activityAt ?? 0,
      lastOpenedAt: activityAt ?? 0,
    };
    projectByPath.set(path, created);
    pathByProjectId.set(id, path);
    return created;
  };

  for (const folder of workspace?.projects ?? []) {
    ensureProject(folder.path, folder.name);
  }

  const realChatById = new Map(scopedRealChats.map((chat) => [chat.id, chat]));
  const chatBySession = new Map<string, string>();
  for (const chat of scopedRealChats) {
    if (chat.hostedSessionId !== undefined) chatBySession.set(chat.hostedSessionId, chat.id);
  }
  const openTabByChatId = new Map<string, Tab>();
  const openTabBySessionId = new Map<string, Tab>();
  for (const tab of scopedRealTabs) {
    if (tab.chatId !== undefined) openTabByChatId.set(tab.chatId, tab);
    if (tab.sessionId !== undefined) openTabBySessionId.set(tab.sessionId, tab);
  }

  const chatsById = new Map<string, ChatSummary>();
  for (const chat of scopedRealChats) chatsById.set(chat.id, chat);

  const sessionByTabId = new Map<string, string>();
  const sessionByChatId = new Map<string, string>();
  const synthesizedSidebarTabs: Tab[] = [];

  for (const session of workspace?.sessions ?? []) {
    const mappedChatId = chatBySession.get(session.sessionId) ?? remoteChatMap[`${connectionId}:${session.sessionId}`];
    const openTab =
      openTabBySessionId.get(session.sessionId)
      ?? (mappedChatId !== undefined ? openTabByChatId.get(mappedChatId) : undefined);
    const adoptedChat =
      (mappedChatId !== undefined ? realChatById.get(mappedChatId) : undefined)
      ?? (openTab?.chatId !== undefined ? realChatById.get(openTab.chatId) : undefined);

    const cwd = session.cwd?.trim();
    const project =
      adoptedChat !== undefined
        ? (scopedRealProjects.find((entry) => entry.id === adoptedChat.projectId)
          ?? (cwd ? ensureProject(cwd, session.projectName, session.updatedAt) : undefined))
        : (cwd ? ensureProject(cwd, session.projectName, session.updatedAt) : undefined);

    const projectId = project?.id ?? `${REMOTE_PROJECT_PREFIX}${connectionId}:__general__`;
    if (project === undefined && !projectByPath.has("__general__")) {
      const fallback: Project = {
        id: projectId,
        path: "",
        name: session.projectName?.trim() || "General",
        color: "slate",
        connectionId,
        createdAt: session.createdAt,
        lastOpenedAt: session.updatedAt,
      };
      projectByPath.set("__general__", fallback);
    }

    const title = session.title?.trim() || adoptedChat?.title || `${PROVIDER_LABELS[session.provider]} chat`;
    const chatId = adoptedChat?.id ?? `${REMOTE_CHAT_PREFIX}${connectionId}:${session.sessionId}`;
    const model = session.model ?? adoptedChat?.model;
    const summary: ChatSummary = {
      id: chatId,
      projectId,
      connectionId,
      provider: session.provider,
      title,
      ...(model !== undefined ? { model } : {}),
      createdAt: adoptedChat?.createdAt ?? session.createdAt,
      updatedAt: Math.max(adoptedChat?.updatedAt ?? 0, session.updatedAt),
      messageCount: adoptedChat?.messageCount ?? 1,
      ...(session.pinned === true ? { pinned: true } : {}),
      ...(session.archived === true ? { archived: true } : {}),
    };
    chatsById.set(chatId, summary);
    if (openTab === undefined) {
      sessionByChatId.set(chatId, session.sessionId);
    }

    if (session.archived === true || openTab !== undefined) continue;

    const tabId = `${REMOTE_TAB_PREFIX}${connectionId}:${session.sessionId}`;
    const waiting = (session.pendingPermissions ?? 0) > 0;
    const base = coldTab(
      {
        id: tabId,
        projectId,
        connectionId,
        chatId,
        provider: session.provider,
        openedAt: session.updatedAt,
        ...(session.pinned === true ? { pinned: true } : {}),
      },
      summary,
    );
    const tab: Tab = {
      ...base,
      running: session.busy === true || waiting,
      ...(waiting
        ? {
            items: [
              {
                id: `${tabId}:perm`,
                kind: "permission" as const,
                request: {
                  id: `${tabId}:perm`,
                  kind: "other" as const,
                  title: "Waiting for approval",
                },
              },
            ],
          }
        : {}),
    };
    sessionByTabId.set(tabId, session.sessionId);
    synthesizedSidebarTabs.push(tab);
  }

  const projects = sortProjects([...projectByPath.values()]);
  const chats = [...chatsById.values()].sort(
    (a, b) => Number(b.pinned === true) - Number(a.pinned === true) || b.updatedAt - a.updatedAt,
  );
  const projectOrder = projects.map((project) => project.id);

  return {
    projects,
    chats,
    sidebarTabs: [...scopedRealTabs, ...synthesizedSidebarTabs],
    projectOrder,
    sessionByTabId,
    sessionByChatId,
    pathByProjectId,
  };
}

/** Workspace scope and this machine's mobile access share the computer menu. */
export const WorkspaceSwitcher = memo(function WorkspaceSwitcher({
  connections,
  scope,
  onSelect,
  onManageConnections,
  mobile,
  onManageMobile,
  onStopMobile,
  machineId,
  chatId,
}: {
  /** The machine and chat on screen, for its load, transfers and details. */
  machineId?: string | undefined;
  chatId?: string | undefined;
  connections: ConnectionInfo[];
  scope: string;
  onSelect: (connectionId: string) => void;
  onManageConnections: () => void;
  mobile: MobileStatus;
  onManageMobile: () => void;
  onStopMobile: () => void;
}) {
  const [menu, setMenu] = useState<{ x: number; y: number; keyboard: boolean } | null>(null);
  const local = connections.find((entry) => entry.id === LOCAL_CONNECTION_ID);
  const remotes = connections.filter((entry) => entry.kind === "remote");
  const current = connections.find((entry) => entry.id === scope) ?? local;
  const isRemote = scope !== LOCAL_CONNECTION_ID && current?.kind === "remote";

  const machines = useMachines();
  const machine = machines?.machines.find((entry) => entry.connection.id === (machineId ?? scope)) ?? machines?.machines[0];
  const transfer = machines?.pending.find((entry) => entry.chatId === chatId);
  const overloaded = machine?.health?.pressure === "overloaded";
  const jobs = machines?.jobs.filter((job) => job.summary?.status === "running").length ?? 0;
  const label = transfer ? transfer.error ? "Transfer paused" : "Move queued" : isRemote ? current.label : "Local";
  const offline = isRemote && current.status !== "connected";
  const state = [
    offline ? connectionStatusText(current) : "",
    overloaded && machine ? `${machineLabel(machine)} is under load` : "",
  ].filter(Boolean).join(", ");
  const mobileActive = mobile.running || mobile.waiting !== undefined;
  const mobileHint = mobileActive ? mobileStatusText(mobile) : "";
  const mobileName = !mobile.running ? "waiting" : mobile.portMoved !== undefined ? "needs attention"
    : mobile.phones ? `on, ${mobile.phones} ${mobile.phones === 1 ? "device" : "devices"} connected` : "on";
  const openMenu = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (menu !== null) {
      setMenu(null);
      return;
    }
    const box = event.currentTarget.getBoundingClientRect();
    setMenu({ x: box.left, y: box.bottom + 4, keyboard: event.detail === 0 });
  };

  const items: MenuEntry[] = [
    { heading: "Computer" },
    {
      label: "This computer",
      ...(local?.label ? { hint: local.label } : {}),
      checked: scope === LOCAL_CONNECTION_ID,
      radio: true,
      onSelect: () => onSelect(LOCAL_CONNECTION_ID),
    },
    ...(remotes.length > 0
      ? [
          MENU_SEPARATOR,
          ...remotes.map((remote) => ({
            label: remote.label,
            hint: connectionStatusText(remote),
            checked: scope === remote.id,
            radio: true,
            onSelect: () => onSelect(remote.id),
          })),
        ]
      : []),
    MENU_SEPARATOR,
    ...(machine ? [{
      label: transfer ? "Show transfer…" : "Machine details…",
      hint: [machineState(machine), machine.health ? machineBrief(machine) : "", jobs > 0 ? `${jobs} ${jobs === 1 ? "job" : "jobs"} running` : ""].filter(Boolean).join(" · "),
      onSelect: () => showMachines({ ...(machineId !== undefined && { id: machineId }), ...(transfer && { section: "Transfer" as const }) }),
    }] : []),
    {
      label: "Manage connections…",
      onSelect: onManageConnections,
    },
  ];
  if (mobileActive) {
    items.push(
      MENU_SEPARATOR,
      { label: isRemote ? "Mobile access on this computer…" : "Mobile access…", hint: mobileHint, onSelect: onManageMobile },
      { label: "Stop mobile server", onSelect: onStopMobile },
    );
  }

  return (
    <>
      <ItemButton
        kind="trigger"
        aria-expanded={menu !== null}
        aria-haspopup="menu"
        aria-label={`Switch computer, ${label}${state ? `, ${state}` : ""}${mobileActive ? `, mobile access ${mobileName}` : ""}`}
        className="toolbar-switcher"
        onClick={openMenu}
        onPointerDown={(event) => {
          if (menu !== null) event.stopPropagation();
        }}
        title={[`Switch computer · ${label}`, state, mobileActive ? `Mobile access · ${mobileHint}` : ""].filter(Boolean).join("\n")}
      >
        {/* The dot says whether the computer can take work. Mobile access is in the name, tooltip and menu. */}
        <span aria-hidden="true" className="switcher-icon">
          <Monitor size={14} />
          {(overloaded || transfer?.error) && !offline ? <span className="workspace-load" /> : isRemote && (
            <span className="conn-dot" data-error={current.error !== undefined ? "" : undefined} data-status={current.status} />
          )}
        </span>
        <span className="workspace-switcher-label">{label}</span>
        <ChevronDown aria-hidden="true" size={12} />
      </ItemButton>
      {menu !== null && (
        <ContextMenu
          items={items}
          keyboard={menu.keyboard}
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
        />
      )}
    </>
  );
});
