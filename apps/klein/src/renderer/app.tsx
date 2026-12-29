import { compactTimeline } from "../shared/timeline.js";
import { referencesAfterEdit } from "../shared/passages.js";
import { withQuotes, type Reference } from "../shared/references.js";
import { flushSync } from "react-dom";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Code2,
  ListChecks,
  SquareTerminal,
} from "./icons/index.js";
import type {
  AgentEvent,
  PermissionMode,
  ProviderId,
  ProviderStatus,
  ReasoningEffort,
} from "@klein-kit/core";
import { DEFAULT_CHAT_FILTER, DEFAULT_SETTINGS, LOCAL_CONNECTION_ID, NO_PROJECT, PROJECT_COLORS } from "../shared/ipc.js";
import { editorName } from "../shared/editors.js";
import { censorSwearWords as filterSwearWords } from "../shared/profanity.js";
import type {
  AddServerRequest,
  Attachment,
  ChatSummary,
  ConnectionInfo,
  DirTarget,
  FileLinkAction,
  GitStatus,
  Layout,
  MobileStatus,
  NotifyRequest,
  PromptInput,
  ProviderModels,
  Project,
  BackdropSetting,
  ComputerPrompt,
  ComputerState,
  PromptAnswer,
  RemoteWorkspaceSnapshot,
  ReplySummary,
  RunEnd,
  ServerFolder,
  Settings,
  StartSessionRequest,
  StartSessionResult,
  ThreadRequest,
  EventEnvelope,
  UpdateReady,
  WorkflowRunSummary,
  WorkflowUpdate,
  UpdateServerRequest,
} from "../shared/ipc.js";
import {
  awaitingAnswer,
  ATTENTION_LABELS,
  attentionOf,
  attentionQueue,
  markJump,
  nextAttention,
  interrupts,
  notificationExcerpt,
  openRequestIds,
  type Attention,
  type AttentionMark,
} from "./attention.js";
import { deriveTabsSnapshot, type TabsDerived } from "./tabs-derived.js";
import { Backdrop } from "./backdrop.js";
import { BackgroundsDialog } from "./backgrounds.js";
import { createSessionStreamScheduler } from "./stream-scheduler.js";
import { ChatView, retryConfirmation } from "./chat.js";
import { ChecklistPane } from "./checklist-pane.js";
import {
  checklistProgress,
  handoffChecklistPrompt,
  planChecklistPrompt,
  type ChatChecklist,
  type ChecklistStatus,
  type ChecklistStep,
  type ChecklistStepInput,
  type ChecklistStepPatch,
} from "../shared/checklists.js";
import { ThreadChatsContext, type ThreadChats } from "./items.js";
import { findNamedModel } from "../shared/model-names.js";
import { CHOOSE_MODEL_EVENT, EFFORT_LEVELS, type BuiltinCommand } from "./composer-extras.js";
import { DICTATE_EVENT } from "./dictation.js";
import { markUnread, noteTabs, noteVisits, useReturn } from "./chat-visits.js";
import { worthSaying } from "./return-line.js";
import { useChatWalk } from "./chat-walk.js";
import { useWatchedChats, watchChat, watchedChats } from "./chat-watch.js";
import { MessageStashProvider, stashOf, type StashedMessage } from "./message-stash.js";
import { SUMMARY_MIN_CHARS } from "./summary.js";
import { withContextItem, type ComposerContextItem } from "./composer-context.js";
import { ComputerPane } from "./computer-pane.js";
import { PairedComputerAccess, type ComputerControl } from "./computer.js";
import {
  batchLabel,
  closedTab,
  foldClosedWorkflow,
  forgetChats,
  groupIndexOf,
  oneAtATime,
  placeReopened,
  planReopen,
  projectRestored,
  pushClosed,
  removedBatch,
  reopenable,
  takeBatch,
  takeChat,
  takeLatest,
  type ClosedBatch,
  type ClosedTab,
  type PaneSnapshot,
} from "./closed-tabs.js";
import { CrashNotice, ErrorBoundary } from "./error-boundary.js";
import { ProjectSettingsDialog, WorktreesDialog } from "./project-settings.js";
import { ImportChatsDialog } from "./import-chats.js";
import { Onboarding } from "./onboarding.js";
import { SETUP_EVENT } from "./recovery.js";
import { buildRemoteWorkspaceView, REMOTE_PROJECT_PREFIX, WorkspaceSwitcher } from "./remote-workspace.js";
import { SettingsPage, type SettingsSection } from "./settings.js";
import { PREFILL_EVENT, type PrefillDetail } from "./merge-graph.js";
import { frontKind, isSingletonKind, reducePanel, usePanels, type PanelAction } from "./panel-surfaces.js";
import type { TerminalSessions } from "./terminal.js";
import { runFolder, SidePanel, targetKey, useRunActive, useRunningProjects, type RunSeed, type SidePanelTab } from "./side-panel.js";
import { useDocumentHost } from "./document-host.js";
import { withoutPage } from "./document-links.js";
import { DocumentPane, FIND_DOCUMENT_EVENT } from "./document-pane.js";
import { requestSide } from "./side-chat.js";
import { runOutcome, WorkflowView } from "./workflow.js";
import {
  fromEarlierGo,
  noteWorkflow,
  resumedAt,
  resumedWorkflow,
  resumeTarget,
  savedWorkflow,
  withLogEntry,
  workflowTitle,
  type WorkflowState,
} from "./workflow-state.js";
import { Shell } from "./ui/shell.js";
import { ContextButton, type ChatAction } from "./ui/context.js";
import { fixtureFailedItems, fixtureGitStatus, fixtureItems, fixtureQuestionItems } from "./fixture.js";
import { ConfirmDialog, ContextMenu, InputDialog, MENU_SEPARATOR } from "./menu.js";
import { actionIcon } from "./menu-icons.js";
import { CommandPalette, type PaletteAction } from "./palette.js";
import { MobileDialog } from "./mobile.js";
import { draftAgent, effortLevels, fastModeEnabled, findModel, fitModelSettings, organizeModels, reportedEfforts, resolveDraftModel } from "./model-list.js";
import type { FoundMessage } from "./find.js";
import { hitHint } from "./palette-rank.js";
import { focusMachines, showMachines, type MachineLocation } from "./machine-status.js";
import { RemoteAccess } from "./remote-settings.js";
import { FolderBrowser } from "./folder-browser.js";
import { StartPage } from "./start.js";
import { focusComposer, modalOpen, useMediaQuery, useWindowWidth } from "./hooks.js";
import { PaneResizer } from "./pane-resizer.js";
import { CHAT_MIN, documentPanelDefault, paneLayout, restoredWidth, SIDE_PANEL_MIN, SIDEBAR_MAX, SIDEBAR_MIN } from "./pane-widths.js";
import { easePanes } from "./pane-drag.js";
import { firstChatShown, listedProjectIds, listedTabIds } from "./tab-sidebar.js";
import { moveProject, projectOrder as orderProjects, restoredFilter } from "./chat-sort.js";
import { newChatOrder, nextInOrder, recentProjects } from "./recent-projects.js";
import { loadDeferred } from "./sidebar-shelves.js";
import { goToNextChat, putAwayActiveChat, reopenSettled, settleActiveChat, type TabMenuTarget } from "./sidebar-navigation.js";
import { keysFor, shortcutLabel, tabShortcut } from "./shortcuts.js";
import {
  addChanges,
  addComputerPrompt,
  closeComputerPrompt,
  DETACHED,
  nextId,
  resolvePermission,
  settleSetup,
  settleTurn,
  setupNotice,
  startedSetup,
  type TimelineItem,
} from "./timeline.js";
import { TimelineSaves } from "./timeline-saves.js";
import {
  afterClose,
  applyEventsToTab,
  applySessionEventBatch,
  bindFirstPrompt,
  applyToTab,
  applyWorkflowBatch,
  awaitingApproval,
  blankDraft,
  canSleep,
  coldTab,
  draftAttachmentsId,
  draftTab,
  dropDuplicateDrafts,
  emptyNewChatPage,
  freshDraft,
  initialTimeline,
  formatAge,
  insertStartedChat,
  insertTab,
  placeComputerPrompts,
  placeHostedChat,
  applyThreadCard,
  renameThreadCard,
  pinProjectTabs,
  pinTab,
  shouldMountTabPane,
  regroupTabs,
  handoffBlocker,
  handoffNotice,
  enqueue,
  isBusy,
  isNewChatPage,
  isHeld,
  pickProvider,
  type AgentChoice,
  onStartPage,
  openFolderChats,
  parseEffort,
  readOnActivation,
  replaceableDraft,
  PROVIDER_LABELS,
  restoredCollapsed,
  restoreTab,
  newTabId,
  restoredWorkflowTab,
  selectionOutside,
  shortenPath,
  sleepTab,
  sortChats,
  sortProjects,
  toPersisted,
  visibleTabs,
  worktreeBlocker,
  type Prefill,
  type Tab,
} from "./state.js";
import { groupOf, projectGroups, setGroupedProjects } from "./project-groups.js";
import { familyMemberOn } from "../shared/project-families.js";
import { setThreadSource } from "./thread-mentions.js";
import { answerSiteQuestion, useSiteEvents } from "./sites.js";
import { awaitsAgent, handBack, editUnsent, handBackHeld, holdPrompt, isUnsent, letEditGo, mustHold, releaseHeld, withUnsent } from "./held-prompts.js";
import { promptTitle } from "../shared/title.js";
import { unseen } from "../shared/unseen-events.js";
import { backdropActive, capturePreset, PRESET_LIMIT, presetLook, presetName, sameAppearance, suggestPresetName } from "../shared/presets.js";
import { BUILTIN_THEMES, DEFAULT_THEME, findTheme, type ThemeInfo } from "../shared/themes.js";
import type { PetInfo, PetState } from "../shared/pets.js";
import type { RemoteControlState } from "../shared/remote.js";
import { PinnedModelsContext, togglePinned, type PinnedModels } from "./pinned-models.js";
import { ComposerPet, PetContext, petIcon, usePetEnvironment, type PetEnvironment } from "./pets.js";
import { HatchPetDialog, hatchPrompt } from "./pet-settings.js";
import { applyTheme } from "./theme.js";
import { bumpLiveUiEpoch, getLiveUiEpoch, liveUiShieldHeld, useLiveUiShieldCount } from "./live-ui-shield.js";
import { MODE_OPTIONS, modeHolds, modeLabel, parseChatMode } from "../shared/chat-modes.js";
import { createSettingsFlusher, mergeSettingsPatch, patchDelta, type SettingsPatch } from "./settings-patch.js";
import { EMPTY_LIVE_UI_STATE, validateAction, type LiveUiState, type UiAction } from "../shared/live-ui.js";
import {
  hasSidePanelWidgets,
  LiveUiBanners,
  LiveUiButtons,
  LiveUiContext,
  LiveUiFloating,
  LiveUiModal,
  LiveUiPausedChip,
  liveUiApi,
  liveUiPaletteActions,
  LiveUiWidgets,
  runSteps,
  shieldLiveUi,
  staleLiveUi,
  useLiveUiStyle,
  type LiveUiRuntime,
} from "./live-ui.js";
import { frameAllows, type LiveUiToken, type UiActionOrigin, type UiActionRunner } from "./live-ui-frame.js";

/** An opening desktop thread can replay the host's entire active turn before binding. */
const MAX_BUFFERED_SESSION_EVENTS = 5_000;
/** Events no tab claims within this long belong to a session nobody will bind. */
const BUFFER_TTL_MS = 30_000;
/** A cold chat passed over with ⌃Tab wakes only once it has been selected this long. */
const WAKE_DELAY_MS = 400;
/** How long a chat has to stay selected to count as opened. */
const OPENED_AFTER_MS = 1_000;
const NO_STASH: readonly StashedMessage[] = [];

/** What a tab's unsent message is kept under: its chat, or a new chat's page. */
function draftKey(tab: Tab): string {
  return tab.chatId ?? draftAttachmentsId(tab.id);
}

/** A draft's model list is asked of its agent again once it is this old. */
const PROBE_TTL_MS = 5 * 60_000;
/** How long a thread request waits on a chat that is already starting. */
const START_WAIT_MS = 90_000;
/** Agents are looked for again on window focus at most this often. */
const DETECT_FOCUS_MS = 30_000;
/** …and when the agent picker opens. */
const DETECT_PICKER_MS = 5_000;
/** Events that only grow a row as text streams in; a frame's worth of them renders once. */
const STREAMED = new Set<AgentEvent["type"]>(["message.delta", "reasoning.delta", "tool.output"]);
/** Past this many waiting (a hidden window gets no frames), they fold in at once. */
const MAX_STREAMED = 256;
const NO_FOLDERS: ServerFolder[] = [];
const NO_CONTEXT_ITEMS: ComposerContextItem[] = [];
const NO_HIDDEN_MODELS: readonly string[] = [];

/** The event of a step's agent, when a workflow update says nothing else. */
function workflowAgentEvent(update: WorkflowUpdate): AgentEvent | undefined {
  if (
    update.changes !== undefined ||
    update.finished !== undefined ||
    update.approval !== undefined ||
    update.note !== undefined
  ) {
    return undefined;
  }
  const event = update.event;
  if (event === null || typeof event !== "object" || (event as { type?: unknown }).type !== "agent") return undefined;
  const inner = (event as { event?: unknown }).event;
  return inner !== null && typeof inner === "object" && typeof (inner as { type?: unknown }).type === "string"
    ? (inner as AgentEvent)
    : undefined;
}

/** What the prompt says when closing tabs would stop work. */
type CloseWording = { title: string; body: string; confirmLabel: string };

/**
 * How a close is remembered for Reopen Closed Tab: what did it, when that was
 * more than closing a tab, and the project removed with the tabs. "forget"
 * is for tabs whose chats are being deleted: nothing of them can come back.
 */
type CloseRecord = { cause?: string; removedProject?: Project } | "forget";

type PendingDialog =
  | { kind: "rename-chat"; chatId: string; initial: string }
  | { kind: "rename-project"; projectId: string; initial: string };

/** One shell per chat tab and starting folder. A draft keeps it when it becomes a chat. */
function terminalKey(tab: Tab, target: DirTarget): string {
  return JSON.stringify([tab.id, runFolder(target, tab.worktree, tab.execution?.cwd)]);
}

/** Slash commands Klein runs itself; anything else typed after `/` goes to the agent. */
const BUILTINS: BuiltinCommand[] = [
  { name: "new", description: "Start a new chat" },
  { name: "clear", description: "Start over in a new chat with the same agent" },
  { name: "fork", description: "Branch this conversation into a new chat" },
  { name: "side", description: "Ask about this chat without interrupting it", argument: "[question]" },
  { name: "review", description: "Review and commit the changes" },
  { name: "run", description: "Run a command in this folder", argument: "[command]" },
  { name: "checklist", description: "Open or plan a live checklist for this chat", argument: "[goal]" },
  { name: "model", description: "Choose the agent and model", argument: "[name]" },
  { name: "mode", description: "Permission mode", argument: "<just-looking|ask-first|auto|full-access>" },
  { name: "effort", description: "Reasoning effort", argument: "<level|auto>" },
  { name: "fast", description: "Toggle Codex Fast mode (may use more credits)" },
  { name: "retry", description: "Run the last message again" },
  { name: "settings", description: "Open settings" },
];

/** The built-ins a new chat's page offers: the ones that need no conversation yet. */
const DRAFT_BUILTINS = BUILTINS.filter((command) =>
  ["new", "checklist", "model", "mode", "effort", "fast", "settings"].includes(command.name),
);


function turnId(): string {
  return crypto.randomUUID();
}

/** A draft whose start inputs changed: its last start failure no longer says anything about it. */
function withoutError({ error: _stale, ...tab }: Tab): Tab {
  return tab;
}

/** IPC failures arrive with their own words: the preload strips Electron's prefix. */
function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Where a draft goes when its server is gone: this computer's most recently opened folder. */
function latestLocalProject(projects: readonly Project[]): Project | undefined {
  return [...projects]
    .filter((entry) => entry.connectionId === undefined)
    .sort((a, b) => b.lastOpenedAt - a.lastOpenedAt)[0];
}

/** The tab a context menu is open for, without the timelines it holds. */
function menuTarget(tab: Tab | undefined) {
  if (tab === undefined) return undefined;
  const { id, projectId, connectionId, chatId, title, execution, pinned, unread, running, startedBy, workflow } = tab;
  return { id, projectId, connectionId, chatId, title, execution, pinned, unread, running, startedBy, isWorkflow: workflow !== undefined };
}

/** One tab that fails to render shows why in its own pane; the rest of the window carries on. */
const PANE_CRASH_ACTIVE = (error: Error, retry: () => void) => (
  <div className="chat" data-active="true">
    <CrashNotice error={error} title="This chat failed to render." onRetry={retry} />
  </div>
);
const PANE_CRASH_INACTIVE = (error: Error, retry: () => void) => (
  <div className="chat" data-active="false">
    <CrashNotice error={error} title="This chat failed to render." onRetry={retry} />
  </div>
);
const SIDE_PANEL_CRASH = (error: Error, retry: () => void) => (
  <aside className="side-panel" aria-label="Side panel">
    <CrashNotice error={error} title="The side panel failed to render." onRetry={retry} />
  </aside>
);

export function App() {
  const [homeDir, setHomeDir] = useState("");
  const [defaultEditor, setDefaultEditor] = useState<string | undefined>(undefined);
  const [editors, setEditors] = useState<readonly string[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [chats, setChats] = useState<ChatSummary[]>([]);
  /** Kept workflow runs, newest first, for the palette. */
  const [workflowRuns, setWorkflowRuns] = useState<WorkflowRunSummary[]>([]);
  /** A run just opened from the palette: its tab focuses what it offers next once it shows. */
  const [focusRun, setFocusRun] = useState<string | undefined>(undefined);
  const [connections, setConnections] = useState<ConnectionInfo[]>([]);
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | undefined>(undefined);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  /** Chats showing the ones they started in the list. Each window starts with all of them folded. */
  const [openThreads, setOpenThreads] = useState<ReadonlySet<string>>(new Set());
  const [providers, setProviders] = useState<Record<string, ProviderStatus[] | null>>({});
  const [draftModels, setDraftModels] = useState<Record<string, ProviderModels>>({});
  /** Why asking an agent for its models failed, by connection and agent. */
  const [draftModelErrors, setDraftModelErrors] = useState<Record<string, string>>({});
  /** Bumped to ask a new chat's agent for its models again. */
  const [probeNonce, setProbeNonce] = useState(0);
  /** Agents whose "not signed in" note was dismissed this session, by connection. */
  const [signInDismissed, setSignInDismissed] = useState<Record<string, ReadonlySet<ProviderId>>>({});
  /** Model probes in flight, by `connection:provider`. */
  const [probing, setProbing] = useState<Readonly<Record<string, number>>>({});
  const [paletteOpen, setPaletteOpen] = useState(false);
  /** Which computer's workspace is on screen: "local" for this computer, or a remote connection id. */
  const [workspaceScope, setWorkspaceScope] = useState<string>(LOCAL_CONNECTION_ID);
  const workspaceScopeRef = useRef<string>(LOCAL_CONNECTION_ID);
  workspaceScopeRef.current = workspaceScope;
  /** Live-synced remote workspace snapshots (projects + sessions), keyed by connectionId. */
  const [remoteWorkspaces, setRemoteWorkspaces] = useState<Record<string, RemoteWorkspaceSnapshot>>({});
  /** Maps `${connectionId}:${remoteSessionId}` -> local adopted chatId. */
  const [remoteChatMap, setRemoteChatMap] = useState<Record<string, string>>({});
  /** Remembers the last selected tab per computer scope so switching back restores your place. */
  const lastTabByScopeRef = useRef<Record<string, string | undefined>>({});
  /** The remote connection whose folders the browser is showing. */
  const [browsing, setBrowsing] = useState<string | null>(null);
  /** Folders each server offers for new chats (its projects or recent folders), by connection. */
  const [serverFolders, setServerFolders] = useState<Record<string, ServerFolder[]>>({});
  const [mobileOpen, setMobileOpen] = useState<null | "start" | "revoke">(null);
  const [mobileStatus, setMobileStatus] = useState<MobileStatus>({ running: false });
  const [nightly, setNightly] = useState(false);
  const [update, setUpdate] = useState<UpdateReady | null>(null);
  /** Why the workspace isn't reaching the disk, while it isn't. */
  const [storeError, setStoreError] = useState<string | null>(null);
  // An editor or terminal that failed to open: said briefly by the toolbar,
  // never written into a chat's history.
  /** The chip in the bar that reports how something went: a launch that failed, or "Install the CLI". */
  const [launchError, setLaunchError] = useState<{ text: string; at: number; tone?: "done" | "warning" | "info" } | null>(null);
  const [chatsHidden, setChatsHidden] = useState(false);
  /** Dragged pane widths; undefined keeps the stylesheet's default. */
  const [sidebarWidth, setSidebarWidth] = useState<number | undefined>(undefined);
  const [sidePanelWidth, setSidePanelWidth] = useState<number | undefined>(undefined);
  // The Document tab's own width: PDFs want about half the window, Changes and Run don't.
  const [documentPanelWidth, setDocumentPanelWidth] = useState<number | undefined>(undefined);
  /** How the sidebar sorts and filters chats. */
  const [chatFilter, setChatFilter] = useState(DEFAULT_CHAT_FILTER);
  /** Projects as the user dragged them; any it doesn't name yet follow (see orderProjects). */
  const [savedProjectOrder, setSavedProjectOrder] = useState<readonly string[] | undefined>(undefined);
  /** Set a frame after the saved layout lands, so restoring it doesn't animate. */
  const [settled, setSettled] = useState(false);
  // A narrow window can't fit the chats list, a chat and the side panel at
  // once: while the panel is open there, the list steps aside.
  const narrow = useMediaQuery("(max-width: 1100px)");
  /** Too narrow for the panel beside the chat: it lies over it as a sheet. */
  const sheetPanel = useMediaQuery("(max-width: 900px)");
  const windowWidth = useWindowWidth();
  // A temporary list over the chat must never overwrite the saved desktop layout.
  const compact = windowWidth < SIDEBAR_MIN + CHAT_MIN;
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [tabMenu, setTabMenu] = useState<TabMenuTarget | null>(null);
  const [projectMenu, setProjectMenu] = useState<{ projectId: string; x: number; y: number } | null>(
    null,
  );
  const [dialog, setDialog] = useState<PendingDialog | null>(null);
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  /** Klein Live UI: custom styles and the buttons, dialogs, banners and widgets added to the chrome. */
  const [liveUi, setLiveUi] = useState<LiveUiState>(EMPTY_LIVE_UI_STATE);
  const liveUiRef = useRef<LiveUiState>(liveUi);
  liveUiRef.current = liveUi;
  /** Takes a state from main unless a newer one already arrived (IPC replies and broadcasts can cross). */
  /** Whether the latest state from main is paused, as soon as it arrives (before any render). */
  const liveUiSuspendedRef = useRef(false);
  const applyLiveUi = useCallback((next: LiveUiState) => {
    if (staleLiveUi(liveUiRef.current, next)) return;
    // A pause moves the epoch on now, so a resume batched into the same render can't hide it.
    if (next.suspended) bumpLiveUiEpoch();
    liveUiSuspendedRef.current = next.suspended;
    liveUiRef.current = next;
    setLiveUi(next);
  }, []);
  const [themes, setThemes] = useState<readonly ThemeInfo[]>(BUILTIN_THEMES);
  const [pets, setPets] = useState<readonly PetInfo[]>([]);
  const [hatchOpen, setHatchOpen] = useState(false);
  const prefersDark = useMediaQuery("(prefers-color-scheme: dark)");
  /** Nothing paints until the workspace has loaded, so the defaults never flash. */
  const [booted, setBooted] = useState(false);
  const [bootError, setBootError] = useState<string | null>(null);
  const [bootAttempt, setBootAttempt] = useState(0);
  const [defaultTerminal, setDefaultTerminal] = useState<string | undefined>(undefined);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // Machine shortcuts can point at a particular chat, job or isolated copy.
  // A direct visit through Settings uses the current tab instead.
  const [settingsTarget, setSettingsSection] = useState<SettingsSection | { machine: MachineLocation; request: number }>("general");
  const settingsSection = typeof settingsTarget === "string" ? settingsTarget : "machines";
  const machineRequest = useRef(0);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [backgroundsOpen, setBackgroundsOpen] = useState(false);
  /** Naming a new preset, or renaming one by id. */
  const [presetDialog, setPresetDialog] = useState<null | { kind: "save" } | { kind: "rename"; id: string }>(null);
  /** The project whose settings are open. */
  const [projectSettingsId, setProjectSettingsId] = useState<string | null>(null);
  /** The setup notice the project settings were opened from: once they're saved, its worktree runs the setup. */
  const [settingsNotice, setSettingsNotice] = useState<{ tabId: string; noticeId: string } | null>(null);
  /** Unused worktrees, opened from the palette. */
  const [worktreesOpen, setWorktreesOpen] = useState(false);
  /** The import dialog, and the folder it was opened for (a new chat's project). */
  const [importing, setImporting] = useState<{ folder?: string } | null>(null);
  /** The first-run welcome is up: a fresh workspace that never finished it, or asked for from ⌘K. */
  const [onboarding, setOnboarding] = useState<boolean | "account">(false);
  // Each chat tab's side panel: its tabs, the one in front, the one stacked under it (panel-surfaces.ts).
  const panels = usePanels();
  const updatePanel = panels.update;
  const activePanel = panels.get(activeTabId);
  const sidePanel: SidePanelTab | null = frontKind(activePanel);
  const panelInline = sidePanel !== null && !sheetPanel && !activePanel.maximized;
  const crowded = narrow && panelInline;
  const chatsShown = compact ? sidebarOpen : !chatsHidden && !crowded;
  useEffect(() => setSidebarOpen(false), [compact, activeTabId, sidePanel]);

  /** A change to the panel of the chat in front (or of `tabId`). */
  const panelAction = useCallback(
    (action: PanelAction, tabId?: string) => updatePanel(tabId ?? activeRef.current, (state) => reducePanel(state, action)),
    [updatePanel],
  );
  /**
   * Show the panel on a tab of that kind (adding it if it isn't open), or
   * shut it with null; a function gets what's in front now, for toggles.
   */
  const setSidePanel = useCallback(
    (next: SidePanelTab | null | ((current: SidePanelTab | null) => SidePanelTab | null)) =>
      updatePanel(activeRef.current, (state) => {
        const current = frontKind(state);
        const value = typeof next === "function" ? next(current) : next;
        if (value === null) return reducePanel(state, { type: "set-open", open: false });
        if (value === current) return state;
        if (value === "launcher" || value === "file") return reducePanel(state, { type: "set-open", open: true });
        if (value === "browser") return reducePanel(state, { type: "open-browser", reuse: true });
        return reducePanel(state, { type: "show", kind: value });
      }),
    [updatePanel],
  );
  const prunePanels = panels.prune;
  // Single incremental summary over `tabs`: avoids O(tabs) string/array rebuilds on every streamed token.
  const derivedTabsRef = useRef<TabsDerived | undefined>(undefined);
  const derivedTabs = deriveTabsSnapshot(derivedTabsRef.current, tabs);
  derivedTabsRef.current = derivedTabs;
  const tabIdsKey = derivedTabs.tabIdsKey;
  // A closed chat tab's panel goes with it (once the saved tabs are back, so none are lost on the way).
  useEffect(() => {
    if (booted) prunePanels(tabIdsKey === "" ? [] : tabIdsKey.split("\n"));
  }, [booted, tabIdsKey, prunePanels]);
  const [sideRefresh, setSideRefresh] = useState(0);
  /** Live interactive checklists keyed by chat id (or `draft:<tabId>` before a draft starts). */
  const [checklists, setChecklists] = useState<Record<string, ChatChecklist>>({});
  const checklistsRef = useRef(checklists);
  checklistsRef.current = checklists;
  /** A command `/run <command>` handed the Run panel, until the panel takes it. */
  const [runSeed, setRunSeed] = useState<RunSeed | undefined>(undefined);
  /** The active tab's folder's git state, with the target it was read for so it's never shown for another. */
  const [git, setGit] = useState<{ key: string; status: GitStatus } | null>(null);
  const gitRef = useRef(git);
  gitRef.current = git;
  const [confirm, setConfirm] = useState<{
    title: string;
    body: string;
    list?: readonly string[];
    confirmLabel: string;
    danger?: boolean;
    cancelDefault?: boolean;
    /** A notice with one button, not a question. */
    acknowledge?: boolean;
    run: () => void;
  } | null>(null);
  const tabsRef = useRef<Tab[]>([]);
  tabsRef.current = tabs;
  const chatsRef = useRef<ChatSummary[]>([]);
  chatsRef.current = chats;
  const projectsRef = useRef<Project[]>([]);
  projectsRef.current = projects;
  /** What's typed on each new chat's page, which unmounts while another tab shows; a ref, so typing doesn't re-render the app. */
  const draftTexts = useRef(new Map<string, string>());
  /** Stashes from before a restart, by tab, for the tab's first render. */
  const restoredStashes = useRef(new Map<string, readonly StashedMessage[]>());
  /** The unsent messages main holds, as last sent to it, by draft key. */
  const savedDrafts = useRef(new Map<string, string>());
  const draftsReady = useRef(false);
  const activeRef = useRef<string | undefined>(undefined);
  activeRef.current = activeTabId;
  const collapsedRef = useRef<ReadonlySet<string>>(collapsed);
  collapsedRef.current = collapsed;
  const openThreadsRef = useRef(openThreads);
  openThreadsRef.current = openThreads;
  const settingsRef = useRef<Settings>(settings);
  settingsRef.current = settings;
  /**
   * What patchSettings and changeBackdrop changed, on its way to main: only
   * the changed fields, one save at a time. Main merges each into its latest
   * settings, so a change an agent made meanwhile isn't written over.
   */
  const [settingsFlusher] = useState(() =>
    createSettingsFlusher({
      send: (patch) => window.klein.patchSettings(patch as Partial<Settings>),
      onSaved: (saved) => {
        const next = mergeSettingsPatch(saved, settingsFlusher.unsaved());
        settingsRef.current = next;
        setSettings(next);
      },
    }),
  );

  // Live UI arrives with the bootstrap, then follows main: an agent's klein-ui
  // tools, Settings, and the frames all change it there. Settings an agent
  // changes (set_appearance) come back the same way.
  useEffect(() => {
    const offUi = liveUiApi()?.onChange(applyLiveUi);
    const offSettings = window.klein.onSettingsChanged?.((incoming) => {
      // Changes the user made here and Klein hasn't saved yet stay on top.
      const next = mergeSettingsPatch(incoming, settingsFlusher.unsaved());
      settingsRef.current = next;
      setSettings(next);
    });
    return () => {
      offUi?.();
      offSettings?.();
    };
  }, [applyLiveUi, settingsFlusher]);
  const [computer, setComputer] = useState<ComputerState>({ paused: false, chats: [] });
  /** Devices that have a screen open through this computer. */
  const [remote, setRemote] = useState<RemoteControlState>();
  const computerRef = useRef(computer);
  computerRef.current = computer;
  /** Why a chat's live view gets no frames (a special workspace is open on the user's screen and the desktop could not get out of its way). */
  const [computerStalled, setComputerStalled] = useState<Record<string, string>>({});
  /** The Omarchy theme's accent: the agent's cursor and highlights are drawn in it. */
  const [computerAccent, setComputerAccent] = useState<string | undefined>(undefined);
  /**
   * Klein Computer cards still waiting for an answer, by id. A tab that
   * (re)starts rebuilds its timeline, and a reloaded renderer starts empty:
   * both put these back, or the tool call waiting on one would hang unseen.
   */
  const computerPrompts = useRef(new Map<string, ComputerPrompt>());
  /** Servers whose Reconnect is in progress, for the dialog's spinner. */
  const [reconnecting, setReconnecting] = useState<ReadonlySet<string>>(new Set());
  /** Saves the open chats' timelines. The fixture's chats aren't in the store. */
  const [timelineSaves] = useState(() => new TimelineSaves(
    () => (fixture.current ? [] : tabsRef.current),
    {
      change: (chatId, change) => window.klein.changeTimeline(chatId, change),
      whole: (chatId, items) => window.klein.saveTimeline(chatId, items),
    },
  ));
  /** The next round of workflow view saves, while one is waiting. */
  const workflowSaveTimer = useRef<number | undefined>(undefined);
  /** The layout as last saved, serialized. */
  const savedLayout = useRef<string | undefined>(undefined);
  const savedWorkflows = useRef(new Map<string, WorkflowState | string>());
  const flushSessions = useRef<() => void>(() => {});
  const flushSession = useRef<(sessionId: string) => void>(() => {});
  const flushRuns = useRef<() => void>(() => {});
  const reconnectChats = useRef(new Set<string>());
  const buffered = useRef(new Map<string, EventEnvelope[]>());
  /** Recently closed tabs, one batch per close, newest last, for Reopen Closed Tab and the palette. */
  const [closed, setClosed] = useState<ClosedBatch[]>([]);
  const closedRef = useRef<ClosedBatch[]>([]);
  /** How to read each open chat's pane (its draft, its scroll) as it closes. */
  const paneSnapshots = useRef(new Map<string, () => PaneSnapshot>());
  /** Tabs whose pane has been mounted at least once; unvisited cold tabs mount lazily on selection. */
  const mountedTabs = useRef(new Set<string>());
  /** Projects being removed, until main has them aside: reopening one waits for that first. */
  const removals = useRef(new Map<string, Promise<void>>());
  /** Runs stopped by closing their tab: what they report while winding down is already shown. */
  const stoppedRuns = useRef(new Set<string>());
  /**
   * Updates for runs main is resuming, held until it says which go is the
   * new one: the go before may still be winding down, and its end isn't the
   * resumed run's.
   */
  const resumingRuns = useRef(new Map<string, WorkflowUpdate[]>());
  const detected = useRef(new Set<string>());
  /** When each connection's agents were last looked for, and the latest look's number. */
  const detectedAt = useRef(new Map<string, number>());
  const detectRun = useRef(new Map<string, number>());
  const providersRef = useRef(providers);
  providersRef.current = providers;
  const connectionsRef = useRef(connections);
  connectionsRef.current = connections;
  /** When each `connection:provider` model list was last asked of the agent. */
  const probedAt = useRef(new Map<string, number>());
  /** A cold chat waiting to see whether it stays selected before it wakes. */
  const wakeTimer = useRef<number | undefined>(undefined);
  /** `DEMO_FIXTURE=1` renders a synthetic workspace; it must not persist over a real one. */
  const fixture = useRef(false);

  const remoteConnections = useMemo(
    () => connections.filter((entry) => entry.kind === "remote"),
    [connections],
  );
  const activeScopeConnection = useMemo(
    () =>
      workspaceScope === LOCAL_CONNECTION_ID
        ? undefined
        : connections.find((entry) => entry.id === workspaceScope && entry.kind === "remote"),
    [connections, workspaceScope],
  );
  const isRemoteWorkspace = activeScopeConnection !== undefined;
  const remoteView = useMemo(
    () =>
      isRemoteWorkspace
        ? buildRemoteWorkspaceView({
            connectionId: workspaceScope,
            workspace: remoteWorkspaces[workspaceScope],
            realProjects: projects,
            realChats: chats,
            realTabs: tabsRef.current,
            remoteChatMap,
          })
        : null,
    [chats, isRemoteWorkspace, projects, remoteChatMap, remoteWorkspaces, tabs, workspaceScope],
  );
  // Before anything below groups tabs: a folder on several machines is one group.
  setGroupedProjects(remoteView !== null ? remoteView.projects : projects);

  const rawActiveTab = tabs.find((tab) => tab.id === activeTabId);
  const activeTab = isRemoteWorkspace && rawActiveTab?.connectionId !== workspaceScope ? undefined : rawActiveTab;
  const scopedProjects = remoteView !== null ? remoteView.projects : projects;
  const scopedChats = remoteView !== null ? remoteView.chats : chats;

  // Everything memoized below keeps the scope of the render that made it, and
  // through it the memoized values of older renders, back to the first. A tab
  // in that scope would keep its whole timeline long after its chat closed. So
  // a function in here never closes over `tabs`, `activeTab` or `remoteView`:
  // it takes the fields it needs, or reads the refs (closed-chats.test.tsx).
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const remoteViewRef = useRef(remoteView);
  remoteViewRef.current = remoteView;
  const tabCount = tabs.length;
  const activeTabChatId = activeTab?.chatId;
  const activeTabProjectId = activeTab?.projectId;
  const activeTabConnectionId = activeTab?.connectionId;
  const remoteSessionByTabId = remoteView?.sessionByTabId;
  const remoteSessionByChatId = remoteView?.sessionByChatId;
  const remotePathByProjectId = remoteView?.pathByProjectId;
  const activeProject = scopedProjects.find((project) => project.id === activeTabProjectId);
  const activeConnection = connections.find((entry) => entry.id === activeTabConnectionId);

  /** Structural tab edits go through here so the ref never lags behind a click. */
  const commitTabs = useCallback((next: Tab[]) => {
    tabsRef.current = next;
    setTabs(next);
  }, []);

  // A reload can ask for the tab snapshot between delivery and React's
  // next commit. Once a batch leaves the IPC buffer, the snapshot must
  // already include it. Rebase if another edit was queued in React first.
  const foldTabEvents = useCallback((fold: (current: Tab[]) => Tab[]) => {
    const before = tabsRef.current;
    const next = fold(before);
    tabsRef.current = next;
    setTabs((current) => current === before ? next : fold(current));
  }, []);

  // A folder just found on a second machine joins its group: their tabs
  // become one run, as a group's always are.
  useEffect(() => {
    const next = regroupTabs(tabsRef.current);
    if (next !== tabsRef.current) commitTabs(next);
  }, [commitTabs, projects]);

  /** The groups pinned projects head (see project-groups.ts). */
  const pinnedProjectIds = useCallback(
    () => new Set(projectsRef.current.filter((project) => project.pinned === true).map((project) => groupOf(project.id))),
    [],
  );

  /** The closed stack, likewise kept in step with its ref. */
  const commitClosed = useCallback((next: ClosedBatch[]) => {
    closedRef.current = next;
    setClosed(next);
  }, []);

  /**
   * Closed tabs that can't come back any more: a workflow's saved run, kept
   * for reopening its tab, goes now, unless a tab shows it again.
   */
  const discardClosed = useCallback((batches: readonly ClosedBatch[]) => {
    for (const entry of batches.flatMap((batch) => batch.tabs)) {
      const runId = entry.workflow?.runId;
      if (runId === undefined || tabsRef.current.some((tab) => tab.workflow?.runId === runId)) continue;
      stoppedRuns.current.delete(runId);
      void window.klein.forgetWorkflow(runId);
    }
  }, []);

  const registerPane = useCallback((tabId: string, read: (() => PaneSnapshot) | undefined) => {
    if (read !== undefined) paneSnapshots.current.set(tabId, read);
    else paneSnapshots.current.delete(tabId);
  }, []);

  const updateTab = useCallback((tabId: string, update: (tab: Tab) => Tab) => {
    // Words a chat out of sight still holds come before whatever this adds.
    const sessionId = tabsRef.current.find((tab) => tab.id === tabId)?.sessionId;
    if (sessionId !== undefined) flushSession.current(sessionId);
    setTabs((current) => current.map((tab) => (tab.id === tabId ? update(tab) : tab)));
  }, []);

  /** As `updateTab`, for a change that what runs next must already see. `update` runs twice, so it must be pure. */
  const amendTab = useCallback((tabId: string, update: (tab: Tab) => Tab) => {
    updateTab(tabId, update);
    tabsRef.current = tabsRef.current.map((tab) => (tab.id === tabId ? update(tab) : tab));
  }, [updateTab]);

  /** Worktree setup commands a chat's notice is waiting on, by run id: the tab it is in. */
  const setupRuns = useRef(new Map<string, string>());
  /** Runs that ended before anything waited on them: a quick setup can finish before its chat binds. */
  const endedRuns = useRef(new Map<string, RunEnd>());

  const settleSetupRun = useCallback(
    (runId: string, end: RunEnd) => {
      const tabId = setupRuns.current.get(runId);
      if (tabId === undefined) return;
      setupRuns.current.delete(runId);
      updateTab(tabId, (tab) => ({ ...tab, items: settleSetup(tab.items, runId, end) }));
    },
    [updateTab],
  );

  /** A chat's setup notice asked for the project settings: they open, tied to that notice. */
  const projectSettingsFromChat = useCallback((projectId: string, notice?: { tabId: string; noticeId: string }) => {
    setProjectSettingsId(projectId);
    setSettingsNotice(notice ?? null);
  }, []);

  /** A new worktree chat's setup command: its notice settles once the command ends. */
  const watchSetup = useCallback(
    (tabId: string, runId: string) => {
      setupRuns.current.set(runId, tabId);
      const end = endedRuns.current.get(runId);
      if (end === undefined) return;
      endedRuns.current.delete(runId);
      settleSetupRun(runId, end);
    },
    [settleSetupRun],
  );

  /**
   * The project settings a setup notice opened were saved: the chat's
   * worktree runs the setup as it now stands (the repository's command,
   * just allowed), and the notice follows it. Nothing to run leaves it be.
   */
  const runSetupFromNotice = useCallback(
    async ({ tabId, noticeId }: { tabId: string; noticeId: string }) => {
      const chatId = tabsRef.current.find((tab) => tab.id === tabId)?.chatId;
      if (chatId === undefined) return;
      try {
        const started = await window.klein.runWorktreeSetup(chatId);
        if (started.command === undefined) return;
        updateTab(tabId, (tab) => ({ ...tab, items: startedSetup(tab.items, noticeId, started) }));
        if (started.runId !== undefined) watchSetup(tabId, started.runId);
      } catch (error) {
        updateTab(tabId, (tab) => ({ ...tab, items: [...tab.items, notice(error, "warning")] }));
      }
    },
    [updateTab, watchSetup],
  );

  useEffect(() => {
    const offOutput = window.klein.onRunOutput(({ runId, chunk: _chunk, ...rest }) => {
      if (rest.exitCode === undefined) return;
      const end: RunEnd = { ...rest, exitCode: rest.exitCode };
      if (setupRuns.current.has(runId)) {
        settleSetupRun(runId, end);
        return;
      }
      endedRuns.current.set(runId, end);
      // Only the newest few matter: a setup is watched moments after it starts.
      for (const key of endedRuns.current.keys()) {
        if (endedRuns.current.size <= 32) break;
        endedRuns.current.delete(key);
      }
    });
    // Klein started a command itself: what shows runs (the toolbar, the Run panel) looks again.
    const offStarted = window.klein.onRunStarted(() => window.dispatchEvent(new Event("klein:run-started")));
    return () => {
      offOutput();
      offStarted();
    };
  }, [settleSetupRun]);

  const refreshChats = useCallback(() => {
    // The fixture's chats aren't in the store; reading it would swap in the real ones.
    if (fixture.current) return;
    void window.klein.listChats().then(setChats);
  }, []);

  const refreshRuns = useCallback(() => {
    if (fixture.current) return;
    void window.klein.listWorkflowRuns().then(setWorkflowRuns, () => undefined);
  }, []);

  /** Save a chat's timeline, so reopening it shows its tool calls and diffs, unless this one already was. */
  const saveTimeline = useCallback(
    (tab: Tab): Promise<void> | undefined => (fixture.current ? undefined : timelineSaves.save(tab)),
    [timelineSaves],
  );

  /** Say what deleting chats left on disk (a worktree with work in it, an unmerged branch), if anything. */
  const showKept = useCallback((notes: string[]) => {
    if (notes.length === 0) return;
    setConfirm({
      title: "Some work was kept",
      body: notes.join("\n"),
      confirmLabel: "OK",
      acknowledge: true,
      run: () => undefined,
    });
  }, []);

  // ---- bootstrap -------------------------------------------------------------

  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    if (query.has("fixture")) {
      fixture.current = true;
      const colorTheme = query.get("theme");
      if (colorTheme) setSettings((current) => ({ ...current, colorTheme }));
      // A pet from the pets folders on the fixture's composers and in its chat list.
      const petId = query.get("pet");
      if (petId) {
        void window.klein.listPets().then((list) => {
          setPets(list);
          setSettings((current) => ({ ...current, pet: { ...current.pet, id: petId, chatList: true } }));
        });
      }
      loadFixture(setProjects, setChats, setConnections, commitTabs, setActiveTabId, setHomeDir);
      setBooted(true);
      // `DEMO_PANEL=launcher` or `DEMO_PANEL=review,browser:https://example.com,run^files` (^ stacks one):
      // the side panel as screenshots want it.
      const demoPanel = query.get("panel");
      if (demoPanel) {
        // Once the fixture's tab is the active one.
        window.setTimeout(() => {
          const [list = "", stack] = demoPanel.split("^");
          const actions: PanelAction[] = [{ type: "set-open", open: true }];
          for (const entry of list.split(",").filter(Boolean)) {
            if (entry === "launcher") continue;
            if (entry.startsWith("browser")) actions.push({ type: "open-browser", url: entry.slice("browser:".length) || "about:blank" });
            else if (entry.startsWith("file:")) actions.push({ type: "open-file", path: entry.slice(5), keep: true });
            else if (isSingletonKind(entry)) actions.push({ type: "show", kind: entry });
          }
          if (stack !== undefined && isSingletonKind(stack)) actions.push({ type: "show", kind: stack });
          const first = actions.find((action) => action.type === "show" || action.type === "open-browser" || action.type === "open-file");
          if (stack !== undefined) actions.push({ type: "stack", id: stack });
          if (first !== undefined && first.type === "show") actions.push({ type: "activate", id: first.kind });
          for (const action of actions) panelAction(action);
        }, 300);
      }
      return;
    }
    setBootError(null);
    void window.klein.bootstrap().then((info) => {
      setHomeDir(info.homeDir);
      setProjects(info.projects);
      setChats(info.chats);
      refreshRuns();
      setConnections(info.connections);
      setMobileStatus(info.mobile);
      setNightly(info.nightly === true);
      setUpdate(info.update);
      setStoreError(info.storeError ?? null);
      setDefaultTerminal(info.defaultTerminal);
      setSettings(info.settings);
      // Only a workspace with nothing in it yet is welcomed: people updating Klein already know it.
      // One project is allowed: the folder Klein was opened in (`klein .`) is added before anything else.
      setOnboarding(!info.settings.onboarded && info.projects.length <= 1 && info.chats.length === 0);
      setThemes(info.themes);
      setPets(info.pets);
      applyLiveUi(info.liveUi ?? EMPTY_LIVE_UI_STATE);
      setChecklists(info.checklists ?? {});
      setComputer(info.computer);
      setRemote(info.remote);
      setComputerAccent(info.computerAccent);
      for (const prompt of info.computerPrompts) computerPrompts.current.set(prompt.id, prompt);
      setDefaultEditor(info.defaultEditor);
      setEditors(info.editors ?? []);
      document.body.dataset["platform"] = info.platform;
      // Projects removed before a reload are still set aside in main, and still come back.
      const aside = (info.removedProjects ?? []).filter(({ project }) =>
        !closedRef.current.some((batch) => batch.removedProject?.id === project.id));
      if (aside.length > 0) {
        commitClosed([...aside.map(({ project, removedAt }) => removedBatch(project, removedAt)), ...closedRef.current]);
      }
      showKept(info.kept ?? []);

      const byId = new Map(info.chats.map((chat) => [chat.id, chat]));
      const known = new Set([NO_PROJECT, ...info.projects.map((project) => project.id)]);
      const pinnedProjects = new Set(info.projects.filter((project) => project.pinned === true).map((project) => project.id));
      const warm = new Map(info.warmTabs?.map((tab) => [tab.id, tab]));
      reconnectChats.current = new Set(info.liveChats);
      const restored = dropDuplicateDrafts(
        info.layout.tabs
          // A tab whose project was removed elsewhere has nowhere to run.
          .filter((persisted) => known.has(persisted.projectId))
          .flatMap((persisted) => {
            const previous = warm.get(persisted.id);
            if (previous && previous.chatId === persisted.chatId && previous.projectId === persisted.projectId) {
              if (previous.reopened?.draft) draftTexts.current.set(previous.id, previous.reopened.draft);
              // A handoff or a wake started in the old window has no caller here to
              // finish binding it. Reconnect to the session the workspace kept.
              if (previous.status === "starting" && previous.chatId !== undefined) {
                const { handoff: _pending, sessionId: _oldSession, ...rest } = previous;
                return [{ ...rest, status: "cold" as const }];
              }
              return [previous];
            }
            if (persisted.workflowRunId === undefined) {
              const cold = coldTab(persisted, persisted.chatId !== undefined ? byId.get(persisted.chatId) : undefined);
              const kept = info.drafts?.[draftKey(cold)];
              if (kept === undefined) return [cold];
              if (cold.status !== "draft") return [{ ...cold, reopened: { draft: kept.draft, context: kept.context } }];
              draftTexts.current.set(cold.id, kept.draft);
              return [{ ...cold, typed: true, draftContext: kept.context }];
            }
            const tab = restoredWorkflowTab(persisted, info.workflowRuns[persisted.workflowRunId]);
            return tab !== undefined ? [tab] : [];
          }),
      );
      // Folders named on the command line (`klein .`) each open in a chat, the
      // way they do when Klein is running.
      const launched = (info.openProjectIds ?? []).filter((id) => known.has(id));
      const restoredOrDraft = restored.length > 0 ? restored : [freshDraft(info.projects, launched[0])];
      const front = restoredOrDraft.find((tab) => tab.id === info.layout.activeTabId) ?? restoredOrDraft[0];
      const launch = openFolderChats(
        restoredOrDraft,
        front?.id,
        launched.map((projectId) => ({ projectId, connectionId: LOCAL_CONNECTION_ID })),
        info.settings.defaultEffort,
        pinnedProjects,
      );
      // A new chat starts on the default effort, so its picker shows what its first turn sends.
      // Cards still waiting from before a reload go back into their chats' tabs.
      let opening = placeComputerPrompts(
        launch.tabs.map((tab) => (tab.status === "draft" && !warm.has(tab.id) ? { ...tab, effort: info.settings.defaultEffort } : tab)),
        info.computerPrompts,
        info.chats,
        launch.activeId ?? front?.id,
        pinnedProjects,
      );
      // Live chats can arrive while the window is detached or reloading.
      for (const chatId of reconnectChats.current) {
        const chat = byId.get(chatId);
        if (chat && chat.connectionId === LOCAL_CONNECTION_ID && known.has(chat.projectId)) {
          opening = placeHostedChat(opening, chat, pinnedProjects);
        }
      }
      for (const tab of opening) {
        const kept = info.drafts?.[draftKey(tab)];
        if (kept !== undefined && kept.stash.length > 0) restoredStashes.current.set(tab.id, kept.stash);
      }
      savedDrafts.current = new Map(Object.entries(info.drafts ?? {}).map(([key, draft]) => [key, JSON.stringify(draft)]));
      mountedTabs.current.clear();
      commitTabs(opening);
      // A dropped duplicate draft hands selection to the draft kept in its place,
      // and a folder named on the command line opens in front.
      const saved = info.layout.tabs.find((tab) => tab.id === info.layout.activeTabId);
      const active =
        (launched.length > 0 ? launch.activeId : undefined)
        ?? opening.find((tab) => tab.id === info.layout.activeTabId)?.id
        ?? (saved !== undefined ? blankDraft(opening, saved.projectId, saved.connectionId)?.id : undefined)
        ?? opening[0]?.id;
      setActiveTabId(active);
      setChatsHidden(info.layout.chatsHidden ?? false);
      setChatFilter(restoredFilter(info.layout.chatFilter));
      setSavedProjectOrder(
        Array.isArray(info.layout.projectOrder)
          ? info.layout.projectOrder.filter((id): id is string => typeof id === "string")
          : undefined,
      );
      // The active tab's group stays open, whatever was saved.
      const shut = restoredCollapsed(
        info.layout.collapsed,
        known,
        opening.find((tab) => tab.id === active)?.projectId,
      );
      collapsedRef.current = shut;
      setCollapsed(shut);
      const starter = opening.find((tab) => tab.id === active)?.startedBy;
      if (starter !== undefined) setOpenThreads(new Set([starter]));
      setSidebarWidth(restoredWidth(info.layout.sidebarWidth, SIDEBAR_MIN, SIDEBAR_MAX));
      // The stylesheet keeps it clear of the chat as the window changes; this
      // keeps a width dragged on a bigger screen from being the one saved.
      setSidePanelWidth(restoredWidth(info.layout.sidePanelWidth, SIDE_PANEL_MIN, window.innerWidth - CHAT_MIN));
      setDocumentPanelWidth(restoredWidth(info.layout.documentPanelWidth, SIDE_PANEL_MIN, window.innerWidth - CHAT_MIN));
      setBooted(true);
    }).catch((error: unknown) => setBootError(describeError(error)));
  }, [bootAttempt, commitClosed, commitTabs, showKept]);

  useEffect(() => window.klein.onKept(showKept), [showKept]);

  // ---- events ----------------------------------------------------------------

  useEffect(() => {
    // O(1) sessionId -> tabId lookup cached by tabsRef array identity so
    // incoming event bursts don't scan all open tabs linearly per event. Held
    // weakly: the last event before a quiet spell must not keep the chats that
    // were open then.
    const sessionTabIds = new WeakMap<readonly Tab[], Map<string, string>>();
    const lookupTabId = (sessionId: string): string | undefined => {
      const current = tabsRef.current;
      let tabIds = sessionTabIds.get(current);
      if (tabIds === undefined) {
        tabIds = new Map();
        for (const tab of current) if (tab.sessionId !== undefined) tabIds.set(tab.sessionId, tab.id);
        sessionTabIds.set(current, tabIds);
      }
      return tabIds.get(sessionId);
    };

    const scheduler = createSessionStreamScheduler({
      isStreamed: (type) => STREAMED.has(type),
      maxQueued: MAX_STREAMED,
      lookupTabId,
      getActiveTabId: () => activeRef.current,
      onUnknown: (envelope) => {
        // start() has not resolved yet; hold the events for its tab. A
        // session closed or abandoned meanwhile never gets one, so its
        // events don't wait forever.
        const held = buffered.current.get(envelope.sessionId);
        if (held === undefined) {
          buffered.current.set(envelope.sessionId, [envelope]);
          const expire = () => {
            // A slow start may still claim them.
            if (tabsRef.current.some((tab) => tab.status === "starting")) {
              window.setTimeout(expire, BUFFER_TTL_MS);
            } else {
              buffered.current.delete(envelope.sessionId);
            }
          };
          window.setTimeout(expire, BUFFER_TTL_MS);
          return;
        }
        held.push(envelope);
        if (held.length > MAX_BUFFERED_SESSION_EVENTS) held.shift();
      },
      onFold: (events) => {
        const active = activeRef.current;
        foldTabEvents((current) => applySessionEventBatch(current, events, active));
      },
      onImmediateEffects: (refresh, toNotify) => {
        // The store titles and re-sorts a chat as its turns land; the chats
        // list is only worth re-reading once the turn is over, however it
        // ended (a new chat is listed once its first prompt has landed).
        if (refresh) {
          refreshChats();
          setSideRefresh((value) => value + 1);
        }
        for (const { sessionId, event } of toNotify) notifyFor(sessionId, event);
      },
    });
    flushSessions.current = scheduler.flushAll;
    flushSession.current = scheduler.flushSession;
    const offSingle = window.klein.onEvent((envelope) => scheduler.push([envelope]));
    const offBatch = window.klein.onEvents(scheduler.push);
    return () => {
      offSingle();
      offBatch();
      scheduler.dispose();
    };
  }, [foldTabEvents, refreshChats]);

  /** Each chat's pet, for notifications made outside of rendering. */
  const petEnvRef = useRef<PetEnvironment | undefined>(undefined);
  /** A notification with the chat's pet acting it out as its icon, when it has one. */
  const notifyWithPet = async (tab: Tab, state: PetState, request: NotifyRequest): Promise<void> => {
    const watched = tab.chatId !== undefined && watchedChats().has(tab.chatId);
    if (request.kind !== undefined && !interrupts(request.kind, { finished: settingsRef.current.notifyFinished, watched })) return;
    const pet = petEnvRef.current?.petFor(tab);
    const icon = pet !== undefined ? await petIcon(pet, state) : undefined;
    await window.klein.notify(icon !== undefined ? { ...request, icon } : request);
  };

  /** Settings → Summarize long replies: the TL;DR button, pressed as the reply lands. */
  const summarizeLong = (tabId: string, text: string) => {
    if (!settingsRef.current.autoSummaries || text.length < SUMMARY_MIN_CHARS) return;
    const tab = tabsRef.current.find((entry) => entry.id === tabId);
    // A subthread's reply is for the chat that started it.
    if (tab === undefined || tab.startedBy !== undefined || tab.workflow !== undefined) return;
    void window.klein.summarizeReply(text).then((summary) => {
      updateTab(tabId, (current) => {
        const at = current.items.findLastIndex((item) => item.kind === "assistant" && item.text === text && item.summary === undefined);
        if (at < 0) return current;
        return { ...current, items: current.items.map((item, index) => (index === at && item.kind === "assistant" ? { ...item, summary } : item)) };
      });
    }, () => undefined); // The button is still there, and says why.
  };

  /**
   * An OS notification when a chat the user isn't looking at finishes or
   * needs an answer — its tab isn't the active one, or the window is in the
   * background.
   */
  const notifyFor = (sessionId: string, event: AgentEvent) => {
    const tab = tabsRef.current.find((entry) => entry.sessionId === sessionId);
    if (!tab || fixture.current) return;
    if (event.type === "turn.completed" && event.result.stopReason !== "interrupted") summarizeLong(tab.id, event.result.text);
    const ended = event.type === "turn.completed" || (event.type === "turn.failed" && event.error.code !== "QUEUE_CANCELED");
    // Asked for once: whichever way this turn ended, the next one is quiet again.
    if (ended && tab.chatId !== undefined && watchedChats().has(tab.chatId)) {
      const { chatId } = tab;
      queueMicrotask(() => watchChat(chatId, false));
    }
    if (tab.id === activeRef.current && document.hasFocus()) return;
    if (event.type === "turn.completed" && event.result.stopReason === "interrupted") {
      void notifyWithPet(tab, "idle", { tabId: tab.id, title: tab.title, body: "Stopped.", kind: "stopped" });
    } else if (event.type === "turn.completed" && event.result.stopReason === "limit") {
      void notifyWithPet(tab, "idle", { tabId: tab.id, title: tab.title, body: "Stopped: hit a limit.", kind: "failed" });
    } else if (event.type === "turn.completed") {
      const body = notificationExcerpt(event.result.text) || "Finished.";
      void notifyWithPet(tab, "jumping", { tabId: tab.id, title: tab.title, body, kind: "done" });
    } else if (
      event.type === "turn.failed"
      && event.error.code !== "QUEUE_CANCELED"
      && event.error.code !== DETACHED
    ) {
      void notifyWithPet(tab, "failed", { tabId: tab.id, title: tab.title, body: `Stopped: ${event.error.message}`, kind: "failed" });
    } else if (event.type === "permission.requested") {
      const asks = event.request.kind === "question" || event.request.requiresUserInteraction === true;
      void notifyWithPet(tab, "waiting", {
        tabId: tab.id,
        title: tab.title,
        body: asks ? `Has a question: ${event.request.title}` : `Needs your approval: ${event.request.title}`,
        urgency: "critical",
        kind: asks ? "question" : "approval",
        approval: { owner: sessionId, requestId: event.request.id },
      });
    }
  };

  useEffect(
    () =>
      window.klein.onTurnChanges((changes) => {
        const changed = tabsRef.current.find((tab) => tab.sessionId === changes.sessionId)?.chatId;
        flushSession.current(changes.sessionId);
        if (changed !== undefined && changes.files.length > 0) noteVisits([[changed, { unreviewed: true }]]);
        setTabs((current) =>
          current.map((tab) =>
            tab.sessionId === changes.sessionId ? { ...tab, items: addChanges(tab.items, changes) } : tab,
          ),
        );
        setSideRefresh((value) => value + 1);
      }),
    [],
  );

  useEffect(
    () =>
      window.klein.onConnection((info) => {
        setConnections((current) =>
          current.map((entry) => (entry.id === info.id ? info : entry)),
        );
      }),
    [],
  );

  useEffect(() => window.klein.onWorkspaceChanged(({ projects, chats }) => {
    if (fixture.current) return;
    setProjects(projects);
    setChats(chats);
  }), []);
  useEffect(() => window.klein.onMobileStatus(setMobileStatus), []);
  useEffect(() => window.klein.onUpdateReady(setUpdate), []);
  useEffect(() => window.klein.onUpdateStatus?.((status) => {
    if (status.state === "error") setUpdate(null);
  }), []);
  useEffect(() => window.klein.onStoreError(setStoreError), []);
  // The text model's name for a new chat, once main has saved it.
  useEffect(
    () =>
      window.klein.onChatTitle(({ chatId, title }) => {
        setChats((current) => current.map((chat) => (chat.id === chatId ? { ...chat, title } : chat)));
        setTabs((current) =>
          current.map((tab) => {
            const titled = tab.chatId === chatId ? { ...tab, title } : tab;
            // A card for that thread, in the chat that started it, takes the new name too.
            const items = renameThreadCard(titled.items, chatId, title);
            return items === titled.items ? titled : { ...titled, items };
          }),
        );
      }),
    [],
  );

  useEffect(() => {
    if (launchError === null) return;
    // A success says what to do next; it stays long enough to read.
    const timer = setTimeout(() => setLaunchError(null), launchError.tone !== undefined ? 12_000 : 6000);
    return () => clearTimeout(timer);
  }, [launchError]);

  const reportLaunch = useCallback(
    (error: unknown) => setLaunchError({ text: describeError(error), at: Date.now() }),
    [],
  );

  useEffect(() => {
    const offLost = window.klein.onSessionLost(({ sessionId, reason, reattaching, removed }) => {
      flushSession.current(sessionId);
      // Nothing more arrives for what was streaming; don't leave it animating,
      // or let the next reply grow inside it.
      setTabs((current) =>
        current.map((tab) =>
          tab.sessionId === sessionId
            ? {
                ...tab,
                running: false,
                ended: true,
                lost: { reason, reattaching, ...(removed === true ? { removed } : {}) },
                // Gone for good: the turn it was running will never report its end.
                ...(reattaching ? {} : { items: settleTurn(tab.items, Date.now()) }),
              }
            : tab,
        ),
      );
    });
    const offRestored = window.klein.onSessionRestored((restored) => {
      flushSession.current(restored.sessionId);
      setTabs((current) =>
        current.map((tab) => {
          if (tab.sessionId !== restored.sessionId) return tab;
          // Prompts the server never got won't run, so they go back to the composer.
          const { tab: rest, dropped } = restoreTab(tab, restored, Date.now());
          const withDropped = dropped.length > 0 ? handBack(rest, dropped, Date.now()) : rest;
          return {
            ...withDropped,
            items: [
              ...withDropped.items,
              {
                kind: "notice",
                id: nextId(),
                level: "warning",
                message: "Reconnected. Output from while the connection was down may be missing here.",
              },
              ...(dropped.length > 0 ? [unsentNotice(dropped.length)] : []),
            ],
          };
        }),
      );
    });
    return () => {
      offLost();
      offRestored();
    };
  }, []);

  /** Fold a batch of workflow updates into their tabs in a single state update, with notifications and refreshes. */
  const foldWorkflowUpdates = useCallback((updates: WorkflowUpdate[]) => {
    if (updates.length === 0) return;
    const ready: WorkflowUpdate[] = [];
    let sideDirty = false;
    let runsDirty = false;
    const notify: { tab: Tab; update: WorkflowUpdate }[] = [];
    for (const update of updates) {
      const resuming = resumingRuns.current.get(update.runId);
      if (resuming !== undefined) {
        resuming.push(update);
        continue;
      }
      const tab = tabsRef.current.find((entry) => entry.workflow?.runId === update.runId);
      // The go before a resume, winding down: nothing to show, mark or notify.
      if (tab?.workflow !== undefined && fromEarlierGo(tab.workflow, update)) continue;
      if (stoppedRuns.current.has(update.runId)) {
        // Closing its tab stopped the run, and it is shown stopped already;
        // only what it changed, and why it can't say, are still news.
        if (update.changes === undefined && update.note === undefined) continue;
        // Still closed: the closed tab keeps it for when it reopens.
        if (!tab) {
          commitClosed(foldClosedWorkflow(closedRef.current, update));
          continue;
        }
      }
      if (!tab) continue;
      ready.push(update);
      if (update.changes !== undefined || update.finished !== undefined) sideDirty = true;
      if (update.finished !== undefined) runsDirty = true;
      if (update.finished !== undefined || update.approval !== undefined) notify.push({ tab, update });
    }
    if (ready.length > 0) {
      const byRun = new Map<string, WorkflowUpdate[]>();
      for (const update of ready) {
        const list = byRun.get(update.runId);
        if (list !== undefined) list.push(update);
        else byRun.set(update.runId, [update]);
      }
      const active = activeRef.current;
      foldTabEvents((current) => applyWorkflowBatch(current, byRun, active));
    }
    if (sideDirty) setSideRefresh((value) => value + 1);
    if (runsDirty) refreshRuns();
    for (const { tab, update } of notify) {
      const background = tab.id !== activeRef.current || !document.hasFocus();
      if (background && update.finished !== undefined) {
        const status = update.finished.status;
        void notifyWithPet(tab, status === "completed" ? "jumping" : status === "failed" ? "failed" : "idle", {
          tabId: tab.id,
          title: tab.title,
          kind: status === "completed" ? "done" : status === "failed" ? "failed" : "stopped",
          body:
            update.finished.status === "completed"
              ? "Workflow finished."
              : update.finished.status === "canceled"
                ? "Workflow stopped."
                : `Workflow failed${update.finished.error !== undefined ? `: ${update.finished.error}` : "."}`,
        });
      } else if (background && update.approval !== undefined) {
        // Only requests that wait on the person; read-only steps deny theirs unasked.
        void notifyWithPet(tab, "waiting", {
          tabId: tab.id,
          title: tab.title,
          body: `Needs your approval: ${update.approval.title}`,
          urgency: "critical",
          kind: "approval",
          approval: { owner: update.runId, requestId: update.approval.requestId },
        });
      }
    }
  }, [commitClosed, foldTabEvents, refreshRuns]);

  useEffect(() => {
    // Batch streamed workflow agent deltas per animation frame, matching chat
    // sessions so concurrent workflows never trigger one React render per token.
    let waiting: WorkflowUpdate[] = [];
    let frame: number | undefined;
    const flush = () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = undefined;
      if (waiting.length === 0) return;
      const batch = waiting;
      waiting = [];
      foldWorkflowUpdates(batch);
    };
    const push = (batch: WorkflowUpdate[]) => {
      let immediate = false;
      for (const update of batch) {
        const event = workflowAgentEvent(update);
        if (event !== undefined && unseen(event)) continue;
        waiting.push(update);
        if (event === undefined || !STREAMED.has(event.type)) immediate = true;
      }
      if (waiting.length === 0) return;
      if (!immediate && waiting.length < MAX_STREAMED) {
        frame ??= requestAnimationFrame(flush);
        return;
      }
      flush();
    };
    flushRuns.current = flush;
    const offSingle = window.klein.onWorkflowUpdate((update) => push([update]));
    const offBatch = window.klein.onWorkflowUpdates(push);
    return () => {
      offSingle();
      offBatch();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [foldWorkflowUpdates]);

  // ---- provider detection ------------------------------------------------------

  /**
   * Look for the agents a connection can run. Rows already shown stay up
   * while they are checked again, and only the latest look lands.
   */
  const refreshProviders = useCallback((connectionId: string): Promise<void> => {
    const run = (detectRun.current.get(connectionId) ?? 0) + 1;
    detectRun.current.set(connectionId, run);
    detected.current.add(connectionId);
    detectedAt.current.set(connectionId, Date.now());
    setProviders((current) =>
      current[connectionId] != null ? current : { ...current, [connectionId]: null },
    );
    const latest = () => detectRun.current.get(connectionId) === run;
    return window.klein
      .detectProviders(connectionId)
      .then((statuses) => {
        if (!latest()) return;
        setProviders((current) => ({ ...current, [connectionId]: statuses }));
        // Signed in after all: should that change again, the note comes back.
        setSignInDismissed((current) => {
          const kept = [...(current[connectionId] ?? [])].filter((provider) =>
            statuses.some((status) => status.provider === provider && status.authenticated === false));
          return { ...current, [connectionId]: new Set(kept) };
        });
      })
      .catch(() => {
        if (!latest()) return;
        detected.current.delete(connectionId);
        setProviders((current) => ({ ...current, [connectionId]: [] }));
      });
  }, []);

  const ensureProviders = useCallback(
    (connectionId: string) => {
      if (!detected.current.has(connectionId)) void refreshProviders(connectionId);
    },
    [refreshProviders],
  );

  /** Agents get installed and signed in while Klein is open: look again, but not on every glance. */
  const recheckProviders = useCallback(
    (connectionId: string, maxAge: number) => {
      if (Date.now() - (detectedAt.current.get(connectionId) ?? 0) >= maxAge) void refreshProviders(connectionId);
    },
    [refreshProviders],
  );

  useEffect(() => {
    const onFocus = () => {
      const tab = tabsRef.current.find((entry) => entry.id === activeRef.current);
      if (tab !== undefined) recheckProviders(tab.connectionId, DETECT_FOCUS_MS);
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [recheckProviders]);

  // A server that comes back may have had agents installed meanwhile, and
  // one that was down when first asked reported none at all.
  useEffect(
    () =>
      window.klein.onConnection((info) => {
        const was = connectionsRef.current.find((entry) => entry.id === info.id)?.status;
        if (info.status === "connected" && was !== "connected" && providersRef.current[info.id] !== undefined) {
          void refreshProviders(info.id);
        }
      }),
    [refreshProviders],
  );

  useEffect(() => {
    if (activeTabConnectionId !== undefined) ensureProviders(activeTabConnectionId);
  }, [activeTabConnectionId, ensureProviders]);

  // The welcome lists this computer's agents, whatever tab is in front.
  useEffect(() => {
    if (onboarding) ensureProviders(LOCAL_CONNECTION_ID);
  }, [ensureProviders, onboarding]);

  // An install or sign-in goes on when the welcome is closed, so the chat hears of its end too.
  useEffect(() => window.klein.agentSetup.subscribe((state) => {
    if (state.status === "done") void refreshProviders(LOCAL_CONNECTION_ID);
  }), [refreshProviders]);

  // ---- session lifecycle --------------------------------------------------------

  /**
   * A live chat's models, asked of its session. The effort it carries is
   * fitted to its model once they're known: a default level the model
   * doesn't offer falls back to Auto.
   */
  const loadModels = useCallback((tabId: string, sessionId: string) => {
    void window.klein.listModels(sessionId).then(
      (models) => updateTab(tabId, (tab) => {
        if (tab.sessionId !== sessionId) return tab;
        const { modelDiscoveryError: _cleared, ...rest } = tab;
        return { ...rest, models, ...fitModelSettings(tab, models, tab.model) };
      }),
      (error: unknown) => updateTab(tabId, (tab) =>
        tab.sessionId === sessionId
          ? { ...tab, models: [], modelDiscoveryError: describeError(error) }
          : tab),
    );
  }, [updateTab]);

  /** Asks a chat's agent for its models again, after listing them failed. */
  const retryModels = useCallback((tabId: string) => {
    const tab = tabsRef.current.find((entry) => entry.id === tabId);
    if (tab?.sessionId === undefined) return;
    if (tab.handoff) {
      setProbeNonce((nonce) => nonce + 1);
      return;
    }
    updateTab(tabId, (current) => {
      const { modelDiscoveryError: _cleared, ...rest } = current;
      return { ...rest, models: null };
    });
    loadModels(tabId, tab.sessionId);
  }, [loadModels, updateTab]);

  /** Sends what a chat held while its agent started. Set below, where prompts are sent. */
  const release = useRef<(tabId: string) => Promise<void>>(async () => undefined);

  const start = useCallback(
    async (
      tabId: string,
      request: StartSessionRequest,
      /** `keepHeld`: the caller sends something of its own first, then releases what the chat held. */
      options?: { deferDiscovery?: boolean; keepHeld?: boolean },
    ): Promise<StartSessionResult | undefined> => {
      // The ended bar goes as Resume is pressed, and the ref knows at once, so
      // a second press can't start another agent for the same chat.
      const starting = (tab: Tab): Tab => {
        if (request.handoff) return { ...tab, status: "starting" };
        const { error: _dropped, lost: _lost, expired: _expired, ...rest } = tab;
        return { ...rest, status: "starting", ended: false, provider: request.provider };
      };
      tabsRef.current = tabsRef.current.map((tab) => (tab.id === tabId ? starting(tab) : tab));
      updateTab(tabId, starting);
      // A stored chat shows its history while its agent starts, and keeps it
      // readable if the agent can't. A remote start can return a newer history.
      let history: TimelineItem[] | undefined;
      const empty = tabsRef.current.find((tab) => tab.id === tabId)?.items.length === 0;
      const readsHistory = !request.handoff && request.chatId !== undefined && empty;
      const readHistory = async (chatId: string) => {
        const stored = await window.klein.chatHistory(chatId);
        if (stored === null) return;
        const items = initialTimeline(stored);
        history = items;
        updateTab(tabId, (tab) =>
          tab.items.length === 0 && tab.status !== "live" ? { ...tab, items } : tab,
        );
      };
      const reading = readsHistory ? readHistory(request.chatId!).catch(() => undefined) : undefined;
      try {
        let result = await window.klein.startSession({ ...request, timeline: readsHistory ? "read" : "rows" });
        if (result.timelineRead) {
          // Without it the chat would show, and then save, only its text.
          await reading;
          if (history === undefined) await readHistory(result.chatId);
          const { timelineRead: _read, ...rest } = result;
          result = rest;
        }
        // A newly updated window can still be connected to an older workspace
        // process that treats this request as a normal resume.
        if (request.handoff && (result.provider !== request.provider || result.sessionId === request.handoff.sessionId)) {
          throw new Error("This version of Klein's background service can't switch agents. Restart Klein and try again.");
        }
        if (!tabsRef.current.some((tab) => tab.id === tabId)) {
          // The tab closed while its session started: nothing will ever own it.
          buffered.current.delete(result.sessionId);
          void window.klein.closeSession(result.sessionId);
          refreshChats();
          return undefined;
        }
        // Prompts queued for a session that has since gone never ran; a
        // resumed one starts with none, so say so and hand their text back.
        const unsent = (tabsRef.current.find((tab) => tab.id === tabId)?.queue ?? []).filter((entry) => !isUnsent(entry));
        // Klein Computer cards still waiting for this chat go back into its rebuilt timeline.
        const waiting = [...computerPrompts.current.values()].filter((prompt) => prompt.chatId === result.chatId);
        const dividerId = request.handoff ? nextId() : undefined;
        // The result left the timeline to the history read above.
        const ownHistory = result.timeline === undefined ? history : undefined;
        const rebind = (tab: Tab): Tab => {
          // Nothing was said while it slept, so what the tab shows and has set still holds.
          const rested = tab.asleep !== undefined && tab.asleep.messages === result.transcript.length;
          let fresh = bind(tab, result, request.handoff || rested || (result.local && tab.items === history) ? tab.items : ownHistory);
          if (rested) {
            const { usage, limits, models, effort, fastMode } = tab;
            fresh = { ...fresh, models, effort, fastMode, ...(usage && { usage }), ...(limits && { limits }) };
          }
          if (dividerId && tab.provider && tab.handoff) {
            const from = tab.provider;
            const to = result.provider;
            fresh.effort = result.effortSupported ? tab.handoff.effort : null;
            fresh.fastMode = tab.handoff.fastMode;
            fresh.model ??= tab.handoff.model;
            if (result.transcript.length > 0) {
              fresh.items = [...fresh.items, handoffNotice(from, to, dividerId)];
            }
          }
          for (const event of result.pendingApprovals ?? []) fresh = applyToTab(fresh, event, activeRef.current === tabId);
          const bound = waiting.length > 0 ? { ...fresh, items: waiting.reduce(addComputerPrompt, fresh.items) } : fresh;
          if (unsent.length === 0) return bound;
          const withReturned = handBack(bound, unsent, Date.now());
          return {
            ...withReturned,
            items: [...withReturned.items, unsentNotice(unsent.length)],
          };
        };
        // Into the ref now, not at the next render: a close in between must
        // see the session to stop it, and its events must find their tab.
        tabsRef.current = tabsRef.current.map((tab) => (tab.id === tabId ? rebind(tab) : tab));
        setTabs((current) => current.map((tab) => (tab.id === tabId ? rebind(tab) : tab)));
        if (result.setup?.runId !== undefined) watchSetup(tabId, result.setup.runId);
        if (result.modelDiscoverySupported) {
          if (options?.deferDiscovery) {
            const sid = result.sessionId;
            window.setTimeout(() => {
              if (tabsRef.current.some((tab) => tab.id === tabId && tab.sessionId === sid)) {
                loadModels(tabId, sid);
              }
            }, 600);
          } else {
            loadModels(tabId, result.sessionId);
          }
        }
        const held = buffered.current.get(result.sessionId);
        if (held) {
          buffered.current.delete(result.sessionId);
          const active = activeRef.current === tabId;
          setTabs((current) =>
            current.map((tab) =>
              tab.id === tabId
                ? applyEventsToTab(tab, held, active)
                : tab,
            ),
          );
        }
        // Events can follow straight away (a reattached session replays what
        // it did meanwhile): route them to the tab now, not after the next
        // render, or they'd be held for a start that has already finished.
        tabsRef.current = tabsRef.current.map((tab) =>
          tab.id === tabId ? { ...tab, sessionId: result.sessionId } : tab,
        );
        if (request.chatId === undefined && tabsRef.current.find((tab) => tab.id === tabId)?.pinned === true) {
          void window.klein.pinChat(result.chatId, true).then(refreshChats, () => undefined);
        } else if (options?.deferDiscovery) {
          window.setTimeout(refreshChats, 600);
        } else {
          refreshChats();
        }
        if (options?.keepHeld !== true) void release.current(tabId);
        return result;
      } catch (error) {
        if (!tabsRef.current.some((tab) => tab.id === tabId)) return undefined;
        if (request.handoff) {
          // Startup failed before replacing the old session. The composer keeps
          // the draft and shows the failure, so the user can retry or cancel.
          updateTab(tabId, (tab) => ({ ...tab, status: "live" }));
          throw error;
        }
        // A draft goes back to its picker with the failure shown; a stored chat
        // keeps its tab and offers a retry, with what it held back in its composer.
        const nonce = Date.now();
        amendTab(tabId, (tab) => handBackHeld({
          ...tab,
          status: tab.chatId === undefined ? "draft" : "error",
          error: describeError(error),
          // Sent and left: the list says it didn't go out.
          ...(activeRef.current !== tabId && tab.queue.some(isUnsent) ? { unread: true } : {}),
        }, nonce));
        return undefined;
      }
    },
    [amendTab, loadModels, refreshChats, updateTab, watchSetup],
  );

  /** No tab may be selected while its group is shut, whichever path selected it. */
  const expandGroup = useCallback((projectId: string) => {
    const group = groupOf(projectId);
    if (!collapsedRef.current.has(group)) return;
    const next = new Set(collapsedRef.current);
    next.delete(group);
    collapsedRef.current = next;
    setCollapsed(next);
  }, []);

  /** Selecting a subthread opens its parent's subthread list so the active row is visible. */
  const expandThread = useCallback((chatId: string | undefined) => {
    if (chatId === undefined || openThreadsRef.current.has(chatId)) return;
    const next = new Set(openThreadsRef.current).add(chatId);
    openThreadsRef.current = next;
    setOpenThreads(next);
  }, []);

  /**
   * Select a tab that is already in the list. Selecting a tab inside a
   * collapsed group opens the group, the way Chrome does — otherwise the pane
   * switches with nothing to show for it.
   */
  const select = useCallback(
    (tabId: string, projectId: string) => {
      const tab = tabsRef.current.find((entry) => entry.id === tabId);
      if (tab?.sessionId !== undefined) flushSession.current(tab.sessionId);
      activeRef.current = tabId;
      setActiveTabId(tabId);
      expandGroup(projectId);
      expandThread(tab?.startedBy);
    },
    [expandGroup, expandThread],
  );

  // An agent that has been idle, with its chat off screen, ends to free its
  // memory. The tab lets go first and main checks once more, so a prompt from
  // either side finds the old agent or a new one, never one on its way out.
  useEffect(
    () =>
      window.klein.onAgentIdle(({ sessionId, messages, unseenSince }) => {
        flushSession.current(sessionId);
        const tab = tabsRef.current.find((entry) => entry.sessionId === sessionId);
        if (tab === undefined || tab.id === activeRef.current || !canSleep(tab, unseenSince)) {
          void window.klein.releaseSession(sessionId, false).catch(() => undefined);
          return;
        }
        void saveTimeline(tab);
        const letGo = (entry: Tab): Tab => (entry.sessionId === sessionId ? sleepTab(entry, messages) : entry);
        tabsRef.current = tabsRef.current.map(letGo);
        setTabs((current) => current.map(letGo));
        void window.klein.releaseSession(sessionId, true).catch(() => false).then((ended) => {
          if (ended) return;
          // It was needed after all, and still runs: take it back up.
          const kept = tabsRef.current.find((entry) => entry.id === tab.id);
          if (kept === undefined) void window.klein.closeSession(sessionId);
          else if (kept.status === "cold" && kept.chatId !== undefined && kept.provider !== undefined) {
            void start(kept.id, { provider: kept.provider, projectId: kept.projectId, connectionId: kept.connectionId, chatId: kept.chatId });
          }
        });
      }),
    [saveTimeline, start],
  );

  /**
   * Select a tab and wake it if its chat is cold. `later` is for selection
   * the user is passing through — ⌃Tab cycling, or the fallback when a tab
   * closes — where waking every chat on the way would start an agent each:
   * the chat wakes only if it is still selected a moment later.
   */
  const activate = useCallback(
    (tabId: string, wake: "now" | "later" = "now") => {
      // A notification can name a tab that has closed since.
      const tab = tabsRef.current.find((entry) => entry.id === tabId);
      if (!tab) return;
      const previousId = activeRef.current;
      select(tabId, tab.projectId);
      updateTab(tabId, (current) => readOnActivation(current, previousId));
      window.clearTimeout(wakeTimer.current);
      const resume = () => {
        const current = tabsRef.current.find((entry) => entry.id === tabId);
        if (activeRef.current !== tabId || current?.status !== "cold") return;
        if (current.chatId === undefined || current.provider === undefined) return;
        void start(tabId, {
          provider: current.provider,
          projectId: current.projectId,
          connectionId: current.connectionId,
          chatId: current.chatId,
        });
      };
      if (tab.status !== "cold") return;
      if (wake === "now") resume();
      else wakeTimer.current = window.setTimeout(resume, WAKE_DELAY_MS);
    },
    [select, start, updateTab],
  );

  /**
   * Collapsing the group that owns the active tab would leave the pane showing
   * a chat with no visible tab, so selection moves to the nearest tab in an
   * open group first — unless there is nowhere else to go.
   */
  const toggleCollapse = useCallback(
    (projectId: string) => {
      const collapsing = !collapsedRef.current.has(projectId);
      const next = new Set(collapsedRef.current);
      if (collapsing) next.add(projectId);
      else next.delete(projectId);
      collapsedRef.current = next;
      setCollapsed(next);
      // Folding a whole sidebar section leaves the conversation on screen.
      if (!collapsing || projectId === NO_PROJECT) return;
      const active = tabsRef.current.find((tab) => tab.id === activeRef.current);
      if (active === undefined || groupOf(active.projectId) !== projectId) return;
      const outside = selectionOutside(tabsRef.current, projectId, next);
      if (outside) activate(outside.id, "later");
    },
    [activate],
  );

  const toggleSubthreads = useCallback((chatId: string) => {
    const next = new Set(openThreadsRef.current);
    if (!next.delete(chatId)) next.add(chatId);
    openThreadsRef.current = next;
    setOpenThreads(next);
  }, []);

  // Resume delivery only after the restored tabs and all listeners exist.
  // A crash may have left live sessions without an in-memory tab snapshot.
  useEffect(() => {
    if (!booted || fixture.current) return;
    for (const tab of tabsRef.current) {
      if (tab.status === "cold" && tab.chatId && tab.provider && (reconnectChats.current.has(tab.chatId) || tab.queue.some(isUnsent))) {
        void start(tab.id, { provider: tab.provider, projectId: tab.projectId, connectionId: tab.connectionId, chatId: tab.chatId });
      }
    }
    reconnectChats.current.clear();
    void window.klein.windowReady();
  }, [booted, start]);

  // Wake whichever tab was active when the app last quit.
  const wokeInitial = useRef(false);
  useEffect(() => {
    if (wokeInitial.current || activeTabId === undefined || tabCount === 0) return;
    wokeInitial.current = true;
    activate(activeTabId);
  }, [activate, activeTabId, tabCount]);

  const newTab = useCallback(
    (projectId?: string, provider?: ProviderId, prefill?: string, petStudio?: string) => {
      const source = tabsRef.current.find((tab) => tab.id === activeRef.current);
      // The ref, not state: a folder just opened is in it before the next render.
      const list = projectsRef.current;
      let project = projectId ?? NO_PROJECT;
      // A chat runs on the machine its folder is on.
      const known = list.find((entry) => entry.id === project);
      let connectionId = known === undefined && project !== NO_PROJECT
        ? (source?.connectionId ?? LOCAL_CONNECTION_ID)
        : (known?.connectionId ?? LOCAL_CONNECTION_ID);
      // That server was removed: a draft there could never start, so it
      // opens on this computer instead, the way removing it moved drafts.
      if (connectionId !== LOCAL_CONNECTION_ID && !connectionsRef.current.some((entry) => entry.id === connectionId)) {
        connectionId = LOCAL_CONNECTION_ID;
        project = latestLocalProject(list)?.id ?? NO_PROJECT;
      }
      ensureProviders(connectionId);
      // One blank new-chat page per project is enough: go back to it.
      const blank = blankDraft(tabsRef.current, project, connectionId);
      if (blank !== undefined) {
        if (provider !== undefined && provider !== blank.provider) {
          updateTab(blank.id, (current) => ({
            ...current,
            provider,
            model: null,
            effort: settingsRef.current.defaultEffort,
            fastMode: undefined,
          }));
        }
        if (prefill) updateTab(blank.id, (current) => ({ ...current, prefill: { text: prefill, nonce: Date.now() } }));
        // A blank page is reused for whatever comes next: it hatches this pet, or none.
        updateTab(blank.id, (current) => {
          const { petStudio: _old, ...rest } = current;
          return petStudio !== undefined ? { ...rest, petStudio } : rest;
        });
        select(blank.id, project);
        return;
      }
      const tab = {
        ...draftTab(project, connectionId),
        effort: settingsRef.current.defaultEffort,
        ...(provider !== undefined ? { provider } : {}),
        ...(prefill ? { prefill: { text: prefill, nonce: Date.now() } } : {}),
        ...(petStudio !== undefined ? { petStudio } : {}),
      };
      commitTabs(insertTab(tabsRef.current, tab, source?.id, pinnedProjectIds()));
      select(tab.id, project);
    },
    [commitTabs, ensureProviders, pinnedProjectIds, select, updateTab],
  );

  /** The running agent switches model; a refusal puts the old one back and says why. */
  const setLiveModel = useCallback(
    (tab: Tab, model: string) => {
      if (!tab.sessionId) return;
      const previous = { model: tab.model, effort: tab.effort, fastMode: tab.fastMode };
      updateTab(tab.id, (current) => ({ ...current, model, ...fitModelSettings(current, current.models, model) }));
      void window.klein.setModel(tab.sessionId, model).catch((error: unknown) => {
        updateTab(tab.id, (current) =>
          // A newer selection supersedes this failure.
          current.sessionId !== tab.sessionId || current.model !== model
            ? current
            : { ...current, ...previous, items: [...current.items, notice(error, "warning")] },
        );
      });
    },
    [updateTab],
  );

  const chooseProvider = useCallback(
    (tabId: string, provider: ProviderId, choice?: AgentChoice) => {
      const tab = tabsRef.current.find((entry) => entry.id === tabId);
      updateTab(tabId, (current) => pickProvider(current, provider, choice));
      // Back to the chat's own agent, on another of its models.
      if (choice === undefined || tab?.status !== "live" || tab.provider !== provider) return;
      if (choice.model !== tab.model) setLiveModel(tab, choice.model);
      if (choice.effort !== undefined) {
        const effort = choice.effort;
        updateTab(tabId, (current) => ({ ...current, effort }));
      }
    },
    [setLiveModel, updateTab],
  );

  /**
   * Remove tabs in one go: their sessions and workflows stop, and selection
   * moves once, to the nearest tab left — so closing several never wakes a
   * cold one that is about to go too.
   */
  const removeTabs = useCallback(
    (ids: ReadonlySet<string>, record: CloseRecord = {}) => {
      for (const tab of tabsRef.current) {
        if (ids.has(tab.id) && tab.sessionId !== undefined) flushSession.current(tab.sessionId);
      }
      const current = tabsRef.current;
      const closing = current.filter((tab) => ids.has(tab.id));
      const remembered: ClosedTab[] = [];
      for (const tab of closing) {
        const entry =
          record === "forget"
            ? undefined
            : closedTab(
                tab,
                tab.id === activeRef.current,
                onStartPage(tab)
                  ? { draft: draftTexts.current.get(tab.id) ?? "", references: [] }
                  : withUnsent(paneSnapshots.current.get(tab.id)?.(), tab),
                groupIndexOf(current, tab.id),
              );
        if (entry !== undefined) remembered.push(entry);
        // Like those in its composer, files that never went out go with the tab.
        for (const file of tab.queue.flatMap((queued) => (isUnsent(queued) ? queued.attachments : []))) {
          void window.klein.discardAttachment(tab.chatId ?? "", file).catch(() => undefined);
        }
        // Its last turn may have settled too recently for the regular save;
        // one cut short by the close keeps what it did so far.
        void saveTimeline(tab);
        if (tab.chatId !== undefined) timelineSaves.forget(tab.chatId);
        if (tab.sessionId !== undefined) void window.klein.closeSession(tab.sessionId);
        draftTexts.current.delete(tab.id);
        mountedTabs.current.delete(tab.id);
        restoredStashes.current.delete(tab.id);
        // Files attached to a new chat that never started go with it.
        for (const item of tab.draftContext ?? []) {
          if (item.kind !== "attachment") continue;
          void window.klein.discardAttachment(draftAttachmentsId(tab.id), item.attachment).catch(() => undefined);
        }
        // A run is saved as far as it got and stopped if it was still going,
        // to reopen with its tab or resume from its project's runs; deleting
        // it for good forgets it.
        const workflow = tab.workflow;
        if (workflow?.runId !== undefined) {
          const runId = workflow.runId;
          savedWorkflows.current.delete(runId);
          if (record === "forget") {
            void window.klein.forgetWorkflow(runId).catch(() => undefined).then(refreshRuns);
          } else {
            if (!fixture.current) {
              void window.klein.saveWorkflow(runId, savedWorkflow(workflow)).catch(() => undefined);
            }
            // What it reports while winding down goes to the closed tab, for when it reopens.
            if (workflow.phase === "running") stoppedRuns.current.add(runId);
            void window.klein.closeWorkflow(runId).catch(() => undefined).then(refreshRuns);
          }
        }
      }
      if (record !== "forget" && (remembered.length > 0 || record.removedProject !== undefined)) {
        const { stack, dropped } = pushClosed(closedRef.current, {
          id: crypto.randomUUID(),
          closedAt: Date.now(),
          tabs: remembered,
          ...(record.cause !== undefined ? { cause: record.cause } : {}),
          ...(record.removedProject !== undefined ? { removedProject: record.removedProject } : {}),
        });
        commitClosed(stack);
        discardClosed(dropped);
      }
      if (closing.length === 0) return;
      const { survivors, select: fallback } = afterClose(current, ids, activeRef.current, collapsedRef.current, new Set(loadDeferred().keys()));
      if (survivors.length === 0 || (fallback === undefined && activeRef.current !== undefined && ids.has(activeRef.current))) {
        const fresh = { ...freshDraft(projectsRef.current, closing[0]?.projectId), effort: settingsRef.current.defaultEffort };
        commitTabs([...survivors, fresh]);
        select(fresh.id, fresh.projectId);
        ensureProviders(fresh.connectionId);
        return;
      }
      commitTabs(survivors);
      if (fallback) activate(fallback.id, "later");
    },
    [activate, commitClosed, commitTabs, discardClosed, ensureProviders, refreshRuns, saveTimeline, select],
  );

  /**
   * Close tabs, asking first when that would stop an agent or workflow
   * mid-run. `proceed` runs once the close goes ahead, before the tabs go;
   * `wording` replaces the prompt when closing is part of something bigger,
   * like a delete, and gets how many of the tabs are busy. Something that
   * big is always asked about, busy or not. `record` says how the close is
   * remembered for Reopen Closed Tab.
   */
  const closeTabs = useCallback(
    (ids: string[], proceed?: () => void, wording?: (busy: number) => CloseWording, record?: CloseRecord) => {
      const closing = tabsRef.current.filter((tab) => ids.includes(tab.id));
      const busy = closing.filter(isBusy);
      const working = busy.filter((tab) => !isHeld(tab)).length;
      const go = () => {
        proceed?.();
        removeTabs(new Set(ids), record);
      };
      // Cancel holds focus, so a reflexive Enter after a stray ⌘W stops nothing.
      if (wording !== undefined) {
        setConfirm({ ...wording(working), danger: true, cancelDefault: true, run: go });
        return;
      }
      const [only] = busy;
      if (only === undefined) {
        go();
        return;
      }
      const ask: CloseWording =
        closing.length > 1
          ? {
              title: `Close ${closing.length} chats?`,
              body: working === 0
                ? "Queued messages haven't been sent. Closing drops them."
                : `${working === 1 ? "One of them is" : `${working} of them are`} still working. Closing stops ${working === 1 ? "it" : "them"} mid-run.`,
              confirmLabel: "Close chats",
            }
          : only.workflow !== undefined
            ? {
                title: "Stop this workflow?",
                body: "Closing this chat stops the workflow. Resume it by reopening the chat or selecting the run in its project.",
                confirmLabel: "Stop and close",
              }
            : isHeld(only)
            ? {
                title: "Close this chat?",
                body: `${only.queue.length === 1 ? "A queued message hasn't" : `${only.queue.length} queued messages haven't`} been sent. Closing this chat drops ${only.queue.length === 1 ? "it" : "them"}.`,
                confirmLabel: "Close chat",
              }
            : {
                title: "Stop this chat?",
                body: "The agent is still working. Closing this chat stops it mid-turn.",
                confirmLabel: "Stop and close",
              };
      setConfirm({ ...ask, danger: true, cancelDefault: true, run: go });
    },
    [removeTabs],
  );

  const closeTab = useCallback((tabId: string) => closeTabs([tabId]), [closeTabs]);

  const closeMany = useCallback(
    (
      keep: (tab: Tab, index: number) => boolean,
      proceed?: () => void,
      wording?: (busy: number) => CloseWording,
      record?: CloseRecord,
    ) => {
      closeTabs(
        tabsRef.current.filter((tab, index) => !keep(tab, index)).map((tab) => tab.id),
        proceed,
        wording,
        record,
      );
    },
    [closeTabs],
  );

  const restart = useCallback(
    (tabId: string) => {
      const tab = tabsRef.current.find((entry) => entry.id === tabId);
      if (!tab?.provider || tab.status === "starting") return;
      void start(tabId, {
        provider: tab.provider,
        projectId: tab.projectId,
        connectionId: tab.connectionId,
        ...(tab.chatId !== undefined ? { chatId: tab.chatId } : {}),
      });
    },
    [start],
  );

  /**
   * Open a stored chat: focus its tab if present, otherwise open a new one.
   * Opened from an untouched new-chat page, the chat takes that page's place.
   * `found` is the search match to open it at.
   */
  const openChat = useCallback(
    (chat: ChatSummary, found?: FoundMessage) => {
      const source = tabsRef.current.find((tab) => tab.id === activeRef.current);
      const replace = replaceableDraft(source) ? source?.id : undefined;
      const list = replace !== undefined ? tabsRef.current.filter((tab) => tab.id !== replace) : tabsRef.current;
      const existing = list.find((tab) => tab.chatId === chat.id);
      if (existing) {
        if (replace !== undefined) commitTabs(list);
        if (found !== undefined) updateTab(existing.id, (current) => ({ ...current, found }));
        activate(existing.id);
        return;
      }
      // Closed lately: it comes back with its draft and where it was being read.
      const { tab: closedEntry, stack } = takeChat(closedRef.current, chat.id);
      if (closedEntry !== undefined) commitClosed(stack);
      const tab: Tab = {
        ...draftTab(chat.projectId, chat.connectionId),
        chatId: chat.id,
        ...(chat.execution && { execution: chat.execution }),
        provider: chat.provider,
        title: chat.title,
        status: "cold",
        ...(chat.pinned === true ? { pinned: true } : {}),
        ...(chat.startedBy !== undefined ? { startedBy: chat.startedBy } : {}),
        ...(closedEntry?.view !== undefined ? { reopened: closedEntry.view } : {}),
        ...(found !== undefined ? { found } : {}),
      };
      commitTabs(insertTab(list, tab, replace === undefined ? activeRef.current : undefined, pinnedProjectIds()));
      select(tab.id, tab.projectId);
      void start(tab.id, {
        provider: chat.provider,
        projectId: chat.projectId,
        connectionId: chat.connectionId,
        chatId: chat.id,
      });
    },
    [activate, commitClosed, commitTabs, pinnedProjectIds, select, start, updateTab],
  );

  // `@` in a composer offers these chats; a reference to one opens it from its message.
  useEffect(() => {
    setThreadSource({
      list: () => {
        const names = new Map(projectsRef.current.map((project) => [project.id, project.name]));
        return chatsRef.current.filter((chat) => chat.archived !== true).map((chat) => {
          const project = names.get(chat.projectId);
          return { id: chat.id, title: chat.title, updatedAt: chat.updatedAt, ...(project !== undefined ? { project } : {}) };
        });
      },
      open: (id) => {
        const chat = chatsRef.current.find((entry) => entry.id === id);
        if (chat !== undefined) openChat(chat);
      },
      hiddenModels: () => settingsRef.current.hiddenModels,
      chats: () => chatsRef.current,
    });
    return () => setThreadSource(undefined);
  }, [openChat]);

  /**
   * Bring back a close: the newest one with anything left to bring back, or
   * the one picked in the palette. A removed project is added back first; the
   * batch's tabs return beside their groups, and the tab that was selected
   * when they closed is selected again (a chat wakes only once it is).
   */
  const reopenOne = useCallback(
    async (batchId?: string): Promise<void> => {
      if (fixture.current) return;
      // Open again since, or with nowhere to run: those don't come back.
      const canReopen = (entry: ClosedTab, batch: ClosedBatch): boolean =>
        reopenable(entry, batch, {
          tabs: tabsRef.current,
          projects: projectsRef.current,
          connectionIds: connectionsRef.current.map((connection) => connection.id),
        });
      for (;;) {
        // Taken off the stack at once, so the next reopen brings back the close before it.
        const taken =
          batchId !== undefined
            ? { ...takeBatch(closedRef.current, batchId), dropped: [] }
            : takeLatest(closedRef.current, canReopen);
        commitClosed(taken.stack);
        discardClosed(taken.dropped);
        const batch = taken.batch;
        if (batch === undefined) return;
        const entries = batch.tabs.filter((entry) => canReopen(entry, batch));
        const removed = batch.removedProject;
        let back: Project | undefined;
        if (removed !== undefined) {
          await removals.current.get(removed.id);
          let failure: unknown;
          back = (await window.klein.restoreProject(removed.id).catch((error: unknown) => {
            failure = error;
            return null;
          })) ?? undefined;
          if (back === undefined) {
            // Asked for by name, so say why nothing came: never reopen some other close instead.
            if (failure !== undefined) commitClosed([...closedRef.current, batch]);
            else discardClosed([batch]);
            setConfirm({
              title: `Couldn't bring back ${removed.name}`,
              body:
                failure !== undefined
                  ? describeError(failure)
                  : "It isn't set aside any more, so its chats are gone for good. Open its folder again to start over in it.",
              confirmLabel: "OK",
              acknowledge: true,
              run: () => undefined,
            });
            return;
          }
          const restored = back;
          projectsRef.current = sortProjects([...projectsRef.current.filter((entry) => entry.id !== restored.id), restored]);
          setProjects((current) => sortProjects([...current.filter((entry) => entry.id !== restored.id), restored]));
          commitClosed(projectRestored(closedRef.current, removed.id));
        }
        const list = await window.klein.listChats().catch(() => undefined);
        if (list !== undefined) setChats(list);
        const pairs = planReopen(entries, {
          open: tabsRef.current,
          chats: list,
          ...(removed !== undefined ? { removed: { id: removed.id, back } } : {}),
        });
        if (pairs.length === 0) {
          discardClosed([batch]);
          // The project is back with nothing to show in it: its group opens on a new chat.
          if (back !== undefined) {
            newTab(back.id);
            return;
          }
          if (batchId !== undefined) return;
          continue;
        }
        const source = tabsRef.current.find((tab) => tab.id === activeRef.current);
        const replace = replaceableDraft(source) ? source?.id : undefined;
        const next = replace !== undefined ? tabsRef.current.filter((tab) => tab.id !== replace) : tabsRef.current;
        commitTabs(
          placeReopened(
            next,
            pairs.map((pair) => ({
              tab: pair.tab,
              ...(pair.entry.groupIndex !== undefined ? { groupIndex: pair.entry.groupIndex } : {}),
            })),
            pinnedProjectIds(),
          ),
        );
        for (const connectionId of new Set(pairs.map((pair) => pair.tab.connectionId))) ensureProviders(connectionId);
        // The tab that was selected when they closed, if it came back; the batch's first otherwise.
        const front = (pairs.find((pair) => pair.entry.active) ?? pairs[0]!).tab;
        // Its chats wake only once selected, as after a relaunch.
        activate(front.id);
        return;
      }
    },
    [activate, commitClosed, commitTabs, discardClosed, ensureProviders, newTab, pinnedProjectIds],
  );

  /** Reopens run one at a time: a second Ctrl+Shift+T waits for the first, and takes the close before it. */
  const reopenQueue = useRef(oneAtATime());
  const reopenClosed = useCallback(
    (batchId?: string): Promise<void> => reopenQueue.current(() => reopenOne(batchId)),
    [reopenOne],
  );

  /** Forget a stored chat, once the user says so, and close the tab showing it if there is one. */
  const deleteChat = useCallback(
    (chatId: string, title: string) => {
      const tab = tabsRef.current.find((entry) => entry.chatId === chatId);
      closeTabs(
        tab !== undefined ? [tab.id] : [],
        () => {
          void window.klein.deleteChat(chatId).then(showKept, () => undefined);
          timelineSaves.forget(chatId);
          commitClosed(forgetChats(closedRef.current, new Set([chatId])));
          setChats((current) => current.filter((chat) => chat.id !== chatId));
        },
        (busy) =>
          busy > 0
            ? {
                title: "Delete this chat?",
                body: "The agent is still working. Deleting stops it and removes the chat, with its restore points, for good.",
                confirmLabel: "Stop and delete",
              }
            : {
                title: "Delete this chat?",
                body: `“${title}” and its restore points are deleted for good. This can't be undone.`,
                confirmLabel: "Delete chat",
              },
        "forget",
      );
    },
    [closeTabs, commitClosed, showKept],
  );

  const renameChat = useCallback((chatId: string, title: string) => {
    void window.klein.renameChat(chatId, title);
    setChats((current) =>
      current.map((chat) => (chat.id === chatId ? { ...chat, title } : chat)),
    );
    setTabs((current) =>
      current.map((tab) => (tab.chatId === chatId ? { ...tab, title } : tab)),
    );
  }, []);

  /**
   * Put a chat away, or bring it back. Its tab closes (asking first only if
   * its agent is working, which archiving stops); the chat stays under its
   * project's Archived, on the new-chat page.
   */
  const archiveChat = useCallback(
    (chatId: string, archived: boolean) => {
      const apply = () => {
        void window.klein.archiveChat(chatId, archived).catch(reportLaunch);
        setChats((current) =>
          current.map((chat) => {
            if (chat.id !== chatId) return chat;
            const { archived: _old, ...rest } = chat;
            return archived ? { ...rest, archived: true } : rest;
          }),
        );
      };
      if (!archived) {
        apply();
        return;
      }
      const tab = tabsRef.current.find((entry) => entry.chatId === chatId);
      // Reopen Closed Tab would bring it back as a tab while it is still archived.
      commitClosed(forgetChats(closedRef.current, new Set([chatId])));
      closeTabs(
        tab !== undefined ? [tab.id] : [],
        apply,
        tab !== undefined && isBusy(tab)
          ? () => ({
              title: "Archive this chat?",
              body: `${isHeld(tab) ? "Archiving drops its queued messages." : "Archiving stops the agent."} You can reopen this chat from Archived on the new chat page.`,
              confirmLabel: isHeld(tab) ? "Archive chat" : "Stop and archive",
            })
          : undefined,
        "forget",
      );
    },
    [closeTabs, commitClosed, reportLaunch],
  );

  // Changes from a phone have already taken effect in main. Keep open tabs in sync.
  useEffect(
    () =>
      window.klein.onChatChanged(({ chatId, pinned, archived, deleted, handoff, relocation }) => {
        if (fixture.current) return;
        const showing = tabsRef.current.filter((tab) => tab.chatId === chatId);
        // Its session may be replaced below; nothing folds under the old id after that.
        for (const { sessionId } of showing) if (sessionId !== undefined) flushSession.current(sessionId);
        if (relocation) {
          const { result, label } = relocation;
          const moved: TimelineItem = { kind: "notice", id: nextId(), level: "info", message: "Continuing on " + label + " in an isolated workspace." };
          const follow = (tab: Tab): Tab => tab.chatId !== chatId ? tab :
            bind(tab, result, [...(tab.items.length ? tab.items : initialTimeline(result)), moved]);
          tabsRef.current = tabsRef.current.map(follow);
          setTabs((current) => current.map(follow));
          for (const tab of showing) {
            if (result.modelDiscoverySupported) loadModels(tab.id, result.sessionId);
            void release.current(tab.id);
          }
          return;
        }
        if (handoff) {
          const { previousSessionId, result } = handoff;
          const id = nextId();
          const follow = (tab: Tab): Tab => {
            if (tab.chatId !== chatId || tab.sessionId !== previousSessionId || !tab.provider) return tab;
            const items = tab.items.length ? [...tab.items, handoffNotice(tab.provider, result.provider, id)] : tab.items;
            return bind(tab, result, items);
          };
          // The phone's prompt may arrive in the very next event batch.
          tabsRef.current = tabsRef.current.map(follow);
          setTabs((current) => current.map(follow));
          for (const tab of showing) {
            if (tab.sessionId === previousSessionId && result.modelDiscoverySupported) loadModels(tab.id, result.sessionId);
          }
          return;
        }
        if (deleted === true || archived === true) {
          if (deleted === true) timelineSaves.forget(chatId);
          commitClosed(forgetChats(closedRef.current, new Set([chatId])));
          removeTabs(new Set(showing.map((tab) => tab.id)), "forget");
          return;
        }
        if (pinned === undefined) return;
        for (const tab of showing) {
          if ((tab.pinned === true) !== pinned) commitTabs(pinTab(tabsRef.current, tab.id, pinned));
        }
      }),
    [commitClosed, commitTabs, loadModels, removeTabs],
  );

  const pinChat = useCallback((chatId: string, pinned: boolean) => {
    void window.klein.pinChat(chatId, pinned);
    setChats((current) => sortChats(current.map((chat) => {
      if (chat.id !== chatId) return chat;
      const { pinned: _old, ...rest } = chat;
      return pinned ? { ...rest, pinned: true } : rest;
    })));
  }, []);

  const togglePinTab = useCallback(
    (tabId: string) => {
      const tab = tabsRef.current.find((entry) => entry.id === tabId);
      if (!tab) return;
      const pinned = tab.pinned !== true;
      commitTabs(pinTab(tabsRef.current, tabId, pinned));
      if (tab.chatId !== undefined) pinChat(tab.chatId, pinned);
    },
    [commitTabs, pinChat],
  );

  /**
   * A subthread the user wants as a thread of its own (it grew into its own
   * piece of work): it leaves its starter, stops reporting back to it, and
   * may start threads itself.
   */
  const promoteTab = useCallback(
    (tabId: string) => {
      const tab = tabsRef.current.find((entry) => entry.id === tabId);
      if (tab?.startedBy === undefined) return;
      const from = tab.startedBy;
      commitTabs(
        tabsRef.current.map((entry) => {
          if (entry.id !== tabId) return entry;
          const { startedBy: _parent, ...rest } = entry;
          return rest;
        }),
      );
      if (tab.chatId === undefined) return;
      const chatId = tab.chatId;
      void window.klein.promoteThread(chatId);
      setChats((current) =>
        current.map((chat) => {
          if (chat.id !== chatId) return chat;
          const { startedBy: _parent, ...rest } = chat;
          return { ...rest, spawnedFrom: from };
        }),
      );
    },
    [commitTabs],
  );

  const togglePinProject = useCallback(
    (projectId: string) => {
      const project = projectsRef.current.find((entry) => entry.id === projectId);
      if (!project) return;
      const pinned = project.pinned !== true;
      void window.klein.pinProject(projectId, pinned);
      const update = (list: readonly Project[]): Project[] =>
        sortProjects(
          list.map((entry) => {
            if (entry.id !== projectId) return entry;
            const { pinned: _old, ...rest } = entry;
            return pinned ? { ...rest, pinned: true } : rest;
          }),
        );
      projectsRef.current = update(projectsRef.current);
      setProjects(update);
      commitTabs(pinProjectTabs(tabsRef.current, projectId, pinned, pinnedProjectIds()));
    },
    [commitTabs, pinnedProjectIds],
  );

  // ---- turn actions ---------------------------------------------------------------

  const addNotice = useCallback(
    (tabId: string, error: unknown, level: "warning" | "error" | "info" = "error") => {
      updateTab(tabId, (current) =>
        current.workflow !== undefined
          ? { ...current, workflow: withLogEntry(current.workflow, level, describeError(error)) }
          // A new-chat page shows no timeline: there it goes where its errors go,
          // rather than surfacing later in the chat it starts.
          : current.status === "draft"
            ? { ...current, error: describeError(error) }
          : {
              ...current,
              items: [...current.items, { ...notice(error, level === "info" ? "warning" : level), level }],
            },
      );
    },
    [updateTab],
  );

  /**
   * Its turn.steered event moves a queued prompt into the running turn; a turn that started first keeps it.
   * With `join` the turn is never stopped for it: it stays queued where the agent can't take it there.
   */
  const steerInto = useCallback(
    (tabId: string, sessionId: string, queuedTurnId: string, join: boolean) => {
      void window.klein.steerQueued(sessionId, queuedTurnId, join).then(
        (taken) => {
          if (!taken || !join) return;
          updateTab(tabId, (current) => current.running && current.queue.some((entry) => entry.turnId === queuedTurnId)
            ? { ...current, queue: current.queue.map((entry) => entry.turnId === queuedTurnId ? { ...entry, joining: true } : entry) }
            : current);
        },
        (error: unknown) => addNotice(tabId, describeError(error), "warning"),
      );
    },
    [addNotice, updateTab],
  );

  const sendPrompt = useCallback(
    async (
      tabId: string,
      input: PromptInput,
      { started, steer = false, join = false, awaitSteer = false }: { started?: Tab; steer?: boolean; join?: boolean; awaitSteer?: boolean } = {},
    ): Promise<{ steered?: boolean; steerError?: string }> => {
      // A draft's first message arrives before its new session has rendered.
      const tab = started ?? tabsRef.current.find((entry) => entry.id === tabId);
      if (!tab?.sessionId) return {};
      const sessionId = tab.sessionId;
      const id = turnId();
      // The conversation shows what was typed; quoted replies sit over it.
      const shown = input.shown ?? input.text;
      const references = input.references ?? [];
      const optimisticTitle = promptTitle(shown, input.attachments, references);
      const titledOptimistically = tab.title === "New chat";
      // While a turn runs the prompt waits in the queue; it joins the
      // conversation when its own turn starts. One held for an edit keeps the
      // ones behind it waiting too, with nothing running.
      const queued = tab.running || tab.queue.length > 0;
      const optimisticId = nextId();
      // Offline, the prompt is held and sent when the server is back; say so.
      const waiting =
        !tab.local
        && connectionsRef.current.find((entry) => entry.id === tab.connectionId)?.status !== "connected";
      updateTab(tabId, (current) =>
        queued
          ? {
              ...current,
              queue: enqueue(current.queue, {
                turnId: id,
                text: shown,
                attachments: input.attachments,
                ...(references.length > 0 ? { references } : {}),
                ...(input.from !== undefined ? { from: input.from } : {}),
              }),
            }
          : {
              ...current,
              items: [
                ...current.items,
                {
                  kind: "user",
                  id: optimisticId,
                  text: shown,
                  at: Date.now(),
                  turnId: id,
                  ...(input.attachments.length > 0 ? { attachments: input.attachments } : {}),
                  ...(references.length > 0 ? { references } : {}),
                  ...(input.from !== undefined ? { from: input.from } : {}),
                  ...(waiting ? { waiting } : {}),
                },
              ],
              running: true,
              ...(current.title === "New chat" ? { title: optimisticTitle } : {}),
            },
      );
      try {
        await window.klein.prompt(sessionId, {
          ...input,
          turnId: id,
          // Auto goes as null, so a level set earlier in the session is undone.
          effort: tab.effort,
          ...(tab.fastMode !== undefined ? { fastMode: tab.fastMode } : {}),
        });
      } catch (error) {
        updateTab(tabId, (current) => ({
          ...current,
          ...(queued
            ? { queue: current.queue.filter((entry) => entry.turnId !== id) }
            : {
                running: false,
                items: current.items.filter((item) => item.id !== optimisticId),
                ...(titledOptimistically && current.title === optimisticTitle
                  ? { title: "New chat" }
                  : {}),
              }),
        }));
        throw error;
      }
      // Straight into the running turn, as the queued row's Steer button does. Enter's `join` leaves the
      // message queued where that would stop the turn; if the turn ended first, it runs next either way.
      if ((steer || join) && (queued || (awaitSteer && tab.local))) {
        if (awaitSteer) {
          try {
            return { steered: await window.klein.steerQueued(sessionId, id) };
          } catch (error: unknown) {
            const steerError = describeError(error);
            addNotice(tabId, steerError, "warning");
            return { steered: false, steerError };
          }
        }
        steerInto(tabId, sessionId, id, join);
      }
      return awaitSteer ? { steered: false } : {};
    },
    [addNotice, steerInto, updateTab],
  );

  const send = useCallback(
    async (
      tabId: string,
      input: PromptInput,
      options?: { started?: Tab; steer?: boolean; join?: boolean },
    ): Promise<void> => {
      const tab = options?.started ?? tabsRef.current.find((entry) => entry.id === tabId);
      if (tab !== undefined && options?.started === undefined && mustHold(tab)) {
        const id = turnId();
        amendTab(tabId, (current) => holdPrompt(current, id, input, options?.steer));
        // Asleep, or its last start failed: sending wakes it.
        if (tab.status !== "live") restart(tabId);
        return;
      }
      if (tab?.handoff) {
        const blocked = handoffBlocker(tab);
        if (blocked || !tab.chatId || !tab.sessionId) throw new Error(blocked ?? "This chat is no longer running.");
        // Preserve recent partial replies and file changes even before the next
        // periodic timeline save. The workspace processes these requests in order.
        void saveTimeline(tab);
        const result = await start(tabId, {
          chatId: tab.chatId,
          connectionId: tab.connectionId,
          projectId: tab.projectId,
          provider: tab.handoff.provider,
          // The agent can enter a more restrictive mode on its own, e.g. plan mode.
          mode: tab.mode,
          ...(tab.handoff.model !== null ? { model: tab.handoff.model } : {}),
          handoff: { sessionId: tab.sessionId, hasAttachments: input.attachments.length > 0 },
        });
        if (!result) return;
      }
      await sendPrompt(tabId, input, options);
    },
    [amendTab, restart, saveTimeline, sendPrompt, start],
  );

  const releasing = useRef(new Set<string>());
  release.current = async (tabId) => {
    if (releasing.current.has(tabId)) return;
    releasing.current.add(tabId);
    try {
      await releaseHeld({
        read: () => tabsRef.current.find((entry) => entry.id === tabId),
        amend: (update) => amendTab(tabId, update),
        send: (input, options) => sendPrompt(tabId, input, options),
        failed: (error) => {
          addNotice(tabId, error);
          if (activeRef.current !== tabId) updateTab(tabId, (current) => ({ ...current, unread: true }));
        },
      });
    } finally {
      releasing.current.delete(tabId);
    }
  };

  const draftProvider = useCallback(
    (tab: Tab) => draftAgent(tab.provider, settings.defaultModel, providers[tab.connectionId], chats, tab.connectionId),
    [chats, providers, settings.defaultModel],
  );

  const draftModel = useCallback(
    (tab: Tab, provider = draftProvider(tab)) => provider === undefined
      ? tab.model
      : resolveDraftModel(tab.model, settings.defaultModel?.provider === provider ? settings.defaultModel.model : undefined,
          draftModels[`${tab.connectionId}:${provider}`]?.models),
    [draftModels, draftProvider, settings.defaultModel],
  );

  // Drafts and pending handoffs list models live: a probe session asks the agent
  // itself. Each agent and machine is asked once every few minutes, not on
  // every visit to a draft — a probe starts an agent — and a list already
  // shown stays up while a newer one is fetched.
  const activeDraftProvider = activeTab?.status === "draft" ? draftProvider(activeTab) : activeTab?.handoff?.provider;
  useEffect(() => {
    const activeTab = activeTabRef.current;
    if (!activeTab || activeDraftProvider === undefined) return;
    const key = `${activeTab.connectionId}:${activeDraftProvider}`;
    const tabId = activeTab.id;
    const provider = activeDraftProvider;
    // A default level this agent's model lacks goes back to Auto, as the picker shows.
    const fit = (found: ProviderModels) =>
      updateTab(tabId, (tab) => {
        if (tab.handoff?.provider === provider) {
          const { modelDiscoveryError: _error, ...selection } = tab.handoff;
          return { ...tab, handoff: {
            ...selection,
            models: found.models,
            effortSupported: found.effortSupported,
            ...fitModelSettings(selection, found.models, selection.model),
          } };
        }
        const preferred = settingsRef.current.defaultModel;
        // The default can change while another provider's probe is in flight.
        if (tab.status !== "draft" || tab.connectionId !== activeTab.connectionId
          || draftAgent(tab.provider, preferred, providersRef.current[tab.connectionId], chatsRef.current, tab.connectionId) !== provider) return tab;
        const model = resolveDraftModel(tab.model, preferred?.provider === provider ? preferred.model : undefined, found.models);
        return { ...tab, ...fitModelSettings(tab, found.models, model) };
      });
    const known = draftModels[key];
    if (known && Date.now() - (probedAt.current.get(key) ?? -Infinity) < PROBE_TTL_MS) {
      fit(known);
      return;
    }
    // The workspace shares in-flight probes, including across two handoffs
    // to the same agent in different tabs.
    probedAt.current.set(key, Date.now());
    setDraftModelErrors((errors) => {
      const { [key]: _stale, ...rest } = errors;
      return rest;
    });
    setProbing((busy) => ({ ...busy, [key]: (busy[key] ?? 0) + 1 }));
    void window.klein
      .probeModels(activeTab.connectionId, activeDraftProvider, activeTab.projectId)
      .then(
        (found) => {
          setDraftModels((cache) => ({ ...cache, [key]: found }));
          fit(found);
        },
        // Kept, so the model menu says why there's nothing to pick rather than that there's nothing.
        (error: unknown) => {
          probedAt.current.delete(key);
          setDraftModelErrors((errors) => ({ ...errors, [key]: describeError(error) }));
          updateTab(tabId, (tab) => tab.handoff?.provider === provider
            ? { ...tab, handoff: { ...tab.handoff, models: [], modelDiscoveryError: describeError(error) } }
            : tab);
        },
      )
      .finally(() =>
        setProbing((busy) => {
          const { [key]: count = 1, ...rest } = busy;
          return count > 1 ? { ...rest, [key]: count - 1 } : rest;
        }),
      );
  }, [activeTab?.id, activeTab?.status, activeTab?.connectionId, activeTab?.projectId, activeDraftProvider, probeNonce]);

  const activeDraftModel = activeTab?.status === "draft" ? draftModel(activeTab, activeDraftProvider) : null;
  // Speculatively pre-warm a local core standby/daemon or remote session while
  // the user composes a message on a draft tab so Enter hits an already-warm provider.
  useEffect(() => {
    const activeTab = activeTabRef.current;
    if (fixture.current || !activeTab || activeTab.status !== "draft" || activeDraftProvider === undefined || !activeTab.projectId || activeTab.projectId === NO_PROJECT) {
      return undefined;
    }
    if (typeof window.klein.warmSession !== "function") return undefined;
    const req = {
      connectionId: activeTab.connectionId,
      provider: activeDraftProvider,
      projectId: activeTab.projectId,
      ...(activeTab.draftMode !== undefined ? { mode: activeTab.draftMode } : {}),
      ...(activeDraftModel !== null ? { model: activeDraftModel } : {}),
      effort: activeTab.effort,
    };
    const timer = window.setTimeout(() => {
      void window.klein.warmSession(req).catch(() => false);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [
    activeTab?.id,
    activeTab?.status,
    activeTab?.connectionId,
    activeTab?.projectId,
    activeTab?.draftMode,
    activeDraftModel,
    activeTab?.effort,
    activeDraftProvider,
  ]);

  const draftRequest = useCallback((tab: Tab, provider: ProviderId) => {
    // No worktree where there can't be one (not a repository, nothing
    // committed) — the default included. Unknown yet, main says why.
    const folder = gitRef.current?.key === targetKey({ projectId: tab.projectId }) ? gitRef.current.status : null;
    const worktree =
      tab.connectionId === LOCAL_CONNECTION_ID
      && tab.projectId !== NO_PROJECT
      && (tab.isolate ?? settings.worktreeByDefault)
      && worktreeBlocker(folder) === undefined;
    const model = draftModel(tab, provider);
    const startRequest: StartSessionRequest = {
      ...(tab.executionHint && { execution: tab.executionHint }),
      provider,
      projectId: tab.projectId,
      connectionId: tab.connectionId,
      ...(model !== null ? { model } : {}),
      ...(worktree || (tab.isolate && !tab.local) ? { worktree: true } : {}),
      // Started in the picked mode, so a server that refuses the default
      // still starts; it answers with the mode it allows when it differs.
      ...(tab.draftMode !== undefined ? { mode: tab.draftMode } : {}),
      ...(tab.startedBy !== undefined ? { startedBy: tab.startedBy } : {}),
      ...(tab.spawnedFrom !== undefined ? { spawnedFrom: tab.spawnedFrom } : {}),
      ...(tab.petStudio !== undefined ? { petStudio: tab.petStudio } : {}),
    };
    return { startRequest, model };
  }, [draftModel, settings.worktreeByDefault]);

  /** A draft's first message starts its session and sends the first turn in one IPC. */
  const sendFromDraft = useCallback(
    async (tabId: string, input: PromptInput): Promise<void | false> => {
      const tab = tabsRef.current.find((entry) => entry.id === tabId);
      const provider = tab !== undefined ? draftProvider(tab) : undefined;
      if (tab === undefined || provider === undefined) return false;
      const { startRequest, model } = draftRequest(tab, provider);
      const models = draftModels[`${tab.connectionId}:${provider}`]?.models ?? null;
      const draftClId = `draft:${tabId}`;
      const hasDraftChecklist = checklistsRef.current[draftClId] !== undefined;

      // Single-IPC fast path: start session, adopt draft checklist/attachments,
      // and dispatch first prompt in one round-trip (1 RTT remote via initialPrompt).
      if (typeof window.klein.startAndPrompt === "function") {
        const markStarting = (current: Tab): Tab => {
          const { error: _dropped, lost: _lost, expired: _expired, ...rest } = current;
          return { ...rest, status: "starting", ended: false, provider };
        };
        tabsRef.current = tabsRef.current.map((entry) => (entry.id === tabId ? markStarting(entry) : entry));
        updateTab(tabId, markStarting);

        const id = turnId();
        const shown = input.shown ?? input.text;
        const references = input.references ?? [];
        const optimisticTitle = promptTitle(shown, input.attachments, references);
        const optimisticId = nextId();
        const preChoices = fitModelSettings(tab, models, model);

        let combined: Awaited<ReturnType<typeof window.klein.startAndPrompt>> | undefined;
        let unsupported = false;
        try {
          combined = await window.klein.startAndPrompt({
            start: startRequest,
            input: {
              ...input,
              turnId: id,
              effort: preChoices.effort,
              ...(preChoices.fastMode !== undefined ? { fastMode: preChoices.fastMode } : {}),
            },
            ...(input.attachments.length > 0 ? { draftId: draftAttachmentsId(tabId) } : {}),
            ...(hasDraftChecklist ? { draftChecklistId: draftClId } : {}),
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (
            message.includes("No handler registered for 'session:start-and-prompt'")
            || message.includes("This action needs a newer Klein background service.")
          ) {
            unsupported = true;
          } else {
            if (!tabsRef.current.some((entry) => entry.id === tabId)) return false;
            updateTab(tabId, (current) => ({
              ...current,
              status: "draft",
              error: describeError(error),
              prefill: {
                text: shown,
                ...(references.length > 0 ? { references } : {}),
                nonce: Date.now(),
              },
            }));
            return false;
          }
        }

        if (!unsupported && combined !== undefined) {
          const { result, adopted, promptError } = combined;
          if (!tabsRef.current.some((entry) => entry.id === tabId)) {
            buffered.current.delete(result.sessionId);
            void window.klein.closeSession(result.sessionId);
            refreshChats();
            return undefined;
          }

          draftTexts.current.delete(tabId);
          const choices = fitModelSettings(tab, models, model ?? result.model ?? null);
          if (!result.effortSupported) choices.effort = null;
          const waiting =
            !result.local
            && connectionsRef.current.find((entry) => entry.id === result.connectionId)?.status !== "connected";
          const sentAttachments = adopted ?? input.attachments;
          const rebind = (current: Tab): Tab => {
            const fresh = bind(current, result);
            const extraNotices: TimelineItem[] = [];
            if (model !== null && model !== result.model && !result.modelChangeSupported) {
              extraNotices.push(
                notice(`${PROVIDER_LABELS[provider]} can't switch models, so this chat runs on its default model.`, "warning"),
              );
            }
            if (promptError !== undefined) {
              extraNotices.push(notice(promptError, "error"));
              return {
                ...fresh,
                ...choices,
                ...(models !== null ? { models } : {}),
                running: false,
                items: [...fresh.items, ...extraNotices],
                prefill: {
                  text: shown,
                  ...(references.length > 0 ? { references } : {}),
                  nonce: Date.now(),
                },
              };
            }
            const userItem = {
              kind: "user",
              id: optimisticId,
              text: shown,
              at: Date.now(),
              turnId: id,
              ...(sentAttachments.length > 0 ? { attachments: sentAttachments } : {}),
              ...(references.length > 0 ? { references } : {}),
              ...(input.from !== undefined ? { from: input.from } : {}),
              ...(waiting ? { waiting } : {}),
            } satisfies TimelineItem;
            return {
              ...fresh,
              ...choices,
              ...(models !== null ? { models } : {}),
              running: true,
              title: fresh.title === "New chat" ? optimisticTitle : fresh.title,
              ...bindFirstPrompt(fresh, userItem, extraNotices),
            };
          };

          const held = buffered.current.get(result.sessionId);
          if (held) buffered.current.delete(result.sessionId);
          const active = activeRef.current === tabId;
          const applyBound = (current: Tab): Tab => {
            const next = rebind(current);
            return held ? applyEventsToTab(next, held, active) : next;
          };
          tabsRef.current = tabsRef.current.map((entry) => (entry.id === tabId ? applyBound(entry) : entry));
          setTabs((current) => current.map((entry) => (entry.id === tabId ? applyBound(entry) : entry)));
          if (result.setup?.runId !== undefined) watchSetup(tabId, result.setup.runId);
          if (result.modelDiscoverySupported) {
            const sid = result.sessionId;
            window.setTimeout(() => {
              if (tabsRef.current.some((entry) => entry.id === tabId && entry.sessionId === sid)) {
                loadModels(tabId, sid);
              }
            }, 600);
          }
          if (tabsRef.current.find((entry) => entry.id === tabId)?.pinned === true) {
            void window.klein.pinChat(result.chatId, true).then(refreshChats, () => undefined);
          } else {
            window.setTimeout(refreshChats, 600);
          }
          return;
        }
      }

      // Fallback for older background services without `session:start-and-prompt`.
      const result = await start(tabId, startRequest, { deferDiscovery: true });
      if (result === undefined) {
        updateTab(tabId, (current) => ({
          ...current,
          prefill: { text: input.shown ?? input.text, nonce: Date.now() },
        }));
        return false;
      }
      if (hasDraftChecklist) {
        await window.klein.checklists.adopt(draftClId, result.chatId).catch(() => undefined);
      }
      draftTexts.current.delete(tabId);
      if (model !== null && model !== result.model && !result.modelChangeSupported) {
        updateTab(tabId, (current) => ({
          ...current,
          items: [
            ...current.items,
            notice(`${PROVIDER_LABELS[provider]} can't switch models, so this chat runs on its default model.`, "warning"),
          ],
        }));
      }
      if (model !== null && model !== result.model && result.modelChangeSupported) {
        updateTab(tabId, (current) => ({ ...current, model }));
        void window.klein.setModel(result.sessionId, model).catch((error: unknown) => {
          updateTab(tabId, (current) => ({
            ...current,
            model: result.model ?? null,
            items: [...current.items, notice(error, "warning")],
          }));
        });
      }
      const choices = fitModelSettings(tab, models, model ?? result.model ?? null);
      if (!result.effortSupported) choices.effort = null;
      updateTab(tabId, (current) => ({ ...current, ...choices }));
      let adopted: Attachment[] = [];
      try {
        adopted = input.attachments.length > 0
          ? await window.klein
            .adoptAttachments(draftAttachmentsId(tabId), result.sessionId, input.attachments)
            .catch((error: unknown) => {
              for (const attachment of input.attachments) {
                void window.klein.discardAttachment(draftAttachmentsId(tabId), attachment).catch(() => undefined);
              }
              throw error;
            })
          : input.attachments;
        await send(tabId, { ...input, attachments: adopted }, { started: { ...bind(tab, result), ...choices } });
      } catch (error) {
        for (const attachment of adopted) {
          void window.klein.discardAttachment(result.chatId, attachment).catch(() => undefined);
        }
        updateTab(tabId, (current) => ({
          ...current,
          items: [...current.items, notice(error, "error")],
          prefill: { text: input.shown ?? input.text, nonce: Date.now() },
        }));
      }
    },
    [draftRequest, draftModels, draftProvider, loadModels, refreshChats, send, start, updateTab, watchSetup],
  );

  const cancelQueued = useCallback(
    (tabId: string, queuedTurnId: string) => {
      const tab = tabsRef.current.find((entry) => entry.id === tabId);
      const held = tab?.queue.find((entry) => entry.turnId === queuedTurnId && isUnsent(entry));
      if (held !== undefined) {
        amendTab(tabId, (current) => ({ ...current, queue: current.queue.filter((entry) => entry.turnId !== queuedTurnId) }));
        for (const file of held.attachments) void window.klein.discardAttachment(tab?.chatId ?? "", file).catch(() => undefined);
        return;
      }
      if (!tab?.sessionId) return;
      // Its QUEUE_CANCELED event takes it off the queue; a turn that started
      // first stays, to join the conversation.
      void window.klein.cancelQueued(tab.sessionId, queuedTurnId).catch(() => undefined);
    },
    [amendTab],
  );

  // The merge card asks the agent to resolve conflicts by dropping a draft in the composer.
  useEffect(() => {
    const onPrefill = (event: Event) => {
      const text = (event as CustomEvent<PrefillDetail>).detail?.text;
      const tabId = activeRef.current;
      if (tabId === undefined || typeof text !== "string" || text.trim() === "") return;
      updateTab(tabId, (current) => ({ ...current, prefill: { text, nonce: Date.now() } }));
    };
    window.addEventListener(PREFILL_EVENT, onPrefill);
    return () => window.removeEventListener(PREFILL_EVENT, onPrefill);
  }, [updateTab]);

  /** A prefill is the composer's once it is there; a remount mustn't bring it back. */
  const clearPrefill = useCallback(
    (tabId: string) =>
      updateTab(tabId, (current) => {
        if (current.prefill === undefined) return current;
        const { prefill: _applied, ...rest } = current;
        return rest;
      }),
    [updateTab],
  );

  /** The match a chat was opened at has been shown, or isn't there to show. */
  const clearFound = useCallback(
    (tabId: string) =>
      updateTab(tabId, (current) => {
        if (current.found === undefined) return current;
        const { found: _shown, ...rest } = current;
        return rest;
      }),
    [updateTab],
  );

  const retryLast = useCallback(
    (tabId: string) => {
      const tab = tabsRef.current.find((entry) => entry.id === tabId);
      if (!tab?.sessionId || tab.running) return;
      const sessionId = tab.sessionId;
      const id = turnId();
      updateTab(tabId, (current) => {
        const items = [...current.items];
        for (let i = items.length - 1; i >= 0; i -= 1) {
          const item = items[i];
          if (item === undefined || item.kind !== "user") continue;
          const { turnEndedAt: _cleared, turnOutcome: _outcome, ...rest } = item;
          // The retry snapshots files the first attempt already edited, so
          // restoring to before the prompt keeps going back to its first turn.
          const first = item.restoreTurnId ?? item.turnId;
          items[i] = { ...rest, at: Date.now(), turnId: id, ...(first !== undefined ? { restoreTurnId: first } : {}) };
          break;
        }
        return { ...current, items, running: true };
      });
      void window.klein.retry(sessionId, id, tab.effort, tab.fastMode).catch((error: unknown) => {
        updateTab(tabId, (current) => ({
          ...current,
          running: false,
          items: [
            ...current.items,
            {
              kind: "notice",
              id: nextId(),
              level: "error",
              message: error instanceof Error ? error.message : String(error),
            },
          ],
        }));
      });
    },
    [updateTab],
  );

  /** The card settles once the agent has the answer; a lost answer reopens it with the reason. */
  const respondPermission = useCallback(
    async (
      tabId: string,
      requestId: string,
      allow: boolean,
      scope: "once" | "session" | "project",
      answers?: Record<string, string[]>,
    ) => {
      const tab = tabsRef.current.find((entry) => entry.id === tabId);
      // Klein's own question (where to publish a site) is answered to Klein, not the agent.
      if (answerSiteQuestion(tab, requestId, allow, answers, updateTab)) return;
      const sessionId = tab?.sessionId;
      if (sessionId === undefined) return;
      // A card already settled (its turn ended, or it was answered) takes no second answer.
      const pending = tab?.items.some(
        (item) => item.kind === "permission" && item.request.id === requestId && item.resolved === undefined,
      );
      if (!pending) return;
      updateTab(tabId, (tab) => ({
        ...tab,
        items: resolvePermission(tab.items, requestId, { responding: true }),
      }));
      try {
        if (scope === "project") await window.klein.allowInProject(sessionId, requestId);
        else {
          await window.klein.respondPermission(sessionId, requestId, {
            behavior: allow ? "allow" : "deny",
            scope,
            ...(answers !== undefined ? { answers } : {}),
          });
        }
        updateTab(tabId, (tab) => ({
          ...tab,
          // A no-op when permission.resolved already settled it.
          items: resolvePermission(
            tab.items,
            requestId,
            {
              resolved: allow ? "allow" : "deny",
              ...(allow ? { scope } : {}),
              ...(answers !== undefined ? { answers } : {}),
            },
            true,
          ).map((item) =>
            // The agent only heard "once"; the card says what was chosen.
            scope === "project" && item.kind === "permission" && item.request.id === requestId && item.resolved === "allow"
              ? { ...item, scope }
              : item,
          ),
        }));
      } catch (error) {
        updateTab(tabId, (tab) => ({
          ...tab,
          items: [
            ...tab.items.map((item) =>
              item.kind === "permission" && item.request.id === requestId && item.responding === true
                ? { ...item, responding: false }
                : item,
            ),
            { kind: "notice", id: nextId(), level: "warning", message: describeError(error) },
          ],
        }));
      }
    },
    [updateTab],
  );

  const changeMode = useCallback(
    (tabId: string, mode: PermissionMode) => {
      const tab = tabsRef.current.find((entry) => entry.id === tabId);
      if (tab?.status === "draft") {
        // It may not have started for want of this very choice.
        updateTab(tabId, (current) => ({ ...withoutError(current), draftMode: mode }));
        return;
      }
      // It couldn't start, maybe for want of a permission its machine allows: it tries again with this one.
      if (tab?.status === "error" && tab.chatId !== undefined && tab.provider !== undefined) {
        updateTab(tabId, (current) => ({ ...current, mode }));
        void start(tabId, { provider: tab.provider, projectId: tab.projectId, connectionId: tab.connectionId, chatId: tab.chatId, mode });
        return;
      }
      if (!tab?.sessionId) return;
      const previous = tab.mode;
      updateTab(tabId, (current) => ({ ...current, mode }));
      void window.klein.setPermissionMode(tab.sessionId, mode).catch((error: unknown) => {
        updateTab(tabId, (current) => current.sessionId !== tab.sessionId ? current : ({
          ...current,
          mode: previous,
          items: [...current.items, notice(error, "warning")],
        }));
      });
    },
    [start, updateTab],
  );

  const changeModel = useCallback(
    (tabId: string, model: string) => {
      const tab = tabsRef.current.find((entry) => entry.id === tabId);
      if (!tab?.sessionId || tab.status !== "live") return;
      if (tab.handoff) {
        updateTab(tabId, (current) => current.handoff ? {
          ...current,
          handoff: { ...current.handoff, model, ...fitModelSettings(current.handoff, current.handoff.models, model) },
        } : current);
        return;
      }
      setLiveModel(tab, model);
    },
    [setLiveModel, updateTab],
  );

  const changeEffort = useCallback(
    (tabId: string, effort: ReasoningEffort | null) => {
      updateTab(tabId, (current) => {
        if (current.status === "starting") return current;
        return current.handoff
          ? { ...current, handoff: { ...current.handoff, effort } }
          : { ...current, effort };
      });
    },
    [updateTab],
  );

  const changeFastMode = useCallback(
    (tabId: string, fastMode: boolean) => {
      updateTab(tabId, (current) => {
        if (current.status === "starting") return current;
        // Pin the draft to Codex even when it was selected implicitly.
        if (current.status === "draft") return { ...current, provider: "codex", fastMode };
        if ((current.handoff ?? current).provider !== "codex") return current;
        return current.handoff
          ? { ...current, handoff: { ...current.handoff, fastMode } }
          : { ...current, fastMode };
      });
    },
    [updateTab],
  );

  /** An action on a tab failed: say why where that tab shows it, a workflow's included. */
  const report = useCallback(
    (tabId: string, error: unknown) => {
      if (tabsRef.current.find((entry) => entry.id === tabId)?.workflow === undefined) {
        addNotice(tabId, describeError(error), "warning");
        return;
      }
      updateTab(tabId, (current) =>
        current.workflow === undefined
          ? current
          : { ...current, workflow: noteWorkflow(current.workflow, describeError(error)) },
      );
    },
    [addNotice, updateTab],
  );

  const interrupt = useCallback(
    (tabId: string) => {
      const sessionId = tabsRef.current.find((tab) => tab.id === tabId)?.sessionId;
      if (sessionId !== undefined) {
        // Stop often lands just as the turn ends, and then there's nothing left to stop.
        window.klein.interrupt(sessionId).catch((error: unknown) => {
          if (tabsRef.current.find((tab) => tab.id === tabId)?.running) addNotice(tabId, describeError(error));
        });
      }
    },
    [addNotice],
  );

  /**
   * Its turn.steered event moves it from the queue into the running turn; a turn that started first keeps it.
   * One a Stop left waiting starts a turn of its own.
   */
  const steerQueued = useCallback(
    (tabId: string, queuedTurnId: string) => {
      const tab = tabsRef.current.find((entry) => entry.id === tabId);
      if (tab?.sessionId) steerInto(tabId, tab.sessionId, queuedTurnId, tab.joinsTurns === true);
    },
    [steerInto],
  );

  /** Take a queued prompt off the queue and back into the composer, files and quotes too, where it can't be edited in its row. */
  const takeBackQueued = useCallback(
    (tabId: string, queuedTurnId: string) => {
      const tab = tabsRef.current.find((entry) => entry.id === tabId);
      const entry = tab?.queue.find((queued) => queued.turnId === queuedTurnId);
      if (!tab?.sessionId || entry === undefined) return;
      // The row stays until the cancel's own event takes it off the queue:
      // if the turn starts first, it's what puts the prompt in the conversation.
      void window.klein.editQueued(tab.sessionId, queuedTurnId).then(
        (back) => {
          if (back === null) return;
          if (back.problem !== undefined) {
            const files = entry.attachments.length === 1 ? "Its file" : `Its ${entry.attachments.length} files`;
            addNotice(tabId, `${files} couldn't come back to the composer: ${back.problem}`, "warning");
          }
          updateTab(tabId, (current) => ({
            ...current,
            prefill: {
              text: entry.text,
              ...(back.attachments.length > 0 ? { attachments: back.attachments } : {}),
              ...(entry.references !== undefined ? { references: entry.references } : {}),
              nonce: Date.now(),
            },
          }));
        },
        (error: unknown) => addNotice(tabId, describeError(error), "warning"),
      );
    },
    [addNotice, updateTab],
  );

  /**
   * Edit a queued prompt in its row: hold it there until it's saved or let go.
   * A server too old for that hands it back to the message box instead.
   */
  const holdQueued = useCallback(
    async (tabId: string, queuedTurnId: string, held: boolean): Promise<boolean> => {
      const tab = tabsRef.current.find((entry) => entry.id === tabId);
      if (tab?.queue.some((entry) => entry.turnId === queuedTurnId && isUnsent(entry))) {
        amendTab(tabId, (current) => (held ? editUnsent(current, queuedTurnId) : letEditGo(current, queuedTurnId, Date.now())));
        if (!held) void release.current(tabId);
        return true;
      }
      if (!tab?.sessionId) return false;
      try {
        return await window.klein.holdQueued(tab.sessionId, queuedTurnId, held);
      } catch {
        if (held) takeBackQueued(tabId, queuedTurnId);
        return false;
      }
    },
    [amendTab, takeBackQueued],
  );

  const editQueued = useCallback(
    async (tabId: string, queuedTurnId: string, input: PromptInput): Promise<boolean> => {
      const tab = tabsRef.current.find((entry) => entry.id === tabId);
      if (tab?.queue.some((entry) => entry.turnId === queuedTurnId && isUnsent(entry))) {
        amendTab(tabId, (current) => letEditGo(current, queuedTurnId, Date.now(), input));
        void release.current(tabId);
        return true;
      }
      if (!tab?.sessionId) throw new Error("This chat isn't running.");
      const saved = await window.klein.replaceQueued(tab.sessionId, queuedTurnId, input);
      if (saved) {
        updateTab(tabId, (current) => ({
          ...current,
          queue: current.queue.map((entry) => {
            if (entry.turnId !== queuedTurnId) return entry;
            const { references: _before, ...rest } = entry;
            return { ...rest, text: input.shown ?? input.text, ...(input.references !== undefined ? { references: input.references } : {}) };
          }),
        }));
      }
      return saved;
    },
    [amendTab, updateTab],
  );

  /** Its turn started, or it was taken off the queue, before its new words were saved. */
  const queuedEditMissed = useCallback(
    (tabId: string, text: string, references: readonly Reference[]) => {
      addNotice(tabId, "The queued message you were editing left the queue before you saved it. Your edited text is in the message box.", "warning");
      updateTab(tabId, (current) => ({
        ...current,
        prefill: { text, ...(references.length > 0 ? { references: [...references] } : {}), nonce: Date.now() },
      }));
    },
    [addNotice, updateTab],
  );

  const targetOf = useCallback((tab: Tab | undefined): DirTarget | null => {
    if (tab?.workflow !== undefined) {
      return tab.workflow.runId !== undefined
        ? { projectId: tab.projectId, workflowId: tab.workflow.runId }
        : { projectId: tab.projectId };
    }
    if (!tab?.local) return null;
    if (tab.projectId === NO_PROJECT) {
      return tab.chatId === undefined ? null : { projectId: NO_PROJECT, chatId: tab.chatId };
    }
    // A draft moved here from a server may still name a folder there until one is picked.
    const project = projectsRef.current.find((entry) => entry.id === tab.projectId);
    if (!project || (project.connectionId !== undefined && !tab.execution)) return null;
    return { projectId: tab.projectId, ...(tab.chatId !== undefined ? { chatId: tab.chatId } : {}) };
  }, []);

  // The document pane: PDFs and local HTML beside the chat (document-host.ts).
  const documents = useDocumentHost({
    activeTab,
    tabIdsKey,
    current: () => {
      const tab = tabsRef.current.find((entry) => entry.id === activeRef.current);
      const project = projectsRef.current.find((entry) => entry.id === tab?.projectId);
      return { tab, target: targetOf(tab), folder: tab?.execution?.cwd ?? tab?.worktree?.path ?? tab?.scratchDir ?? project?.path };
    },
    updateTab,
    show: useCallback(() => setSidePanel("document"), []),
    shown: booted && sidePanel === "document",
  });

  /** The tab's folder, or a file in it, in the editor; a failure shows in the chat, or the workflow's log. */
  const openFile = useCallback(
    (tabId: string, path?: string, link?: FileLinkAction) => {
      const target = targetOf(tabsRef.current.find((entry) => entry.id === tabId));
      if (target === null) return;
      // Local HTML and PDF links open beside the chat. Explicit editor and system actions bypass the pane.
      if (path !== undefined && link === "open" && documents.openLink(path, target)) return;
      if (path !== undefined) path = withoutPage(path);
      const opened =
        path === undefined
          ? window.klein.openInEditor(target)
          : link !== undefined
            ? window.klein.openFileLink(target, path, link)
            : window.klein.openInEditor(target, path);
      void opened.catch(reportLaunch);
    },
    [reportLaunch, targetOf, documents.openLink],
  );

  const openReview = useCallback((tab: SidePanelTab = "review") => {
    setSidePanel(tab);
    setSideRefresh((value) => value + 1);
  }, []);

  /**
   * After the chat's files went back to before `restoreTurnId`: every changes
   * card from that prompt on is reverted, and the notice offers to undo it
   * until the next message (only the newest restore can be undone).
   */
  const markRestored = useCallback(
    (tabId: string, restoreTurnId: string, message: string) => {
      updateTab(tabId, (current) => {
        const at = current.items.findIndex((item) => isPromptOf(item, restoreTurnId));
        const reverted: string[] = [];
        const items = current.items.map((item, index) => {
          if (item.kind !== "changes" || item.reverted || (at >= 0 && index <= at)) return item;
          reverted.push(item.turnId);
          return { ...item, reverted: true };
        });
        return {
          ...current,
          items: [
            ...items.map(withoutUndo),
            { kind: "notice" as const, id: nextId(), level: "info" as const, message, undoTurns: reverted },
          ],
        };
      });
      setSideRefresh((value) => value + 1);
    },
    [updateTab],
  );

  /**
   * Say which files restoring the chat to before a turn puts back, and what
   * that overwrites; `run` goes ahead on yes, `empty` instead when no file
   * would change. The tab shows the restore as busy throughout.
   */
  const confirmRestore = useCallback(
    (
      tabId: string,
      restoreTurnId: string,
      ask: { title: string; confirmLabel: string; run: () => Promise<void>; empty: () => void },
    ) => {
      const tab = tabsRef.current.find((entry) => entry.id === tabId);
      if (!tab?.chatId || tab.restoring !== undefined) return;
      const chatId = tab.chatId;
      const userIndex = tab.items.findIndex((item) => isPromptOf(item, restoreTurnId));
      const later = tab.items.slice(userIndex + 1).some((item) => item.kind === "user");
      const setRestoring = (restoring: boolean) =>
        updateTab(tabId, ({ restoring: _was, ...current }) =>
          restoring ? { ...current, restoring: restoreTurnId } : current,
        );
      setRestoring(true);
      void window.klein
        .planRestore(chatId, restoreTurnId)
        .then((plan) => {
          if (plan.files.length === 0) {
            ask.empty();
            return;
          }
          const edited = new Set(plan.edited);
          const count = plan.files.length === 1 ? "This file goes" : `These ${plan.files.length} files go`;
          const body = [
            later
              ? `${count} back to how they were before this message, undoing what it and every later message did to them.`
              : `${count} back to how they were before this message ran.`,
            edited.size > 0
              ? `${edited.size === 1 ? "One was" : `${edited.size} were`} edited since, outside this chat; those edits go too.`
              : "",
            plan.othersWorking
              ? "Another chat is working in this folder right now; its changes to these files are undone too."
              : "",
            "Other files and the conversation stay as they are.",
          ]
            .filter(Boolean)
            .join(" ");
          setConfirm({
            title: ask.title,
            body,
            list: plan.files.map((path) => (edited.has(path) ? `${path}  (edited since)` : path)),
            confirmLabel: ask.confirmLabel,
            danger: true,
            run: () => {
              setRestoring(true);
              void ask
                .run()
                .catch((error: unknown) => addNotice(tabId, describeError(error)))
                .finally(() => setRestoring(false));
            },
          });
        })
        .catch((error: unknown) => addNotice(tabId, describeError(error)))
        .finally(() => setRestoring(false));
    },
    [addNotice, updateTab],
  );

  /**
   * Put the files back as they were before a turn, after saying which ones
   * and what that overwrites. Only files the chat's turns changed from that
   * one on go back, so every changes card from that turn on is marked
   * reverted; the notice offers to undo it until the next message.
   */
  const restoreTurn = useCallback(
    (tabId: string, restoreTurnId: string) => {
      const tab = tabsRef.current.find((entry) => entry.id === tabId);
      if (!tab?.chatId) return;
      const chatId = tab.chatId;
      const userIndex = tab.items.findIndex((item) => isPromptOf(item, restoreTurnId));
      const later = tab.items.slice(userIndex + 1).some((item) => item.kind === "user");
      confirmRestore(tabId, restoreTurnId, {
        title: "Restore files?",
        confirmLabel: "Restore files",
        run: async () => {
          await window.klein.restoreCheckpoint(chatId, restoreTurnId);
          markRestored(tabId, restoreTurnId, "Files restored to how they were before that message.");
        },
        empty: () =>
          setConfirm({
            title: "Nothing to restore",
            body: later
              ? "This message and the ones after it didn't leave any file changed."
              : "This message didn't leave any file changed.",
            confirmLabel: "OK",
            acknowledge: true,
            run: () => undefined,
          }),
      });
    },
    [confirmRestore, markRestored],
  );

  /** Put back what the chat's last restore overwrote, and un-revert its changes cards. */
  const setReplySummary = useCallback(
    (tabId: string, itemId: string, summary: ReplySummary | undefined) =>
      updateTab(tabId, (tab) => ({
        ...tab,
        items: tab.items.map((item) => {
          if (item.id !== itemId || item.kind !== "assistant") return item;
          const { summary: _old, ...rest } = item;
          return summary !== undefined ? { ...rest, summary } : rest;
        }),
      })),
    [updateTab],
  );

  const undoRestore = useCallback(
    (tabId: string, noticeId: string) => {
      const tab = tabsRef.current.find((entry) => entry.id === tabId);
      if (!tab?.chatId || tab.restoring !== undefined) return;
      const chatId = tab.chatId;
      const busy = (on: boolean) =>
        updateTab(tabId, ({ restoring: _was, ...current }) => (on ? { ...current, restoring: "undo" } : current));
      const run = () => {
        busy(true);
        void window.klein
          .undoRestore(chatId)
          .then(() => {
            updateTab(tabId, (current) => {
              const notice = current.items.find((item) => item.id === noticeId);
              const turns = new Set(notice?.kind === "notice" ? (notice.undoTurns ?? []) : []);
              return {
                ...current,
                items: [
                  ...current.items.map((item) => {
                    if (item.kind === "changes" && turns.has(item.turnId)) return { ...item, reverted: false };
                    return item.id === noticeId ? withoutUndo(item) : item;
                  }),
                  {
                    kind: "notice" as const,
                    id: nextId(),
                    level: "info" as const,
                    message: "Restore undone; the files are back as they were before it.",
                  },
                ],
              };
            });
            setSideRefresh((value) => value + 1);
          })
          .catch((error: unknown) => addNotice(tabId, describeError(error)))
          .finally(() => busy(false));
      };
      // Undoing puts the restored files back wholesale; say so when some were edited since.
      busy(true);
      void window.klein.planUndoRestore(chatId).then(
        (edited) => {
          busy(false);
          if (edited.length === 0) return run();
          setConfirm({
            title: "Undo the restore?",
            body:
              edited.length === 1
                ? "This file was edited after the restore. Undoing it puts the file back as it was before the restore, and that edit goes."
                : `These ${edited.length} files were edited after the restore. Undoing it puts them back as they were before the restore, and those edits go.`,
            list: edited,
            confirmLabel: "Undo restore",
            danger: true,
            run,
          });
        },
        (error: unknown) => {
          busy(false);
          addNotice(tabId, describeError(error));
        },
      );
    },
    [addNotice, updateTab],
  );

  const openForkedChat = useCallback(
    (summary: ChatSummary, prefill?: Omit<Prefill, "nonce">, editSource?: string) => {
      setChats((current) => sortChats([summary, ...current.filter((chat) => chat.id !== summary.id)]));
      const { attachments: files = [], ...now } = prefill ?? { text: "" };
      // An edit goes straight to the new session once its files are copied.
      // An explicit /fork leaves its optional prompt in the composer.
      const tab: Tab = {
        ...draftTab(summary.projectId, summary.connectionId),
        chatId: summary.id,
        provider: summary.provider,
        title: summary.title,
        status: "cold",
        ...(summary.worktree !== undefined ? { worktree: summary.worktree } : {}),
        ...(summary.execution && { execution: summary.execution }),
        ...(editSource === undefined && prefill !== undefined ? { prefill: { ...now, nonce: Date.now() } } : {}),
      };
      commitTabs(insertTab(tabsRef.current, tab, activeRef.current, pinnedProjectIds()));
      select(tab.id, tab.projectId);
      if (editSource !== undefined) removeTabs(new Set([editSource]));
      void start(tab.id, {
        provider: summary.provider,
        projectId: summary.projectId,
        connectionId: summary.connectionId,
        chatId: summary.id,
      }, { keepHeld: editSource !== undefined }).then(async (result) => {
        if (editSource === undefined || !prefill) return;
        let copied: Attachment[] = [];
        try {
          if (!result) throw new Error("Resume the chat to send your edit.");
          if (files.length) {
            if (!result.attachmentsSupported) throw new Error("This chat can't take attachments.");
            copied = await window.klein.copyAttachments(result.sessionId, files);
            if (copied.length !== files.length) throw new Error("Some attachments couldn't be copied.");
          }
          const { text, references = [] } = prefill;
          // Ahead of anything sent to the new chat while it started.
          await sendPrompt(tab.id, { text: withQuotes(text, references), shown: text, references, attachments: copied });
        } catch (error) {
          const edit = { ...now, attachments: copied, nonce: Date.now() };
          updateTab(tab.id, (current) => handBack({
            ...current,
            prefill: edit,
            items: [...current.items, notice(error, "error")],
          }, current.prefill !== undefined ? [current.prefill] : [], edit.nonce));
        } finally {
          void release.current(tab.id);
        }
      });
    },
    [commitTabs, pinnedProjectIds, removeTabs, select, sendPrompt, start, updateTab],
  );

  /**
   * Branch a chat. `after` keeps the whole turn the prompt started; `before`
   * stops just ahead of it (for editing that prompt). Providers can't rewind
   * their own history, so the new chat starts a fresh session carrying the
   * conversation so far as context.
   */
  const fork = useCallback(
    async (
      tabId: string,
      userItemId: string | null,
      position: "before" | "after",
      options: { prefill?: Omit<Prefill, "nonce"> } = {},
    ) => {
      const tab = tabsRef.current.find((entry) => entry.id === tabId);
      if (!tab?.chatId) return;
      const items = tab.items;
      let cut = items.length;
      if (userItemId !== null) {
        const at = items.findIndex((item) => item.id === userItemId);
        const user = items[at];
        if (user?.kind !== "user") return;
        if (at >= 0) {
          if (position === "before") cut = at;
          else {
            const next = items.findIndex((item, index) => index > at && item.kind === "user");
            cut = next < 0 ? items.length : next;
          }
        }
      }
      // The source chat's restore can only be undone from the source chat.
      const kept = items.slice(0, cut).map(withoutUndo);
      let lastTurn: string | null = null;
      for (const item of kept) if (item.kind === "user" && item.turnId !== undefined) lastTurn = item.turnId;
      try {
        const summary = await window.klein.forkChat({
          chatId: tab.chatId,
          throughTurnId: lastTurn,
          timeline: compactTimeline(kept),
        });
        openForkedChat(summary, options.prefill, position === "before" ? tabId : undefined);
        return summary;
      } catch (error) {
        addNotice(tabId, describeError(error));
        return undefined;
      }
    },
    [addNotice, openForkedChat],
  );

  const editMessage = useCallback(async (tabId: string, userItemId: string, text: string) => {
    const tab = tabsRef.current.find((entry) => entry.id === tabId);
    const item = tab?.items.find((entry) => entry.id === userItemId);
    if (!tab || tab.restoring !== undefined || item?.kind !== "user") return;
    const prefill = {
      text,
      ...(item.attachments ? { attachments: item.attachments } : {}),
      ...(item.references ? { references: referencesAfterEdit(text, item.references) } : {}),
    };
    await fork(tabId, userItemId, "before", { prefill });
  }, [fork]);

  const retry = useCallback((tabId: string, userItemId?: string) => {
    const tab = tabsRef.current.find((entry) => entry.id === tabId);
    if (!tab?.sessionId || tab.restoring !== undefined) return;
    const dialog = retryConfirmation(tab, userItemId, editMessage, retryLast);
    if (dialog) setConfirm(dialog);
  }, [editMessage, retryLast]);

  /** A kept run in a tab: the one already showing it, else a new one, read-only until it resumes. */
  const openRun = useCallback(
    (runId: string) => {
      const showing = () => tabsRef.current.find((tab) => tab.workflow?.runId === runId);
      const existing = showing();
      if (existing !== undefined) {
        setFocusRun(existing.id);
        activate(existing.id);
        return;
      }
      void window.klein.openWorkflowRun(runId).then(
        (saved) => {
          // Asked for twice before the first came back.
          const opened = showing();
          if (opened !== undefined) {
            setFocusRun(opened.id);
            activate(opened.id);
            return;
          }
          const tab =
            saved !== null
              ? restoredWorkflowTab(
                  { id: newTabId(), projectId: saved.summary.projectId, connectionId: projectsRef.current.find((p) => p.id === saved.summary.projectId)?.connectionId ?? LOCAL_CONNECTION_ID },
                  saved,
                )
              : undefined;
          // Gone since the list was read.
          if (tab === undefined) {
            refreshRuns();
            return;
          }
          const source = tabsRef.current.find((entry) => entry.id === activeRef.current);
          const replace = replaceableDraft(source) ? source?.id : undefined;
          const list = replace !== undefined ? tabsRef.current.filter((entry) => entry.id !== replace) : tabsRef.current;
          commitTabs(insertTab(list, tab, replace === undefined ? source?.id : undefined, pinnedProjectIds()));
          select(tab.id, tab.projectId);
          // Whoever opened it lands on what it offers next, not back at the top of the window.
          setFocusRun(tab.id);
        },
        reportLaunch,
      );
    },
    [activate, commitTabs, pinnedProjectIds, refreshRuns, reportLaunch, select],
  );

  /** Run a stopped run again from the step it didn't finish, in the tab showing it. */
  const resumeRun = useCallback(
    async (tabId: string) => {
      const workflow = tabsRef.current.find((entry) => entry.id === tabId)?.workflow;
      const from = workflow !== undefined ? resumeTarget(workflow) : undefined;
      if (workflow?.runId === undefined || from === undefined) return;
      // Going before main says so: its first updates can come before its answer.
      const runId = workflow.runId;
      const going = (tab: Tab): Tab => ({ ...tab, running: true, workflow: resumedWorkflow(workflow, from.id) });
      tabsRef.current = tabsRef.current.map((entry) => (entry.id === tabId ? going(entry) : entry));
      updateTab(tabId, going);
      // Until main answers with the new go, nothing tells its updates from the last go's.
      resumingRuns.current.set(runId, []);
      const release = () => {
        const held = resumingRuns.current.get(runId) ?? [];
        resumingRuns.current.delete(runId);
        return held;
      };
      try {
        const resumed = await window.klein.resumeWorkflow(runId);
        // Its tab was closed while main got it going (checking its worktree
        // out again, say): nothing would show it, or answer what it asks.
        if (!tabsRef.current.some((entry) => entry.id === tabId && entry.workflow?.runId === runId)) {
          release();
          void window.klein.closeWorkflow(runId).catch(() => undefined).then(refreshRuns);
          return;
        }
        // The worktree may have been cut again, somewhere new; and main, whose
        // record is never behind, says where it picked up.
        const answered = ({ worktree: _earlier, ...current }: Tab): Tab => ({
          ...current,
          ...(resumed.worktree !== undefined ? { worktree: resumed.worktree } : {}),
          ...(current.workflow !== undefined
            ? {
                workflow: {
                  ...(resumed.from !== from.id ? resumedAt(current.workflow, workflow, resumed.from) : current.workflow),
                  cwd: resumed.cwd,
                  go: resumed.go,
                  ...(resumed.worktree !== undefined ? { worktreeInfo: resumed.worktree } : {}),
                },
              }
            : {}),
        });
        // Into the ref now, so the held updates are told apart by the new go.
        tabsRef.current = tabsRef.current.map((entry) => (entry.id === tabId ? answered(entry) : entry));
        updateTab(tabId, answered);
        foldWorkflowUpdates(release());
        setSideRefresh((value) => value + 1);
      } catch (error) {
        // Nothing ran: it stands as it was, with why in its log; and, if main
        // won't take it up at all, without a Resume that only fails again.
        const kept = await window.klein.openWorkflowRun(runId).catch(() => null);
        const resumable = kept !== null && kept.summary.resumeFrom !== undefined;
        const stands = (current: Tab): Tab => ({
          ...current,
          running: false,
          workflow: { ...withLogEntry(workflow, "error", describeError(error)), ...(resumable ? {} : { resumable: false }) },
        });
        tabsRef.current = tabsRef.current.map((entry) => (entry.id === tabId ? stands(entry) : entry));
        updateTab(tabId, stands);
        // What came meanwhile was the last go's, as no new one began.
        foldWorkflowUpdates(release());
      }
      refreshRuns();
    },
    [foldWorkflowUpdates, refreshRuns, updateTab],
  );

  /**
   * Klein's own slash commands, from a chat or a new chat's page. True once one
   * ran; otherwise why not, shown by the composer over the draft it keeps.
   * Text after a command that takes none isn't dropped: it moves to the new
   * chat, or stays in the composer to send. A new chat's page passes what its
   * agent offers, which a chat keeps on its tab.
   */
  const runBuiltin = useCallback(
    (tabId: string, name: string, args: string, cached?: ProviderModels): true | string => {
      const tab = tabsRef.current.find((entry) => entry.id === tabId);
      if (!tab) return true;
      const draft = tab.status === "draft";
      const selection = tab.handoff ?? tab;
      const selectedModel = draft ? draftModel(tab) : selection.model;
      const keepText = () => {
        if (args) updateTab(tabId, (current) => ({ ...current, prefill: { text: args, nonce: Date.now() } }));
      };
      if (awaitsAgent(tab) && ["model", "mode", "effort", "fast", "retry"].includes(name)) {
        return `/${name} works once this chat's agent is running.`;
      }
      switch (name) {
        case "new":
          // A new chat's page already is one.
          if (draft) keepText();
          else newTab(tab.projectId, undefined, args);
          return true;
        case "clear": {
          if (!tab.provider) return "This chat has no agent to start over with.";
          // A new chat set up like this one; like any draft, its session (and
          // its place in history) starts with the first message. Text after
          // /clear waits in its composer.
          const preset = {
            provider: tab.provider,
            model: tab.model,
            effort: tab.effort,
            fastMode: tab.fastMode,
            draftMode: tab.mode,
            isolate: tab.worktree !== undefined,
            ...(args ? { prefill: { text: args, nonce: Date.now() } } : {}),
          };
          const blank = blankDraft(tabsRef.current, tab.projectId, tab.connectionId);
          if (blank !== undefined) {
            updateTab(blank.id, (current) => ({ ...current, ...preset }));
            select(blank.id, blank.projectId);
            return true;
          }
          const fresh: Tab = { ...draftTab(tab.projectId, tab.connectionId), ...preset };
          commitTabs(insertTab(tabsRef.current, fresh, tab.id, pinnedProjectIds()));
          select(fresh.id, fresh.projectId);
          return true;
        }
        case "fork":
          void fork(tabId, null, "after", args ? { prefill: { text: args } } : {});
          return true;
        case "side":
          if (tab.chatId === undefined || tab.items.length === 0) {
            return "Nothing to ask about yet: side questions are about what's been said in this chat.";
          }
          requestSide(tabId, args);
          return true;
        case "review":
          openReview("review");
          keepText();
          return true;
        case "run":
          if (args && targetOf(tab) === null) return "/run works in folders on this computer.";
          if (args) setRunSeed({ command: args, nonce: Date.now() });
          openReview("run");
          return true;
        case "checklist": {
          openReview("checklist");
          if (args.trim()) {
            const provider = draft ? draftProvider(tab) : tab.handoff?.provider ?? tab.provider;
            const hasMcp = tab.connectionId === LOCAL_CONNECTION_ID && provider !== undefined && provider !== "cursor";
            const text = planChecklistPrompt(args.trim(), { hasMcp });
            if (draft) {
              void sendFromDraft(tabId, { text, attachments: [] });
            } else if (tab.status === "live" && !tab.ended) {
              void send(tabId, { text, attachments: [] }).catch((error: unknown) => addNotice(tabId, error));
            } else {
              updateTab(tabId, (current) => ({ ...current, prefill: { text, nonce: Date.now() } }));
            }
          }
          return true;
        }
        case "settings":
          setSettingsOpen(true);
          return true;
        case "retry":
          if (tab.running) return "Wait for this turn to finish, or stop it, before retrying.";
          retry(tabId);
          keepText();
          return true;
        case "model": {
          if (!args) {
            // After the composer has cleared its line and settled.
            requestAnimationFrame(() => window.dispatchEvent(new Event(CHOOSE_MODEL_EVENT)));
            return true;
          }
          // By the name people use for it, else the id as typed.
          const named = findNamedModel((draft ? cached?.models : selection.models) ?? [], args)?.id ?? args;
          // A new chat's model is only a choice until its first message starts it.
          if (draft) {
            // The model belongs to the agent shown now, which stays even if a recheck would pick another.
            const agent = draftProvider(tab);
            updateTab(tabId, (current) => ({
              ...current,
              ...(agent !== undefined ? { provider: agent } : {}),
              model: named,
              ...fitModelSettings(current, cached?.models ?? null, named),
            }));
          } else changeModel(tabId, named);
          return true;
        }
        case "mode": {
          const mode = parseChatMode(args);
          if (!mode) return `Usage: /mode ${MODE_OPTIONS.map((option) => option.command).join("|")}`;
          const allowed = connectionsRef.current.find((entry) => entry.id === tab.connectionId)?.permissionModes;
          if (allowed && !allowed.includes(mode)) return "This machine doesn’t allow that mode.";
          const agent = draft ? draftProvider(tab) : selection.provider;
          if (!modeHolds(mode, agent, !tab.local)) {
            return `${agent ? PROVIDER_LABELS[agent] : "This agent"} can’t be held to ${modeLabel(mode)}${agent === "cursor" ? "" : " on this machine"}.`;
          }
          changeMode(tabId, mode);
          return true;
        }
        case "fast": {
          if ((draft ? draftProvider(tab) : selection.provider) !== "codex") return "Fast mode requires Codex.";
          const list = organizeModels(draft ? (cached?.models ?? null) : selection.models);
          const model = selectedModel === null ? list.fallback : findModel(list, selectedModel);
          if (model?.supportsFastMode === false) return "Fast mode is unavailable for this model.";
          const choice = args.toLowerCase();
          if (choice && choice !== "on" && choice !== "off") return "Usage: /fast [on|off]";
          changeFastMode(tabId, choice ? choice === "on" : !fastModeEnabled(selection.fastMode, model));
          return true;
        }
        case "effort": {
          const supported = draft ? cached?.effortSupported === true : selection.effortSupported;
          if (!supported) return "This agent has no reasoning-effort control.";
          // The levels its picker offers for this model, and nothing else.
          const list = organizeModels(draft ? (cached?.models ?? null) : selection.models);
          const shown = findModel(list, selectedModel) ?? (selectedModel === null ? list.fallback : undefined);
          const levels = effortLevels(list, shown);
          const parsed = parseEffort(args, levels);
          if (parsed?.effort === null) {
            changeEffort(tabId, null);
            return true;
          }
          if (levels.length === 0) return "This model has no reasoning-effort control.";
          if (parsed === undefined) return `Usage: /effort ${levels.join("|")}|auto`;
          changeEffort(tabId, parsed.effort);
          return true;
        }
        default:
          return true;
      }
    },
    [
      addNotice,
      changeEffort,
      changeFastMode,
      changeMode,
      changeModel,
      commitTabs,
      draftModel,
      draftProvider,
      fork,
      newTab,
      openReview,
      pinnedProjectIds,
      retry,
      select,
      send,
      sendFromDraft,
      targetOf,
      updateTab,
    ],
  );

  // ---- projects & connections -------------------------------------------------------

  /**
   * Re-inserting keeps the tab next to its new project's group. `tabId` is the
   * draft the pick was made for, when that may no longer be the active tab.
   */
  const pickProject = useCallback(
    (projectId: string, tabId = activeRef.current) => {
      const target = tabsRef.current.find((tab) => tab.id === tabId);
      if (target?.status !== "draft") return;
      const rest = tabsRef.current.filter((tab) => tab.id !== target.id);
      const { executionHint: _prior, ...next } = withoutError(target);
      const connectionId = projectsRef.current.find((p) => p.id === projectId)?.connectionId ?? LOCAL_CONNECTION_ID;
      commitTabs(insertTab(rest, { ...next, projectId, connectionId, local: connectionId === LOCAL_CONNECTION_ID }, undefined, pinnedProjectIds()));
      expandGroup(projectId);
    },
    [commitTabs, expandGroup, pinnedProjectIds],
  );

  const movingChatsRef = useRef(new Set<string>());

  /**
   * Move a project-less thread (open tab or closed chat from Recents) into a
   * local project. Drafts simply pick the project; saved chats close any old
   * scratch session and continue in the project folder with their conversation.
   */
  const moveThreadToProject = useCallback(
    async (target: { tabId?: string; chatId?: string }, projectId: string) => {
      const project = projectsRef.current.find((entry) => entry.id === projectId);
      if (project === undefined || project.connectionId !== undefined) return;

      if (target.chatId === undefined) {
        if (target.tabId === undefined) return;
        const tab = tabsRef.current.find((entry) => entry.id === target.tabId);
        if (tab === undefined || tab.projectId !== NO_PROJECT || tab.status !== "draft") return;
        pickProject(project.id, tab.id);
        return;
      }

      const chatId = target.chatId;
      if (movingChatsRef.current.has(chatId)) return;

      const relatedOpenTabs = tabsRef.current.filter(
        (tab) => tab.projectId === NO_PROJECT && (tab.chatId === chatId || tab.startedBy === chatId),
      );
      const busyTab = relatedOpenTabs.find((tab) => tab.running || tab.status === "starting");
      if (busyTab !== undefined) {
        reportLaunch(
          busyTab.chatId === chatId
            ? "Wait for this chat to finish its work before moving it to a project."
            : "Wait for this chat's subthreads to finish their work before moving it to a project.",
        );
        return;
      }

      const activeTabBefore = tabsRef.current.find((tab) => tab.id === activeRef.current);
      const activeChatId = activeTabBefore?.chatId;
      const activeWasLive =
        activeChatId !== undefined &&
        (activeChatId === chatId || activeTabBefore?.startedBy === chatId) &&
        activeTabBefore?.status === "live";

      movingChatsRef.current.add(chatId);
      try {
        await Promise.all(relatedOpenTabs.map(saveTimeline));
        const result = await window.klein.moveChatToProject(chatId, project.id);
        const movedIds = new Set(result.movedChatIds);
        if (movedIds.size === 0) return;

        const updatedChats = sortChats(
          chatsRef.current.map((chat) => {
            if (!movedIds.has(chat.id)) return chat;
            const { branch: _branch, worktree: _worktree, ...rest } = chat;
            if (result.promoted && chat.id === chatId && rest.startedBy !== undefined) {
              const { startedBy: parent, ...promoted } = rest;
              return { ...promoted, projectId: project.id, spawnedFrom: parent };
            }
            return { ...rest, projectId: project.id };
          }),
        );
        chatsRef.current = updatedChats;
        setChats(updatedChats);
        const byChat = new Map(updatedChats.map((chat) => [chat.id, chat]));

        const pinned = pinnedProjectIds();
        const movedAt = Date.now();
        let nextTabs = [...tabsRef.current];
        let nextClosed = closedRef.current;
        let wakeTab: Tab | undefined;

        for (const movedId of result.movedChatIds) {
          const existing = nextTabs.find((tab) => tab.chatId === movedId);
          if (existing !== undefined) {
            const {
              scratchDir: _scratch,
              sessionId: _session,
              lost: _lost,
              expired: _expired,
              error: _error,
              handoff: _handoff,
              asleep: _asleep,
              worktree: _worktree,
              usage: _usage,
              limits: _limits,
              modelDiscoveryError: _discoveryError,
              completedTurnId: _completed,
              startedBy,
              ...rest
            } = existing;
            const updated: Tab = {
              ...rest,
              ...(result.promoted && movedId === chatId ? {} : startedBy !== undefined ? { startedBy } : {}),
              projectId: project.id,
              connectionId: LOCAL_CONNECTION_ID,
              local: true,
              status: "cold",
              running: false,
              ended: false,
              openedAt: movedAt,
              models: [],
              queue: [],
            };
            nextTabs = insertTab(
              nextTabs.filter((tab) => tab.id !== existing.id),
              updated,
              undefined,
              pinned,
            );
            if (activeWasLive && updated.id === activeRef.current) wakeTab = updated;
          } else {
            const summary = byChat.get(movedId);
            if (summary === undefined || summary.archived === true) continue;
            const taken = takeChat(nextClosed, movedId);
            if (taken.tab !== undefined) nextClosed = taken.stack;
            const cold: Tab = {
              ...coldTab(
                { id: newTabId(), projectId: project.id, connectionId: LOCAL_CONNECTION_ID, openedAt: movedAt },
                summary,
              ),
              ...(taken.tab?.view !== undefined ? { reopened: taken.tab.view } : {}),
            };
            nextTabs = insertTab(nextTabs, cold, undefined, pinned);
          }
        }

        if (nextClosed !== closedRef.current) commitClosed(nextClosed);
        commitTabs(nextTabs);
        expandGroup(project.id);

        if (wakeTab !== undefined && wakeTab.chatId !== undefined && wakeTab.provider !== undefined) {
          void start(wakeTab.id, {
            provider: wakeTab.provider,
            projectId: project.id,
            connectionId: LOCAL_CONNECTION_ID,
            chatId: wakeTab.chatId,
          });
        }
        if (result.notes.length > 0) {
          setLaunchError({ text: result.notes.join(" "), at: Date.now(), tone: "info" });
        }
      } catch (error) {
        reportLaunch(error);
      } finally {
        movingChatsRef.current.delete(chatId);
      }
    },
    [commitClosed, commitTabs, expandGroup, pickProject, pinnedProjectIds, reportLaunch, saveTimeline, start],
  );

  /**
   * A folder just opened: a draft takes it, and anything else gets a new chat
   * there, so opening a folder always ends somewhere visible.
   */
  const adoptProject = useCallback(
    (project: Project, tabId = activeRef.current) => {
      // Into the ref now, so the new chat below finds the folder and its machine.
      projectsRef.current = sortProjects([project, ...projectsRef.current.filter((entry) => entry.id !== project.id)]);
      setProjects(projectsRef.current);
      const target = tabsRef.current.find((tab) => tab.id === tabId);
      if (target?.status === "draft") pickProject(project.id, tabId);
      else newTab(project.id);
    },
    [newTab, pickProject],
  );

  /** Folders on this computer come from the system picker; a draft on a server browses that server. */
  const addProject = useCallback(async () => {
    const active = tabsRef.current.find((tab) => tab.id === activeRef.current);
    if (active?.status === "draft" && active.connectionId !== LOCAL_CONNECTION_ID) {
      setBrowsing(active.connectionId);
      return;
    }
    const project = await window.klein.addProject();
    if (project) adoptProject(project);
  }, [adoptProject]);

  /** A folder the server offered: registered as a project there and picked. */
  const addServerFolder = useCallback(
    async (connectionId: string, path: string, tabId = activeRef.current) => {
      adoptProject(await window.klein.addRemoteProject(connectionId, path), tabId);
    },
    [adoptProject],
  );

  // Refreshed whenever a server becomes the active tab's machine, so its
  // recent folders stay current.
  const activeConnectionId = rawActiveTab?.connectionId;
  const activeConnectionStatus = connections.find((entry) => entry.id === activeConnectionId)?.status;
  useEffect(() => {
    const connectionId = activeConnectionId;
    if (connectionId === undefined || connectionId === LOCAL_CONNECTION_ID) return;
    if (activeConnectionStatus !== "connected") return;
    let live = true;
    window.klein
      .listServerFolders(connectionId)
      .then((folders) => {
        if (live) setServerFolders((current) => ({ ...current, [connectionId]: folders }));
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [activeConnectionId, activeConnectionStatus, activeTabId]);

  const listFolders = useCallback(
    (path?: string) => window.klein.listFolders(browsing ?? "", path),
    [browsing],
  );
  const makeFolder = useCallback(
    (parent: string, name: string) => window.klein.makeFolder(browsing ?? "", parent, name),
    [browsing],
  );
  const loadRemoteWorkspace = useCallback(async (connectionId: string) => {
    if (fixture.current || connectionId === LOCAL_CONNECTION_ID) return;
    try {
      const snapshot = await window.klein.remoteWorkspace(connectionId);
      setRemoteWorkspaces((prev) => ({ ...prev, [connectionId]: snapshot }));
      setServerFolders((prev) => ({ ...prev, [connectionId]: snapshot.projects }));
    } catch (error) {
      if (workspaceScopeRef.current === connectionId) {
        reportLaunch(error instanceof Error ? error.message : String(error));
      }
    }
  }, [reportLaunch]);

  // Subscribe to real-time push-sync updates from paired remote computers.
  useEffect(() => {
    if (fixture.current) return;
    return window.klein.onRemoteWorkspace((update) => {
      setRemoteWorkspaces((prev) => {
        const existing = prev[update.connectionId];
        return {
          ...prev,
          [update.connectionId]: {
            connectionId: update.connectionId,
            projects: update.projects ?? existing?.projects ?? [],
            sessions: update.sessions ?? existing?.sessions ?? [],
          },
        };
      });
      if (update.projects !== undefined) {
        setServerFolders((prev) => ({ ...prev, [update.connectionId]: update.projects! }));
      }
    });
  }, []);

  // If the currently viewed remote computer is removed, fall back cleanly to This computer.
  useEffect(() => {
    if (workspaceScope !== LOCAL_CONNECTION_ID && activeScopeConnection === undefined) {
      setWorkspaceScope(LOCAL_CONNECTION_ID);
    }
  }, [activeScopeConnection, workspaceScope]);

  // Fetch the selected remote computer's projects & sessions whenever we switch to it or it reconnects.
  const scopeConnectionStatus = activeScopeConnection?.status;
  useEffect(() => {
    if (workspaceScope === LOCAL_CONNECTION_ID) return;
    void loadRemoteWorkspace(workspaceScope);
  }, [loadRemoteWorkspace, scopeConnectionStatus, workspaceScope]);

  const switchWorkspace = useCallback(
    (nextScope: string) => {
      const currentScope = workspaceScopeRef.current;
      if (nextScope === currentScope) return;
      if (activeRef.current !== undefined) {
        lastTabByScopeRef.current[currentScope] = activeRef.current;
      }
      setWorkspaceScope(nextScope);
      if (nextScope === LOCAL_CONNECTION_ID) {
        const remembered = lastTabByScopeRef.current[LOCAL_CONNECTION_ID];
        const target =
          (remembered !== undefined ? tabsRef.current.find((tab) => tab.id === remembered) : undefined)
          ?? tabsRef.current.find((tab) => tab.connectionId === LOCAL_CONNECTION_ID)
          ?? tabsRef.current[0];
        if (target !== undefined) activate(target.id);
        return;
      }
      ensureProviders(nextScope);
      const remembered = lastTabByScopeRef.current[nextScope];
      const target =
        (remembered !== undefined
          ? tabsRef.current.find((tab) => tab.id === remembered && tab.connectionId === nextScope)
          : undefined)
        ?? tabsRef.current.find((tab) => tab.connectionId === nextScope);
      if (target !== undefined) {
        activate(target.id);
        return;
      }
      // No open tab on this remote yet: open a normal Klein draft tab on it so
      // StartPage opens with this remote's projects.
      const existingProject = projectsRef.current.find((entry) => entry.connectionId === nextScope);
      const tab = {
        ...draftTab(existingProject?.id ?? "", nextScope),
        effort: settingsRef.current.defaultEffort,
      };
      commitTabs(insertTab(tabsRef.current, tab, undefined, pinnedProjectIds()));
      select(tab.id, tab.projectId);
    },
    [activate, commitTabs, ensureProviders, pinnedProjectIds, select],
  );

  // When a remote computer's workspace finishes loading and we're sitting on an
  // unassigned draft tab for it, bind it to the remote's first project automatically.
  // Also ensure closing the last tab in a remote workspace opens a fresh StartPage on it.
  const firstRemotePath = isRemoteWorkspace ? remoteView?.projects[0]?.path : undefined;
  useEffect(() => {
    if (!isRemoteWorkspace) return;
    const activeTab = activeTabRef.current;
    if (activeTab === undefined) {
      const existing = tabsRef.current.find((entry) => entry.connectionId === workspaceScope);
      if (existing !== undefined) {
        activate(existing.id);
        return;
      }
      const existingProject = projectsRef.current.find((entry) => entry.connectionId === workspaceScope);
      const tab = {
        ...draftTab(existingProject?.id ?? "", workspaceScope),
        effort: settingsRef.current.defaultEffort,
      };
      commitTabs(insertTab(tabsRef.current, tab, undefined, pinnedProjectIds()));
      select(tab.id, tab.projectId);
      return;
    }
    if (activeTab.status !== "draft" || activeTab.projectId !== "") return;
    if (firstRemotePath === undefined || firstRemotePath === "") return;
    const tabId = activeTab.id;
    const connectionId = workspaceScope;
    void window.klein
      .addRemoteProject(connectionId, firstRemotePath)
      .then((project) => {
        projectsRef.current = sortProjects([project, ...projectsRef.current.filter((entry) => entry.id !== project.id)]);
        setProjects(projectsRef.current);
        pickProject(project.id, tabId);
      })
      .catch(() => undefined);
  }, [activate, activeTab, commitTabs, firstRemotePath, isRemoteWorkspace, pickProject, pinnedProjectIds, select, workspaceScope]);

  const openRemoteSession = useCallback(
    async (connectionId: string, sessionId: string) => {
      if (fixture.current) return;
      try {
        const { chat, project } = await window.klein.openRemoteSession(connectionId, sessionId);
        setRemoteChatMap((prev) => ({ ...prev, [`${connectionId}:${sessionId}`]: chat.id }));
        projectsRef.current = sortProjects([project, ...projectsRef.current.filter((entry) => entry.id !== project.id)]);
        setProjects(projectsRef.current);
        chatsRef.current = [chat, ...chatsRef.current.filter((entry) => entry.id !== chat.id)];
        setChats(chatsRef.current);
        openChat(chat);
      } catch (error) {
        reportLaunch(error instanceof Error ? error.message : String(error));
      }
    },
    [openChat, reportLaunch],
  );

  const startRemoteChat = useCallback(
    async (connectionId: string, projectPath?: string) => {
      if (fixture.current) return;
      const targetPath =
        projectPath
        ?? remoteWorkspaces[connectionId]?.projects[0]?.path
        ?? projectsRef.current.find((entry) => entry.connectionId === connectionId)?.path;
      if (targetPath === undefined) {
        setBrowsing(connectionId);
        return;
      }
      try {
        const project = await window.klein.addRemoteProject(connectionId, targetPath);
        projectsRef.current = sortProjects([project, ...projectsRef.current.filter((entry) => entry.id !== project.id)]);
        setProjects(projectsRef.current);
        newTab(project.id);
      } catch (error) {
        reportLaunch(error instanceof Error ? error.message : String(error));
      }
    },
    [newTab, remoteWorkspaces, reportLaunch],
  );

  const handleScopedActivate = useCallback(
    (tabId: string) => {
      setSidebarOpen(false);
      const remoteSessionId = remoteSessionByTabId?.get(tabId);
      if (remoteSessionId !== undefined && isRemoteWorkspace) {
        void openRemoteSession(workspaceScope, remoteSessionId);
        return;
      }
      activate(tabId);
    },
    [activate, isRemoteWorkspace, openRemoteSession, remoteSessionByTabId, workspaceScope],
  );

  const handleScopedClose = useCallback(
    (tabId: string) => {
      if (remoteSessionByTabId?.has(tabId)) return;
      closeTab(tabId);
    },
    [closeTab, remoteSessionByTabId],
  );

  /** The projects of the machine in view, the one last used first. Read on demand: chats change while agents write. */
  const recentProjectIds = useCallback((): string[] => {
    const remote = remoteViewRef.current;
    const recent = remote !== null
      ? recentProjects(remote.projects, remote.sidebarTabs, remote.chats, activeRef.current)
      : recentProjects(projectsRef.current, tabsRef.current, chatsRef.current, activeRef.current);
    return recent.map((project) => project.id);
  }, []);

  /** Where New chat goes: the project last used, then the ones before it, and on this computer no project last. */
  const newChatTargets = useCallback((): string[] => {
    const ids = recentProjectIds();
    if (remoteViewRef.current !== null) return ids;
    const byId = new Map(projectsRef.current.map((project) => [project.id, project]));
    return newChatOrder(ids.map((id) => byId.get(id)!), connectionsRef.current);
  }, [recentProjectIds]);

  /** A new chat in this project, or without one named, in the one last used. */
  const handleScopedNewTab = useCallback(
    (wanted?: string) => {
      setSidebarOpen(false);
      const projectId = wanted ?? newChatTargets()[0];
      if (!isRemoteWorkspace) {
        newTab(projectId);
        return;
      }
      const path =
        (projectId !== undefined ? remotePathByProjectId?.get(projectId) : undefined)
        ?? (projectId !== undefined ? projectsRef.current.find((entry) => entry.id === projectId)?.path : undefined)
        ?? activeProject?.path;
      void startRemoteChat(workspaceScope, path);
    },
    [activeProject?.path, isRemoteWorkspace, newChatTargets, newTab, remotePathByProjectId, startRemoteChat, workspaceScope],
  );

  const handleScopedResume = useCallback(
    (chat: ChatSummary) => {
      setSidebarOpen(false);
      const remoteSessionId = remoteSessionByChatId?.get(chat.id);
      if (remoteSessionId !== undefined && isRemoteWorkspace) {
        void openRemoteSession(workspaceScope, remoteSessionId);
        return;
      }
      openChat(chat);
    },
    [isRemoteWorkspace, openChat, openRemoteSession, remoteSessionByChatId, workspaceScope],
  );

  const handleScopedPickProject = useCallback(
    (projectId: string) => {
      if (isRemoteWorkspace && projectId.startsWith(REMOTE_PROJECT_PREFIX)) {
        const path = remotePathByProjectId?.get(projectId);
        if (path !== undefined) {
          void addServerFolder(workspaceScope, path).catch((error: unknown) => reportLaunch(error instanceof Error ? error.message : String(error)));
          return;
        }
      }
      pickProject(projectId);
    },
    [addServerFolder, isRemoteWorkspace, pickProject, remotePathByProjectId, reportLaunch, workspaceScope],
  );

  /**
   * ⌘T: a new chat in the project last used. On a new chat's page already, that
   * page moves on to the project used before the one it shows, with everything on it.
   */
  const newChatOrStep = useCallback(() => {
    const front = tabsRef.current.find((tab) => tab.id === activeRef.current);
    const remote = remoteViewRef.current !== null;
    // One whose first message failed keeps its project, beside what went wrong.
    const onPage = front !== undefined && isNewChatPage(front) && (!remote || front.connectionId === workspaceScopeRef.current);
    const next = onPage ? nextInOrder(newChatTargets(), front.projectId) : undefined;
    if (!onPage || next === undefined) {
      handleScopedNewTab();
      return;
    }
    if (next !== front.projectId) {
      // An empty page already there would only be left over.
      const connectionId = remote ? front.connectionId : projectsRef.current.find((project) => project.id === next)?.connectionId ?? LOCAL_CONNECTION_ID;
      const spare = blankDraft(tabsRef.current, next, connectionId);
      if (spare !== undefined && emptyNewChatPage(spare)) commitTabs(tabsRef.current.filter((tab) => tab !== spare));
      ensureProviders(connectionId);
      handleScopedPickProject(next);
    }
    // The page may have moved in the window, which drops the focus.
    requestAnimationFrame(focusComposer);
  }, [commitTabs, ensureProviders, handleScopedNewTab, handleScopedPickProject, newChatTargets]);
  // The menu's listener outlives the workspace shown, which changes as agents write.
  const newChatRef = useRef(newChatOrStep);
  newChatRef.current = newChatOrStep;

  const chooseFolder = useCallback(
    async (path: string) => {
      if (browsing === null) return;
      const targetConnection = browsing;
      const project = await window.klein.addRemoteProject(targetConnection, path);
      setBrowsing(null);
      if (workspaceScopeRef.current === targetConnection) {
        projectsRef.current = sortProjects([project, ...projectsRef.current.filter((entry) => entry.id !== project.id)]);
        setProjects(projectsRef.current);
        newTab(project.id);
        void loadRemoteWorkspace(targetConnection);
      } else {
        adoptProject(project);
      }
    },
    [adoptProject, browsing, loadRemoteWorkspace, newTab],
  );

  const pickConnection = useCallback(
    (connectionId: string) => {
      const tabId = activeRef.current;
      if (tabId === undefined) return;
      const tab = tabsRef.current.find((entry) => entry.id === tabId);
      if (tab?.status !== "draft") return;
      const remoteId = connectionId === LOCAL_CONNECTION_ID ? undefined : connectionId;
      const current = projects.find((entry) => entry.id === tab?.projectId);
      // The same folder cloned there is the same project (project-groups.ts).
      const twin =
        current !== undefined && current.connectionId !== remoteId
          ? familyMemberOn(projects, projectGroups(), current.id, remoteId)
          : undefined;
      // Not added there yet, maybe only not yet: the server is asked below.
      const seek = twin === undefined && current?.repo !== undefined && current.connectionId !== remoteId && remoteId !== undefined;
      // The folder has to be on the machine the chat runs on: keep it if it is,
      // else its clone there, else the most recent one there, else let the
      // user browse for one.
      const fallback =
        current?.connectionId === remoteId
          ? current
          : (twin ??
            (seek
              ? undefined
              : [...projects]
                  .filter((entry) => entry.connectionId === remoteId)
                  .sort((a, b) => b.lastOpenedAt - a.lastOpenedAt)[0]));
      if (tab === undefined) return;
      // Where it runs decides what the toolbar can reach (editor, terminal, git).
      const moved = { ...withoutError(tab), connectionId, local: connectionId === LOCAL_CONNECTION_ID };
      if (fallback !== undefined && fallback.id !== tab.projectId) {
        // Moving to another project regroups the tab, as picking one does.
        const rest = tabsRef.current.filter((entry) => entry.id !== tabId);
        commitTabs(insertTab(rest, { ...moved, projectId: fallback.id }, undefined, pinnedProjectIds()));
        expandGroup(fallback.id);
      } else {
        // Only a server needs a folder before the draft can start.
        const next = fallback === undefined ? { ...moved, projectId: remoteId === undefined ? NO_PROJECT : "" } : moved;
        commitTabs(tabsRef.current.map((entry) => (entry.id === tabId ? next : entry)));
      }
      ensureProviders(connectionId);
      if (fallback === undefined && remoteId !== undefined) {
        // Nothing picked there yet: the folder's clone if the server has one,
        // else the most recent folder there, else its first offered folder,
        // else browse — unless the draft has moved on while the server answered.
        const still = () => {
          const now = tabsRef.current.find((entry) => entry.id === tabId);
          return now?.status === "draft" && now.connectionId === connectionId && now.projectId === "";
        };
        const recent = [...projectsRef.current]
          .filter((entry) => entry.connectionId === remoteId)
          .sort((a, b) => b.lastOpenedAt - a.lastOpenedAt)[0];
        void (seek && current !== undefined
          ? window.klein.projectCounterpart(current.id, connectionId).catch(() => null)
          : Promise.resolve(null)
        )
          .then(async (found) => {
            if (!still()) return;
            if (found !== null) adoptProject(found, tabId);
            else if (recent !== undefined) pickProject(recent.id, tabId);
            else {
              const [first] = await window.klein.listServerFolders(connectionId);
              if (!still()) return;
              if (first === undefined) setBrowsing(connectionId);
              else await addServerFolder(connectionId, first.path, tabId);
            }
          })
          .catch(() => {
            if (still()) setBrowsing(connectionId);
          });
      }
    },
    [addServerFolder, adoptProject, commitTabs, ensureProviders, expandGroup, pickProject, pinnedProjectIds, projects],
  );

  const addServer = useCallback(async (request: AddServerRequest) => {
    const info = await window.klein.addServer(request);
    setConnections((current) => [...current, info]);
  }, []);

  const pairServerWithCode = useCallback(async (code: string, label?: string) => {
    const info = await window.klein.pairWithCode(code, label);
    setConnections((current) => {
      const exists = current.some((entry) => entry.id === info.id);
      return exists ? current.map((entry) => (entry.id === info.id ? info : entry)) : [...current, info];
    });
  }, []);

  const updateServer = useCallback(async (request: UpdateServerRequest) => {
    const info = await window.klein.updateServer(request);
    setConnections((current) => current.map((entry) => (entry.id === info.id ? info : entry)));
  }, []);

  const chatsOn = useCallback(
    (connectionId: string) => chats.filter((chat) => chat.connectionId === connectionId).length,
    [chats],
  );

  const removeServer = useCallback(
    (id: string) => {
      void window.klein.removeServer(id);
      setConnections((current) => current.filter((entry) => entry.id !== id));
      detected.current.delete(id);
      // Drafts move to this computer, onto its latest folder when it has one.
      // Chats that ran on the server keep
      // it: they can't continue anywhere else, and carry on if it's added back.
      const here = latestLocalProject(projectsRef.current.filter((entry) => entry.connectionId !== id));
      let next = tabsRef.current;
      for (const tab of next.filter((entry) => entry.connectionId === id && entry.status === "draft")) {
        const moved: Tab = {
          ...withoutError(tab),
          connectionId: LOCAL_CONNECTION_ID,
          local: true,
          projectId: here?.id ?? NO_PROJECT,
        };
        next =
          moved.projectId !== tab.projectId
            ? insertTab(next.filter((entry) => entry.id !== tab.id), moved, undefined, pinnedProjectIds())
            : next.map((entry) => (entry.id === tab.id ? moved : entry));
      }
      if (next !== tabsRef.current) commitTabs(next);
    },
    [commitTabs, pinnedProjectIds, projects],
  );

  /** The outcome shows in the server's status line; a failure needs no more than that. */
  const reconnectServer = useCallback((id: string) => {
    setReconnecting((current) => new Set(current).add(id));
    void window.klein
      .reconnectServer(id)
      .catch(() => undefined)
      .finally(() =>
        setReconnecting((current) => {
          const next = new Set(current);
          next.delete(id);
          return next;
        }),
      );
  }, []);

  const stopMobile = useCallback(() => {
    void window.klein.stopMobile();
  }, []);

  /** Unpair every phone, once confirmed; the dialog shows the new code, or says the server is off. */
  const revokeMobile = useCallback(() => {
    setConfirm({
      title: "Revoke paired devices?",
      body: "Every phone paired with this computer is disconnected and has to scan a new code to reconnect.",
      confirmLabel: "Revoke",
      danger: true,
      run: () => setMobileOpen("revoke"),
    });
  }, []);

  // ---- layout persistence ----------------------------------------------------------

  // Only what the layout saves is watched, so a streaming turn (a new tabs
  // array per event) neither holds the save off, repeats JSON.stringify, nor
  // breaks memo(Sidebar)'s `projectOrder` prop identity.
  const prevProjectOrderRef = useRef<string[]>([]);
  const projectOrder = useMemo(() => {
    const next = orderProjects(savedProjectOrder, projects, tabsRef.current);
    const prev = prevProjectOrderRef.current;
    if (prev.length === next.length && prev.every((id, i) => id === next[i])) return prev;
    prevProjectOrderRef.current = next;
    return next;
  }, [savedProjectOrder, projects, derivedTabs.projectIdsVersion]);

  const layout = useMemo(
    () =>
      JSON.stringify({
        tabs: toPersisted(tabsRef.current),
        ...(activeTabId !== undefined ? { activeTabId } : {}),
        chatsHidden,
        collapsed: [...collapsed],
        ...(sidebarWidth !== undefined ? { sidebarWidth } : {}),
        ...(sidePanelWidth !== undefined ? { sidePanelWidth } : {}),
        ...(documentPanelWidth !== undefined ? { documentPanelWidth } : {}),
        chatFilter,
        projectOrder,
      } satisfies Layout),
    [derivedTabs.persistedVersion, activeTabId, chatsHidden, collapsed, sidebarWidth, sidePanelWidth, documentPanelWidth, chatFilter, projectOrder],
  );
  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  useEffect(() => {
    if (settled || !booted || tabCount === 0) return;
    const frame = requestAnimationFrame(() => setSettled(true));
    return () => cancelAnimationFrame(frame);
  }, [settled, booted, tabCount]);

  const chatReading = activeTab !== undefined && activeTab.items.length === 0 && (activeTab.status === "cold" || activeTab.status === "starting");
  useEffect(() => {
    if (settled && !chatReading) firstChatShown();
  }, [settled, chatReading]);

  const saveLayout = useCallback((): Promise<void> | undefined => {
    const current = layoutRef.current;
    if (fixture.current || tabsRef.current.length === 0 || savedLayout.current === current) return undefined;
    savedLayout.current = current;
    return window.klein.saveLayout(JSON.parse(current) as Layout).catch(() => undefined);
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => void saveLayout(), 400);
    return () => clearTimeout(timer);
  }, [layout, saveLayout]);

  // A workflow tab's view of its run is kept too, so the tab reopens after a relaunch.
  // The view holds every step's timeline, so a running run is saved when its steps
  // move on, plus every 30 s so a relaunch knows roughly when it stopped; not on
  // every streamed event. Throttled (not reset on every render) so continuous
  // streaming neither starves saves nor tears down timers every frame.
  const saveWorkflows = useCallback((force = false): Promise<void>[] => {
    if (fixture.current) return [];
    const saving: Promise<void>[] = [];
    for (const tab of tabsRef.current) {
      const workflow = tab.workflow;
      if (workflow?.runId === undefined) continue;
      const steps = workflow.steps.map((step) => `${step.status}:${step.attempt}`).join();
      const mark =
        !force && workflow.phase === "running"
          ? `${steps}|${workflow.log.length}|${Math.floor(Date.now() / 30_000)}`
          : workflow;
      if (savedWorkflows.current.get(workflow.runId) === mark) continue;
      savedWorkflows.current.set(workflow.runId, mark);
      saving.push(window.klein.saveWorkflow(workflow.runId, savedWorkflow(workflow)).catch(() => undefined));
    }
    return saving;
  }, []);

  useEffect(() => {
    if (fixture.current || workflowSaveTimer.current !== undefined) return;
    workflowSaveTimer.current = window.setTimeout(() => {
      workflowSaveTimer.current = undefined;
      saveWorkflows();
    }, 700);
  }, [tabs, saveWorkflows]);

  useEffect(() => {
    if (fixture.current) return;
    const heartbeat = window.setInterval(() => saveWorkflows(), 30_000);
    return () => {
      window.clearInterval(heartbeat);
      if (workflowSaveTimer.current !== undefined) {
        window.clearTimeout(workflowSaveTimer.current);
        workflowSaveTimer.current = undefined;
      }
    };
  }, [saveWorkflows]);

  useEffect(() => timelineSaves.changed(), [tabs, timelineSaves]);
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "hidden") timelineSaves.saveHeld();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [timelineSaves]);

  // Unsent messages are looked at every couple of seconds rather than on each
  // key: they live outside React, so typing never renders the app.
  const saveDrafts = useCallback((): Promise<unknown> | undefined => {
    if (fixture.current || !draftsReady.current) return undefined;
    const saving: Promise<unknown>[] = [];
    const keep = new Set<string>();
    for (const tab of tabsRef.current) {
      if (tab.workflow !== undefined) continue;
      const key = draftKey(tab);
      keep.add(key);
      const view = onStartPage(tab)
        ? { draft: draftTexts.current.get(tab.id) ?? "", context: tab.draftContext ?? [] }
        : withUnsent(paneSnapshots.current.get(tab.id)?.(), tab);
      if (view === undefined) continue;
      const draft = { draft: view.draft, context: view.context ?? [], stash: [...stashOf(tab.id)] };
      const next = draft.draft === "" && draft.context.length === 0 && draft.stash.length === 0 ? undefined : JSON.stringify(draft);
      const prev = savedDrafts.current.get(key);
      if (prev === next) continue;
      if (next === undefined) savedDrafts.current.delete(key);
      else savedDrafts.current.set(key, next);
      saving.push(window.klein.saveDraft(key, next === undefined ? null : draft).catch(() => {
        // Restore prior record on failure so the next tick or quit retries saving.
        if (savedDrafts.current.get(key) === next) {
          if (prev === undefined) savedDrafts.current.delete(key);
          else savedDrafts.current.set(key, prev);
        }
      }));
    }
    for (const key of [...savedDrafts.current.keys()]) {
      if (keep.has(key)) continue;
      const prev = savedDrafts.current.get(key);
      savedDrafts.current.delete(key);
      saving.push(window.klein.saveDraft(key, null).catch(() => {
        if (!savedDrafts.current.has(key) && prev !== undefined) savedDrafts.current.set(key, prev);
      }));
    }
    return Promise.all(saving);
  }, []);
  useEffect(() => {
    if (!booted) return;
    draftsReady.current = true;
    const timer = window.setInterval(() => void saveDrafts(), 2_000);
    return () => window.clearInterval(timer);
  }, [booted, saveDrafts]);

  useEffect(() => window.klein.onSnapshot(() => {
    // IPC batches may still be waiting for an animation frame in a hidden
    // window. Fold them before handing over the exact point in the stream.
    flushSync(() => {
      flushSessions.current();
      flushRuns.current();
    });
    void saveDrafts();
    return tabsRef.current.map((tab) => {
      const view = onStartPage(tab)
        ? { draft: draftTexts.current.get(tab.id) ?? "", references: [] }
        : paneSnapshots.current.get(tab.id)?.();
      return view ? { ...tab, reopened: view } : tab;
    });
  }), []);

  // Leaving — a quit, a reload, the window closing — saves whatever is still
  // waiting, running turns' timelines and workflow views included.
  useEffect(() => {
    const flush = () => {
      flushSessions.current();
      flushRuns.current();
      return Promise.all([settingsFlusher.flush().catch(() => undefined), saveLayout(), saveDrafts(), ...tabsRef.current.map(saveTimeline), ...saveWorkflows(true)]);
    };
    const onHide = () => void flush();
    window.addEventListener("pagehide", onHide);
    const off = window.klein.onFlush(flush);
    return () => {
      window.removeEventListener("pagehide", onHide);
      off();
    };
  }, [saveDrafts, saveLayout, saveTimeline, saveWorkflows, settingsFlusher]);

  const builtTarget = targetOf(activeTab);
  const activeTargetKey = builtTarget ? targetKey(builtTarget) : "";
  // targetOf builds a new object every render; keep one per value, or the side
  // panel would re-read git status and the diff on every streamed update.
  const activeTarget = useMemo(() => builtTarget, [activeTargetKey]);
  /** The folder on screen now, for work that resumes after awaiting the user. */
  const activeTargetRef = useRef(activeTarget);
  activeTargetRef.current = activeTarget;
  // The folder the branch chip describes: chats sharing it keep the chip
  // steady, and a status read for another folder is never shown here.
  const gitKey = activeTarget
    ? `${activeTarget.projectId}:${activeTab?.execution?.cwd ?? activeTab?.worktree?.path ?? activeTab?.scratchDir ?? activeTarget.workflowId ?? ""}`
    : "";
  const gitInfo = git !== null && git.key === gitKey ? git.status : null;
  // Hide and stack detach the screen. Closing the terminal or its chat,
  // or moving the chat to a different folder, releases the actual PTY.
  const [terminals] = useState<TerminalSessions>(() => new Map());
  const sessionKey = activeTab && activeTarget ? terminalKey(activeTab, activeTarget) : undefined;
  const terminalCache = useMemo(() => sessionKey === undefined ? undefined : { sessions: terminals, sessionKey }, [terminals, sessionKey]);
  useEffect(() => {
    if (!terminals.size) return;
    const keep = new Set<string>();
    for (const tab of tabsRef.current) {
      if (!panels.get(tab.id).surfaces.some((surface) => surface.kind === "run")) continue;
      const target = targetOf(tab);
      if (target) keep.add(terminalKey(tab, target));
    }
    for (const [key, session] of terminals) {
      if (keep.has(key)) continue;
      terminals.delete(key);
      session.dispose();
    }
  }, [tabs, panels.get, targetOf, terminals]);
  useEffect(() => {
    const closeTerminals = () => {
      for (const session of terminals.values()) session.dispose();
      terminals.clear();
    };
    window.addEventListener("pagehide", closeTerminals);
    return () => {
      window.removeEventListener("pagehide", closeTerminals);
      closeTerminals();
    };
  }, [terminals]);
  const runActive = useRunActive(activeTarget);
  const runningProjects = useRunningProjects();
  // A local chat with no folder picked yet, or whose project was since removed.
  const noFolder = activeTab?.local === true && activeProject === undefined && !activeTab.scratchDir;
  /** The folder the active chat works in: its worktree when it has one. */
  const activeFolder = activeTab?.execution?.cwd ?? activeTab?.worktree?.path ?? activeTab?.scratchDir ?? activeProject?.path;
  const openInEditorLabel = `Open in ${editorName(settings.editorCommand) ?? editorName(defaultEditor ?? "") ?? "editor"}`;
  const workflowResume = useCallback((tabId: string) => void resumeRun(tabId), [resumeRun]);
  const workflowCancel = useCallback(
    (tabId: string) => {
      const runId = tabsRef.current.find((entry) => entry.id === tabId)?.workflow?.runId;
      if (runId === undefined) return;
      updateTab(tabId, (current) =>
        current.workflow === undefined ? current : { ...current, workflow: { ...current.workflow, stopping: true } },
      );
      void window.klein.cancelWorkflow(runId);
    },
    [updateTab],
  );
  const workflowRespond = useCallback(
    (tabId: string, stepId: string, requestId: string, allow: boolean, answers?: Record<string, string[]>) => {
      const runId = tabsRef.current.find((entry) => entry.id === tabId)?.workflow?.runId;
      if (runId === undefined) return;
      // Only that step's card: ids restart with each agent process.
      const settle = (update: Parameters<typeof resolvePermission>[2], inFlight = false) =>
        updateTab(tabId, (current) =>
          current.workflow === undefined
            ? current
            : {
                ...current,
                workflow: {
                  ...current.workflow,
                  steps: current.workflow.steps.map((step) =>
                    step.id === stepId
                      ? { ...step, items: resolvePermission(step.items, requestId, update, inFlight) }
                      : step),
                },
              });
      settle({ responding: true });
      void window.klein
        .respondWorkflow(runId, stepId, requestId, {
          behavior: allow ? "allow" : "deny",
          ...(answers !== undefined ? { answers } : {}),
        })
        .then(
          // Nothing waits on it any more (the run ended or already answered
          // it): it can't be allowed now, and an earlier answer stands.
          (answered) =>
            settle(
              answered
                ? { resolved: allow ? "allow" : "deny", ...(answers !== undefined ? { answers } : {}) }
                : { resolved: "deny", expired: true },
              true,
            ),
          (error: unknown) => {
            settle({ responding: false }, true);
            updateTab(tabId, (current) =>
              current.workflow === undefined
                ? current
                : {
                    ...current,
                    workflow: withLogEntry(current.workflow, "warning", describeError(error), stepId),
                  });
          },
        );
    },
    [updateTab],
  );
  const workflowReview = useCallback(() => openReview("review"), [openReview]);
  const clearFocusRun = useCallback(() => setFocusRun(undefined), []);
  useEffect(() => {
    if (fixture.current) {
      setGit(activeTarget === null ? null : { key: gitKey, status: fixtureGitStatus() });
      return;
    }
    if (activeTarget === null) {
      setGit(null);
      return;
    }
    let cancelled = false;
    const key = gitKey;
    const load = () =>
      void window.klein.gitStatus(activeTarget).then(
        (status) => !cancelled && setGit({ key, status }),
        () => !cancelled && setGit(null),
      );
    load();
    window.addEventListener("focus", load);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", load);
    };
    // Keyed by value: the target object is rebuilt on every render. gitKey
    // too, as a tab's folder can change under the same chat (a workflow's
    // worktree arriving, say).
  }, [activeTargetKey, gitKey, sideRefresh]);

  // The composer's usage popover asks for Settings → Usage this way; it has no route to the app's state.
  useEffect(() => {
    const open = () => {
      setSettingsSection("usage");
      setSettingsOpen(true);
    };
    window.addEventListener("klein:usage", open);
    return () => window.removeEventListener("klein:usage", open);
  }, []);
  // An error about an agent's sign-in offers its setup steps the same way.
  useEffect(() => {
    const open = () => setOnboarding(true);
    window.addEventListener(SETUP_EVENT, open);
    return () => window.removeEventListener(SETUP_EVENT, open);
  }, []);

  useEffect(() => window.klein.onFocusTab((tabId) =>
    tabId === "machines" || tabId.startsWith("machines:") ? focusMachines(tabId) : activate(tabId)), [activate]);
  useEffect(() => {
    const open = (event: Event) => {
      const tab = tabsRef.current.find((t) => t.id === activeRef.current);
      setSettingsSection({
        request: ++machineRequest.current,
        machine: {
          ...(tab && { id: tab.connectionId, projectId: tab.projectId }),
          ...(tab?.chatId && { chatId: tab.chatId }),
          ...(event as CustomEvent<MachineLocation>).detail,
        },
      });
      setSettingsOpen(true);
    };
    window.addEventListener("klein:machines-open", open);
    return () => window.removeEventListener("klein:machines-open", open);
  }, []);

  useEffect(() => window.klein.remote.onEvent((event) => { if (event.type === "state") setRemote(event.state); }), []);

  // ---- Klein Computer ---------------------------------------------------------------

  useEffect(
    () =>
      window.klein.onComputer((event) => {
        switch (event.type) {
          case "state":
            setComputer(event.state);
            return;
          case "settings": {
            const next = { ...settingsRef.current, computer: event.computer };
            settingsRef.current = next;
            setSettings(next);
            return;
          }
          case "show": {
            const tab = tabsRef.current.find((entry) => entry.chatId === event.chatId);
            if (!tab) return;
            activate(tab.id);
            // `klein --computer-show` (the bar widget's Watch, a notification): show the desktop.
            if (computerRef.current.chats.some((chat) => chat.chatId === event.chatId && chat.desktop)) setSidePanel("computer");
            return;
          }
          case "prompt": {
            // Main notifies about it (Omarchy's notifications, or Electron's) when the chat is not in front.
            const { prompt } = event;
            computerPrompts.current.set(prompt.id, prompt);
            const tab = tabsRef.current.find((entry) => entry.chatId === prompt.chatId);
            if (tab) {
              updateTab(tab.id, (current) => ({ ...current, items: addComputerPrompt(current.items, prompt) }));
            } else {
              // A chat with no tab: one opens in the background, so the call is not left waiting unseen.
              commitTabs(placeComputerPrompts(tabsRef.current, [prompt], chatsRef.current, activeRef.current, pinnedProjectIds()));
            }
            return;
          }
          case "first-action":
            // Computer and browser use never open the side panel on their own: the user opens it.
            return;
          case "stalled":
            setComputerStalled((current) => {
              const { [event.chatId]: _gone, ...rest } = current;
              return event.reason === undefined ? rest : { ...rest, [event.chatId]: event.reason };
            });
            return;
          case "accent":
            setComputerAccent(event.color);
            return;
          case "action":
            return;
          case "prompt-closed":
            computerPrompts.current.delete(event.id);
            setTabs((current) =>
              current.map((tab) =>
                tab.items.some((item) => item.kind === "permission" && item.request.id === event.id)
                  ? { ...tab, items: closeComputerPrompt(tab.items, event.id, event.answer) }
                  : tab,
              ),
            );
            return;
        }
      }),
    [activate, commitTabs, pinnedProjectIds, updateTab],
  );

  // Klein Sites: where to publish, asked in the chat; the sites list kept current.
  useSiteEvents(tabsRef, updateTab);

  const respondComputer = useCallback(
    (tabId: string, promptId: string, answer: PromptAnswer) => {
      updateTab(tabId, (tab) => ({ ...tab, items: closeComputerPrompt(tab.items, promptId, answer) }));
      void window.klein.respondComputer(promptId, answer);
    },
    [updateTab],
  );

  const controlComputer = useCallback((tabId: string, action: ComputerControl) => {
    const chatId = tabsRef.current.find((tab) => tab.id === tabId)?.chatId;
    if (chatId === undefined) return;
    if (action === "take-over") {
      setSidePanel("computer");
      void window.klein.takeOverComputer(chatId);
      return;
    }
    // From a handoff card: on the user's screen, the watch workspace or the one they are on.
    void window.klein.popOutComputer(chatId, undefined, true).catch(() => console.warn("klein: pop out failed."));
  }, []);

  // The live view's frames: only for the open pane, and none when the active chat
  // has no desktop or Klein is hidden.
  const activeComputer = computerFor(computer, activeTab?.chatId);
  const activeDesktop = activeComputer?.desktop !== undefined;
  const computerPaneOpen = sidePanel === "computer" && activeComputer !== undefined;
  const [pageVisible, setPageVisible] = useState(() => document.visibilityState === "visible");
  useEffect(() => {
    const onVisibility = () => setPageVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);
  useEffect(() => {
    const scale = window.devicePixelRatio || 1;
    window.klein.watchComputer(
      activeTabChatId !== undefined && activeDesktop && computerPaneOpen && pageVisible
        ? { chatId: activeTabChatId, mode: "live", width: Math.round(Math.min(460, window.innerWidth * 0.42) * scale) }
        : undefined,
      activeTabChatId,
    );
  }, [activeTabChatId, activeDesktop, computerPaneOpen, pageVisible]);

  useEffect(() => window.klein.onThemes(setThemes), []);
  useEffect(() => window.klein.onPets(setPets), []);

  const theme = findTheme(themes, settings.colorTheme);
  // Not before bootstrap: the theme restored from last time stands until then.
  useEffect(() => {
    if (booted) applyTheme(theme, prefersDark);
  }, [booted, theme, prefersDark]);

  // The Omarchy accent draws the agent's cursor and links while Klein's own
  // colours (or Omarchy's) are on; any other theme brings its own accent.
  const desktopAccent = theme.id === DEFAULT_THEME || theme.id === "omarchy" ? computerAccent : undefined;
  useEffect(() => {
    if (desktopAccent) document.documentElement.style.setProperty("--computer-accent", desktopAccent);
    else document.documentElement.style.removeProperty("--computer-accent");
  }, [desktopAccent]);

  /** Chats whose agent is using the computer: their tabs carry a small screen. */
  const computerChats = useMemo(
    () => new Set(computer.chats.filter((chat) => chat.desktop !== undefined || chat.pairedTargets?.length || chat.busy || chat.waiting).map((chat) => chat.chatId)),
    [computer],
  );

  /**
   * `klein <folder>…` while running: each folder's project in a chat, as at
   * launch. The last ends up in front.
   */
  useEffect(
    () =>
      window.klein.onOpenProjects((projects) => {
        const ids = new Set(projects.map((project) => project.id));
        projectsRef.current = sortProjects([...projects, ...projectsRef.current.filter((entry) => !ids.has(entry.id))]);
        setProjects(projectsRef.current);
        const folders = projects.map((project) => ({
          projectId: project.id,
          connectionId: project.connectionId ?? LOCAL_CONNECTION_ID,
        }));
        // A new chat starts on the default effort, so its picker shows what its first turn sends.
        const opened = openFolderChats(tabsRef.current, activeRef.current, folders, settingsRef.current.defaultEffort, pinnedProjectIds());
        commitTabs(opened.tabs);
        for (const { projectId, connectionId } of folders) {
          expandGroup(projectId);
          ensureProviders(connectionId);
        }
        if (opened.activeId !== undefined) activate(opened.activeId);
      }),
    [activate, commitTabs, ensureProviders, expandGroup, pinnedProjectIds],
  );

  /**
   * A klein:// link (main/deep-links.ts): its chat, maybe new and maybe in a
   * project new to this window, opened in front.
   */
  useEffect(
    () =>
      window.klein.onOpenChat(({ chat, project, backgroundSessionId }) => {
        if (fixture.current) return;
        if (project.id !== NO_PROJECT && !projectsRef.current.some((entry) => entry.id === project.id)) {
          projectsRef.current = sortProjects([project, ...projectsRef.current]);
          setProjects(projectsRef.current);
        }
        chatsRef.current = sortChats([chat, ...chatsRef.current.filter((entry) => entry.id !== chat.id)]);
        setChats(chatsRef.current);
        expandGroup(chat.projectId);
        ensureProviders(chat.connectionId);
        if (backgroundSessionId === undefined) {
          openChat(chat);
          return;
        }
        const next = placeHostedChat(tabsRef.current, chat, pinnedProjectIds());
        const tab = next.find((entry) => entry.chatId === chat.id);
        if (!tab || tab.status === "starting" || tab.sessionId === backgroundSessionId) return;
        if (next !== tabsRef.current) {
          const { tab: closed, stack } = takeChat(closedRef.current, chat.id);
          if (closed) {
            commitClosed(stack);
            if (closed.view) tab.reopened = closed.view;
          }
          commitTabs(next);
        }
        // startSession returns the already running session for a known chat.
        void start(tab.id, { chatId: chat.id, provider: chat.provider, projectId: chat.projectId, connectionId: chat.connectionId });
      }),
    [commitClosed, commitTabs, ensureProviders, expandGroup, openChat, pinnedProjectIds, start],
  );

  /**
   * An agent's thread tools (main/threads.ts): a new chat started beside the
   * chat that asked, or a message sent to another chat, the way the user
   * would. Neither takes the user's focus; the tab is marked unread instead.
   * Resolves with the chat's id.
   */
  const runThreadRequest = useCallback(
    async (request: ThreadRequest): Promise<{ chatId: string; steered?: boolean; steerError?: string }> => {
      const asking = request.kind === "start" ? request.startedBy : request.from;
      const beside = tabsRef.current.find((tab) => tab.chatId === asking)?.id;
      if (request.kind === "start") {
        const project = projectsRef.current.find((entry) => entry.id === request.projectId);
        if (project === undefined && request.projectId !== NO_PROJECT) throw new Error("That project is no longer in Klein.");
        const connectionId = project?.connectionId ?? LOCAL_CONNECTION_ID;
        ensureProviders(connectionId);
        const draft: Tab = {
          ...draftTab(request.projectId, connectionId),
          provider: request.provider,
          draftMode: request.mode,
          isolate: request.worktree,
          ...(request.execution && { executionHint: request.execution }),
          // A subthread opens under the chat that asked; a thread of its own is a top-level chat.
          ...(request.independent ? { spawnedFrom: request.startedBy } : { startedBy: request.startedBy }),
          // The agent's pick, else what the user's new chats get.
          ...(request.model !== undefined ? { model: request.model } : {}),
          effort: request.effort ?? settingsRef.current.defaultEffort,
          unread: true,
        };
        // A subthread goes under the chat that started it, after the threads it started before.
        commitTabs(
          request.independent
            ? insertTab(tabsRef.current, draft, undefined, pinnedProjectIds())
            : insertStartedChat(tabsRef.current, draft, pinnedProjectIds()),
        );
        const sent = await sendFromDraft(draft.id, { text: request.text, shown: request.shown, attachments: [], from: request.origin });
        const started = tabsRef.current.find((tab) => tab.id === draft.id);
        if (sent === false || started?.chatId === undefined) {
          // A draft nobody typed in, left with an error: the agent hears why, and it goes.
          if (started !== undefined && started.chatId === undefined) {
            commitTabs(tabsRef.current.filter((tab) => tab.id !== draft.id));
          }
          throw new Error(started?.error ?? "The new thread's agent didn't start.");
        }
        return { chatId: started.chatId };
      }

      let tab = tabsRef.current.find((entry) => entry.chatId === request.chatId);
      if (tab === undefined) {
        // Not open: it opens beside the asking chat, as a chat from history would.
        const chat =
          chatsRef.current.find((entry) => entry.id === request.chatId)
          ?? (await window.klein.listChats()).find((entry) => entry.id === request.chatId);
        if (chat === undefined) throw new Error("That thread is gone.");
        tab = {
          ...draftTab(chat.projectId, chat.connectionId),
          chatId: chat.id,
          provider: chat.provider,
          title: chat.title,
          status: "cold",
          ...(chat.pinned === true ? { pinned: true } : {}),
        };
        commitTabs(insertTab(tabsRef.current, tab, beside, pinnedProjectIds()));
        ensureProviders(chat.connectionId);
      }
      const tabId = tab.id;
      // Another start of it is under way (the user woke it a moment ago): its outcome decides.
      for (let waited = 0; tabsRef.current.find((entry) => entry.id === tabId)?.status === "starting"; waited += 100) {
        if (waited > START_WAIT_MS) throw new Error("That thread's agent is taking too long to start.");
        await new Promise((resolve) => window.setTimeout(resolve, 100));
      }
      const current = tabsRef.current.find((entry) => entry.id === tabId);
      if (current === undefined) throw new Error("That thread was closed.");
      if (current.provider === undefined) throw new Error("That thread has no agent to send to.");
      if (current.sessionId === undefined || current.status !== "live" || current.ended) {
        const result = await start(tabId, {
          provider: current.provider,
          projectId: current.projectId,
          connectionId: current.connectionId,
          ...(current.chatId !== undefined ? { chatId: current.chatId } : {}),
        });
        if (result === undefined) {
          throw new Error(tabsRef.current.find((entry) => entry.id === tabId)?.error ?? "That thread's agent didn't start.");
        }
      }
      const outcome = await sendPrompt(
        tabId,
        { text: request.text, shown: request.shown, attachments: [], from: request.origin },
        request.steer === true ? { steer: true, awaitSteer: true } : undefined,
      );
      if (activeRef.current !== tabId) updateTab(tabId, (entry) => ({ ...entry, unread: true }));
      return {
        chatId: request.chatId,
        ...(outcome.steered !== undefined ? { steered: outcome.steered } : {}),
        ...(outcome.steerError !== undefined ? { steerError: outcome.steerError } : {}),
      };
    },
    [commitTabs, ensureProviders, pinnedProjectIds, sendFromDraft, sendPrompt, start, updateTab],
  );

  // A thread that reports back moved on: its card in the chat that started it follows.
  useEffect(
    () =>
      window.klein.onThreadReport((report) => {
        const tab = tabsRef.current.find((entry) => entry.chatId === report.parentChatId);
        if (tab !== undefined) updateTab(tab.id, (current) => ({ ...current, items: applyThreadCard(current.items, report) }));
      }),
    [updateTab],
  );

  useEffect(
    () =>
      window.klein.onThreadRequest(({ id, request }) => {
        void runThreadRequest(request).then(
          (reply) => window.klein.threadReply(id, reply),
          (error: unknown) => window.klein.threadReply(id, { error: describeError(error) }),
        );
      }),
    [runThreadRequest],
  );

  // The window title is what Hyprland, switchers and bars show for Klein.
  const appName = nightly ? "Klein (Nightly)" : "Klein";
  const baseTitle = activeTab !== undefined ? `${activeTab.title} — ${appName}` : appName;
  const title = derivedTabs.anyAwaiting ? `● ${baseTitle}` : baseTitle;
  useEffect(() => {
    document.title = title;
  }, [title]);
  // Approvals dropped without an answer (a stopped turn, a closed tab) take
  // their notifications with them.
  const approvals = derivedTabs.approvals;
  const approvalsKey = derivedTabs.approvalsKey;
  useEffect(() => {
    void window.klein.pendingApprovals(approvals);
  }, [approvalsKey]);

  // While Klein asks the user something in the window (an open approval
  // card in any tab, cold ones and Klein Computer's prompts included, or any
  // ConfirmDialog anywhere), custom UI stands aside: no custom CSS that could
  // hide or disguise Allow and Deny, no custom surface over them, no custom
  // palette commands. It isn't paused (Settings and the toolbar say nothing),
  // and it comes back the moment the question is answered. The style hook
  // empties the stylesheet in a layout effect, so the question never paints styled.
  const cardsAsking = derivedTabs.cardsAsking;
  const dialogsAsking = useLiveUiShieldCount() > 0;
  const liveUiShielded = cardsAsking || dialogsAsking;
  /** Paused or shielded: custom surfaces' actions don't run, and a sequence already going stops. */
  const liveUiBlockedRef = useRef(false);
  const liveUiBlocked = liveUi.suspended || liveUiShielded;
  // An approval card appearing moves the epoch on too (dialogs and pauses do so themselves, as they happen).
  if (liveUiBlocked && !liveUiBlockedRef.current) bumpLiveUiEpoch();
  liveUiBlockedRef.current = liveUiBlocked;
  /**
   * Null while custom UI is paused or shielded, as main last said and as any
   * dialog holds it right now; otherwise the epoch, which every pause or
   * shield moves on.
   */
  const liveUiToken = useCallback<LiveUiToken>(
    () => (liveUiSuspendedRef.current || liveUiBlockedRef.current || liveUiShieldHeld() ? null : getLiveUiEpoch()),
    [],
  );
  const activeLiveUi = useMemo(() => shieldLiveUi(liveUi, liveUiShielded), [liveUi, liveUiShielded]);
  useLiveUiStyle(activeLiveUi);

  const saveSettings = useCallback(async (next: Settings) => {
    // This save carries the background too, and a trailing one sent after it would undo it.
    window.clearTimeout(backdropSave.current);
    settingsRef.current = next;
    // A fixture runs on default settings; saving them would write over the real ones.
    if (fixture.current) {
      setSettings(next);
      return;
    }
    setSettings(await window.klein.saveSettings(next));
  }, []);

  // The settings page applies each change at once and saves shortly after the
  // last one, so typing a command doesn't write the workspace per keystroke.
  // Changes merge into the latest settings, never a copy the page held.
  const settingsSave = useRef<number | undefined>(undefined);
  const flushSettings = settingsFlusher.flush;
  const patchSettings = useCallback((patch: SettingsPatch) => {
    const before = settingsRef.current;
    const next = mergeSettingsPatch(before, patch);
    settingsRef.current = next;
    setSettings(next);
    // The open blank composer follows Settings until the user makes a chat-specific choice.
    if (patch.defaultModel !== undefined || patch.defaultEffort !== undefined) {
      setTabs((current) => current.map((tab) =>
        tab.status === "draft" && tab.provider === undefined && tab.model === null
          ? { ...tab, effort: next.defaultEffort }
          : tab));
    }
    // A fixture runs on default settings; saving them would write over the real ones.
    if (fixture.current) return;
    // Only what actually changed is queued for main: a whole pet or computer object shrinks to its moved fields.
    const delta = patchDelta(before, patch);
    if (Object.keys(delta).length === 0) return;
    settingsFlusher.queue(delta);
    window.clearTimeout(settingsSave.current);
    const save = () => {
      flushSettings().then(
        () => setSettingsError(null),
        (error: unknown) => setSettingsError(describeError(error)),
      );
    };
    if (delta.telemetryEnabled !== undefined || delta.onboarded !== undefined) save();
    else settingsSave.current = window.setTimeout(save, 250);
  }, [flushSettings]);
  const closeSettings = useCallback(() => {
    setSettingsOpen(false);
    setSettingsSection((target) => typeof target === "string" ? target : "machines");
  }, []);
  const finishOnboarding = (provider?: ProviderId) => {
    setOnboarding(false);
    if (provider !== undefined) {
      // From the ref: a closure over this render's tab would keep its chat in memory after it closes.
      const front = tabsRef.current.find((entry) => entry.id === activeRef.current);
      if (front?.status === "draft" && front.workflow === undefined && front.connectionId === LOCAL_CONNECTION_ID) {
        // The page behind the welcome goes on with this account, and what is typed there stays.
        updateTab(front.id, ({ error: _solved, ...current }) => (provider === current.provider ? current
          : { ...current, provider, model: null, effort: settingsRef.current.defaultEffort, fastMode: undefined }));
        select(front.id, front.projectId);
      } else newTab(NO_PROJECT, provider);
    }
    if (!settingsRef.current.onboarded) patchSettings({ onboarded: true });
  };

  // The background applies at once; dragging the strength slider shouldn't write
  // the workspace on every step, so the save trails the last change.
  const backdropSave = useRef<number | undefined>(undefined);
  const changeBackdrop = useCallback((backdrop: BackdropSetting) => {
    // Only the fields that moved (dragging strength sends strength), for main to merge.
    const delta = patchDelta(settingsRef.current, { backdrop });
    const next = { ...settingsRef.current, backdrop };
    settingsRef.current = next;
    setSettings(next);
    // Nothing moved (the image already shown, picked again): a save still waiting stays put.
    if (fixture.current || Object.keys(delta).length === 0) return;
    window.clearTimeout(backdropSave.current);
    settingsFlusher.queue(delta);
    backdropSave.current = window.setTimeout(() => void flushSettings().catch(() => undefined), 300);
  }, [flushSettings]);

  // ---- keyboard ---------------------------------------------------------------------

  /**
   * The chats in the order they are shown: the sidebar's sorted, filtered
   * list. Collapsed groups don't count.
   */
  const shownTabs = useCallback((): Tab[] => {
    const all = visibleTabs(tabsRef.current, collapsedRef.current);
    const byId = new Map(tabsRef.current.map((tab) => [tab.id, tab]));
    const listed = listedTabIds().flatMap((id) => byId.get(id) ?? []);
    return listed.length > 0 ? listed : all;
  }, []);
  /** Those of the computer on screen, when only one computer's chats are shown. */
  const openTabs = useCallback(() => (workspaceScopeRef.current === LOCAL_CONNECTION_ID
    ? tabsRef.current : tabsRef.current.filter((tab) => tab.connectionId === workspaceScopeRef.current)), []);
  const { walking, step } = useChatWalk({
    activeTabId,
    activeId: useCallback(() => activeRef.current, []),
    open: openTabs,
    listed: shownTabs,
    activate: useCallback((tabId) => activate(tabId, "later"), [activate]),
  });

  // The chat the user stays on is the one opened last, and still is when
  // they leave it; one passed through on the way (⌃Tab) doesn't count.
  useEffect(() => {
    if (activeTabId === undefined) return;
    const tabId = activeTabId;
    let stayed = false;
    const stamp = () => updateTab(tabId, (tab) => ({ ...tab, openedAt: Date.now() }));
    const timer = window.setTimeout(() => {
      stayed = true;
      stamp();
    }, OPENED_AFTER_MS);
    return () => {
      window.clearTimeout(timer);
      if (stayed) stamp();
    };
  }, [activeTabId, updateTab]);

  // Where the last "needs you" jump went, so the next one goes on from there
  // even though showing a finished chat has taken it out of the queue. Only
  // while the user stays there: going anywhere else some other way forgets it.
  const lastJump = useRef<AttentionMark | undefined>(undefined);
  useEffect(() => {
    if (lastJump.current?.tabId !== activeTabId) lastJump.current = undefined;
  }, [activeTabId]);
  const nextNeedingYou = useCallback(
    () => {
      const target = nextAttention(tabsRef.current, activeRef.current, lastJump.current);
      if (target === undefined) {
        // Already on the only chat waiting on you: show what it asks, centered
        // so the composer floating over the thread's foot can't cover it.
        const active = tabsRef.current.find((tab) => tab.id === activeRef.current);
        const requestId = active !== undefined && awaitingApproval(active) ? openRequestIds(active)[0] : undefined;
        if (requestId === undefined) return;
        document
          .querySelector(`.chat[data-active="true"] [data-request-id="${CSS.escape(requestId)}"]`)
          ?.scrollIntoView({ block: "center" });
        return;
      }
      lastJump.current = markJump(tabsRef.current, target);
      activate(target.tab.id);
    },
    [activate],
  );

  /** Not if the user has gone elsewhere since, or the agent didn't take the message. */
  const leaveSent = useCallback((tabId: string) => {
    const tab = tabsRef.current.find((entry) => entry.id === tabId);
    if (activeRef.current === tabId && (tab?.running || tab?.queue.some(isUnsent))) goToNextChat();
  }, []);

  const openPalette = useCallback(() => {
    setSidebarOpen(false);
    refreshChats();
    refreshRuns();
    setPaletteOpen(true);
  }, [refreshChats, refreshRuns]);

  // ⌘B shows and hides the chats list.
  const toggleSidebar = useCallback(() => {
    if (compact) {
      setSidebarOpen((open) => !open);
      return;
    }
    // Stepped aside for the side panel: bringing it back closes the panel.
    if (crowded) {
      setSidePanel(null);
      setChatsHidden(false);
      return;
    }
    setChatsHidden((hidden) => !hidden);
  }, [compact, crowded, setSidePanel]);

  // ⌘T / ⌘W / ⇧⌘T / ⌘K / ⌘O arrive as menu commands (see buildMenu in the main process);
  // only the shortcuts with no menu item are handled here.
  useEffect(
    () =>
      window.klein.onMenuCommand((command) => {
        // Safe mode works whatever is in front, a broken custom dialog included.
        if (command === "toggle-live-ui") {
          void liveUiApi()?.setSuspended(!liveUiRef.current.suspended).then(applyLiveUi, reportLaunch);
          return;
        }
        // A dialog in front owns the keys: nothing changes behind it, and
        // nothing stacks on it, but ⌘K still toggles the palette shut.
        if (modalOpen()) {
          if (command === "search") setPaletteOpen(false);
          return;
        }
        switch (command) {
          case "new-tab":
            newChatRef.current();
            break;
          case "close-tab":
            // Only what can't be settled closes: a page not sent yet, a workflow, a chat that waits for an answer.
            if (!putAwayActiveChat() && activeRef.current !== undefined) closeTab(activeRef.current);
            break;
          case "reopen-tab":
            if (!reopenSettled(closedRef.current.at(-1)?.closedAt ?? 0)) void reopenClosed();
            break;
          case "search":
            openPalette();
            break;
          case "find":
            // The chat on screen opens its find bar (see FindBar); in the document pane, it finds in the PDF.
            window.dispatchEvent(
              new Event(document.activeElement?.closest(".document-pane[data-state='open']") ? FIND_DOCUMENT_EVENT : "klein:find"),
            );
            break;
          case "toggle-history":
            toggleSidebar();
            break;
          case "open-project":
            if (workspaceScopeRef.current !== LOCAL_CONNECTION_ID) {
              setBrowsing(workspaceScopeRef.current);
            } else {
              void addProject();
            }
            break;
          case "next-tab":
            step("recent", 1);
            break;
          case "prev-tab":
            step("recent", -1);
            break;
          case "next-attention":
            nextNeedingYou();
            break;
          case "help":
            setSettingsSection("help");
            setSettingsOpen(true);
            break;
          case "settings":
            setSettingsOpen(true);
            break;
          case "review":
            setSidePanel((current) => (current === "review" ? null : "review"));
            setSideRefresh((value) => value + 1);
            break;
          case "run":
            setSidePanel((current) => (current === "run" ? null : "run"));
            break;
          case "checklist":
            setSidePanel((current) => (current === "checklist" ? null : "checklist"));
            break;
          case "choose-model":
            window.dispatchEvent(new Event(CHOOSE_MODEL_EVENT));
            break;
          case "dictate":
            window.dispatchEvent(new Event(DICTATE_EVENT));
            break;
          case "settle-chat":
            settleActiveChat();
            break;
          case "pin-chat":
            if (activeRef.current !== undefined) togglePinTab(activeRef.current);
            break;
        }
      }),
    [addProject, applyLiveUi, closeTab, nextNeedingYou, openPalette, reopenClosed, reportLaunch, step, togglePinTab, toggleSidebar],
  );

  // Live checklist updates from main (MCP tool calls, native plan/todo events, Cursor fenced blocks, user edits).
  useEffect(
    () =>
      window.klein.checklists.onChange(({ chatId, checklist }) => {
        setChecklists((current) => {
          if (checklist === null) {
            if (current[chatId] === undefined) return current;
            const next = { ...current };
            delete next[chatId];
            return next;
          }
          return { ...current, [chatId]: checklist };
        });
      }),
    [],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // ⌘N stays in the active chat's project, or outside one. ⌘T goes to the project last used.
      const shortcut = tabShortcut(event);
      if (shortcut === undefined || modalOpen()) return;
      event.preventDefault();
      if (shortcut.kind === "new") {
        // Held down, it makes one chat, not one per repeat.
        if (!event.repeat) handleScopedNewTab(activeTabProjectId);
        return;
      }
      if (shortcut.kind === "step") {
        step("list", shortcut.direction);
        return;
      }
      // Numbered as they're shown: tabs in collapsed groups don't count.
      const list = shownTabs();
      const target = shortcut.kind === "last" ? list[list.length - 1] : list[shortcut.index];
      if (target) activate(target.id);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [activate, activeTabProjectId, handleScopedNewTab, shownTabs, step]);

  // ---- Live UI actions -----------------------------------------------------------------

  /**
   * What a custom button, dialog, command or frame asked for. Read through a
   * ref, so the runner handed to the surfaces never changes and always sees
   * the chat on screen now.
   */
  const uiActionRef = useRef<(action: UiAction, origin?: UiActionOrigin) => Promise<void>>(async () => undefined);
  uiActionRef.current = async (input: UiAction, origin?: UiActionOrigin): Promise<void> => {
    // Checked again here, after a modal filled in its {{fields}}: an over-long
    // command or link, or a bad scheme, throws (reported) before anything asks or runs.
    const action = validateAction(input);
    // A custom surface's action, while custom UI is paused or Klein is asking the user something: dropped.
    if (origin !== undefined && liveUiBlockedRef.current) return;
    const api = liveUiApi();
    const settle = async (pending: Promise<LiveUiState> | undefined) => {
      const next = await pending;
      if (next !== undefined) applyLiveUi(next);
    };
    /**
     * A frame's privileged step waits for the user's yes in an OS dialog, which
     * custom CSS can't restyle or hide; without one to ask, it doesn't run.
     */
    // Klein's own chrome isn't custom UI: pausing doesn't concern it.
    const token: LiveUiToken = origin === undefined ? () => 0 : liveUiToken;
    const allowed = (step: UiAction, where = activeProject?.name ?? "this project") =>
      frameAllows(step, origin, where, api?.confirmAction?.bind(api), token);
    switch (action.type) {
      case "open-modal":
        await settle(api?.openModal(action.modalId));
        return;
      case "close-modal":
        await settle(api?.closeModal());
        return;
      case "toggle-surface":
        await settle(api?.toggle(action.surfaceId));
        return;
      case "set-surface-enabled":
        await settle(api?.toggle(action.surfaceId, action.enabled));
        return;
      case "toggle-style":
        await settle(api?.toggle(action.styleId));
        return;
      case "send-prompt": {
        const tab = tabsRef.current.find((entry) => entry.id === activeRef.current);
        if (tab === undefined || tab.workflow !== undefined) {
          setLaunchError({ text: "Open a chat to send this prompt to.", at: Date.now(), tone: "warning" });
          return;
        }
        // A frame's prompt only ever waits in the composer; a native custom button
        // may send, once the user says yes (in the OS dialog) to that prompt in that chat.
        const draft = onStartPage(tab);
        if (action.submit === true && origin?.fromFrame !== true && (draft || tab.sessionId !== undefined)) {
          const tabAt = tab.id;
          const sessionAt = tab.sessionId;
          if (!(await allowed(action, draft ? "a new chat" : `“${tab.title || "this chat"}”`))) return;
          // Still the chat it was asked about: same tab on screen, same session, not a workflow.
          const fresh = tabsRef.current.find((entry) => entry.id === tabAt);
          if (activeRef.current !== tabAt || fresh === undefined || fresh.workflow !== undefined || fresh.sessionId !== sessionAt) return;
          const prompt = settingsRef.current.censorSwearWords ? filterSwearWords(action.prompt) : action.prompt;
          if (onStartPage(fresh)) await sendFromDraft(fresh.id, { text: prompt, attachments: [] });
          else await send(fresh.id, { text: prompt, attachments: [] });
          return;
        }
        // Otherwise it waits in the composer for the user to send.
        updateTab(tab.id, (current) => ({ ...current, prefill: { text: action.prompt, nonce: Date.now() } }));
        return;
      }
      case "run-command": {
        // As /run: only in a folder on this computer.
        const tabAt = activeRef.current;
        /** The directory it would run in: the chat's worktree, else its project's folder. */
        const dirOf = (tabId: string | undefined) => {
          const tab = tabsRef.current.find((entry) => entry.id === tabId);
          return tab?.execution?.cwd ?? tab?.worktree?.path ?? tab?.scratchDir ?? projectsRef.current.find((project) => project.id === tab?.projectId)?.path;
        };
        const dirAt = dirOf(tabAt);
        if (activeTarget === null || dirAt === undefined) {
          setLaunchError({ text: "Run commands require a local project folder.", at: Date.now(), tone: "warning" });
          return;
        }
        const folderAt = targetKey(activeTarget);
        // The folder the user approves it for: the Run tab won't start it in any other.
        const runTab = tabsRef.current.find((entry) => entry.id === tabAt);
        const runAt = runFolder(activeTarget, runTab?.worktree, runTab?.execution?.cwd);
        // Main resolves the directory (through symlinks) before anyone approves it,
        // and says whether it has Live UI paused. A custom surface's command
        // goes no further without both; Klein's own chrome falls back to the path it knows.
        let resolved: { dir: string; identity: { dev: number; ino: number }; pauseEpoch: number | null } | undefined;
        try {
          resolved = await api?.resolveRunDir?.(activeTarget);
        } catch (error) {
          if (origin !== undefined) {
            setLaunchError({ text: `Couldn't resolve the folder to run in: ${describeError(error)}`, at: Date.now(), tone: "warning" });
            return;
          }
        }
        if (origin !== undefined && (resolved === undefined || resolved.pauseEpoch === null)) return;
        const dirResolved = resolved?.dir;
        // The dialog names the true directory, the one main will insist on.
        if (!(await allowed(action, dirResolved ?? dirAt))) return;
        // The epoch the yes was given in: a pause or shield before the Run tab starts it voids it.
        const approvedEpoch = token();
        if (approvedEpoch === null) return;
        // Still the chat, folder and directory it was asked in: the OS dialog doesn't hold the window still.
        const folderNow = activeTargetRef.current;
        if (activeRef.current !== tabAt || folderNow === null || targetKey(folderNow) !== folderAt || dirOf(tabAt) !== dirAt) return;
        // As /run does: the Run tab opens with the command running. Main checks it runs in `dir`, too.
        setRunSeed({
          command: action.command,
          nonce: Date.now(),
          folder: runAt,
          // The directory as approved, and which folder it was (device, inode): main refuses anything else.
          ...(resolved !== undefined ? { dir: resolved.dir, identity: resolved.identity } : {}),
          ...(resolved !== undefined && resolved.pauseEpoch !== null ? { mainPauseEpoch: resolved.pauseEpoch } : {}),
          ...(origin !== undefined ? { epoch: approvedEpoch } : {}),
        });
        openReview("run");
        return;
      }
      case "set-theme":
        patchSettings({
          ...(action.colorTheme !== undefined ? { colorTheme: action.colorTheme } : {}),
          ...(action.mode !== undefined ? { theme: action.mode } : {}),
        });
        return;
      case "klein-command":
        switch (action.command) {
          case "new-tab":
            handleScopedNewTab();
            return;
          case "search":
            openPalette();
            return;
          case "settings":
            setSettingsOpen(true);
            return;
          case "review":
            openReview("review");
            return;
          case "run":
            openReview("run");
            return;
          case "toggle-history":
            toggleSidebar();
            return;
          case "next-attention":
            nextNeedingYou();
            return;
          case "find":
            window.dispatchEvent(new Event("klein:find"));
            return;
        }
        return;
      case "open-url":
        if (!(await allowed(action))) return;
        // The main process opens web links in the browser.
        window.open(action.url);
        return;
      case "notify":
        setLaunchError({ text: action.message, at: Date.now(), tone: action.tone ?? "info" });
        return;
      case "copy":
        await navigator.clipboard.writeText(action.text);
        setLaunchError({ text: "Copied to clipboard", at: Date.now(), tone: "done" });
        return;
      case "sequence":
        // A frame's sequence keeps its origin: each privileged step asks on its own.
        // Pause, or a question coming up, between two steps stops the rest.
        await runSteps(action.actions, (step) => uiActionRef.current(step, origin), token);
        return;
    }
  };
  const runUiAction = useCallback<UiActionRunner>(
    (action, origin) => void uiActionRef.current(action, origin).catch(reportLaunch),
    [reportLaunch],
  );
  const manageLiveUi = useCallback(() => {
    setSettingsSection("appearance");
    setSettingsOpen(true);
    requestAnimationFrame(() => {
      const group = document.querySelector<HTMLDetailsElement>("details.live-ui-settings");
      if (group) {
        group.open = true;
        group.querySelector("summary")?.focus();
        group.scrollIntoView({ block: "start" });
      }
    });
  }, []);

  // ---- palette actions ----------------------------------------------------------------

  const chatAction = useCallback(
    (group: string, chat: ChatSummary, hint?: string, found?: FoundMessage): PaletteAction => {
      const project = projects.find((entry) => entry.id === chat.projectId);
      const age = formatAge(Date.now() - chat.updatedAt, true);
      return {
        id: `${group}-${chat.id}`,
        group,
        label: chat.title,
        hint: hint ?? [chat.projectId === NO_PROJECT ? "No project" : project?.name, PROVIDER_LABELS[chat.provider], age].filter(Boolean).join(" · "),
        ...(project !== undefined ? { keywords: project.name } : {}),
        chatId: chat.id,
        swatch: project?.color ?? null,
        ...(chat.pinned === true ? { pinned: true } : {}),
        run: () => openChat(chat, found),
      };
    },
    [openChat, projects],
  );

  // Chats whose messages mention the query, from the transcripts the store keeps.
  const searchChatText = useCallback(
    async (query: string): Promise<PaletteAction[]> => {
      if (fixture.current) return [];
      const hits = await window.klein.searchChats(query);
      return hits.flatMap((hit) => {
        const chat = chats.find((entry) => entry.id === hit.chatId);
        return chat === undefined ? [] : [
          chatAction("Found in chats", chat, hitHint(hit.snippet, query), { query, role: hit.role, snippet: hit.snippet }),
        ];
      });
    },
    [chatAction, chats],
  );

  const paletteActions = useMemo((): PaletteAction[] => {
    // Built only while the palette is open: tabs change on every streamed delta.
    if (!paletteOpen) return [];
    const tabs = tabsRef.current;
    const activeTab = activeTabRef.current;
    const remoteView = remoteViewRef.current;
    // What needs the user leads, approvals and questions first. The chat on
    // screen stays under Open chats: Enter on the first row should go somewhere.
    const needed = attentionQueue(tabs).filter((entry) => entry.tab.id !== activeTabId);
    const actions: PaletteAction[] = needed.map(({ tab, kind }) => {
      const project = projects.find((entry) => entry.id === tab.projectId);
      return {
        id: `attention-${tab.id}`,
        group: "Needs you",
        label: tab.title,
        hint: tab.projectId === NO_PROJECT ? "No project" : project?.name ?? "",
        keywords: [project?.name, ATTENTION_LABELS[kind]].filter(Boolean).join(" "),
        ...(tab.chatId !== undefined ? { chatId: tab.chatId } : {}),
        swatch: project?.color ?? null,
        badge: kind,
        ...(tab.pinned === true ? { pinned: true } : {}),
        run: () => activate(tab.id),
      };
    });
    actions.push(
      { id: "cmd-new", group: "Commands", label: "New chat", hint: keysFor("new-tab"), run: () => handleScopedNewTab() },
      ...(closed.length > 0
        ? [
            {
              id: "cmd-reopen",
              group: "Commands",
              label: "Reopen closed chat",
              hint: keysFor("reopen-tab"),
              run: () => void reopenClosed(),
            },
          ]
        : []),
      {
        id: "cmd-sidebar",
        group: "Commands",
        label: chatsShown ? "Hide sidebar" : "Show sidebar",
        hint: keysFor("toggle-history"),
        run: toggleSidebar,
      },
      {
        id: "cmd-folder",
        group: "Commands",
        label: "Open folder…",
        hint: keysFor("open-project"),
        run: () => void addProject(),
      },
      {
        id: "cmd-servers",
        group: "Commands",
        label: "Manage connections…",
        run: () => showMachines({ section: "Connections" }),
      },
      ...([
        ["Overview", "Machines", "load CPU memory battery GPU remote computers"],
        ["Terminal", "Open machine terminal…", "remote console shell command line"],
        ["Jobs", "Run a background job…", "remote offload tasks jobs command tests"],
        ["Transfer", "Move or fork this chat…", "continue elsewhere after turn transfer"],
        ["Changes", "Review machine changes…", "isolated checkout patch diff undo"],
        ["Screen", "Open a computer’s screen…", "remote control desktop screen share password unlock"],
        ["Files", "Browse machine files…", "remote download"],
        ["Sharing", "Project sharing…", "remote delegation routing trust"],
        ["Compute", "Background compute settings…", "machines limits scheduling"],
      ] as const).map(([section, label, keywords]) => ({
        id: "cmd-machines-" + section, group: "Computers", label, keywords, run: () => showMachines({ section }),
      })),
      ...(isRemoteWorkspace
        ? [
            {
              id: "cmd-scope-local",
              group: "Computers",
              label: "Switch to This computer",
              hint: "Local workspace",
              run: () => switchWorkspace(LOCAL_CONNECTION_ID),
            },
          ]
        : []),
      ...remoteConnections
        .filter((remote) => remote.id !== workspaceScope)
        .map((remote) => ({
          id: `cmd-scope-${remote.id}`,
          group: "Computers",
          label: `Switch to ${remote.label}`,
          hint: `View ${remote.label}'s projects & chats`,
          keywords: `remote switch computer ${remote.label} ${remote.url ?? ""}`,
          run: () => switchWorkspace(remote.id),
        })),
      { id: "cmd-settings", group: "Commands", label: "Settings…", hint: keysFor("settings"), run: () => setSettingsOpen(true) },
      {
        id: "cmd-help",
        group: "Commands",
        label: "Help & feedback…",
        hint: keysFor("help"),
        keywords: "keyboard shortcuts support report issue report a bug GitHub diagnostics troubleshooting contact email FAQ what's new",
        run: () => {
          setSettingsSection("help");
          setSettingsOpen(true);
        },
      },
      {
        id: "cmd-usage",
        group: "Commands",
        label: "Usage: plan limits and tokens…",
        run: () => {
          setSettingsSection("usage");
          setSettingsOpen(true);
        },
      },
      // It runs on a server, so without one there is nothing to open.
      ...(remoteConnections.length === 0 ? [] : [{
        id: "cmd-klein-mcp",
        group: "Commands",
        label: "Klein MCP: hosting and API keys…",
        keywords: "tools mcp servers settings",
        run: () => {
          setSettingsSection("tools");
          setSettingsOpen(true);
          // The page mounts with the dialog; go to its part once it is there.
          window.setTimeout(() => document.getElementById("settings-klein-mcp")?.scrollIntoView({ block: "start" }), 0);
        },
      }]),
      { id: "cmd-background", group: "Commands", label: "Change background…", run: () => setBackgroundsOpen(true) },
      ...(settings.presets.length >= PRESET_LIMIT
        ? []
        : [
            {
              id: "cmd-preset-save",
              group: "Commands",
              label: "Save preset…",
              keywords: "theme background appearance look",
              run: () => setPresetDialog({ kind: "save" }),
            },
          ]),
      ...settings.presets.map((preset) => ({
        id: `cmd-preset-${preset.id}`,
        group: "Presets",
        label: preset.name,
        keywords: "preset theme background appearance",
        ...(sameAppearance(preset, settings) ? { hint: "Current" } : {}),
        run: () => {
          const saved = settingsRef.current.presets.find((entry) => entry.id === preset.id);
          if (saved === undefined || sameAppearance(saved, settingsRef.current)) return;
          patchSettings(presetLook(saved, settingsRef.current));
        },
      })),
      {
        id: "cmd-install-cli",
        group: "Commands",
        label: "Install the CLI",
        hint: "klein in your terminal",
        keywords: "command line terminal path shell klein chat",
        run: () =>
          void window.klein
            .installCli()
            .then((result) =>
              setLaunchError({ text: result.message, at: Date.now(), tone: result.shadowedBy !== undefined ? "warning" : "done" }),
            )
            .catch(reportLaunch),
      },
      {
        id: "cmd-checklist",
        group: "Commands",
        label: "Checklist",
        hint: keysFor("checklist"),
        run: () => openReview("checklist"),
      },
      {
        id: "cmd-choose-model",
        group: "Commands",
        label: "Choose model",
        hint: keysFor("choose-model"),
        keywords: "agent switch reasoning effort claude codex gemini cursor",
        // Once the palette has given the focus back.
        run: () => requestAnimationFrame(() => window.dispatchEvent(new Event(CHOOSE_MODEL_EVENT))),
      },
      ...(activeTarget !== null
        ? [
            {
              id: "cmd-review",
              group: "Commands",
              label: "Review changes",
              hint: keysFor("review"),
              run: () => openReview("review"),
            },
            { id: "cmd-run", group: "Commands", label: "Open terminal panel", keywords: "run a command shell", hint: keysFor("run"), run: () => openReview("run") },
            {
              id: "cmd-editor",
              group: "Commands",
              label: openInEditorLabel,
              run: () => activeTab && openFile(activeTab.id),
            },
            {
              id: "cmd-terminal",
              group: "Commands",
              label: "Open in external terminal",
              run: () => void window.klein.openTerminal(activeTarget).catch(reportLaunch),
            },
          ]
        : []),
      ...(activeTab !== undefined && activeTab.items.length > 0
        ? [
            {
              id: "cmd-find",
              group: "Commands",
              label: "Find in chat…",
              hint: keysFor("find"),
              run: () => window.dispatchEvent(new Event("klein:find")),
            },
          ]
        : []),
      ...(activeTab !== undefined
        ? [
            {
              id: "cmd-pin-chat",
              group: "Commands",
              label: activeTab.pinned === true ? "Unpin chat" : "Pin chat",
              hint: keysFor("pin-chat"),
              keywords: `${activeTab.status === "draft" ? "New chat" : activeTab.title} pin unpin chat tab`,
              run: () => togglePinTab(activeTab.id),
            },
          ]
        : []),
      ...(activeTab?.chatId !== undefined
        ? [
            {
              id: "cmd-settle-chat",
              group: "Commands",
              label: "Settle chat",
              hint: keysFor("close-tab"),
              keywords: "done inbox",
              run: settleActiveChat,
            },
            {
              id: "cmd-archive-chat",
              group: "Commands",
              label: "Archive chat",
              hint: activeTab.title,
              keywords: `${activeTab.title} archive chat`,
              run: () => archiveChat(activeTab.chatId!, true),
            },
          ]
        : []),
      ...(activeProject !== undefined
        ? [
            {
              id: "cmd-pin-project",
              group: "Commands",
              label: activeProject.pinned === true ? "Unpin project" : "Pin project",
              hint: activeProject.name,
              keywords: `${activeProject.name} pin unpin project folder`,
              run: () => togglePinProject(activeProject.id),
            },
            {
              id: "cmd-project-settings",
              group: "Commands",
              label: "Project settings…",
              hint: activeProject.name,
              keywords: `${activeProject.name} name icon folders worktree setup`,
              run: () => setProjectSettingsId(activeProject.id),
            },
          ]
        : []),
      {
        id: "cmd-import",
        group: "Commands",
        label: "Import chats from Claude Code or Codex…",
        keywords: "import history sessions threads claude code codex resume migrate",
        run: () => setImporting(
          activeTab && onStartPage(activeTab) && activeProject && activeProject.connectionId === undefined
            ? { folder: activeProject.path }
            : {},
        ),
      },
      {
        id: "cmd-welcome",
        group: "Commands",
        label: "Show welcome",
        keywords: "onboarding setup first run tour intro agents getting started",
        run: () => setOnboarding(true),
      },
      {
        id: "cmd-unused-worktrees",
        group: "Commands",
        label: "Clean up unused worktrees…",
        keywords: "remove delete orphaned worktrees branches",
        run: () => setWorktreesOpen(true),
      },
      ...(activeTab?.chatId !== undefined && activeTab.status === "live"
        ? [
            {
              id: "cmd-fork",
              group: "Commands",
              label: "Fork this chat",
              run: () => void fork(activeTab.id, null, "after"),
            },
          ]
        : []),
      ...(activeTab?.chatId !== undefined && activeTab.workflow === undefined && activeTab.items.length > 0
        ? [
            {
              id: "cmd-side",
              group: "Commands",
              label: "Ask a side question…",
              hint: "/side",
              keywords: "side btw aside question ask overlay without interrupting",
              run: () => requestSide(activeTab.id, ""),
            },
          ]
        : []),
      {
        id: "cmd-mobile",
        group: "Commands",
        label: "Connect mobile device…",
        run: () => setMobileOpen("start"),
      },
      ...(mobileStatus.running || mobileStatus.waiting !== undefined
        ? [
            {
              id: "cmd-mobile-stop",
              group: "Commands",
              label: "Stop mobile server",
              run: stopMobile,
            },
          ]
        : []),
      {
        id: "cmd-mobile-revoke",
        group: "Commands",
        label: "Revoke paired devices",
        run: revokeMobile,
      },
      ...liveUiPaletteActions(liveUi, { onAction: runUiAction, onManage: manageLiveUi, shielded: liveUiShielded }),
      { id: "cmd-reload", group: "Commands", label: "Reload window", hint: shortcutLabel("CmdOrCtrl+R"), run: () => void window.klein.reload() },
      ...(document.body.dataset["platform"] === "linux" ? [{
        id: "cmd-restart", group: "Commands", label: "Restart Klein and keep threads running", hint: shortcutLabel("CmdOrCtrl+Shift+R"), run: () => void window.klein.restart(),
      }] : []),
      { id: "cmd-quit", group: "Commands", label: "Quit Klein", hint: shortcutLabel("CmdOrCtrl+Q"), run: () => void window.klein.quit() },
    );
    if (needed.length > 0) {
      actions.splice(needed.length + 1, 0, {
        id: "cmd-next-attention",
        group: "Commands",
        label: "Go to next chat that needs you",
        hint: keysFor("next-attention"),
        run: nextNeedingYou,
      });
    }
    const paletteTabs = remoteView !== null ? remoteView.sidebarTabs : tabs;
    const paletteProjects = remoteView !== null ? remoteView.projects : projects;
    const paletteChats = remoteView !== null ? remoteView.chats : chats;
    for (const tab of [...paletteTabs].sort((a, b) => Number(b.pinned === true) - Number(a.pinned === true))) {
      // Listed once, under what it needs.
      if (needed.some((entry) => entry.tab.id === tab.id)) continue;
      const project = paletteProjects.find((entry) => entry.id === tab.projectId);
      actions.push({
        id: `tab-${tab.id}`,
        group: "Open chats",
        label: tab.status === "draft" ? "New chat" : tab.title,
        hint: tab.projectId === NO_PROJECT ? "No project" : project?.name ?? "",
        ...(project !== undefined ? { keywords: project.name } : {}),
        ...(tab.chatId !== undefined ? { chatId: tab.chatId } : {}),
        swatch: project?.color ?? null,
        ...(tab.pinned === true ? { pinned: true } : {}),
        run: () => handleScopedActivate(tab.id),
      });
    }
    // Newest first; a close of several tabs is one row, and brings them all back.
    const reopenedChats = new Set<string>();
    if (!isRemoteWorkspace) {
      for (const batch of [...closed].reverse()) {
        const projectOf = (id: string): Project | undefined =>
          batch.removedProject?.id === id ? batch.removedProject : projects.find((entry) => entry.id === id);
        const groups = batch.tabs.length > 0
          ? [...new Set(batch.tabs.map((entry) => entry.projectId))].map(projectOf)
          : [batch.removedProject];
        // Its project was removed since, and can't come back with it.
        const projectless = batch.tabs.some((entry) => entry.projectId === NO_PROJECT);
        if (!projectless && groups.every((entry) => entry === undefined)) continue;
        const project = groups.length === 1 ? groups[0] : undefined;
        const single = batch.tabs.length === 1 ? batch.tabs[0] : undefined;
        if (single?.chatId !== undefined) reopenedChats.add(single.chatId);
        actions.push({
          id: `closed-${batch.id}`,
          group: "Recently closed",
          label: batchLabel(batch),
          hint: [
            batch.cause ?? project?.name ?? (projectless ? "No project" : undefined),
            batch.removedProject !== undefined && batch.tabs.length > 0
              ? `${batch.tabs.length} chat${batch.tabs.length === 1 ? "" : "s"}`
              : undefined,
            formatAge(Date.now() - batch.closedAt, true),
          ].filter(Boolean).join(" · "),
          keywords: [
            ...groups.map((entry) => entry?.name),
            ...(single === undefined ? batch.tabs.map((entry) => entry.title) : []),
          ].filter(Boolean).join(" "),
          ...(single?.chatId !== undefined ? { chatId: single.chatId } : {}),
          ...(groups.length === 1 ? { swatch: project?.color ?? null } : {}),
          run: () => void reopenClosed(batch.id),
        });
      }
    }
    // Every chat, not just the latest: the palette shows a few and searches the rest.
    for (const chat of paletteChats) {
      if (paletteTabs.some((tab) => tab.chatId === chat.id) || reopenedChats.has(chat.id)) continue;
      if (isRemoteWorkspace) {
        const project = paletteProjects.find((entry) => entry.id === chat.projectId);
        actions.push({
          id: `chat-${chat.id}`,
          group: chat.archived === true ? "Archived" : "Recent chats",
          label: chat.title,
          hint: [project?.name, PROVIDER_LABELS[chat.provider], formatAge(Date.now() - chat.updatedAt, true)].filter(Boolean).join(" · "),
          ...(project !== undefined ? { keywords: project.name } : {}),
          swatch: project?.color ?? null,
          ...(chat.pinned === true ? { pinned: true } : {}),
          run: () => handleScopedResume(chat),
        });
      } else {
        actions.push(chatAction(chat.archived === true ? "Archived" : "Recent chats", chat));
      }
    }
    // Kept workflow runs; the ones open in a tab are listed with the tabs.
    if (!isRemoteWorkspace) {
      for (const run of workflowRuns) {
        const project = projects.find((entry) => entry.id === run.projectId);
        if (project === undefined || tabs.some((tab) => tab.workflow?.runId === run.runId)) continue;
        actions.push({
          id: `run-${run.runId}`,
          group: "Workflow runs",
          label: workflowTitle(run.plan.goal),
          hint: [project.name, runOutcome(run), formatAge(Date.now() - (run.endedAt ?? run.startedAt), true)].join(" · "),
          // Found by how it ended and what it was asked, as the hint reads.
          keywords: `${project.name} workflow run ${runOutcome(run)} ${run.plan.goal}`,
          swatch: project.color,
          run: () => openRun(run.runId),
        });
      }
    }
    for (const project of paletteProjects) {
      actions.push({
        id: `project-${project.id}`,
        group: "Projects",
        // Says what picking it does; matched on the name as a keyword, so the project's own chats rank above it.
        label: `New chat in ${project.name}`,
        keywords: project.name,
        hint: project.connectionId === undefined ? shortenPath(project.path, homeDir) : project.path,
        swatch: project.color,
        ...(project.pinned === true ? { pinned: true } : {}),
        run: () => handleScopedNewTab(project.id),
      });
    }
    return actions;
  }, [
    activate,
    activeProject,
    activeTab,
    activeTabId,
    activeTarget,
    addNotice,
    addProject,
    chatAction,
    chats,
    closed,
    fork,
    chatsShown,
    liveUi,
    liveUiShielded,
    manageLiveUi,
    runUiAction,
    homeDir,
    handleScopedActivate,
    handleScopedNewTab,
    handleScopedResume,
    isRemoteWorkspace,
    openFile,
    openReview,
    openRun,
    mobileStatus.running,
    mobileStatus.waiting,
    nextNeedingYou,
    paletteOpen,
    projects,
    remoteConnections,
    remoteView,
    reopenClosed,
    report,
    reportLaunch,
    revokeMobile,
    patchSettings,
    saveSettings,
    settings,
    stopMobile,
    switchWorkspace,
    tabs,
    workspaceScope,
    togglePinProject,
    togglePinTab,
    archiveChat,
    toggleSidebar,
    workflowRuns,
  ]);

  const forkAfter = useCallback(
    (tabId: string, userItemId: string) => void fork(tabId, userItemId, "after"),
    [fork],
  );

  const returned = useReturn(booted ? activeTab?.chatId : undefined);
  const [dismissedReturn, setDismissedReturn] = useState<number>();
  // The Review panel in front of a chat is that chat's changes, seen.
  const reviewedChat = sidePanel === "review" ? activeTab?.chatId : undefined;
  useEffect(() => {
    if (reviewedChat !== undefined && document.hasFocus()) noteVisits([[reviewedChat, { unreviewed: false }]]);
  }, [reviewedChat, tabs]);
  useEffect(() => {
    if (booted && !fixture.current) noteTabs(tabsRef.current);
  }, [booted, derivedTabs.noteTabsVersion]);
  // Writing back is picking it up again, and so is answering; the line has done its job.
  const answering = activeTab?.running === true && !awaitingAnswer(activeTab);
  useEffect(() => {
    if (answering) setDismissedReturn(returned?.since);
  }, [answering, returned?.since]);
  const watching = useWatchedChats();
  const returnDismissed = returned === undefined || dismissedReturn === returned.since
    || activeTab === undefined || !worthSaying(activeTab, returned);
  const dismissReturn = useCallback(() => setDismissedReturn(returned?.since), [returned?.since]);

  const reviewFromChat = useCallback(() => openReview("review"), [openReview]);
  const runFromChat = useCallback(() => openReview("run"), [openReview]);
  const openChecklistPanel = useCallback(() => openReview("checklist"), [openReview]);

  const activeChecklistKey =
    activeTab === undefined || activeTab.workflow !== undefined
      ? undefined
      : (activeTab.chatId ?? `draft:${activeTab.id}`);
  const activeChecklist = activeChecklistKey !== undefined ? checklists[activeChecklistKey] : undefined;
  const activeChecklistProgress = useMemo(() => checklistProgress(activeChecklist), [activeChecklist]);
  const activeChecklistProvider =
    activeTab === undefined
      ? undefined
      : onStartPage(activeTab)
        ? draftProvider(activeTab)
        : activeTab.handoff?.provider ?? activeTab.provider;
  const activeChecklistHasMcp =
    activeTab !== undefined &&
    activeTab.connectionId === LOCAL_CONNECTION_ID &&
    activeChecklistProvider !== undefined &&
    activeChecklistProvider !== "cursor";

  const toggleChecklistStep = useCallback((chatId: string, itemId: string, status?: ChecklistStatus) => {
    void window.klein.checklists.toggleItem(chatId, itemId, status).catch(reportLaunch);
  }, [reportLaunch]);

  const dispatchChecklistPrompt = useCallback(
    (tabId: string, text: string) => {
      const tab = tabsRef.current.find((entry) => entry.id === tabId);
      if (tab === undefined) return;
      if (onStartPage(tab)) {
        void sendFromDraft(tabId, { text, attachments: [] });
      } else if (tab.status === "live" && !tab.ended) {
        void send(tabId, { text, attachments: [] }).catch((error: unknown) => addNotice(tabId, error));
      } else {
        updateTab(tabId, (current) => ({ ...current, prefill: { text, nonce: Date.now() } }));
      }
    },
    [addNotice, send, sendFromDraft, updateTab],
  );

  const runChecklistStep = useCallback(
    (tabId: string, step: ChecklistStep) => {
      const prompt = step.note
        ? `Work on this checklist step and update its status when done:\n- ${step.text}\n  Note: ${step.note}`
        : `Work on this checklist step and update its status when done:\n- ${step.text}`;
      dispatchChecklistPrompt(tabId, prompt);
    },
    [dispatchChecklistPrompt],
  );

  const planChecklistForActive = useCallback(
    (goal: string) => {
      const activeTab = activeTabRef.current;
      if (activeTab === undefined) return;
      const text = planChecklistPrompt(goal, { hasMcp: activeChecklistHasMcp });
      dispatchChecklistPrompt(activeTab.id, text);
    },
    [activeChecklistHasMcp, dispatchChecklistPrompt],
  );

  const continueRemainingChecklist = useCallback(() => {
    const activeTab = activeTabRef.current;
    if (activeTab === undefined || activeChecklist === undefined) return;
    const remaining = activeChecklist.items.filter((item) => item.status !== "completed" && item.status !== "skipped");
    if (remaining.length === 0) return;
    const lines = remaining.map((item) => `- ${item.text}`).join("\n");
    dispatchChecklistPrompt(
      activeTab.id,
      `Continue working through the remaining checklist items and update their status as you complete each one:\n${lines}`,
    );
  }, [activeChecklist, dispatchChecklistPrompt]);

  const handoffChecklistToProvider = useCallback(
    (targetProvider: ProviderId) => {
      const activeTab = activeTabRef.current;
      if (activeTab === undefined || activeChecklist === undefined || activeChecklistKey === undefined) return;
      const prompt = handoffChecklistPrompt(activeChecklist);
      const connectionId = activeTab.connectionId;
      ensureProviders(connectionId);
      const fresh: Tab = {
        ...draftTab(activeTab.projectId, connectionId),
        provider: targetProvider,
        effort: settingsRef.current.defaultEffort,
        prefill: { text: prompt, nonce: Date.now() },
      };
      commitTabs(insertTab(tabsRef.current, fresh, activeTab.id, pinnedProjectIds()));
      select(fresh.id, activeTab.projectId);
      void window.klein.checklists
        .clone(activeChecklistKey, `draft:${fresh.id}`, { onlyRemaining: true })
        .catch(reportLaunch);
      setSidePanel("checklist");
    },
    [activeChecklist, activeChecklistKey, commitTabs, ensureProviders, pinnedProjectIds, reportLaunch, select],
  );

  const checkAgents = useCallback(
    (connectionId: string) => recheckProviders(connectionId, DETECT_PICKER_MS),
    [recheckProviders],
  );

  const openActiveFile = useCallback(
    (path?: string) => {
      const id = activeRef.current;
      if (id !== undefined) openFile(id, path);
    },
    [openFile],
  );

  const connectionsById = useMemo(
    () => new Map(connections.map((entry) => [entry.id, entry])),
    [connections],
  );
  const projectsById = useMemo(
    () => new Map(projects.map((project) => [project.id, project])),
    [projects],
  );
  const computerByChatId = useMemo(
    () => new Map(computer.chats.map((entry) => [entry.chatId, entry])),
    [computer.chats],
  );

  // ---- render -------------------------------------------------------------------------

  const activeDraft = activeTab !== undefined && onStartPage(activeTab);
  const showBackdrop = backdropActive(settings.backdrop);
  // Files, not status lines: an untracked file over a staged deletion is listed twice.

  const savedChat = tabMenu?.savedChatId ? chats.find((chat) => chat.id === tabMenu.savedChatId) : undefined;
  const menuTab = tabMenu ? menuTarget(tabs.find((tab) => tab.id === tabMenu.tabId)) : undefined;
  const menuTabHasThreads = menuTab?.chatId !== undefined
    && tabs.some((entry) => entry.startedBy === menuTab.chatId && groupOf(entry.projectId) === groupOf(menuTab.projectId));

  const markChatUnread = useCallback((id: string, savedChatId?: string) => {
    let tab = tabsRef.current.find((entry) => savedChatId ? entry.chatId === savedChatId : entry.id === id);
    if (!tab && savedChatId) {
      const chat = chatsRef.current.find((entry) => entry.id === savedChatId);
      if (!chat || chat.archived) return;
      const taken = takeChat(closedRef.current, chat.id);
      if (taken.tab) commitClosed(taken.stack);
      tab = coldTab({ id: newTabId(), projectId: chat.projectId, connectionId: chat.connectionId }, chat);
      if (taken.tab?.view) tab.reopened = taken.tab.view;
      commitTabs(insertTab(tabsRef.current, tab, undefined, pinnedProjectIds()));
    }
    if (!tab || tab.running || tab.unread) return;
    updateTab(tab.id, markUnread);
  }, [commitClosed, commitTabs, pinnedProjectIds, updateTab]);

  const menuProject = projectMenu
    ? projects.find((project) => project.id === projectMenu.projectId)
    : undefined;
  const projectSettingsProject =
    projectSettingsId !== null ? projects.find((project) => project.id === projectSettingsId) : undefined;

  // What a started thread's card needs: to open the thread, and whether it
  // waits on the user. Keyed on just that, so the cards don't all render again
  // with every event any chat streams.
  const threadAttention = derivedTabs.threadAttention;
  /** Projects with a pet of their own; the key changes only when one of those does. */
  const projectPetKey = projects.map((project) => (project.pet !== undefined ? `${project.id}=${project.pet}` : "")).join("|");
  const projectPets = useMemo(
    () => new Map(projects.flatMap((project) => (project.pet !== undefined ? [[project.id, project.pet] as const] : []))),
    [projectPetKey],
  );
  const focusPetTab = useCallback((tabId: string) => activate(tabId), [activate]);
  /**
   * A new Claude chat with the brief for a new pet in its composer, allowed to
   * write into the pet's folder. It runs in a project on this computer (the
   * current one if it is), and the user sends it.
   */
  const hatchPet = useCallback(
    async (name: string, description: string) => {
      const hatch = await window.klein.preparePetHatch(name !== "" ? name : description.split(/\s+/).slice(0, 3).join(" ") || "pet");
      const active = tabsRef.current.find((tab) => tab.id === activeRef.current);
      const project =
        active !== undefined && active.connectionId === LOCAL_CONNECTION_ID
          ? active.projectId
          : latestLocalProject(projectsRef.current)?.id;
      setSettingsOpen(false);
      newTab(project, "claude", hatchPrompt(hatch, name, description), hatch.folder);
    },
    [newTab],
  );
  const threadChats = useMemo<ThreadChats>(() => {
    const attention = new Map(
      threadAttention
        .split("\n")
        .filter((entry) => entry !== "")
        .map((entry) => entry.split("=") as [string, Attention]),
    );
    return {
      open: (chatId) => {
        const tab = tabsRef.current.find((entry) => entry.chatId === chatId);
        if (tab !== undefined) {
          activate(tab.id);
          return;
        }
        const chat = chatsRef.current.find((entry) => entry.id === chatId);
        if (chat !== undefined) openChat(chat);
      },
      attention: (chatId) => attention.get(chatId),
    };
  }, [activate, openChat, threadAttention]);

  const paneWidths: Record<string, string> = {};
  if (sidebarWidth !== undefined) paneWidths["--sidebar-width"] = `${sidebarWidth}px`;
  // On the Document tab the panel has a width of its own, half the window until dragged.
  const documentTab = sidePanel === "document" && (activeTab?.local === true || documents.request !== null);
  const panelWidth = documentTab ? (documentPanelWidth ?? documentPanelDefault(windowWidth)) : sidePanelWidth;
  if (panelWidth !== undefined) paneWidths["--side-panel-width"] = `${panelWidth}px`;
  // Moving between the Document tab and the others eases the panel's edge rather than jumping.
  const wasDocumentTab = useRef(documentTab);
  if (wasDocumentTab.current !== documentTab) {
    wasDocumentTab.current = documentTab;
    if (sidePanel !== null) easePanes();
  }
  // The widths as laid out, mirroring --sidebar-w and .side-panel in
  // styles.css: dragged or default, but never crowding the chat below CHAT_MIN.
  const panes = paneLayout({
    windowWidth,
    sidebarWidth,
    sidePanelWidth: panelWidth,
    sidebarShown: chatsShown && !compact,
    panelOpen: panelInline,
  });
  const petEnvironment = usePetEnvironment({
    pets,
    settings: settings.pet,
    projectPets,
    tabs,
    waitingTabs: derivedTabs.petWaitingTabs,
    focusTab: focusPetTab,
  });
  petEnvRef.current = petEnvironment;

  // What Live UI's frames are told about where they are, and what the surfaces deep in the tree read.
  const liveUiProject = activeProject?.name;
  const liveUiChat = activeTab !== undefined && !activeDraft ? activeTab.title : undefined;
  const liveUiFrameContext = useMemo(
    () => ({
      ...(liveUiProject !== undefined ? { projectName: liveUiProject } : {}),
      ...(liveUiChat !== undefined ? { chatTitle: liveUiChat } : {}),
    }),
    [liveUiProject, liveUiChat],
  );
  const liveUiRuntime = useMemo<LiveUiRuntime>(
    () => ({ state: activeLiveUi, onAction: runUiAction, context: liveUiFrameContext }),
    [activeLiveUi, runUiAction, liveUiFrameContext],
  );
  const customPanel = hasSidePanelWidgets(activeLiveUi);

  // Streaming-stable tab list & callbacks for memo(Sidebar):
  // streaming text deltas inside tab.items never change what the sidebar paints.
  const sidebarTabs = derivedTabs.sidebarTabs;
  const sidebarLiveUi = useMemo(
    () => ({
      nav: <LiveUiButtons slot="sidebar-nav" state={activeLiveUi} onAction={runUiAction} />,
      top: <LiveUiWidgets context={liveUiFrameContext} slot="sidebar-top" state={activeLiveUi} onAction={runUiAction} />,
    }),
    [activeLiveUi, liveUiFrameContext, runUiAction],
  );

  const manageConnections = useCallback(() => showMachines({ section: "Connections" }), []);
  const manageMobile = useCallback(() => setMobileOpen("start"), []);
  const chatActions = useMemo(() => {
    const actions: ChatAction[] = [];
    if (activeTarget !== null) {
      // In a chat the context has this by its folder.
      if (activeDraft) actions.push({ label: openInEditorLabel, icon: actionIcon(openInEditorLabel) ?? Code2, run: () => openActiveFile() });
      actions.push({ label: "Terminal", icon: SquareTerminal, hint: runActive ? "Running" : keysFor("run"), run: runFromChat });
    }
    if (activeChecklistKey !== undefined) {
      const { done, total } = activeChecklistProgress;
      actions.push({
        label: "Checklist",
        icon: ListChecks,
        hint: total > 0 ? `${done}/${total}` : keysFor("checklist"),
        shownDocked: total > 0,
        run: openChecklistPanel,
      });
    }
    return actions;
  }, [activeTarget, activeChecklistKey, activeChecklistProgress, openActiveFile, runActive, runFromChat, openChecklistPanel, activeDraft, openInEditorLabel]);

  const handleScopedAddProject = useCallback(() => {
    if (workspaceScopeRef.current !== LOCAL_CONNECTION_ID) {
      setBrowsing(workspaceScopeRef.current);
      return;
    }
    void addProject();
  }, [addProject]);

  // Streaming-stable props for memo(SidePanel): streaming tokens in the active
  // chat never re-render an open Changes, Run, Document, Checklist, or Browser panel.
  const handleSidePanelClose = useCallback(() => setSidePanel(null), [setSidePanel]);
  const handleSidePanelRunCommand = useCallback(
    (command: string) => {
      setRunSeed({ command, nonce: Date.now() });
      setSidePanel("run");
    },
    [setSidePanel],
  );
  const handleSidePanelRunSeedUsed = useCallback(() => setRunSeed(undefined), []);
  const handleSidePanelStatus = useCallback(
    (status: GitStatus | null) => setGit(status === null ? null : { key: gitKey, status }),
    [gitKey],
  );
  const handleDocumentOpenExternally = useCallback(
    (path: string, action: FileLinkAction) => {
      if (activeTargetRef.current !== null) {
        void window.klein.openFileLink(activeTargetRef.current, path, action).catch(reportLaunch);
      }
    },
    [reportLaunch],
  );
  const handleComputerWatchWorkspace = useCallback(
    (watchWorkspace: number) => patchSettings({ computer: { watchWorkspace } }),
    [patchSettings],
  );
  const gitChangeCount = useMemo(
    () => (gitInfo !== null ? new Set(gitInfo.files.map((file) => file.path)).size : undefined),
    [gitInfo],
  );
  const sidePanelStatus = useMemo(
    () => ({
      ...(gitChangeCount !== undefined ? { changes: gitChangeCount } : {}),
      running: runActive,
      checklist: { done: activeChecklistProgress.done, total: activeChecklistProgress.total },
      computerLive: activeComputer !== undefined,
    }),
    [activeChecklistProgress.done, activeChecklistProgress.total, activeComputer, gitChangeCount, runActive],
  );
  const sidePanelStoredWidth = documentTab ? documentPanelWidth : sidePanelWidth;
  const sidePanelWidthSetter = documentTab ? setDocumentPanelWidth : setSidePanelWidth;
  const handleSidePanelResetWidth = useCallback(() => sidePanelWidthSetter(undefined), [sidePanelWidthSetter]);
  const sidePanelResizer = useMemo(
    () => (
      <PaneResizer
        controls="side-panel"
        edge="left"
        label="Resize panel"
        {...panes.panel}
        stored={sidePanelStoredWidth}
        onReset={handleSidePanelResetWidth}
        onResize={sidePanelWidthSetter}
      />
    ),
    [handleSidePanelResetWidth, panes.panel.max, panes.panel.min, panes.panel.width, sidePanelStoredWidth, sidePanelWidthSetter],
  );
  const sidePanelCustom = useMemo(
    () =>
      customPanel ? (
        <LiveUiWidgets context={liveUiFrameContext} slot="side-panel" state={activeLiveUi} onAction={runUiAction} />
      ) : null,
    [activeLiveUi, customPanel, liveUiFrameContext, runUiAction],
  );
  const activeTabIsLocal = activeTab?.local === true;
  const sidePanelDocument = useMemo(
    () =>
      activeTabIsLocal || documents.request !== null ? (
        <DocumentPane
          key={activeTabId}
          request={documents.request}
          target={noFolder ? null : activeTarget}
          onAsk={documents.ask}
          onCloseDocument={documents.close}
          onOpen={documents.open}
          onOpenExternally={handleDocumentOpenExternally}
          onResolved={documents.resolved}
        />
      ) : null,
    [activeTabId, activeTabIsLocal, activeTarget, documents.ask, documents.close, documents.open, documents.request, documents.resolved, handleDocumentOpenExternally, noFolder],
  );
  const activeComputerStalled = activeTabChatId !== undefined ? computerStalled[activeTabChatId] : undefined;
  const sidePanelComputer = useMemo(
    () =>
      activeComputer !== undefined && activeTabChatId !== undefined ? (
        <ComputerPane
          allStopped={computer.paused}
          chatId={activeTabChatId}
          key={activeTabChatId}
          stalled={activeComputerStalled}
          state={activeComputer}
          {...(computer.suspended ? { suspended: computer.suspended } : {})}
          watchWorkspace={settings.computer.watchWorkspace}
          onPickWorkspace={handleComputerWatchWorkspace}
        />
      ) : null,
    [activeComputer, activeComputerStalled, activeTabChatId, computer.paused, computer.suspended, handleComputerWatchWorkspace, settings.computer.watchWorkspace],
  );
  const activeChecklistCanSend =
    activeTab !== undefined && (onStartPage(activeTab) || (activeTab.status === "live" && !activeTab.ended));
  const activeChecklistProviders = activeTab !== undefined ? (providers[activeTab.connectionId] ?? null) : null;
  const activeChecklistRunning = activeTab?.running === true;
  const activeTabIsWorkflow = activeTab?.workflow !== undefined;
  const activeTabIdForChecklist = activeTab?.id;
  const sidePanelChecklist = useMemo(() => {
    if (activeTabIdForChecklist === undefined || activeTabIsWorkflow) return null;
    return (
      <ChecklistPane
        canSend={activeChecklistCanSend}
        chatId={activeChecklistKey}
        checklist={activeChecklist}
        hasMcp={activeChecklistHasMcp}
        provider={activeChecklistProvider}
        providers={activeChecklistProviders}
        running={activeChecklistRunning}
        onAddItem={(item: ChecklistStepInput) => {
          if (activeChecklistKey !== undefined) {
            void window.klein.checklists.addItem(activeChecklistKey, item).catch(reportLaunch);
          }
        }}
        onApplyTemplate={(title, items) => {
          if (activeChecklistKey !== undefined) {
            void window.klein.checklists
              .set(activeChecklistKey, { title, items: [...items] })
              .catch(reportLaunch);
          }
        }}
        onClear={() => {
          if (activeChecklistKey !== undefined) {
            void window.klein.checklists.clear(activeChecklistKey).catch(reportLaunch);
          }
        }}
        onContinueRemaining={continueRemainingChecklist}
        onHandoff={handoffChecklistToProvider}
        onImportMarkdown={(markdown, title) => {
          if (activeChecklistKey !== undefined) {
            void window.klein.checklists.importMarkdown(activeChecklistKey, markdown, title).catch(reportLaunch);
          }
        }}
        onOpenFile={activeTabIsLocal ? openActiveFile : undefined}
        onPlanChecklist={planChecklistForActive}
        onRemoveItem={(itemId) => {
          if (activeChecklistKey !== undefined) {
            void window.klein.checklists.removeItem(activeChecklistKey, itemId).catch(reportLaunch);
          }
        }}
        onReorder={(orderedIds) => {
          if (activeChecklistKey !== undefined) {
            void window.klein.checklists.reorder(activeChecklistKey, orderedIds).catch(reportLaunch);
          }
        }}
        onRunStep={(step) => runChecklistStep(activeTabIdForChecklist, step)}
        onSetAutoTrack={(enabled) => {
          if (activeChecklistKey !== undefined) {
            void window.klein.checklists.setAutoTrack(activeChecklistKey, enabled).catch(reportLaunch);
          }
        }}
        onSetTitle={(title) => {
          if (activeChecklistKey !== undefined) {
            void window.klein.checklists.setTitle(activeChecklistKey, title).catch(reportLaunch);
          }
        }}
        onToggleItem={(itemId, status) => {
          if (activeChecklistKey !== undefined) {
            void window.klein.checklists.toggleItem(activeChecklistKey, itemId, status).catch(reportLaunch);
          }
        }}
        onUpdateItem={(itemId, patch: ChecklistStepPatch) => {
          if (activeChecklistKey !== undefined) {
            void window.klein.checklists.updateItem(activeChecklistKey, itemId, patch).catch(reportLaunch);
          }
        }}
      />
    );
  }, [
    activeChecklist,
    activeChecklistCanSend,
    activeChecklistHasMcp,
    activeChecklistKey,
    activeTabIsLocal,
    activeChecklistProvider,
    activeChecklistProviders,
    activeChecklistRunning,
    activeTabIdForChecklist,
    activeTabIsWorkflow,
    continueRemainingChecklist,
    handoffChecklistToProvider,
    openActiveFile,
    planChecklistForActive,
    reportLaunch,
    runChecklistStep,
  ]);

  const pinnedModels = useMemo((): PinnedModels => ({
    pinned: settings.pinnedModels,
    toggle: (provider, model) => patchSettings({ pinnedModels: togglePinned(settingsRef.current.pinnedModels, provider, model) }),
  }), [settings.pinnedModels, patchSettings]);

  if (!booted) {
    return bootError === null ? (
      <div className="app" role="status">
        <span className="visually-hidden">Loading workspace…</span>
      </div>
    ) : (
      <div className="crash">
        <CrashNotice
          error={bootError}
          title="Klein couldn't load your workspace."
          onRetry={() => setBootAttempt((attempt) => attempt + 1)}
        />
      </div>
    );
  }

  const mountedPanes: ReactNode[] = [];
  if (activeTab !== undefined) mountedTabs.current.add(activeTab.id);
  for (let i = 0; i < tabs.length; i += 1) {
    const tab = tabs[i]!;
    const isTabActive = tab.id === activeTab?.id;
    const restoredStash = restoredStashes.current.get(tab.id);
    if (!shouldMountTabPane(tab, activeTab?.id, mountedTabs.current, restoredStash !== undefined)) {
      continue;
    }
    const pane = onStartPage(tab) ? (
      <ErrorBoundary fallback={isTabActive ? PANE_CRASH_ACTIVE : PANE_CRASH_INACTIVE}>
        <StartPage
          pet={<ComposerPet active={isTabActive} tab={tab} variant="hero" />}
          vimMode={settings.composerVimMode}
          censorSwearWords={settings.censorSwearWords}
          active={isTabActive}
          chats={scopedChats}
          connectionId={tab.connectionId}
          connections={connections}
          error={tab.error}
          homeDir={homeDir}
          mode={tab.draftMode ?? settings.defaultMode}
          prefill={tab.prefill}
          initialDraft={draftTexts.current.get(tab.id) ?? ""}
          onDraftChange={(text) => draftTexts.current.set(tab.id, text)}
          draftId={draftAttachmentsId(tab.id)}
          contextItems={tab.draftContext ?? NO_CONTEXT_ITEMS}
          onAddContext={(draft) =>
            updateTab(tab.id, (current) => ({
              ...current,
              draftContext: withContextItem(current.draftContext ?? [], draft),
            }))}
          onRemoveContext={(id) =>
            updateTab(tab.id, (current) => ({
              ...current,
              draftContext: (current.draftContext ?? []).filter((item) => item.id !== id),
            }))}
          projectId={tab.projectId}
          projects={scopedProjects}
          provider={draftProvider(tab)}
          providers={providers[tab.connectionId] ?? null}
          starting={tab.status === "starting"}
          worktree={tab.projectId !== NO_PROJECT && (tab.isolate ?? settings.worktreeByDefault)}
          worktreeBlocked={isTabActive ? worktreeBlocker(gitInfo) : undefined}
          uncommitted={isTabActive ? (gitInfo?.files.length ?? 0) : 0}
          onAddProject={handleScopedAddProject}
          serverFolders={serverFolders[tab.connectionId] ?? NO_FOLDERS}
          onAddServerFolder={(path) =>
            void addServerFolder(tab.connectionId, path, tab.id).catch((error: unknown) => report(tab.id, error))
          }
          onManageServers={manageConnections}
          onMachineIsolate={(isolate) => updateTab(tab.id, (current) => ({ ...current, isolate }))}
          machineIsolate={tab.isolate === true}
          onModeChange={(mode) => changeMode(tab.id, mode)}
          onPickConnection={pickConnection}
          recentProjectIds={recentProjectIds}
          onPickProject={handleScopedPickProject}
          cached={(() => {
            const provider = draftProvider(tab);
            return provider !== undefined ? draftModels[`${tab.connectionId}:${provider}`] : undefined;
          })()}
          loadingModels={(() => {
            const provider = draftProvider(tab);
            return provider !== undefined && (probing[`${tab.connectionId}:${provider}`] ?? 0) > 0;
          })()}
          modelDiscoveryError={(() => {
            const provider = draftProvider(tab);
            return provider !== undefined ? draftModelErrors[`${tab.connectionId}:${provider}`] : undefined;
          })()}
          hiddenModels={(() => {
            const provider = draftProvider(tab);
            return provider !== undefined ? (settings.hiddenModels[provider] ?? NO_HIDDEN_MODELS) : NO_HIDDEN_MODELS;
          })()}
          onRetryModels={() => setProbeNonce((nonce) => nonce + 1)}
          onRecheckProviders={() => refreshProviders(tab.connectionId)}
          onSetUpAccount={tab.connectionId === LOCAL_CONNECTION_ID ? () => setOnboarding("account") : undefined}
          signInDismissed={signInDismissed[tab.connectionId]}
          onDismissSignIn={(provider) =>
            setSignInDismissed((current) => ({
              ...current,
              [tab.connectionId]: new Set(current[tab.connectionId]).add(provider),
            }))}
          effort={tab.effort}
          fastMode={tab.fastMode}
          model={draftModel(tab)}
          onFastModeChange={(enabled) => changeFastMode(tab.id, enabled)}
          onEffortChange={(effort) => {
            // Chosen for the agent shown, which stays even if a recheck would now pick another.
            const provider = draftProvider(tab);
            updateTab(tab.id, (current) => ({
              ...current,
              ...(provider !== undefined ? { provider } : {}),
              effort,
            }));
          }}
          onModelChange={(model) => {
            const provider = draftProvider(tab);
            const models = provider !== undefined ? draftModels[`${tab.connectionId}:${provider}`]?.models : undefined;
            updateTab(tab.id, (current) => ({
              ...current,
              ...(provider !== undefined ? { provider } : {}),
              model,
              ...fitModelSettings(current, models ?? null, model),
            }));
          }}
          onPickProvider={(provider, choice) =>
            // An explicit switch replaces the default provider.
            updateTab(tab.id, (current) => ({
              ...withoutError(current),
              provider,
              model: choice?.model ?? null,
              effort: choice?.effort !== undefined ? choice.effort : settings.defaultEffort,
              fastMode: undefined,
            }))
          }
          onResume={handleScopedResume}
          onUnarchive={(chat) => archiveChat(chat.id, false)}
          onDeleteChat={(chat) => deleteChat(chat.id, chat.title)}
          onSend={(input) => sendFromDraft(tab.id, input)}
          onSentAway={() => leaveSent(tab.id)}
          builtins={DRAFT_BUILTINS}
          onBuiltin={(name, args) => {
            const provider = draftProvider(tab);
            return runBuiltin(
              tab.id,
              name,
              args,
              provider !== undefined ? draftModels[`${tab.connectionId}:${provider}`] : undefined,
            );
          }}
          onCheckAgents={() => checkAgents(tab.connectionId)}
          onPrefillApplied={() => clearPrefill(tab.id)}
          onTypedChange={(typed) =>
            updateTab(tab.id, (current) => ((current.typed ?? false) === typed ? current : { ...current, typed }))
          }
        />
      </ErrorBoundary>
    ) : tab.workflow !== undefined ? (
      <ErrorBoundary fallback={isTabActive ? PANE_CRASH_ACTIVE : PANE_CRASH_INACTIVE}>
        <WorkflowView
          tabId={tab.id}
          active={isTabActive}
          projectId={tab.projectId}
          state={tab.workflow}
          onResume={workflowResume}
          focusAction={focusRun === tab.id && isTabActive}
          onActionFocused={clearFocusRun}
          onCancel={workflowCancel}
          onOpenFile={openFile}
          onRespond={workflowRespond}
          onReview={workflowReview}
        />
      </ErrorBoundary>
    ) : (
      <ErrorBoundary fallback={isTabActive ? PANE_CRASH_ACTIVE : PANE_CRASH_INACTIVE}>
        <ChatView
          composerSuggestions={settings.composerSuggestions}
          vimMode={settings.composerVimMode}
          censorSwearWords={settings.censorSwearWords}
          active={isTabActive}
          builtins={BUILTINS}
          connection={tab.local ? undefined : connectionsById.get(tab.connectionId)}
          cwd={tab.execution?.cwd ?? tab.worktree?.path ?? tab.scratchDir ?? projectsById.get(tab.projectId)?.path}
          homeDir={homeDir}
          providers={providers[tab.connectionId] ?? null}
          onCheckAgents={checkAgents}
          onRecheckAgents={refreshProviders}
          onReconnect={reconnectServer}
          onPickProvider={chooseProvider}
          onPaneSnapshot={registerPane}
          tab={tab}
          onBuiltin={runBuiltin}
          onCancelQueued={cancelQueued}
          onHoldQueued={holdQueued}
          onEditQueued={editQueued}
          onQueuedEditMissed={queuedEditMissed}
          onSteerQueued={steerQueued}
          onPrefillApplied={clearPrefill}
          onFoundShown={clearFound}
          onEdit={editMessage}
          onEffortChange={changeEffort}
          onFastModeChange={changeFastMode}
          onFork={forkAfter}
          onInterrupt={interrupt}
          onModeChange={changeMode}
          onModelChange={changeModel}
          onOpenFile={openFile}
          onRespondPermission={respondPermission}
          onRespondComputer={respondComputer}
          computer={tab.chatId !== undefined ? computerByChatId.get(tab.chatId) : undefined}
          onComputerControl={controlComputer}
          onRestart={restart}
          onRestoreTurn={restoreTurn}
          onUndoRestore={undoRestore}
          onReplySummary={setReplySummary}
          hiddenModels={settings.hiddenModels[tab.handoff?.provider ?? tab.provider ?? "claude"] ?? NO_HIDDEN_MODELS}
          onRetry={retry}
          onRetryModels={retryModels}
          onReview={reviewFromChat}
          onSend={send}
          onSentAway={leaveSent}
          onShowRun={runFromChat}
          checklist={tab.chatId !== undefined ? checklists[tab.chatId] : undefined}
          checklistPanelOpen={sidePanel === "checklist" && isTabActive}
          returnedFrom={isTabActive && !returnDismissed ? returned?.since : undefined}
          onReturnDismiss={dismissReturn}
          onToggleChecklistStep={toggleChecklistStep}
          onRunChecklistStep={runChecklistStep}
          onOpenChecklistPanel={openChecklistPanel}
          onProjectSettings={projectSettingsFromChat}
        />
      </ErrorBoundary>
    );
    mountedPanes.push(
      <MessageStashProvider active={isTabActive} initial={restoredStash ?? NO_STASH} key={tab.id} tabId={tab.id}>
        {pane}
      </MessageStashProvider>,
    );
  }

  return (
    <ThreadChatsContext.Provider value={threadChats}>
    <PetContext.Provider value={petEnvironment}>
    <LiveUiContext.Provider value={liveUiRuntime}>
    <PinnedModelsContext.Provider value={pinnedModels}>
    <Shell
      settled={settled}
      paneWidths={paneWidths}
      chatsShown={chatsShown}
      sidebarOverlay={compact && chatsShown}
      onToggleSidebar={toggleSidebar}
      sidebar={{
        nightly,
        onTogglePin: togglePinTab,
        onPinSaved: pinChat,
        onSearch: openPalette,
        onAddProject: handleScopedAddProject,
        activeTabId: activeTab?.id,
        chats: scopedChats,
        collapsed: collapsed,
        openThreads: openThreads,
        connections: connections,
        hidden: !chatsShown,
        remoteWorkspace: isRemoteWorkspace,
        menuProjectId: projectMenu?.projectId,
        menuTabId: tabMenu?.tabId,
        projects: scopedProjects,
        runningProjects: runningProjects,
        tabs: remoteView !== null ? remoteView.sidebarTabs : sidebarTabs,
        computerChats: computerChats,
        filter: chatFilter,
        hold: walking,
        projectOrder: remoteView !== null ? remoteView.projectOrder : projectOrder,
        onFilterChange: setChatFilter,
        onReorderProjects: setSavedProjectOrder,
        onActivate: handleScopedActivate,
        onResume: handleScopedResume,
        onClose: handleScopedClose,
        onNewTab: handleScopedNewTab,
        onProjectMenu: setProjectMenu,
        onMoveToProject: moveThreadToProject,
        onTabMenu: setTabMenu,
        onMarkUnread: markChatUnread,
        onToggleCollapse: toggleCollapse,
        onToggleSubthreads: toggleSubthreads,
        liveUi: sidebarLiveUi,
      }}
      sidebarResizer={!compact && chatsShown && (
        <PaneResizer
          className="sidebar-resizer"
          controls="chats-sidebar"
          edge="right"
          label="Resize sidebar"
          {...panes.sidebar}
          stored={sidebarWidth}
          onReset={() => setSidebarWidth(undefined)}
          onResize={setSidebarWidth}
        />
      )}
      toolbar={{
        chatsShown,
        onNewChat: () => handleScopedNewTab(),
        // One control for where work runs, and only once there is a choice of places.
        workspaceSwitcher: (remoteConnections.length > 0 || mobileStatus.running || mobileStatus.waiting !== undefined) && (
          <WorkspaceSwitcher
            connections={connections}
            onManageConnections={manageConnections}
            mobile={mobileStatus}
            onManageMobile={manageMobile}
            onStopMobile={stopMobile}
            onSelect={switchWorkspace}
            scope={workspaceScope}
            machineId={activeTab?.connectionId}
            chatId={activeTab?.chatId}
          />
        ),
        project: activeProject,
        projectTitle: activeTab?.scratchDir ?? (activeProject ? shortenPath(activeProject.path, homeDir) : activeScopeConnection?.url),
        tab: activeTab,
        draft: activeDraft,
        remote: !activeDraft && activeConnection?.kind === "remote" && !isRemoteWorkspace ? activeConnection : undefined,
        storeError,
        launchError,
        onDismissLaunchError: () => setLaunchError(null),
        update,
        onInstallUpdate: () => void window.klein.installUpdate(),
        onShowUpdates: () => {
          setSettingsSection("help");
          setSettingsOpen(true);
        },
        liveUi: (
          <>
            {/* The real state: shielding for a question isn't a pause. */}
            <LiveUiPausedChip state={liveUi} />
            <LiveUiButtons slot="toolbar" state={activeLiveUi} onAction={runUiAction} />
          </>
        ),
        details: activeTab !== undefined && (
          <ContextButton
            key={activeTab.id}
            actions={chatActions}
            git={gitInfo}
            refreshKey={sideRefresh}
            tab={activeTab}
            target={fixture.current ? null : activeTarget}
            onOpenFile={openActiveFile}
            onReview={reviewFromChat}
            {...(activeTarget !== null ? { openInEditor: openInEditorLabel } : {})}
            {...(activeFolder !== undefined ? { folder: activeFolder } : {})}
          />
        ),
        panel: activeTab === undefined ? null : {
          open: sidePanel !== null,
          running: runActive,
          onToggle: () => panelAction({ type: "set-open", open: sidePanel === null }),
        },
      }}
      activeTab={activeTab}
      activeDraft={activeDraft}
      panes={mountedPanes}
      backdrop={{
        shown: showBackdrop,
        blur: showBackdrop ? settings.backdrop.blur : undefined,
        node: showBackdrop && <Backdrop backdrop={settings.backdrop} />,
      }}
      access={<><PairedComputerAccess chats={computer.chats} /><RemoteAccess state={remote} /></>}
      bannersTop={<LiveUiBanners context={liveUiFrameContext} slot="top" state={activeLiveUi} onAction={runUiAction} />}
      bannersBottom={<LiveUiBanners context={liveUiFrameContext} slot="bottom" state={activeLiveUi} onAction={runUiAction} />}
      floating={<LiveUiFloating context={liveUiFrameContext} state={activeLiveUi} onAction={runUiAction} />}
      sidePanel={sidePanel !== null && (
        <ErrorBoundary fallback={SIDE_PANEL_CRASH}>
          <SidePanel
            checklist={sidePanelChecklist}
            computer={sidePanelComputer}
            documentPane={sidePanelDocument}
            custom={sidePanelCustom}
            panel={activePanel}
            onPanel={panelAction}
            refreshKey={sideRefresh}
            sheet={sheetPanel && !activePanel.maximized}
            status={sidePanelStatus}
            onRunCommand={handleSidePanelRunCommand}
            resizer={sidePanelResizer}
            terminalCache={terminalCache}
            runSeed={runSeed}
            liveUiToken={liveUiToken}
            onRunSeedUsed={handleSidePanelRunSeedUsed}
            target={noFolder ? null : activeTarget}
            targetLabel={
              // Changes heads its page with the branch; naming it here too only truncated it.
              activeTab?.execution ? `${activeProject?.name ?? "Project"} · isolated copy` : activeTab?.worktree !== undefined
                ? `${activeProject?.name ?? "Project"} · worktree`
                : (activeProject?.name ?? (activeTab?.projectId === NO_PROJECT ? "No project" : activeTab?.local === true ? "No folder" : ""))
            }
            noFolder={noFolder}
            worktree={activeTab?.worktree}
            executionCwd={activeTab?.execution?.cwd}
            onClose={handleSidePanelClose}
            onOpenFile={openActiveFile}
            onStatus={handleSidePanelStatus}
          />
        </ErrorBoundary>
      )}
      panelState={panelInline ? "open" : sidePanel !== null ? (activePanel.maximized ? "max" : "sheet") : undefined}
      overlays={<>
      {settingsOpen && (
        <SettingsPage
          notice={<RemoteAccess state={remote} />}
          efforts={reportedEfforts(
            [...Object.values(draftModels).map((cached) => cached.models), ...tabs.map((tab) => tab.models)],
            EFFORT_LEVELS,
          )}
          defaultTerminal={defaultTerminal}
          defaultEditor={defaultEditor}
          settings={settings}
          themes={themes}
          pets={pets}
          onHatchPet={() => setHatchOpen(true)}
          section={settingsSection}
          saveError={settingsError}
          onSection={setSettingsSection}
          onShowWelcome={() => {
            closeSettings();
            setOnboarding(true);
          }}
          onChange={patchSettings}
          // Over Settings, so the page is still there after.
          onBrowseBackgrounds={() => setBackgroundsOpen(true)}
          onRenamePreset={(id) => setPresetDialog({ kind: "rename", id })}
          onSavePreset={() => setPresetDialog({ kind: "save" })}
          liveUi={liveUi}
          liveUiShielded={liveUiShielded}
          onUiAction={runUiAction}
          onClose={closeSettings}
          projects={projects}
          machines={{
            initial: typeof settingsTarget === "string" ? {
              ...(activeTab && { id: activeTab.connectionId, projectId: activeTab.projectId }),
              ...(activeTab?.chatId && { chatId: activeTab.chatId }),
            } : settingsTarget.machine,
            request: typeof settingsTarget === "string" ? 0 : settingsTarget.request,
            chats,
            agent: (id, session, chatId) => {
              closeSettings();
              const chat = chatsRef.current.find((entry) =>
                entry.id === chatId || (entry.connectionId === id && entry.hostedSessionId === session));
              if (chat) openChat(chat);
              else if (id !== LOCAL_CONNECTION_ID) void openRemoteSession(id, session);
            },
          }}
          servers={{
            mobile: mobileStatus,
            onOpenMobile: () => setMobileOpen("start"),
            chatsOn,
            connections,
            reconnecting,
            onAdd: addServer,
            onPairCode: pairServerWithCode,
            onReconnect: reconnectServer,
            onRemove: removeServer,
            onUpdate: updateServer,
          }}
        />
      )}
      {worktreesOpen && <WorktreesDialog homeDir={homeDir} projects={projects} onClose={() => setWorktreesOpen(false)} />}
      {onboarding && (
        <Onboarding
          providers={providers[LOCAL_CONNECTION_ID] ?? null}
          onRecheck={async () => {
            await window.klein.agentSetup.forget();
            await refreshProviders(LOCAL_CONNECTION_ID);
          }}
          agentSetup={window.klein.agentSetup}
          initialStep={onboarding === "account" ? "Account" : "Welcome"}
          resume={activeTab !== undefined && (activeTab.status !== "draft" || activeTab.connectionId !== LOCAL_CONNECTION_ID)}
          settings={settings}
          onTheme={(theme) => patchSettings({ theme })}
          onTelemetry={(telemetryEnabled) => patchSettings({ telemetryEnabled })}
          editors={editors}
          defaultEditor={defaultEditor}
          onEditor={(editorCommand) => patchSettings({ editorCommand })}
          saveError={settingsError}
          projectNames={projects.filter((project) => project.connectionId === undefined).map((project) => project.name)}
          onAddProject={async () => {
            const project = await window.klein.addProject();
            if (project) adoptProject(project);
            return project?.name;
          }}
          onImport={() => setImporting({})}
          onInstallCli={() => window.klein.installCli().then((result) => result.message)}
          onFinish={finishOnboarding}
        />
      )}
      {importing !== null && (
        <ImportChatsDialog
          homeDir={homeDir}
          {...(importing.folder !== undefined ? { folder: importing.folder } : {})}
          onClose={() => setImporting(null)}
          onOpen={(chatId) => {
            if (onboarding) finishOnboarding();
            const known = chatsRef.current.find((chat) => chat.id === chatId);
            if (known !== undefined) {
              openChat(known);
              return;
            }
            // Just imported: the workspace update can trail the answer.
            void window.klein.listChats().then((chats) => {
              const chat = chats.find((entry) => entry.id === chatId);
              if (chat !== undefined) openChat(chat);
            });
          }}
        />
      )}
      {projectSettingsProject !== undefined && (
        <ProjectSettingsDialog
          connectionLabel={connections.find((entry) => entry.id === projectSettingsProject.connectionId)?.label ?? "the server"}
          homeDir={homeDir}
          project={projectSettingsProject}
          projects={projects}
          onClose={() => {
            setProjectSettingsId(null);
            setSettingsNotice(null);
          }}
          onUpdated={(updated) =>
            setProjects((current) => current.map((project) => (project.id === updated.id ? updated : project)))
          }
          {...(settingsNotice !== null ? { onSaved: () => void runSetupFromNotice(settingsNotice) } : {})}
        />
      )}
      {backgroundsOpen && (
        <BackgroundsDialog
          backdrop={settings.backdrop}
          onChange={changeBackdrop}
          onClose={() => setBackgroundsOpen(false)}
        />
      )}

      {/* Before the confirm dialog, so a confirm a custom dialog's frame asks for stacks over it. */}
      <LiveUiModal context={liveUiFrameContext} state={activeLiveUi} onAction={runUiAction} />

      {confirm !== null && (
        <ConfirmDialog
          body={confirm.body}
          confirmLabel={confirm.confirmLabel}
          {...(confirm.list !== undefined ? { list: confirm.list } : {})}
          {...(confirm.danger !== undefined ? { danger: confirm.danger } : {})}
          {...(confirm.cancelDefault !== undefined ? { cancelDefault: confirm.cancelDefault } : {})}
          {...(confirm.acknowledge !== undefined ? { acknowledge: confirm.acknowledge } : {})}
          title={confirm.title}
          onClose={() => setConfirm(null)}
          onConfirm={confirm.run}
        />
      )}

      {paletteOpen && (
        <CommandPalette
          actions={paletteActions}
          searchContent={searchChatText}
          onClose={() => setPaletteOpen(false)}
        />
      )}

      {mobileOpen !== null && (
        <MobileDialog initialAction={mobileOpen} status={mobileStatus} onClose={() => setMobileOpen(null)} />
      )}

      {browsing !== null && (
        <FolderBrowser
          connectionLabel={connections.find((entry) => entry.id === browsing)?.label ?? "the server"}
          list={listFolders}
          make={makeFolder}
          onChoose={chooseFolder}
          onClose={() => setBrowsing(null)}
        />
      )}

      {tabMenu && savedChat && (
        <ContextMenu
          items={[
            { label: "Open chat", onSelect: () => handleScopedResume(savedChat) },
            ...(savedChat.projectId !== NO_PROJECT ? [{
              label: "Move or fork on another machine…", onSelect: () => showMachines({
                section: "Transfer", id: savedChat.connectionId, chatId: savedChat.id, projectId: savedChat.projectId,
              }),
            }] : []),
            { label: savedChat.pinned ? "Unpin chat" : "Pin chat", onSelect: () => pinChat(savedChat.id, !savedChat.pinned) },
            { label: "Mark as unread", onSelect: () => markChatUnread(tabMenu.tabId, savedChat.id) },
            { label: "Rename…", onSelect: () => setDialog({ kind: "rename-chat", chatId: savedChat.id, initial: savedChat.title }) },
            { label: "Archive chat", onSelect: () => archiveChat(savedChat.id, true) },
            ...(tabMenu.shelving?.length ? [MENU_SEPARATOR, ...tabMenu.shelving] : []),
            MENU_SEPARATOR,
            { label: "Delete chat…", danger: true, onSelect: () => deleteChat(savedChat.id, savedChat.title) },
          ]}
          keyboard={tabMenu.keyboard === true}
          x={tabMenu.x}
          y={tabMenu.y}
          onClose={() => setTabMenu(null)}
        />
      )}

      {tabMenu && menuTab && (
        <ContextMenu
          items={[
            { label: "New chat", onSelect: () => newTab(menuTab.projectId) },
            ...(menuTab.chatId && menuTab.projectId !== NO_PROJECT ? [{
              label: "Move or fork on another machine…", onSelect: () => showMachines({
                section: "Transfer", id: menuTab.connectionId, chatId: menuTab.chatId!, projectId: menuTab.projectId,
              }),
            }] : []),
            ...(menuTab.execution ? [{
              label: "Review isolated changes…", onSelect: () => showMachines({
                section: "Changes", id: menuTab.connectionId, workspace: menuTab.execution!.id, projectId: menuTab.projectId,
              }),
            }] : []),
            {
              label: menuTab.pinned === true ? "Unpin chat" : "Pin chat",
              ...(menuTab.id === activeTabId ? { hint: keysFor("pin-chat") } : {}),
              onSelect: () => togglePinTab(menuTab.id),
            },
            ...(menuTab.chatId || menuTab.isWorkflow ? [{
              label: "Mark as unread",
              disabled: menuTab.unread || menuTab.running,
              onSelect: () => markChatUnread(menuTab.id),
            }] : []),
            ...(menuTab.chatId !== undefined && !menuTab.isWorkflow && settings.notifications && !settings.notifyFinished
              && (menuTab.running || watching.has(menuTab.chatId))
              ? [{
                  label: "Tell me when it’s done",
                  checked: watching.has(menuTab.chatId),
                  onSelect: () => watchChat(menuTab.chatId!, !watching.has(menuTab.chatId!)),
                }]
              : []),
            ...(menuTab.startedBy !== undefined
              ? [{ label: "Move to top level", onSelect: () => promoteTab(menuTab.id) }]
              : []),
            ...(menuTab.chatId !== undefined && menuTabHasThreads
              ? [
                  {
                    label: openThreads.has(menuTab.chatId) ? "Collapse subthreads" : "Expand subthreads",
                    onSelect: () => {
                      if (menuTab.chatId !== undefined) toggleSubthreads(menuTab.chatId);
                    },
                  },
                ]
              : []),
            {
              label: "Rename…",
              disabled: menuTab.chatId === undefined,
              onSelect: () => {
                if (menuTab.chatId === undefined) return;
                setDialog({ kind: "rename-chat", chatId: menuTab.chatId, initial: menuTab.title });
              },
            },
            {
              label: "Archive chat",
              disabled: menuTab.chatId === undefined,
              onSelect: () => {
                if (menuTab.chatId !== undefined) archiveChat(menuTab.chatId, true);
              },
            },
            MENU_SEPARATOR,
            ...(tabMenu.shelving?.length ? tabMenu.shelving : [{ label: "Close", onSelect: () => closeTab(menuTab.id) }]),
            MENU_SEPARATOR,
            {
              label: "Delete chat…",
              danger: true,
              disabled: menuTab.chatId === undefined,
              onSelect: () => {
                if (menuTab.chatId !== undefined) deleteChat(menuTab.chatId, menuTab.title);
                else closeTab(menuTab.id);
              },
            },
          ]}
          keyboard={tabMenu.keyboard === true}
          x={tabMenu.x}
          y={tabMenu.y}
          onClose={() => setTabMenu(null)}
        />
      )}


      {projectMenu && menuProject && (
        <ContextMenu
          keyboard
          items={[
            { label: "New chat here", onSelect: () => newTab(menuProject.id) },
            {
              label: menuProject.pinned === true ? "Unpin project" : "Pin project",
              onSelect: () => togglePinProject(menuProject.id),
            },
            { label: "Project settings…", onSelect: () => setProjectSettingsId(menuProject.id) },
            {
              label: "Rename project…",
              onSelect: () =>
                setDialog({
                  kind: "rename-project",
                  projectId: menuProject.id,
                  initial: menuProject.name,
                }),
            },
            {
              label: collapsed.has(menuProject.id) ? "Expand group" : "Collapse group",
              onSelect: () => toggleCollapse(menuProject.id),
            },
            // Projects are ordered by hand, by dragging their heads or from here.
            ...(() => {
              const listed = listedProjectIds();
              const at = listed.indexOf(menuProject.id);
              const pinned = pinnedProjectIds();
              const isPinned = pinned.has(menuProject.id);
              const above = at > 0 ? listed[at - 1] : undefined;
              const below = at >= 0 ? listed[at + 1] : undefined;
              const canMoveUp = above !== undefined && pinned.has(above) === isPinned;
              const canMoveDown = below !== undefined && pinned.has(below) === isPinned;
              return [
                {
                  label: "Move up",
                  disabled: !canMoveUp,
                  onSelect: () => {
                    if (canMoveUp) setSavedProjectOrder(moveProject(projectOrder, menuProject.id, above, false));
                  },
                },
                {
                  label: "Move down",
                  disabled: !canMoveDown,
                  onSelect: () => {
                    if (canMoveDown) setSavedProjectOrder(moveProject(projectOrder, menuProject.id, below, true));
                  },
                },
              ];
            })(),
            MENU_SEPARATOR,
            {
              label: "Close these chats",
              onSelect: () =>
                closeMany((tab) => groupOf(tab.projectId) !== menuProject.id || tab.pinned === true, undefined, undefined, {
                  cause: `Closed ${menuProject.name}`,
                }),
            },
            MENU_SEPARATOR,
            {
              label: "Remove project…",
              danger: true,
              onSelect: () => {
                const removing = menuProject;
                const { id: projectId, name } = removing;
                const stored = chats.filter((chat) => chat.projectId === projectId).length;
                const lost =
                  stored === 0
                    ? "It leaves the list"
                    : `${stored === 1 ? "Its chat is" : `All ${stored} of its chats are`} deleted from Klein with it once Klein quits`;
                const undo = stored > 0 ? ` Until then, ${keysFor("reopen-tab")} brings ${stored === 1 ? "it" : "them"} back.` : "";
                closeMany(
                  (tab) => tab.projectId !== projectId,
                  () => {
                    // Saved while the chats are still the workspace's, so reopened they're as they were.
                    const saving = tabsRef.current.filter((tab) => tab.projectId === projectId).map(saveTimeline);
                    const removal = Promise.all(saving)
                      .then(() => window.klein.deleteProject(projectId))
                      .catch(() => undefined)
                      .finally(() => {
                        removals.current.delete(projectId);
                        refreshChats();
                      });
                    removals.current.set(projectId, removal);
                    // Before the tabs go, so a replacement draft can't land on it.
                    projectsRef.current = projectsRef.current.filter((project) => project.id !== projectId);
                    setProjects((current) => current.filter((project) => project.id !== projectId));
                    setChats((current) => current.filter((chat) => chat.projectId !== projectId));
                  },
                  (busy) => ({
                    title: `Remove ${name}?`,
                    body:
                      busy > 0
                        ? `${busy === 1 ? "One of its chats is" : `${busy} of its chats are`} still working, and removing the project stops ${busy === 1 ? "it" : "them"}. ${lost}; the folder on disk isn't touched.${undo}`
                        : `${lost}; the folder on disk isn't touched.${undo}`,
                    confirmLabel: busy > 0 ? "Stop and remove" : "Remove project",
                  }),
                  { cause: "Removed project", removedProject: removing },
                );
              },
            },
          ]}
          swatches={PROJECT_COLORS.map((color) => ({
            color,
            selected: color === menuProject.color,
            onSelect: () => {
              void window.klein.recolorProject(menuProject.id, color);
              setProjects((current) =>
                current.map((project) =>
                  project.id === menuProject.id ? { ...project, color } : project,
                ),
              );
            },
          }))}
          x={projectMenu.x}
          y={projectMenu.y}
          onClose={() => setProjectMenu(null)}
        />
      )}

      {hatchOpen && <HatchPetDialog onClose={() => setHatchOpen(false)} onStart={(name, description) => void hatchPet(name, description)} />}

      {presetDialog && (
        <InputDialog
          allowUnchanged={presetDialog.kind === "save"}
          confirmLabel={presetDialog.kind === "save" ? "Save" : "Rename"}
          initial={
            presetDialog.kind === "save"
              ? suggestPresetName(findTheme(themes, settings.colorTheme).name, settings.presets)
              : (settings.presets.find((preset) => preset.id === presetDialog.id)?.name ?? "")
          }
          title={presetDialog.kind === "save" ? "Save preset" : "Rename preset"}
          onClose={() => setPresetDialog(null)}
          onSubmit={(value) => {
            const naming = presetDialog;
            const current = settingsRef.current;
            if (naming.kind === "save") {
              if (current.presets.length >= PRESET_LIMIT) return;
              const preset = capturePreset(current, value, crypto.randomUUID());
              if (preset.name === "") return;
              patchSettings({ presets: [...current.presets, preset] });
              return;
            }
            const name = presetName(value);
            if (name === "") return;
            patchSettings({
              presets: current.presets.map((preset) => (preset.id === naming.id ? { ...preset, name } : preset)),
            });
          }}
        />
      )}

      {dialog && (
        <InputDialog
          confirmLabel="Rename"
          initial={dialog.initial}
          title={dialog.kind === "rename-chat" ? "Rename chat" : "Rename project"}
          onClose={() => setDialog(null)}
          onSubmit={(value) => {
            const name = value.trim();
            if (!name) return;
            if (dialog.kind === "rename-chat") {
              renameChat(dialog.chatId, name);
            } else {
              void window.klein.renameProject(dialog.projectId, name);
              setProjects((current) =>
                current.map((project) =>
                  project.id === dialog.projectId ? { ...project, name } : project,
                ),
              );
            }
            refreshChats();
          }}
        />
      )}
      </>}
    />
    </PinnedModelsContext.Provider>
    </LiveUiContext.Provider>
    </PetContext.Provider>
    </ThreadChatsContext.Provider>
  );
}

/** A started session's tab; `shown` keeps the history already on screen rather than seeding it again. */
function bind(tab: Tab, result: StartSessionResult, shown?: TimelineItem[]): Tab {
  // Binding also happens in the background. Only a visit clears unread.
  // A prefill a failed first send left is in the composer already; it mustn't come back with the chat.
  // A stored chat's is still on its way there: its pane may be out of sight.
  // A draft's files go out with its first prompt, adopted by the chat that now exists.
  const {
    error: _dropped,
    lost: _recovered,
    expired: _renewed,
    asleep: _woken,
    usage: _usage,
    limits: _limits,
    handoff: _handoff,
    modelDiscoveryError: _discoveryError,
    isolate: _isolate,
    executionHint: _hint,
    execution: _execution,
    worktree: _oldTree,
    modeUnknown: _placeholder,
    prefill,
    typed: _typed,
    draftContext: _drafted,
    scratchDir: _scratch,
    ...rest
  } = tab;
  return {
    ...rest,
    ...(tab.chatId !== undefined && prefill !== undefined ? { prefill } : {}),
    chatId: result.chatId,
    connectionId: result.connectionId,
    projectId: result.projectId,
    ...(result.projectId === NO_PROJECT ? { scratchDir: result.cwd } : {}),
    ...(result.execution && { execution: result.execution }),
    provider: result.provider,
    sessionId: result.sessionId,
    title: result.title,
    status: "live",
    ended: false,
    mode: result.mode,
    model: result.model ?? null,
    modelChangeSupported: result.modelChangeSupported,
    attachmentsSupported: result.attachmentsSupported,
    models: result.modelDiscoverySupported ? null : [],
    effort: result.effort,
    fastMode: result.fastMode,
    effortSupported: result.effortSupported,
    steering: result.steering,
    joinsTurns: result.joinsTurns,
    local: result.local,
    running: result.running,
    queue: [...(result.queued ?? []), ...tab.queue.filter(isUnsent)],
    ...(result.worktree !== undefined ? { worktree: result.worktree } : {}),
    items: result.setup !== undefined
      ? withSetupNotice(shown ?? initialTimeline(result), result.setup)
      : result.missedOutput
      ? [
          ...(shown ?? initialTimeline(result)),
          {
            kind: "notice",
            id: nextId(),
            level: "warning",
            message: "Reconnected. Output from while Klein was closed may be missing here.",
          },
        ]
      : (shown ?? initialTimeline(result)),
  };
}

/** A new worktree chat opens saying how its worktree was set up. */
function withSetupNotice(items: TimelineItem[], setup: NonNullable<StartSessionResult["setup"]>): TimelineItem[] {
  const notice = setupNotice(setup);
  return notice !== undefined ? [...items, notice] : items;
}

/** Queued prompts that were never sent; their text is back in the composer. */
function unsentNotice(count: number): TimelineItem {
  return {
    kind: "notice",
    id: nextId(),
    level: "warning",
    message: `${count === 1 ? "A queued prompt wasn't" : `${count} queued prompts weren't`} sent. ${count === 1 ? "It's" : "They're"} back in the composer.`,
  };
}

function notice(error: unknown, level: "warning" | "error"): TimelineItem {
  return { kind: "notice", id: nextId(), level, message: describeError(error) };
}

/** The prompt that started `turnId`, a retry's first attempt included. */
function isPromptOf(item: TimelineItem, turnId: string): boolean {
  return item.kind === "user" && (item.turnId === turnId || item.restoreTurnId === turnId);
}

/** A notice no longer offering to undo its restore: only the newest restore can be undone. */
function withoutUndo(item: TimelineItem): TimelineItem {
  if (item.kind !== "notice" || item.undoTurns === undefined) return item;
  const { undoTurns: _gone, ...rest } = item;
  return rest;
}

/** `DEMO_FIXTURE=1`: a deterministic two-project workspace with no backend. */
function loadFixture(
  setProjects: (projects: Project[]) => void,
  setChats: (chats: ChatSummary[]) => void,
  setConnections: (connections: ConnectionInfo[]) => void,
  commitTabs: (tabs: Tab[]) => void,
  setActiveTabId: (id: string) => void,
  setHomeDir: (dir: string) => void,
): void {
  // The machine's own platform, so window-control spacing matches the real
  // app wherever the demo is run.
  const agent = navigator.userAgent;
  document.body.dataset["platform"] = agent.includes("Mac") ? "darwin" : agent.includes("Windows") ? "win32" : "linux";
  setHomeDir("/Users/demo");
  setProjects([
    {
      id: "p1",
      path: "/Users/demo/Dev/klein-kit",
      name: "klein-kit",
      color: "blue",
      createdAt: 0,
      lastOpenedAt: 0,
    },
    {
      id: "p2",
      path: "/Users/demo/Dev/notebook",
      name: "notebook",
      color: "violet",
      createdAt: 0,
      lastOpenedAt: 0,
    },
  ]);
  const hour = 3_600_000;
  // Relative to now, so the fixture's "24m ago" stays true whenever it is run.
  const now = Date.now();
  setChats(
    (
      [
        ["c1", "p1", LOCAL_CONNECTION_ID, "claude", "Add retry logic to the fetch helper", 0.4],
        ["c2", "p1", "s1", "codex", "Windows shim spawning", 3],
        ["c3", "p2", LOCAL_CONNECTION_ID, "cursor", "Composer morph timing", 7],
        ["c4", "p1", LOCAL_CONNECTION_ID, "codex", "Reconnect cursor after a dropped socket", 26],
        ["c5", "p1", "s1", "claude", "Why does the sidebar scroll jump?", 52],
        ["c6", "p2", LOCAL_CONNECTION_ID, "opencode", "Pearl input focus ring", 96],
      ] as const
    ).map(([id, projectId, connectionId, provider, title, agoHours]) => ({
      id,
      projectId,
      connectionId,
      provider,
      title,
      createdAt: now - agoHours * hour,
      updatedAt: now - agoHours * hour,
      messageCount: 4,
    })),
  );
  setConnections([
    { id: LOCAL_CONNECTION_ID, kind: "local", label: "studio", status: "connected" },
    {
      id: "s1",
      kind: "remote",
      label: "workshop",
      url: "ws://workshop:12199",
      status: "connected",
    },
  ]);
  const base = {
    items: [],
    running: false,
    ended: false,
    unread: false,
    mode: "ask" as const,
    model: null,
    modelChangeSupported: true,
    attachmentsSupported: true,
    models: [],
    status: "live" as const,
    effort: null,
    effortSupported: true,
    queue: [],
    local: true,
  };
  const list: Tab[] = [
    {
      ...base,
      id: "t1",
      projectId: "p1",
      connectionId: LOCAL_CONNECTION_ID,
      chatId: "c1",
      provider: "claude",
      sessionId: "s-1",
      title: "Add retry logic to the fetch helper",
      items: fixtureItems(),
      running: true,
    },
    {
      ...base,
      id: "t2",
      projectId: "p1",
      connectionId: "s1",
      chatId: "c2",
      provider: "codex",
      sessionId: "s-2",
      title: "Windows shim spawning",
      items: fixtureFailedItems(),
      unread: true,
    },
    {
      ...base,
      id: "t3",
      projectId: "p2",
      connectionId: LOCAL_CONNECTION_ID,
      chatId: "c3",
      provider: "cursor",
      sessionId: "s-3",
      title: "Composer morph timing",
      unread: true,
    },
    {
      ...base,
      id: "t4",
      projectId: "p2",
      connectionId: LOCAL_CONNECTION_ID,
      chatId: "c7",
      provider: "claude",
      sessionId: "s-4",
      title: "Plan the settings sync",
      items: fixtureQuestionItems(),
      running: true,
    },
  ];
  commitTabs(list);
  setActiveTabId("t1");
}

/** A chat's Klein Computer state (a stop of every chat already shows as each chat's). */
function computerFor(state: ComputerState, chatId: string | undefined): ComputerState["chats"][number] | undefined {
  return chatId === undefined ? undefined : state.chats.find((entry) => entry.chatId === chatId);
}
