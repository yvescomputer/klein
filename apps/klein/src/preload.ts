import { ipcValue } from "./shared/ipc-result.js";
import { contextBridge, ipcRenderer, webFrame, webUtils } from "electron";
import type { PermissionMode, PermissionResponse, ProviderId, ProviderUsageUpdate, ReasoningEffort } from "@klein-kit/core";
import type {
  AddServerRequest,
  AgentIdle,
  Attachment,
  AttachmentOwner,
  AttachmentUpload,
  ComputerEvent,
  ComputerFrame,
  ComputerInput,
  ComputerWatch,
  ConnectionInfo,
  ChatChange,
  ChatSummary,
  LinkedChat,
  DirTarget,
  EventEnvelope,
  FileLinkAction,
  ForkRequest,
  ImportRequest,
  SideEnvelope,
  KleinApi,
  Layout,
  McpHostAction,
  MenuCommand,
  MobileStatus,
  NotifyRequest,
  PanelBrowserAction,
  PanelBrowserBounds,
  PanelBrowserState,
  PendingApproval,
  Project,
  ProjectChanges,
  ProjectColor,
  PromptAnswer,
  RemoteWorkspaceUpdate,
  RunOutput,
  SessionLost,
  SessionRestored,
  Settings,
  StartAndPromptRequest,
  StartSessionRequest,
  ThreadReply,
  ThreadReport,
  ThreadRequest,
  TurnChanges,
  UpdateReady,
  UpdateServerRequest,
  UpdateStatus,
  WallhavenSearch,
  WallhavenWallpaper,
  WarmSessionRequest,
  WorkflowUpdate,
  WorktreeSetup,
} from "./shared/ipc.js";
import type { RemoteClientMessage, RemoteEvent, RemoteFrame, RemoteOpenRequest } from "./shared/remote.js";
import type { ThemeInfo } from "./shared/themes.js";
import type { PetInfo } from "./shared/pets.js";
import type { SitesEvent } from "./shared/sites.js";
import type { LiveUiConfirmRequest, LiveUiState, UiSurfaceInput, UiSurfaceKind } from "./shared/live-ui.js";
import type {
  ChecklistChangeEvent,
  ChecklistStatus,
  ChecklistStepInput,
  ChecklistStepPatch,
} from "./shared/checklists.js";

// The macOS traffic lights stay at native size when the page zooms.
if (process.platform === "darwin") {
  const syncZoom = () => document.documentElement.style.setProperty("--window-zoom", String(webFrame.getZoomFactor()));
  window.addEventListener("DOMContentLoaded", syncZoom);
  window.addEventListener("resize", syncZoom);
}

function subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
  const handler = (_: unknown, payload: T) => listener(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

/** Electron's prefix on a rejected invoke; the handler's own words are what the user should read. */
const REMOTE_PREFIX = /^Error invoking remote method '[^']+': (?:\w*Error: )?/;

function invoke(channel: string, ...args: unknown[]): Promise<any> {
  return ipcRenderer.invoke(channel, ...args).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(message.replace(REMOTE_PREFIX, ""));
  }).then(ipcValue);
}

const api: KleinApi = {
  machines: {
    call: (action, params) => invoke("machines:call", action, params),
    subscribe: (listener) => subscribe("klein:machines", listener),
  },
  agentSetup: {
    state: () => invoke("agent-setup:state"),
    start: (request) => invoke("agent-setup:start", request),
    stop: () => invoke("agent-setup:stop"),
    subscribe: (listener) => subscribe("klein:agent-setup", listener),
    signedIn: (provider) => invoke("agent-setup:signed-in", { provider }),
    forget: () => invoke("agent-setup:forget"),
  },
  bootstrap: () => invoke("app:bootstrap"),
  restart: () => invoke("window:restart"),
  windowReady: () => invoke("window:ready"),
  onSnapshot: (read) => subscribe<string>("klein:snapshot", (id) => {
    try {
      ipcRenderer.send("app:snapshot", id, read());
    } catch {
      ipcRenderer.send("app:snapshot", id, null);
    }
  }),
  detectProviders: (connectionId: string) =>
    invoke("providers:detect", { connectionId }),
  probeModels: (connectionId: string, provider: ProviderId, projectId: string) =>
    invoke("providers:models", { connectionId, provider, projectId }),

  addProject: () => invoke("projects:add"),
  addRemoteProject: (connectionId: string, path: string) =>
    invoke("projects:add-remote", { connectionId, path }),
  projectCounterpart: (projectId: string, connectionId: string) =>
    invoke("projects:counterpart", { projectId, connectionId }),
  listServerFolders: (connectionId: string) => invoke("folders:server", { connectionId }),
  listFolders: (connectionId: string, path?: string) =>
    invoke("folders:list", { connectionId, ...(path !== undefined ? { path } : {}) }),
  makeFolder: (connectionId: string, parent: string, name: string) =>
    invoke("folders:make", { connectionId, parent, name }),
  renameProject: (id: string, name: string) => invoke("projects:rename", { id, name }),
  recolorProject: (id: string, color: ProjectColor) =>
    invoke("projects:recolor", { id, color }),
  pinProject: (id: string, pinned: boolean) => invoke("projects:pin", { id, pinned }),
  updateProject: (id: string, changes: ProjectChanges) => invoke("projects:update", { id, changes }),
  pickFolder: () => invoke("folders:pick"),
  pickProjectImage: () => invoke("projects:pick-image"),
  deleteProject: (id: string) => invoke("projects:delete", { id }),
  restoreProject: (id: string) => invoke("projects:restore", { id }),
  projectAvatar: (id: string, file?: string) =>
    invoke("projects:avatar", { id, ...(file !== undefined ? { file } : {}) }),
  projectSetup: (id: string) => invoke("projects:setup", { id }),
  saveProjectSetup: (id: string, setup: WorktreeSetup | null, allowed?: string | null) =>
    invoke("projects:save-setup", { id, setup, allowed }),
  listOrphanWorktrees: () => invoke("worktrees:orphans"),
  removeOrphanWorktree: (path: string, force: boolean) => invoke("worktrees:remove-orphan", { path, force }),
  runWorktreeSetup: (chatId: string) => invoke("worktrees:run-setup", { chatId }),

  listChats: () => invoke("chats:list"),
  searchChats: (query: string) => invoke("chats:search", { query }),
  earlierPrompts: (projectId: string, chatId: string) => invoke("chats:earlier-prompts", { projectId, chatId }),
  listImportableChats: () => invoke("chats:importable"),
  importChats: (requests: ImportRequest[]) => invoke("chats:import", { requests }),
  renameChat: (id: string, title: string) => invoke("chats:rename", { id, title }),
  pinChat: (id: string, pinned: boolean) => invoke("chats:pin", { id, pinned }),
  archiveChat: (id: string, archived: boolean) => invoke("chats:archive", { id, archived }),
  promoteThread: (id: string) => invoke("chats:promote-thread", { id }),
  moveChatToProject: (id: string, projectId: string) => invoke("chats:move-project", { id, projectId }),
  threadReply: (id: string, reply: ThreadReply) => invoke("threads:reply", { id, reply }),
  deleteChat: (id: string) => invoke("chats:delete", { id }),

  addServer: (request: AddServerRequest) => invoke("servers:add", request),
  pairWithCode: (code: string, label?: string) => invoke("servers:pair-code", { code, ...(label !== undefined ? { label } : {}) }),
  discoverTailscalePeers: () => invoke("servers:discover-tailscale"),
  remoteWorkspace: (connectionId: string) => invoke("servers:workspace", { connectionId }),
  openRemoteSession: (connectionId: string, sessionId: string) => invoke("servers:open-hosted", { connectionId, sessionId }),
  updateServer: (request: UpdateServerRequest) => invoke("servers:update", request),
  removeServer: (id: string) => invoke("servers:remove", { id }),
  reconnectServer: (id: string) => invoke("servers:reconnect", { id }),
  mcpHost: (connectionId: string, action: McpHostAction) => invoke("servers:mcp", { connectionId, action }),
  connectMobile: () => invoke("mobile:pairing"),
  refreshMobilePairCode: () => invoke("mobile:refresh-code"),
  stopMobile: () => invoke("mobile:stop"),
  revokeMobileDevices: () => invoke("mobile:revoke"),

  saveSettings: (settings: Settings) => invoke("settings:save", settings),
  analyticsLink: (action, code) => invoke("analytics:link", action, code),
  patchSettings: (patch) => invoke("settings:patch", patch),

  searchWallhaven: (request: WallhavenSearch) => invoke("backdrops:search", request),
  listBackdrops: () => invoke("backdrops:list"),
  openThemesFolder: () => invoke("themes:open-folder"),
  exportChatHistory: () => invoke("history:export"),
  restoreChatHistory: () => invoke("history:restore"),
  listPets: () => invoke("pets:list"),
  readPetSheet: (id: string) => invoke("pets:sheet", { id }),
  importPet: () => invoke("pets:import"),
  removePet: (id: string) => invoke("pets:remove", { id }),
  openPetsFolder: () => invoke("pets:open-folder"),
  preparePetHatch: (name: string) => invoke("pets:hatch", { name }),
  previewWallhaven: (wallpaper: WallhavenWallpaper) => invoke("backdrops:preview", { wallpaper }),
  starWallhaven: (wallpaper: WallhavenWallpaper) => invoke("backdrops:star", { wallpaper }),
  importBackdrop: () => invoke("backdrops:import"),
  removeBackdrop: (id: string) => invoke("backdrops:remove", { id }),
  readBackdrop: (id: string) => invoke("backdrops:read", { id }),
  saveBackdropThumb: (id: string, jpeg: Uint8Array, resolution: string) =>
    invoke("backdrops:thumb", { id, jpeg, resolution }),

  startSession: (request: StartSessionRequest) => invoke("session:start", request),
  warmSession: (request: WarmSessionRequest) => invoke("session:warm", request),
  startAndPrompt: (request: StartAndPromptRequest) => invoke("session:start-and-prompt", request),
  autoModelState: () => invoke("auto-model:state"),
  onAutoModelState: (listener) => subscribe<AutoModelState>("klein:auto-model", listener),
  prepareDictation: () => invoke("dictation:prepare"),
  transcribe: (samples: Float32Array) => invoke("dictation:transcribe", samples),
  setDictationRecording: (recording: boolean) => ipcRenderer.send("dictation:recording", recording),
  cancelDictation: () => ipcRenderer.send("dictation:cancel"),
  pickAttachments: (owner: AttachmentOwner) => invoke("attachments:pick", { owner }),
  stageAttachment: (owner: AttachmentOwner, upload: AttachmentUpload) =>
    invoke("attachments:stage", { owner, upload }),
  importAttachments: (owner: AttachmentOwner, paths: string[]) =>
    invoke("attachments:import", { owner, paths }),
  adoptAttachments: (draftId: string, sessionId: string, attachments: Attachment[]) =>
    invoke("attachments:adopt", { draftId, sessionId, attachments }),
  discardAttachment: (chatId, attachment) =>
    invoke("attachments:discard", { chatId, attachment }),
  copyAttachments: (sessionId, attachments) =>
    invoke("attachments:copy", { sessionId, attachments }),
  prompt: (sessionId, input) => invoke("session:prompt", { sessionId, input }),
  retry: (sessionId: string, turnId: string, effort?: ReasoningEffort | null, fastMode?: boolean) =>
    invoke("session:retry", { sessionId, turnId, effort, fastMode }),
  cancelQueued: (sessionId: string, turnId: string) =>
    invoke("session:cancel-queued", { sessionId, turnId }),
  holdQueued: (sessionId, turnId, held) => invoke("session:hold-queued", { sessionId, turnId, held }),
  replaceQueued: (sessionId, turnId, input) => invoke("session:replace-queued", { sessionId, turnId, input }),
  editQueued: (sessionId, turnId) => invoke("session:edit-queued", { sessionId, turnId }),
  steerQueued: (sessionId, turnId, join) => invoke("session:steer-queued", { sessionId, turnId, join }),
  interrupt: (sessionId: string) => invoke("session:interrupt", { sessionId }),
  closeSession: (sessionId: string) => invoke("session:close", { sessionId }),
  releaseSession: (sessionId: string, agreed: boolean) => invoke("session:release", { sessionId, agreed }),
  setPermissionMode: (sessionId: string, mode: PermissionMode) =>
    invoke("session:set-mode", { sessionId, mode }),
  setModel: (sessionId: string, model: string) =>
    invoke("session:set-model", { sessionId, model }),
  listModels: (sessionId: string) => invoke("session:list-models", { sessionId }),
  respondPermission: (sessionId: string, requestId: string, response: PermissionResponse) =>
    invoke("permission:respond", { sessionId, requestId, response }),
  allowInProject: (sessionId: string, requestId: string) => invoke("permission:allow-in-project", { sessionId, requestId }),
  saveDraft: (key, draft) => invoke("draft:save", { key, draft }),

  saveTimeline: (chatId: string, timeline: unknown[]) =>
    invoke("timeline:save", { chatId, timeline }),
  changeTimeline: (chatId, change) => invoke("timeline:change", { chatId, change }),
  timelineBodies: (ids) => invoke("timeline:bodies", { ids }),
  summarizeReply: (text: string) => invoke("reply:summarize", { text }),
  suggestFollowUp: (prompt, reply) => invoke("reply:suggest", { prompt, reply }),
  chatHistory: (chatId: string) => invoke("chats:history", { chatId, light: true }),
  forkChat: (request: ForkRequest) => invoke("chats:fork", request),
  openSide: (sideId: string, chatId: string) => invoke("side:open", { sideId, chatId }),
  askSide: (sideId: string, text: string) => invoke("side:ask", { sideId, text }),
  stopSide: (sideId: string) => invoke("side:stop", { sideId }),
  closeSide: (sideId: string) => invoke("side:close", { sideId }),
  planRestore: (chatId: string, turnId: string) => invoke("checkpoints:plan", { chatId, turnId }),
  restoreCheckpoint: (chatId: string, turnId: string) =>
    invoke("checkpoints:restore", { chatId, turnId }),
  planUndoRestore: (chatId: string) => invoke("checkpoints:plan-undo", { chatId }),
  undoRestore: (chatId: string) => invoke("checkpoints:undo-restore", { chatId }),
  notify: (request: NotifyRequest) => invoke("app:notify", request),
  pendingApprovals: (approvals: PendingApproval[]) => invoke("app:pending-approvals", approvals),

  gitStatus: (target: DirTarget) => invoke("git:status", { target }),
  gitUncommitted: (target: DirTarget) => invoke("git:uncommitted", { target }),
  gitBranch: (target: DirTarget) => invoke("git:branch", { target }),
  gitDiff: (target: DirTarget) => invoke("git:diff", { target }),
  gitStage: (target: DirTarget, paths: string[], stage: boolean) =>
    invoke("git:stage", { target, paths, stage }),
  gitDiscard: (target: DirTarget, paths: string[]) =>
    invoke("git:discard", { target, paths }),
  gitCommit: (target: DirTarget, message: string, all: boolean) =>
    invoke("git:commit", { target, message, all }),
  gitPush: (target: DirTarget) => invoke("git:push", { target }),
  gitCreatePr: (target: DirTarget, title: string, body: string) =>
    invoke("git:pr", { target, title, body }),
  mergeWorktree: (target: DirTarget) => invoke("git:merge-worktree", { target }),
  mergePreview: (target: DirTarget) => invoke("git:merge-preview", { target }),

  listFiles: (target: DirTarget, query: string) => invoke("files:list", { target, query }),
  placeFolders: (target: DirTarget | null, folders: File[]) =>
    invoke("files:place-folders", { target, paths: folders.map((folder) => webUtils.getPathForFile(folder)) }),
  listAllFiles: (target: DirTarget) => invoke("files:all", { target }),
  readPanelFile: (target: DirTarget, path: string) => invoke("files:read", { target, path }),
  panelBrowser: {
    open: (id: string, url: string) => invoke("panel-browser:open", { id, url }),
    place: (id: string, bounds: PanelBrowserBounds | null) => ipcRenderer.send("panel-browser:place", { id, bounds }),
    act: (id: string, action: PanelBrowserAction, url?: string) => invoke("panel-browser:act", { id, action, url }),
    close: (id: string) => ipcRenderer.send("panel-browser:close", { id }),
    onState: (listener: (state: PanelBrowserState) => void) =>
      subscribe<PanelBrowserState>("klein:panel-browser", listener),
  },
  listCommands: (projectId: string) => invoke("commands:list", { projectId }),
  openInEditor: (target: DirTarget, path?: string) =>
    invoke("open:editor", { target, path }),
  openFileLink: (target: DirTarget, path: string, action?: FileLinkAction) =>
    invoke("open:file-link", { target, path, action }),
  readToolImage: (target: DirTarget, path: string) => invoke("files:tool-image", { target, path }),
  readDocument: (target: DirTarget | null, path: string) => invoke("documents:read", { target, path }),
  listDocuments: (target: DirTarget) => invoke("documents:list", { target }),
  pickDocument: () => invoke("documents:pick"),
  vizState: (key: string) => invoke("viz:state", { key }),
  setVizState: (key: string, state: unknown) => invoke("viz:set-state", { key, state }),
  openTerminal: (target: DirTarget) => invoke("open:terminal", { target }),
  runCommand: (
    target: DirTarget,
    command: string,
    expectedDir?: string,
    liveUiPauseEpoch?: number,
    expectedIdentity?: { dev: number; ino: number },
  ) =>
    invoke("run:start", {
      target,
      command,
      ...(expectedDir !== undefined ? { expectedDir } : {}),
      ...(liveUiPauseEpoch !== undefined ? { liveUiPauseEpoch } : {}),
      ...(expectedIdentity !== undefined ? { expectedIdentity } : {}),
    }),
  killRun: (runId: string) => invoke("run:kill", { runId }),
  currentRun: (target: DirTarget) => invoke("run:current", { target }),
  clearRun: (runId: string) => invoke("run:clear", { runId }),
  liveRunProjects: () => invoke("run:live"),

  cancelWorkflow: (runId: string) => invoke("workflow:cancel", { runId }),
  respondWorkflow: (runId: string, stepId: string, requestId: string, response: PermissionResponse) =>
    invoke("workflow:respond", { runId, stepId, requestId, response }),
  saveWorkflow: (runId: string, state: unknown) => invoke("workflow:save", { runId, state }),
  listWorkflowRuns: () => invoke("workflow:list"),
  openWorkflowRun: (runId: string) => invoke("workflow:open", { runId }),
  resumeWorkflow: (runId: string) => invoke("workflow:resume", { runId }),
  closeWorkflow: (runId: string) => invoke("workflow:close", { runId }),
  forgetWorkflow: (runId: string) => invoke("workflow:forget", { runId }),

  computerOverview: () => invoke("computer:overview"),
  respondComputer: (promptId: string, answer: PromptAnswer) => invoke("computer:respond", { promptId, answer }),
  stopComputer: (chatId?: string, close?: boolean) =>
    invoke("computer:stop", { ...(chatId !== undefined ? { chatId } : {}), close: close === true }),
  resumeComputer: (chatId?: string) => invoke("computer:resume", chatId !== undefined ? { chatId } : {}),
  resetComputerProfile: (profile: string) => invoke("computer:reset-profile", { profile }),
  openComputerAudit: () => invoke("computer:open-audit"),
  requestComputerPermission: (permission: "accessibility" | "screen_recording") => invoke("computer:request-permission", { permission }),
  openComputerPrivacy: (permission: "accessibility" | "screen_recording") => invoke("computer:open-privacy", { permission }),
  resumeComputerApp: (pid?: number) => invoke("computer:resume-app", { pid }),
  watchComputer: (watch: ComputerWatch | undefined, activeChatId: string | undefined) =>
    ipcRenderer.send("computer:watch", { watch, activeChatId }),
  pairedComputerView: (chatId: string, machine: string, viewer: string, action: "begin" | "frame" | "end") =>
    invoke("computer:paired-view", { chatId, machine, viewer, action }),
  endPairedComputer: (chatId: string, machine: string) => invoke("computer:paired-end", { chatId, machine }),
  pairedComputerPreview: (chatId: string, machine: string) => invoke("computer:paired-preview", { chatId, machine }),
  computerLog: (chatId: string) => invoke("computer:log", { chatId }),
  pauseComputer: (chatId: string) => invoke("computer:pause", { chatId }),
  takeOverComputer: (chatId: string) => invoke("computer:take-over", { chatId }),
  handBackComputer: (chatId: string) => invoke("computer:hand-back", { chatId }),
  computerInput: (chatId: string, input: ComputerInput) => ipcRenderer.send("computer:input", { chatId, input }),
  captureComputerKeys: (capture: boolean) => ipcRenderer.send("computer:capture-keys", { capture: capture === true }),
  popOutComputer: (chatId: string, workspace?: number, here?: boolean) =>
    invoke("computer:pop-out", { chatId, ...(workspace !== undefined ? { workspace } : {}), ...(here ? { here: true } : {}) }),
  sendBackComputer: (chatId: string) => invoke("computer:send-back", { chatId }),
  installComputerBrowser: () => invoke("computer:browser-install"),
  uninstallComputerBrowser: () => invoke("computer:browser-uninstall"),
  openBrowserExtensions: (browserId: string) => invoke("computer:browser-extensions", { browserId }),
  showComputerTab: (chatId: string, tab: number) => invoke("computer:show-tab", { chatId, tab }),
  computerOmarchy: () => invoke("computer:omarchy"),
  addComputerStopBind: () => invoke("computer:add-stop-bind"),
  installComputerPlugin: () => invoke("computer:install-plugin"),

  saveLayout: (layout: Layout) => invoke("layout:save", layout),
  installUpdate: () => invoke("update:install"),
  installCli: () => invoke("cli:install"),
  reload: () => invoke("window:reload"),
  about: () => invoke("app:about"),
  openIssueDraft: () => invoke("app:report-issue"),
  openFeedbackDraft: () => invoke("app:feedback"),
  fetchUsage: () => invoke("usage:fetch"),
  fetchPlans: () => invoke("usage:plans"),
  mcpStanding: () => invoke("mcp:standing"),
  listProviderAccounts: () => invoke("accounts:list"),
  addProviderAccount: (input) => invoke("accounts:add", input),
  updateProviderAccount: (id, enabled) => invoke("accounts:update", { id, enabled }),
  removeProviderAccount: (id) => invoke("accounts:remove", { id }),
  checkForUpdates: () => invoke("update:check"),
  quit: () => invoke("app:quit"),

  onWorkspaceChanged: (listener: (workspace: { projects: Project[]; chats: ChatSummary[] }) => void) =>
    subscribe<{ projects: Project[]; chats: ChatSummary[] }>("klein:workspace", listener),
  onEvent: (listener: (envelope: EventEnvelope) => void) =>
    subscribe<EventEnvelope>("klein:event", listener),
  onEvents: (listener: (envelopes: EventEnvelope[]) => void) =>
    subscribe<EventEnvelope[]>("klein:events", listener),
  onSideEvent: (listener: (envelope: SideEnvelope) => void) => subscribe<SideEnvelope>("klein:side", listener),
  onConnection: (listener: (info: ConnectionInfo) => void) =>
    subscribe<ConnectionInfo>("klein:connection", listener),
  onRemoteWorkspace: (listener: (update: RemoteWorkspaceUpdate) => void) =>
    subscribe<RemoteWorkspaceUpdate>("klein:remote-workspace", listener),
  onMobileStatus: (listener: (status: MobileStatus) => void) =>
    subscribe<MobileStatus>("klein:mobile", listener),
  onAgentIdle: (listener: (idle: AgentIdle) => void) => subscribe<AgentIdle>("klein:agent-idle", listener),
  onSessionLost: (listener: (lost: SessionLost) => void) =>
    subscribe<SessionLost>("klein:session-lost", listener),
  onSessionRestored: (listener: (restored: SessionRestored) => void) =>
    subscribe<SessionRestored>("klein:session-restored", listener),
  onMenuCommand: (listener: (command: MenuCommand) => void) =>
    subscribe<MenuCommand>("klein:menu", listener),
  onUpdateReady: (listener: (update: UpdateReady) => void) =>
    subscribe<UpdateReady>("klein:update", listener),
  onUsageUpdate: (listener: (update: ProviderUsageUpdate) => void) =>
    subscribe<ProviderUsageUpdate>("klein:usage", listener),
  onUpdateStatus: (listener: (status: UpdateStatus) => void) =>
    subscribe<UpdateStatus>("klein:update-status", listener),
  onThemes: (listener: (themes: ThemeInfo[]) => void) => subscribe<ThemeInfo[]>("klein:themes", listener),
  onPets: (listener: (pets: PetInfo[]) => void) => subscribe<PetInfo[]>("klein:pets", listener),
  onTurnChanges: (listener: (changes: TurnChanges) => void) =>
    subscribe<TurnChanges>("klein:turn-changes", listener),
  onFocusTab: (listener: (tabId: string) => void) => subscribe<string>("klein:focus-tab", listener),
  onChatTitle: (listener: (named: { chatId: string; title: string }) => void) =>
    subscribe<{ chatId: string; title: string }>("klein:chat-title", listener),
  onStoreError: (listener: (message: string | null) => void) =>
    subscribe<string | null>("klein:store-error", listener),
  onFlush: (flush: () => Promise<unknown>) =>
    subscribe<undefined>("klein:flush", () => {
      void Promise.resolve()
        .then(flush)
        .catch(() => undefined)
        .then(() => ipcRenderer.send("app:flushed"));
    }),
  onOpenProjects: (listener: (projects: Project[]) => void) => subscribe<Project[]>("klein:open-projects", listener),
  onOpenChat: (listener: (linked: LinkedChat) => void) => subscribe<LinkedChat>("klein:open-chat", listener),
  onThreadRequest: (listener: (message: { id: string; request: ThreadRequest }) => void) =>
    subscribe<{ id: string; request: ThreadRequest }>("klein:thread-request", listener),
  onThreadReport: (listener: (report: ThreadReport) => void) => subscribe<ThreadReport>("klein:thread-report", listener),
  onRunOutput: (listener: (output: RunOutput) => void) =>
    subscribe<RunOutput>("klein:run", listener),
  onComputer: (listener: (event: ComputerEvent) => void) => subscribe("klein:computer", listener),
  onComputerFrame: (listener: (frame: ComputerFrame) => void) => subscribe("klein:computer-frame", listener),
  onRunStarted: (listener: (runId: string) => void) => subscribe<string>("klein:run-started", listener),
  onWorkflowUpdate: (listener: (update: WorkflowUpdate) => void) =>
    subscribe<WorkflowUpdate>("klein:workflow", listener),
  onWorkflowUpdates: (listener: (updates: WorkflowUpdate[]) => void) =>
    subscribe<WorkflowUpdate[]>("klein:workflows", listener),
  onChatChanged: (listener: (change: ChatChange) => void) => subscribe<ChatChange>("klein:chat-changed", listener),
  onKept: (listener: (notes: string[]) => void) => subscribe<string[]>("klein:kept", listener),

  onSettingsChanged: (listener: (settings: Settings) => void) => subscribe<Settings>("klein:settings", listener),

  sites: {
    list: () => invoke("sites:list"),
    answer: (id: string, answers: Record<string, string[]> | null) => invoke("sites:answer", { id, answers }),
    unpublish: (id: string) => invoke("sites:unpublish", { id }),
    changePassword: (id: string, password?: string) => invoke("sites:change-password", { id, ...(password !== undefined ? { password } : {}) }),
    password: (id: string) => invoke("sites:password", { id }),
    onEvent: (listener: (event: SitesEvent) => void) => subscribe<SitesEvent>("klein:sites", listener),
  },

  ui: {
    getState: () => invoke("ui:state"),
    upsert: (surface: UiSurfaceInput) => invoke("ui:upsert", { surface }),
    applyBundle: (surfaces: UiSurfaceInput[]) => invoke("ui:bundle", { surfaces }),
    remove: (id: string) => invoke("ui:remove", { id }),
    toggle: (id: string, enabled?: boolean) => invoke("ui:toggle", { id, ...(enabled !== undefined ? { enabled } : {}) }),
    setCollapsed: (id: string, collapsed: boolean) => invoke("ui:collapse", { id, collapsed }),
    setSuspended: (suspended: boolean) => invoke("ui:suspend", { suspended }),
    openModal: (modalId: string) => invoke("ui:open-modal", { modalId }),
    closeModal: () => invoke("ui:close-modal"),
    undo: () => invoke("ui:undo"),
    reset: (kind?: UiSurfaceKind) => invoke("ui:reset", { ...(kind !== undefined ? { kind } : {}) }),
    reorder: (ids: string[]) => invoke("ui:reorder", { ids }),
    surfaceState: (id: string, instance?: number) =>
      invoke("ui:surface-state", { id, ...(instance !== undefined ? { instance } : {}) }),
    setSurfaceState: (id: string, state: unknown, instance?: number) =>
      invoke("ui:set-surface-state", { id, state, ...(instance !== undefined ? { instance } : {}) }),
    confirmAction: (request: LiveUiConfirmRequest) => invoke("ui:confirm-action", request),
    resolveRunDir: (target: DirTarget) => invoke("ui:resolve-run-dir", { target }),
    openFolder: () => invoke("ui:open-folder"),
    onChange: (listener: (state: LiveUiState) => void) => subscribe<LiveUiState>("klein:ui", listener),
  },

  remote: {
    overview: () => invoke("remote:overview"),
    setEnabled: (enabled: boolean) => invoke("remote:set-enabled", { enabled }),
    requestPermissions: () => invoke("remote:permissions"),
    stop: (id?: string) => invoke("remote:stop", id !== undefined ? { id } : {}),
    computers: () => invoke("remote:computers"),
    open: (request: RemoteOpenRequest) => invoke("remote:open", request),
    close: (viewer: string) => ipcRenderer.send("remote:close", { viewer }),
    send: (viewer: string, message: RemoteClientMessage) => ipcRenderer.send("remote:send", { viewer, message }),
    onEvent: (listener: (event: RemoteEvent) => void) => subscribe("klein:remote", listener),
    onFrame: (listener: (frame: RemoteFrame) => void) => subscribe("klein:remote-frame", listener),
  },
  checklists: {
    get: (chatId: string) => invoke("checklist:get", { chatId }),
    set: (chatId: string, input: { title?: string; items: ChecklistStepInput[] }) =>
      invoke("checklist:set", { chatId, input }),
    setTitle: (chatId: string, title: string) => invoke("checklist:set-title", { chatId, title }),
    setAutoTrack: (chatId: string, enabled: boolean) => invoke("checklist:auto-track", { chatId, enabled }),
    addItem: (chatId: string, item: ChecklistStepInput) => invoke("checklist:add-item", { chatId, item }),
    updateItem: (chatId: string, itemId: string, patch: ChecklistStepPatch) =>
      invoke("checklist:update-item", { chatId, itemId, patch }),
    toggleItem: (chatId: string, itemId: string, status?: ChecklistStatus) =>
      invoke("checklist:toggle-item", { chatId, itemId, ...(status !== undefined ? { status } : {}) }),
    removeItem: (chatId: string, itemId: string) => invoke("checklist:remove-item", { chatId, itemId }),
    reorder: (chatId: string, orderedIds: string[]) => invoke("checklist:reorder", { chatId, orderedIds }),
    importMarkdown: (chatId: string, markdown: string, title?: string) =>
      invoke("checklist:import-markdown", { chatId, markdown, ...(title !== undefined ? { title } : {}) }),
    clear: (chatId: string) => invoke("checklist:clear", { chatId }),
    clone: (fromChatId: string, toChatId: string, options?: { onlyRemaining?: boolean }) =>
      invoke("checklist:clone", { fromChatId, toChatId, ...(options !== undefined ? { options } : {}) }),
    adopt: (fromId: string, toChatId: string) => invoke("checklist:adopt", { fromId, toChatId }),
    onChange: (listener: (event: ChecklistChangeEvent) => void) =>
      subscribe<ChecklistChangeEvent>("klein:checklist", listener),
  },
};

contextBridge.exposeInMainWorld("klein", api);
