import { defaultChatMode, modeLabel } from "../shared/chat-modes.js";
import { codexQuestions } from "./codex-questions.js";
import { DictationAudio } from "./dictation-audio.js";
import { Dictation, microphoneAllowed } from "./dictation.js";
import { ipcReply } from "../shared/ipc-result.js";
import { connectWorkspace, listenForWindow, workspaceSocket, WorkspaceHandlers, WorkspaceLink } from "./session-service.js";
import { LegacySuggestions } from "./legacy-suggestions.js";
import { LegacyChatFolders } from "./legacy-chat-folders.js";
import { WindowHandoff } from "./window-handoff.js";
import type { Tab } from "../renderer/state.js";
import type { WindowBounds } from "./store.js";
import { exportHistory, readHistory } from "./chat-archive.js";
import { handleMediaProtocol, MEDIA_SCHEME_PRIVILEGES } from "./media.js";
import { PanelBrowsers } from "./panel-browser.js";
import { NativeSurfaces } from "./native-surfaces.js";
import { NativeIpc, NativeWindow, windowDialogs, windowProgram, windowSocket, type KleinWindow, type WindowIpc } from "./native-window.js";
import { readPanelFile } from "./panel-files.js";
import { listFolderFiles } from "./finder.js";
import {
  app,
  BrowserWindow,
  clipboard,
  dialog as electronDialog,
  ipcMain as electronIpc,
  Menu,
  nativeImage,
  nativeTheme,
  Notification,
  powerMonitor,
  protocol,
  screen,
  session as electronSession,
  shell,
} from "electron";
import type { IpcMainEvent, MenuItemConstructorOptions, NativeImage, OpenDialogOptions } from "electron";
import { execFile, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { homedir, hostname, tmpdir } from "node:os";
import { mkdirSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, readFile, rmdir, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { RemoteError } from "@klein-kit/client";
import type {
  AgentEvent,
  AgentSession,
  FileChange,
  McpServerConfig,
  PermissionMode,
  PermissionRequest,
  PermissionResponse,
  ProviderId,
  ReasoningEffort,
  UserInput,
  UserInputPart,
} from "@klein-kit/core";
import * as core from "@klein-kit/core";
import { Analytics } from "./analytics.js";
import { PROVIDER_IDS, isAccountLimit, fetchUsage, onProcessGroup, resultOnly } from "@klein-kit/core";
import type { AccountSwitching, AddProviderAccount, ProviderAccountChange, ProviderUsage } from "@klein-kit/core";
import { ATTACHMENT_SCHEME_PRIVILEGES, handleAttachmentProtocol } from "./attachment-protocol.js";
import { AttachmentStore, clipboardFilePaths } from "./attachments.js";
import { documentPath, htmlDocument, isPdfName, readDocument } from "./documents.js";
import { desktopCommands, findDocuments } from "./finder.js";
import { Avatars } from "./avatars.js";
import { checkProjectChanges } from "./project-changes.js";
import { ProjectImages } from "./project-images.js";
import { BackdropLibrary } from "./backdrops.js";
import { computerCommand, computerSettings, KleinComputer, unpackedPath, validComputerInput } from "./computer.js";
import { Machines } from "./machines.js";
import { machineHandlers } from "./machines-ipc.js";
import { machineTool } from "./machine-tools.js";
import type { MachineMove, PairedAccess, WorkspaceLink as SyncedCheckout } from "../shared/machines.js";
import { setPairedAccess } from "./paired-access.js";
import { ThreadHost } from "./threads.js";
import { handleVizProtocol, setVizState, VizHost, vizState, VIZ_SCHEME_PRIVILEGES } from "./visualizations.js";
import type { SitesHost } from "./sites.js";
import { startSites } from "./sites-ipc.js";
import { SITES_SERVER_NAME } from "../shared/sites.js";
import { ChecklistHost } from "./checklists.js";
import {
  CHECKLIST_SERVER_NAME,
  type ChecklistStatus,
  type ChecklistStepInput,
  type ChecklistStepPatch,
} from "../shared/checklists.js";
import { mentionContext, threadContext } from "./thread-context.js";
import { THREADS_SERVER_NAME } from "../threads-mcp/tools.js";
import { CODEX_VISUALIZE_PLUGIN, VIZ_SERVER_NAME } from "../shared/visualizations.js";
import { Omarchy, omarchyEnabled, PLUGIN_ID } from "./omarchy.js";
import { countsAsUse, holdsSomething, IDLE_AGENT_MS, IdleAgents, nothingToLose, releasable } from "./idle-agents.js";
import { Island, islandSupported } from "./island.js";
import { rememberableCheck } from "../shared/checks.js";
import { DraftStore } from "./drafts.js";
import { McpProblems } from "./mcp-problems.js";
import { placeFolders } from "./dropped-folders.js";
import { islandToast, notifyKind } from "../shared/island.js";
import type { IslandActionId } from "../shared/island.js";
import { ThemeLibrary } from "./themes.js";
import { HATCHERY, PetLibrary } from "./pets.js";
import { ConnectionRegistry, reattachFailure, SERVER_REMOVED, sessionUnreached, toRemoteSessionSummary } from "./connections.js";
import type { Connection, InitialPromptPayload } from "./connections.js";
import { withDeadline } from "./deadline.js";
import { generateTitle, suggestFollowUp, summarizeReply } from "./text-model.js";
import { impliedByRequest } from "./auto-permission/implied.js";
import { UserWords } from "./user-words.js";
import { textModelSettings } from "../shared/text-model.js";
import { contextMenuTemplate } from "./context-menu.js";
import { adoptLoginShellEnv, ensureLoginShellEnv, miseEnv } from "./environment.js";
import {
  createCoalescedBroadcaster,
  createSessionEventBatcher,
  sanitizeForIpc,
} from "./event-batcher.js";
import { handoffText, providerHandoffText } from "./handoff.js";
import * as gitOps from "./git.js";
import { Checkpoints, outsideGaps, parseUnifiedDiff, reportedFiles } from "./git.js";
import { cliArgs, folderArgs } from "./launch.js";
import { releaseChannel } from "../shared/releases.js";
import { archivedUnder, isSnoozeFor, withSubthreadsOf } from "../shared/put-away.js";
import { promptTitle } from "../shared/title.js";
import { DEEP_LINK_SCHEME, findLinkedChat, findLinkedServer, historyTranscript, inputText, linksInArgv, parseDeepLink } from "./deep-links.js";
import type { HostedSessionInfo } from "./connections.js";
import { AgentSetup } from "./agent-setup.js";
import { AccountSignIns } from "./provider-accounts.js";
import type { AccountsUpdate } from "../shared/provider-accounts.js";
import type { AgentSetupRequest } from "../shared/agent-setup.js";
import { describeInstall, installCli, systemIo } from "./cli-install.js";
import { missedOutput } from "./missed-output.js";
import { MobileGateway } from "./mobile.js";
import { RemoteControls } from "./remote-control.js";
import { loadScreenHost, registerRemoteIpc, remoteLog, RemoteViewers } from "./remote-ipc.js";
import { PairedScreens } from "./remote-peers.js";
import { DesktopSessions, projectsForPhones, transcriptInput } from "./mobile-sessions.js";
import { copyIgnored, type SessionHost, type SessionSource } from "@klein-kit/server";
import { claimWorktrees, findOrphans, markWorktreeOwner, removeOrphan } from "./orphans.js";
import { GroupReaper } from "./reaper.js";
import { ChatImports } from "./imports.js";
import { WorkspaceStore, type ChatRecord } from "./store.js";
import { recoverCodexMessages } from "./recover-codex.js";
import type { TimelineChange } from "../shared/timeline-rows.js";
import { StorageUpkeep } from "./storage.js";
import { TimelineStore, type LightTimeline, type SavedTimeline } from "./timelines.js";
import { readToolImage } from "./tool-images.js";
import { RemoteMediaCache } from "./remote-media.js";
import { ReplyMediaStore } from "./reply-media.js";
import * as tools from "./tools.js";
import { Updates } from "./updates.js";
import { SideQuestions, type SideSource } from "./side.js";
import { restoreBounds } from "./window-bounds.js";
import { AutoPermissionService } from "./auto-permission/index.js";
import {
  combineMcpServers,
  providerNeedsPreboundWarmMcp,
  WarmMcpPool,
  type BuiltInMcpSet,
  type WarmMcpSlot,
} from "./warm-mcp.js";
import { projectSetupInfo, setupFromEarlier, setupToRun, validAllowed, validSetup } from "./worktree-setup.js";
import {
  allowedMode,
  allowsMore,
  PERMISSION_MODES,
  DEFAULT_SETTINGS,
  FILE_LINK_ACTIONS,
  isMessageOrigin,
  isPermissionMode,
  LOCAL_CONNECTION_ID,
  NO_PROJECT,
  normalizeAutoPermissionSettings,
  normalizeModelSelection,
  normalizeHiddenModels,
  normalizePinnedModels,
  PROVIDER_LABELS,
  SHORTCUTS,
  SUPPORT_EMAIL,
} from "../shared/ipc.js";
import { sessionGone } from "../shared/sessions.js";
import { issueDraftUrl } from "../shared/support.js";
import { normalizeBackdrop, normalizePresets } from "../shared/presets.js";
import { folderName, sameRepo } from "../shared/project-families.js";
import { findTheme, forcedMode, sidebarColor, THEMES_FOLDER, themeMode } from "../shared/themes.js";
import { normalizePetSettings, PETS_FOLDER, safeFileName } from "../shared/pets.js";
import { mcpServersToStart } from "../shared/mcp.js";
import { isReference, isThreadReference, withQuotes } from "../shared/references.js";
import { findMacHelper, hostInstance, Hypr, MCP_SERVER_NAME } from "@klein-kit/computer";
import type { PromptAnswer } from "@klein-kit/computer";
import type {
  AboutInfo,
  AddServerRequest,
  Attachment,
  AttachmentOwner,
  BranchInfo,
  BackdropSetting,
  PetHatch,
  Bootstrap,
  ChatHistory,
  ComputerEvent,
  ComputerInput,
  ComputerOmarchy,
  ComputerWatch,
  ChatSearchHit,
  ChatSummary,
  ConnectionInfo,
  DirTarget,
  EarlierPrompt,
  FileDiff,
  FileLinkAction,
  ForkRequest,
  ImportList,
  ImportRequest,
  ImportResult,
  Layout,
  LinkedChat,
  MenuCommand,
  McpHostAction,
  McpHostResult,
  MobilePairing,
  MoveChatResult,
  NotifyRequest,
  PendingApproval,
  OrphanWorktree,
  Project,
  ProjectColor,
  ProjectSetupInfo,
  PromptInput,
  ProviderModels,
  RemoteWorkspaceSnapshot,
  RestorePlan,
  SessionLost,
  SessionRestored,
  Settings,
  StartAndPromptRequest,
  StartAndPromptResult,
  StartSessionRequest,
  ThreadReply,
  ThreadRequest,
  StartSessionResult,
  TranscriptMessage,
  TurnChanges,
  UpdateServerRequest,
  WallhavenSearch,
  WallhavenWallpaper,
  WarmSessionRequest,
  WorktreeInfo,
  WorktreeSetup,
  RunOutput,
  WorktreeSetupReport,
} from "../shared/ipc.js";

const here = dirname(fileURLToPath(import.meta.url));

// A development build keeps its own profile, so it neither yields to an
// installed Klein nor writes into its workspace. The profile is also what
// the instance lock is keyed on, so it must be set first.
if (!app.isPackaged && !app.commandLine.hasSwitch("user-data-dir")) {
  app.setPath("userData", join(app.getPath("appData"), "Klein-dev"));
}

/** The app folder in argv under `electron .`, which isn't a folder to open. */
const ARGV_APP_PATH = process.defaultApp ? app.getAppPath() : undefined;

// `klein serve` or `klein chat` that reached the app rather than
// build/linux/klein (an AppImage on PATH, say) is still the command line's:
// run it as `klein` would.
const serving = cliArgs(process.argv, ARGV_APP_PATH);
if (serving !== undefined) handOverToCli(serving);

// Each process has its own Chromium profile and single-instance lock. Only
// the workspace owner ever opens workspace.json or runs chat sessions.
declare const KLEIN_BUILD_ID: string;
const profile = app.getPath("userData");
// Keep the original profile, lock and keyring entry. Only the visible app name
// changes, and not before `ready`: Electron picks the safeStorage key by the
// name it has then, so renaming earlier leaves every saved token unreadable.
const nightly = releaseChannel(app.getVersion()) === "next";
if (nightly) void app.whenReady().then(() => app.setName("Klein (Nightly)"));
const split = process.platform === "linux";
const hosting = split && app.commandLine.hasSwitch("klein-session-host");
const desktop = split && !hosting;
if (hosting) {
  const isolated = join(profile, "session-host");
  mkdirSync(isolated, { recursive: true, mode: 0o700 });
  app.setPath("userData", isolated);
  app.setPath("sessionData", isolated);
}
/** Klein's window is a program of its own (native-window.ts) rather than a page; Electron's stays the default until they match. */
const nativeIpc = !hosting && process.env["KLEIN_WINDOW"] === "hayai" ? new NativeIpc() : undefined;
const dialog = windowDialogs(electronDialog);
const handlers = new WorkspaceHandlers();
let workspace: WorkspaceLink | undefined;
let client: WorkspaceLink | undefined;
let focused = false;
let chromeState: ChromeState | undefined;
let rotating = false;
let transitioning = false;
let closeListener: (() => void) | undefined;

const primaryInstance = serving === undefined && app.requestSingleInstanceLock();
// `klein --computer-stop` is for a Klein that is running (it gets it as a
// second instance); with none running there is nothing to stop or start.
const stopOnly = primaryInstance && computerCommand(process.argv)?.command === "stop";
if ((!primaryInstance && serving === undefined) || stopOnly) app.quit();

// Privileged schemes must be registered before `ready`, all in one call.
protocol.registerSchemesAsPrivileged([
  ATTACHMENT_SCHEME_PRIVILEGES,
  VIZ_SCHEME_PRIVILEGES,
  MEDIA_SCHEME_PRIVILEGES,
]);

// Chromium only talks to Wayland input methods when asked to: without these,
// fcitx5 (and the compose sequences Omarchy routes through it) can't type into
// the window. Both are ignored under X11.
if (process.platform === "linux") {
  app.commandLine.appendSwitch("enable-wayland-ime");
  app.commandLine.appendSwitch("wayland-text-input-version", "3");
}

// Chromium only picks a keyring on desktops it recognises; anywhere else
// (Hyprland, Sway…) safeStorage falls back to storing tokens in plaintext.
// Ask for the Secret Service, as Omarchy does for Chromium itself; with no
// keyring running it still falls back the same way.
if (
  process.platform === "linux" &&
  !app.commandLine.hasSwitch("password-store") &&
  !/GNOME|KDE|XFCE|Unity|Deepin|Pantheon|UKUI|Cinnamon/i.test(process.env["XDG_CURRENT_DESKTOP"] ?? "")
) {
  app.commandLine.appendSwitch("password-store", "gnome-libsecret");
}

/**
 * Where bulky data lives. On Linux that's the XDG data dir rather than
 * ~/.config, which gets synced and backed up: worktrees are whole checkouts.
 * A run given its own --user-data-dir keeps everything in it. Chromium's
 * caches stay in userData: Electron has no --disk-cache-dir, and moving
 * sessionData would take localStorage (run-command history) into ~/.cache.
 */
const dataDir =
  process.platform === "linux" && !app.commandLine.hasSwitch("user-data-dir")
    ? join(process.env["XDG_DATA_HOME"] || join(app.getPath("home"), ".local", "share"), "Klein")
    : undefined;

/** New worktrees go here; existing ones stay where their chat recorded them. */
function worktreeRoot(): string {
  return join(dataDir ?? profile, "worktrees");
}

/**
 * Chat worktrees being cut and set up, before the chat is recorded: in use,
 * so a clean-up in the meantime doesn't take one from under its chat.
 */
const creatingWorktrees = new Set<string>();

// Started now so it runs while Electron starts up; anything that spawns
// agents or tools waits for it (see `app:bootstrap`). Warm launches hit the
// rc-mtime-validated cache in <1ms without spawning an interactive shell.
const loginEnv = primaryInstance && !desktop
  ? adoptLoginShellEnv({ cachePath: join(profile, "shell-env-cache.json") })
  : Promise.resolve();

/** Folders named on the command line before the workspace was loaded. */
const launchFolders = folderArgs(process.argv, process.cwd(), ARGV_APP_PATH);
/** klein:// links Klein was started with, or that came before the window could open them. */
const launchLinks = linksInArgv(process.argv);
/** Projects to open chats in once the window first asks for its bootstrap. */
let launchProjectIds: string[] = [];
let rendererBootstrapped = false;

interface RetryPrompt {
  input: UserInput;
  reasoningEffort?: ReasoningEffort | null;
  fastMode?: boolean;
  turnId?: string;
  /** The agent had begun to work on it. */
  begun?: boolean;
}

interface Live {
  session: AgentSession;
  chatId: string;
  connectionId: string;
  /** Working-tree snapshots, when the chat runs locally in a git repository. */
  checkpoints: Promise<Checkpoints | undefined>;
  /** Prompts sent but not started: recorded in the transcript once their turn begins. */
  pending: Map<string, TranscriptMessage>;
  /** Only unresolved requests that reached the window (after automatic decisions). */
  approvals: Map<string, AgentEvent>;
  /** Remote prompts currently uploading attachments before reaching the server. */
  preparing: Map<string, { done: Promise<void>; canceled: boolean }>;
  /** Queued prompts whose words are being changed in the window: they wait for that. */
  editing?: Set<string>;
  /** Snapshot taken as each turn started, numbered in the order the turns started. */
  before: Map<string, { seq: number; snapshot: Promise<string | undefined> }>;
  /** Turns started so far, numbering `before`. */
  turnCount: number;
  /** Turns started and not yet over. */
  turns: Set<string>;
  /** Provider jobs that can outlive their turn and would be stopped by a handoff. */
  background: Set<string>;
  /** The old agent may still emit events as it shuts down. */
  replaced?: boolean;
  /** Mark the next prompt for devices rebuilding history without the timeline. */
  handoffFrom?: ProviderId;
  /** What the provider said each turn changed, for chats without checkpoints. */
  reported: Map<string, { changes: FileChange[]; diff?: string }>;
  /** Serializes per-turn diff work so results arrive in turn order. */
  chain: Promise<void>;
  /** Whether the built-in klein-checklist MCP server is attached to this session. */
  checklistMcp: boolean;
  /** The agent has the klein-threads tools. */
  threadMcp: boolean;
  /** The MCP servers a local session was given. */
  mcpServers?: readonly McpServerConfig[];
  /** When the agent last did, or was asked, anything (see idle-agents.ts). */
  usedAt: number;
  /** It holds something that ends with its process, so it isn't ended for being idle. */
  holds?: boolean;
  /** The accounts changed since it started: it still runs on the ones from before. */
  oldAccounts?: boolean;
  /** Its last turn stopped because the account was used up. */
  outOfUsage?: boolean;
  /** The last prompt it got, to run again on another account. */
  lastPrompt?: RetryPrompt;
  /** Its own last turn was on the agent before this one: what Retry sends here. */
  retryPrompt?: RetryPrompt;
  /** Its mode and model where it changed them itself, which the chat doesn't keep. */
  reportedMode?: PermissionMode;
  reportedModel?: string;
}

interface Detached {
  chatId: string;
  connectionId: string;
  /** The last event the chat got: what follows it is still to come. */
  lastSeq?: number;
  /** Prompts sent there that hadn't started. */
  pending: Live["pending"];
}

const live = new Map<string, Live>();
/** What to send when Retry is pressed in a chat whose agent starts again on other accounts, by chat. */
const retryPrompts = new Map<string, RetryPrompt>();
/** Idle agents still on their way out, by chat: the next start of the chat waits for them. */
const ending = new Map<string, Promise<void>>();
/** Remote sessions whose mirror dropped with the connection; reattached when it returns. */
const detached = new Map<string, Detached>();
/** How soon a reattach that got no answer is tried again while connected. */
const REATTACH_RETRY_MS = 5_000;
/** Once quitting, sessions ending is expected and nothing is reported or reattached. */
let quitPhase: "running" | "cleaning" | "done" = "running";
/** The user agreed to stop running work, so closing and quitting go ahead. */
let stopConfirmed = false;
let askingToStop = false;
let store: WorkspaceStore;
let analytics: Analytics;
let waitingForOnboarding = true;
let timelines: TimelineStore;
let storage: StorageUpkeep | undefined;
let mcpProblems: McpProblems;
let autoPermission: AutoPermissionService;
/** What the user themselves said in each chat, which is what can allow a step without asking them again. */
const userWords = new UserWords((chatId) => store.chat(chatId));
let drafts: DraftStore;
let attachments: AttachmentStore;
let imports: ChatImports;
let avatars: Avatars;
let projectImages: ProjectImages;
const BRANCH_TTL_MS = 30_000;
/** PR lookups by folder and branch (`<dir>\0<branch>`); the branch itself is read fresh each time. */
const branchCache = new Map<string, { at: number; info: BranchInfo }>();

/** Klein just committed, pushed, opened a PR or merged here: the next badge lookup asks again. */
function forgetBranch(dir: string): void {
  for (const key of [...branchCache.keys()]) if (key.startsWith(`${dir}\0`)) branchCache.delete(key);
}
let backdrops: BackdropLibrary;
let connections: ConnectionRegistry;
let machines: Machines;
let sides: SideQuestions;
let mobile: MobileGateway;
let mobileSessions: DesktopSessions;
let updates: Updates;
let computer: KleinComputer;
/** This computer's screen for its owner's devices, once they turn that on. */
let remote: RemoteControls;
/** Paired computers' screens open in Klein's window. */
const remoteViewers = new RemoteViewers(() => remote, (event) => send("klein:remote", event), (frame) => send("klein:remote-frame", frame));
/** The klein-threads tools of the chats the user started. */
let threads: ThreadHost;
let visualizations: VizHost;
let replyMedia: ReplyMediaStore;
/** What chats on paired computers showed, fetched from them. */
let remoteMedia: RemoteMediaCache;
/** Klein Sites: publish_site, and the sites it published. */
let sites: SitesHost;
/** Klein Checklists: per-chat live checklists across every provider. */
let checklists: ChecklistHost;
/** Thread tools' requests waiting on the window, by id. */
const threadRequests = new Map<string, (reply: ThreadReply) => void>();
let omarchy: Omarchy | undefined;
let themes: ThemeLibrary;
let pets: PetLibrary;
/** The Omarchy theme's accent, which the live view draws the agent's cursor in. */
let computerAccent: string | undefined;
let window: KleinWindow | undefined;
const dictationAudio = new DictationAudio();
/** The side panel's Browser tabs (panel-browser.ts). */
const panelBrowsers = new PanelBrowsers((state) => send("klein:panel-browser", state));
/** The pages drawn for a native window. Not through `send`: their frames go at the window's pace. */
const surfaces = new NativeSurfaces(
  (channel, payload, sent) => window instanceof NativeWindow && window.send(channel, payload, sent),
  { appDir: here, scale: () => (window instanceof NativeWindow ? window.scale : 1) },
);
/** Shown notifications, kept alive so their click handlers survive garbage collection. */
const liveNotifications = new Set<Notification>();
/** Approval notifications by `approvalKey`, withdrawn once nothing waits on them. */
const approvalNotifications = new Map<string, { owner: string; source: object; close: () => void }>();
/** The island (main/island.ts), made the first time it is wanted. */
let island: Island | undefined;
let islandSeq = 0;
/** The island's toast id for each chat or approval it shows, so a newer one replaces it. */
const islandIds = new Map<string, string>();
/** What each island toast was about, for its buttons. */
const islandToasts = new Map<string, { key: string; request: NotifyRequest }>();

const handoff = new WindowHandoff((channel, payload) => {
  if (hosting) client?.send("event", { channel, payload });
  else deliver(channel, payload);
});

function send(channel: string, payload: unknown): void {
  if (quitPhase === "running") handoff.send(channel, payload);
}

/** The welcome's install and sign-in, which goes on if the welcome is closed meanwhile. */
const agentSetup = new AgentSetup({
  platform: process.platform,
  env: process.env,
  home: homedir(),
  detect: async () => {
    await ensureLoginShellEnv();
    core.clearProviderDetectionCache();
    return core.detectProviders();
  },
  emit: (state) => send("klein:agent-setup", state),
  antigravityStatus: async () => (await core.accountIdentity("antigravity", "default")).signedIn,
  ...(systemIo.windowsUserPath !== undefined ? { userPath: systemIo.windowsUserPath.get } : {}),
});

/** Sign-ins to further accounts of a provider, which go on if the page is closed meanwhile. */
const accountSignIns = new AccountSignIns({
  engine: core,
  platform: process.platform,
  home: homedir(),
  detect: async (provider) => {
    await ensureLoginShellEnv();
    core.clearProviderDetectionCache();
    return (await core.detectProviders([provider]))[0];
  },
  emit: (update) => send("klein:accounts", update),
});

function deliver(channel: string, payload: unknown): void {
  // Once quitting, the page may already be torn down under a window that isn't
  // destroyed yet, and status updates from shutdown have nowhere to go.
  if (quitPhase !== "running") return;
  if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send(channel, payload);
}

/** Frame-paced IPC batchers: coalesce per-token deltas so many concurrent agents can't flood IPC. */
const sessionEvents = createSessionEventBatcher((batch) => send("klein:events", batch));
/** Coalesces full workspace snapshots (`projects` + `chats`) on a frame window, skipping unchanged revisions. */
const workspaceBroadcast = createCoalescedBroadcaster(
  () => store?.workspaceRevision ?? 0,
  () => ({ projects: store.projects(), chats: store.chats(), removedProjects: store.removedProjects() }),
  (payload) => send("klein:workspace", payload),
);
function sendWorkspace(): void {
  workspaceBroadcast.schedule();
}

/** The saved settings, with Klein Computer's normalized (older files have none, or an older shape). */
function currentSettings(): Settings {
  const settings = store.settings();
  return { ...settings, computer: computerSettings(settings.computer) };
}

/** Drop `raw` and ensure the event is structured-clone safe without JSON round-tripping clean payloads. */
function serializableEvent(event: AgentEvent): AgentEvent {
  const { raw: _raw, ...rest } = event;
  // Streamed deltas only carry primitive fields once `raw` is stripped: avoid walking per token.
  if (event.type === "message.delta" || event.type === "reasoning.delta" || event.type === "tool.output") {
    return rest as AgentEvent;
  }
  try {
    return sanitizeForIpc(rest) as AgentEvent;
  } catch {
    return { ...rest, ...("result" in rest ? { result: undefined } : {}) } as AgentEvent;
  }
}

/** Where a chat's agent works: its worktree when it has one, else the project folder. */
function chatDir(chat: ChatRecord | undefined, project: Project): string {
  return chat?.execution?.cwd ?? chat?.worktree?.path ?? project.path;
}

const modelProbes = new Map<string, Promise<ProviderModels>>();
/** How long an agent gets to come up for a chat, and to answer a model probe. */
const START_TIMEOUT_MS = 45_000;
/** Codex's bundled computer-use plugin, as a config override path (see startSession). */
const CODEX_COMPUTER_PLUGIN = "plugins.unified-computer-use@openai-bundled.enabled";
const PROBE_TIMEOUT_MS = 30_000;

/** A folder the probe session may start in on that machine: the project when it lives there. */
async function probeDir(connection: Connection, project: Project | undefined): Promise<string> {
  const remoteId = connection.info.kind === "local" ? undefined : connection.info.id;
  if (project !== undefined && project.connectionId === remoteId) {
    // A local folder moved or deleted can't be started in; any folder will do to list models.
    if (remoteId !== undefined || (await tools.isDirectory(project.path))) return project.path;
  }
  if (remoteId === undefined) return app.getPath("home");
  const known = store.projects().find((entry) => entry.connectionId === remoteId);
  if (known !== undefined) return known.path;
  // Restricted servers start the listing at their projects, others at home.
  const top = await connection.listFolders();
  return top.path ?? top.entries[0]?.path ?? "/";
}

/**
 * Agents only report their models from a running session, so a new chat asks
 * a throwaway one: started read-only, never prompted, closed straight after.
 * Asks for the same agent while one is running share it; nothing is kept after.
 */
function probeModels(connectionId: string, provider: ProviderId, projectId: string): Promise<ProviderModels> {
  const key = `${connectionId}:${provider}`;
  const pending = modelProbes.get(key);
  if (pending !== undefined) return pending;
  // A hung agent mustn't hold the probe forever: every later draft would join it.
  const timedOut = `${PROVIDER_LABELS[provider]} didn't list its models within ${PROBE_TIMEOUT_MS / 1000} seconds.`;
  const probe = (async (): Promise<ProviderModels> => {
    const connection = connections.get(connectionId);
    const cwd = await probeDir(connection, store.project(projectId));
    // Read-only unless the server refuses it; the probe never runs a turn either way.
    const permissionMode = allowedMode(await connection.permissionModes(), "read-only");
    const session = await withDeadline(
      connection.createAgent({ provider, cwd, permissionMode }),
      PROBE_TIMEOUT_MS,
      timedOut,
      (late) => void late.close().catch(() => undefined),
    );
    try {
      return {
        models:
          session.capabilities.modelDiscovery !== "none"
            ? await withDeadline(session.listModels(), PROBE_TIMEOUT_MS, timedOut)
            : [],
        modelChangeSupported: session.capabilities.midSessionModelChange !== "none",
        effortSupported: session.capabilities.reasoningControls !== "none",
      };
    } finally {
      void session.close().catch(() => undefined);
    }
  })();
  modelProbes.set(key, probe);
  void probe
    .finally(() => {
      if (modelProbes.get(key) === probe) modelProbes.delete(key);
    })
    .catch(() => undefined);
  return probe;
}

/** Starts in flight, by chat: a second Resume while one runs joins it rather than starting another agent. */
const starting = new Map<string, Promise<StartSessionResult>>();

function startSession(
  request: StartSessionRequest,
  initialPrompt?: { payload: InitialPromptPayload; pendingMessage: TranscriptMessage },
): Promise<StartSessionResult> {
  const chatId = request.chatId;
  if (request.handoff !== undefined && (chatId === undefined || starting.has(chatId))) {
    return Promise.reject(new Error("This chat isn't ready for a context handoff."));
  }
  if (chatId === undefined) return startNewSession(request, initialPrompt);
  const pending = starting.get(chatId);
  if (pending !== undefined) return pending;
  const existingLive = [...live.values()].find((entry) => entry.chatId === chatId);
  const existingChat = store.chat(chatId);
  const existingProject = existingChat !== undefined ? store.chatProject(existingChat) : undefined;
  if (request.handoff === undefined && existingLive !== undefined && existingChat !== undefined && existingProject !== undefined) {
    existingLive.usedAt = Date.now();
    return startedSessionResult(existingLive, existingChat, existingProject, { timelineAs: request.timeline });
  }
  const before = ending.get(chatId);
  const opening = (before ? before.then(() => openSession(request, initialPrompt)) : openSession(request, initialPrompt))
    .finally(() => starting.delete(chatId));
  starting.set(chatId, opening);
  return opening;
}

/** Check again after startup. A phone or another thread can send while the new agent starts. */
function handoffSource(request: StartSessionRequest, chat: ChatRecord | undefined): Live {
  const source = request.handoff && live.get(request.handoff.sessionId);
  if (!source || !chat || source.chatId !== chat.id || chat.projectId !== request.projectId
    || chat.connectionId !== request.connectionId || chat.provider !== source.session.provider
    || !PROVIDER_IDS.includes(request.provider) || chat.provider === request.provider) {
    throw new Error("This chat or its agent changed. Pick the new agent again.");
  }
  const hosted = mobileSessions.get(chat.id);
  if ((hosted && !hosted.handoffReady)
    || source.turns.size || source.pending.size || source.preparing.size || source.approvals.size
    || source.background.size || busy(source.session) || restoring.has(chat.id)) {
    throw new Error("Wait for this chat to finish its work before switching agents.");
  }
  return source;
}

async function startNewSession(
  request: StartSessionRequest,
  initialPrompt?: { payload: InitialPromptPayload; pendingMessage: TranscriptMessage },
) {
  const placement = await machines.prepare(request, request.mode ?? store.settings().defaultMode);
  try {
    if (!placement?.isolated) return await openSession(request, initialPrompt);
    const { link, report, command } = placement.isolated;
    const result = await openSession({ ...request, connectionId: link.connectionId, worktree: false }, initialPrompt, link);
    machines.bind(link, result.chatId);
    return { ...result, setup: { ...report, ...await setUpWorktree(link, result.chatId, command) } };
  } finally { placement?.release(); }
}

/** The setup command of a worktree Klein keeps itself, here or on another computer. */
async function setUpWorktree(link: SyncedCheckout, chatId: string, command: string): Promise<Pick<WorktreeSetupReport, "command" | "runId" | "error">> {
  if (!command) return {};
  const project = store.project(link.projectId);
  if (link.connectionId === LOCAL_CONNECTION_ID && project) return startSetupCommand(project, link.workspace.cwd, command);
  try {
    return { command, runId: await machines.startSetup(link, chatId, command) };
  } catch (error) {
    return { command, error: error instanceof Error ? error.message : String(error) };
  }
}

/** What setting up a worktree did in chats that no window was there to show, until one opens them. */
const unseenSetups = new Map<string, { report: WorktreeSetupReport; end?: RunOutput }>();

function setupOutput(output: RunOutput): void {
  if (output.exitCode !== undefined) {
    for (const entry of unseenSetups.values()) if (entry.report.runId === output.runId) entry.end = output;
  }
  send("klein:run", output);
}

/** A chat the window opens, with what it hasn't been told about the chat's worktree yet. */
async function startForWindow(request: StartSessionRequest): Promise<StartSessionResult> {
  const result = await startSession(request);
  const unseen = unseenSetups.get(result.chatId);
  if (!unseen || result.setup) return result;
  unseenSetups.delete(result.chatId);
  if (unseen.end) send("klein:run", unseen.end);
  return { ...result, setup: unseen.report };
}

type OpenCheckout = Pick<SyncedCheckout, "id" | "workspace" | "identity">;

async function openSession(
  request: StartSessionRequest,
  initialPrompt?: { payload: InitialPromptPayload; pendingMessage: TranscriptMessage },
  checkout?: OpenCheckout,
): Promise<StartSessionResult> {
  const existing = request.chatId !== undefined ? store.chat(request.chatId) : undefined;
  if (request.chatId !== undefined && existing?.projectId !== request.projectId) {
    throw new Error("That chat no longer exists in this project.");
  }
  machines.assertChat(existing);
  const source = request.handoff ? handoffSource(request, existing) : undefined;
  const connectionId = existing?.connectionId ?? request.connectionId;
  const connection = connections.get(connectionId);
  const local = connection.info.kind === "local";
  let project: (Project & { scratchId?: string }) | undefined;
  const newId = existing?.id ?? randomUUID();
  if (request.projectId === NO_PROJECT) {
    if (!local || request.worktree) throw new Error("Choose a project to use a server or a worktree.");
    // A subthread works alongside its parent. Independent chats get their own directory.
    const parent = request.startedBy !== undefined ? store.chat(request.startedBy) : undefined;
    const shared = parent?.projectId === NO_PROJECT ? parent.scratchId ?? parent.id : undefined;
    project = store.scratchProject(existing?.scratchId ?? existing?.id ?? shared ?? newId);
    await mkdir(project.path, { recursive: true, mode: 0o700 });
  } else {
    project = existing ? store.chatProject(existing) : store.project(request.projectId);
    if (!project) throw new Error("That project no longer exists.");
    if (checkout) {
      const { connectionId: _host, additionalFolders: _folders, ...rest } = project;
      project = { ...rest, path: checkout.workspace.cwd, ...(!local && { connectionId }) };
    }
  }
  if (existing === undefined && project.connectionId !== (local ? undefined : connectionId)) {
    throw new Error(
      project.connectionId === undefined
        ? `${project.name} is a folder on this computer. Pick or browse to a folder on ${connection.info.label}.`
        : `${project.name} is a folder on another machine. Pick a folder on ${local ? "this computer" : connection.info.label}.`,
    );
  }

  // A new chat that wants isolation gets its own branch and worktree, named
  // after the chat so the two are easy to match up later.
  const canClaimWarm =
    existing === undefined &&
    project.id !== NO_PROJECT &&
    !checkout &&
    source === undefined &&
    local &&
    request.worktree !== true &&
    request.petStudio === undefined &&
    providerNeedsPreboundWarmMcp(request.provider);
  let warmSlot: WarmMcpSlot | undefined;
  if (canClaimWarm) {
    const settings = store.settings();
    const wanted = isPermissionMode(request.mode) ? request.mode : settings.defaultMode;
    const extraProjectFolders = await projectFolders(project, true);
    const userMcpServers = userMcpServersFor(request.provider, true, settings);
    warmSlot = warmMcpPool.claim({
      provider: request.provider,
      cwd: project.path,
      permissionMode: wanted,
      additionalDirectories: extraProjectFolders,
      userMcpServers,
      ...(request.model !== undefined ? { model: request.model } : {}),
    });
  }
  const chatId = warmSlot?.chatId ?? newId;
  let worktree = existing?.worktree;
  // Started in a folder that's gone, an agent fails as if it weren't installed ("spawn … ENOENT").
  if (local && worktree === undefined && !(await tools.isDirectory(project.path))) {
    if (warmSlot) revokeBuiltIns(warmSlot.builtIns);
    throw new Error(`The folder for ${project.name} is gone (${project.path}). Put it back, or remove the project.`);
  }
  let createdWorktree = false;
  let setup: { config: WorktreeSetup; report: WorktreeSetupReport } | undefined;
  /** The new worktree's folder from before it exists until its chat is recorded. */
  let creating: string | undefined;
  try {
    if (existing === undefined && request.worktree === true) {
      if (!local) throw new Error("Worktrees are only available for chats on this computer.");
      const short = chatId.slice(0, 8);
      creating = join(worktreeRoot(), `${slug(project.name)}-${short}`);
      creatingWorktrees.add(creating);
      const created = await gitOps.addWorktree(project.path, creating, `klein/${short}`);
      worktree = { path: created.path, branch: `klein/${short}`, base: created.base };
      createdWorktree = true;
      await markWorktreeOwner(created.path, profile).catch(() => undefined);
      // Before the agent starts, so its first turn already finds the env files.
      setup = await copyIntoWorktree(project, worktree.path);
    }
    const result = await startIn(request, project, existing, chatId, worktree, source, initialPrompt, warmSlot, checkout);
    if (setup === undefined || worktree === undefined) return result;
    // Reserve the runId synchronously so the renderer's `watchSetup(tabId, runId)`
    // attaches immediately, while `miseEnv` + command spawn run in the background
    // without blocking StartSessionResult or first-prompt dispatch.
    let setupRunId: string | undefined;
    if (setup.config.command) {
      const worktreePath = worktree.path;
      const command = setup.config.command;
      setupRunId = randomUUID();
      const reservedId = setupRunId;
      void (async () => {
        try {
          const env = await miseEnv(worktreePath);
          tools.runCommand(
            worktreePath,
            command,
            setupOutput,
            project.id,
            env,
            reservedId,
          );
          send("klein:run-started", reservedId);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          setupOutput({ runId: reservedId, chunk: `${message}\n`, exitCode: null, failed: true });
        }
      })();
    }
    const report: WorktreeSetupReport = {
      ...setup.report,
      ...(setup.config.command ? { command: setup.config.command } : {}),
      ...(setupRunId !== undefined ? { runId: setupRunId } : {}),
    };
    const said =
      report.copied.length > 0 ||
      (report.failed?.length ?? 0) > 0 ||
      report.command !== undefined ||
      report.untrusted !== undefined ||
      report.configError !== undefined;
    return said ? { ...result, setup: report } : result;
  } catch (error) {
    if (!existing && project.scratchId === chatId) await rmdir(project.path).catch(() => undefined);
    // Nothing records a worktree for a chat that never started; each retry
    // would leave another one (and its branch) behind.
    if (createdWorktree && worktree !== undefined) {
      await gitOps.removeWorktree(project.path, worktree.path, worktree.branch).catch(() => undefined);
    }
    throw error;
  } finally {
    // Its chat is recorded by now, or it was removed.
    if (creating !== undefined) creatingWorktrees.delete(creating);
  }
}

/**
 * The first half of setting up a new worktree: the ignored files its
 * project's setup names (its .env files, by default), copied in from the
 * project folder. A copy that fails is reported, never fatal.
 */
async function copyIntoWorktree(
  project: Project,
  dir: string,
): Promise<{ config: WorktreeSetup; report: WorktreeSetupReport }> {
  const info = await projectSetupInfo(project);
  const { setup: config, untrusted } = setupToRun(info);
  const { copied, failed } =
    config.copy.length > 0 ? await copyIgnored(project.path, dir, config.copy) : { copied: [], failed: [] };
  // A broken file is only worth saying when it would have been followed: this computer's own setup wins over it.
  const configError = info.custom === undefined ? info.repoError : undefined;
  return {
    config,
    report: {
      copied,
      ...(failed.length > 0 ? { failed } : {}),
      ...(untrusted !== undefined ? { untrusted } : {}),
      ...(configError !== undefined ? { configError } : {}),
    },
  };
}

/**
 * The second half: the project's setup command, started in the worktree as
 * if from its Run panel, so the panel shows its output and can stop it.
 */
async function startSetupCommand(
  project: Project,
  dir: string,
  command: string,
): Promise<Pick<WorktreeSetupReport, "command" | "runId" | "error">> {
  if (!command) return {};
  try {
    const runId = tools.runCommand(dir, command, setupOutput, project.id, await miseEnv(dir));
    send("klein:run-started", runId);
    return { command, runId };
  } catch (error) {
    return { command, error: error instanceof Error ? error.message : String(error) };
  }
}

function userMcpServersFor(provider: ProviderId, local: boolean, settings: Settings): McpServerConfig[] {
  const mcpCapable = local && (provider === "claude" || provider === "codex" || provider === "antigravity");
  if (!mcpCapable) return [];
  return mcpServersToStart(settings.mcpServers).filter(
    (server) =>
      server.name.trim() !== MCP_SERVER_NAME &&
      server.name.trim() !== THREADS_SERVER_NAME &&
      server.name.trim() !== VIZ_SERVER_NAME &&
      server.name.trim() !== SITES_SERVER_NAME &&
      server.name.trim() !== CHECKLIST_SERVER_NAME,
  );
}

async function attachBuiltInMcps(
  chatId: string,
  provider: ProviderId,
  targetDir: string,
  permissionMode: PermissionMode,
): Promise<BuiltInMcpSet> {
  const mcpCapable = provider === "claude" || provider === "codex" || provider === "antigravity";
  const threadCapable = mcpCapable || provider === "opencode" || provider === "pi";
  const [computerServer, threadServer, vizServer, sitesServer, checklistServer] = await Promise.all([
    threadCapable ? computer.attach(chatId, permissionMode).catch(() => undefined) : Promise.resolve(undefined),
    threadCapable ? threads.attach(chatId, permissionMode).catch(() => undefined) : Promise.resolve(undefined),
    mcpCapable ? visualizations.attach(chatId, targetDir).catch(() => undefined) : Promise.resolve(undefined),
    mcpCapable ? sites.attach(chatId, targetDir).catch(() => undefined) : Promise.resolve(undefined),
    threadCapable ? checklists.attach(chatId).catch(() => undefined) : Promise.resolve(undefined),
  ]);
  return {
    ...(computerServer ? { computerServer } : {}),
    ...(threadServer ? { threadServer } : {}),
    ...(vizServer ? { vizServer } : {}),
    ...(sitesServer ? { sitesServer } : {}),
    ...(checklistServer ? { checklistServer } : {}),
  };
}

function agentStartedBuiltIns(builtIns: BuiltInMcpSet, pid: number): void {
  if (builtIns.computerServer) computer.agentStarted(builtIns.computerServer.token, pid);
  if (builtIns.threadServer) threads.agentStarted(builtIns.threadServer.token, pid);
  if (builtIns.vizServer) visualizations.agentStarted(builtIns.vizServer.token, pid);
  if (builtIns.sitesServer) sites.agentStarted(builtIns.sitesServer.token, pid);
  if (builtIns.checklistServer) checklists.agentStarted(builtIns.checklistServer.token, pid);
}

function revokeBuiltIns(builtIns: BuiltInMcpSet): void {
  if (builtIns.computerServer) computer.revoke(builtIns.computerServer.token);
  if (builtIns.threadServer) threads.revoke(builtIns.threadServer.token);
  if (builtIns.vizServer) visualizations.revoke(builtIns.vizServer.token);
  if (builtIns.sitesServer) sites.revoke(builtIns.sitesServer.token);
  if (builtIns.checklistServer) checklists.revoke(builtIns.checklistServer.token);
}

const warmMcpPool = new WarmMcpPool({
  attachBuiltIns: (chatId, provider, cwd, permissionMode) =>
    attachBuiltInMcps(chatId, provider, cwd, permissionMode),
  agentStarted: agentStartedBuiltIns,
  revokeBuiltIns,
  warmCore: (opts) => connections.get(LOCAL_CONNECTION_ID).warmSession(opts),
});

async function warmLocalSession(params: {
  provider: ProviderId;
  cwd: string;
  project?: Project;
  mode?: PermissionMode;
  model?: string;
  reasoningEffort?: ReasoningEffort;
}): Promise<boolean> {
  const localConn = connections.get(LOCAL_CONNECTION_ID);
  if (!localConn.available) return false;
  await ensureLoginShellEnv();
  const settings = store.settings();
  const permissionMode = isPermissionMode(params.mode) ? params.mode : settings.defaultMode;
  if (providerNeedsPreboundWarmMcp(params.provider)) {
    const additionalDirectories = params.project ? await projectFolders(params.project, true) : [];
    const userMcpServers = userMcpServersFor(params.provider, true, settings);
    return warmMcpPool.warm({
      provider: params.provider,
      cwd: params.cwd,
      permissionMode,
      additionalDirectories,
      userMcpServers,
      ...(typeof params.model === "string" && params.model !== "" ? { model: params.model } : {}),
      ...(typeof params.reasoningEffort === "string" ? { reasoningEffort: params.reasoningEffort } : {}),
    });
  }
  return localConn.warmSession({
    provider: params.provider,
    cwd: params.cwd,
    permissionMode,
    ...(typeof params.model === "string" && params.model !== "" ? { model: params.model } : {}),
    ...(typeof params.reasoningEffort === "string" ? { reasoningEffort: params.reasoningEffort } : {}),
  });
}

async function startIn(
  request: StartSessionRequest,
  project: Project & { scratchId?: string },
  existing: ChatRecord | undefined,
  chatId: string,
  worktree: WorktreeInfo | undefined,
  source?: Live,
  initialPrompt?: { payload: InitialPromptPayload; pendingMessage: TranscriptMessage },
  warmSlot?: WarmMcpSlot,
  checkout?: OpenCheckout,
  relocation?: Relocation,
): Promise<StartSessionResult> {
  const provider = source ? request.provider : existing?.provider ?? request.provider;
  const sourceTurns = source?.turnCount;
  const sourceMode = existing?.mode;
  const connectionId = relocation ? request.connectionId : existing?.connectionId ?? request.connectionId;
  const connection = connections.get(connectionId);
  const local = connection.info.kind === "local";
  const settings = store.settings();
  const cwd = worktree?.path ?? project.path;
  if (worktree !== undefined && !(await tools.isDirectory(cwd))) {
    throw new Error(`This chat's worktree is gone (${cwd}).`);
  }
  // A chat woken while its old session still runs here: two agents on one
  // native session would interleave one transcript, so the old one is closed
  // (its process gone, not just asked) before the new one resumes. Dropped
  // from `live` first, so pump doesn't report it as lost.
  if (existing !== undefined && !source && !relocation) {
    const closing: Promise<void>[] = [];
    for (const [sessionId, entry] of live) {
      if (entry.chatId !== existing.id) continue;
      live.delete(sessionId);
      closing.push(entry.session.close().catch(() => undefined));
    }
    for (const [sessionId, entry] of detached) {
      if (entry.chatId === existing.id) detached.delete(sessionId);
    }
    await Promise.all(closing);
  }

  // No onPermissionRequest: requests stay pending on the session and surface as
  // permission.requested events, answered with session.respond() — the one flow
  // that works identically for local and remote sessions.
  // A local turn's "before" snapshot is taken before its prompt reaches the
  // agent, so not even its first edit can slip into it.
  let entry: Live | undefined;
  // A chat picks up as it was left: its model and permission mode, not the
  // defaults. A new chat starts in the mode its page had picked. A server that
  // limits modes gets the nearest one it allows (never more permissive, if it
  // can help it) rather than refusing to start.
  const wanted = isPermissionMode(request.mode) ? request.mode : (existing?.mode ?? settings.defaultMode);
  const permissionMode = allowedMode(await connection.permissionModes(), wanted);
  if (allowsMore(permissionMode, wanted)) {
    throw new Error(checkout || existing?.execution || request.execution || request.startedBy || request.spawnedFrom
      ? "The destination requires a higher permission mode. Choose another computer."
      // More access than the user chose is theirs to give, so nothing starts until they pick it.
      : `${connection.info.label} doesn’t allow ${modeLabel(wanted)}. Choose another permission by the message box to go on.`);
  }
  const mcpCapable = local && (provider === "claude" || provider === "codex" || provider === "antigravity");
  // Who started a new chat: as a subthread working for that chat, or as a
  // thread of its own. Either way it gets the thread tools, so threads can
  // talk to each other; the tools themselves keep subthreads from starting more.
  const startedBy =
    existing !== undefined
      ? existing.startedBy
      : typeof request.startedBy === "string" && store.chat(request.startedBy) !== undefined
        ? request.startedBy
        : undefined;
  const spawnedFrom =
    existing === undefined && startedBy === undefined && typeof request.spawnedFrom === "string" && store.chat(request.spawnedFrom) !== undefined
      ? request.spawnedFrom
      : undefined;
  // OpenCode and Pi take the thread tools too (core hands them MCP servers its
  // own way); Cursor's print mode can't, so a Cursor chat can be started but
  // not start threads.
  const threadCapable = mcpCapable || (local && (provider === "opencode" || provider === "pi"));
  // A chat hatching a pet writes it (and its drafts) into Klein's pets folder.
  const petStudio =
    !local
      ? undefined
      : existing !== undefined
        ? existing.petStudio
        : typeof request.petStudio === "string" && safeFileName(request.petStudio) && !request.petStudio.startsWith(".")
          ? request.petStudio
          : undefined;
  const targetDir = worktree?.path ?? project.path;
  // Reuse the pre-bound warm MCP slot when claimed (exact token URLs & dirs for
  // 100% warm-standby hit in `@klein-kit/core`), otherwise attach all built-in
  // loopback HTTP MCP servers and resolve project directories in parallel.
  let builtIns: BuiltInMcpSet;
  let mcpServers: McpServerConfig[];
  let additionalDirectories: string[];
  if (warmSlot !== undefined) {
    builtIns = warmSlot.builtIns;
    mcpServers = [...warmSlot.mcpServers];
    additionalDirectories = [...warmSlot.additionalDirectories];
  } else {
    const [attachedBuiltIns, extraProjectFolders, extraPetFolders] = await Promise.all([
      local
        ? attachBuiltInMcps(chatId, provider, targetDir, permissionMode)
        : Promise.resolve<BuiltInMcpSet>({}),
      projectFolders(project, local),
      petStudio !== undefined ? petStudioFolders(petStudio) : Promise.resolve([] as string[]),
    ]);
    builtIns = attachedBuiltIns;
    mcpServers = combineMcpServers(userMcpServersFor(provider, local, settings), builtIns);
    additionalDirectories = [...extraProjectFolders, ...extraPetFolders];
  }
  const { computerServer, threadServer, vizServer, sitesServer, checklistServer } = builtIns;
  // Codex's own computer-use plugin (turned on by the ChatGPT app in the
  // shared ~/.codex) would be picked over Klein's tools, and sees nothing on
  // Linux; its visualize plugin writes references only the ChatGPT app
  // draws. Both off for this session only.
  const codexConfig = {
    ...(local ? { "features.default_mode_request_user_input": true } : {}),
    ...(computerServer ? { [CODEX_COMPUTER_PLUGIN]: false } : {}),
    ...(vizServer ? { [CODEX_VISUALIZE_PLUGIN]: false } : {}),
  };
  const initialModel = source ? request.model : existing?.pickedModel ?? request.model;
  const account = !local || source ? undefined
    : existing?.account ?? (existing === undefined && typeof request.account === "string" ? request.account : undefined);
  const options = {
    cwd,
    ...(additionalDirectories.length > 0 ? { additionalDirectories } : {}),
    permissionMode,
    ...(initialModel !== undefined ? { model: initialModel } : {}),
    ...(account !== undefined ? { account } : {}),
    ...(mcpServers.length > 0 ? { mcpServers } : {}),
    ...(provider === "codex" && Object.keys(codexConfig).length > 0 ? { providerOptions: { config: codexConfig } } : {}),
    ...(local
      ? {
          beforeTurnTiming: "parallel" as const,
          beforeTurn: async (turnId: string) => void (entry ? await takeBefore(entry, turnId) : undefined),
        }
      : {}),
    ...(!local && initialPrompt !== undefined ? { initialPrompt: initialPrompt.payload } : {}),
    // On a Mac, only this agent's process (and what it runs) may use its Klein Computer and thread tokens.
    ...(computerServer || threadServer || vizServer || sitesServer || checklistServer
      ? {
          onSpawn: (pid: number) => {
            if (computerServer) computer.agentStarted(computerServer.token, pid);
            if (threadServer) threads.agentStarted(threadServer.token, pid);
            if (vizServer) visualizations.agentStarted(vizServer.token, pid);
            if (sitesServer) sites.agentStarted(sitesServer.token, pid);
            if (checklistServer) checklists.agentStarted(checklistServer.token, pid);
          },
        }
      : {}),
  };
  const label = PROVIDER_LABELS[provider];
  // A remote chat whose session is still hosted (this app quit while it
  // ran) is attached to; resuming would start a second agent on it. What it
  // did meanwhile is replayed from where the saved timeline ends.
  if (checkout) machines.assertIdentity(connectionId, checkout.identity);
  else machines.assertChat(existing);
  const hosted = !source && !relocation && !local && existing?.hostedSessionId !== undefined
    ? await connection
        .attach(existing.hostedSessionId, existing.hostedLastSeq, {
          permissionMode,
          cursorOnly: existing.hostedLastSeq !== undefined,
        })
        .catch((error: unknown) => {
          // It may still run there: resuming it would skip what it did meanwhile.
          if (sessionUnreached(error)) throw error;
          return undefined;
        })
    : undefined;
  const resumed = !source && !relocation && hosted === undefined && existing?.nativeSessionId !== undefined;
  let session: AgentSession | undefined;
  let context = "";
  try {
    if (checkout) machines.assertIdentity(connectionId, checkout.identity);
    else machines.assertChat(existing);
    session = hosted ?? await withDeadline(
      resumed && existing?.nativeSessionId !== undefined
        ? connection.resumeSession({ provider, sessionId: existing.nativeSessionId, ...options })
        : connection.createAgent({ provider, ...options }),
      START_TIMEOUT_MS,
      `${label} didn't start within ${START_TIMEOUT_MS / 1000} seconds. Try again, or check that it runs in a terminal.`,
      (late) => void late.close().catch(() => undefined),
    );
    relocation?.check();
    if (source) {
      // The previous turn's checkpoint must finish before the new agent can edit.
      const [timeline] = await Promise.all([timelines.read(chatId, existing?.transcript), source.chain]);
      const current = store.chat(chatId);
      if (!current || handoffSource(request, current) !== source || source.turnCount !== sourceTurns || current.mode !== sourceMode) {
        throw new Error("This chat changed during the handoff. Try sending again.");
      }
      if (request.handoff?.hasAttachments && !acceptsAttachments(session)) {
        throw new Error(`${label} does not accept attachments. Remove them or pick another agent.`);
      }
      context = providerHandoffText(current.transcript, timeline?.items);
    }
  } catch (error) {
    if (local && !session) analytics.sessionFailed(provider);
    if (session) void session.close().catch(() => undefined);
    if (computerServer) computer.revoke(computerServer.token);
    if (threadServer) threads.revoke(threadServer.token);
    if (vizServer) visualizations.revoke(vizServer.token);
    if (sitesServer) sites.revoke(sitesServer.token);
    if (checklistServer) checklists.revoke(checklistServer.token);
    // The agent cleaned the session up: the next start begins a new one, told what was said.
    if (!relocation && !source && existing !== undefined && sessionGone(error instanceof Error ? error.message : String(error))) {
      forgetSession(existing);
      throw new Error(`${label} no longer has this session. Try again to go on in a new one, with the conversation so far.`);
    }
    throw error;
  }
  if (computerServer) computer.bindSession(session.id, chatId, computerServer.token);
  if (threadServer) threads.bindSession(session.id, threadServer.token);
  if (vizServer) visualizations.bindSession(session.id, vizServer.token);
  if (sitesServer) sites.bindSession(session.id, sitesServer.token);
  if (checklistServer) checklists.bindSession(session.id, checklistServer.token);
  // An attached session, or one a server's resume handed back because it was
  // still running, keeps the mode it had; the chat shows the one asked for.
  const changedOnServer = hosted !== undefined && existing !== undefined && hosted.provider !== existing.provider;
  if (changedOnServer) {
    followHostedAgent(existing, hosted);
  } else if (!local && (hosted !== undefined || resumed)) {
    const currentMode = (session as AgentSession & { permissionMode?: PermissionMode }).permissionMode;
    if (currentMode !== permissionMode) {
      await session.setPermissionMode(permissionMode).catch(() => undefined);
    }
  }

  // Commit only once the replacement is ready. closeSession releases the old
  // live binding synchronously and honors shared hosted sessions' detach policy.
  if (source) {
    source.replaced = true;
    void closeSession(source.session.id);
  }
  const chat = relocation?.commit() ??
    (source ? store.handoffChat(chatId, provider, context, initialModel) : existing)
    ?? store.createChat({
      id: chatId,
      projectId: project.id,
      ...(project.scratchId !== undefined ? { scratchId: project.scratchId } : {}),
      connectionId,
      provider,
      ...(worktree !== undefined ? { worktree } : {}),
      ...(startedBy !== undefined ? { startedBy } : {}),
      ...(spawnedFrom !== undefined ? { spawnedFrom } : {}),
      ...(petStudio !== undefined ? { petStudio } : {}),
    });
  // Kept with the chat from the start, not only once changed: the thread
  // tools compare modes before one chat's agent messages another.
  if (!changedOnServer && chat.mode !== permissionMode) store.updateChat(chat.id, { mode: permissionMode });
  if (checkout) store.updateChat(chat.id, { execution: { id: checkout.id, cwd } });
  if (existing === undefined && initialModel !== undefined) store.updateChat(chat.id, { pickedModel: initialModel });
  if (existing === undefined && account !== undefined) store.updateChat(chat.id, { account });
  store.touchProject(project.id);
  if (!local && chat.hostedSessionId !== session.id) {
    // A new hosted session: nothing it does from here on is in the saved
    // timeline yet, so that's where a relaunch replays from.
    const lastSeq = (session as AgentSession & { lastSeq?: number }).lastSeq;
    store.clearHostedSession(chat.id);
    store.updateChat(chat.id, {
      hostedSessionId: session.id,
      ...(lastSeq !== undefined ? { hostedLastSeq: lastSeq } : {}),
    });
  }
  detached.delete(session.id);
  const pending = new Map<string, TranscriptMessage>();
  if (!local && hosted === undefined && initialPrompt !== undefined) {
    pending.set(initialPrompt.payload.turnId, initialPrompt.pendingMessage);
  }
  entry = {
    session,
    chatId: chat.id,
    connectionId,
    checkpoints:
      local && settings.checkpoints
        ? Checkpoints.open(cwd, chat.id).catch(() => undefined)
        : Promise.resolve(undefined),
    pending,
    approvals: new Map(),
    preparing: new Map(),
    before: new Map(),
    turns: new Set(),
    background: new Set(),
    ...(source && context ? { handoffFrom: source.session.provider } : {}),
    turnCount: 0,
    reported: new Map(),
    chain: Promise.resolve(),
    checklistMcp: checklistServer !== undefined,
    threadMcp: threadServer !== undefined,
    ...(local ? { mcpServers } : {}),
    usedAt: Date.now(),
  };
  const retryPrompt = retryPrompts.get(chat.id);
  if (retryPrompt !== undefined) entry.retryPrompt = retryPrompt;
  retryPrompts.delete(chat.id);
  live.set(session.id, entry);
  if (local) mobileSessions.bind(chat, session);
  pump(entry, resumed || hosted !== undefined);
  if (source) {
    analytics.feature("handoff");
    sendWorkspace();
  }

  return startedSessionResult(entry, chat, project, {
    keepTimeline: source !== undefined,
    timelineAs: request.timeline,
    isNew: existing === undefined,
    missedOutput: hosted !== undefined && missedOutput(hosted, existing?.transcript ?? [], existing?.hostedLastSeq),
  });
}

/**
 * Recover missing Codex messages and Antigravity visualization results
 * on read. The renderer persists the repairs with its next save.
 */
async function readTimeline(chat: ChatRecord): Promise<SavedTimeline | undefined> {
  const saved = await timelines.read(chat.id, chat.transcript);
  if (!saved) return undefined;
  const timeline = await recoverCodexMessages(chat, saved);
  await visualizations.recover(chat.id, timeline.items).catch(() => false);
  return timeline;
}

/** `readTimeline` for a window, long texts cut. Repairs are saved: the window only saves what it changes. */
async function readLightTimeline(chat: ChatRecord): Promise<LightTimeline | undefined> {
  const saved = await timelines.readLight(chat.id, chat.transcript);
  if (!saved) return undefined;
  const timeline = await recoverCodexMessages(chat, saved);
  const recovered = await visualizations.recover(chat.id, timeline.items).catch(() => false);
  if (timeline === saved && !recovered) return saved;
  await timelines.repair(chat.id, saved, timeline);
  return timelines.readLight(chat.id, chat.transcript);
}

async function startedSessionResult(
  entry: Live,
  chat: ChatRecord,
  project: Project,
  { keepTimeline, isNew, missedOutput, timelineAs }: { keepTimeline?: boolean; isNew?: boolean; missedOutput?: boolean; timelineAs?: StartSessionRequest["timeline"] } = {},
): Promise<StartSessionResult> {
  const { session, connectionId } = entry;
  const local = connections.get(connectionId).info.kind === "local";
  const worktree = chat.worktree;
  const permissionMode = chat.mode ?? store.settings().defaultMode;
  // On handoff the window keeps its untrimmed timeline; a brand-new chat has
  // nothing on disk yet, so skip 3 failed timeline syscalls on the TTFT path.
  // Replay can reach pump while the timeline is loading. The start result
  // must describe the conversation before those buffered events.
  const transcript = chat.transcript.map((message) => attachments.withPreviewUrls(message));
  const timelineRead = !keepTimeline && !isNew && timelineAs === "read" && local;
  const timeline: SavedTimeline & Partial<LightTimeline> | undefined = keepTimeline || isNew || timelineRead ? undefined
    : await (timelineAs !== undefined ? readLightTimeline(chat) : readTimeline(chat));
  return {
    sessionId: session.id,
    chatId: chat.id,
    connectionId,
    projectId: project.id,
    provider: chat.provider,
    cwd: chatDir(chat, project),
    ...(chat.execution && { execution: chat.execution }),
    title: chat.title,
    transcript,
    ...(timeline !== undefined ? { timeline: timeline.items } : {}),
    ...(timeline?.rows !== undefined ? { timelineRows: timeline.rows, timelineSaves: timeline.saves } : {}),
    ...(timelineRead ? { timelineRead } : {}),
    ...(timeline !== undefined && timeline.userOffset > 0 ? { timelineOffset: timeline.userOffset } : {}),
    ...(chat.model !== undefined ? { model: chat.model } : {}),
    ...(local && session.account !== undefined ? { account: session.account } : {}),
    modelChangeSupported: session.capabilities.midSessionModelChange !== "none",
    modelDiscoverySupported: session.capabilities.modelDiscovery !== "none",
    attachmentsSupported: acceptsAttachments(session),
    effortSupported: session.capabilities.reasoningControls !== "none",
    steering: session.capabilities.steering === "native" ? "native" : "emulated",
    joinsTurns: session.capabilities.steering === "native"
      && (local || (session as AgentSession & { joinsTurns?: boolean }).joinsTurns === true),
    local,
    ...(worktree !== undefined ? { worktree } : {}),
    running: working(entry),
    ...(entry.approvals.size ? { pendingApprovals: [...entry.approvals.values()] } : {}),
    ...(entry.pending.size ? { queued: inQueueOrder(entry).map(([turnId, message, held]) => ({
      turnId, text: message.text, attachments: message.attachments ?? [],
      ...(held ? { held } : {}),
      ...(message.references ? { references: message.references } : {}),
      ...(message.from ? { from: message.from } : {}),
    })) } : {}),
    ...(missedOutput
      ? { missedOutput: true }
      : {}),
    mode: permissionMode,
    effort: chat.effort !== undefined ? chat.effort : store.settings().defaultEffort,
    ...(chat.fastMode !== undefined ? { fastMode: chat.fastMode } : {}),
  };
}

/**
 * The agent no longer has this chat's session, so resuming it can't work:
 * the next start begins a new one, and its first prompt carries the
 * conversation so far, the way a fork's does.
 */
function forgetSession(chat: ChatRecord): void {
  store.forgetNativeSession(chat.id, chat.transcript.length > 0 ? handoffText(chat.transcript) : undefined);
}

/** Mid-turn as last seen: a remote session picked up while its agent works. */
function busy(session: AgentSession): boolean {
  const remote = session as AgentSession & { activeTurnId?: string };
  return remote.activeTurnId !== undefined || session.queuedTurns.length > 0;
}

/** Prompts that haven't started, in the order they will, and whether a Stop left them waiting. */
function inQueueOrder({ session, pending }: Live): [turnId: string, message: TranscriptMessage, held: boolean][] {
  const queue = new Map(session.queuedTurns.map(({ turnId, held }, index) => [turnId, { index, held: held === true }]));
  return [...pending]
    .map(([turnId, message]): [string, TranscriptMessage, boolean] => [turnId, message, queue.get(turnId)?.held === true])
    .sort(([a], [b]) => (queue.get(a)?.index ?? queue.size) - (queue.get(b)?.index ?? queue.size));
}

/** Whether its agent is at work or about to be. Prompts a Stop left waiting need the user, not time. */
function working(entry: Live): boolean {
  const { activeTurnId, queuedTurns } = entry.session as AgentSession & { activeTurnId?: string };
  return entry.turns.size > 0 || activeTurnId !== undefined || queuedTurns.some((turn) => !turn.held)
    || inQueueOrder(entry).some(([, , held]) => !held);
}

function slug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 32) || "project";
}

/**
 * Chats in the project folder share its checkout, so the branch (and its PR)
 * is only a chat's own if it worked there: note the branch each turn starts
 * and ends on. A worktree chat has its own branch already.
 */
function noteBranch(chatId: string): void {
  const chat = store.chat(chatId);
  if (chat === undefined || chat.worktree !== undefined) return;
  void dirFor({ projectId: chat.projectId, chatId })
    .then((dir) => gitOps.currentBranch(dir))
    .then(
      (branch) => {
        if (branch === undefined || store.chat(chatId)?.branch === branch) return;
        store.updateChat(chatId, { branch });
        sendWorkspace();
      },
      () => undefined,
    );
}

/** Servers whose link is up, so a reconnect is told from a status line changing. */
const connectedServers = new Set<string>();

/**
 * Look up which git repository each of a machine's projects is in, so a
 * folder cloned on this computer and on a server shows as one project. An
 * unreachable or older server leaves what was recorded last time.
 */
async function refreshRepos(connectionId: string): Promise<void> {
  const machine = connectionId === LOCAL_CONNECTION_ID ? undefined : connectionId;
  const projects = store.projects().filter((project) => project.connectionId === machine);
  if (projects.length === 0) return;
  const repos = await connections
    .get(connectionId)
    .repos(projects.map((project) => project.path))
    .catch(() => undefined);
  if (repos === undefined) return;
  const found = new Map(projects.map((project, index) => [project.id, repos[index] ?? null]));
  if (store.setProjectRepos(found)) sendWorkspace();
}

/** A project just added, with its repository recorded before the window sees it. */
async function withRepo(project: Project): Promise<Project> {
  const [repo] =
    (await connections
      .get(project.connectionId ?? LOCAL_CONNECTION_ID)
      .repos([project.path])
      .catch(() => undefined)) ?? [];
  if (repo !== undefined) store.setProjectRepos(new Map([[project.id, repo]]));
  return store.project(project.id) ?? project;
}

/**
 * The same repository as `projectId`'s folder, in a folder of the same name
 * on `connectionId`, for a new chat moved there. A project already open there
 * is the window's to find; this looks among the folders the server offers and
 * the top of its folders (home, or its projects), and adds the one it finds.
 */
async function counterpart(projectId: string, connectionId: string): Promise<Project | null> {
  const source = store.project(projectId);
  if (source?.repo === undefined || connectionId === LOCAL_CONNECTION_ID) return null;
  const connection = connections.get(connectionId);
  const name = folderName(source.path);
  const [offered, top] = await Promise.all([
    connection.listProjects().catch(() => []),
    connection.listFolders().then((listing) => listing.entries, () => []),
  ]);
  const paths = [...new Set([...offered, ...top].filter((folder) => folderName(folder.path) === name).map((folder) => folder.path))];
  const repos = (await connection.repos(paths).catch(() => undefined)) ?? [];
  const index = repos.findIndex((repo) => repo !== null && sameRepo(repo, source.repo!));
  const path = index < 0 ? undefined : paths[index];
  if (path === undefined) return null;
  const project = store.ensureProject(path, connectionId);
  store.setProjectRepos(new Map([[project.id, repos[index]!]]));
  return store.project(project.id) ?? project;
}

/** A phone can switch a hosted agent while this computer is disconnected.
 * Keep the host id, subscription cursor and ownership of the shared thread. */
function followHostedAgent(chat: ChatRecord, session: AgentSession & { model?: string | undefined; permissionMode?: PermissionMode | undefined }): void {
  store.handoffChat(chat.id, session.provider, "", undefined, true);
  store.updateChat(chat.id, {
    ...(session.nativeSessionId !== undefined ? { nativeSessionId: session.nativeSessionId } : {}),
    ...(session.model !== undefined ? { model: session.model } : {}),
    ...(session.permissionMode !== undefined ? { mode: session.permissionMode } : {}),
    effort: null,
  });
  sendWorkspace();
}

async function followHostedSwitch(entry: Live): Promise<void> {
  const chat = store.chat(entry.chatId);
  if (!chat || chat.provider === entry.session.provider) return;
  const project = store.chatProject(chat);
  if (!project) return;
  entry.handoffFrom = chat.provider;
  followHostedAgent(chat, entry.session);
  const result = await startedSessionResult(entry, chat, project, { keepTimeline: true });
  sessionEvents.flush();
  send("klein:chat-changed", {
    chatId: chat.id,
    handoff: { previousSessionId: entry.session.id, result: { ...result, transcript: [] } },
  });
}

/** Forward every event to the renderer, persisting what history needs. */
function pump(owner: Live, resumed = true): void {
  const { session, chatId } = owner;
  // A remote mirror can replay historical turns, including turns owned by another machine.
  const measure = owner.connectionId === LOCAL_CONNECTION_ID ? analytics.session(session.provider, resumed) : undefined;
  const chat = store.chat(chatId);
  const project = chat && store.chatProject(chat);
  // Only this computer's own chats name files that are on it.
  const cwd = chat && project && owner.connectionId === LOCAL_CONNECTION_ID ? chatDir(chat, project) : undefined;
  void (async () => {
    let ended = false;
    try {
      for await (const event of replyMedia.follow(session, chatId, cwd)) {
        if (owner.replaced) break;
        measure?.(event);
        if (!mcpProblems.tells(event, owner.mcpServers)) continue;
        if (event.type === "notice" && event.handoff && owner.connectionId !== LOCAL_CONNECTION_ID) {
          // Historical notices in the replay don't change the current agent.
          if (event.handoff.to === session.provider) await followHostedSwitch(owner);
          continue;
        }
        if (event.type === "subagent.started" && event.subagent.background) owner.background.add(event.subagent.id);
        // A swarm that rested was woken, or an agent that reported back was sent a follow-up.
        if (event.type === "subagent.updated" && event.state === "running" && event.subagent.background) owner.background.add(event.subagent.id);
        if (event.type === "subagent.completed") owner.background.delete(event.subagent.id);
        if (countsAsUse(event)) owner.usedAt = Date.now();
        if ((event.type === "tool.started" || event.type === "message.delta") && event.turnId !== undefined
          && owner.lastPrompt?.turnId === event.turnId) owner.lastPrompt.begun = true;
        if (holdsSomething(event)) owner.holds = true;
        if ((event.type === "session.started" || event.type === "mode.changed") && event.mode !== undefined) owner.reportedMode = event.mode;
        if (event.type === "model.changed") owner.reportedModel = event.model;
        if (event.type === "session.ended") {
          ended = true;
          store.clearHostedSession(chatId);
        }
        if (event.type === "session.started" && event.nativeSessionId !== undefined) {
          store.updateChat(chatId, { nativeSessionId: event.nativeSessionId });
        }
        if (
          (event.type === "session.started" || event.type === "model.changed") &&
          event.model !== undefined
        ) {
          store.updateChat(chatId, { model: event.model });
        }
        // The mode as the agent reports it: Claude Code also enters plan mode by itself.
        if ((event.type === "session.started" || event.type === "mode.changed") && event.mode !== undefined) {
          computer.setMode(session.id, event.mode);
          threads.setMode(session.id, event.mode);
        }
        // Claude Code says so only once it is running, so its tab offers the new session.
        if (event.type === "session.error" && sessionGone(event.error.message)) {
          const chat = store.chat(chatId);
          if (chat !== undefined) forgetSession(chat);
        }
        if (event.type === "permission.requested" && allowedInProject(chatId, event.request)) {
          try {
            await session.respond(event.request.id, { behavior: "allow", scope: "once" });
            continue;
          } catch {
            // Fall back to showing the approval card to the user.
          }
        }
        if (event.type === "permission.requested" && autoPermission !== undefined) {
          const chat = store.chat(chatId);
          if (chat?.mode !== "read-only") {
            const project = chat !== undefined ? store.chatProject(chat) : undefined;
            const cwd = chat?.worktree?.path ?? project?.path ?? process.cwd();
            const decision = await autoPermission
              .evaluate(event.request, {
                threadId: chatId,
                cwd,
                userMessages: userWords.in(chatId),
                networkAllowed: true,
                computerAllowed: currentSettings().computer.enabled,
                implied: chat?.mode === "accept-edits",
              })
              .catch(() => ({ response: undefined }));
            if (decision.response !== undefined) {
              try {
                await session.respond(event.request.id, decision.response);
                continue;
              } catch {
                // Fall back to showing the approval card to the user.
              }
            }
          }
        }
        const remoteSession = session as AgentSession & { inputFor?: (turnId: string) => UserInput | undefined };
        const ownedInput = event.turnId !== undefined ? live.get(session.id)?.pending.get(event.turnId) : undefined;
        let wireMessage: TranscriptMessage | undefined;
        if (
          ownedInput === undefined &&
          event.turnId !== undefined &&
          (event.type === "turn.started" || event.type === "turn.steered")
        ) {
          const text = inputText(remoteSession.inputFor?.(event.turnId));
          if (text !== "") wireMessage = { role: "user", text };
        }
        const pendingInput = ownedInput ?? wireMessage;
        if (event.type === "turn.started" && pendingInput && owner.handoffFrom) {
          pendingInput.handoff = { from: owner.handoffFrom, to: session.provider };
          delete owner.handoffFrom;
        }
        const wireEvent = serializableEvent(event);
        mobileSessions.receive(chatId, session, wireEvent,
          pendingInput !== undefined ? transcriptInput(pendingInput) : undefined);
        trackTurn(session.id, chatId, event, wireMessage);
        if (event.type === "turn.started" || event.type === "turn.completed" || event.type === "turn.failed") {
          noteBranch(chatId);
        }
        if (event.type === "turn.started") computer.turnStarted(chatId);
        if (event.type === "turn.completed" || event.type === "turn.failed") computer.turnEnded(chatId);
        const approvals = live.get(session.id)?.approvals;
        if (event.type === "permission.requested") approvals?.set(event.request.id, wireEvent);
        if (event.type === "permission.resolved") {
          if (event.behavior === "allow" && event.answers) userWords.answered(chatId, event.answers);
          approvals?.delete(event.requestId);
          withdrawApprovals(session.id, event.requestId);
        }
        // A stopped turn or ended session leaves its approvals unanswered, with no event for them.
        if (
          event.type === "turn.completed" ||
          event.type === "session.ended" ||
          (event.type === "turn.failed" && event.error.code !== "QUEUE_CANCELED")
        ) {
          approvals?.clear();
          withdrawApprovals(session.id);
        }
        if (event.type === "checklist.updated" && event.subagentId === undefined) {
          checklists.applyNativeUpdate(chatId, event.items);
        }
        if (event.type === "message.completed" && event.subagentId === undefined) {
          checklists.applyAssistantText(chatId, event.text);
        }
        if (event.type === "turn.completed") {
          checklists.applyAssistantText(chatId, event.result.text);
          store.appendMessage(chatId, {
            role: "assistant", text: event.result.text, turnId: event.result.turnId,
            ...(event.result.media ? { media: event.result.media } : {}),
          });
        }
        // After the transcript has the reply: a thread waiting on this one reads it.
        threads.event(chatId, event);
        // A subthread's result goes to the chat that started it, which comes back once it has read that.
        if (event.type === "permission.requested"
          || (event.type === "session.ended" && working(owner))
          || ((event.type === "turn.completed" || (event.type === "turn.failed" && event.error.code !== "QUEUE_CANCELED"))
            && !working(owner) && store.chat(chatId)?.startedBy === undefined)) bringBack(chatId);
        if (event.type === "message.delta" || event.type === "reasoning.delta" || event.type === "turn.completed") {
          flushPendingTitle(chatId);
        }
        const asyncQuestion = owner.connectionId === LOCAL_CONNECTION_ID ? codexQuestions(event) : undefined;
        sessionEvents.push({ sessionId: session.id, event: asyncQuestion ? { ...wireEvent, asyncQuestion } : wireEvent,
          ...(pendingInput !== undefined ? { input: pendingInput } : {}) });
        // Avoid broadcasting full `projects + chats` snapshot on `turn.started`
        // (renderer already updated the tab optimistically; full broadcast would
        // cause an App-wide re-render right during the pre-first-token window).
        if (event.type === "turn.completed" || event.type === "turn.failed") {
          sendWorkspace();
          const checkout = store.chat(chatId)?.execution;
          if (checkout && event.type === "turn.completed" && !working(owner)) void machines.checkpoint(checkout.id);
          if (machines.state.data.pending.length) setImmediate(checkPendingTransfers);
          owner.outOfUsage = event.type === "turn.failed"
            ? isAccountLimit(event.error.code, event.error.message)
            : event.result.stopReason === "limit" && isAccountLimit(undefined, event.result.stopDetail ?? "");
          // Which of its accounts are used up is known better now.
          if (owner.outOfUsage) tellAccounts();
          if (owner.oldAccounts === true) setImmediate(() => void renewAgent(owner));
        }
      }
    } catch (error) {
      sessionEvents.push({
        sessionId: session.id,
        event: {
          type: "session.error",
          provider: session.provider,
          sessionId: session.id,
          timestamp: Date.now(),
          error: { message: error instanceof Error ? error.message : String(error) },
        },
      });
    } finally {
      if (!ended) mobileSessions.receive(chatId, session, {
        type: "session.ended", provider: session.provider, sessionId: session.id,
        timestamp: Date.now(), reason: "closed", raw: undefined,
      });
      // Its klein-computer server (if any) went with it.
      void computer.detach(session.id).catch(() => undefined);
      if (!owner.replaced) autoPermission?.resetThread(chatId);
      withdrawApprovals(session.id);
      const entry = live.get(session.id);
      // Not ours any more: closed on purpose, or already replaced by a reattach.
      if (entry?.session === session) {
        live.delete(session.id);
        // No reason: a stream that just stops has none, and a thrown error is already in the transcript.
        if (!ended && quitPhase === "running") sessionLost(session.id, entry, "");
      }
      threads.detach(session.id);
      visualizations.detach(session.id);
      sites.detach(session.id);
      checklists.detach(session.id);
      // A thread reporting back to another stops with its session.
      if (!live.has(session.id) && ![...live.values()].some((other) => other.chatId === chatId)) threads.chatClosed(chatId);
    }
  })();
}

/** Deferred title-generation triggers so title CLI spawns never compete with turn-1 TTFT. */
const pendingTitles = new Map<string, { message: TranscriptMessage; timer: ReturnType<typeof setTimeout> }>();

function scheduleTitle(chatId: string, message: TranscriptMessage): void {
  const settings = store.settings();
  if (!settings.generatedTitles || !message.text.trim()) return;
  if (pendingTitles.has(chatId)) return;
  const timer = setTimeout(() => flushPendingTitle(chatId), 2_000);
  timer.unref?.();
  pendingTitles.set(chatId, { message, timer });
}

function flushPendingTitle(chatId: string): void {
  const queued = pendingTitles.get(chatId);
  if (queued === undefined) return;
  pendingTitles.delete(chatId);
  clearTimeout(queued.timer);
  nameChat(chatId, queued.message);
}

/**
 * A new chat starts with its first message as its title; the text model
 * names it properly while the agent works. A rename in the meantime wins.
 */
function nameChat(chatId: string, message: TranscriptMessage): void {
  const settings = store.settings();
  if (!settings.generatedTitles || !message.text.trim()) return;
  if (!analytics.allows("klein-generated-titles")) return;
  analytics.feature("generated_title");
  const before = store.chat(chatId)?.title;
  void generateTitle(connections.get(LOCAL_CONNECTION_ID), { provider: settings.textProvider, model: settings.textModel }, message.text).then(
    (title) => {
      const chat = store.chat(chatId);
      if (chat === undefined || chat.title !== before || title === before) return;
      store.updateChat(chatId, { title });
      send("klein:chat-title", { chatId, title });
    },
    // The first message stays the title.
    () => undefined,
  );
}

/**
 * Per-turn bookkeeping: the prompt enters the transcript when its turn
 * actually starts (so queued prompts land in order), the working tree is
 * snapshotted on the way in and out, and the difference is sent to the
 * renderer as the turn's changes.
 */
function trackTurn(sessionId: string, chatId: string, event: AgentEvent, fallback?: TranscriptMessage): void {
  const entry = live.get(sessionId);
  const turnId = event.turnId;
  if (!entry || turnId === undefined) return;
  switch (event.type) {
    case "turn.started": {
      const owned = entry.pending.get(turnId);
      entry.pending.delete(turnId);
      entry.turns.add(turnId);
      const message =
        owned ??
        (fallback !== undefined && !store.chat(chatId)?.transcript.some((item) => item.turnId === turnId)
          ? fallback
          : undefined);
      if (message) {
        store.appendMessage(chatId, { ...message, turnId });
        if (store.chat(chatId)?.transcript.length === 1) scheduleTitle(chatId, message);
      }
      // A new turn's edits make the last restore unsafe to undo.
      store.setLastRestore(chatId, undefined);
      // Defer full workspace.json JSON.stringify briefly so it doesn't stall the
      // main event loop right before the first streaming token arrives.
      store.deferSave(1_200);
      // Usually taken already, by the session's beforeTurn hook.
      void takeBefore(entry, turnId);
      break;
    }
    case "file.changed": {
      const reported = entry.reported.get(turnId) ?? { changes: [] };
      reported.changes.push(...event.changes);
      entry.reported.set(turnId, reported);
      break;
    }
    case "turn.diff": {
      const reported = entry.reported.get(turnId) ?? { changes: [] };
      reported.diff = event.diff;
      entry.reported.set(turnId, reported);
      break;
    }
    case "turn.steered": {
      // It joined the running turn, so it is in the transcript from here, ahead of that turn's reply.
      const owned = entry.pending.get(turnId);
      entry.pending.delete(turnId);
      const message =
        owned ??
        (fallback !== undefined && !store.chat(chatId)?.transcript.some((item) => item.turnId === turnId)
          ? fallback
          : undefined);
      if (message) store.appendMessage(chatId, { ...message, turnId });
      break;
    }
    case "turn.failed":
      if (event.error.code === "QUEUE_CANCELED") {
        // Never sent, so no transcript shows its files. (A prompt taken back to
        // edit has already left `pending`, its files staged again.)
        const files = entry.pending.get(turnId)?.attachments ?? [];
        entry.pending.delete(turnId);
        if (files.length > 0) void attachments.discardUnsent(chatId, files).catch(() => undefined);
        break;
      }
      entry.turns.delete(turnId);
      forgetChatBranch(chatId);
      entry.chain = entry.chain.then(() => settleTurn(sessionId, chatId, entry, turnId));
      break;
    case "turn.completed":
      entry.turns.delete(turnId);
      forgetChatBranch(chatId);
      entry.chain = entry.chain.then(() => settleTurn(sessionId, chatId, entry, turnId));
      break;
    default:
      break;
  }
}

/** A turn's end is when the sidebar looks again for a push or PR the agent made. */
function forgetChatBranch(chatId: string): void {
  const chat = store.chat(chatId);
  const project = chat ? store.chatProject(chat) : undefined;
  if (project) forgetBranch(chatDir(chat, project));
}

/**
 * Snapshot the folder as a turn starts, once per turn. Resolves once the
 * tree is written; pinning it finishes in the background, so the prompt
 * waits on as little git as it can.
 */
function takeBefore(entry: Live, turnId: string): Promise<string | undefined> {
  const taken = entry.before.get(turnId);
  if (taken !== undefined) return taken.snapshot;
  const snapshot = entry.checkpoints.then(async (checkpoints) => {
    if (!checkpoints) return undefined;
    const { tree, pinned } = await checkpoints.capture(`before ${turnId}`);
    pinned.catch(() => console.warn("Could not pin a turn's snapshot."));
    return tree;
  }).catch(() => undefined);
  entry.turnCount += 1;
  entry.before.set(turnId, { seq: entry.turnCount, snapshot });
  return snapshot;
}

/** The most files a turn's changes card lists; the rest are only counted. */
const MAX_TURN_FILES = 400;

async function settleTurn(sessionId: string, chatId: string, entry: Live, turnId: string): Promise<void> {
  const reported = entry.reported.get(turnId);
  entry.reported.delete(turnId);
  const started = entry.before.get(turnId);
  entry.before.delete(turnId);
  // A queued turn that started meanwhile was snapshotted the moment this one
  // ended, before its prompt went out: that is this turn's exact end, where a
  // snapshot taken now could already hold the next turn's first edits.
  const next = [...entry.before.values()]
    .filter((other) => started !== undefined && other.seq > started.seq)
    .sort((a, b) => a.seq - b.seq)[0];
  let files: FileDiff[] = [];
  let source: TurnChanges["source"] = "agent";
  const chat = store.chat(chatId);
  const cwd = chat?.worktree?.path ?? (chat !== undefined ? store.chatProject(chat)?.path : undefined);
  let restorable = false;
  try {
    const checkpoints = await entry.checkpoints;
    const before = await started?.snapshot;
    if (checkpoints && before !== undefined) {
      const after = (await next?.snapshot) ?? (await checkpoints.snapshot(`after ${turnId}`));
      const trimmed = store.addCheckpoint(chatId, { turnId, before, after });
      if (trimmed.length > 0) void pruneSnapshots(chatId, checkpoints.cwd);
      files = await checkpoints.diff(before, after);
      source = "git";
      restorable = true;
    } else if (reported?.diff) {
      files = parseUnifiedDiff(reported.diff);
    } else if (reported) {
      files = reportedFiles(reported.changes, cwd);
    }
  } catch (error) {
    console.warn("Could not work out a turn's changes.");
    if (reported) files = reportedFiles(reported.changes, cwd);
  }
  if (files.length === 0) return;
  // A turn that vendors a whole tree (npm install with no .gitignore) would
  // otherwise send, store and render tens of thousands of entries.
  const more = Math.max(0, files.length - MAX_TURN_FILES);
  const changes: TurnChanges = {
    sessionId,
    turnId,
    files: more > 0 ? files.slice(0, MAX_TURN_FILES) : files,
    ...(more > 0 ? { more } : {}),
    source,
    restorable,
  };
  sessionEvents.flush();
  send("klein:turn-changes", changes);
}

/**
 * The event stream stopped without the agent ending the session — its
 * process died, or the server connection dropped. Rather than leave a tab
 * that looks alive but can't be used, tell the renderer; a remote session
 * still hosted on its server is reattached once the connection is back,
 * anything else offers a Resume through the provider's native session id.
 */
function sessionLost(sessionId: string, entry: Live, reason: string): void {
  const connection = connections.get(entry.connectionId);
  const reattaching = connection.info.kind === "remote" && connection.available;
  if (reattaching) {
    const { lastSeq } = entry.session as AgentSession & { lastSeq?: number };
    detached.set(sessionId, {
      chatId: entry.chatId, connectionId: entry.connectionId, pending: entry.pending,
      ...(lastSeq !== undefined ? { lastSeq } : {}),
    });
  }
  // Its server was removed: say that, not what the dropped link said.
  const removed = connection.info.kind === "remote" && !connection.available;
  const lost: SessionLost = {
    sessionId,
    reason: removed ? SERVER_REMOVED : reason,
    reattaching,
    ...(removed ? { removed } : {}),
  };
  sessionEvents.flush();
  send("klein:session-lost", lost);
  if (working(entry)) bringBack(entry.chatId);
  if (reattaching && connection.info.status === "connected") void reattach(entry.connectionId);
}

async function reattach(connectionId: string): Promise<void> {
  const connection = connections.get(connectionId);
  // Removed meanwhile: nothing is left to reattach them through.
  if (!connection.available) return;
  const targets: Array<[string, Detached]> = [];
  for (const [sessionId, entry] of [...detached]) {
    if (entry.connectionId !== connectionId) continue;
    detached.delete(sessionId);
    targets.push([sessionId, entry]);
  }
  await Promise.all(
    targets.map(async ([sessionId, entry]) => {
      try {
        const chat = store.chat(entry.chatId);
        machines.assertChat(chat);
        // Where this window stopped, not where the timeline was last saved:
        // the turn on screen would come again. Not only the cursor either,
        // since the queue and the turns that ended are told below.
        const session = await connection.attach(sessionId, entry.lastSeq, {
          ...(chat?.mode !== undefined ? { permissionMode: chat.mode } : {}),
          cursorOnly: false,
        });
        if (quitPhase !== "running") return;
        const mirror = session as AgentSession & {
          replay?: "cursor" | "snapshot";
          activeTurnId?: string;
          settledTurnIds?: readonly string[];
          steeredTurnIds?: readonly string[];
        };
        // Prompts whose start is still to come, in the queue or the replay.
        const coming = new Set(session.queuedTurns.map((queued) => queued.turnId));
        if (mirror.replay === "cursor") {
          for (const turnId of [mirror.activeTurnId, ...(mirror.settledTurnIds ?? []), ...(mirror.steeredTurnIds ?? [])]) {
            if (turnId !== undefined) coming.add(turnId);
          }
        }
        const attached: Live = {
          session,
          chatId: entry.chatId,
          connectionId,
          checkpoints: Promise.resolve(undefined),
          pending: new Map([...entry.pending].filter(([turnId]) => coming.has(turnId))),
          approvals: new Map(),
          preparing: new Map(),
          before: new Map(),
          turns: new Set(),
          background: new Set(),
          turnCount: 0,
          reported: new Map(),
          chain: Promise.resolve(),
          checklistMcp: false,
          threadMcp: false,
          usedAt: Date.now(),
        };
        live.set(session.id, attached);
        await followHostedSwitch(attached);
        const currentChat = store.chat(entry.chatId);
        if (currentChat !== undefined) mobileSessions.bind(currentChat, session);
        pump(attached);
        // Say where its turns stand; what it did meanwhile follows when it can be replayed.
        const restored: SessionRestored = {
          sessionId: session.id,
          running: mirror.activeTurnId !== undefined,
          ...(mirror.activeTurnId !== undefined ? { activeTurnId: mirror.activeTurnId } : {}),
          queuedTurnIds: session.queuedTurns.map((queued) => queued.turnId),
          heldTurnIds: session.queuedTurns.filter((queued) => queued.held).map((queued) => queued.turnId),
          settledTurnIds: [...(mirror.settledTurnIds ?? [])],
          ...(mirror.steeredTurnIds !== undefined && mirror.steeredTurnIds.length > 0
            ? { steeredTurnIds: [...mirror.steeredTurnIds] }
            : {}),
          ...(mirror.replay === "cursor" ? { replayed: true } : {}),
          ...(missedOutput(session, currentChat?.transcript ?? [], entry.lastSeq) ? { missedOutput: true } : {}),
        };
        sessionEvents.flush();
        send("klein:session-restored", restored);
      } catch (error) {
        if (quitPhase !== "running") return;
        // No answer, so the session may still run there: once more when the
        // connection is back, or shortly if it never went.
        const reattaching = sessionUnreached(error) && connection.available && store.chat(entry.chatId) !== undefined
          && ![...live.values()].some((other) => other.chatId === entry.chatId);
        if (reattaching) {
          detached.set(sessionId, entry);
          setTimeout(() => {
            if (connection.info.status === "connected") void reattach(connectionId);
          }, REATTACH_RETRY_MS).unref();
        }
        const lost: SessionLost = { sessionId, reason: reattachFailure(error), reattaching };
        sessionEvents.flush();
        send("klein:session-lost", lost);
      }
    }),
  );
}

/** Let go of snapshots no record (and no undoable restore) of the chat refers to any more. */
async function pruneSnapshots(chatId: string, cwd: string): Promise<void> {
  const chat = store.chat(chatId);
  if (!chat) return;
  const keep = new Set<string>();
  for (const record of chat.checkpoints ?? []) {
    keep.add(record.before);
    if (record.after !== undefined) keep.add(record.after);
  }
  if (chat.lastRestore !== undefined) {
    keep.add(chat.lastRestore.snapshot);
    if (chat.lastRestore.result !== undefined) keep.add(chat.lastRestore.result);
  }
  await Checkpoints.prune(cwd, chatId, keep).catch(() => {
    console.warn("Could not prune a chat's checkpoints.");
  });
}

/** One restore at a time per chat: two at once would snapshot each other's half-written files. */
const restoring = new Map<string, Promise<unknown>>();

function oneRestoreAtATime<T>(chatId: string, work: () => Promise<T>): Promise<T> {
  if (restoring.has(chatId)) return Promise.reject(new Error("A restore is already running for this chat."));
  const running = work().finally(() => restoring.delete(chatId));
  restoring.set(chatId, running);
  return running;
}

/**
 * The checkpoint to restore a chat to before `turnId`, and the files that
 * takes: those the chat's turns changed from that one on, each measured
 * against itself — so edits made between turns, by the user or anyone
 * else, are only touched where they hit the same files.
 */
async function restoreTarget(chatId: string, turnId: string) {
  const chat = store.chat(chatId);
  const project = chat ? store.chatProject(chat) : undefined;
  if (!chat || !project) throw new Error("That chat no longer exists.");
  if (connections.get(chat.connectionId).info.kind !== "local") {
    throw new Error("This chat runs on another machine; its files can't be restored from here.");
  }
  const records = chat.checkpoints ?? [];
  const index = records.findIndex((entry) => entry.turnId === turnId);
  const record = records[index];
  if (!record) throw new Error("There's no checkpoint for that turn.");
  const dir = chatDir(chat, project);
  const checkpoints = await Checkpoints.open(dir, chatId);
  if (!checkpoints) throw new Error("The project is no longer a git repository.");
  const turns = records
    .slice(index)
    .flatMap((entry) =>
      entry.after !== undefined ? [{ turnId: entry.turnId, before: entry.before, after: entry.after }] : [],
    );
  const paths = await checkpoints.changedPaths(turns);
  return { chat, dir, checkpoints, record, paths, turns };
}

async function planRestore(chatId: string, turnId: string): Promise<RestorePlan> {
  const { chat, dir, checkpoints, paths, turns } = await restoreTarget(chatId, turnId);
  const edited = await checkpoints.editedBetween(outsideGaps(turns, paths, chat.lastRestore));
  const othersWorking = [...live.values()].some((entry) => {
    if (entry.chatId === chatId || entry.before.size === 0) return false;
    const other = store.chat(entry.chatId);
    const project = other ? store.chatProject(other) : undefined;
    return project !== undefined && chatDir(other, project) === dir;
  });
  return { files: paths, edited, othersWorking };
}

function restoreCheckpoint(chatId: string, turnId: string): Promise<void> {
  return oneRestoreAtATime(chatId, async () => {
    const { checkpoints, record, paths } = await restoreTarget(chatId, turnId);
    const snapshot = await checkpoints.restore(record.before, paths);
    // What the restore left, so later edits to its files can be told from its own.
    const result = await checkpoints.snapshot("after restore").catch(() => undefined);
    store.setLastRestore(chatId, { snapshot, paths, turnId, ...(result !== undefined ? { result } : {}) });
  });
}

/** Files the chat's last restore put back that were edited after it; undoing it overwrites those edits. */
async function planUndoRestore(chatId: string): Promise<string[]> {
  const chat = store.chat(chatId);
  const project = chat ? store.chatProject(chat) : undefined;
  const last = chat?.lastRestore;
  if (!chat || !project || last?.result === undefined) return [];
  const checkpoints = await Checkpoints.open(chatDir(chat, project), chatId);
  return checkpoints ? checkpoints.changedSince(last.result, last.paths) : [];
}

function undoRestore(chatId: string): Promise<void> {
  return oneRestoreAtATime(chatId, async () => {
    const chat = store.chat(chatId);
    const project = chat ? store.chatProject(chat) : undefined;
    const last = chat?.lastRestore;
    if (!chat || !project || last === undefined) throw new Error("There's no restore to undo any more.");
    const checkpoints = await Checkpoints.open(chatDir(chat, project), chatId);
    if (!checkpoints) throw new Error("The project is no longer a git repository.");
    await checkpoints.restore(last.snapshot, last.paths);
    store.setLastRestore(chatId, undefined);
  });
}

/**
 * A new chat that carries on from `transcript` (`source`'s, cut where the
 * fork is), set up as `source` was, showing `timeline` (already cut too).
 */
async function forkChat(source: ChatRecord, transcript: TranscriptMessage[], timeline: SavedTimeline | undefined): Promise<ChatSummary> {
  const fork = store.createChat({
    projectId: source.projectId,
    ...(source.scratchId !== undefined ? { scratchId: source.scratchId } : {}),
    connectionId: source.connectionId,
    provider: source.provider,
    title: `${source.title.replace(/ \(fork\)$/, "")} (fork)`,
    transcript,
    forkedFrom: source.id,
    ...(transcript.length > 0 ? { forkContext: handoffText(transcript) } : {}),
    // A fork keeps working in the same place: same folder, same worktree.
    ...(source.worktree !== undefined ? { worktree: source.worktree } : {}),
    ...(source.checkpoints !== undefined ? { checkpoints: [...source.checkpoints] } : {}),
  });
  if (source.execution) store.updateChat(fork.id, { execution: source.execution });
  // The fork pins the snapshots it carries over itself, so deleting the
  // source can't leave its restore points to gc.
  const project = store.chatProject(source);
  if (source.checkpoints !== undefined && project !== undefined && connections.get(source.connectionId).info.kind === "local") {
    try {
      const records = source.checkpoints;
      const trees = await Checkpoints.pin(
        chatDir(source, project),
        fork.id,
        records.flatMap((record) => [record.before, record.after ?? record.before]),
      );
      store.updateChat(fork.id, {
        checkpoints: records.map((record, index) => ({
          turnId: record.turnId,
          before: trees[index * 2]!,
          ...(record.after !== undefined ? { after: trees[index * 2 + 1]! } : {}),
        })),
      });
    } catch {
      console.warn("Could not pin a fork's checkpoints.");
    }
  }
  // …and as it was set up, including the user's model and speed choices.
  store.updateChat(fork.id, {
    ...(source.model !== undefined ? { model: source.model } : {}),
    ...(source.pickedModel !== undefined ? { pickedModel: source.pickedModel } : {}),
    ...(source.account !== undefined ? { account: source.account } : {}),
    ...(source.mode !== undefined ? { mode: source.mode } : {}),
    ...(source.effort !== undefined ? { effort: source.effort } : {}),
    ...(source.fastMode !== undefined ? { fastMode: source.fastMode } : {}),
  });
  if (timeline !== undefined) await timelines.write(fork.id, timeline.items, timeline.userOffset);
  return store.summary(fork.id)!;
}

/** A fork of the whole conversation so far, as a phone asks for one: nothing open to cut it at. */
async function forkWholeChat(source: ChatRecord): Promise<ChatRecord> {
  // The saved timeline may lag a turn the window hasn't saved yet; the fork's
  // first open tops it up from the transcript, which has every turn.
  const summary = await forkChat(source, [...source.transcript], await readLightTimeline(source));
  return store.chat(summary.id)!;
}

/**
 * Archive a chat with its subthreads, or bring them back. It stops nothing:
 * an agent at work goes on, and an idle one ends like any other off screen.
 */
function archiveChat(id: string, archived: boolean): void {
  const chat = store.chat(id);
  if (chat === undefined) throw new Error("That chat no longer exists.");
  const all = store.chatRecords();
  const family = withSubthreadsOf(all, archived ? id : archivedUnder(all, chat).id);
  if (archived) {
    const waiting = new Set([
      ...[...live.values()].flatMap((entry) => (entry.approvals.size > 0 ? [entry.chatId] : [])),
      ...computer.pendingPrompts().map((prompt) => prompt.chatId),
    ]);
    // It would only come straight back, or keep its question out of sight.
    if (family.some((member) => waiting.has(member.id))) throw new Error("This chat is waiting for your answer. Answer it first.");
  }
  for (const member of family) store.archiveChat(member.id, archived);
}

/** Chats whose agents are being stopped because their project was removed. */
const stopping = new Set<string>();

/** An archived chat has something for the user: it is back in the list. */
function bringBack(chatId: string): void {
  if (stopping.has(chatId) || store.chat(chatId)?.archived !== true) return;
  archiveChat(chatId, false);
  send("klein:chat-changed", { chatId, archived: false });
  sendWorkspace();
  mobile?.notifySessionsChanged(true);
}

/** A rename from the chat's menu, a phone or anywhere else. */
function renameChat(id: string, title: string): void {
  store.updateChat(id, { title: title.trim() || "Untitled chat" });
}

/** A tab let go of its session: end its agent (or stop mirroring someone else's) and what it held. */
async function closeSession(sessionId: string): Promise<void> {
  const lost = detached.get(sessionId);
  detached.delete(sessionId);
  const found = live.get(sessionId);
  if (!found) {
    // Lost with its connection, so nothing mirrors it: end it on the
    // server once that's reachable, rather than leave the agent running.
    // The connection keeps the close until then, across restarts too.
    if (lost !== undefined && store.chat(lost.chatId)?.sharedSession !== true) {
      store.clearHostedSession(lost.chatId);
      void connections.get(lost.connectionId).closeHosted(sessionId).catch(() => undefined);
    }
    return;
  }
  live.delete(sessionId);
  // Someone else's session (an MCP client's): stop mirroring it, and leave
  // it running for them. Opening the chat again attaches to it again.
  const remote = found.session as AgentSession & { detach?: () => Promise<void> };
  if (store.chat(found.chatId)?.sharedSession === true && typeof remote.detach === "function") {
    await remote.detach().catch(() => undefined);
    return;
  }
  store.clearHostedSession(found.chatId);
  // Offline, the mirror's close would only be remembered until this app
  // quits; the connection keeps it until the server has it.
  const connection = connections.get(found.connectionId);
  if (connection.info.kind === "remote" && connection.info.status !== "connected") {
    void connection.closeHosted(sessionId).catch(() => undefined);
  }
  await endSession(found);
}

/** End a session's agent and what it held. */
async function endSession({ session }: Live): Promise<void> {
  const sessionId = session.id;
  await session.close().catch(() => undefined);
  await computer.detach(sessionId).catch(() => undefined);
  threads.detach(sessionId);
  visualizations.detach(sessionId);
  sites.detach(sessionId);
  checklists.detach(sessionId);
}

/**
 * Stop whatever runs a chat: its live sessions, and any detached one waiting
 * to be picked back up. Resolves with what they leave settling — a snapshot
 * still being taken, a turn still winding down.
 */
async function closeChatSessions(chatId: string): Promise<Promise<unknown>[]> {
  const settling: Promise<unknown>[] = [];
  await ending.get(chatId);
  for (const [sessionId, entry] of live) {
    if (entry.chatId !== chatId) continue;
    live.delete(sessionId);
    await entry.session.close().catch(() => undefined);
    settling.push(entry.chain, ...[...entry.before.values()].map((taken) => taken.snapshot));
  }
  for (const [sessionId, entry] of detached) if (entry.chatId === chatId) detached.delete(sessionId);
  return settling;
}

/**
 * Forget a chat and everything kept for it: timeline, attachments, snapshot
 * refs, and its worktree and branch when nothing unsaved is in them and no
 * other chat (a fork) still works there. Returns notes on what stayed on disk.
 */
async function deleteChatFully(
  chat: ChatRecord,
  project: Project | undefined,
): Promise<string[]> {
  // The renderer closes the chat's tab too, but nothing may keep writing to a
  // worktree that is about to go. A snapshot still being taken, or a turn
  // still settling, would pin the chat's ref again after the drop below, and
  // nothing would drop it then.
  const settling = await closeChatSessions(chat.id);
  await sides.closeChat(chat.id);
  store.deleteChat(chat.id);
  userWords.forget(chat.id);
  checklists.delete(chat.id);
  await timelines.delete(chat.id);
  // A fork's transcript points at its source's files; those stay.
  await attachments.discardChat(chat.id, store.attachmentPaths());
  if (!project || connections.get(chat.connectionId).info.kind !== "local") return [];
  await Promise.allSettled(settling);
  await Checkpoints.drop(project.path, chat.id).catch(() => undefined);
  // Keep files the user made. Only remove an empty folder after the last fork or subthread goes.
  if (chat.projectId === NO_PROJECT && !store.scratchInUse(chat.scratchId ?? chat.id)) {
    await tools.stopRunsIn(project.path);
    try {
      await rmdir(project.path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return [`Kept the chat folder at ${project.path}.`];
    }
  }
  const worktree = chat.worktree;
  if (worktree === undefined) return [];
  // Asked of every chat, listed or not: an empty fork still works there.
  if (store.worktreeInUse(worktree.path)) return [];
  await tools.stopRunsIn(worktree.path);
  const kept = await gitOps
    .removeWorktree(project.path, worktree.path, worktree.branch)
    .catch((): gitOps.WorktreeLeftovers => ({ worktree: worktree.path, branch: worktree.branch }));
  forgetBranch(worktree.path);
  if (kept.worktree !== undefined) {
    return [`Kept the worktree for ${worktree.branch} at ${kept.worktree}: it has uncommitted work.`];
  }
  if (kept.branch !== undefined) return [`Kept branch ${kept.branch}: it has commits that aren't merged.`];
  return [];
}

/**
 * Move a project-less local chat (and any project-less subthreads under it)
 * into a local project. Stops any live sessions running in the scratch folder,
 * carries the conversation forward via `forkContext`, and removes the old
 * scratch directory if it is empty and no longer referenced.
 */
async function moveChatToProject(id: string, projectId: string): Promise<MoveChatResult> {
  const chat = store.chat(id);
  if (chat === undefined) throw new Error("That chat no longer exists.");
  if (chat.projectId !== NO_PROJECT) throw new Error("Only chats without a project can be moved into a project.");
  if (chat.connectionId !== LOCAL_CONNECTION_ID) throw new Error("Only local chats can be moved into a project.");
  const project = store.project(projectId);
  if (project === undefined) throw new Error("That project no longer exists.");
  if (project.connectionId !== undefined) throw new Error("Chats without a project can only be moved to a local project.");

  const children = store.chatRecords().filter(
    (candidate) => candidate.id !== chat.id && candidate.projectId === NO_PROJECT && candidate.startedBy === chat.id,
  );
  const moving = [chat, ...children];
  const movingIds = new Set(moving.map((entry) => entry.id));

  for (const entry of live.values()) {
    if (!movingIds.has(entry.chatId)) continue;
    const hosted = mobileSessions.get(entry.chatId);
    if (
      (hosted && !hosted.handoffReady) ||
      entry.turns.size > 0 ||
      entry.pending.size > 0 ||
      entry.preparing.size > 0 ||
      entry.approvals.size > 0 ||
      entry.background.size > 0 ||
      busy(entry.session) ||
      restoring.has(entry.chatId)
    ) {
      throw new Error(
        entry.chatId === chat.id
          ? "Wait for this chat to finish its work before moving it to a project."
          : "Wait for this chat's subthreads to finish their work before moving it to a project.",
      );
    }
  }
  for (const entry of moving) {
    if (restoring.has(entry.id)) {
      throw new Error("Wait for this chat to finish restoring before moving it to a project.");
    }
  }

  const oldScratches = new Map<string, string>();
  for (const entry of moving) {
    const scratchId = entry.scratchId ?? entry.id;
    const scratch = store.chatProject(entry);
    if (scratch !== undefined) oldScratches.set(scratchId, scratch.path);
  }

  const settling: Promise<unknown>[] = [];
  for (const entry of moving) {
    settling.push(...(await closeChatSessions(entry.id)));
    await sides.closeChat(entry.id);
  }
  await Promise.allSettled(settling);

  const promote = chat.startedBy !== undefined;
  const movedChatIds: string[] = [];
  for (const entry of moving) {
    const current = store.chat(entry.id);
    if (current === undefined || current.projectId !== NO_PROJECT) continue;
    const timeline = current.transcript.length > 0 ? await timelines.read(current.id, current.transcript) : undefined;
    const forkContext = current.transcript.length > 0 ? providerHandoffText(current.transcript, timeline?.items) : undefined;
    const shouldPromote = promote && current.id === chat.id;
    store.moveChatToProject(current.id, project.id, {
      promote: shouldPromote,
      ...(forkContext ? { forkContext } : {}),
    });
    if (shouldPromote) threads.promoted(current.id);
    movedChatIds.push(current.id);
  }

  const notes: string[] = [];
  for (const [scratchId, scratchPath] of oldScratches) {
    for (const movedId of movedChatIds) {
      await Checkpoints.drop(scratchPath, movedId).catch(() => undefined);
    }
    if (!store.scratchInUse(scratchId)) {
      await tools.stopRunsIn(scratchPath);
      try {
        await rmdir(scratchPath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          notes.push(`Files created earlier remain in ${scratchPath}.`);
        }
      }
    }
  }

  sendWorkspace();
  mobile?.notifySessionsChanged(true);
  return { movedChatIds, promoted: promote, notes };
}

/** Whether a chat has a session here, whether its agent has work it hasn't finished (prompts up next included), and how it takes a steer. */
function chatActivity(chatId: string): { live: boolean; running: boolean; steering?: "native" | "emulated" } {
  for (const entry of live.values()) {
    if (entry.chatId !== chatId) continue;
    return {
      live: true,
      running: working(entry),
      steering: entry.session.capabilities.steering === "native" ? "native" : "emulated",
    };
  }
  return { live: false, running: false };
}

/** A chat's Stop, for the thread tools; false when its agent wasn't working. */
async function interruptChat(chatId: string): Promise<boolean> {
  const entry = [...live.values()].find((candidate) => candidate.chatId === chatId);
  if (entry === undefined || !chatActivity(chatId).running) return false;
  computer.interrupt(chatId);
  await entry.session.interrupt();
  return true;
}

/** A folder's changes for a review: tracked ones as a diff (since `base`, or uncommitted), new files by name. */
async function reviewDiff(cwd: string, base?: string): Promise<string> {
  if ((await gitOps.repoRoot(cwd)) === undefined) throw new Error(`${cwd} isn't a git repository, so there's no diff to review.`);
  const diff = await gitOps
    .git(cwd, ["diff", "--no-color", "--no-ext-diff", base ?? "HEAD"])
    // A repository with no commits yet has no HEAD to compare with.
    .catch(() => gitOps.git(cwd, ["diff", "--no-color", "--no-ext-diff"]));
  const untracked = (await gitOps.git(cwd, ["ls-files", "--others", "--exclude-standard"]).catch(() => ""))
    .split("\n")
    .filter((line) => line.trim() !== "");
  if (untracked.length === 0) return diff;
  return `${diff}\n# New files, not yet tracked (read them directly):\n${untracked.map((path) => `#   ${path}`).join("\n")}\n`;
}

/** What a worktree thread did since its worktree was cut, committed or not. */
async function worktreeChanges(worktree: WorktreeInfo): Promise<string | undefined> {
  const commits = (await gitOps.git(worktree.path, ["log", "--oneline", "--no-color", `${worktree.base}..HEAD`]).catch(() => "")).trim();
  const stat = (await gitOps.git(worktree.path, ["diff", "--stat", "--no-color", worktree.base]).catch(() => "")).trim();
  return [
    commits !== "" ? `Commits on ${worktree.branch}:\n${commits}` : `Nothing committed on ${worktree.branch} yet.`,
    stat !== "" ? `Changes since it started (git diff --stat ${worktree.base.slice(0, 12)}):\n${stat}` : undefined,
  ]
    .filter((part): part is string => part !== undefined)
    .join("\n\n");
}

/** How long the window may take to start a thread (its agent and worktree included) or send to one. */
const THREAD_REQUEST_TIMEOUT_MS = 3 * 60_000;

/** Keep delegation and reports working while the workspace service has no UI.
 * Reopen the existing session on the next window handoff, without replaying the prompt. */
async function backgroundThread(request: ThreadRequest, signal: AbortSignal) {
  signal.throwIfAborted();
  const start = request.kind === "start";
  const existing = !start ? store.chat(request.chatId) : undefined;
  if (!start && !existing) throw new Error("That thread is gone.");
  const projectId = start ? request.projectId : existing!.projectId;
  const project = store.project(projectId);
  const session = await startSession(start ? {
    projectId, connectionId: project?.connectionId ?? LOCAL_CONNECTION_ID,
    provider: request.provider, mode: request.mode, worktree: request.worktree,
    ...(request.execution && { execution: request.execution }),
    ...(request.independent ? { spawnedFrom: request.startedBy } : { startedBy: request.startedBy }),
    ...(request.model && { model: request.model }),
  } : { projectId, chatId: existing!.id, connectionId: existing!.connectionId, provider: existing!.provider });
  if (session.setup) unseenSetups.set(session.chatId, { report: session.setup });
  signal.throwIfAborted();
  const { turnId } = await promptSession(session.sessionId, {
    turnId: randomUUID(), text: request.text, shown: request.shown, attachments: [], from: request.origin,
    ...(start && { effort: request.effort ?? store.settings().defaultEffort }),
  });
  const chat = store.summary(session.chatId);
  if (chat) {
    sendWorkspace();
    const folder = project ?? store.chatProject(store.chat(session.chatId)!);
    if (folder) send("klein:open-chat", { chat, project: folder, backgroundSessionId: session.sessionId });
  }
  if (!start && request.steer) {
    try {
      return { chatId: session.chatId, steered: await requireLive(session.sessionId).session.steer(turnId) };
    } catch (error) { return { chatId: session.chatId, steerError: String(error) }; }
  }
  return { chatId: session.chatId };
}

/** Has the window start a chat or send to one, as the user would there (see ThreadRequest). */
function askWindow(
  request: ThreadRequest,
  signal: AbortSignal,
): Promise<{ chatId: string; steered?: boolean; steerError?: string }> {
  if (!rendererBootstrapped || handoff.paused || (hosting ? !client : (!window || window.isDestroyed()))) {
    return backgroundThread(request, signal);
  }
  const id = randomUUID();
  return new Promise((resolve, reject) => {
    const finish = (reply: ThreadReply) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      threadRequests.delete(id);
      if ("error" in reply) reject(new Error(reply.error));
      else resolve(reply);
    };
    const timer = setTimeout(() => finish({ error: "Klein's window didn't answer in time." }), THREAD_REQUEST_TIMEOUT_MS);
    const cancel = () => finish({ error: "The call was cancelled." });
    signal.addEventListener("abort", cancel, { once: true });
    threadRequests.set(id, finish);
    send("klein:thread-request", { id, request });
  });
}

function requireLive(sessionId: string): Live {
  const found = live.get(sessionId);
  if (!found) throw new Error("This chat is no longer running. Start it again.");
  found.usedAt = Date.now();
  return found;
}

function acceptsAttachments(session: AgentSession): boolean {
  return session.capabilities.fileInput !== "none" || session.capabilities.imageInput !== "none";
}

function requireAttachments(sessionId: string): Live {
  const found = requireLive(sessionId);
  if (!acceptsAttachments(found.session)) {
    throw new Error(`${found.session.provider} does not accept attachments.`);
  }
  return found;
}

/**
 * The draft staged files go to: a live chat's, or a new chat's own
 * (`draft-…`, never a chat id) until its first prompt adopts them.
 */
function attachmentDraft(owner: AttachmentOwner): string {
  if ("draftId" in owner) {
    if (typeof owner.draftId !== "string" || !/^draft-[a-zA-Z0-9-]+$/.test(owner.draftId)) throw new Error("Invalid draft id.");
    return owner.draftId;
  }
  return requireAttachments(owner.sessionId).chatId;
}

function bootstrap(): Bootstrap {
  const layout = store.layout();
  const warmTabs = handoff.bootstrap();
  const defaultTerminal = tools.defaultTerminalName();
  const openProjectIds = launchProjectIds;
  launchProjectIds = [];
  rendererBootstrapped = true;
  remoteViewers.closeAll();
  const preferences = currentSettings();
  waitingForOnboarding = !preferences.onboarded && store.projects().length <= 1 && store.chats().length === 0;
  if (!waitingForOnboarding && preferences.telemetryEnabled) analytics.start();
  // After this reply: the window opens linked chats once it has its tabs.
  if (launchLinks.length > 0) setImmediate(() => openLinks(launchLinks.splice(0)));
  const removedProjects = store.removedProjects();
  const defaultEditor = tools.defaultEditorName();
  return {
    homeDir: app.getPath("home"),
    platform: process.platform,
    nightly,
    projects: store.projects(),
    chats: store.chats(),
    connections: connections.list(),
    ...(store.writeError !== undefined ? { storeError: store.writeError } : {}),
    layout,
    mobile: mobile.status(),
    update: updates?.ready ?? null,
    ...(warmTabs ? { warmTabs } : {}),
    liveChats: [...live.values()].map((entry) => entry.chatId),
    settings: currentSettings(),
    computer: computer.state(),
    computerPrompts: computer.pendingPrompts(),
    remote: remote.state(),
    ...(computerAccent !== undefined ? { computerAccent } : {}),
    themes: themes.themes(),
    pets: pets.pets(),
    checklists: checklists.snapshot(),
    drafts: drafts.snapshot(),
    archiveKeepsWorking: true,
    ...(defaultTerminal !== undefined ? { defaultTerminal } : {}),
    ...(openProjectIds.length > 0 ? { openProjectIds } : {}),
    ...(defaultEditor !== undefined ? { defaultEditor } : {}),
    editors: tools.installedEditors(),
    ...(removedProjects.length > 0 ? { removedProjects } : {}),
  };
}

async function computerOmarchy(): Promise<ComputerOmarchy> {
  if (!omarchy) {
    const reason = "Only on Linux with Hyprland and Omarchy.";
    return { bind: { state: "unavailable", reason }, plugin: { state: "unavailable", reason } };
  }
  const [bind, plugin] = await Promise.all([omarchy.stopBind(), omarchy.plugin()]);
  return { bind, plugin };
}

/**
 * The command that reaches this Klein from outside (a key bind, the bar
 * widget, a notification): the packaged binary, or Electron with this app
 * in development, with the data dir it was started with (the single-instance
 * lock lives there).
 */
function kleinCommand(): string[] {
  const base = app.isPackaged ? [process.env["APPIMAGE"] || process.execPath] : [process.execPath, app.getAppPath()];
  const dataDir = process.argv.find((arg) => arg.startsWith("--user-data-dir="));
  return dataDir ? [...base, dataDir] : base;
}

/**
 * klein:// links (see deep-links.ts): each opens its chat in front. Until the
 * window has its tabs they wait in `launchLinks`.
 */
function openLinks(links: string[]): void {
  if (store === undefined || !rendererBootstrapped) {
    launchLinks.push(...links.filter((link) => !launchLinks.includes(link)));
    return;
  }
  for (const link of links) void openLink(link);
}

async function openLink(raw: string): Promise<void> {
  showWindow();
  try {
    const link = parseDeepLink(raw);
    if (link.kind === "invalid") throw new Error(link.reason);
    const chatId = await linkedChat(link.id, link.server);
    const chat = store.chatSummary(chatId);
    const record = store.chat(chatId);
    const project = record !== undefined ? store.chatProject(record) : undefined;
    if (chat === undefined || project === undefined) throw new Error("That chat is no longer in Klein.");
    send("klein:open-chat", { chat, project });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const options = { type: "warning" as const, message: "Klein couldn't open that link", detail: message, buttons: ["OK"] };
    void (window && !window.isDestroyed() ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options));
  }
}

/**
 * The chat a link means: a saved one with that id, or holding that hosted
 * session; else, a session one of the servers hosts, saved as a new chat.
 */
async function linkedChat(id: string, serverName: string | undefined): Promise<string> {
  const server = serverName !== undefined ? findLinkedServer(connections.list(), serverName) : undefined;
  if (serverName !== undefined && server === undefined) {
    throw new Error(`Klein has no server called “${serverName}”. Add it under Manage connections…, then open the link again.`);
  }
  const saved = findLinkedChat(store.chatRecords(), id, server?.id);
  if (saved !== undefined) return saved.id;
  const servers = server !== undefined ? [server] : connections.list().filter((entry) => entry.kind === "remote");
  let unreachable: string | undefined;
  for (const entry of servers) {
    let sessions: HostedSessionInfo[];
    try {
      sessions = await connections.get(entry.id).listSessions();
    } catch (error) {
      unreachable = `${entry.label}: ${error instanceof Error ? error.message : String(error)}`;
      continue;
    }
    const found = sessions.find((session) => session.sessionId === id);
    if (found !== undefined) return adoptHostedSession(entry.id, found);
  }
  if (server !== undefined) {
    throw new Error(unreachable !== undefined
      ? `Klein couldn't reach ${unreachable}`
      : `${server.label} has no session ${id}. It may have been closed and cleaned up.`);
  }
  throw new Error(`Klein has no chat with the id ${id}${unreachable !== undefined ? `, and couldn't reach ${unreachable}` : ", and none of its servers hosts a session with it"}.`);
}

/**
 * A session a server hosts for someone else (an MCP client, a
 * phone), saved as a chat that attaches to it under its id, after the
 * conversation read here. One whose agent stopped is brought back by the
 * server (an older one resumes it as a new session instead). It keeps its
 * permission mode: opening it changes nothing.
 */
async function adoptHostedSession(connectionId: string, info: HostedSessionInfo): Promise<string> {
  const connection = connections.get(connectionId);
  const label = PROVIDER_LABELS[info.provider];
  if (info.cwd === undefined) throw new Error(`The server doesn't say which folder this ${label} session works in.`);
  // Older servers briefly attach to read history. Never detach a live mirror,
  // or persist a blank chat on a transient history failure.
  const mirror = live.get(info.sessionId);
  if (mirror?.connectionId === connectionId) return mirror.chatId;
  const history = await connection.sessionHistory(info.sessionId).catch((error: unknown) => {
    if (info.status === "live" || info.resumable) throw error;
    return undefined;
  });
  if (info.status !== "live" && info.resumable !== true && info.nativeSessionId === undefined && history === undefined) {
    throw new Error(`This ${label} session has ended, and its conversation can't be picked up again.`);
  }
  const transcript = history !== undefined ? historyTranscript(history) : [];
  const first = transcript.find((message) => message.role === "user");
  const title = info.title?.trim() || (first !== undefined ? promptTitle(first.text, [], []) : `${label} session`);
  const hadProject = store.projects().some((entry) => entry.path === info.cwd && entry.connectionId === connectionId);
  const project = store.ensureProject(info.cwd, connectionId);
  if (!hadProject && info.projectName?.trim()) {
    store.renameProject(project.id, info.projectName.trim());
  }
  const chat = store.createChat({ projectId: project.id, connectionId, provider: info.provider, title, transcript });
  const nativeSessionId = history?.nativeSessionId ?? info.nativeSessionId;
  const model = history?.model ?? info.model;
  store.updateChat(chat.id, {
    hostedSessionId: info.sessionId,
    sharedSession: true,
    updatedAt: Math.max(chat.updatedAt, info.updatedAt ?? info.createdAt),
    ...(history !== undefined ? { hostedLastSeq: history.seq } : {}),
    ...(nativeSessionId !== undefined ? { nativeSessionId } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(info.permissionMode !== undefined ? { mode: info.permissionMode } : {}),
    ...(info.pinned === true ? { pinned: true } : {}),
    ...(info.archived === true ? { archived: true } : {}),
  });
  if (history?.timeline) await timelines.write(chat.id, history.timeline.items, history.timeline.userOffset);
  return chat.id;
}

/**
 * Open a session hosted on a remote computer in this window. If we already
 * adopted a mirror chat for it (and it isn't currently live-attached here),
 * refresh its transcript and metadata from the remote so turns made on the
 * remote machine appear immediately.
 */
const openingHosted = new Map<string, Promise<LinkedChat>>();

function openHostedSession(connectionId: string, sessionId: string): Promise<LinkedChat> {
  const key = JSON.stringify([connectionId, sessionId]);
  const pending = openingHosted.get(key);
  if (pending) return pending;
  const opening = loadHostedSession(connectionId, sessionId).finally(() => openingHosted.delete(key));
  openingHosted.set(key, opening);
  return opening;
}

async function loadHostedSession(connectionId: string, sessionId: string): Promise<LinkedChat> {
  const connection = connections.require(connectionId);
  const sessions = await connection.listSessions();
  const info = sessions.find((entry) => entry.sessionId === sessionId);
  if (info === undefined) {
    throw new Error(`${connection.info.label} no longer has that chat.`);
  }
  const existing = store.chatRecords().find(
    (entry) => entry.connectionId === connectionId && entry.hostedSessionId === sessionId,
  );
  if (existing !== undefined) {
    const project = store.project(existing.projectId) ?? (info.cwd !== undefined ? store.ensureProject(info.cwd, connectionId) : undefined);
    if (project === undefined) throw new Error("That remote project is no longer available.");
    if (!live.has(sessionId)) {
      const history = await connection.sessionHistory(sessionId).catch(() => undefined);
      const patch: Partial<Omit<ChatRecord, "id">> = {
        updatedAt: Math.max(existing.updatedAt, info.updatedAt ?? info.createdAt),
        ...(info.title?.trim() ? { title: info.title.trim() } : {}),
        ...(history?.model ?? info.model ? { model: history?.model ?? info.model } : {}),
        ...(info.permissionMode !== undefined ? { mode: info.permissionMode } : {}),
        ...(history?.nativeSessionId ?? info.nativeSessionId ? { nativeSessionId: history?.nativeSessionId ?? info.nativeSessionId } : {}),
        ...(info.pinned !== undefined ? { pinned: info.pinned } : {}),
        ...(info.archived !== undefined ? { archived: info.archived } : {}),
      };
      if (history !== undefined) {
        const transcript = historyTranscript(history, existing.transcript);
        // New turns can top up a saved timeline. Discard it only when its
        // existing messages no longer line up, or replace it with richer host rows.
        const extendsHistory = existing.transcript.every((item, i) => {
          const next = transcript[i];
          return next?.role === item.role && next.turnId === item.turnId && next.text === item.text;
        });
        patch.hostedLastSeq = history.seq;
        if (transcript.length > 0 || existing.transcript.length === 0) {
          patch.transcript = transcript;
        }
        if (history.timeline) {
          await timelines.write(existing.id, history.timeline.items, history.timeline.userOffset);
        } else if (!extendsHistory && transcript.length > 0) {
          await timelines.delete(existing.id).catch(() => undefined);
        }
      }
      store.updateChat(existing.id, patch);
      sendWorkspace();
    }
    const summary = store.chatSummary(existing.id);
    const freshProject = store.project(project.id) ?? project;
    if (summary === undefined) throw new Error("That chat is no longer in Klein.");
    return { chat: summary, project: freshProject };
  }
  const chatId = await adoptHostedSession(connectionId, info);
  sendWorkspace();
  const chat = store.chatSummary(chatId);
  const project = chat !== undefined ? store.project(chat.projectId) : undefined;
  if (chat === undefined || project === undefined) throw new Error("That chat is no longer in Klein.");
  return { chat, project };
}

/**
 * Folders passed on a command line become projects, each opened in a new
 * chat: through the bootstrap when the window hasn't loaded yet, else straight
 * away. Before the workspace is loaded they wait in `launchFolders`.
 */
function openFolders(folders: string[]): void {
  if (store === undefined) {
    launchFolders.push(...folders.filter((folder) => !launchFolders.includes(folder)));
    return;
  }
  const projects = folders.map((folder) => store.ensureProject(folder));
  // One message per launch: only its first folder may take the empty chat in front.
  if (rendererBootstrapped) send("klein:open-projects", projects);
  else for (const { id } of projects) if (!launchProjectIds.includes(id)) launchProjectIds.push(id);
}

/**
 * The other Kleins' data folders on this computer: the installed one's and a
 * development build's (whichever this isn't). On Linux they share a worktree
 * folder, and everywhere they share the projects' repositories.
 */
function otherKleins(): string[] {
  const self = resolve(profile);
  return ["Klein", "Klein-dev"]
    .map((name) => join(app.getPath("appData"), name))
    .filter((profile) => resolve(profile) !== self && existsSync(profile));
}

/** Worktrees Klein made that no chat or project works in any more. */
function listOrphans(): Promise<OrphanWorktree[]> {
  const inUse = [
    ...store.chatWorktrees(),
    ...creatingWorktrees,
    // A project opened inside one of Klein's worktrees (`klein <folder>` from there), and so its chats.
    ...store.projectFolders(),
  ];
  return findOrphans(worktreeRoot(), store.projects(), inUse, profile, otherKleins());
}

/**
 * The folder an action targets: a local chat's own (its worktree when it has
 * one), or the project's. Chats running on another machine have no folder
 * here to act on.
 */
async function dirFor(target: DirTarget): Promise<string> {
  const chat = target.chatId !== undefined ? store.chat(target.chatId) : undefined;
  const project = chat && chat.projectId === target.projectId
    ? store.chatProject(chat)
    : store.project(target.projectId);
  if (!project) throw new Error("That project no longer exists.");
  if (project.connectionId !== undefined || (chat !== undefined && connections.get(chat.connectionId).info.kind !== "local")) {
    throw new Error("This chat runs on another machine; its files aren't reachable from here.");
  }
  const dir = chatDir(chat, project);
  if (!(await tools.isDirectory(dir))) throw new Error(`${dir} no longer exists.`);
  return dir;
}

/**
 * What the window shows before the page paints, and at edges a resize
 * exposes before it repaints: the page's own background (styles.css:
 * `--strip`, which `body` is painted with).
 */
function windowBackground(settings: Settings, dark: boolean): string {
  const theme = findTheme(chromeState?.themes ?? themes.themes(), settings.colorTheme);
  const mode = themeMode(theme, dark ? "dark" : "light");
  return sidebarColor(theme[mode]!, mode);
}

/** The chat's background and text in the theme, for the window controls. */
function chatColors(settings: Settings, dark: boolean): { background: string; foreground: string } {
  const theme = findTheme(chromeState?.themes ?? themes.themes(), settings.colorTheme);
  return theme[themeMode(theme, dark ? "dark" : "light")]!;
}

/**
 * The native window controls (Windows) are painted over the top 40px.
 */
function titleBarOverlay(settings: Settings, dark: boolean): { color: string; symbolColor: string; height: number } {
  const chat = chatColors(settings, dark);
  return {
    color: chat.background,
    symbolColor: chat.foreground,
    height: 40,
  };
}

/**
 * Apply the theme settings to native chrome; the renderer's CSS follows
 * `prefers-color-scheme`. A colour theme in one mode only (Nord, say) sets it.
 */
function applyTheme(settings: Settings): void {
  if (hosting && client) client.send("chrome", windowState());
  const source = forcedMode(findTheme(chromeState?.themes ?? themes.themes(), settings.colorTheme)) ?? settings.theme;
  if (nativeTheme.themeSource !== source) nativeTheme.themeSource = source;
  if (window && !window.isDestroyed()) window.setBackgroundColor(windowBackground(settings, nativeTheme.shouldUseDarkColors));
  if (window && !window.isDestroyed() && process.platform === "win32") {
    try {
      window.setTitleBarOverlay(titleBarOverlay(settings, nativeTheme.shouldUseDarkColors));
    } catch {
      // No overlay on this platform.
    }
  }
}

function validBackdrop(input: unknown): BackdropSetting {
  return normalizeBackdrop(input);
}

/** Sanity-check settings arriving from the renderer before they are saved and acted on. */
function validSettings(input: unknown): Settings {
  const value = (input ?? {}) as Partial<Settings>;
  const pick = <K extends keyof Settings>(key: K, valid: (candidate: unknown) => boolean): Settings[K] =>
    valid(value[key]) ? (value[key] as Settings[K]) : DEFAULT_SETTINGS[key];
  const isString = (candidate: unknown) => typeof candidate === "string";
  const isBoolean = (candidate: unknown) => typeof candidate === "boolean";
  return {
    theme: pick("theme", (candidate) => candidate === "system" || candidate === "light" || candidate === "dark"),
    colorTheme: pick("colorTheme", (candidate) => typeof candidate === "string" && candidate !== "" && candidate.length < 300),
    backdrop: validBackdrop(value.backdrop),
    presets: normalizePresets(value.presets),
    pet: normalizePetSettings(value.pet),
    notifications: pick("notifications", isBoolean),
    notifyFinished: pick("notifyFinished", isBoolean),
    autoSummaries: pick("autoSummaries", isBoolean),
    notificationStyle: pick("notificationStyle", (candidate) => candidate === "island" || candidate === "system"),
    snoozeFor: pick("snoozeFor", isSnoozeFor),
    composerVimMode: pick("composerVimMode", isBoolean),
    censorSwearWords: pick("censorSwearWords", isBoolean),
    defaultMode: defaultChatMode(value.defaultMode),
    defaultEffort: pick("defaultEffort", (candidate) => candidate === null || isString(candidate)),
    editorCommand: pick("editorCommand", isString),
    terminalCommand: pick("terminalCommand", isString),
    checkpoints: pick("checkpoints", isBoolean),
    worktreeByDefault: pick("worktreeByDefault", isBoolean),
    computer: computerSettings(value.computer),
    autoPermission: normalizeAutoPermissionSettings(value.autoPermission),
    ...textModelSettings(value.textProvider, value.textModel),
    generatedTitles: pick("generatedTitles", isBoolean),
    composerSuggestions: pick("composerSuggestions", isBoolean),
    defaultModel: normalizeModelSelection(value.defaultModel),
    hiddenModels: normalizeHiddenModels(value.hiddenModels),
    pinnedModels: normalizePinnedModels(value.pinnedModels),
    telemetryEnabled: pick("telemetryEnabled", isBoolean),
    onboarded: pick("onboarded", isBoolean),
    mcpServers: Array.isArray(value.mcpServers)
      ? value.mcpServers
          .filter((server) => server !== null && typeof server === "object" && isString(server.name))
          .map((server) => ({
            name: server.name.trim(),
            enabled: server.enabled !== false,
            ...(isString(server.command) && server.command ? { command: server.command } : {}),
            ...(Array.isArray(server.args) ? { args: server.args.filter(isString) } : {}),
            ...(server.env && typeof server.env === "object" ? { env: server.env } : {}),
            // Kept even when blank, so a URL server left half done stays one.
            ...(isString(server.url) ? { url: server.url } : {}),
          }))
      : [],
  };
}

/**
 * Notification servers on Linux show no icon unless one is sent along (the
 * bundle icon covers macOS and Windows). Scaled down once: it travels as
 * pixels with every notification.
 */
let notificationIcon: NativeImage | null | undefined;

function appIcon(): NativeImage | undefined {
  if (notificationIcon === undefined) {
    const path = app.isPackaged ? join(process.resourcesPath, "icon.png") : join(here, "../build/icon.png");
    notificationIcon =
      process.platform === "linux" && existsSync(path)
        ? nativeImage.createFromPath(path).resize({ width: 128, height: 128 })
        : null;
  }
  return notificationIcon ?? undefined;
}

const approvalKey = ({ owner, requestId }: PendingApproval) => `${owner}:${requestId}`;

/** Closes the notification for one of `owner`'s approvals, or for all of them. */
function withdrawApprovals(owner: string, requestId?: string): void {
  const only = requestId !== undefined ? approvalKey({ owner, requestId }) : undefined;
  for (const [key, entry] of approvalNotifications) {
    if (entry.owner !== owner || (only !== undefined && key !== only)) continue;
    entry.close();
    approvalNotifications.delete(key);
  }
}

/**
 * Closes the approval notifications nothing waits on any more. Stopping a
 * turn or closing a chat drops its approvals without
 * an answer, and a critical notification would otherwise stay up for good.
 */
function keepApprovals(pending: readonly PendingApproval[]): void {
  const keep = new Set(pending.map(approvalKey));
  for (const [key, { close }] of approvalNotifications) {
    if (keep.has(key)) continue;
    close();
    approvalNotifications.delete(key);
  }
}

/** The pet frame a notification brought along, if it's a sensible PNG. */
function petIcon(bytes: unknown): NativeImage | undefined {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0 || bytes.length > 512 * 1024) return undefined;
  const image = nativeImage.createFromBuffer(Buffer.from(bytes));
  return image.isEmpty() ? undefined : image;
}

function notify(request: NotifyRequest): void {
  if (!store.settings().notifications) return;
  if (store.settings().notificationStyle === "island" && islandAvailable()) {
    void showIsland(request).then((shown) => {
      if (!shown) systemNotify(request);
    });
    return;
  }
  systemNotify(request);
}

/** Brings Klein forward on a chat's tab, from a notification. */
function focusTab(tabId: string): void {
  showWindow();
  send("klein:focus-tab", tabId);
}

function islandAvailable(): boolean {
  if (!islandSupported()) return false;
  island ??= new Island({
    preload: join(here, "island-preload.cjs"),
    page: join(here, "island.html"),
    blur: join(here, "island-blur.node"),
    onAction: islandAction,
  });
  return island.available;
}

/** Shows a notification on the island; false when it can't, for the system's instead. */
async function showIsland(request: NotifyRequest): Promise<boolean> {
  if (island === undefined) return false;
  const { approval } = request;
  const key = approval !== undefined ? approvalKey(approval) : `tab:${request.tabId}`;
  const kind = notifyKind(request);
  // Plain allow/deny on a running chat can be answered from the island; a
  // question opens Klein instead.
  const answerable =
    approval !== undefined
    && kind === "approval"
    && (live.has(approval.owner) || computer.owns(approval.requestId));
  const icon = petIcon(request.icon)?.toDataURL();
  const id = `island-${++islandSeq}`;
  if (approval !== undefined) withdrawApprovals(approval.owner, approval.requestId);
  const previous = islandIds.get(key);
  if (previous !== undefined) {
    island.withdraw(previous);
    islandToasts.delete(previous);
  }
  islandIds.set(key, id);
  islandToasts.set(id, { key, request });
  // Toasts that time out on the island are never reported back; don't hold on forever.
  if (islandToasts.size > 100) islandToasts.delete(islandToasts.keys().next().value!);
  const forget = () => {
    islandToasts.delete(id);
    if (islandIds.get(key) === id) islandIds.delete(key);
  };
  if (approval !== undefined) {
    const source = {};
    approvalNotifications.set(key, {
      owner: approval.owner,
      source,
      close: () => {
        island?.withdraw(id);
        forget();
      },
    });
  }
  const shown = await island.show(islandToast(request, id, answerable, icon));
  if (!shown) {
    forget();
    if (approval !== undefined) approvalNotifications.delete(key);
  }
  return shown;
}

function islandAction(id: string, action: IslandActionId): void {
  const entry = islandToasts.get(id);
  if (entry === undefined) return;
  islandToasts.delete(id);
  if (islandIds.get(entry.key) === id) islandIds.delete(entry.key);
  const { request } = entry;
  const { approval } = request;
  if (action === "open" || approval === undefined) {
    focusTab(request.tabId);
    return;
  }
  approvalNotifications.delete(entry.key);
  try {
    const result = respondPermission(approval.owner, approval.requestId, { behavior: action === "allow" ? "allow" : "deny", scope: "once" });
    void Promise.resolve(result).catch(() => {
      console.warn("klein island: could not answer the approval.");
      focusTab(request.tabId);
    });
  } catch (error) {
    console.warn("klein island: could not answer the approval.");
    focusTab(request.tabId);
  }
}

/**
 * The check a chat's approval can be remembered for, and the project to
 * remember it in: only on this computer, outside read-only chats, and run
 * from inside the chat's own folder.
 */
function projectCheck(chatId: string, request: PermissionRequest): { project: Project; command: string } | undefined {
  const chat = store.chat(chatId);
  if (chat === undefined || chat.mode === "read-only" || chat.connectionId !== LOCAL_CONNECTION_ID) return undefined;
  const project = store.chatProject(chat);
  const command = rememberableCheck(request);
  if (project === undefined || project.id === NO_PROJECT || project.connectionId !== undefined || command === undefined) return undefined;
  const folder = chat.execution?.cwd ?? chat.worktree?.path ?? project.path;
  if (request.cwd !== undefined) {
    const from = relative(folder, resolve(folder, request.cwd));
    if (from === ".." || from.startsWith(`..${sep}`) || isAbsolute(from)) return undefined;
  }
  return { project, command };
}

function allowedInProject(chatId: string, request: PermissionRequest): boolean {
  const check = projectCheck(chatId, request);
  return check !== undefined && check.project.allowedCommands?.includes(check.command) === true;
}

/** Answers a chat's permission request, or one of Klein Computer's own cards. */
function respondPermission(sessionId: string, requestId: string, response: PermissionResponse) {
  autoPermission?.recordUserResponse(live.get(sessionId)?.chatId, requestId, response);
  // Klein Computer's own cards are answered in Klein, not by the agent.
  if (computer.owns(requestId)) {
    const answer: PromptAnswer = response.behavior !== "allow" ? "deny" : response.scope === "session" ? "chat" : "allow";
    computer.respond(requestId, answer);
    return;
  }
  return requireLive(sessionId).session.respond(requestId, response);
}

function systemNotify(request: NotifyRequest): void {
  if (!Notification.isSupported()) return;
  const icon = petIcon(request.icon) ?? appIcon();
  const { approval } = request;
  const notification = new Notification({
    title: request.title,
    body: request.body,
    silent: false,
    urgency: request.urgency ?? "normal",
    // An approval waits for the user; it shouldn't time out like a toast.
    ...(request.urgency === "critical" ? { timeoutType: "never" as const } : {}),
    ...(icon !== undefined ? { icon } : {}),
  });
  const forget = () => {
    liveNotifications.delete(notification);
    if (approval !== undefined && approvalNotifications.get(approvalKey(approval))?.source === notification) {
      approvalNotifications.delete(approvalKey(approval));
    }
  };
  notification.on("click", () => {
    forget();
    focusTab(request.tabId);
  });
  notification.on("close", forget);
  notification.on("failed", forget);
  liveNotifications.add(notification);
  // Servers that keep a history may never report a close; don't hold on forever.
  if (liveNotifications.size > 50) liveNotifications.delete(liveNotifications.values().next().value!);
  if (approval !== undefined) {
    withdrawApprovals(approval.owner, approval.requestId);
    approvalNotifications.set(approvalKey(approval), { owner: approval.owner, source: notification, close: () => notification.close() });
  }
  notification.show();
}

/**
 * Since Electron 43 an open dialog with no `defaultPath` starts in Downloads
 * and the OS no longer remembers where the last one was left, so remember it
 * here: the folder around the last pick, or home before there is one.
 */
let lastDialogDir: string | undefined;

/**
 * The project's additional folders for an agent starting now: on this
 * computer, the ones still there (a server leaves out its own missing ones).
 */
/** A chat as a side question's copy of it needs it: where it runs, on what, and its session to fork. */
async function sideSource(chatId: string): Promise<SideSource> {
  const chat = store.chat(chatId);
  if (chat === undefined) throw new Error("That chat no longer exists.");
  const project = store.chatProject(chat);
  if (project === undefined) throw new Error("This chat's project is gone.");
  const connection = connections.get(chat.connectionId);
  const local = connection.info.kind === "local";
  const cwd = chatDir(chat, project);
  if (chat.worktree !== undefined && local && !(await tools.isDirectory(cwd))) {
    throw new Error(`This chat's worktree is gone (${cwd}).`);
  }
  // The running session's id is the one its agent writes to now.
  let nativeSessionId = chat.nativeSessionId;
  for (const entry of live.values()) {
    if (entry.chatId === chat.id && entry.session.nativeSessionId !== undefined) nativeSessionId = entry.session.nativeSessionId;
  }
  // A fork's first prompt hasn't gone out yet: its session doesn't know the conversation.
  if (chat.forkContext !== undefined) nativeSessionId = undefined;
  if (nativeSessionId === undefined && chat.transcript.length === 0) {
    throw new Error("Nothing has been said in this chat yet.");
  }
  return {
    connection,
    provider: chat.provider,
    cwd,
    additionalDirectories: await projectFolders(project, local),
    ...(chat.pickedModel !== undefined ? { model: chat.pickedModel } : {}),
    ...(chat.account !== undefined ? { account: chat.account } : {}),
    ...(typeof chat.effort === "string" ? { effort: chat.effort } : {}),
    ...(chat.fastMode !== undefined ? { fastMode: chat.fastMode } : {}),
    ...(nativeSessionId !== undefined ? { nativeSessionId } : {}),
    transcript: chat.transcript,
  };
}

/** A pet's folder and its scratch folder, made again if they went missing. */
async function petStudioFolders(folder: string): Promise<string[]> {
  const folders = [join(pets.dir, folder), join(pets.dir, HATCHERY, folder)];
  await Promise.all(folders.map((path) => mkdir(path, { recursive: true }).catch(() => undefined)));
  return folders;
}

/** Codex's hatch-pet skill: Codex's own copy, else the one the ChatGPT app ships. */
async function hatchPetSkill(): Promise<string | undefined> {
  const codexHome = process.env["CODEX_HOME"] ?? join(app.getPath("home"), ".codex");
  const candidates = [
    join(codexHome, "skills", "hatch-pet"),
    join(codexHome, "vendor_imports", "skills", "skills", ".curated", "hatch-pet"),
    ...(process.platform === "linux" ? ["/usr/lib/chatgpt/resources/skills/skills/.curated/hatch-pet", "/opt/ChatGPT/resources/skills/skills/.curated/hatch-pet"] : []),
    ...(process.platform === "darwin" ? ["/Applications/ChatGPT.app/Contents/Resources/skills/skills/.curated/hatch-pet"] : []),
    ...(process.platform === "win32" && process.env["LOCALAPPDATA"] !== undefined
      ? [join(process.env["LOCALAPPDATA"], "Programs", "ChatGPT", "resources", "skills", "skills", ".curated", "hatch-pet")]
      : []),
  ];
  for (const path of candidates) {
    if (await stat(join(path, "SKILL.md")).then((info) => info.isFile(), () => false)) return path;
  }
  return undefined;
}

async function projectFolders(project: Project, local: boolean): Promise<string[]> {
  const folders = project.additionalFolders ?? [];
  if (!local || folders.length === 0) return folders;
  const present = await Promise.all(folders.map((folder) => tools.isDirectory(folder)));
  return folders.filter((_, at) => present[at]);
}

/**
 * Parented to the window that asked, so the chooser is modal over it — on
 * Hyprland it floats on Klein instead of tiling beside it as a stray window.
 */
async function showOpenDialog(parent: KleinWindow | null | undefined, options: OpenDialogOptions): Promise<string[]> {
  if (hosting) return requireClient().call("open", options);
  const settings = { defaultPath: lastDialogDir ?? app.getPath("home"), ...options };
  const result =
    parent && !parent.isDestroyed()
      ? await dialog.showOpenDialog(parent, settings)
      : await dialog.showOpenDialog(settings);
  const first = result.canceled ? undefined : result.filePaths[0];
  if (first === undefined) return [];
  lastDialogDir = dirname(first);
  return result.filePaths;
}

/** Prompts without a speed choice (e.g. from a phone) follow the chat, then Codex's own default. */
function chatSpeed(chat: ChatRecord | undefined, requested: unknown): { fastMode?: boolean } {
  if (chat?.provider !== "codex") return {};
  const fastMode = typeof requested === "boolean" ? requested : chat.fastMode;
  return typeof fastMode === "boolean" ? { fastMode } : {};
}

type MobilePrompt = Parameters<NonNullable<SessionSource["prompt"]>>[1]
  | Parameters<NonNullable<SessionSource["handoff"]>>[1];

/** Import uploads before starting a replacement. The phone addresses the chat,
 * while the desktop and its tools address the particular agent running it. */
async function promptFromPhone(host: SessionHost, params: MobilePrompt) {
  const previous = host.session;
  const parts = typeof params.input === "string" ? undefined : params.input;
  const text = typeof params.input === "string" ? params.input : parts!.filter((part) => part.type === "text").map((part) => part.text).join("\n");
  const paths = parts?.flatMap((part) => part.type === "file" || part.type === "image" ? [part.path] : []) ?? [];
  const files = paths.length > 0 ? await attachments.importPaths(host.id, paths) : [];
  try {
    if (host.hasAcceptedTurn(params.turnId)) return { turnId: params.turnId, deduped: true };
    if (previous !== host.session || mobileSessions.get(host.id) !== host) {
      throw new Error("The agent changed while sending. Check the thread and try again.");
    }
    let sessionId = previous.id;
    if ("provider" in params) {
      const chat = store.chat(host.id);
      if (!chat || chat.provider !== params.from || chat.connectionId !== LOCAL_CONNECTION_ID) {
        throw new Error("This chat or its agent changed. Pick the new agent again.");
      }
      const result = await startSession({
        projectId: chat.projectId, connectionId: chat.connectionId, chatId: chat.id,
        provider: params.provider,
        ...(host.permissionMode !== undefined ? { mode: host.permissionMode } : {}),
        ...(params.model !== undefined ? { model: params.model } : {}),
        handoff: { sessionId, hasAttachments: files.length > 0 },
      });
      sessionId = result.sessionId;
      // The tab has its own timeline. Route subsequent events to it immediately.
      send("klein:chat-changed", {
        chatId: chat.id,
        handoff: { previousSessionId: previous.id, result: {
          ...result, transcript: [], effort: params.options?.reasoningEffort ?? null,
          ...(params.model !== undefined ? { model: params.model } : {}),
        } },
      });
    }
    const accepted = await promptSession(sessionId, {
      text, attachments: files, turnId: params.turnId, effort: params.options?.reasoningEffort, fastMode: params.options?.fastMode,
    }, "mobile", host, params.options?.keepQueueHeld === true);
    // A workspace snapshot updates search, but only tabs appear in the sidebar.
    // Reveal accepted prompts, including follow-ups to previously closed chats.
    const chat = store.chatSummary(host.id);
    const record = store.chat(host.id);
    const project = record && store.chatProject(record);
    if (chat && project && live.get(sessionId)?.chatId === chat.id) {
      send("klein:open-chat", { chat, project, backgroundSessionId: sessionId });
    }
    return accepted;
  } finally {
    // The phone retains its original uploads on failure. Release any staged
    // copies that the prompt did not commit to this chat.
    for (const file of files) await attachments.discard(host.id, file).catch(() => undefined);
  }
}

/** A paired computer changes the words of a prompt it queued here. */
async function replaceFromPhone(host: SessionHost, turnId: string, input: UserInput): Promise<boolean> {
  const entry = [...live.values()].find((item) => item.session === host.session);
  const before = entry?.pending.get(turnId);
  if (entry === undefined || before === undefined) return false;
  const text = typeof input === "string" ? input : input.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
  return replaceQueued(entry, turnId, { text, attachments: before.attachments ?? [] });
}

/** Whether something needs an agent that has nothing to do. `stuck`: it can't go on here, so what it holds is no reason. */
function agentNeeded(entry: Live, stuck = false): boolean {
  const { session, chatId } = entry;
  const chat = store.chat(chatId);
  const connection = connections.get(entry.connectionId).info;
  return quitPhase !== "running" || transitioning || !rendererBootstrapped || handoff.paused
    || live.get(session.id) !== entry || (entry.holds === true && !stuck)
    || connection.kind !== "local"
    || !movable(chatId) || entry.before.size > 0
    || movingMachines.has(chatId) || machines.state.data.pending.some((move) => move.chatId === chatId)
    || (!stuck && (mobileSessions.get(chatId)?.subscriberCount ?? 0) > 0)
    || threads.expects(chatId) || computer.holds(chatId)
    // Nothing to resume, or not yet; or a conversation its next prompt still has to carry.
    || chat === undefined || chat.nativeSessionId === undefined
    // Claude Code only says which session it resumed with its first turn.
    || (session.nativeSessionId ?? chat.nativeSessionId) !== chat.nativeSessionId
    || chat.transcript.length === 0 || chat.forkContext !== undefined || chat.sharedSession === true || chat.petStudio !== undefined
    // It would come back in another mode, or on another model.
    || (entry.reportedMode !== undefined && entry.reportedMode !== chat.mode)
    || (entry.reportedModel !== undefined && entry.reportedModel !== chat.pickedModel);
}

/** Ends an agent whose chat starts it again when it is opened or sent to. */
function endAgent(entry: Live): void {
  const { session, chatId } = entry;
  entry.replaced = true;
  live.delete(session.id);
  // A phone's next prompt starts the agent again, rather than reach this one.
  mobileSessions.receive(chatId, session, {
    type: "session.ended", provider: session.provider, sessionId: session.id,
    timestamp: Date.now(), reason: "closed", raw: undefined,
  });
  const gone = endSession(entry).finally(() => {
    if (ending.get(chatId) === gone) ending.delete(chatId);
  });
  ending.set(chatId, gone);
}

/** The pages look at the accounts again. `moved` are chats that run on another one from their next message on. */
function tellAccounts(moved?: { sessionIds: string[]; account: string }): void {
  send("klein:accounts", { signIn: accountSignIns.state, changed: true, ...(moved !== undefined ? { moved } : {}) } satisfies AccountsUpdate);
}

/** This chat's agent runs on that account from its next message on. */
async function useAccount(entry: Live, account: string): Promise<void> {
  if (entry.session.useAccount === undefined) throw new Error("This chat started before the account was added. Try again in a moment.");
  await entry.session.useAccount(account);
}

/** The account chats of this provider run on, but for those with one picked in them. */
async function preferAccount(provider: ProviderId, account: string): Promise<void> {
  await core.preferProviderAccount(provider, account);
  const sessionIds: string[] = [];
  for (const { session, chatId, connectionId } of live.values()) {
    if (session.provider !== provider || connectionId !== LOCAL_CONNECTION_ID || store.chat(chatId)?.account !== undefined) continue;
    if (session.useAccount === undefined) continue;
    await session.useAccount(account);
    sessionIds.push(session.id);
  }
  tellAccounts({ sessionIds, account });
}

/** Chats the window was asked to let go of, for their agents to start again on the accounts there are now. */
const renewing = new Map<string, Live>();

/** The accounts of a provider changed. Its agents here only know the ones from before, so each starts again once that costs nothing. */
function renewAgents(provider: ProviderId): void {
  for (const entry of live.values()) {
    if (entry.session.provider !== provider || entry.connectionId !== LOCAL_CONNECTION_ID) continue;
    entry.oldAccounts = true;
    void renewAgent(entry);
  }
}

async function renewAgent(entry: Live): Promise<void> {
  const { session, chatId } = entry;
  const stuck = entry.outOfUsage === true;
  if (entry.oldAccounts !== true || renewing.has(session.id) || agentNeeded(entry, stuck)) return;
  // What it left running goes on. It is looked at again after its next turn.
  if (!stuck && (session.provider === "claude" || session.provider === "codex")
    && !(releasable(session.provider) && await nothingToLose(session, store.chat(chatId)!.nativeSessionId!).catch(() => false))) return;
  if (agentNeeded(entry, stuck) || renewing.has(session.id)) return;
  renewing.set(session.id, entry);
  sessionEvents.flush();
  send("klein:agent-idle", { sessionId: session.id, messages: store.chat(chatId)!.transcript.length, unseenSince: Date.now(), renew: true });
}

/** The window let go of the chat, or keeps it. A prompt that arrived since keeps its agent. */
function releaseRenewed(entry: Live, agreed: boolean): boolean {
  renewing.delete(entry.session.id);
  const stuck = entry.outOfUsage === true;
  if (!agreed || agentNeeded(entry, stuck)) return false;
  const retryPrompt = entry.retryPrompt ?? entry.lastPrompt;
  if (stuck && retryPrompt !== undefined) retryPrompts.set(entry.chatId, retryPrompt);
  endAgent(entry);
  return true;
}

/** Tests of the whole app can't wait half an hour. */
const idleAgentMs = (!app.isPackaged && Number(process.env["KLEIN_TEST_IDLE_AGENT_MS"])) || IDLE_AGENT_MS;

/** Ends agents nobody has used for a while; their chats start them again when they are opened or sent to. */
const idleAgents = new IdleAgents<Live>({
  agents: () => live.values(),
  needed: (entry) => !releasable(entry.session.provider) || agentNeeded(entry),
  spare: (entry) => nothingToLose(entry.session, store.chat(entry.chatId)!.nativeSessionId!),
  ask: ({ session, chatId }) => {
    sessionEvents.flush();
    send("klein:agent-idle", {
      sessionId: session.id, messages: store.chat(chatId)!.transcript.length, unseenSince: Date.now() - idleAgentMs,
    });
  },
  end: endAgent,
  idleMs: idleAgentMs,
});

/** The checklist a prompt took along: it is given only once, so a queued prompt with new words still needs it. */
const checklistSent = new WeakMap<TranscriptMessage, string>();

/** A prompt as the agent gets it (`told`), and as the transcript keeps it. */
function writePrompt(
  entry: Live,
  prompt: Pick<PromptInput, "text" | "attachments">,
  extra: PromptInput,
  checklist: string | undefined,
): { told: string; message: TranscriptMessage } {
  const references = Array.isArray(extra.references)
    ? extra.references.filter(isReference)
    : [];
  // Threads it refers to go ahead of it, as their latest messages.
  const threads = threadContext(references.filter(isThreadReference), store, entry.chatId);
  const mentions = mentionContext(references, entry.threadMcp && store.chat(entry.chatId)?.startedBy === undefined);
  const prefix = [threads, mentions, checklist].filter(Boolean).join("\n\n");
  const told = prefix ? `${prefix}\n\n${prompt.text}` : prompt.text;
  // The transcript keeps what was typed; quoted replies ride alongside, not as `> ` lines.
  const shown = typeof extra.shown === "string" ? extra.shown.trim() : prompt.text;
  const message: TranscriptMessage = {
    role: "user",
    text: shown,
    ...(prompt.attachments.length > 0 ? { attachments: prompt.attachments } : {}),
    ...(references.length > 0 ? { references } : {}),
    // A command typed as `/name args` reached the agent expanded; a fork needs that.
    ...(told !== withQuotes(shown, references) ? { sent: told } : {}),
    ...(isMessageOrigin(extra.from) ? { from: { ...(extra.from.chatId !== undefined ? { chatId: extra.from.chatId } : {}), title: extra.from.title.slice(0, 200), ...(extra.from.report === true ? { report: true } : {}) } } : {}),
  };
  if (checklist !== undefined) checklistSent.set(message, checklist);
  return { told, message };
}

/** Keep a queued prompt from starting while its words are changed in the window, or let it go. False: not queued any more. */
async function holdQueued(sessionId: string, turnId: string, held: boolean): Promise<boolean> {
  const entry = requireLive(sessionId);
  // Its files may still be on their way to the server; it is queued after them.
  if (held) await entry.preparing.get(turnId)?.done;
  const queued = await entry.session.holdQueued(turnId, held);
  if (held && queued) (entry.editing ??= new Set()).add(turnId);
  else entry.editing?.delete(turnId);
  return queued;
}

/** Give a queued prompt other words at its place in the queue; its files go as they were. False: not queued any more. */
async function replaceQueued(entry: Live, turnId: string, input: unknown): Promise<boolean> {
  const { session, chatId } = entry;
  const prompt = await attachments.validatePrompt(chatId, input);
  const queued = session.queuedTurns.find((turn) => turn.turnId === turnId);
  if (queued === undefined) return false;
  const before = entry.pending.get(turnId);
  const { told, message } = writePrompt(entry, prompt, input as PromptInput, before && checklistSent.get(before));
  // Files keep the paths they were queued with: on a server those are its own copies.
  const files = typeof queued.input === "string" ? [] : queued.input.filter((part) => part.type !== "text");
  const native: UserInput = files.length === 0 ? told : [...(told ? [{ type: "text" as const, text: told }] : []), ...files];
  // First, so the turn.queued that says it changed already carries the new words.
  entry.pending.set(turnId, message);
  const restore = () => {
    if (entry.pending.get(turnId) !== message) return;
    if (before !== undefined) entry.pending.set(turnId, before);
    else entry.pending.delete(turnId);
  };
  try {
    const host = mobileSessions.get(chatId);
    const replaced = await (host?.session === session
      ? host.replaceQueued(turnId, native, transcriptInput(message))
      : session.replaceQueued(turnId, native));
    if (replaced) entry.editing?.delete(turnId);
    else restore();
    return replaced;
  } catch (error) {
    restore();
    throw error;
  }
}

async function promptSession(
  sessionId: string, input: unknown, source?: "desktop" | "mobile", host?: SessionHost, keepQueueHeld = false,
) {
  const entry = requireLive(sessionId);
  const { session, chatId } = entry;
  const prompt = await attachments.validatePrompt(chatId, input);
  if (entry.replaced) throw new Error("This chat has switched agents. Try sending again.");
  if (host !== undefined && typeof (input as PromptInput)?.turnId === "string" && host.hasAcceptedTurn((input as PromptInput).turnId!)) {
    return { turnId: (input as PromptInput).turnId!, deduped: true };
  }
  if (prompt.attachments.length > 0) requireAttachments(sessionId);
  const extra = (input ?? {}) as PromptInput;
  const turnId = typeof extra.turnId === "string" ? extra.turnId : randomUUID();
  // `null` is Auto: the agent puts back its own default if a level was set before.
  const effort = typeof extra.effort === "string" || extra.effort === null ? extra.effort : undefined;
  const chat = store.chat(chatId);
  // The user talking to an archived chat (from a phone, say) brings it back. An agent's message doesn't.
  if (chat?.archived === true && extra.from === undefined) {
    archiveChat(chatId, false);
    sendWorkspace();
  }
  const speed = chatSpeed(chat, extra.fastMode);
  // Checklist context: injected for non-MCP providers (Cursor/remote) or when the user edited the checklist.
  const { told, message: pendingMessage } = writePrompt(entry, prompt, extra, checklists.promptContextFor(chatId, { hasMcp: entry.checklistMcp }));
  const connection = connections.get(entry.connectionId);
  let remotePaths: string[] | undefined;
  let finishPrep: (() => void) | undefined;
  let prep: { done: Promise<void>; canceled: boolean } | undefined;
  if (connection.info.kind === "remote" && prompt.attachments.length > 0) {
    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    prep = { done, canceled: false };
    finishPrep = () => {
      if (entry.preparing.get(turnId) === prep) entry.preparing.delete(turnId);
      resolveDone();
    };
    entry.preparing.set(turnId, prep);
    entry.pending.set(turnId, pendingMessage);
    try {
      remotePaths = await Promise.all(
        prompt.attachments.map(async (attachment) => {
          const bytes = await readFile(attachment.path);
          if (prep!.canceled) return "";
          return connection.upload(uploadName(attachment), bytes);
        }),
      );
    } catch (error) {
      entry.pending.delete(turnId);
      finishPrep();
      throw error;
    }
    if (prep.canceled) {
      finishPrep();
      return { turnId };
    }
  }
  // A fork or handoff is consumed by the first accepted prompt, after any uploads.
  // Keep the prefix out of the transcript and of future handoffs.
  const context = store.chat(chatId)?.forkContext;
  if (entry.handoffFrom && context) pendingMessage.handoff = { from: entry.handoffFrom, to: session.provider };
  const nativeInput = toUserInput({ ...prompt, text: (context ?? "") + told }, remotePaths);
  entry.pending.set(turnId, pendingMessage);
  // The turn's failure is surfaced via the turn.failed event; swallow the
  // rejection so it doesn't become an unhandled rejection in the main process.
  const turnOptions = {
    turnId,
    ...(effort !== undefined ? { reasoningEffort: effort } : {}),
    ...speed,
    // Another chat's message isn't the user saying to go on with what they stopped.
    ...(keepQueueHeld || pendingMessage.from !== undefined ? { keepQueueHeld: true } : {}),
  };
  try {
    const accepted = host?.prompt(turnId, nativeInput, turnOptions, transcriptInput(pendingMessage));
    if (!host) void resultOnly(session.prompt(nativeInput, turnOptions)).catch(() => undefined);
    delete entry.handoffFrom;
    delete entry.retryPrompt;
    entry.lastPrompt = {
      input: nativeInput, turnId, ...speed, ...(effort !== undefined ? { reasoningEffort: effort } : {}),
    };
    // Reopen the chat with the choices used for its last prompt.
    store.updateChat(chatId, { effort: effort ?? null, ...speed });
    if (context !== undefined) store.clearForkContext(chatId);
    attachments.commit(chatId, prompt);
    // Only the desktop composer and paired mobile entry points supply a source.
    // Agent-created threads and automatic machine resumes share this function.
    if (source && !accepted?.deduped) analytics.submitted(source);
    return accepted ?? { turnId };
  } catch (error) {
    entry.pending.delete(turnId);
    throw error;
  } finally {
    finishPrep?.();
  }
}

// Keep rich errors visible to the requesting window without sending
// failures to Electron's default rejected-handler log.
const windowIpc: WindowIpc = nativeIpc ?? {
  handle: (channel, listener) => electronIpc.handle(channel, (event, ...args) => ipcReply(() => listener(event, ...args))),
  on: electronIpc.on.bind(electronIpc),
  removeListener: electronIpc.removeListener.bind(electronIpc),
};

/** What only a native window asks for: its web pages, and links, which a page opened by itself. */
function registerNativeIpc(ipc: NativeIpc): void {
  surfaces.register(ipc);
  ipc.on("window:open-url", (_event, url: unknown) => {
    if (typeof url === "string" && /^https?:\/\//i.test(url)) void shell.openExternal(url);
  });
}

function registerPanelBrowserIpc(): void {
  const ipcMain = windowIpc;
  ipcMain.handle("panel-browser:open", (_event, { id, url }: { id: string; url: string }) =>
    panelBrowsers.open(String(id), String(url ?? "")),
  );
  ipcMain.on("panel-browser:place", (_event, { id, bounds }: { id: string; bounds: unknown }) => {
    const box = bounds as Record<string, unknown> | null;
    const valid =
      box !== null &&
      typeof box === "object" &&
      ["x", "y", "width", "height"].every((key) => typeof box[key] === "number" && Number.isFinite(box[key]));
    panelBrowsers.place(
      String(id),
      valid ? { x: box.x as number, y: box.y as number, width: box.width as number, height: box.height as number } : null,
    );
  });
  ipcMain.handle(
    "panel-browser:act",
    (_event, { id, action, url }: { id: string; action: string; url?: string }) => {
      const actions = ["navigate", "back", "forward", "reload", "stop", "external", "devtools"] as const;
      const known = actions.find((entry) => entry === action);
      if (known === undefined) throw new Error("Unknown browser action.");
      return panelBrowsers.act(String(id), known, typeof url === "string" ? url : undefined);
    },
  );
  ipcMain.on("panel-browser:close", (_event, { id }: { id: string }) => panelBrowsers.close(String(id)));
}

function registerWindowIpc(): void {
  const ipcMain = windowIpc;
  const dictation = new Dictation();
  ipcMain.handle("dictation:prepare", () => dictation.prepare());
  ipcMain.handle("dictation:transcribe", (_event, samples: unknown) => dictation.transcribe(samples));
  ipcMain.on("dictation:recording", (event, recording: unknown) => {
    if (event.sender !== window?.webContents || event.senderFrame !== event.sender.mainFrame) return;
    void dictationAudio.setRecording(recording === true);
  });
  ipcMain.on("dictation:cancel", () => dictation.cancel());
  ipcMain.handle("window:reload", () => refreshWindow("reload"));
  ipcMain.handle("window:restart", () => refreshWindow("restart"));
  ipcMain.handle("window:ready", () => workspace ? workspace.call("ready") : handoff.resume());
  if (nativeIpc) registerNativeIpc(nativeIpc);
  else registerPanelBrowserIpc();
  // Menu accelerators are handled before the page sees a key; while the user types into a
  // taken-over agent desktop, ctrl+w is for the app there, not for closing Klein's tab.
  ipcMain.on("computer:capture-keys", (event, { capture }: { capture?: boolean }) =>
    event.sender.setIgnoreMenuShortcuts(capture === true),
  );
  ipcMain.handle("update:install", () => restartToUpdate());
  ipcMain.handle("cli:install", async () => {
    const result = await installCli({
      platform: process.platform,
      home: homedir(),
      env: process.env,
      execPath: process.execPath,
      appPath: app.getAppPath(),
    });
    return { ...result, message: describeInstall(result) };
  });
  ipcMain.handle("update:check", () => updates.check());
  ipcMain.handle(
    "app:about",
    (): AboutInfo => ({ version: app.getVersion(), electron: process.versions.electron, update: updates.status }),
  );
  ipcMain.handle("app:quit", () => app.quit());
  ipcMain.handle("app:report-issue", () => shell.openExternal(issueDraftUrl(app.getVersion(), process.platform)));
  // Keep mail links out of the general external link handler. The renderer
  // cannot supply a recipient, body, URL or attachments to this action.
  ipcMain.handle("app:feedback", () => shell.openExternal(`mailto:${SUPPORT_EMAIL}?subject=Klein%20feedback`));
}

/** Keep the old binding until both the destination checkout and agent exist. */
interface Relocation {
  check(): void;
  commit(): ChatRecord;
}
const movingMachines = new Set<string>();

function movable(chatId: string) {
  const entry = [...live.values()].find((item) => item.chatId === chatId);
  const hosted = mobileSessions.get(chatId);
  if (starting.has(chatId) || restoring.has(chatId) || (hosted?.live && !hosted.handoffReady) ||
    entry && (entry.replaced || entry.turns.size || entry.pending.size || entry.preparing.size || entry.approvals.size ||
       entry.background.size || busy(entry.session))) return false;
  return !store.chatRecords().some((chat) => chat.startedBy === chatId && chatActivity(chat.id).running);
}

async function moveToMachine({ chatId, connectionId, action, resume, identity: queuedIdentity }: MachineMove & { identity?: string }) {
  const remove = () => { machines.state.data.pending = machines.state.data.pending.filter((p) => p.chatId !== chatId); };
  if (action === "cancel") {
    if (movingMachines.has(chatId)) throw new Error("The transfer is already running.");
    remove();
    await machines.state.save();
    machines.emit();
    return { chatId };
  }
  if (!["move", "fork", "after", "recover"].includes(action)) throw new Error("Unknown transfer action.");
  await ending.get(chatId);
  const recover = action === "recover";
  const current = store.chat(chatId);
  if (!current || current.archived || current.projectId === NO_PROJECT || current.petStudio) throw new Error("Choose a project chat to move.");
  if (current.sharedSession && action !== "fork" && !recover) throw new Error("Fork a shared session to continue it on another machine.");
  if (recover && (connectionId !== LOCAL_CONNECTION_ID || resume || connections.get(current.connectionId).info.status === "connected")) {
    throw new Error("Recovery is for an offline chat. Fork a connected chat instead.");
  }
  if (movingMachines.has(chatId)) throw new Error("A transfer is already running.");
  const dest = connections.require(connectionId).info;
  if (connectionId === current.connectionId) throw new Error("Choose another computer.");
  if (!recover) machines.assertChat(current);
  machines.assertIdentity(connectionId, queuedIdentity);
  const identity = machines.identity(connectionId);
  if (action === "after" && !movable(chatId)) {
    remove();
    machines.state.data.pending.push({ chatId, connectionId, ...(identity && { identity }), ...(resume && { resume }) });
    await machines.state.save();
    machines.emit();
    return { chatId };
  }
  if (!recover && !movable(chatId)) throw new Error("Finish this turn and its subthreads first, or choose to move it after the turn.");
  if (!recover && ([...detached.values()].some((item) => item.chatId === chatId) ||
    (current.hostedSessionId && !live.has(current.hostedSessionId)))) {
    throw new Error("Reconnect and open the original chat before transferring so Klein can check its latest turn.");
  }
  const original = [...live.values()].find((entry) => entry.chatId === chatId);
  const count = original?.turnCount;
  const mode = current.mode ?? store.settings().defaultMode;
  const previous = current.connectionId;
  const provider = current.provider;
  const pid = current.projectId;
  const check = () => {
    machines.assertIdentity(connectionId, identity);
    if (!recover) machines.assertChat(current);
    const latest = store.chat(chatId);
    if (latest !== current || latest.archived || latest.connectionId !== previous || latest.provider !== provider ||
        latest.projectId !== pid || (latest.mode ?? store.settings().defaultMode) !== mode || (!recover && !movable(chatId)) ||
        [...live.values()].find((item) => item.chatId === chatId) !== original || original?.turnCount !== count) {
      throw new Error("The chat changed while preparing the destination. The original chat is still in place.");
    }
  };
  movingMachines.add(chatId);
  let release: (() => void) | undefined;
  try {
    const placement = await machines.place({ machine: dest.id, provider, mode, origin: recover ? LOCAL_CONNECTION_ID : previous, compute: true, background: false });
    release = placement.release;
    await original?.chain;
    check();
    const source = machines.source(pid, chatId);
    const isolated = recover ? undefined : await machines.isolate(source, dest.id, current.title);
    const link = isolated?.link ?? await machines.recover(current);
    const prior = current.execution && machines.state.data.workspaces.find((w) => w.id === current.execution!.id);
    // Returning home still reviews against the original files, never silently
    // replacing an existing working copy or chaining patches through old hosts.
    if (prior) {
      link.origin = prior.origin;
      link.originCwd = prior.originCwd;
      if (prior.originIdentity) link.originIdentity = prior.originIdentity;
      else delete link.originIdentity;
      link.base = prior.base ?? prior.workspace.tree;
    }
    const timeline = await readTimeline(current);
    const prefix = providerHandoffText(current.transcript, timeline?.items);
    const fork = action === "fork" || recover;
    const newId = fork ? randomUUID() : chatId;
    const project = store.project(pid);
    if (!project) throw new Error("The project no longer exists.");
    const { connectionId: _id, additionalFolders: _dirs, ...rest } = project;
    const target: Project = { ...rest, path: link.workspace.cwd, ...(dest.kind === "remote" && { connectionId: dest.id }) };
    const context = prefix + (recover ? "[Offline recovery. The original worker may still be running. Files and messages may be missing. Do not repeat external actions without confirmation.]\n\n" :
      "[Klein moved this conversation into its own worktree of the project. Use the current working directory. Verify prior results before repeating any operations.]\n\n");
    const request: StartSessionRequest = { projectId: pid, provider, connectionId, mode, ...(current.pickedModel && { model: current.pickedModel }) };
    check();
    const result = await startIn(request, target, fork ? undefined : current, newId, undefined, undefined, undefined, undefined, link, {
      check,
      commit: () => {
        if (fork) {
          const record = store.createChat({ id: newId, connectionId, projectId: pid, provider, title: current.title + (recover ? " (recovered)" : " (fork)"),
            forkedFrom: chatId, transcript: [...current.transcript], forkContext: context });
          store.updateChat(newId, {
            ...(current.effort !== undefined && { effort: current.effort }),
            ...(current.fastMode !== undefined && { fastMode: current.fastMode }),
          });
          checklists.clone(chatId, newId);
          return record;
        }
        if (original) {
          original.replaced = true;
          void closeSession(original.session.id);
        }
        void sides.closeChat(chatId);
        return store.relocateChat(chatId, connectionId, context);
      },
    });
    if (fork && timeline) await timelines.write(newId, timeline.items, timeline.userOffset).catch(() => {});
    machines.bind(link, newId);
    if (isolated) {
      const report = { ...isolated.report, ...await setUpWorktree(link, newId, isolated.command) };
      // Without an open tab, the chat says it once it is opened.
      unseenSetups.set(newId, { report });
      if (!fork) result.setup = report;
    }
    if (!fork) remove();
    await machines.state.save();
    sendWorkspace();
    machines.emit();
    const summary = store.summary(newId)!;
    if (!fork) send("klein:chat-changed", { chatId, relocation: { result, label: dest.label } });
    if (fork || !original) send("klein:open-chat", { chat: summary, project, backgroundSessionId: result.sessionId });
    if (resume) {
      await promptSession(result.sessionId, {
        text: "Continue the remaining work from the last checkpoint. Verify what is already done and avoid repeating external actions.",
        attachments: [], turnId: randomUUID(), from: { title: "Klein", report: true },
      });
    }
    return { chatId: newId, result };
  } finally { release?.(); movingMachines.delete(chatId); }
}

function checkPendingTransfers() {
  for (const intent of machines.state.data.pending) {
    if (intent.error || movingMachines.has(intent.chatId) || !movable(intent.chatId)) continue;
    void moveToMachine({ ...intent, action: "move" }).catch(async (error) => {
      intent.error = error instanceof Error ? error.message : String(error);
      machines.emit();
      await machines.state.save().catch(() => {});
    });
  }
}

async function chooseArtifact(name: string): Promise<string | undefined> {
  if (hosting) return requireClient().call("saveArtifact", name);
  if (!window || window.isDestroyed()) return undefined;
  const { canceled, filePath } = await dialog.showSaveDialog(window, { defaultPath: basename(name), title: "Save command artifact" });
  return canceled ? undefined : filePath;
}

/** Asked by the system, where nothing on the page can answer or cover it. */
async function askHere(message: string, detail: string, action: string): Promise<boolean> {
  const options = { type: "warning" as const, message, detail, buttons: ["Cancel", action], defaultId: 0, cancelId: 0 };
  const answer = hosting ? await requireClient().call<{ response: number }>("confirm", options)
    : window && !window.isDestroyed() ? await dialog.showMessageBox(window, options) : undefined;
  return answer?.response === 1;
}

const pairedAccess = (): PairedAccess => ({
  work: machines.settings.hostCompute, screen: store.remoteControl(), agents: store.pairedAgents(),
});

function registerIpc(): void {
  const ipcMain = hosting ? handlers : windowIpc;
  ipcMain.handle("machines:call", machineHandlers(machines, {
    move: moveToMachine,
    download: async (params) => {
      const path = await chooseArtifact(params.path.split("/").at(-1) ?? "download");
      if (path) await writeFile(path, await machines.download(params), { mode: 0o600 });
      return path;
    },
    artifact: async (params) => {
      const path = await chooseArtifact(params.name);
      if (path) await writeFile(path, await machines.artifact(params), { mode: 0o600 });
      return path;
    },
  }, dirFor));
  ipcMain.handle("app:bootstrap", async (): Promise<Bootstrap> => {
    await loginEnv;
    return bootstrap();
  });
  ipcMain.handle("providers:detect", async (_event, { connectionId }: { connectionId: string }) => {
    if (connectionId === LOCAL_CONNECTION_ID) await ensureLoginShellEnv();
    return connections.get(connectionId).detect();
  });
  ipcMain.handle("agent-setup:state", () => agentSetup.state);
  ipcMain.handle("agent-setup:start", (_event, request: AgentSetupRequest) => agentSetup.start(request));
  ipcMain.handle("agent-setup:stop", () => agentSetup.stop());
  ipcMain.handle("agent-setup:signed-in", (_event, { provider }: { provider: ProviderId }) => agentSetup.signedIn(provider));
  ipcMain.handle("agent-setup:forget", () => core.clearProviderDetectionCache());

  ipcMain.handle("projects:add", async (event): Promise<Project | null> => {
    const [path] = await showOpenDialog(window, {
      properties: ["openDirectory", "createDirectory"],
      buttonLabel: "Open folder",
    });
    return path === undefined ? null : withRepo(store.ensureProject(path));
  });
  ipcMain.handle(
    "projects:counterpart",
    (_event, { projectId, connectionId }: { projectId: string; connectionId: string }) => counterpart(projectId, connectionId),
  );
  ipcMain.handle(
    "projects:add-remote",
    async (_event, { connectionId, path }: { connectionId: string; path: string }): Promise<Project> => {
      const connection = connections.get(connectionId);
      if (connection.info.kind === "local") throw new Error("Folders on this computer are added with Open folder as project…");
      // Listing it proves the folder exists there and that the server lets agents work in it.
      const listing = await connection.listFolders(path);
      return withRepo(store.ensureProject(listing.path ?? path, connectionId));
    },
  );
  ipcMain.handle("folders:server", (_event, { connectionId }: { connectionId: string }) =>
    connections.get(connectionId).listProjects(),
  );
  ipcMain.handle("folders:list", (_event, { connectionId, path }: { connectionId: string; path?: string }) =>
    connections.get(connectionId).listFolders(typeof path === "string" ? path : undefined),
  );
  ipcMain.handle(
    "folders:make",
    (_event, { connectionId, parent, name }: { connectionId: string; parent: string; name: string }) =>
      connections.get(connectionId).makeFolder(parent, name),
  );
  ipcMain.handle("projects:rename", (_event, { id, name }: { id: string; name: string }) => {
    const res = store.renameProject(id, name);
    mobile?.notifyProjectsChanged();
    mobile?.notifySessionsChanged(true);
    return res;
  });
  ipcMain.handle(
    "projects:recolor",
    (_event, { id, color }: { id: string; color: ProjectColor }) => store.recolorProject(id, color),
  );
  ipcMain.handle(
    "projects:pin",
    (_event, { id, pinned }: { id: string; pinned: unknown }) => {
      const result = store.pinProject(id, pinned === true);
      mobile?.notifyProjectsChanged();
      return result;
    },
  );
  ipcMain.handle("projects:avatar", async (_event, { id, file }: { id: string; file?: unknown }): Promise<string | null> => {
    if (typeof file === "string") return projectImages.read(file);
    const project = store.project(id);
    return project && project.connectionId === undefined ? avatars.forProject(project.path) : null;
  });
  ipcMain.handle("projects:update", async (_event, { id, changes }: { id: string; changes: unknown }): Promise<Project> => {
    const project = store.project(id);
    if (!project) throw new Error("That project no longer exists.");
    const checked = await checkProjectChanges(project, changes, (data) => projectImages.save(data));
    const replaced = project.icon?.kind === "image" && checked.icon !== undefined && checked.icon !== project.icon ? project.icon.file : undefined;
    const updated = store.updateProject(id, checked);
    if (!updated) throw new Error("That project no longer exists.");
    if (replaced !== undefined) void projectImages.sweep(store.projectImageFiles());
    mobile?.notifyProjectsChanged();
    mobile?.notifySessionsChanged(true);
    return updated;
  });
  ipcMain.handle("projects:pick-image", async (event): Promise<string | null> => {
    const [path] = await showOpenDialog(window, {
      properties: ["openFile"],
      // nativeImage decodes PNG and JPEG on every platform.
      filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg"] }],
      buttonLabel: "Use image",
    });
    if (path === undefined) return null;
    const icon = await projectImages.fromFile(path);
    if (icon === null) throw new Error("Klein couldn't read that image. Pick a PNG or JPEG.");
    return icon;
  });
  ipcMain.handle("folders:pick", async (event): Promise<string | null> => {
    const [path] = await showOpenDialog(window, {
      properties: ["openDirectory", "createDirectory"],
      buttonLabel: "Add folder",
    });
    return path ?? null;
  });
  ipcMain.handle("projects:setup", async (_event, { id }: { id: string }): Promise<ProjectSetupInfo> => {
    const project = store.project(id);
    if (!project) throw new Error("That project no longer exists.");
    return machines.setupInfo(project);
  });
  ipcMain.handle(
    "projects:save-setup",
    async (_event, { id, setup, allowed }: { id: string; setup: unknown; allowed?: unknown }): Promise<ProjectSetupInfo> => {
      const valid = setup === null ? null : validSetup(setup);
      if (valid === undefined) throw new Error("That isn't a worktree setup.");
      const project = store.setProjectSetup(id, valid, allowed === undefined ? undefined : validAllowed(allowed));
      if (!project) throw new Error("That project no longer exists.");
      return machines.setupInfo(project);
    },
  );
  ipcMain.handle(
    "worktrees:run-setup",
    async (_event, { chatId }: { chatId: string }): Promise<Pick<WorktreeSetupReport, "command" | "runId" | "error">> => {
      // A chat's own worktree only, with its project's setup as it stands now: a command just allowed, say.
      const chat = store.chat(chatId);
      const project = chat !== undefined ? store.chatProject(chat) : undefined;
      if (chat?.execution !== undefined) {
        const source = store.project(chat.projectId);
        if (!source) throw new Error("That project no longer exists.");
        return setUpWorktree(machines.getLink(chat.execution.id), chatId, setupToRun(await machines.setupInfo(source)).setup.command);
      }
      if (chat?.worktree === undefined || project === undefined || project.connectionId !== undefined) {
        throw new Error("That chat has no worktree.");
      }
      const { setup: config } = setupToRun(await projectSetupInfo(project));
      return startSetupCommand(project, chat.worktree.path, config.command);
    },
  );
  ipcMain.handle("worktrees:orphans", async (): Promise<OrphanWorktree[]> => (await Promise.all([listOrphans(), machines.unused()])).flat());
  ipcMain.handle(
    "worktrees:remove-orphan",
    async (_event, { path, force }: { path: string; force: boolean }): Promise<void> => {
      // Only one still orphaned now: a chat may have started in it since the list was shown.
      const orphan = [...await listOrphans(), ...await machines.unused()].find((entry) => entry.path === path);
      if (orphan === undefined) throw new Error("That worktree is in use, or already gone.");
      if (orphan.workspaceId !== undefined) {
        if (orphan.dirty && force !== true) throw new Error("It has changes now. Look again before removing it.");
        return machines.discard(orphan.workspaceId);
      }
      await tools.stopRunsUnder(orphan.path);
      await removeOrphan(orphan, worktreeRoot(), force === true);
    },
  );
  ipcMain.handle("projects:delete", async (_event, { id }: { id: string }): Promise<void> => {
    const project = store.project(id);
    const chats = store.removeProject(id);
    // Their agents' last words must not bring them back.
    for (const chat of chats) stopping.add(chat.id);
    if (project !== undefined && project.connectionId === undefined) {
      // The worktrees stay, but nothing is left on screen to stop what runs in them.
      const worktrees = new Set(chats.flatMap((chat) => (chat.worktree !== undefined ? [chat.worktree.path] : [])));
      for (const dir of [project.path, ...worktrees]) await tools.stopRunsIn(dir);
    }
    const ids = new Set(chats.map((chat) => chat.id));
    const agents = [...live, ...detached].filter(([, entry]) => ids.has(entry.chatId));
    const settling = [...live.values()].flatMap((entry) => (ids.has(entry.chatId) ? [entry.chain] : []));
    await Promise.all(agents.map(([sessionId]) => closeSession(sessionId)));
    for (const chat of chats) await sides.closeChat(chat.id);
    void Promise.allSettled(settling).then(() => ids.forEach((chatId) => stopping.delete(chatId)));
    sendWorkspace();
    mobile?.notifyProjectsChanged();
    mobile?.notifySessionsChanged(true);
  });
  ipcMain.handle("projects:restore", (_event, { id }: { id: string }): Project | null => {
    const restored = store.restoreProject(id) ?? null;
    if (restored !== null) {
      sendWorkspace();
      mobile?.notifyProjectsChanged();
      mobile?.notifySessionsChanged(true);
    }
    return restored;
  });

  ipcMain.handle("chats:list", (): ChatSummary[] => store.chats());
  ipcMain.handle(
    "chats:search",
    (_event, { query }: { query: string }): ChatSearchHit[] => store.searchChats(query),
  );
  ipcMain.handle(
    "chats:earlier-prompts",
    (_event, { projectId, chatId }: { projectId: string; chatId: string }): EarlierPrompt[] =>
      store.earlierPrompts(projectId, chatId),
  );
  ipcMain.handle("chats:importable", (): Promise<ImportList> => imports.list());
  ipcMain.handle("chats:import", async (_event, { requests }: { requests: unknown }): Promise<ImportResult> => {
    const valid = Array.isArray(requests)
      ? requests.flatMap((request): ImportRequest[] => {
          if (request === null || typeof request !== "object") return [];
          const { provider, nativeSessionId } = request as Record<string, unknown>;
          return (provider === "claude" || provider === "codex") && typeof nativeSessionId === "string"
            ? [{ provider, nativeSessionId }]
            : [];
        })
      : [];
    analytics.feature("import");
    const result = await imports.import(valid);
    if (result.chats.length > 0) sendWorkspace();
    return result;
  });
  ipcMain.handle("threads:reply", (_event, { id, reply }: { id: string; reply: unknown }) => {
    const answer = threadRequests.get(String(id));
    if (answer === undefined || reply === null || typeof reply !== "object") return;
    const { chatId, steered, steerError, error } = reply as {
      chatId?: unknown;
      steered?: unknown;
      steerError?: unknown;
      error?: unknown;
    };
    answer(
      typeof chatId === "string"
        ? {
            chatId,
            ...(typeof steered === "boolean" ? { steered } : {}),
            ...(typeof steerError === "string" ? { steerError } : {}),
          }
        : { error: typeof error === "string" ? error : "Klein couldn't do that." },
    );
  });
  ipcMain.handle("chats:rename", (_event, { id, title }: { id: string; title: string }) => {
    const res = renameChat(id, String(title));
    mobile?.notifySessionsChanged(true);
    return res;
  });
  ipcMain.handle("chats:pin", (_event, { id, pinned }: { id: string; pinned: unknown }) => {
    const res = store.pinChat(id, pinned === true);
    mobile?.notifySessionsChanged(true);
    return res;
  });
  ipcMain.handle("chats:archive", (_event, { id, archived }: { id: string; archived: unknown }) => {
    const res = archiveChat(String(id), archived === true);
    mobile?.notifySessionsChanged(true);
    return res;
  });
  ipcMain.handle("chats:promote-thread", (_event, { id }: { id: string }) => {
    const chat = store.chat(String(id));
    if (chat?.startedBy === undefined) return;
    store.promoteChat(chat.id);
    threads.promoted(chat.id);
  });
  ipcMain.handle("chats:move-project", (_event, { id, projectId }: { id: string; projectId: string }): Promise<MoveChatResult> =>
    moveChatToProject(String(id), String(projectId)),
  );
  ipcMain.handle("chats:delete", async (_event, { id }: { id: string }): Promise<string[]> => {
    // The chat is gone: its Stop goes with it.
    await computer.service.closeChat(id, { forget: true });
    const chat = store.chat(id);
    if (!chat) return [];
    const notes = await deleteChatFully(chat, store.chatProject(chat));
    mobile?.notifySessionsChanged(true);
    return notes;
  });

  const commitSettings = (input: unknown, choice?: unknown): Settings => {
    const current = currentSettings();
    const wasOn = current.computer.enabled;
    // Only an explicit patch from the toggle may change consent. A stale
    // full settings save (e.g. a theme change) must never undo an opt-out.
    const telemetryEnabled = typeof choice === "boolean" ? choice : current.telemetryEnabled;
    if (typeof choice === "boolean") analytics.choose(choice);
    const saved = store.saveSettings({ ...validSettings(input), telemetryEnabled });
    const completed = waitingForOnboarding && saved.onboarded;
    if (completed) waitingForOnboarding = false;
    if (saved.telemetryEnabled && !waitingForOnboarding) analytics.start(completed);
    else analytics.stop();
    if (wasOn && !saved.computer.enabled) void computer.turnedOff();
    computer.settingsChanged();
    autoPermission?.configure(saved.autoPermission);
    buildMenu();
    // A background tried and then replaced leaves nothing behind.
    void backdrops.pruneCache().catch(() => undefined);
    applyTheme(saved);
    return saved;
  };
  ipcMain.handle("analytics:link", (_event, action: Parameters<Analytics["link"]>[0], code?: string) =>
    analytics.link(action, code));
  ipcMain.handle("settings:save", (_event, input: unknown): Settings => commitSettings(input));
  ipcMain.handle("settings:patch", (_event, patch: unknown): Settings => {
    const delta = patch !== null && typeof patch === "object" && !Array.isArray(patch)
      ? (patch as Record<string, unknown>)
      : {};
    const current = currentSettings();
    const merged: Record<string, unknown> = { ...current, ...delta };
    // Deep-merge nested settings objects so independent sub-field edits (e.g. backdrop.strength vs backdrop.image) never clobber each other.
    for (const key of ["backdrop", "pet", "computer", "autoPermission"] as const) {
      const incoming = delta[key];
      if (incoming !== null && typeof incoming === "object" && !Array.isArray(incoming)) {
        merged[key] = { ...current[key], ...(incoming as Record<string, unknown>) };
      }
    }
    return commitSettings(merged, delta["telemetryEnabled"]);
  });

  ipcMain.handle("backdrops:search", (_event, request: WallhavenSearch) => backdrops.search(request));
  ipcMain.handle("backdrops:list", () => backdrops.list());
  ipcMain.handle("pets:list", () => pets.pets());
  ipcMain.handle("pets:sheet", (_event, { id }: { id: unknown }) => (typeof id === "string" ? pets.sheet(id) : null));
  ipcMain.handle("pets:import", async (event) => {
    const [path] = await showOpenDialog(window, {
      title: "Add a pet",
      buttonLabel: "Add pet",
      // Linux and Windows dialogs can't pick files and folders at once: a folder is added by its pet.json.
      properties: process.platform === "darwin" ? ["openFile", "openDirectory"] : ["openFile"],
      filters: [{ name: "Pets", extensions: ["zip", "json", "png", "webp"] }],
    });
    return path === undefined ? null : pets.import(path);
  });
  ipcMain.handle("pets:remove", (_event, { id }: { id: unknown }) => {
    if (typeof id !== "string") throw new Error("That isn't a pet.");
    return pets.remove(id);
  });
  ipcMain.handle("pets:open-folder", async () => {
    await mkdir(pets.dir, { recursive: true });
    const failure = await shell.openPath(pets.dir);
    if (failure) throw new Error(failure);
  });
  ipcMain.handle("pets:hatch", async (_event, { name }: { name: unknown }): Promise<PetHatch> => {
    const hatch = await pets.hatchery(typeof name === "string" && name.trim() !== "" ? name.trim().slice(0, 80) : "pet");
    const skillPath = await hatchPetSkill();
    return { ...hatch, ...(skillPath !== undefined ? { skillPath } : {}) };
  });
  ipcMain.handle("history:export", async () => {
    const [directory] = await showOpenDialog(window, {
      title: "Choose a private folder for your unencrypted chat history",
      properties: ["openDirectory", "createDirectory"],
      buttonLabel: "Export chats",
    });
    return directory === undefined ? null : exportHistory(store, directory);
  });
  ipcMain.handle("history:restore", async () => {
    const [path] = await showOpenDialog(window, {
      title: "Choose a Klein chat export",
      properties: ["openFile"],
      filters: [{ name: "Klein chat history", extensions: ["json"] }],
      buttonLabel: "Review",
    });
    if (path === undefined) return null;
    const chats = await readHistory(path);
    const options = {
      type: "question" as const,
      message: `Add ${chats.length} chat ${chats.length === 1 ? "copy" : "copies"} to Archived?`,
      detail: "Only restore files you trust. This adds text copies without opening projects or resuming agents. Existing chats stay as they are. Restoring twice adds duplicates.",
      buttons: ["Cancel", "Restore"], defaultId: 0, cancelId: 0,
    };
    const answer = hosting ? await requireClient().call<{ response: number }>("confirm", options)
      : window && !window.isDestroyed() ? await dialog.showMessageBox(window, options) : undefined;
    if (answer?.response !== 1) return null;
    store.restoreHistory(chats);
    sendWorkspace();
    return chats.length;
  });
  ipcMain.handle("themes:open-folder", async () => {
    await mkdir(themes.dir, { recursive: true });
    const failure = await shell.openPath(themes.dir);
    if (failure) throw new Error(failure);
  });
  ipcMain.handle("backdrops:preview", (_event, { wallpaper }: { wallpaper: WallhavenWallpaper }) =>
    backdrops.preview(wallpaper),
  );
  ipcMain.handle("backdrops:star", (_event, { wallpaper }: { wallpaper: WallhavenWallpaper }) =>
    backdrops.star(wallpaper),
  );
  ipcMain.handle("backdrops:import", async (event) => {
    const [path] = await showOpenDialog(window, {
      properties: ["openFile"],
      filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "gif"] }],
      buttonLabel: "Add image",
    });
    return path === undefined ? null : backdrops.importFile(path);
  });
  ipcMain.handle("backdrops:remove", (_event, { id }: { id: string }) => backdrops.remove(id));
  ipcMain.handle("backdrops:read", (_event, { id }: { id: string }) => backdrops.read(id));
  ipcMain.handle(
    "backdrops:thumb",
    (_event, { id, jpeg, resolution }: { id: string; jpeg: Uint8Array; resolution: string }) =>
      backdrops.saveThumb(id, jpeg, String(resolution)),
  );

  // Always on this computer, whichever machine the chat ran on: the reply is all it needs.
  ipcMain.handle("reply:summarize", (_event, { text }: { text: string }) => {
    const settings = store.settings();
    analytics.feature("summary");
    return summarizeReply(connections.get(LOCAL_CONNECTION_ID), { provider: settings.textProvider, model: settings.textModel }, String(text));
  });
  ipcMain.handle("reply:suggest", (_event, { prompt, reply }: { prompt: string; reply: string }) => {
    const settings = store.settings();
    if (!settings.composerSuggestions || !analytics.allows("klein-composer-suggestions")) return null;
    analytics.feature("suggestions");
    return suggestFollowUp(connections.get(LOCAL_CONNECTION_ID), { provider: settings.textProvider, model: settings.textModel }, prompt, reply);
  });

  const saveTimeline = async (chatId: string, write: () => Promise<number[]>): Promise<number[]> => {
    // Past shutdown the process exits mid-write; what the renderer flushed while quitting is already saved.
    const chat = store.chat(chatId);
    if (quitPhase === "done" || !chat) return [];
    const rows = await write();
    // The timeline is saved between turns, so it holds everything the remote
    // mirror has seen: the next launch replays from here.
    const hosted = chat.hostedSessionId !== undefined ? live.get(chat.hostedSessionId)?.session ?? detached.get(chat.hostedSessionId) : undefined;
    const lastSeq = (hosted as { lastSeq?: unknown } | undefined)?.lastSeq;
    if (typeof lastSeq === "number" && lastSeq !== chat.hostedLastSeq) {
      store.updateChat(chatId, { hostedLastSeq: lastSeq });
    }
    return rows;
  };
  ipcMain.handle("timeline:save", async (_event, { chatId, timeline }: { chatId: string; timeline: unknown }) => {
    await saveTimeline(chatId, () => timelines.write(chatId, timeline));
  });
  ipcMain.handle("timeline:change", (_event, { chatId, change }: { chatId: string; change: TimelineChange }) =>
    saveTimeline(chatId, () => timelines.change(chatId, change)));
  ipcMain.handle("timeline:bodies", (_event, { ids }: { ids: number[] }) => timelines.bodies(ids));

  ipcMain.handle("chats:history", async (_event, { chatId, light }: { chatId: string; light?: boolean }): Promise<ChatHistory | null> => {
    const chat = store.chat(chatId);
    if (!chat) return null;
    const timeline: SavedTimeline & Partial<LightTimeline> | undefined = await (light ? readLightTimeline(chat) : readTimeline(chat));
    return {
      transcript: chat.transcript.map((message) => attachments.withPreviewUrls(message)),
      ...(timeline !== undefined ? { timeline: timeline.items } : {}),
      ...(timeline?.rows !== undefined ? { timelineRows: timeline.rows, timelineSaves: timeline.saves } : {}),
      ...(timeline !== undefined && timeline.userOffset > 0 ? { timelineOffset: timeline.userOffset } : {}),
    };
  });

  ipcMain.handle("chats:fork", async (_event, request: ForkRequest): Promise<ChatSummary> => {
    const source = store.chat(request.chatId);
    if (!source) throw new Error("That chat no longer exists.");
    // Cut the transcript where the renderer cut the timeline: after the
    // assistant reply that ended `throughTurnId`'s turn. The renderer holds
    // every turn (ones trimmed from the saved timeline come back as text),
    // so its prompts count from the first.
    // A prompt steered into a turn is in the transcript as a prompt too.
    const userTurns = (Array.isArray(request.timeline) ? request.timeline : []).filter(
      (item) => (item as { kind?: string }).kind === "user" || (item as { kind?: string }).kind === "steer",
    ).length;
    const transcript: TranscriptMessage[] = [];
    let users = 0;
    for (const message of source.transcript) {
      if (message.role === "user") {
        if (users === userTurns) break;
        users += 1;
      }
      transcript.push(message);
    }
    if (request.restoreFiles !== undefined) {
      await restoreCheckpoint(source.id, request.restoreFiles.turnId);
    }

    return forkChat(source, transcript, { items: Array.isArray(request.timeline) ? request.timeline : [], userOffset: 0 });
  });

  ipcMain.handle("side:open", (_event, { sideId, chatId }: { sideId: string; chatId: string }) => {
    if (typeof sideId !== "string" || typeof chatId !== "string") throw new TypeError("A side question needs its chat.");
    return sides.open(sideId, chatId);
  });
  ipcMain.handle("side:ask", (_event, { sideId, text }: { sideId: string; text: unknown }) => {
    if (typeof text !== "string" || text.trim() === "") throw new TypeError("Ask something first.");
    sides.ask(sideId, text.trim());
  });
  ipcMain.handle("side:stop", (_event, { sideId }: { sideId: string }) => sides.stop(sideId));
  ipcMain.handle("side:close", (_event, { sideId }: { sideId: string }) => sides.close(sideId));

  ipcMain.handle("checkpoints:plan", (_event, { chatId, turnId }: { chatId: string; turnId: string }) =>
    planRestore(chatId, turnId),
  );
  ipcMain.handle("checkpoints:restore", (_event, { chatId, turnId }: { chatId: string; turnId: string }) =>
    restoreCheckpoint(chatId, turnId),
  );
  ipcMain.handle("checkpoints:plan-undo", (_event, { chatId }: { chatId: string }) => planUndoRestore(chatId));
  ipcMain.handle("checkpoints:undo-restore", (_event, { chatId }: { chatId: string }) => undoRestore(chatId));

  ipcMain.handle("app:notify", (_event, request: NotifyRequest) => notify(request));
  ipcMain.handle("app:pending-approvals", (_event, approvals: PendingApproval[]) => keepApprovals(approvals));

  ipcMain.handle("git:status", async (_event, { target }: { target: DirTarget }) =>
    gitOps.status(await dirFor(target)),
  );
  ipcMain.handle("git:uncommitted", async (_event, { target }: { target: DirTarget }) => {
    // A worktree deleted by hand has nothing left in it to commit.
    const chat = target.chatId !== undefined ? store.chat(target.chatId) : undefined;
    if (chat?.worktree !== undefined && chat.execution === undefined && !existsSync(chat.worktree.path)) return false;
    return gitOps.worktreeDirty(await dirFor(target));
  });
  ipcMain.handle("git:branch", async (_event, { target }: { target: DirTarget }) => {
    const dir = await dirFor(target).catch(() => undefined);
    if (dir === undefined) return null;
    // The sidebar asks often; each `gh pr view` is a GitHub API
    // call, so only that is cached — a branch switched by the agent shows at once.
    const branch = await gitOps.currentBranch(dir);
    if (branch === undefined) return null;
    const key = `${dir}\0${branch}`;
    const cached = branchCache.get(key);
    if (cached && Date.now() - cached.at < BRANCH_TTL_MS) return cached.info;
    const info: BranchInfo = { branch, ...(await gitOps.prInfo(dir)) };
    branchCache.set(key, { at: Date.now(), info });
    return info;
  });
  ipcMain.handle("git:diff", async (_event, { target }: { target: DirTarget }) =>
    gitOps.workingDiff(await dirFor(target)),
  );
  ipcMain.handle(
    "git:stage",
    async (_event, { target, paths, stage }: { target: DirTarget; paths: string[]; stage: boolean }) =>
      gitOps.stage(await dirFor(target), paths.filter((path) => typeof path === "string"), stage === true),
  );
  ipcMain.handle(
    "git:discard",
    async (_event, { target, paths }: { target: DirTarget; paths: string[] }) =>
      gitOps.discard(await dirFor(target), paths.filter((path) => typeof path === "string")),
  );
  ipcMain.handle(
    "git:commit",
    async (_event, { target, message, all }: { target: DirTarget; message: string; all: boolean }) => {
      const dir = await dirFor(target);
      try {
        return await gitOps.commit(dir, String(message), all === true);
      } finally {
        forgetBranch(dir);
      }
    },
  );
  ipcMain.handle("git:push", async (_event, { target }: { target: DirTarget }) => {
    const dir = await dirFor(target);
    try {
      return await gitOps.push(dir);
    } finally {
      forgetBranch(dir);
    }
  });
  ipcMain.handle(
    "git:pr",
    async (_event, { target, title, body }: { target: DirTarget; title: string; body: string }) => {
      const dir = await dirFor(target);
      // A worktree chat's PR goes where its merge would: the branch it was cut from.
      const base = target.chatId !== undefined ? store.chat(target.chatId)?.worktree?.base : undefined;
      try {
        return await gitOps.createPr(dir, String(title), String(body), base);
      } finally {
        forgetBranch(dir);
      }
    },
  );
  const worktreeFor = (target: DirTarget): { projectPath: string; worktree: WorktreeInfo } => {
    const project = store.project(target.projectId);
    if (!project) throw new Error("That project no longer exists.");
    const chat = target.chatId !== undefined ? store.chat(target.chatId) : undefined;
    if (!chat?.worktree || chat.projectId !== project.id) throw new Error("This chat doesn't run in a worktree.");
    return { projectPath: project.path, worktree: chat.worktree };
  };
  ipcMain.handle("git:merge-worktree", async (_event, { target }: { target: DirTarget }) => {
    const { projectPath, worktree } = worktreeFor(target);
    try {
      return await gitOps.mergeWorktree(projectPath, worktree.path, worktree.branch, worktree.base);
    } finally {
      forgetBranch(projectPath);
      forgetBranch(worktree.path);
    }
  });
  ipcMain.handle("git:merge-preview", async (_event, { target }: { target: DirTarget }) => {
    const { projectPath, worktree } = worktreeFor(target);
    return gitOps.mergePreview(projectPath, worktree.path, worktree.branch, worktree.base);
  });

  ipcMain.handle("files:list", async (_event, { target, query }: { target: DirTarget; query: string }) =>
    await machines.findFiles(target, String(query)) ?? tools.findFiles(await dirFor(target), String(query)),
  );
  ipcMain.handle("files:place-folders", async (_event, { target, paths }: { target: DirTarget | null; paths: unknown }) => {
    if (!Array.isArray(paths) || !paths.every((path) => typeof path === "string" && isAbsolute(path))) {
      throw new TypeError("Couldn't tell where that folder is.");
    }
    return target === null
      ? placeFolders(paths)
      : placeFolders(paths, await dirFor(target), store.project(target.projectId)?.path);
  });
  ipcMain.handle("files:all", async (_event, { target }: { target: DirTarget }) => listFolderFiles(await dirFor(target)));
  ipcMain.handle("files:read", async (_event, { target, path }: { target: DirTarget; path: string }) =>
    readPanelFile(await dirFor(target), String(path)),
  );
  ipcMain.handle("commands:list", async (_event, { projectId }: { projectId: string }) => {
    const project = store.project(projectId);
    if (projectId !== NO_PROJECT && (!project || project.connectionId !== undefined)) return [];
    return desktopCommands(project?.path, unpackedPath(join(here, "skills")));
  });
  ipcMain.handle(
    "open:editor",
    async (_event, { target, path }: { target: DirTarget; path?: string }) =>
      tools.openInEditor(
        await dirFor(target),
        typeof path === "string" && path ? path : undefined,
        store.settings().editorCommand,
        store.settings().terminalCommand,
      ),
  );
  ipcMain.handle(
    "open:file-link",
    async (_event, { target, path, action }: { target: DirTarget; path: string; action?: FileLinkAction }) =>
      tools.openFileLink(
        await dirFor(target),
        String(path),
        store.settings().editorCommand,
        store.settings().terminalCommand,
        FILE_LINK_ACTIONS.includes(action as FileLinkAction) ? action : "open",
      ),
  );
  ipcMain.handle("viz:state", async (_event, { key }: { key: string }) =>
    vizState(join(profile, "visualizations"), String(key)),
  );
  ipcMain.handle("viz:set-state", async (_event, { key, state }: { key: string; state: unknown }) =>
    setVizState(join(profile, "visualizations"), String(key), state),
  );
  ipcMain.handle("checklist:get", (_event, { chatId }: { chatId: string }) => checklists.get(String(chatId)));
  ipcMain.handle(
    "checklist:set",
    (_event, { chatId, input }: { chatId: string; input: { title?: string; items: ChecklistStepInput[] } }) =>
      checklists.set(String(chatId), {
        ...(typeof input?.title === "string" ? { title: input.title } : {}),
        items: Array.isArray(input?.items) ? input.items : [],
        source: "user",
      }),
  );
  ipcMain.handle("checklist:set-title", (_event, { chatId, title }: { chatId: string; title: string }) =>
    checklists.setTitle(String(chatId), String(title ?? "")),
  );
  ipcMain.handle("checklist:auto-track", (_event, { chatId, enabled }: { chatId: string; enabled: boolean }) =>
    checklists.setAutoTrack(String(chatId), enabled === true),
  );
  ipcMain.handle("checklist:add-item", (_event, { chatId, item }: { chatId: string; item: ChecklistStepInput }) =>
    checklists.addItem(String(chatId), item),
  );
  ipcMain.handle(
    "checklist:update-item",
    (_event, { chatId, itemId, patch }: { chatId: string; itemId: string; patch: ChecklistStepPatch }) =>
      checklists.updateItem(String(chatId), String(itemId), patch),
  );
  ipcMain.handle(
    "checklist:toggle-item",
    (_event, { chatId, itemId, status }: { chatId: string; itemId: string; status?: ChecklistStatus }) =>
      checklists.toggleItem(String(chatId), String(itemId), status),
  );
  ipcMain.handle("checklist:remove-item", (_event, { chatId, itemId }: { chatId: string; itemId: string }) =>
    checklists.removeItem(String(chatId), String(itemId)),
  );
  ipcMain.handle("checklist:reorder", (_event, { chatId, orderedIds }: { chatId: string; orderedIds: string[] }) =>
    checklists.reorder(String(chatId), Array.isArray(orderedIds) ? orderedIds.map(String) : []),
  );
  ipcMain.handle(
    "checklist:import-markdown",
    (_event, { chatId, markdown, title }: { chatId: string; markdown: string; title?: string }) =>
      checklists.importMarkdown(String(chatId), String(markdown ?? ""), typeof title === "string" ? title : undefined),
  );
  ipcMain.handle("checklist:clear", (_event, { chatId }: { chatId: string }) => {
    checklists.clear(String(chatId));
  });
  ipcMain.handle(
    "checklist:clone",
    (
      _event,
      { fromChatId, toChatId, options }: { fromChatId: string; toChatId: string; options?: { onlyRemaining?: boolean } },
    ) => checklists.clone(String(fromChatId), String(toChatId), options),
  );
  ipcMain.handle("checklist:adopt", (_event, { fromId, toChatId }: { fromId: string; toChatId: string }) =>
    checklists.adopt(String(fromId), String(toChatId)),
  );
  ipcMain.handle("files:tool-image", async (_event, { target, path }: { target: DirTarget; path: string }) => {
    const chat = target.chatId !== undefined ? store.chat(target.chatId) : undefined;
    return chat !== undefined && chat.connectionId !== LOCAL_CONNECTION_ID
      ? machines.image(chat.id, String(path))
      : readToolImage(await dirFor(target), String(path));
  });
  ipcMain.handle("media:load-remote", async (_event, { chatId, id }: { chatId: string; id: string }) => {
    const chat = store.chat(String(chatId));
    const session = chat?.hostedSessionId;
    if (chat === undefined || session === undefined) return false;
    const connection = connections.get(chat.connectionId);
    return connection.media !== undefined && remoteMedia.load(String(id), () => connection.media!(session, String(id)));
  });
  ipcMain.handle("documents:read", async (_event, { target, path }: { target: DirTarget | null; path: string }) => {
    const link = String(path);
    const home = app.getPath("home");
    // An absolute path needs no folder; a relative one is the chat's.
    const file = documentPath(undefined, link, home)
      ?? (target !== null && typeof target === "object" ? documentPath(await dirFor(target), link, home) : null);
    if (file === null) throw new Error("Only local PDFs and HTML files open in the document pane.");
    return isPdfName(file) ? readDocument(file) : htmlDocument(file);
  });
  ipcMain.handle("documents:list", async (_event, { target }: { target: DirTarget }) =>
    findDocuments(await dirFor(target)),
  );
  ipcMain.handle("documents:pick", async (event) => {
    const [path] = await showOpenDialog(window, {
      buttonLabel: "Open",
      filters: [{ name: "PDF and HTML", extensions: ["pdf", "PDF", "html", "htm", "HTML", "HTM"] }],
      properties: ["openFile"],
    });
    return path ?? null;
  });
  ipcMain.handle("open:terminal", async (_event, { target }: { target: DirTarget }) =>
    tools.openTerminal(await dirFor(target), store.settings().terminalCommand),
  );
  ipcMain.handle("run:start", async (_event, { target, command }: { target: DirTarget; command: string }) => {
    if (typeof command !== "string" || !command.trim()) throw new Error("Enter a command to run.");
    const dir = await dirFor(target);
    return tools.runCommand(dir, command, (output) => send("klein:run", output), target.projectId, await miseEnv(dir));
  });
  ipcMain.handle("run:kill", (_event, { runId }: { runId: string }) => tools.killRun(runId));
  ipcMain.handle("run:current", async (_event, { target }: { target: DirTarget }) => {
    const dir = await dirFor(target).catch(() => undefined);
    return dir === undefined ? null : tools.currentRun(dir);
  });
  ipcMain.handle("run:clear", (_event, { runId }: { runId: string }) => tools.clearRun(runId));
  ipcMain.handle("run:live", () => tools.liveRunProjects());

  ipcMain.handle(
    "servers:add",
    (_event, request: AddServerRequest): ConnectionInfo => connections.add(request),
  );
  ipcMain.handle(
    "servers:pair-code",
    (_event, { code, label }: { code: string; label?: string }): Promise<ConnectionInfo> =>
      connections.pairWithCode(code, label),
  );
  ipcMain.handle(
    "servers:discover-tailscale",
    () => connections.discoverTailscalePeers(),
  );
  ipcMain.handle(
    "servers:workspace",
    async (_event, { connectionId }: { connectionId: string }): Promise<RemoteWorkspaceSnapshot> => {
      const connection = connections.require(connectionId);
      const [projects, sessions] = await Promise.all([
        connection.listProjects().catch(() => []),
        connection.listSessions(),
      ]);
      return {
        connectionId,
        projects,
        sessions: sessions.map(toRemoteSessionSummary),
      };
    },
  );
  ipcMain.handle(
    "servers:open-hosted",
    (_event, { connectionId, sessionId }: { connectionId: string; sessionId: string }): Promise<LinkedChat> =>
      openHostedSession(connectionId, sessionId),
  );
  ipcMain.handle(
    "servers:update",
    (_event, request: UpdateServerRequest): Promise<ConnectionInfo> => connections.update(request),
  );
  ipcMain.handle("servers:remove", async (_event, { id }: { id: string }) => {
    await connections.remove(id);
    // Chats that were waiting for it to come back now never will: stop their
    // spinners. Added again, they Resume onto their still-hosted sessions.
    for (const [sessionId, entry] of [...detached]) {
      if (entry.connectionId !== id) continue;
      detached.delete(sessionId);
      const lost: SessionLost = { sessionId, reason: SERVER_REMOVED, reattaching: false, removed: true };
      send("klein:session-lost", lost);
    }
  });
  ipcMain.handle("servers:reconnect", (_event, { id }: { id: string }) => connections.reconnect(id));
  ipcMain.handle(
    "servers:mcp",
    (_event, { connectionId, action }: { connectionId: string; action: McpHostAction }): Promise<McpHostResult> =>
      connections.require(connectionId).mcpHost(action),
  );
  // A Stop pressed while the server is still starting wins: the start
  // finishing after it must not turn it back on for the next launch.
  let mobileStops = 0;
  ipcMain.handle("mobile:pairing", async (): Promise<MobilePairing> => {
    const stops = mobileStops;
    const pairing = await mobile.pairing();
    if (stops !== mobileStops) throw new Error("The remote server was stopped.");
    store.setMobileEnabled(true);
    mobile.keepRunning();
    return pairing;
  });
  ipcMain.handle("mobile:refresh-code", async (): Promise<MobilePairing> => {
    const stops = mobileStops;
    const pairing = await mobile.refreshPairCode();
    if (stops !== mobileStops) throw new Error("The remote server was stopped.");
    return pairing;
  });
  ipcMain.handle("mobile:stop", async () => {
    mobileStops += 1;
    store.setMobileEnabled(false);
    await mobile.close();
  });
  ipcMain.handle("mobile:revoke", async (): Promise<MobilePairing | null> => {
    // setToken drops every connected phone (close 4401) without touching
    // the sessions they started.
    mobile.rotateToken(store.rotateMobileToken());
    // A start in flight comes up on the new token. Off, or waiting for a
    // network, there's no code to show yet: the dialog says which.
    return mobile.running || mobile.starting ? mobile.pairing() : null;
  });

  ipcMain.handle("session:start", (_event, request: StartSessionRequest) => startForWindow(request));

  ipcMain.handle("session:warm", async (_event, request: WarmSessionRequest): Promise<boolean> => {
    try {
      const project = store.project(request.projectId);
      if (!project) return false;
      const connection = connections.get(request.connectionId);
      if (!connection.available) return false;
      const local = connection.info.kind === "local";
      if (local) {
        return await warmLocalSession({
          provider: request.provider,
          cwd: project.path,
          project,
          ...(isPermissionMode(request.mode) ? { mode: request.mode } : {}),
          ...(typeof request.model === "string" && request.model !== "" ? { model: request.model } : {}),
          ...(typeof request.effort === "string" ? { reasoningEffort: request.effort } : {}),
        });
      }
      const settings = store.settings();
      const wanted = isPermissionMode(request.mode) ? request.mode : settings.defaultMode;
      const permissionMode = allowedMode(await connection.permissionModes().catch(() => undefined), wanted);
      return await connection.warmSession({
        provider: request.provider,
        cwd: project.path,
        permissionMode,
        ...(typeof request.model === "string" && request.model !== "" ? { model: request.model } : {}),
        ...(typeof request.effort === "string" ? { reasoningEffort: request.effort } : {}),
      });
    } catch {
      return false;
    }
  });

  ipcMain.handle(
    "session:start-and-prompt",
    async (_event, request: StartAndPromptRequest): Promise<StartAndPromptResult> => {
      const connection = connections.get(request.start.connectionId);
      const local = connection.info.kind === "local";
      const hasAttachments = Array.isArray(request.input.attachments) && request.input.attachments.length > 0;
      const turnId = typeof request.input.turnId === "string" ? request.input.turnId : randomUUID();

      // Remote 1-RTT fast path: pipeline `initialPrompt` directly onto `session.create`
      // when there are no attachments or draft checklist to adopt first.
      const canPipelineRemote =
        !local && !request.start.execution && !request.start.startedBy && !request.start.spawnedFrom &&
        !hasAttachments && request.draftChecklistId === undefined && request.start.chatId === undefined;
      let pipelinedPrompt: { payload: InitialPromptPayload; pendingMessage: TranscriptMessage } | undefined;
      if (canPipelineRemote) {
        const text = request.input.text.trim();
        if (text) {
          const references = Array.isArray(request.input.references)
            ? request.input.references.filter(isReference)
            : [];
          const threadsText = threadContext(references.filter(isThreadReference), store, "");
          const told = [threadsText, mentionContext(references, false), text].filter(Boolean).join("\n\n");
          const shown = typeof request.input.shown === "string" ? request.input.shown.trim() : text;
          const effort = typeof request.input.effort === "string" || request.input.effort === null ? request.input.effort : undefined;
          const speed = request.start.provider === "codex" && typeof request.input.fastMode === "boolean"
            ? { fastMode: request.input.fastMode }
            : {};
          pipelinedPrompt = {
            payload: {
              turnId,
              input: told,
              options: {
                turnId,
                ...(effort !== undefined ? { reasoningEffort: effort } : {}),
                ...speed,
              },
            },
            pendingMessage: {
              role: "user",
              text: shown,
              ...(references.length > 0 ? { references } : {}),
              ...(told !== withQuotes(shown, references) ? { sent: told } : {}),
              ...(isMessageOrigin(request.input.from)
                ? {
                    from: {
                      ...(request.input.from.chatId !== undefined ? { chatId: request.input.from.chatId } : {}),
                      title: request.input.from.title.slice(0, 200),
                      ...(request.input.from.report === true ? { report: true } : {}),
                    },
                  }
                : {}),
            },
          };
        }
      }

      const result = await startSession(request.start, pipelinedPrompt);
      if (pipelinedPrompt !== undefined) {
        const effort = typeof request.input.effort === "string" || request.input.effort === null ? request.input.effort : undefined;
        const speed = chatSpeed(store.chat(result.chatId), request.input.fastMode);
        store.updateChat(result.chatId, { effort: effort ?? null, ...speed });
        return { result: { ...result, running: true } };
      }

      if (request.draftChecklistId !== undefined) {
        try {
          await checklists.adopt(request.draftChecklistId, result.chatId);
        } catch {
          // Best-effort draft checklist adoption.
        }
      }
      let adopted: Attachment[] = request.input.attachments;
      try {
        if (hasAttachments && request.draftId !== undefined) {
          requireAttachments(result.sessionId);
          adopted = await attachments.adopt(request.draftId, result.chatId, request.input.attachments);
        }
        await promptSession(result.sessionId, { ...request.input, turnId, attachments: adopted }, "desktop");
        return { result, ...(adopted.length > 0 ? { adopted } : {}) };
      } catch (error) {
        if (hasAttachments && request.draftId !== undefined) {
          for (const file of adopted) {
            void attachments.discard(result.chatId, file).catch(() => undefined);
          }
          for (const file of request.input.attachments) {
            void attachments.discard(request.draftId, file).catch(() => undefined);
          }
        }
        return {
          result,
          promptError: error instanceof Error ? error.message : String(error),
        };
      }
    },
  );

  ipcMain.handle("attachments:pick", async (event, { owner }: { owner: AttachmentOwner }) => {
    const chatId = attachmentDraft(owner);
    const paths = await showOpenDialog(window, {
      buttonLabel: "Attach",
      properties: ["openFile", "multiSelections"],
    });
    return paths.length === 0 ? [] : attachments.importPaths(chatId, paths);
  });

  ipcMain.handle(
    "attachments:stage",
    (_event, { owner, upload }: { owner: AttachmentOwner; upload: unknown }) =>
      attachments.importUpload(attachmentDraft(owner), upload),
  );
  ipcMain.handle(
    "attachments:import",
    async (_event, { owner, paths }: { owner: AttachmentOwner; paths: unknown }) => {
      const chatId = attachmentDraft(owner);
      if (!Array.isArray(paths) || !paths.every((path) => typeof path === "string" && isAbsolute(path))) {
        throw new TypeError("Attachment paths must be absolute.");
      }
      // Only files a paste could have named: what is on the clipboard right now.
      const copied = await clipboardFilePaths(await clipboard.read());
      if (!paths.every((path) => copied.has(path))) throw new Error("Paste the files again.");
      return attachments.importPaths(chatId, paths);
    },
  );

  ipcMain.handle(
    "attachments:adopt",
    (_event, { draftId, sessionId, attachments: drafted }: { draftId: string; sessionId: string; attachments: unknown }) => {
      const { chatId } = requireAttachments(sessionId);
      if (!Array.isArray(drafted)) throw new TypeError("Attachments must be an array.");
      return attachments.adopt(attachmentDraft({ draftId }), chatId, drafted);
    },
  );

  ipcMain.handle(
    "attachments:discard",
    (_event, { chatId, attachment }: { chatId: string; attachment: unknown }) =>
      attachments.discard(chatId, attachment),
  );

  ipcMain.handle(
    "attachments:copy",
    (_event, { sessionId, attachments: list }: { sessionId: string; attachments: unknown }) => {
      const { chatId } = requireAttachments(sessionId);
      if (!Array.isArray(list)) throw new TypeError("Attachments must be an array.");
      return attachments.copyFrom(chatId, list);
    },
  );

  ipcMain.handle(
    "session:prompt",
    async (_event, { sessionId, input }: { sessionId: string; input: unknown }) => {
      await promptSession(sessionId, input, "desktop");
    },
  );

  ipcMain.handle(
    "session:retry",
    (
      _event,
      { sessionId, turnId, effort, fastMode }: { sessionId: string; turnId: string; effort?: ReasoningEffort | null; fastMode?: boolean },
    ) => {
      const entry = requireLive(sessionId);
      const { session, chatId, retryPrompt } = entry;
      if (session.queuedTurns.some((turn) => !turn.held)) {
        throw new Error("Another turn is already waiting to run.");
      }
      const speed = chatSpeed(store.chat(chatId), fastMode);
      analytics.feature("retry");
      const options = {
        ...(typeof turnId === "string" ? { turnId } : {}),
        ...(typeof effort === "string" || effort === null ? { reasoningEffort: effort } : {}),
        ...speed,
      };
      let turn;
      if (retryPrompt === undefined) {
        turn = session.retry(options);
        if (entry.lastPrompt !== undefined) entry.lastPrompt = { ...entry.lastPrompt, turnId };
      } else {
        const { input, begun: _begun, turnId: _before, ...before } = retryPrompt;
        entry.lastPrompt = { ...retryPrompt, turnId };
        delete entry.retryPrompt;
        turn = session.prompt(input, { ...before, ...options });
      }
      store.updateChat(chatId, speed);
      void Promise.resolve(turn).catch(() => undefined);
    },
  );

  ipcMain.handle(
    "session:cancel-queued",
    (_event, { sessionId, turnId }: { sessionId: string; turnId: string }) => {
      const entry = requireLive(sessionId);
      analytics.feature("cancel_queued");
      const prep = entry.preparing.get(turnId);
      if (prep !== undefined) {
        prep.canceled = true;
        const files = entry.pending.get(turnId)?.attachments ?? [];
        entry.pending.delete(turnId);
        for (const file of files) void attachments.discard(entry.chatId, file).catch(() => undefined);
        sessionEvents.push({
          sessionId: entry.session.id,
          event: {
            type: "turn.failed",
            provider: entry.session.provider,
            sessionId: entry.session.id,
            timestamp: Date.now(),
            turnId,
            error: { message: "canceled while queued", code: "QUEUE_CANCELED" },
          },
        });
        return;
      }
      entry.session.cancelQueued(turnId);
    },
  );

  ipcMain.handle(
    "session:steer-queued",
    async (_event, { sessionId, turnId, join }: { sessionId: string; turnId: string; join?: boolean }): Promise<boolean> => {
      const entry = requireLive(sessionId);
      analytics.feature("steer");
      const prep = entry.preparing.get(turnId);
      if (prep !== undefined) await prep.done;
      try {
        return await entry.session.steer(turnId, { join: join === true });
      } catch (error) {
        if (error instanceof RemoteError && /unknown op/i.test(error.message)) {
          const label = connections.get(entry.connectionId).info.label;
          throw new Error(`${label} runs an older klein server without steering. Update it and try again.`);
        }
        throw error;
      }
    },
  );

  ipcMain.handle(
    "session:hold-queued",
    (_event, { sessionId, turnId, held }: { sessionId: string; turnId: string; held: boolean }) =>
      holdQueued(sessionId, turnId, held === true),
  );

  ipcMain.handle(
    "session:replace-queued",
    (_event, { sessionId, turnId, input }: { sessionId: string; turnId: string; input: unknown }) =>
      replaceQueued(requireLive(sessionId), turnId, input),
  );

  // Back into the message box: how a prompt is edited where its server can't hold it.
  ipcMain.handle(
    "session:edit-queued",
    async (
      _event,
      { sessionId, turnId }: { sessionId: string; turnId: string },
    ): Promise<{ attachments: Attachment[]; problem?: string } | null> => {
      const entry = requireLive(sessionId);
      const prep = entry.preparing.get(turnId);
      if (prep !== undefined) {
        prep.canceled = true;
        const files = entry.pending.get(turnId)?.attachments ?? [];
        entry.pending.delete(turnId);
        sessionEvents.push({
          sessionId: entry.session.id,
          event: {
            type: "turn.failed",
            provider: entry.session.provider,
            sessionId: entry.session.id,
            timestamp: Date.now(),
            turnId,
            error: { message: "canceled while queued", code: "QUEUE_CANCELED" },
          },
        });
        return { attachments: files };
      }
      const message = entry.pending.get(turnId);
      // The session's own events settle it: a remote cancel is only a request,
      // and the server may start the turn first. Listeners run before the pump
      // sees an event, so `pending` is emptied before the cancel would trash
      // the files the composer is getting back.
      const canceled = await new Promise<boolean>((resolve) => {
        const done = (value: boolean) => {
          clearTimeout(timer);
          offFailed();
          offStarted();
          offSteered();
          resolve(value);
        };
        const offFailed = entry.session.on("turn.failed", (event) => {
          if (event.turnId !== turnId) return;
          if (event.error.code === "QUEUE_CANCELED") entry.pending.delete(turnId);
          done(event.error.code === "QUEUE_CANCELED");
        });
        const offStarted = entry.session.on("turn.started", (event) => {
          if (event.turnId === turnId) done(false);
        });
        // The running turn read it before the agent could let go of it.
        const offSteered = entry.session.on("turn.steered", (event) => {
          if (event.turnId === turnId) done(false);
        });
        const timer = setTimeout(() => done(false), 10_000);
        if (!entry.session.cancelQueued(turnId)) done(false);
      });
      if (!canceled) return null;
      const files = message?.attachments ?? [];
      if (files.length === 0) return { attachments: [] };
      try {
        return { attachments: attachments.reclaim(entry.chatId, files) };
      } catch (error) {
        // The text still returns. The files stay on disk until the next
        // launch's orphan cleanup, rather than going straight to the trash.
        return { attachments: [], problem: error instanceof Error ? error.message : String(error) };
      }
    },
  );

  ipcMain.handle("session:interrupt", (_event, { sessionId }: { sessionId: string }) => {
    const entry = requireLive(sessionId);
    analytics.feature("interrupt");
    // Interrupt also ends this chat's computer calls in flight (a card, a long text being typed).
    computer.interrupt(entry.chatId);
    // And the threads still working for it: Stop stops what the chat set going.
    void threads.parentStopped(entry.chatId);
    // The user's own Stop: what they had queued waits for them, too.
    return entry.session.interrupt({ holdQueue: true });
  });

  ipcMain.handle("session:release", (_event, { sessionId, agreed }: { sessionId: string; agreed: boolean }) => {
    const entry = live.get(sessionId);
    if (entry !== undefined && renewing.has(sessionId)) return releaseRenewed(entry, agreed === true);
    return entry !== undefined && idleAgents.release(entry, agreed === true);
  });

  ipcMain.handle("session:close", (_event, { sessionId }: { sessionId: string }) => closeSession(sessionId));

  ipcMain.handle(
    "session:set-mode",
    async (_event, { sessionId, mode }: { sessionId: string; mode: PermissionMode }) => {
      const { session, chatId } = requireLive(sessionId);
      await session.setPermissionMode(mode);
      if (live.get(sessionId)?.session !== session) return;
      // Klein Computer's tools are pre-approved for the agent, so Klein keeps read-only itself.
      computer.setMode(sessionId, mode);
      threads.setMode(sessionId, mode);
      // Kept with the chat, so it wakes up the way it was left.
      store.updateChat(chatId, { mode });
    },
  );

  ipcMain.handle(
    "session:set-model",
    async (_event, { sessionId, model }: { sessionId: string; model: string }) => {
      const { session, chatId } = requireLive(sessionId);
      await session.setModel(model);
      if (live.get(sessionId)?.session !== session) return;
      // Kept with the chat, so it wakes up on it.
      store.updateChat(chatId, { pickedModel: model });
    },
  );

  ipcMain.handle("session:set-account", async (_event, { sessionId, account }: { sessionId: string; account: string }) => {
    const entry = requireLive(sessionId);
    await useAccount(entry, account);
    store.updateChat(entry.chatId, { account });
  });

  /** A turn that stopped at a limit goes on with another account, from where it stopped. */
  ipcMain.handle(
    "session:continue-with",
    async (_event, { sessionId, account, turnId, effort, fastMode }: {
      sessionId: string; account: string; turnId: string; effort?: ReasoningEffort | null; fastMode?: boolean;
    }) => {
      const entry = requireLive(sessionId);
      const { session, chatId } = entry;
      const chat = store.chat(chatId);
      if (working(entry)) throw new Error("This chat is already going on.");
      await useAccount(entry, account);
      if (chat?.account !== undefined) store.updateChat(chatId, { account });
      // Chosen by hand, it holds for the other chats too: theirs is used up just the same.
      else if ((await core.accountPreferences()).switching === "manual") await preferAccount(session.provider, account);
      const { input, begun, turnId: _before, ...before }: RetryPrompt = entry.retryPrompt ?? entry.lastPrompt ?? { input: core.CONTINUE_AFTER_LIMIT };
      const next = begun === true ? core.CONTINUE_AFTER_LIMIT : input;
      entry.lastPrompt = { input: next, turnId, ...before };
      delete entry.retryPrompt;
      const speed = chatSpeed(chat, fastMode);
      analytics.feature("retry");
      void resultOnly(session.prompt(next, {
        ...before,
        ...(typeof turnId === "string" ? { turnId } : {}),
        ...(typeof effort === "string" || effort === null ? { reasoningEffort: effort } : {}),
        ...speed,
      })).catch(() => undefined);
      store.updateChat(chatId, speed);
    },
  );

  ipcMain.handle("session:list-models", (_event, { sessionId }: { sessionId: string }) =>
    requireLive(sessionId).session.listModels(),
  );

  ipcMain.handle(
    "providers:models",
    (
      _event,
      { connectionId, provider, projectId }: { connectionId: string; provider: ProviderId; projectId: string },
    ) => probeModels(connectionId, provider, projectId),
  );

  ipcMain.handle(
    "permission:respond",
    (
      _event,
      {
        sessionId,
        requestId,
        response,
      }: { sessionId: string; requestId: string; response: PermissionResponse },
    ) => respondPermission(sessionId, requestId, response),
  );

  ipcMain.handle("draft:save", (_event, { key, draft }: { key: unknown; draft: unknown }) => drafts.set(key, draft));

  ipcMain.handle(
    "permission:allow-in-project",
    async (_event, { sessionId, requestId }: { sessionId: string; requestId: string }) => {
      const entry = requireLive(sessionId);
      const asked = entry.approvals.get(requestId);
      const check = asked?.type === "permission.requested" ? projectCheck(entry.chatId, asked.request) : undefined;
      if (check === undefined) throw new Error("That command can't be allowed for the whole project.");
      await respondPermission(sessionId, requestId, { behavior: "allow", scope: "once" });
      const { project, command } = check;
      const allowed = project.allowedCommands ?? [];
      if (!allowed.includes(command)) store.updateProject(project.id, { allowedCommands: [...allowed, command] });
      sendWorkspace();
    },
  );

  registerRemoteIpc(ipcMain, () => remote, remoteViewers, {
    get: pairedAccess,
    set: (level) => setPairedAccess({
      get: pairedAccess,
      setWork: (allowed) => machines.allowWork(allowed),
      setScreen: (allowed) => remote.setEnabled(allowed),
      setAgents: (allowed) => {
        store.setPairedAgents(allowed);
        computer.settingsChanged();
      },
      confirm: askHere,
    }, level),
  });

  ipcMain.handle("computer:overview", () => computer.overview());
  ipcMain.handle("computer:respond", (_event, { promptId, answer }: { promptId: string; answer: PromptAnswer }) => {
    if (!["deny", "allow", "chat", "always", "done"].includes(answer)) throw new Error("not an answer");
    computer.respond(String(promptId), answer);
  });
  ipcMain.handle("computer:stop", (_event, { chatId, close }: { chatId?: string; close?: boolean }) =>
    computer.stop(typeof chatId === "string" ? chatId : undefined, close === true),
  );
  ipcMain.handle("computer:resume", (_event, { chatId }: { chatId?: string }) =>
    computer.resume(typeof chatId === "string" ? chatId : undefined),
  );
  ipcMain.handle("computer:reset-profile", (_event, { profile }: { profile: string }) =>
    computer.resetProfile(String(profile)),
  );
  ipcMain.on("computer:watch", (_event, { watch, activeChatId }: { watch?: ComputerWatch; activeChatId?: string }) =>
    computer.watch(
      watch && typeof watch.chatId === "string" && typeof watch.width === "number" ? watch : undefined,
      typeof activeChatId === "string" ? activeChatId : undefined,
    ),
  );
  ipcMain.handle("computer:paired-view", (_event, { chatId, machine, viewer, action }: { chatId: string; machine: string; viewer: string; action: string }) =>
    computer.paired?.view(String(chatId), String(machine), String(viewer), action) ?? { state: "ended" });
  ipcMain.handle("computer:paired-end", (_event, { chatId, machine }: { chatId: string; machine: string }) =>
    computer.paired?.endOutgoing(String(chatId), String(machine)));
  ipcMain.handle("computer:paired-preview", (_event, { chatId, machine }: { chatId: string; machine: string }) =>
    computer.paired?.preview(String(chatId), String(machine)));
  ipcMain.handle("computer:log", (_event, { chatId }: { chatId: string }) => computer.log(String(chatId)));
  ipcMain.handle("computer:pause", (_event, { chatId }: { chatId: string }) => computer.pause(String(chatId)));
  ipcMain.handle("computer:take-over", (_event, { chatId }: { chatId: string }) => computer.takeOver(String(chatId)));
  ipcMain.handle("computer:hand-back", (_event, { chatId }: { chatId: string }) => computer.handBack(String(chatId)));
  ipcMain.on("computer:input", (_event, { chatId, input }: { chatId: string; input: ComputerInput }) => {
    const valid = validComputerInput(input);
    if (valid) computer.input(String(chatId), valid);
  });
  ipcMain.handle("computer:pop-out", (_event, { chatId, workspace, here }: { chatId: string; workspace?: number; here?: boolean }) =>
    computer.popOut(String(chatId), typeof workspace === "number" ? workspace : undefined, here === true),
  );
  ipcMain.handle("computer:send-back", (_event, { chatId }: { chatId: string }) => computer.sendBack(String(chatId)));
  ipcMain.handle("computer:browser-install", () => computer.installBrowser());
  ipcMain.handle("computer:browser-uninstall", () => computer.uninstallBrowser());
  ipcMain.handle("computer:browser-extensions", (_event, { browserId }: { browserId: string }) =>
    computer.openBrowserExtensions(String(browserId)),
  );
  ipcMain.handle("computer:show-tab", (_event, { chatId, tab }: { chatId: string; tab: number }) => {
    if (!Number.isInteger(tab) || tab < 0) throw new Error("not a tab");
    return computer.showBrowserTab(String(chatId), tab);
  });
  ipcMain.handle("computer:omarchy", () => computerOmarchy());
  ipcMain.handle("computer:add-stop-bind", async (): Promise<ComputerOmarchy> => {
    if (!omarchy) throw new Error("Klein Computer's key bind is for Hyprland on Linux.");
    const bind = await omarchy.addStopBind();
    return { bind, plugin: await omarchy.plugin() };
  });
  ipcMain.handle("computer:install-plugin", async (): Promise<ComputerOmarchy> => {
    if (!omarchy) throw new Error("The bar widget is for Omarchy.");
    const plugin = await omarchy.installPlugin();
    return { bind: await omarchy.stopBind(), plugin };
  });
  ipcMain.handle("computer:request-permission", (_event, { permission }: { permission: string }) => {
    if (permission !== "accessibility" && permission !== "screen_recording") throw new Error("unknown permission");
    return computer.requestPermission(permission);
  });
  // System Settings > Privacy & Security, at the permission's own list.
  ipcMain.handle("computer:open-privacy", async (_event, { permission }: { permission: string }) => {
    if (process.platform !== "darwin") return;
    const pane = permission === "screen_recording" ? "Privacy_ScreenCapture" : "Privacy_Accessibility";
    await shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${pane}`);
  });
  ipcMain.handle("computer:resume-app", (_event, { pid }: { pid?: number }) =>
    computer.resumeApp(typeof pid === "number" && Number.isInteger(pid) && pid > 0 ? pid : undefined),
  );
  ipcMain.handle("computer:open-audit", async () => {
    const auditDir = computer.service.audit?.dir ?? join(profile, "computer", "audit");
    await mkdir(auditDir, { recursive: true });
    const failure = await shell.openPath(auditDir);
    if (failure) throw new Error(failure);
  });

  ipcMain.handle("layout:save", (_event, layout: Layout) => {
    const order = store.layout().projectOrder?.join("\n");
    store.saveLayout(layout);
    // Phones list projects in the sidebar's order.
    if (layout.projectOrder?.join("\n") !== order) mobile?.notifyProjectsChanged();
  });
  const accountProvider = (provider: unknown): ProviderId => {
    if (!PROVIDER_IDS.includes(provider as ProviderId)) throw new Error("Klein doesn't know that provider.");
    return provider as ProviderId;
  };
  const accountsChanged = (provider: ProviderId) => {
    renewAgents(provider);
    tellAccounts();
  };
  ipcMain.handle("accounts:standing", async (_event, { provider }: { provider: ProviderId }) => {
    const [accounts, { switching }] = await Promise.all([
      core.describeProviderAccounts(accountProvider(provider), { ask: false }),
      core.accountPreferences(),
    ]);
    return { accounts, switching };
  });
  ipcMain.handle("accounts:set-switching", async (_event, { switching }: { switching: AccountSwitching }) => {
    await core.setAccountSwitching(switching);
    tellAccounts();
  });
  ipcMain.handle("accounts:prefer", (_event, { provider, id }: { provider: ProviderId; id: string }) => preferAccount(accountProvider(provider), id));
  ipcMain.handle("accounts:list", async (_event, { provider }: { provider: ProviderId }) => {
    await loginEnv;
    return core.describeProviderAccounts(accountProvider(provider));
  });
  ipcMain.handle("accounts:signing-in", () => accountSignIns.state);
  ipcMain.handle("accounts:stop", () => accountSignIns.stop());
  ipcMain.handle("accounts:sign-in", async (_event, { provider, id }: { provider: ProviderId; id?: string }) => {
    const account = await accountSignIns.signIn(accountProvider(provider), id);
    if (account !== undefined) {
      core.clearProviderDetectionCache();
      renewAgents(provider);
    }
    return account;
  });
  ipcMain.handle("accounts:add", async (_event, input: AddProviderAccount) => {
    const provider = accountProvider(input?.provider);
    await core.addProviderAccount(input);
    accountsChanged(provider);
  });
  ipcMain.handle("accounts:change", async (_event, { provider, id, change }: { provider: ProviderId; id: string; change: ProviderAccountChange }) => {
    await core.updateProviderAccount(id, {
      ...(change.label !== undefined ? { label: change.label.slice(0, 60) } : {}),
      ...(change.enabled !== undefined ? { enabled: change.enabled } : {}),
    }, accountProvider(provider));
    // A label is only a name; agents don't need to hear of it.
    if (change.enabled !== undefined) accountsChanged(provider);
    else tellAccounts();
  });
  ipcMain.handle("accounts:remove", async (_event, { provider, id }: { provider: ProviderId; id: string }) => {
    await core.removeProviderAccount(id);
    mcpProblems.forgetAccount(id);
    accountsChanged(accountProvider(provider));
  });
  ipcMain.handle("mcp:standing", () => mcpProblems.standing());
  ipcMain.handle("usage:fetch", () => {
    analytics.feature("usage");
    // A second ask while one is out (a refresh, a reopened page) joins it.
    // Each piece goes to the page as it's read; the reply is the whole of it.
    usageFetch ??= loginEnv
      .then(() => fetchUsage({ cacheFile: join(profile, "usage-cache.jsonl"), onUpdate: (update) => send("klein:usage", update) }))
      .finally(() => {
        usageFetch = undefined;
      });
    return usageFetch;
  });
  // The model picker's: plans alone come back in under a second, a month of logs doesn't.
  ipcMain.handle("usage:plans", () => {
    plansFetch ??= loginEnv
      .then(() => fetchUsage({ activity: false }))
      .finally(() => {
        plansFetch = undefined;
      });
    return plansFetch;
  });
}

/** The Usage page's fetch in flight: spawning Codex and reading the logs twice at once helps nobody. */
let usageFetch: Promise<ProviderUsage[]> | undefined;
let plansFetch: Promise<ProviderUsage[]> | undefined;

/**
 * Without a menu, macOS binds ⌘W to "close window" — which would kill the app
 * instead of the front tab. Owning the menu puts the tab shortcuts where a
 * browser puts them and keeps the standard Edit roles (copy/paste) working.
 */
function buildMenu(): void {
  if (hosting) {
    if (client) client.send("chrome", windowState());
    return;
  }
  const state = chromeState ?? windowState();
  const tabItem = (label: string, command: MenuCommand) => ({
    label,
    accelerator: SHORTCUTS[command],
    click: () => send("klein:menu", command),
  });
  const template: MenuItemConstructorOptions[] = [
    ...(process.platform === "darwin"
      ? [{ role: "appMenu" as const }]
      : []),
    {
      label: "File",
      submenu: [
        tabItem("New Chat", "new-tab"),
        tabItem("Archive Chat", "close-tab"),
        tabItem("Bring Back Last Chat", "reopen-tab"),
        { type: "separator" },
        tabItem("Search Chats…", "search"),
        tabItem("Open Folder…", "open-project"),
        { type: "separator" },
        tabItem("Settings…", "settings"),
        { type: "separator" },
        ...(updates.ready !== null
          ? [
              {
                label: `Restart to Update to ${updates.ready.version}`,
                click: () => void restartToUpdate(),
              },
              { type: "separator" as const },
            ]
          : []),
        { role: "close", accelerator: "Shift+CmdOrCtrl+W" },
        // macOS has Quit in the app menu; elsewhere it ends the File menu.
        ...(process.platform === "darwin"
          ? []
          : [{ type: "separator" as const }, { role: "quit" as const, label: `Quit ${app.name}`, accelerator: "Ctrl+Q" }]),
      ],
    },
    {
      // Electron's own Edit menu for the platform, with Find in Chat added.
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        ...(process.platform === "darwin"
          ? [
              { role: "pasteAndMatchStyle" as const },
              { role: "delete" as const },
              { role: "selectAll" as const },
              { type: "separator" as const },
              {
                label: "Speech",
                submenu: [{ role: "startSpeaking" as const }, { role: "stopSpeaking" as const }],
              },
            ]
          : [{ role: "delete" as const }, { type: "separator" as const }, { role: "selectAll" as const }]),
        { type: "separator" },
        tabItem("Find in Chat…", "find"),
        tabItem("Dictate Message", "dictate"),
      ],
    },
    {
      label: "View",
      submenu: [
        tabItem("Toggle Sidebar", "toggle-history"),
        tabItem("Review Changes", "review"),
        tabItem("Toggle Terminal Panel", "run"),
        tabItem("Checklist", "checklist"),
        tabItem("Choose Model", "choose-model"),
        tabItem("Pin or Unpin Chat", "pin-chat"),
        ...(state.settings.computer.enabled
          ? [
              { type: "separator" as const },
              state.paused
                ? { label: "Resume Computer Use", click: () => workspace ? workspace.send("resumeComputer") : computer.resume() }
                : { label: "Stop All Computer Use", click: () => workspace ? workspace.send("stopComputer") : void computer.stop() },
            ]
          : []),
        { type: "separator" },
        tabItem("Back to the Previous Chat", "next-tab"),
        tabItem("Forward Through Recent Chats", "prev-tab"),
        tabItem("Next Chat That Needs You", "next-attention"),
        { type: "separator" },
        { label: "Reload Window", accelerator: "CmdOrCtrl+R", click: () => void refreshWindow("reload") },
        ...(desktop ? [{ label: `Restart ${app.name} and Keep Threads Running`, accelerator: "CmdOrCtrl+Shift+R", click: () => void refreshWindow("restart") }] : []),
        ...(!app.isPackaged ? [{ role: "toggleDevTools" as const }] : []),
        { type: "separator" },
        { role: "resetZoom" },
        // The stock Zoom In is CmdOrCtrl+Plus, which off macOS means
        // Ctrl+Shift+=. Take the unshifted key, like browsers do, and keep the
        // shifted one and the keypad working through hidden twins.
        { role: "zoomIn", accelerator: "CmdOrCtrl+=" },
        { role: "zoomIn", accelerator: "CmdOrCtrl+Plus", visible: false, acceleratorWorksWhenHidden: true },
        { role: "zoomIn", accelerator: "CmdOrCtrl+numadd", visible: false, acceleratorWorksWhenHidden: true },
        { role: "zoomOut" },
        { role: "zoomOut", accelerator: "CmdOrCtrl+numsub", visible: false, acceleratorWorksWhenHidden: true },
        { role: "togglefullscreen" },
      ],
    },
    // Off macOS the stock Window menu carries its own "Close" on CmdOrCtrl+W,
    // which beats Close Tab to the shortcut and quits the whole window.
    ...(process.platform === "darwin" ? [{ role: "windowMenu" as const }] : []),
    { role: "help", label: "Help", submenu: [tabItem("Help and Feedback", "help")] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow(): void {
  if (!app.isPackaged && process.platform === "darwin") {
    app.dock?.setIcon(join(here, "../build/icon.png"));
  }
  const saved = desktop ? chromeState?.bounds : store.windowBounds();
  const bounds = restoreBounds(
    saved,
    screen.getAllDisplays().map((display) => display.workArea),
    { width: 1180, height: 820 },
  );
  const dark = nativeTheme.shouldUseDarkColors;
  const size = { ...bounds, minWidth: 720, minHeight: 520 };
  const background = windowBackground(chromeState?.settings ?? store.settings(), dark);
  const native = nativeIpc && new NativeWindow({
    program: windowProgram(app.isPackaged, process.resourcesPath, dirname(here)),
    socket: windowSocket(profile),
    ipc: nativeIpc,
    options: { ...size, background },
    dark: () => nativeTheme.shouldUseDarkColors,
    env: { ...process.env, KLEIN_WINDOW_KEEP: join(profile, "window.json") },
  });
  const electron = native ? undefined : new BrowserWindow({
    ...(!app.isPackaged && process.platform !== "darwin"
      ? { icon: join(here, "../build/icon.png") }
      : {}),
    ...size,
    backgroundColor: background,
    ...(process.platform === "darwin"
      ? { titleBarStyle: "hiddenInset" as const, trafficLightPosition: { x: 16, y: 13 } }
      : process.platform === "win32"
        ? {
            titleBarStyle: "hidden" as const,
            titleBarOverlay: titleBarOverlay(store.settings(), dark),
          }
        : // Linux window managers (tiling ones especially) close and resize
          // windows themselves; painted-on controls only take up the corner.
          { titleBarStyle: "hidden" as const }),
    webPreferences: {
      preload: join(here, "preload.cjs"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      webviewTag: false,
      // Prompts are full of identifiers, paths and flags, and nothing offers
      // the suggestions; this also skips fetching a dictionary from Google.
      spellcheck: false,
    },
  });

  window = native ?? electron!;
  if (electron) panelBrowsers.attach(electron);

  // The normal bounds are kept while maximized, so unmaximizing after a
  // relaunch goes back to the size the window had before.
  if (saved?.maximized === true) window.maximize();
  const remember = () => {
    if (!window || window.isDestroyed() || window.isMinimized()) return;
    const bounds = window.getNormalBounds();
    const next = {
      width: bounds.width,
      height: bounds.height,
      x: bounds.x,
      y: bounds.y,
      ...(window.isMaximized() ? { maximized: true } : {}),
    };
    if (workspace) workspace.send("bounds", next);
    else store.saveWindowBounds(next);
  };
  // A drag or resize fires these many times a second; the bounds are only
  // worth saving once it settles, and always on the way out.
  let rememberTimer: ReturnType<typeof setTimeout> | undefined;
  const rememberSoon = () => {
    clearTimeout(rememberTimer);
    rememberTimer = setTimeout(remember, 500);
  };
  window.on("resize", rememberSoon);
  window.on("move", rememberSoon);
  window.on("maximize", remember);
  window.on("unmaximize", remember);
  window.on("focus", () => workspace ? workspace.send("focus", true) : void mobile.refresh());
  window.on("blur", () => workspace?.send("focus", false));
  // Super+W and ⇧⌘W close the window, which quits; ask first if that stops work.
  window.on("close", (event) => {
    clearTimeout(rememberTimer);
    remember();
    if ((desktop || native) && quitPhase === "running") {
      event.preventDefault();
      app.quit();
      return;
    }
    const work = stopConfirmed || quitPhase !== "running" ? "" : activeWork();
    if (!work) return;
    event.preventDefault();
    void confirmStop(work).then((stop) => {
      if (stop) window?.close();
    });
  });

  // Log renderer stalls so unresponsive freezes leave a trace.
  let unresponsiveAt = 0;
  window.on("unresponsive", () => {
    unresponsiveAt = Date.now();
    console.warn(`[klein] renderer became unresponsive (live sessions: ${live.size})`);
  });
  window.on("responsive", () => {
    if (unresponsiveAt > 0) {
      console.warn(`[klein] renderer responsive again after ${Date.now() - unresponsiveAt}ms`);
      unresponsiveAt = 0;
    }
  });

  // A crashed page leaves a blank window (packaged builds have no Reload)
  // while its sessions keep running here. Reload once automatically; if it
  // crashes again within 10s, ask the user rather than reload-looping.
  let crashedAt = 0;
  window.webContents.on("render-process-gone", (_event, details) => {
    if (details.reason === "clean-exit" || quitPhase !== "running" || !window || window.isDestroyed()) return;
    if (workspace) workspace.send("rendererCrash");
    else analytics.crash();
    if (workspace) workspace.send("pause");
    else pauseWindow();
    console.error(
      `[klein] render-process-gone: reason=${details.reason} exitCode=${details.exitCode} (live sessions: ${live.size})`,
    );
    const crashed = window;
    const now = Date.now();
    if (now - crashedAt >= 10_000) {
      crashedAt = now;
      crashed.webContents.reload();
      return;
    }
    void dialog
      .showMessageBox(crashed, {
        type: "error",
        message: "Klein's window stopped working",
        detail: `The page ${details.reason === "oom" ? "ran out of memory" : `quit unexpectedly (${details.reason})`}. Reload it to pick your chats back up.`,
        buttons: ["Reload", "Quit"],
        defaultId: 0,
        cancelId: 0,
      })
      .then(({ response }) => {
        if (response === 1) app.quit();
        else if (!crashed.isDestroyed()) crashed.webContents.reload();
      });
  });
  // The live view takes no frames while nobody can see them. Hyprland has
  // no minimize and keeps a window on another workspace "visible", so while
  // Klein is not focused it asks Hyprland (read-only) every few seconds
  // whether Klein's window is on a workspace a monitor shows.
  let onScreen = true;
  let onScreenTimer: NodeJS.Timeout | undefined;
  const visible = () => {
    const seen = !!window && !window.isDestroyed() && window.isVisible() && !window.isMinimized() && onScreen;
    if (workspace) workspace.send("visible", seen);
    else computer.setVisible(seen);
  };
  const checkOnScreen = async () => {
    const signature = (workspace ? await workspace.call<boolean>("watching").catch(() => false) : computer.watching) ? hostInstance() : undefined;
    if (!signature) return;
    const shown = await new Hypr(signature).windowShown(native?.pid ?? process.pid).catch(() => undefined);
    // Focused again meanwhile: it is seen.
    if (onScreenTimer === undefined) return;
    onScreen = shown ?? true;
    visible();
  };
  for (const name of ["show", "hide", "minimize", "restore"] as const) window.on(name as "show", visible);
  if (process.platform === "linux") {
    window.on("blur", () => {
      clearInterval(onScreenTimer);
      onScreenTimer = setInterval(() => void checkOnScreen(), 3000);
    });
    window.on("focus", () => {
      clearInterval(onScreenTimer);
      onScreenTimer = undefined;
      onScreen = true;
      visible();
    });
    window.on("closed", () => clearInterval(onScreenTimer));
  }

  // React cleanup cannot run after a renderer crash or forced reload.
  const restorePlayback = () => { void dictationAudio.setRecording(false); };
  window.webContents.on("render-process-gone", restorePlayback);
  window.webContents.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument) restorePlayback();
  });
  window.webContents.on("destroyed", restorePlayback);

  // The island is a window too: with it around, closing Klein's wouldn't quit.
  window.on("closed", () => {
    island?.destroy();
    island = undefined;
  });

  if (native) {
    native.webContents.on("render-process-gone", () => surfaces.closeAll());
    native.webContents.on("did-start-navigation", () => surfaces.closeAll());
    native.on("closed", () => surfaces.closeAll());
    // Once main is done with it: quitting closes Electron's windows by itself, not this one.
    app.on("before-quit", () => { if (quitPhase === "done") native.destroy(); });
    native.start();
  }
  if (!electron) return;

  // The preload exposes privileged IPC; never let this window leave dist/.
  // External links from rendered markdown open in the system browser instead.
  // Reloads go through window:reload, which doesn't navigate.
  electron.webContents.on("will-navigate", (event, url) => {
    event.preventDefault();
    if (url.startsWith("https://") || url.startsWith("http://")) void shell.openExternal(url);
  });
  // Keep sandboxed frames confined to the visualization protocol.
  electron.webContents.on("will-frame-navigate", (details) => {
    if (!details.isMainFrame && !details.url.startsWith("klein-viz://")) details.preventDefault();
  });
  electron.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://") || url.startsWith("http://")) void shell.openExternal(url);
    return { action: "deny" };
  });
  // Chromium shows no menu of its own: Cut/Copy/Paste and Copy Link on right-click.
  electron.webContents.on("context-menu", (_event, params) => {
    const template = contextMenuTemplate(params, (url) => clipboard.writeText(url));
    if (template.length > 0) Menu.buildFromTemplate(template).popup({ window: electron });
  });

  // Held down, ⌘T and ⌘W would repeat their menu accelerators: a burst of
  // new chats, or a row of tabs gone. Each takes one press.
  electron.webContents.on("before-input-event", (event, input) => {
    const command = process.platform === "darwin" ? input.meta : input.control;
    // On a non-Latin layout the accelerators still fire through the US key, so go by its code.
    const letter = /^[a-z]$/i.test(input.key) ? input.key.toLowerCase() : input.code.replace(/^Key/, "").toLowerCase();
    if (input.isAutoRepeat && command && !input.alt && (letter === "t" || letter === "w")) {
      event.preventDefault();
    }
  });

  const fixture = process.env["DEMO_FIXTURE"];
  void electron.loadFile(
    join(here, "index.html"),
    fixture !== undefined && fixture !== ""
      ? {
          query: {
            fixture: "1",
            ...(process.env["DEMO_PET"] ? { pet: process.env["DEMO_PET"] } : {}),
            ...(process.env["DEMO_WORKFLOW"] ? { workflow: process.env["DEMO_WORKFLOW"] } : {}),
            ...(process.env["DEMO_PANEL"] ? { panel: process.env["DEMO_PANEL"] } : {}),
          },
        }
      : undefined,
  );

  const shot = process.env["DEMO_SCREENSHOT"];
  if (shot !== undefined && shot !== "") {
    const delay = Number(process.env["DEMO_SCREENSHOT_DELAY"] ?? 1200);
    electron.webContents.once("did-finish-load", () => {
      setTimeout(async () => {
        const image = await electron.webContents.capturePage();
        writeFileSync(shot, image.toPNG());
        app.quit();
      }, delay);
    });
  }
}

/**
 * Allow clipboard writes and audio-only dictation in the main window.
 * Refuse the rest, and never let any web contents host a
 * <webview> or open a window of its own.
 */
function lockDownWebContents(): void {
  // No field spell-checks (see webPreferences), so don't fetch a dictionary either.
  electronSession.defaultSession.setSpellCheckerEnabled(false);
  electronSession.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) =>
    callback(permission === "clipboard-sanitized-write" ||
      (permission === "media" && microphoneAllowed(contents === window?.webContents, details))),
  );
  electronSession.defaultSession.setPermissionCheckHandler((contents, permission, _origin, details) =>
    permission === "clipboard-sanitized-write" ||
      (permission === "media" && microphoneAllowed(contents === window?.webContents, details)),
  );
  app.on("web-contents-created", (_event, contents) => {
    contents.on("will-attach-webview", (event) => event.preventDefault());
    contents.setWindowOpenHandler(({ url }) => {
      if (url.startsWith("https://") || url.startsWith("http://")) void shell.openExternal(url);
      return { action: "deny" };
    });
  });
}

/**
 * workspace.json or chats.db didn't read back as it was left: say so, and
 * where the damaged file went. Restored from its backup, only the last changes
 * before the previous quit can be missing, or a day of chats, as those are
 * copied daily; with neither readable, it started empty.
 */
function reportStoreLoad(): void {
  if (store.loadState !== "corrupt" && store.loadState !== "recovered") return;
  const where = store.corruptPath;
  const movedAside = where !== undefined && where.includes(".corrupt-");
  const recovered = store.loadState === "recovered";
  const missing = store.chatsRecovered ? "Messages from the last day" : "The last few changes before Klein last quit";
  const detail = !store.writable
    ? `Klein won't save changes this session because ${store.writeError}. The file is still in place.\n${where ?? "workspace.json"}`
    : recovered
      ? `${missing} may be missing.${movedAside ? `\n\nThe damaged file was kept at:\n${where}` : ""}`
      : movedAside
        ? `The damaged file was kept at:\n${where}\n\nKlein started with an empty workspace. Your chats may be recoverable from that file.`
        : "Klein started with an empty workspace.";
  const options = {
    type: recovered && store.writable ? ("info" as const) : ("warning" as const),
    message: recovered ? "Klein restored its workspace from a backup" : "Klein couldn't read its saved workspace",
    detail,
    buttons: ["OK"],
  };
  void (window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options));
}

/**
 * Folders from a launch that came in while this instance was still winding
 * down (it holds the single-instance lock until then). Rather than drop it,
 * start afresh with them once this one has quit.
 */
let relaunchFolders: string[] | undefined;
/** Restarting into an update: the installer starts Klein again by itself. */
let updating = false;

function showWindow(): void {
  if (hosting) client?.send("show");
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

app.on("second-instance", (_event, argv, workingDirectory) => {
  if (hosting) return;
  if (desktop && quitPhase === "running" && !workspace) {
    launchFolders.push(...folderArgs(argv, workingDirectory, ARGV_APP_PATH));
    launchLinks.push(...linksInArgv(argv));
    return;
  }
  if (desktop && quitPhase === "running" && workspace) {
    if (argv.includes("--restart")) void refreshWindow("restart");
    else if (argv.includes("--reload")) void refreshWindow("reload");
    else {
      workspace.send("launch", { argv, folders: folderArgs(argv, workingDirectory, ARGV_APP_PATH), links: linksInArgv(argv) });
      if (!computerCommand(argv)) showWindow();
    }
    return;
  }
  // `klein --computer-stop` from a key bind must not pull Klein in front.
  if (computer?.handleArgv(argv, showWindow)) return;
  // A klein:// link (Linux and Windows pass it as an argument).
  const links = linksInArgv(argv);
  if (links.length > 0 && quitPhase === "running") openLinks(links);
  // `klein <folder>` with Klein already running: open it here.
  const folders = folderArgs(argv, workingDirectory, ARGV_APP_PATH);
  if (quitPhase !== "running") {
    // Folders can't ride along into the installer's relaunch, so they're dropped.
    if (!updating) relaunchFolders = [...(relaunchFolders ?? []), ...folders];
    return;
  }
  if (folders.length > 0) openFolders(folders);
  showWindow();
});

// macOS hands links over as an event, also the one Klein was started with.
app.on("open-url", (event, url) => {
  event.preventDefault();
  openLinks([url]);
});

void app.whenReady().then(startUp).catch((error: unknown) => {
  // Left alone, a failed start is a process with no window holding the
  // single-instance lock, so every later launch just exits. app.exit skips
  // before-quit, which would flush a store that may be half built.
  console.error("Klein couldn't start.");
  dialog.showErrorBox("Klein couldn't start", error instanceof Error ? (error.stack ?? error.message) : String(error));
  app.exit(1);
});

async function startUp(): Promise<void> {
  if (!primaryInstance || stopOnly) return;
  if (desktop) return startDesktop();
  // Before anything can spawn an agent: chats and phones do.
  const reaper = new GroupReaper();
  onProcessGroup((pgid) => reaper.track(pgid));
  lockDownWebContents();
  const userDataDir = profile;
  store = new WorkspaceStore(userDataDir, dataDir, { worker: true });
  const upkeep = new StorageUpkeep(userDataDir, join(here, "storage-worker.mjs"));
  storage = upkeep;
  store.onLongLog = () => upkeep.run({ kind: "chats" });
  store.onChatsDeleted = () => upkeep.run({ kind: "deleted" });
  timelines = new TimelineStore(userDataDir, { worker: true });
  timelines.onLongLog = () => upkeep.run({ kind: "timelines" });
  timelines.readAgain(store.continuedElsewhere);
  analytics = new Analytics({
    profile, version: app.getVersion(), packaged: app.isPackaged,
    country: app.getLocaleCountryCode().toUpperCase(),
  });
  // The opt-out survives restoring an older workspace or a damaged settings file.
  const preferences = store.settings();
  if (preferences.telemetryEnabled !== false &&
      (analytics.optedOut || preferences.telemetryEnabled !== true || store.loadState === "corrupt" || store.loadState === "recovered")) {
    store.saveSettings({ ...preferences, telemetryEnabled: false });
  }
  app.once("before-quit", () => analytics.stop());
  // klein:// links open here. Packaged only: a development build would take them from the installed Klein.
  if (!hosting && app.isPackaged && !app.isDefaultProtocolClient(DEEP_LINK_SCHEME)) app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME);
  idleAgents.start(idleAgentMs < IDLE_AGENT_MS ? 500 : undefined);
  mobileSessions = new DesktopSessions({
    readTimeline,
    restoreMedia: async (chat) => {
      const project = store.chatProject(chat);
      const saved = project && await readTimeline(chat);
      if (saved) store.restoreMedia(chat.id, await replyMedia.restore(saved.items, chat.id, chatDir(chat, project)));
    },
    chats: () => {
      const active = store.activeChats().filter((chat) => chat.connectionId === LOCAL_CONNECTION_ID);
      if (live.size === 0) return active;
      const seen = new Set(active.map((chat) => chat.id));
      for (const entry of live.values()) {
        if (entry.connectionId !== LOCAL_CONNECTION_ID || seen.has(entry.chatId)) continue;
        const chat = store.chat(entry.chatId);
        if (chat !== undefined && chat.connectionId === LOCAL_CONNECTION_ID) {
          seen.add(chat.id);
          active.push(chat);
        }
      }
      return active;
    },
    chat: (id) => {
      const record = store.chat(id);
      if (record === undefined || record.connectionId !== LOCAL_CONNECTION_ID) return undefined;
      if (record.transcript.length > 0 || record.forkContext !== undefined) return record;
      for (const entry of live.values()) if (entry.chatId === id) return record;
      return undefined;
    },
    projects: () => store.projects().filter((project) => project.connectionId === undefined),
    chatProject: (chat) => {
      const project = store.chatProject(chat);
      return project?.connectionId === undefined ? project : undefined;
    },
    start: async (chat) => {
      const result = await startSession({ projectId: chat.projectId, chatId: chat.id, connectionId: chat.connectionId, provider: chat.provider });
      return requireLive(result.sessionId).session;
    },
    used: (chatId) => {
      for (const entry of live.values()) if (entry.chatId === chatId) entry.usedAt = Date.now();
    },
    create: async (provider, options, nativeSessionId) => {
      if (nativeSessionId !== undefined) {
        const chat = store.chats().map((chat) => store.chat(chat.id)!).find((chat) => chat.provider === provider && chat.nativeSessionId === nativeSessionId);
        if (chat === undefined) throw new Error("That conversation is no longer in the workspace.");
        return mobileSessions.open(chat.id);
      }
      const path = options.cwd ?? store.projects().find((project) => project.connectionId === undefined)?.path ?? app.getPath("home");
      const received = await mobile?.machine?.workspaces.locate(path);
      const root = received ? received.project ?? join(dataDir ?? profile, "Incoming tasks") : path;
      // Keep the empty grouping folder separate from all private workspaces.
      if (received && !received.project) await mkdir(root, { recursive: true, mode: 0o700 });
      const project = store.projects().find((project) => project.connectionId === undefined && project.path === root) ?? store.ensureProject(root);
      // A paired client already chose this host and may have just synced a
      // checkout. Do not run local routing again or bounce it to another host.
      const result = await openSession({ projectId: project.id, connectionId: LOCAL_CONNECTION_ID, provider,
        ...(options.permissionMode !== undefined ? { mode: options.permissionMode } : {}),
        ...(options.model !== undefined ? { model: options.model } : {}) },
        undefined, received ? { id: received.id, workspace: { ...received, cwd: path } } : undefined);
      const entry = requireLive(result.sessionId);
      const chat = store.chat(result.chatId)!;
      sendWorkspace();
      return mobileSessions.bind(chat, entry.session);
    },
    warmSession: async (params) => {
      const path = params.cwd ?? store.projects().find((project) => project.connectionId === undefined)?.path ?? app.getPath("home");
      const project = store.projects().find((project) => project.connectionId === undefined && project.path === path);
      return warmLocalSession({
        provider: params.provider,
        cwd: path,
        ...(project !== undefined ? { project } : {}),
        ...(params.permissionMode !== undefined ? { mode: params.permissionMode } : {}),
        ...(params.model !== undefined ? { model: params.model } : {}),
        ...(params.reasoningEffort !== undefined ? { reasoningEffort: params.reasoningEffort } : {}),
      });
    },
    setModel: async (host, model) => {
      const { session } = host;
      await session.setModel(model);
      if (live.get(session.id)?.session !== session) return;
      store.updateChat(host.id, { pickedModel: model });
    },
    setPermissionMode: async (host, mode) => {
      const { session } = host;
      await session.setPermissionMode(mode);
      if (live.get(session.id)?.session !== session) return;
      computer.setMode(session.id, mode);
      threads.setMode(session.id, mode);
      store.updateChat(host.id, { mode });
    },
    answerComputerPrompt: (chatId, promptId, answer) => computer.respond(promptId, answer, chatId),
    // Phones get the menu the desktop has, down to the same code; the window follows each change.
    threadActions: ["rename", "pin", "archive", "fork", "handoff"],
    update: async (chat, changes) => {
      if (changes.title !== undefined) {
        renameChat(chat.id, changes.title);
        send("klein:chat-title", { chatId: chat.id, title: store.chat(chat.id)!.title });
      }
      if (changes.pinned !== undefined) {
        store.pinChat(chat.id, changes.pinned);
        send("klein:chat-changed", { chatId: chat.id, pinned: changes.pinned });
      }
      if (changes.archived !== undefined) {
        archiveChat(chat.id, changes.archived);
        if (changes.archived) send("klein:chat-changed", { chatId: chat.id, archived: true });
      }
      sendWorkspace();
    },
    fork: async (chat) => {
      const fork = await forkWholeChat(chat);
      sendWorkspace();
      return fork;
    },
    prompt: promptFromPhone,
    replaceQueued: replaceFromPhone,
    handoff: promptFromPhone,
  });
  store.onWriteError = (message) => send("klein:store-error", message ?? null);
  autoPermission = new AutoPermissionService({
    userDataDir,
    defaultModelDirs: [
      join(userDataDir, "models", "auto-permission"),
      ...(app.isPackaged
        ? [join(process.resourcesPath, "models", "auto-permission")]
        : [
            join(here, "../ml/auto-permission/artifacts/auto-permission-v1"),
            join(here, "../ml/auto-permission/artifacts/auto-permission"),
          ]),
    ],
    settings: currentSettings().autoPermission,
    onLog: (message) => console.warn(message),
    impliedByRequest: (request, cwd, said) => {
      const settings = store.settings();
      return impliedByRequest(connections.get(LOCAL_CONNECTION_ID), { provider: settings.textProvider, model: settings.textModel }, request, cwd, said);
    },
  });
  mcpProblems = new McpProblems(join(userDataDir, "mcp-problems.json"), () => store.settings().mcpServers);
  attachments = new AttachmentStore(userDataDir);
  drafts = new DraftStore(join(userDataDir, "drafts.json"));
  imports = new ChatImports({
    store,
    timelines,
    attachments,
    codexBinary: async () => {
      await ensureLoginShellEnv();
      const codex = (await connections.get(LOCAL_CONNECTION_ID).detect()).find((status) => status.provider === "codex");
      return codex?.installed === true ? codex.path : undefined;
    },
  });
  avatars = new Avatars(join(userDataDir, "avatars"));
  projectImages = new ProjectImages(join(userDataDir, "project-icons"));
  if (process.platform === "linux" && omarchyEnabled()) {
    omarchy = new Omarchy({
      host: () => {
        const signature = hostInstance();
        return signature ? new Hypr(signature) : undefined;
      },
      pluginSource: app.isPackaged
        ? join(process.resourcesPath, "omarchy-plugin", PLUGIN_ID)
        : join(here, "..", "resources", "omarchy-plugin", PLUGIN_ID),
      klein: kleinCommand(),
      // Like every other notification, these follow Settings > Notifications.
      notifications: () => store.settings().notifications,
      fallbackNotify: (headline, body, chatId) => {
        const tab = chatId;
        if (!Notification.isSupported()) return;
        const notification = new Notification({ title: headline, body, silent: false });
        notification.on("click", () => {
          showWindow();
          send("klein:computer", { type: "show", chatId: tab } satisfies ComputerEvent);
        });
        notification.show();
      },
    });
    void omarchy.accent().then((accent) => (computerAccent = accent));
    omarchy.watchAccent((accent) => {
      computerAccent = accent;
      send("klein:computer", { type: "accent", ...(accent !== undefined ? { color: accent } : {}) } satisfies ComputerEvent);
    });
  }
  const nativeDir = app.isPackaged ? join(process.resourcesPath, "native") : join(here, "native");
  // macOS: Klein.app/Contents/Helpers/Klein Computer.app, or the development build in dist/native.
  const macHelper = process.platform === "darwin"
    ? findMacHelper({ ...(app.isPackaged ? { resourcesPath: process.resourcesPath } : {}), appDir: dirname(here) }) : undefined;
  computer = new KleinComputer({
    remote: () => remote,
    notifyTurn: (chatId, title, body) => notify({ tabId: store.layout().tabs.find((tab) => tab.chatId === chatId)?.id ?? chatId, title, body }),
    pairing: {
      connections: () => connections,
      allowed: () => store.pairedAgents(),
      confirm: async (message, detail, accept) => {
        const options: Electron.MessageBoxOptions = {
          type: "question", title: "Klein Computer", message, detail,
          buttons: ["Deny", accept], defaultId: 0, cancelId: 0, noLink: true,
        };
        const answer = hosting
          ? await requireClient().call<{ response: number }>("confirm", options)
          : window && !window.isDestroyed() ? await dialog.showMessageBox(window, options) : undefined;
        return answer?.response === 1;
      },
    },
    userData: userDataDir,
    nativeDir,
    // Built on the user's machine against their Hyprland, only when they turn it on.
    pluginSource: app.isPackaged ? join(process.resourcesPath, "native", "klein-hypr.cpp") : join(dirname(here), "native", "klein-hypr", "klein-hypr.cpp"),
    mcpScript: unpackedPath(join(here, "computer-mcp.mjs")),
    browserHostScript: unpackedPath(join(here, "browser-host.mjs")),
    ...(process.platform === "darwin" ? { browserNativeHost: app.isPackaged ? join(process.resourcesPath, "..", "Helpers", "klein-browser-host") : join(here, "native", "klein-browser-host") } : {}),
    browserExtension: join(app.isPackaged ? process.resourcesPath : here, "browser-extension"),
    settings: () => currentSettings().computer,
    saveSettings: (next) => store.saveSettings({ ...currentSettings(), computer: next }),
    send: (event: ComputerEvent) => {
      send("klein:computer", event);
      mobileSessions.computerEvent(event);
      if (event.type === "prompt") bringBack(event.prompt.chatId);
    },
    sendFrame: (frame) => send("klein:computer-frame", frame),
    onPausedChange: () => buildMenu(),
    focused: () => hosting ? focused : !!window && !window.isDestroyed() && window.isFocused(),
    chatTitle: (chatId) => store.chat(chatId)?.title,
    userMessages: (chatId) => userWords.in(chatId),
    ...(omarchy ? { omarchy } : {}),
    version: app.getVersion(),
    ...(process.platform === "darwin" ? { macHelper } : {}),
  });
  sites = startSites({
    ipc: hosting ? handlers : windowIpc,
    root: join(userDataDir, "sites"),
    mcpScript: unpackedPath(join(here, "sites-mcp.mjs")),
    serverScript: join(here, "site-server.mjs"),
    version: app.getVersion(),
    send,
    windowReady: () => rendererBootstrapped && (hosting || (!!window && !window.isDestroyed())),
    looksOnly: (chatId) => store.chat(chatId)?.mode === "read-only",
  });
  visualizations = new VizHost({
    root: join(userDataDir, "visualizations"),
    mcpScript: unpackedPath(join(here, "visualize-mcp.mjs")),
    version: app.getVersion(),
  });
  remoteMedia = new RemoteMediaCache(join(userDataDir, "visualizations"));
  replyMedia = new ReplyMediaStore({
    root: join(userDataDir, "visualizations"),
    takeShown: (chatId, tool, input) => visualizations.takeShown(chatId, tool, input),
  });
  checklists = new ChecklistHost({
    root: join(userDataDir, "checklists"),
    mcpScript: unpackedPath(join(here, "checklist-mcp.mjs")),
    version: app.getVersion(),
    onChange: (event) => send("klein:checklist", event),
  });
  threads = new ThreadHost({
    machineLabel: (id) => connections.get(id).info.label,
    machineTool: (caller, name, args, signal) => machineTool(machines,
      async (id, provider, projectId) => (await probeModels(id, provider, projectId)).models.map((model) => model.id),
      caller, name, args, signal),
    mcpScript: unpackedPath(join(here, "threads-mcp.mjs")),
    version: app.getVersion(),
    chats: () => store.activeChats(),
    chat: (id) => store.chat(id),
    projects: () => store.projects(),
    modeOf: (chat) => chat.mode ?? store.settings().defaultMode,
    activity: chatActivity,
    interrupt: interruptChat,
    rename: (chatId, title) => {
      store.updateChat(chatId, { title });
      send("klein:chat-title", { chatId, title });
    },
    request: askWindow,
    providers: async () => {
      await ensureLoginShellEnv();
      return connections.get(LOCAL_CONNECTION_ID).detect();
    },
    models: async (provider, projectId) => (await probeModels(LOCAL_CONNECTION_ID, provider, projectId)).models,
    usage: (providers) => fetchUsage({ providers, activity: false }),
    diff: reviewDiff,
    worktreeChanges,
    report: (report) => send("klein:thread-report", report),
  });
  backdrops = new BackdropLibrary(userDataDir, () => {
    const settings = store.settings();
    return [settings.backdrop.image, ...settings.presets.map((preset) => preset.backdrop.image)];
  });
  themes = new ThemeLibrary({
    dir: join(userDataDir, THEMES_FOLDER),
    ...(omarchy ? { omarchyDir: omarchy.themeDir } : {}),
    onChange: (list) => {
      // Omarchy switching to a light theme, say, flips the window with it.
      applyTheme(store.settings());
      send("klein:themes", list);
    },
  });
  pets = new PetLibrary({
    dir: join(userDataDir, PETS_FOLDER),
    codexDir: join(process.env["CODEX_HOME"] ?? join(app.getPath("home"), ".codex"), "pets"),
    onChange: (list) => send("klein:pets", list),
    trash: (path) => shell.trashItem(path),
  });
  // Independent disk loads & watcher setups run in parallel before creating the window.
  await Promise.all([
    checklists.load(),
    drafts.load().then(() => drafts.restoreFiles((owner, files) => attachments.restore(owner, files))),
    themes.start().then(() => applyTheme(store.settings())),
    pets.start(),
  ]);
  // With the theme on "system", the OS can flip light/dark under us.
  nativeTheme.on("updated", () => applyTheme(store.settings()));
  handleAttachmentProtocol(join(userDataDir, "attachments"));
  handleMediaProtocol(join(userDataDir, "visualizations"));
  handleVizProtocol({ root: join(userDataDir, "visualizations"), fonts: join(here, "fonts") });
  if (!hosting && launchFolders.length > 0) {
    openFolders(launchFolders.splice(0));
  }
  connections = new ConnectionRegistry(
    store,
    localLabel(),
    (info) => {
      send("klein:connection", info);
      // Each time a server comes up: its folders may have changed meanwhile.
      const was = connectedServers.has(info.id);
      if (info.status === "connected") connectedServers.add(info.id);
      else connectedServers.delete(info.id);
      if (info.kind === "remote" && info.status === "connected" && !was) {
        void refreshRepos(info.id);
        void reattach(info.id);
      }
    },
    (connectionId) => void reattach(connectionId),
    (update) => send("klein:remote-workspace", update),
  );
  sides = new SideQuestions({
    source: sideSource,
    transcript: (chatId) => store.chat(chatId)?.transcript,
    send: (sideId, event) => send("klein:side", { sideId, event: serializableEvent(event) }),
    startTimeoutMs: START_TIMEOUT_MS,
    codexConfig: { [CODEX_COMPUTER_PLUGIN]: false, [CODEX_VISUALIZE_PLUGIN]: false },
  });
  // Chats nothing was said in are dropped, with whatever they left on disk —
  // again only from a workspace read back intact, where an empty chat is one.
  const empty = store.loadState === "loaded" ? store.pruneEmptyChats() : [];
  // A link that died while the computer slept looks fine until a ping times
  // out; check straight away so a Stop pressed on waking doesn't hang.
  powerMonitor.on("resume", () => connections.checkAll());
  powerMonitor.on("unlock-screen", () => connections.checkAll());
  machines = new Machines({
    profile, directory: join(dataDir ?? profile, "compute"), registry: connections, store,
    incoming: () => mobile?.machine,
    counterpart,
    active: () => [...live.values()].filter((entry) => entry.connectionId === LOCAL_CONNECTION_ID && chatActivity(entry.chatId).running).length,
    power: () => ({
      idleSeconds: powerMonitor.getSystemIdleTime(),
      ...(process.platform !== "linux" && { onBattery: powerMonitor.isOnBatteryPower() }),
      ...(process.platform === "darwin" && { thermal: powerMonitor.getCurrentThermalState() }),
    }),
    emit: (snapshot) => {
      send("klein:machines", snapshot);
      if (snapshot.pending.some((item) => !item.error)) setImmediate(checkPendingTransfers);
    },
    confirm: askHere,
    finished: (id, title, success) => notify({ tabId: "machines:job:" + id, title, body: success ? "Command completed" : "Command stopped or failed" }),
    asks: (chatId, setup) => send("klein:chat-changed", { chatId, setup }),
    setupEnded: (runId, end) => setupOutput({ runId, ...end }),
  });
  // Copies on other computers had a setup of their own once. A project without one takes it over.
  for (const [id, earlier] of Object.entries(machines.state.earlier)) {
    const project = store.project(id);
    if (!project || project.connectionId !== undefined) continue;
    const { custom, repo, repoError } = await projectSetupInfo(project);
    if (!custom && !repo && repoError === undefined) store.setProjectSetup(id, setupFromEarlier(earlier));
  }
  if (Object.keys(machines.state.earlier).length > 0) {
    store.flush();
    void machines.state.save().catch(() => undefined);
  }
  remote = new RemoteControls({
    screen: await loadScreenHost({
      helper: process.platform === "darwin" ? macHelper : process.platform === "linux" ? join(nativeDir, "klein-screen") : undefined,
      log: (line) => console.warn(`klein remote control: ${line}`),
    }, app.isPackaged),
    name: localLabel,
    enabled: () => store.remoteControl(),
    saveEnabled: (enabled) => store.setRemoteControl(enabled),
    remoteAccess: () => store.mobileEnabled(),
    peers: new PairedScreens(() => connections),
    agent: {
      target: (chatId) => computer.agentScreen(chatId),
      take: (chatId) => computer.takeOver(chatId),
      release: (chatId) => void computer.service.handBack(chatId).catch(() => undefined),
    },
    log: remoteLog(join(userDataDir, "remote-control.json")),
    onState: (state) => send("klein:remote", { type: "state", state }),
    // Someone at this computer should know whatever their notification
    // settings say, so this doesn't follow them.
    onStarted: ({ device, through, agentDesktop, viewOnly }) => {
      const verb = viewOnly ? "watching" : "controlling";
      const what = agentDesktop ? "an agent's desktop" : through ?? "this computer";
      const request: NotifyRequest = { tabId: "machines:screen", title: `${device} is ${verb} ${what}`, body: "You can stop it in Klein." };
      if (store.settings().notifications) notify(request);
      else systemNotify(request);
    },
  });
  mobile = new MobileGateway({
    machine: machines.hostOptions,
    remoteControl: remote,
    ...(computer.paired ? { pairedComputer: computer.paired.host } : {}),
    token: () => store.mobileToken(),
    sessionSource: mobileSessions,
    projects: () => projectsForPhones(store.projects(), store.layout().projectOrder),
    preferredPort: () => store.mobilePort(),
    rememberPort: (port) => store.saveMobilePort(port),
    loadTls: () => store.mobileTls(),
    saveTls: (tls) => store.saveMobileTls(tls),
    onStatus: (status) => send("klein:mobile", status),
    // Paired devices follow this app's look: its themes, its pets, and the
    // ones in use. Read fresh on every ask, so a change here reaches them.
    appearance: () => {
      const settings = store.settings();
      const all = themes.themes();
      return {
        themes: all
          .filter((theme) => theme.error === undefined && (theme.light !== undefined || theme.dark !== undefined))
          .map(({ id, name, light, dark }) => ({
            id,
            name,
            ...(light !== undefined ? { light } : {}),
            ...(dark !== undefined ? { dark } : {}),
          })),
        theme: findTheme(all, settings.colorTheme).id,
        mode: settings.theme,
        pets: pets
          .pets()
          .filter((pet) => pet.error === undefined)
          .map(({ id, name, description, version, updatedAt }) => ({ id, name, description, version, updatedAt })),
        pet: settings.pet.id,
      };
    },
    petSheet: (id) => pets.sheet(id),
    media: (id) => replyMedia.response(id),
    permissionModes: () => store.mobilePermissionModes(),
    settings: {
      get: () => {
        const s = currentSettings();
        const style = (s as { notificationStyle?: "island" | "system" }).notificationStyle;
        return {
          theme: s.theme,
          colorTheme: findTheme(themes.themes(), s.colorTheme).id,
          tabLayout: "sidebar", // Stable response for older phone clients.
          petId: s.pet.id,
          defaultMode: s.defaultMode,
          defaultEffort: s.defaultEffort,
          notifications: s.notifications,
          ...(style !== undefined ? { notificationStyle: style } : {}),
          composerVimMode: s.composerVimMode,
          checkpoints: s.checkpoints,
          worktreeByDefault: s.worktreeByDefault,
          generatedTitles: s.generatedTitles,
          computerEnabled: s.computer.enabled,
        };
      },
      update: (patch) => {
        const current = currentSettings();
        const wasComputerOn = current.computer.enabled;
        const merged: Record<string, unknown> = { ...current };
        if (patch.theme !== undefined) merged["theme"] = patch.theme;
        if (patch.colorTheme !== undefined) merged["colorTheme"] = patch.colorTheme;
        if (patch.petId !== undefined) merged["pet"] = { ...current.pet, id: patch.petId };
        if (patch.defaultMode !== undefined) merged["defaultMode"] = patch.defaultMode;
        if (patch.defaultEffort !== undefined) merged["defaultEffort"] = patch.defaultEffort;
        if (patch.notifications !== undefined) merged["notifications"] = patch.notifications;
        if (patch.notificationStyle !== undefined) merged["notificationStyle"] = patch.notificationStyle;
        if (patch.composerVimMode !== undefined) merged["composerVimMode"] = patch.composerVimMode;
        if (patch.checkpoints !== undefined) merged["checkpoints"] = patch.checkpoints;
        if (patch.worktreeByDefault !== undefined) merged["worktreeByDefault"] = patch.worktreeByDefault;
        if (patch.generatedTitles !== undefined) merged["generatedTitles"] = patch.generatedTitles;
        if (patch.computerEnabled !== undefined) {
          merged["computer"] = { ...current.computer, enabled: patch.computerEnabled };
        }
        const saved = store.saveSettings(validSettings(merged));
        if (wasComputerOn && !saved.computer.enabled) void computer.turnedOff();
        computer.settingsChanged();
        buildMenu();
        void backdrops.pruneCache().catch(() => undefined);
        applyTheme(saved);
        send("klein:settings", saved);
        const savedStyle = (saved as { notificationStyle?: "island" | "system" }).notificationStyle;
        return {
          theme: saved.theme,
          colorTheme: findTheme(themes.themes(), saved.colorTheme).id,
          tabLayout: "sidebar", // Stable response for older phone clients.
          petId: saved.pet.id,
          defaultMode: saved.defaultMode,
          defaultEffort: saved.defaultEffort,
          notifications: saved.notifications,
          ...(savedStyle !== undefined ? { notificationStyle: savedStyle } : {}),
          composerVimMode: saved.composerVimMode,
          checkpoints: saved.checkpoints,
          worktreeByDefault: saved.worktreeByDefault,
          generatedTitles: saved.generatedTitles,
          computerEnabled: saved.computer.enabled,
        };
      },
    },
    onSettingsChange: (updated) => {
      store.saveMobilePermissionModes(updated.permissionModes);
    },
  });
  // Only listen for phones if the user left the mobile server on last time;
  // with no network yet (an autostart racing Wi-Fi) it keeps trying. Not
  // before the login shell's environment is in.
  if (store.mobileEnabled()) void loginEnv.then(() => mobile.keepRunning());
  // A new network after sleep, or a firewall rule added in a terminal: look again.
  powerMonitor.on("resume", () => void mobile.refresh());
  powerMonitor.on("unlock-screen", () => void mobile.refresh());
  registerIpc();
  void loginEnv.then(() => machines.start());
  if (hosting) await startHosting();
  else startWindow();
  // A signal (logout, `kill`, Ctrl+C in a terminal) has nobody to answer the
  // quit prompt: quit cleanly without asking. Registered once ready, so these
  // replace Chromium's own handlers, which would quit through the prompt.
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.on(signal, () => {
      stopConfirmed = true;
      app.quit();
    });
  }
  reportStoreLoad();
  // Defer non-critical background sweeps, disk cleanup, repo probes, and update checks
  // until after the window is ready-to-show so cold boot & first paint stay uncontended.
  let deferredStarted = false;
  const runDeferredStartup = () => {
    if (deferredStarted || quitPhase !== "running") return;
    deferredStarted = true;
    if (!hosting) updates.start();
    if (store.writable) storage?.run({ kind: "start" });
    void claimWorktrees(store.chatWorktrees(), userDataDir, worktreeRoot()).catch(() => undefined);
    if (store.loadState === "loaded") void projectImages.sweep(store.projectImageFiles());
    void backdrops.pruneCache().catch(() => undefined);
    void computer
      .sweep()
      .catch(() => console.warn("klein computer: sweep failed."))
      .then(() => computer.syncPlugin());
    void computer.startBrowser();
    // Eagerly warm the loopback HTTP MCP servers and Linux computer support
    // probes in the background so the first session start attaches in <1ms.
    void Promise.allSettled([
      computer.warm(),
      threads.warm(),
      visualizations.warm(),
      sites.warm(),
      checklists.warm(),
    ]);
    void refreshRepos(LOCAL_CONNECTION_ID);
    if (store.loadState === "loaded") {
      void attachments.cleanupOrphans(() => new Set([...store.attachmentPaths(), ...drafts.paths()])).catch(() => {
        console.warn("Attachment recovery cleanup failed; continuing startup.");
      });
    }
    void (async () => {
      for (const chat of empty) await deleteChatFully(chat, store.chatProject(chat)).catch(() => undefined);
    })();
  };
  const fallbackTimer = setTimeout(runDeferredStartup, 1_500);
  fallbackTimer.unref?.();
  window?.once("ready-to-show", () => {
    clearTimeout(fallbackTimer);
    // Let the renderer's initial bootstrap IPC settle before starting background disk sweeps.
    const postPaint = setTimeout(runDeferredStartup, 150);
    postPaint.unref?.();
  });
  if (!hosting) app.on("activate", () => {
    if (window instanceof NativeWindow) showWindow();
    else if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}

/** Keep the stored extension when the display name has none, so remote agents know the file type. */
function uploadName(attachment: Attachment): string {
  if (extname(attachment.name) !== "") return attachment.name;
  const extension = extname(attachment.path);
  return extension !== "" ? `${attachment.name}${extension}` : attachment.name;
}

function toUserInput(input: PromptInput, remotePaths?: readonly string[]): UserInput {
  if (input.attachments.length === 0) return input.text;
  const parts: UserInputPart[] = [];
  if (input.text) parts.push({ type: "text", text: input.text });
  for (const [index, attachment] of input.attachments.entries()) {
    parts.push({ type: attachment.kind, path: remotePaths?.[index] ?? attachment.path });
  }
  return parts;
}

function localLabel(): string {
  const name = hostname().replace(/\.local$/i, "");
  return name || "This computer";
}

app.on("window-all-closed", () => {
  // The last page drawn for a native window is not the window.
  if (!hosting && !(window instanceof NativeWindow && !window.isDestroyed())) app.quit();
});

/** Give sessions, connections and the mobile server this long to wind down on quit. */
const QUIT_TIMEOUT_MS = 5_000;
/** Of that, the renderer gets this long to hand over what it hasn't saved yet. */
const FLUSH_TIMEOUT_MS = 2_000;

/**
 * Quit waits (bounded) for local agents to shut down, remote mirrors to
 * detach — their sessions keep running on the server — and the mobile server
 * to close, then writes the store one last time.
 */
app.on("before-quit", (event) => {
  // `klein serve` handed over (Windows): that process leaves with its command line (handOverToCli).
  if (!primaryInstance || stopOnly || serving !== undefined || quitPhase === "done") return;
  if (desktop) {
    if (!workspace) return;
    event.preventDefault();
    void quitDesktop();
    return;
  }
  event.preventDefault();
  if (quitPhase === "cleaning") return;
  const work = stopConfirmed ? "" : activeWork();
  if (work) {
    void confirmStop(work).then((stop) => {
      if (stop) app.quit();
    });
    return;
  }
  quitPhase = "cleaning";
  void shutdown().finally(() => {
    quitPhase = "done";
    if (relaunchFolders !== undefined) relaunch(relaunchFolders);
    app.quit();
  });
});

/**
 * Run src/cli.ts with these arguments in the terminal this was started from.
 * On Linux and macOS this process becomes it, before Chromium brings up its
 * platform: no display needed (serve usually runs over SSH), no browser
 * process or Dock icon left waiting, and signals go straight to the server.
 * Windows has no execve, so there it runs as a child and this process waits
 * for it and leaves with its exit code: Ctrl+C reaches the command line too,
 * which stops the server; any other way out (a signal, a quit) is passed on
 * to it, and this process still leaves only once it has.
 */
function handOverToCli(args: string[]): void {
  const cli = join(here, "cli.js");
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1" };
  if (typeof process.execve === "function") {
    try {
      process.execve(process.execPath, [process.execPath, cli, ...args], env);
    } catch (error) {
      // Only returns when the exec failed; the child below still works where there's a display.
      console.error("klein: could not launch CLI directly.");
    }
  }
  // This is still a Chromium browser process, which would otherwise share the
  // running Klein's profile (its Local State, its caches) without the lock
  // that keeps two of them apart. It needs none of it: a throwaway one.
  const profile = mkdtempSync(join(tmpdir(), "klein-serve-"));
  app.setPath("userData", profile);
  const child = spawn(process.execPath, [cli, ...args], { stdio: "inherit", env });
  const forward = (): void => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
  };
  const leave = (code: number): void => {
    rmSync(profile, { recursive: true, force: true });
    app.exit(code);
  };
  // In place of Chromium's handlers, which would quit through before-quit.
  // Chromium installs them once this script has run, over any registered
  // before then, so they're installed again once ready: Node only asks for a
  // signal again after its last listener is gone.
  const listen = (): void => {
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
      process.removeAllListeners(signal);
      process.on(signal, signal === "SIGINT" ? () => undefined : forward);
    }
  };
  listen();
  void app.whenReady().then(listen);
  // A quit that gets through anyway (a signal between Chromium's handlers
  // and ours) waits for the command line too. Registered before the app's
  // own before-quit, which leaves this process alone.
  app.on("before-quit", (event) => {
    event.preventDefault();
    forward();
  });
  child.on("error", (error) => {
    console.error("klein: could not start CLI.");
    leave(1);
  });
  child.on("exit", (code, signal) => leave(code ?? (signal !== null ? 1 : 0)));
}

/** Start a new instance with this one's switches (and app folder, under `electron .`). */
function relaunch(folders: string[]): void {
  const appPath = ARGV_APP_PATH !== undefined ? resolve(ARGV_APP_PATH) : undefined;
  const kept = process.argv
    .slice(1)
    .filter((arg) => arg !== "--restart" && arg !== "--reload")
    .filter((arg) => arg.startsWith("-") || (appPath !== undefined && resolve(arg) === appPath));
  // An AppImage runs from a mount that goes away once this process exits:
  // start the image itself again, as electron-updater does.
  const appImage = process.env["APPIMAGE"];
  app.relaunch({ ...(appImage ? { execPath: appImage } : {}), args: [...kept, ...folders] });
}

/**
 * Wind sessions and servers down the same way a normal quit does, then hand
 * over to the installer — which, on Windows, would otherwise kill whatever
 * is still running.
 */
async function restartToUpdate(): Promise<void> {
  if (quitPhase !== "running" || updates.ready === null) return;
  if (desktop) return refreshWindow("update");
  const work = stopConfirmed ? "" : activeWork();
  if (work && !(await confirmStop(work, "Restart"))) return;
  // Something else may have started quitting while the prompt was up.
  if (quitPhase !== "running") return;
  quitPhase = "cleaning";
  updating = true;
  await shutdown();
  quitPhase = "done";
  updates.install();
  // If the installer refused to start (it logs why), don't leave a window
  // whose sessions are already gone: quit anyway, which still installs the
  // update on the way out where the platform allows it.
  setTimeout(() => app.quit(), QUIT_TIMEOUT_MS).unref();
}

/**
 * What quitting would stop mid-run, as "2 agents and 1 command are still
 * running", or else the messages it would lose; empty when there is neither.
 * Remote sessions only detach and carry on on their server.
 */
function activeWork(): string {
  let agents = 0;
  let waiting = 0;
  for (const entry of live.values()) {
    if (connections.get(entry.connectionId).info.kind !== "local") continue;
    if (working(entry)) agents += 1;
    else waiting += entry.session.queuedTurns.length;
  }
  const counts = (
    [
      [agents, "agent"],
      [tools.activeRunCount() + (agentSetup.installing ? 1 : 0) + (machines?.local.activeCommands ?? 0) + (mobile?.machine?.activeCommands ?? 0), "command"],
    ] as const
  ).filter(([count]) => count > 0);
  const parts = counts.map(([count, noun]) => `${count} ${noun}${count === 1 ? "" : "s"}`);
  const last = parts.pop();
  if (last === undefined) return waiting === 0 ? "" : `${waiting} queued ${waiting === 1 ? "message is" : "messages are"} still waiting`;
  const one = counts.length === 1 && counts[0]?.[0] === 1;
  return `${parts.length > 0 ? `${parts.join(", ")} and ${last}` : last} ${one ? "is" : "are"} still running`;
}

/**
 * Ask whether to stop running work; a second close while asking is ignored.
 * `verb` names what stops it: quitting, or restarting into an update.
 */
async function confirmStop(work: string, verb: "Quit" | "Restart" = "Quit"): Promise<boolean> {
  if (askingToStop) return false;
  askingToStop = true;
  try {
    const options = {
      type: "warning" as const,
      message: `${verb === "Quit" ? "Quit" : "Restart to update"} while ${work}?`,
      detail: `${verb === "Quit" ? "Quitting" : "Restarting"} stops agents mid-turn, ends running commands and drops queued messages.`,
      buttons: [verb, "Cancel"],
      defaultId: 1,
      cancelId: 1,
    };
    const { response } = await (window && !window.isDestroyed()
      ? dialog.showMessageBox(window, options)
      : dialog.showMessageBox(options));
    stopConfirmed = response === 0;
    return stopConfirmed;
  } finally {
    askingToStop = false;
  }
}

/**
 * Stop what the renderer's tabs ran: commands and sessions (local
 * ones close, remote ones detach and carry on on their server). Connections
 * and the mobile gateway stay up.
 */
async function releaseRenderer(): Promise<void> {
  sessionEvents.clear();
  // Side questions belong to the page that asked them.
  const sidesClosed = sides?.closeAll();
  // Notifications for what the page could answer go with it.
  for (const sessionId of live.keys()) withdrawApprovals(sessionId);
  // Commands get a grace period to stop, waited out with the sessions.
  const runsStopped = tools.killAllRuns();
  const sessions = [...live.values()];
  live.clear();
  detached.clear();
  await Promise.allSettled([
    ...sessions.map(({ session }) => {
      const remote = session as AgentSession & { detach?: () => Promise<void> };
      return typeof remote.detach === "function" ? remote.detach() : session.close();
    }),
    ...ending.values(),
    runsStopped,
    sidesClosed,
  ]);
}

/** `work`, or give up waiting on it after QUIT_TIMEOUT_MS. */
async function withTimeout(work: Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    work,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, QUIT_TIMEOUT_MS);
    }),
  ]);
  clearTimeout(timer);
}

async function shutdown(): Promise<void> {
  // Critical notifications outlive the app (and some servers keep them across restarts).
  closeListener?.();
  keepApprovals([]);
  await withTimeout(
    (async () => {
      await Promise.all([collectRenderer(), dictationAudio.setRecording(false)]);
      await releaseRenderer();
      warmMcpPool.dispose();
      agentSetup.dispose();
      accountSignIns.stop();
      remoteViewers.closeAll();
      await Promise.allSettled([
        remote?.dispose(),
        machines?.close(),
        connections?.disposeAll(),
        mobile?.close(),
        // Every agent desktop ends with Klein (the supervisor would end them anyway).
        computer?.dispose(),
        threads?.close(),
        visualizations?.close(),
        sites?.close(),
        checklists?.close(),
        autoPermission?.dispose(),
        (core as unknown as { disposeWarmPools?: () => Promise<void> }).disposeWarmPools?.(),
      ]);
      await Promise.allSettled([timelines?.settled(), store?.settled(), storage?.stop()]);
    })(),
  );
  store?.flush();
}

/**
 * The renderer saves its layout and settled timelines a moment after they
 * change; on the way out it hands over whatever it hasn't yet, and says when
 * main has it all.
 */
function collectRenderer(): Promise<void> {
  if (!window || window.isDestroyed()) return Promise.resolve();
  const contents = window.webContents;
  return new Promise<void>((resolve) => {
    const done = (event?: IpcMainEvent) => {
      if (event !== undefined && event.sender !== contents) return;
      clearTimeout(timer);
      windowIpc.removeListener("app:flushed", done);
      resolve();
    };
    const timer = setTimeout(done, FLUSH_TIMEOUT_MS);
    windowIpc.on("app:flushed", done);
    contents.send("klein:flush");
  });
}

function startWindow(): void {
  updates = new Updates(
    (update) => {
      buildMenu();
      send("klein:update", update);
    },
    (status) => send("klein:update-status", status),
  );
  registerWindowIpc();
  buildMenu();
  createWindow();
}

interface ChromeState {
  bounds: WindowBounds | undefined;
  settings: Settings;
  themes: Bootstrap["themes"];
  paused: boolean;
}

function windowState(): ChromeState {
  return {
    bounds: store.windowBounds(),
    settings: currentSettings(),
    themes: themes.themes(),
    paused: computer.service.paused,
  };
}

interface Welcome {
  build: string;
  projectless?: boolean;
  chrome: ChromeState;
  requests: string[];
  events: string[];
}

function requireClient(): WorkspaceLink {
  if (!client) throw new Error("Klein’s window is restarting.");
  return client;
}

function pauseWindow(): void {
  sessionEvents.flush();
  handoff.pause();
  // What was being edited went with the page: those prompts take their turn as they were.
  for (const [sessionId, entry] of live) {
    for (const turnId of entry.editing ?? []) void holdQueued(sessionId, turnId, false).catch(() => undefined);
  }
}

function hostMessage(method: string, data: any): unknown {
  switch (method) {
    case "hello":
      return {
        build: KLEIN_BUILD_ID,
        projectless: true,
        chrome: windowState(),
        requests: [...handlers.requests.keys()],
        events: [...handlers.events.keys()],
      } satisfies Welcome;
    case "launch":
      if (computer.handleArgv(data.argv, showWindow)) return;
      if (data.links.length) openLinks(data.links);
      if (data.folders.length) openFolders(data.folders);
      return;
    case "invoke":
      if (quitPhase !== "running") throw new Error("The workspace is shutting down.");
      return handlers.invoke(data.channel, data.args, false);
    case "send": return handlers.invoke(data.channel, data.args, true);
    case "bounds": return store.saveWindowBounds(data);
    case "focus":
      focused = data;
      if (focused) void mobile.refresh();
      return;
    case "visible": return computer.setVisible(data);
    case "watching": return computer.watching;
    case "resumeComputer": return computer.resume();
    case "stopComputer": return computer.stop();
    case "rendererCrash": return analytics.crash();
    case "pause": return pauseWindow();
    case "closeSides": return sides.closeAll();
    case "snapshot":
      handoff.save(data);
      store.flush();
      return;
    case "ready": return handoff.resume();
    case "work": return activeWork();
    case "quit":
      if (!data.force && activeWork()) return false;
      if (data.idleOnly && (machines.busy || machines.state.data.pending.some((p) => !p.error) || ((machines.settings.hostCompute || remote.enabled) && store.mobileEnabled()) || starting.size || threadRequests.size || handlers.busy || sides.openCount || computer.pendingPrompts().length)) return false;
      stopConfirmed = true;
      app.quit();
      return true;
    default: throw new Error("Unknown workspace request.");
  }
}

async function startHosting(): Promise<void> {
  let detachedAt = Date.now();
  closeListener = await listenForWindow(workspaceSocket(profile), (socket) => {
    if (quitPhase !== "running" || client) return socket.destroy();
    const link = new WorkspaceLink(socket, hostMessage);
    client = link;
    void link.closed.then(() => {
      if (client !== link) return;
      client = undefined;
      focused = false;
      detachedAt = Date.now();
      computer.setVisible(false);
      remoteViewers.closeAll();
      pauseWindow();
      void sides.closeAll();
    });
  });
  // A crashed desktop can reconnect. An abandoned, idle host should not
  // continue running forever. Keep it for pending approvals and queued work.
  setInterval(() => {
    if (!client && Date.now() - detachedAt > 120_000 && quitPhase === "running") {
      hostMessage("quit", { force: false, idleOnly: true });
    }
  }, 10_000).unref();
}

function launchService(): void {
  const switches = process.argv.slice(1).filter((arg) =>
    /^--(user-data-dir=|password-store=|ozone-platform=|no-sandbox$|disable-gpu$|disable-dev-shm-usage$|log-level=)/.test(arg));
  const child = spawn(process.execPath, [
    ...(app.isPackaged ? [] : [dirname(here)]),
    "--klein-session-host",
    ...switches,
  ], { detached: true, stdio: ["ignore", "ignore", "inherit"] });
  child.on("error", () => console.error("Could not start Klein background service"));
  child.unref();
}

let legacyFolders: LegacyChatFolders | undefined;
let legacySuggestions: LegacySuggestions | undefined;

function windowMessage(method: string, data: any): unknown {
  switch (method) {
    case "event":
      if (legacyFolders && !legacyFolders.event(data.channel, data.payload)) return;
      if (legacySuggestions && data.channel === "klein:settings") data.payload = legacySuggestions.settings(data.payload);
      return deliver(data.channel, data.payload);
    case "show": return showWindow();
    case "saveArtifact": return chooseArtifact(data);
    case "open": return showOpenDialog(window, data);
    case "confirm": return window ? dialog.showMessageBox(window, data) : { response: 0 };
    case "chrome":
      chromeState = data;
      applyTheme(data.settings);
      buildMenu();
      return;
    default: throw new Error("Unknown window request.");
  }
}

const forwarded = new Set<string>();
let workspaceRequests = new Set<string>();
const OPTIONAL_WORKSPACE_REQUESTS = ["session:warm", "session:start-and-prompt", "reply:suggest", "chats:group", "chats:file"] as const;
function forwardWorkspaceIpc(info: Welcome): void {
  workspaceRequests = new Set(info.requests);
  for (const channel of new Set([...info.requests, ...OPTIONAL_WORKSPACE_REQUESTS])) {
    if (forwarded.has(channel)) continue;
    forwarded.add(channel);
    windowIpc.handle(channel, async (event, ...args) => {
      if (!workspace || event.sender !== window?.webContents || event.senderFrame !== event.sender.mainFrame) {
        throw new Error("Workspace unavailable.");
      }
      if (!workspaceRequests.has(channel)) {
        if (channel === "session:warm") return false;
        if (channel === "reply:suggest") {
          // Until active chats finish, the older service cannot run this
          // disposable text session. Use the same local provider directly.
          if (!legacySuggestions?.enabled || !chromeState) return null;
          await ensureLoginShellEnv();
          if (!legacySuggestions?.enabled) return null;
          const { textProvider: provider, textModel: model } = chromeState.settings;
          return suggestFollowUp(core, { provider, model }, args[0].prompt, args[0].reply);
        }
        throw new Error(`No handler registered for '${channel}'`);
      }
      const pending = legacySuggestions;
      const result = legacyFolders
        ? await legacyFolders.invoke(channel, args)
        : await workspace.call("invoke", { channel, args });
      if (channel === "app:bootstrap") {
        const bootstrap = result as Bootstrap;
        if (pending) bootstrap.settings = pending.settings(bootstrap.settings);
        return { ...bootstrap, nightly, update: updates.ready };
      }
      if (pending && (channel === "settings:patch" || channel === "settings:save")) {
        pending.save(args[0]?.composerSuggestions);
        return pending.settings(result as Settings);
      }
      return result;
    });
  }
  for (const channel of info.events) {
    if (forwarded.has(channel)) continue;
    forwarded.add(channel);
    windowIpc.on(channel, (event, ...args) => {
      if (event.sender === window?.webContents && event.senderFrame === event.sender.mainFrame) {
        workspace?.send("send", { channel, args });
      }
    });
  }
}

async function openWorkspace(): Promise<Welcome> {
  const link = await connectWorkspace(workspaceSocket(profile), launchService, windowMessage);
  const info = await link.call<Welcome>("hello");
  workspace = link;
  legacyFolders = info.projectless ? undefined : new LegacyChatFolders(join(dataDir ?? profile, "chats"), link);
  chromeState = info.chrome;
  const pending = new LegacySuggestions(profile);
  legacySuggestions = info.requests.includes("reply:suggest") ? undefined : pending;
  if (!legacySuggestions) await pending.migrate(link);
  forwardWorkspaceIpc(info);
  void link.closed.then(() => {
    if (workspace !== link || rotating || quitPhase !== "running") return;
    workspace = undefined;
    dialog.showErrorBox("Klein’s background service stopped", "Reopen Klein to resume your saved conversations.");
    app.exit(1);
  });
  return info;
}

async function startDesktop(): Promise<void> {
  lockDownWebContents();
  if (app.isPackaged && !app.isDefaultProtocolClient(DEEP_LINK_SCHEME)) app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME);
  const info = await openWorkspace();
  // A desktop-only signal (e.g. replacing the package) should behave like
  // a disconnect. The background owner handles its own logout signals.
  process.on("SIGTERM", () => {
    if (quitPhase === "running") void refreshWindow("detach");
  });
  await workspace!.call("launch", { argv: process.argv, folders: launchFolders.splice(0), links: launchLinks.splice(0) });
  handleAttachmentProtocol(join(profile, "attachments"));
  handleMediaProtocol(join(profile, "visualizations"));
  handleVizProtocol({ root: join(profile, "visualizations"), fonts: join(here, "fonts") });
  applyTheme(info.chrome.settings);
  nativeTheme.on("updated", () => applyTheme(chromeState!.settings));
  startWindow();
  updates.start();
  if (info.build !== KLEIN_BUILD_ID) {
    // Do not replace a service with a running turn, even if the new window
    // already has the newer code. Check again atomically at shutdown.
    const timer = setInterval(async () => {
      if (!workspace || transitioning || rotating || quitPhase !== "running") return;
      if (await workspace.call<string>("work").catch(() => "busy")) return;
      if (await rotateWorkspace()) clearInterval(timer);
    }, 5000);
    timer.unref();
  }
}

async function quitDesktop(): Promise<void> {
  if (transitioning || quitPhase !== "running" || !workspace) return;
  transitioning = true;
  try {
    const work = await workspace.call<string>("work");
    if (work && !await confirmStop(work)) return;
    await Promise.all([collectRenderer(), withTimeout(dictationAudio.setRecording(false))]);
    quitPhase = "cleaning";
    const accepted = await workspace.call<boolean>("quit", { force: stopConfirmed });
    if (!accepted) {
      quitPhase = "running";
      return;
    }
    await withTimeout(workspace.closed);
    quitPhase = "done";
    if (relaunchFolders !== undefined) relaunch(relaunchFolders);
    app.quit();
  } catch {
    quitPhase = "done";
    app.quit();
  } finally {
    transitioning = false;
  }
}

function readWindow(): Promise<Tab[] | undefined> {
  const contents = window?.webContents;
  if (!contents || contents.isDestroyed()) return Promise.resolve(undefined);
  const id = randomUUID();
  return new Promise((resolve) => {
    const finish = (tabs?: Tab[]) => {
      clearTimeout(timer);
      windowIpc.removeListener("app:snapshot", done);
      resolve(tabs);
    };
    const done = (event: IpcMainEvent, key: string, tabs: Tab[]) => {
      if (event.sender === contents && key === id) finish(Array.isArray(tabs) ? tabs : undefined);
    };
    const timer = setTimeout(finish, FLUSH_TIMEOUT_MS);
    windowIpc.on("app:snapshot", done);
    contents.send("klein:snapshot", id);
  });
}

async function refreshWindow(action: "reload" | "restart" | "update" | "detach"): Promise<void> {
  if (transitioning || quitPhase !== "running" || !window) return;
  transitioning = true;
  try {
    if (workspace) await workspace.call("pause");
    else pauseWindow();
    const tabs = await readWindow();
    if (action !== "detach" && tabs?.some((tab) => tab.status === "starting")) {
      throw new Error("A chat is starting. Try again once it connects.");
    }
    await Promise.all([collectRenderer(), withTimeout(dictationAudio.setRecording(false))]);
    if (workspace) await workspace.call("snapshot", tabs);
    else handoff.save(tabs);
    if (action === "reload" || !workspace) {
      if (workspace) workspace.send("closeSides");
      else void sides.closeAll();
      window.webContents.reloadIgnoringCache();
      return;
    }
    quitPhase = "done";
    workspace.end();
    if (action === "update") {
      updates.install();
      setTimeout(() => app.quit(), QUIT_TIMEOUT_MS).unref();
    }
    else {
      if (action === "restart") relaunch([]);
      app.quit();
    }
  } catch (error) {
    if (workspace) workspace.send("ready");
    else handoff.resume();
    dialog.showErrorBox("Couldn’t refresh Klein", error instanceof Error ? error.message : String(error));
  } finally {
    transitioning = false;
  }
}

/** Switch to the installed host only at rest. The window keeps unsent drafts
 * while the new owner opens the saved layout and provider histories. */
async function rotateWorkspace(): Promise<boolean> {
  if (transitioning || quitPhase !== "running" || !workspace || !window) return false;
  transitioning = rotating = true;
  try {
    const tabs = await readWindow();
    if (!tabs || tabs.some((tab) => tab.running || tab.status === "starting" || tab.queue.length
      || tab.draftContext?.length || tab.reopened?.context?.length)) return false;
    await collectRenderer();
    if (!await workspace.call<boolean>("quit", { force: false, idleOnly: true })) return false;
    await workspace.closed;
    await openWorkspace();
    await workspace.call("snapshot", tabs.map((tab) => {
      if (!tab.sessionId) return tab;
      const { sessionId, ...rest } = tab;
      return { ...rest, status: "cold", items: [], ended: false };
    }));
    buildMenu();
    window.webContents.reloadIgnoringCache();
    return true;
  } catch (error) {
    dialog.showErrorBox("Couldn’t update Klein’s background service", String(error));
    return true;
  } finally {
    transitioning = rotating = false;
  }
}
