import type {
  AddProviderAccount,
  ProviderAccount,
  AgentEvent,
  McpServerConfig,
  ModelInfo,
  PermissionMode,
  PermissionResponse,
  ProviderId,
  ProviderStatus,
  ReplyMedia,
  ProviderUsage,
  ProviderUsageUpdate,
  ReasoningEffort,
} from "@klein-kit/core";
import type {
  AppClass,
  BrowserConnection,
  BrowserSetup,
  ChatComputerState,
  ComputerAction,
  ComputerPrompt as ServicePrompt,
  ComputerState,
  ComputerSupport,
  DomKey,
  PointerButton,
  PromptAnswer,
} from "@klein-kit/computer";
import { DEFAULT_COMPUTER_SETTINGS } from "@klein-kit/computer/settings";
import type { ComputerSettings } from "@klein-kit/computer/settings";
import type { Body, TimelineChange } from "./timeline-rows.js";
import type { Mention, PassageReference, Reference } from "./references.js";
import type { SitesApi } from "./sites.js";
import type { LiveUiApi, LiveUiState } from "./live-ui.js";
import type { ChatChecklist, ChecklistApi } from "./checklists.js";
import type { RemoteApi, RemoteControlState, ScreenPrompt } from "./remote.js";
import { DEFAULT_TEXT_MODEL, DEFAULT_TEXT_PROVIDER } from "./text-model.js";
import { DEFAULT_THEME, type ThemeInfo } from "./themes.js";
import { DEFAULT_PET_SETTINGS, type PetInfo, type PetSettings } from "./pets.js";

/** A Klein Computer card: one of the service's, or a step on some computer's real screen. */
export type ComputerPrompt = ServicePrompt | ScreenPrompt;
export type { ChatComputerState, ComputerAction, ComputerSettings, ComputerState, DomKey, PromptAnswer };

export const PROVIDER_LABELS: Record<ProviderId, string> = {
  codex: "Codex",
  claude: "Claude Code",
  opencode: "OpenCode",
  cursor: "Cursor",
  pi: "Pi",
  antigravity: "Antigravity",
};

export const MAX_ATTACHMENTS_PER_TURN = 8;
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
export const MAX_ATTACHMENTS_TOTAL_BYTES = 50 * 1024 * 1024;

/**
 * Every mode Klein knows, least to most permissive; anything else (an older
 * server's native names) is ignored.
 */
export const PERMISSION_MODES: readonly PermissionMode[] = ["read-only", "ask", "accept-edits", "full-auto"];

/** A mode Klein can show and pass on. */
export function isPermissionMode(mode: unknown): mode is PermissionMode {
  return PERMISSION_MODES.includes(mode as PermissionMode);
}

export type AttachmentKind = "file" | "image";

/** An app-owned attachment. `path` is never accepted until main revalidates it. */
export interface Attachment {
  id: string;
  name: string;
  path: string;
  previewUrl: string;
  kind: AttachmentKind;
  mimeType: string;
  size: number;
  /** SHA-256 of the bytes, to spot the same file attached twice. Absent on older transcripts. */
  digest?: string;
}

/**
 * Whose draft staged files go to: a running chat's, or a new chat's (`draft-…`)
 * until its first prompt starts the chat and adopts them.
 */
export type AttachmentOwner = { sessionId: string } | { draftId: string };

/** Bytes originating in a sandboxed renderer, such as clipboard or drag/drop data. */
export interface AttachmentUpload {
  name: string;
  mimeType: string;
  data: ArrayBuffer;
}

/**
 * Who sent a message the user didn't type: another thread's agent
 * (send_to_thread, or the first message of a thread it started), or Klein
 * reporting that threads finished.
 */
export interface MessageOrigin {
  /** The thread it came from, to open; none for a report on several threads. */
  chatId?: string;
  title: string;
  /** Klein saying how threads went, rather than an agent's own words. */
  report?: boolean;
}

export function isMessageOrigin(value: unknown): value is MessageOrigin {
  if (value === null || typeof value !== "object") return false;
  const origin = value as Record<string, unknown>;
  return (
    typeof origin["title"] === "string"
    && (origin["chatId"] === undefined || typeof origin["chatId"] === "string")
    && (origin["report"] === undefined || typeof origin["report"] === "boolean")
  );
}

export interface PromptInput {
  /** What the agent gets: the typed prompt with quoted replies and expanded commands. */
  text: string;
  attachments: Attachment[];
  /** What was typed, when `text` adds to it; the conversation and the title show this. */
  shown?: string;
  /** What the prompt quotes or mentions, shown over it or as pills in it rather than as `text` has it. */
  references?: Reference[];
  /** Chosen in the renderer so a queued prompt can be tracked, cancelled and checkpointed. */
  turnId?: string;
  /** `null` is Auto: back to the agent's own default after a level was set. */
  effort?: ReasoningEffort | null;
  /** Codex only. Omission keeps the chat's speed, including any CLI default. */
  fastMode?: boolean;
  /** Sent by another thread or by Klein, not typed by the user. */
  from?: MessageOrigin;
}

/** A number worth seeing at a glance in a reply's summary, and whether it's good news. */
export interface SummaryStat {
  label: string;
  value: string;
  tone: "good" | "bad" | "warn" | "neutral";
}

/**
 * A long reply, boiled down on request: always one sentence, and where the
 * reply has them, its key numbers, takeaways or a small comparison.
 */
export interface ReplySummary {
  tldr: string;
  stats?: SummaryStat[];
  points?: string[];
  table?: { columns: string[]; rows: string[][] };
  /** The model that wrote it, and when. */
  model: string;
  at: number;
}

export interface TranscriptMessage {
  /** Stable across desktop/phone reconnects and agent resumes. */
  turnId?: string;
  /** The first user message after switching agents, for transcript-only playback. */
  handoff?: { from: ProviderId; to: ProviderId };
  role: "user" | "assistant";
  text: string;
  attachments?: Attachment[];
  /** Replies: what shows under them, for paired devices. This app draws it from the timeline. */
  media?: ReplyMedia[];
  /** User messages: replies the prompt quoted. */
  references?: Reference[];
  /** User messages: what the agent got, when `text` and `references` don't say it (an expanded command). */
  sent?: string;
  /** User messages: sent by another thread or by Klein, not typed by the user. */
  from?: MessageOrigin;
  /** User messages: when it went to the agent. Older and imported ones don't have it. */
  at?: number;
}

// ---- settings -----------------------------------------------------------------

export type ThemeSetting = "system" | "light" | "dark";

export interface McpServerSetting extends McpServerConfig {
  enabled: boolean;
}

/** An MCP server that didn't connect when an agent last started it. */
export interface McpStanding {
  server: string;
  provider: ProviderId;
  /** The added account it ran on, by name. */
  account?: string;
  /** What is wrong, after the server's name: "needs you to sign in". */
  message: string;
}


/** Render the original image or convert it to characters. */
export type BackdropRendering = "ascii" | "image";
/** Character colours: the image's own colours, or the text colour. */
export type BackdropStyle = "color" | "mono";
/** Character cell size of the ASCII background. */
export type BackdropDensity = "fine" | "medium" | "coarse";
/** Blur behind readable content, or across the entire background. */
export type BackdropBlur = "content" | "full";

export interface BackdropSetting {
  /** Switch off the wallpaper and its effects without losing the chosen image. */
  enabled: boolean;
  /** Library entry id, empty until an image is chosen. */
  image: string;
  rendering: BackdropRendering;
  style: BackdropStyle;
  density: BackdropDensity;
  blur: BackdropBlur;
  /** Layer opacity, 0.05–1. */
  strength: number;
  /** Reduce image brightness, 0–1; independent of layer opacity. */
  dim: number;
}

/**
 * A named look: the colour theme, its light or dark mode, and the background.
 * The image stays in the backdrop library; a preset only remembers its id.
 */
export interface AppearancePreset {
  id: string;
  name: string;
  /** Light, dark, or follow the system. */
  theme: ThemeSetting;
  colorTheme: string;
  backdrop: BackdropSetting;
  /** The pet that goes with the look; absent in looks saved before pets, which leave the pet alone. */
  pet?: string;
}

/** A starred background image (or one added from disk), kept in the library. */
export interface BackdropEntry {
  id: string;
  source: "wallhaven" | "local";
  /** `WIDTHxHEIGHT`, or empty when unknown. */
  resolution: string;
  /** Small JPEG as a data URL; empty when none could be made. */
  thumb: string;
  savedAt: number;
  pageUrl?: string;
  wallhavenId?: string;
}

export type WallhavenSorting = "toplist" | "date_added" | "random" | "relevance" | "views" | "favorites";

export interface WallhavenSearch {
  query: string;
  sorting: WallhavenSorting;
  page: number;
  /** Keeps a random ordering stable across pages. */
  seed?: string;
  landscape: boolean;
}

export interface WallhavenWallpaper {
  id: string;
  pageUrl: string;
  fullUrl: string;
  thumb: string;
  resolution: string;
  colors: string[];
  category: string;
  favorites: number;
}

export interface WallhavenPage {
  wallpapers: WallhavenWallpaper[];
  page: number;
  lastPage: number;
  seed?: string;
}

export type NotificationStyle = "island" | "system";

export interface Settings {
  /** Light or dark: the theme's mode, when it comes in both. */
  theme: ThemeSetting;
  /** The colour theme's id (see shared/themes.ts); Klein's own when it is missing. */
  colorTheme: string;
  /** An image drawn in ASCII behind the chat. */
  backdrop: BackdropSetting;
  /** Saved combinations of theme, mode, and background. */
  presets: AppearancePreset[];
  /** The pet on the composer, and where else it shows. */
  pet: PetSettings;
  /** OS notifications when a background chat finishes or needs an approval. */
  notifications: boolean;
  /** Klein's own island at the bottom of the screen, or the system's notifications. */
  notificationStyle: NotificationStyle;
  /** Also notify when a chat simply finishes; off, it waits quietly under Ready to review. */
  notifyFinished: boolean;
  /** Write a TL;DR for long replies as they land, with the text model. */
  autoSummaries: boolean;
  /** Vim keybindings in the message composer; off by default. */
  composerVimMode: boolean;
  /** Replace swear words in outgoing prompts with `*` before submitting. */
  censorSwearWords: boolean;
  defaultMode: PermissionMode;
  /** `null` leaves effort to the provider. */
  defaultEffort: ReasoningEffort | null;
  /** Command that opens a path in an editor (`code`, `cursor`, `zed`…); empty picks one. */
  editorCommand: string;
  /** Terminal app to open a project in; empty picks the platform default. */
  terminalCommand: string;
  /** Snapshot the working tree around every turn (git projects only), for diffs and rewind. */
  checkpoints: boolean;
  /** Start new local chats in their own git worktree. */
  worktreeByDefault: boolean;
  /** Attached to new local sessions whose provider supports MCP. */
  mcpServers: McpServerSetting[];
  /** Klein Computer: agents using desktop apps in the background (Linux + Hyprland, macOS). Off by default. */
  computer: ComputerSettings;
  /** Local CPU auto-permission classifier (off, shadow logging, or active enforcement). */
  autoPermission: AutoPermissionSettings;
  /** The agent on this computer that writes chat titles and TL;DR summaries. */
  textProvider: ProviderId;
  /** That agent's model for them; `""` is whichever model the agent defaults to. */
  textModel: string;
  /** New chats are named by the text model instead of keeping their first message as the title. */
  generatedTitles: boolean;
  /** Offer a Tab completion from the text model after a reply. */
  composerSuggestions: boolean;
  /** A single provider and model for new chats. Null follows the last usable provider. */
  defaultModel: ModelSelection | null;
  /**
   * Model ids left out of that agent's menu. A missing provider shows every
   * model it lists. A chat already using a hidden model keeps it.
   */
  hiddenModels: Partial<Record<ProviderId, string[]>>;
  /** Models at the top of the model menu, whichever agent runs them, in the order they were pinned. */
  pinnedModels: PinnedModel[];
  /** Allow pseudonymous usage counts and PostHog feature flag checks. */
  telemetryEnabled: boolean;
  /** The first-run welcome was finished or skipped; it shows again only when asked for. */
  onboarded: boolean;
}

export type AutoPermissionMode = "off" | "shadow" | "guarded" | "on";

export interface AutoPermissionSettings {
  /**
   * "off": never runs.
   * "guarded": restrict approvals to bounded reads and require evidence for model denials.
   * "shadow": evaluates requests in the background and logs verdicts + your answers without answering.
   * "on": auto-allows safe requests and auto-denies clearly harmful ones; ambiguous requests still ask you.
   */
  mode: AutoPermissionMode;
  /** Optional custom folder holding policy-model.json, model.int8.onnx and tokenizer.json; empty uses Klein's default location. */
  modelDir: string;
  /** Write local permission decisions and user responses without request content. */
  shadowLog: boolean;
}

export const DEFAULT_AUTO_PERMISSION_SETTINGS: AutoPermissionSettings = {
  mode: "guarded",
  modelDir: "",
  shadowLog: false,
};

export function normalizeAutoPermissionSettings(value: unknown): AutoPermissionSettings {
  if (value === null || typeof value !== "object") return { ...DEFAULT_AUTO_PERMISSION_SETTINGS };
  const { mode } = value as Record<string, unknown>;
  // Once a setting. No older choice may end up answering more than it did: "on" answers less now,
  // and "shadow", which answered nothing, stays quiet as "off".
  return {
    ...DEFAULT_AUTO_PERMISSION_SETTINGS,
    mode: mode === undefined || mode === "guarded" || mode === "on" ? "guarded" : "off",
  };
}

export const DEFAULT_BACKDROP: BackdropSetting = {
  enabled: true,
  image: "",
  rendering: "ascii",
  style: "color",
  density: "medium",
  blur: "content",
  strength: 0.4,
  dim: 0,
};

export const DEFAULT_SETTINGS: Settings = {
  theme: "system",
  colorTheme: DEFAULT_THEME,
  backdrop: DEFAULT_BACKDROP,
  presets: [],
  pet: DEFAULT_PET_SETTINGS,
  notifications: true,
  notificationStyle: "island",
  notifyFinished: false,
  autoSummaries: false,
  composerVimMode: false,
  censorSwearWords: true,
  defaultMode: "accept-edits",
  defaultEffort: null,
  editorCommand: "",
  terminalCommand: "",
  checkpoints: true,
  worktreeByDefault: false,
  mcpServers: [],
  computer: DEFAULT_COMPUTER_SETTINGS,
  autoPermission: DEFAULT_AUTO_PERMISSION_SETTINGS,
  textProvider: DEFAULT_TEXT_PROVIDER,
  textModel: DEFAULT_TEXT_MODEL,
  generatedTitles: true,
  composerSuggestions: false,
  defaultModel: null,
  hiddenModels: {},
  pinnedModels: [],
  telemetryEnabled: true,
  onboarded: false,
};

/** How long a model id in settings may be; longer than any id an agent lists. */
const MODEL_ID_MAX = 300;
/** Caps a hand-edited list so one provider can't store an unbounded array. */
const HIDDEN_MODELS_MAX = 500;
const PINNED_MODELS_MAX = 100;

export interface ModelSelection {
  provider: ProviderId;
  model: string;
}

export type PinnedModel = ModelSelection;

export function normalizeModelSelection(value: unknown): ModelSelection | null {
  if (value === null || typeof value !== "object") return null;
  const { provider, model } = value as Record<string, unknown>;
  if (typeof provider !== "string" || !Object.hasOwn(PROVIDER_LABELS, provider) || typeof model !== "string") return null;
  const id = model.trim();
  return id && id.length <= MODEL_ID_MAX ? { provider: provider as ProviderId, model: id } : null;
}

/** Drops anything that isn't an agent and one of its ids, and repeats. */
export function normalizePinnedModels(value: unknown): PinnedModel[] {
  if (!Array.isArray(value)) return [];
  const pinned: PinnedModel[] = [];
  for (const entry of value as unknown[]) {
    if (pinned.length >= PINNED_MODELS_MAX) break;
    const choice = normalizeModelSelection(entry);
    if (choice && !pinned.some((other) => other.provider === choice.provider && other.model === choice.model)) pinned.push(choice);
  }
  return pinned;
}

/**
 * Model ids the user hid, per agent. Anything that isn't a short list of
 * those agents' ids is dropped, including duplicates and blanks.
 */
export function normalizeHiddenModels(value: unknown): Partial<Record<ProviderId, string[]>> {
  if (value === null || typeof value !== "object") return {};
  const record = value as Record<string, unknown>;
  const hidden: Partial<Record<ProviderId, string[]>> = {};
  for (const provider of Object.keys(PROVIDER_LABELS) as ProviderId[]) {
    const ids = record[provider];
    if (!Array.isArray(ids)) continue;
    const clean: string[] = [];
    const seen = new Set<string>();
    for (const id of ids) {
      if (clean.length >= HIDDEN_MODELS_MAX) break;
      if (typeof id !== "string") continue;
      const trimmed = id.trim();
      if (trimmed === "" || trimmed.length > MODEL_ID_MAX || seen.has(trimmed)) continue;
      seen.add(trimmed);
      clean.push(trimmed);
    }
    if (clean.length > 0) hidden[provider] = clean;
  }
  return hidden;
}

// ---- changes, checkpoints, git -------------------------------------------------------

export type FileDiffStatus = "added" | "modified" | "deleted" | "renamed";

/** One file's change as a unified diff; `patch` is empty when only the path is known. */
export interface FileDiff {
  path: string;
  oldPath?: string;
  status: FileDiffStatus;
  additions: number;
  deletions: number;
  patch: string;
  binary?: boolean;
  /** The patch was cut short to keep the UI responsive. */
  truncated?: boolean;
}

/** What a turn did to the working tree, pushed once it settles. */
export interface TurnChanges {
  sessionId: string;
  turnId: string;
  files: FileDiff[];
  /** Files changed past those listed in `files`, which is capped. */
  more?: number;
  /** "git": exact, from checkpoints. "agent": as the provider reported it. */
  source: "git" | "agent";
  /** A checkpoint exists, so the files can be restored to before this turn. */
  restorable: boolean;
}

export interface GitFile {
  path: string;
  oldPath?: string;
  /** Two-letter porcelain code, e.g. " M", "A ", "??". */
  code: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
}

export interface GitStatus {
  isRepo: boolean;
  root?: string;
  branch?: string;
  /** Commits ahead/behind the upstream, when there is one. */
  ahead?: number;
  behind?: number;
  upstream?: string;
  /** The upstream branch was deleted on the remote; `ahead` and `behind` are then unknown. */
  upstreamGone?: boolean;
  files: GitFile[];
  /** A repository with no commits yet: nothing to cut a worktree from. */
  noCommits?: boolean;
  /** The repository has a remote to push to. */
  hasRemote?: boolean;
  /** Where a first push sets the upstream; absent when no remote, or several and none chosen. */
  pushRemote?: string;
  /** The remote's default branch, when the clone recorded it; a PR from it has nowhere to go. */
  defaultBranch?: string;
  /** Where a PR can be opened (gh installed and a GitHub remote). */
  canCreatePr: boolean;
  /** git itself isn't installed, which is why this isn't a repository. */
  gitMissing?: boolean;
}

/** A pull request Klein opened, or the one the branch already had. */
export interface CreatedPr {
  url: string;
  existed: boolean;
}

/** What restoring a chat's files to before a turn would do, for the confirm dialog. */
export interface RestorePlan {
  /** Files that go back, relative to the chat's folder: those its turns changed from that one on. */
  files: string[];
  /** Of those, files edited since the chat's last turn (by the user, say); their edits go too. */
  edited: string[];
  /** Another chat is in the middle of a turn in the same folder. */
  othersWorking: boolean;
}

/**
 * Where a branch's pull request stands, for the sidebar's branch badge.
 * `none`: no PR, or `gh` can't tell (not installed, signed out, no GitHub remote).
 */
export type PrState = "none" | "open" | "pending" | "failing" | "merged" | "closed";

/** One check on a pull request, as the sidebar and the details popover draw it. */
export interface PrCheck {
  name: string;
  state: "passed" | "failed" | "pending";
}

export interface BranchInfo {
  branch: string;
  pr: PrState;
  prNumber?: number;
  /** Present when the PR has checks. Quiet once they have all passed. */
  checks?: PrCheck[];
}

/** Which line of a merge graph a commit sits on. */
export type MergeLane = "branch" | "base";

/** One commit on a worktree's branch, or on the branch it was cut from. */
export interface MergeCommit {
  hash: string;
  subject: string;
  author: string;
  /** Unix seconds. */
  at: number;
  lane: MergeLane;
}

/**
 * One file the two branches both changed. `patch` is this branch against the
 * base, hunks only, and empty when the conflict isn't textual.
 */
export interface MergeConflict {
  path: string;
  /** Who last changed this file on the base branch. */
  author?: string;
  patch: string;
}

/** Whether a worktree branch can merge, read without merging it. */
export type MergeState = "clean" | "conflict" | "contained" | "unknown";

/**
 * A worktree branch against the branch it was cut from. `contained`: the base
 * already has it. `unknown`: git couldn't say, and the merge button still works.
 */
export interface MergePreview {
  branch: string;
  base: string;
  /** Newest first, capped. */
  commits: MergeCommit[];
  /** Commits on the worktree branch the base doesn't have. */
  ahead: number;
  /** Commits on the base the worktree branch doesn't have. */
  behind: number;
  /** How many of those two counts aren't in `commits`. */
  omitted: number;
  state: MergeState;
  /** Every conflicted path; `conflicts` carries patches for the first few. */
  conflictCount: number;
  conflicts: MergeConflict[];
  /** Uncommitted work, which a merge would leave behind. */
  dirty: boolean;
}

/**
 * What a new worktree gets before its chat or workflow starts working:
 * ignored files copied over from the project (matched like .gitignore
 * patterns), and a command run in it.
 */
export interface WorktreeSetup {
  copy: string[];
  /** Run in the new worktree's folder; empty runs nothing. */
  command: string;
}

/** What a project uses until it is told otherwise: its env files (not a `.env/` virtualenv) come along, nothing runs. */
export const DEFAULT_WORKTREE_SETUP: WorktreeSetup = { copy: [".env*"], command: "" };

/** Where a repository can commit its worktree setup, relative to the project folder. */
export const WORKTREE_SETUP_FILE = ".klein/worktree.json";

/** A project's worktree setup as the project settings show it. */
export interface ProjectSetupInfo {
  /** Set in Klein for this project; it wins over the repository's file. */
  custom?: WorktreeSetup;
  /** The repository's committed file, when there is one that parses. */
  repo?: WorktreeSetup;
  /** The file is there but can't be used, and why, as the end of a sentence about the file. */
  repoError?: string;
  /**
   * The file's setup command was allowed on this computer. A repository's
   * own command never runs until it is, and a changed one asks again.
   */
  repoAllowed?: boolean;
  /** The file's command that was allowed before it changed: the file now says something else. */
  repoAllowedBefore?: string;
  /** What a new worktree gets now. */
  effective: WorktreeSetup;
}

/** What setting up a new worktree did, and the command it left running. */
export interface WorktreeSetupReport {
  /** Ignored files and folders copied in, relative to the project folder. */
  copied: string[];
  /** Copies that failed, with why. */
  failed?: string[];
  command?: string;
  /** The command's run, in the Run panel's slot for the worktree. */
  runId?: string;
  /** Why the command couldn't start. */
  error?: string;
  /** The repository's setup command, not run because it hasn't been allowed on this computer. */
  untrusted?: string;
  /** The repository's setup file is there but couldn't be used, and why, as the end of a sentence about the file. */
  configError?: string;
}

/** A worktree Klein made that no chat or workflow uses any more. */
export interface OrphanWorktree {
  /** The worktree's top folder. */
  path: string;
  branch?: string;
  /** The project it was cut from, when it is still in Klein. */
  projectId?: string;
  /** The repository it belongs to (its main checkout), when that is still there. */
  repo?: string;
  /** Uncommitted work, which removing it throws away. */
  dirty: boolean;
  /** Commits on its branch that the repository's checked-out branch doesn't have. */
  unmerged: number;
  /** The folder is gone; git still lists it. */
  missing?: boolean;
  /** Not a worktree git knows, so git can't remove it: only the folder is left. */
  detached?: boolean;
  /** Detached because the repository it was cut from is gone. */
  repoGone?: boolean;
  /**
   * It doesn't say which Klein made it (it predates Klein noting that), and
   * another Klein on this computer may still work in it.
   */
  unowned?: boolean;
  /** Last modified, in ms since the epoch. */
  modifiedAt?: number;
}

/** A chat that runs in its own worktree rather than the project folder. */
export interface WorktreeInfo {
  path: string;
  branch: string;
  /** The branch the worktree was cut from, merged back into on request. */
  base: string;
}

/** Streamed output of a command started from the run panel. */
export interface RunOutput extends Partial<RunEnd> {
  runId: string;
  chunk?: string;
}

/** How a run panel command ended; `exitCode` is null when a signal ended it or it never started. */
export interface RunEnd {
  exitCode: number | null;
  /** The signal that ended it, when one did. */
  signal?: string | null;
  /** Someone pressed Stop (or closed what it ran in). */
  stopped?: boolean;
  /** It never started: the shell couldn't be spawned. */
  failed?: boolean;
}

/** The latest command run in a folder, live or finished, so a panel opened later picks it up. */
export interface RunState {
  runId: string;
  command: string;
  /** Its output so far, trimmed to the most recent part. */
  output: string;
  /** A Stop was sent and it hasn't ended yet; another Stop forces it. */
  stopping: boolean;
  /** Set once it has ended. */
  end?: RunEnd;
}

/**
 * The folder an action applies to: a workflow run's, a chat's (its worktree,
 * when it has one) or else the project's.
 */
export interface DirTarget {
  projectId: string;
  chatId?: string;
  workflowId?: string;
}

/** A PDF the document pane opened: its bytes, where it is, and when it last changed. */
export interface DocumentFile {
  /** Absolute, so it opens again from any chat. */
  path: string;
  name: string;
  bytes: Uint8Array;
  modified: number;
}

/** HTML stays behind the sandboxed frame's protocol. */
export interface HtmlDocumentFile {
  path: string;
  name: string;
  src: string;
}

/** An image file's bytes, with the type they turned out to be. */
export interface ToolImage {
  bytes: Uint8Array;
  mime: string;
}

// ---- workflows ------------------------------------------------------------------------

export type WorkflowRole = "plan" | "implement" | "review" | "verify";

/** One step in a saved workflow plan. */
export interface WorkflowPlanStep {
  execution?: import("./machines.js").ExecutionHint;
  id: string;
  role: WorkflowRole;
  agent: ProviderId | "auto";
  /** Verify steps: the shell command whose exit code is the check. */
  command?: string;
}

export interface WorkflowPlan {
  /** The computer that owns the working copy. Individual steps can run elsewhere. */
  machine?: string;
  goal: string;
  steps: WorkflowPlanStep[];
  /** Extra attempts for review/verify repair loops. */
  retries: number;
}

export interface WorkflowStarted {
  execution?: { connectionId: string; workspaceId?: string; hosted?: boolean };
  runId: string;
  cwd: string;
  /** Its first go: the number its updates carry. */
  go: number;
  /** The steps as they will run, in order: ids match the events' `stepId`. */
  steps: { id: string; role: WorkflowRole; target?: string; command?: string }[];
  worktree?: WorktreeInfo;
}

/** A resumed run: where it works now, and the step it picks up at. */
export interface WorkflowResumed {
  runId: string;
  cwd: string;
  worktree?: WorktreeInfo;
  from: string;
  /** The new go: updates with a lower number are from the go before, winding down. */
  go: number;
}

export type WorkflowStepStatus = "pending" | "running" | "completed" | "failed" | "skipped";

/** How a kept run ended; "interrupted" when Klein quit (or died) while it was going. */
export type WorkflowRunStatus = "running" | "completed" | "failed" | "canceled" | "interrupted";

/** A kept workflow run, as shown in the palette. */
export interface WorkflowRunSummary {
  execution?: WorkflowStarted["execution"];
  runId: string;
  projectId: string;
  plan: WorkflowPlan;
  mode: PermissionMode;
  status: WorkflowRunStatus;
  error?: string;
  startedAt: number;
  endedAt?: number;
  cwd: string;
  worktree?: WorktreeInfo;
  steps: {
    id: string;
    role: WorkflowRole;
    target?: string;
    command?: string;
    status: WorkflowStepStatus;
    provider?: ProviderId;
    attempts?: number;
  }[];
  /**
   * The step a resume picks up at; unset when there is nothing to resume, or
   * the run is from a Klein that didn't keep what resuming needs.
   */
  resumeFrom?: string;
}

/** A kept run with the view its tab last saved, if it saved one. */
export interface SavedWorkflowRun {
  summary: WorkflowRunSummary;
  state?: unknown;
}

/**
 * Everything a running workflow reports, pushed as it happens: orchestration
 * events (agent events inside carry the step they came from), approvals that
 * wait on the person, the run's overall changes once it ends, and its final state.
 */
export interface WorkflowUpdate {
  runId: string;
  /**
   * Which go of the run sent it (its start, or a resume), higher for each new
   * one: a go stopped just before a resume still reports as it winds down.
   */
  go?: number;
  /** A @klein-kit/orchestrate WorkflowEvent, `raw` payloads stripped. */
  event?: unknown;
  /** A request is now waiting on the person (not one the run settled itself). */
  approval?: { title: string; requestId: string };
  changes?: FileDiff[];
  /** Something the run's log should say that no step reported. */
  note?: string;
  /** How much `note` matters; info when absent. */
  noteLevel?: "info" | "warning";
  finished?: {
    status: "completed" | "failed" | "canceled";
    error?: string;
    /** Klein quit or reloaded under it; it is kept to resume. */
    interrupted?: boolean;
  };
}

/** An entry for the composer's `@` picker. */
export interface FileMatch {
  path: string;
  directory: boolean;
}

/** A folder dropped on a message box: its path in the chat's folder, as `@` has it, or its full path. */
export interface DroppedFolder {
  path: string;
  inside: boolean;
}

/** A custom slash command found on disk (Claude commands/skills, Codex prompts). */
export interface CustomCommand {
  name: string;
  description?: string;
  /** Where it came from, for the picker's hint. */
  source: "project" | "user" | "builtin";
  kind: "command" | "skill" | "prompt";
  /** Claude Code finds it itself, so a Claude chat sends `/name` rather than the expanded body. */
  readByClaude: boolean;
  /** Prompt body with `$ARGUMENTS` (and `$1`…) placeholders. */
  body: string;
}

/**
 * What a file link in a reply does: `open` picks the editor for text and
 * the system's app for anything else; the rest are its right-click menu.
 */
export const FILE_LINK_ACTIONS = ["open", "editor", "app", "folder", "copy"] as const;
export type FileLinkAction = (typeof FILE_LINK_ACTIONS)[number];

/** Tab-group colors. Names map to `--p-*` custom properties in styles.css. */
export const PROJECT_COLORS = [
  "blue",
  "violet",
  "teal",
  "green",
  "amber",
  "rose",
  "slate",
] as const;

export type ProjectColor = (typeof PROJECT_COLORS)[number];

/** Symbols a project can take as its icon, drawn in its color. Drawn by src/renderer/icons. */
export const PROJECT_SYMBOLS = [
  "folder",
  "code-xml",
  "terminal",
  "globe",
  "smartphone",
  "server",
  "database",
  "cloud",
  "box",
  "package",
  "layers",
  "rocket",
  "flask-conical",
  "bot",
  "brain",
  "cpu",
  "zap",
  "sparkles",
  "wrench",
  "shield",
  "book-open",
  "pen-tool",
  "palette",
  "camera",
  "music",
  "gamepad-2",
  "chart-line",
  "briefcase",
  "graduation-cap",
  "house",
  "heart",
  "star",
  "leaf",
  "flame",
] as const;

export type ProjectSymbol = (typeof PROJECT_SYMBOLS)[number];

/**
 * A project's own icon: one of the symbols, or an image picked from disk
 * (kept, scaled down, in Klein's data folder under `file`). Without one, a
 * project shows its repository owner's GitHub avatar, or a folder.
 */
export type ProjectIcon = { kind: "symbol"; name: ProjectSymbol } | { kind: "image"; file: string };

/** What the project settings change at once; left out, a field stays as it is. */
export interface ProjectChanges {
  name?: string;
  color?: ProjectColor;
  /** null goes back to the automatic icon. An image is given as the data URL `pickProjectImage` returned. */
  icon?: { kind: "symbol"; name: ProjectSymbol } | { kind: "image"; file: string } | { kind: "image"; data: string } | null;
  additionalFolders?: string[];
  /** A pet id, "" for no pet, or null to go back to the agent's or the default. */
  pet?: string | null;
  /** The commands still allowed: some of those the project has, never more. */
  allowedCommands?: string[];
}

/**
 * What makes two clones one repository (the server's fs.repo reply): its
 * first commits, and its remotes as `host/owner/repo`.
 */
export interface RepoIdentity {
  roots: string[];
  remotes: string[];
}

/** A working directory, and the tab group its chats live in. */
export interface Project {
  id: string;
  path: string;
  name: string;
  color: ProjectColor;
  createdAt: number;
  lastOpenedAt: number;
  /** The remote connection the folder lives on; absent for folders on this computer. */
  connectionId?: string;
  /**
   * More folders its agents read and edit besides `path`, on the same
   * machine. Chats still run in `path` (or a worktree cut from it); these are
   * handed to the agent as they are, never copied into a worktree.
   */
  additionalFolders?: string[];
  /** Its own icon, picked in its settings; absent, the automatic one. */
  icon?: ProjectIcon;
  /** Its chats' pet, over the agent's and the default; "" for none. Absent: no pet of its own. */
  pet?: string;
  /** Checks (tests, lint, type checks) its chats run without asking, each the whole command as it was approved. */
  allowedCommands?: string[];
  /** How new worktrees are set up, when set here; otherwise the repository's file, or the default. */
  worktreeSetup?: WorktreeSetup;
  /** The repository file's setup command that was allowed to run here; it asks again once the file says otherwise. */
  worktreeSetupAllowed?: string;
  /** Kept at the top of the project list and sidebar. */
  pinned?: boolean;
  /**
   * The git repository the folder is in, last time Klein looked; absent when
   * it isn't one, or its server couldn't say. A folder with the same name and
   * repository on another machine is shown as this same project
   * (shared/project-families.ts).
   */
  repo?: RepoIdentity;
}

/** One folder inside a FolderListing. */
export interface FolderEntry {
  name: string;
  path: string;
  /** Contains a `.git` entry. */
  repo?: boolean;
}

/** An API key for a server's MCP endpoint (the secret is never listed). */
export interface McpKeyInfo {
  id: string;
  name: string;
  /** First characters of the secret, to tell keys apart. */
  prefix: string;
  /** Highest permission mode sessions driven with this key may use. */
  maxMode: PermissionMode;
  createdAt: number;
  lastUsedAt?: number;
}

/** A server's MCP endpoint, as `klein serve` reports it. */
export interface McpHostStatus {
  enabled: boolean;
  /** Where the server binds it: http(s)://host:port/mcp. */
  url: string;
  /** Where MCP clients should reach it instead (a reverse proxy, say). */
  publicUrl?: string;
  /** Set when the server uses its own (self-signed) certificate. */
  certFingerprint?: string;
  keys: McpKeyInfo[];
}

export type McpHostAction =
  | { kind: "status" }
  | { kind: "configure"; enabled?: boolean; publicUrl?: string | null }
  | { kind: "create-key"; name: string; maxMode: PermissionMode }
  | { kind: "revoke-key"; keyId: string };

export interface McpHostResult {
  status: McpHostStatus;
  /** Only right after create-key: the new key's secret, shown once. */
  created?: { key: McpKeyInfo; secret: string };
}

/** A folder a server offers for new chats: its projects, or recently used folders. */
export interface ServerFolder {
  name: string;
  path: string;
}

/** A session hosted on a remote Klein machine, for the remote workspace view. */
export interface RemoteSessionSummary {
  sessionId: string;
  provider: ProviderId;
  status: "live" | "ended";
  resumable?: boolean;
  createdAt: number;
  updatedAt: number;
  cwd?: string;
  projectId?: string;
  projectName?: string;
  title?: string;
  model?: string;
  permissionMode?: PermissionMode;
  busy?: boolean;
  pendingPermissions?: number;
  pinned?: boolean;
  archived?: boolean;
}

/** Snapshot of a remote computer's projects and sessions, mirroring that computer's own Klein workspace. */
export interface RemoteWorkspaceSnapshot {
  connectionId: string;
  projects: ServerFolder[];
  sessions: RemoteSessionSummary[];
}

/** Live push-sync delta pushed by a remote computer whenever its projects or sessions change. */
export interface RemoteWorkspaceUpdate {
  connectionId: string;
  projects?: ServerFolder[];
  sessions?: RemoteSessionSummary[];
}

/** A remote folder's subfolders (the server's fs.list reply). */
export interface FolderListing {
  /** Null for the top of a restricted server, whose entries are its projects. */
  path: string | null;
  /** Where "up" leads; null at the top (on a restricted server, "up" is the project list). */
  parent: string | null;
  /** The server only lets agents work inside its projects. */
  restricted: boolean;
  /** On a restricted server, the project folder that contains `path`. */
  root?: string;
  home?: string;
  entries: FolderEntry[];
  truncated?: boolean;
}

/** A stored conversation, without its transcript. */
export interface ChatSummary {
  /** The same thread in its host's workspace, including before this tab wakes. */
  hostedSessionId?: string;
  execution?: { id: string; cwd: string };
  id: string;
  projectId: string;
  connectionId: string;
  provider: ProviderId;
  title: string;
  model?: string;
  /** The reasoning level it last ran at, when one was picked. */
  effort?: ReasoningEffort;
  /** The permission it was left in, and wakes up in. */
  mode?: PermissionMode;
  createdAt: number;
  updatedAt: number;
  messageCount: number;
  worktree?: WorktreeInfo;
  /** Without a worktree: the branch the project folder was on when the chat last worked in it. */
  branch?: string;
  /** The chat this one was forked from. */
  forkedFrom?: string;
  /** A subthread: the chat whose agent started it to work for it (start_thread), which it is listed under. */
  startedBy?: string;
  /** A top-level thread an agent started (start_thread's independent), or a subthread the user made independent: where it came from. */
  spawnedFrom?: string;
  /** Kept at the top of its project and the recent chats list. */
  pinned?: boolean;
  /** Put away: listed only under its project's Archived entry, its agent stopped. */
  archived?: boolean;
}

/** A change to a chat made away from this window (from a phone), for its tab to follow. */
export interface ChatChange {
  relocation?: { result: StartSessionResult; label: string };
  chatId: string;
  /** A paired device switched providers. Rebind the open tab before its next turn starts. */
  handoff?: { previousSessionId: string; result: StartSessionResult };
  pinned?: boolean;
  /** Archived: its tab closes, as it would have closed for an archive from its menu. */
  archived?: boolean;
  /** Deleted for good: its tab closes and Reopen Closed Tab forgets it. */
  deleted?: boolean;
}

/** A linked chat, or a prompt accepted from a paired client. */
export interface LinkedChat {
  /** Bind this live session in the sidebar without changing the selected tab. */
  backgroundSessionId?: string;
  chat: ChatSummary;
  project: Project;
}

/** The agents whose own saved chats Klein can import. */
export type ImportProvider = "claude" | "codex";

/** A chat saved by Claude Code or Codex on this computer, as the import dialog lists it. */
export interface ImportableChat {
  provider: ImportProvider;
  /** Claude Code's session id, Codex's thread id: what resuming the chat takes. */
  nativeSessionId: string;
  /** The chat's own title, or its first prompt. */
  title: string;
  /** The first prompt, when the title is something else. */
  preview?: string;
  /** The folder it ran in. */
  cwd: string;
  createdAt: number;
  updatedAt: number;
  model?: string;
  branch?: string;
  /** The Klein chat that already holds it (imported, or run in Klein). */
  chatId?: string;
  /** Its folder is gone, so it has nowhere to go on in. */
  missingFolder?: boolean;
}

export interface ImportList {
  chats: ImportableChat[];
  /** An agent whose chats couldn't be read, and why; the other's still list. */
  errors: { provider: ImportProvider; message: string }[];
}

export interface ImportRequest {
  provider: ImportProvider;
  nativeSessionId: string;
}

export interface ImportResult {
  /** Each chat imported, or the chat that already held it, by the session it came from. */
  chats: (ImportRequest & { chat: ChatSummary })[];
  failed: (ImportRequest & { message: string })[];
}

/** A transcript match from a history search: which chat, and the text around the hit. */
export interface ChatSearchHit {
  chatId: string;
  role: "user" | "assistant";
  /** The matching message, clipped around the first occurrence. */
  snippet: string;
}

/** Something the user typed in another chat, for Up in the message box to bring back. */
export interface EarlierPrompt {
  text: string;
  /** The passages its text quotes. */
  passages?: PassageReference[];
}

/** The always-present connection that runs agents in the Electron main process. */
export const LOCAL_CONNECTION_ID = "local";

/** Local chats without a project share a sidebar group, never a registered folder.
 * The empty string still means a server draft waiting for a folder. */
export interface MoveChatResult {
  /** Chat ids moved into the project (the thread itself, plus any project-less subthreads under it). */
  movedChatIds: string[];
  /** True when a subthread was moved on its own and promoted to a top-level thread. */
  promoted: boolean;
  /** Notes on any non-empty scratch folders kept on disk. */
  notes: string[];
}

export const NO_PROJECT = "no-project";

/** Mirrors @klein-kit/client's ConnectionState, plus "local" never leaving "connected". */
export type ConnectionStatus = "connecting" | "connected" | "reconnecting" | "blocked" | "closed";

/** Where sessions run: this process, or a @klein-kit/server over klein-remote/1. */
export interface ConnectionInfo {
  id: string;
  kind: "local" | "remote";
  label: string;
  url?: string;
  status: ConnectionStatus;
  error?: string;
  /** The certificate SHA-256 a remote wss:// server is pinned to; not a secret. */
  fingerprint?: string;
  /** The permission modes a remote server allows, when it limits them; absent means all. */
  permissionModes?: PermissionMode[];
  /** Largest decoded upload a remote server accepts, in bytes; absent on local or older servers. */
  maxUploadBytes?: number;
  /** Latest measured Tailscale round-trip latency in ms, when connected. */
  latencyMs?: number;
}

/** A wss:// (or https://) address, whatever its case: what a certificate pin applies to. */
export function isSecureServerUrl(url: string): boolean {
  return /^(wss|https):\/\//i.test(url.trim());
}

/**
 * The mode to run in on a machine that may only allow some: the wanted one
 * when allowed, else the most permissive allowed one below it, else the
 * least permissive one it allows.
 */
export function allowedMode(allowed: readonly PermissionMode[] | undefined, wanted: PermissionMode): PermissionMode {
  if (allowed === undefined || allowed.length === 0 || allowed.includes(wanted)) return wanted;
  const rank = PERMISSION_MODES.indexOf(wanted);
  return (
    [...PERMISSION_MODES].reverse().find((mode) => allowed.includes(mode) && PERMISSION_MODES.indexOf(mode) <= rank) ??
    PERMISSION_MODES.find((mode) => allowed.includes(mode)) ??
    wanted
  );
}

/** Whether `mode` lets an agent do more than `than`. */
export function allowsMore(mode: PermissionMode, than: PermissionMode): boolean {
  return PERMISSION_MODES.indexOf(mode) > PERMISSION_MODES.indexOf(than);
}

/** One open tab, as persisted between launches. Restored tabs start cold. */
/** Something attached to an unsent message (the renderer's ComposerContextItem). */
export type SavedDraftItem =
  | { id: string; kind: "message-reference"; text: string; note?: string; label?: string }
  | { id: string; kind: "attachment"; attachment: Attachment }
  | { id: string; kind: "thread-reference"; thread: string; title: string; label?: string }
  | { id: string; kind: "mention"; reference: Mention };

/** What a chat's composer held: the message being written, and the ones set aside. */
export interface SavedDraft {
  draft: string;
  context: SavedDraftItem[];
  stash: {
    id: string;
    text: string;
    createdAt: number;
    context: readonly SavedDraftItem[];
    owner: string;
    start: number;
    end: number;
  }[];
}

export interface PersistedTab {
  id: string;
  projectId: string;
  connectionId: string;
  chatId?: string;
  provider?: ProviderId;
  /** A workflow tab: the run it shows, reopened read-only from its saved record. */
  workflowRunId?: string;
  /** When the user last had it open, to keep the last few at hand in the sidebar. */
  openedAt?: number;
  pinned?: boolean;
  /** The permission picked for a chat that hasn't started; unset follows the default. */
  mode?: PermissionMode;
  /** A result nobody has read, and how it ended when that wasn't well. */
  unread?: boolean;
  unreadEnd?: "failed" | "stopped";
}

/** Which chats the sidebar lists. */
export interface ChatFilter {
  /** Only this agent's chats; unset for every agent. */
  provider?: ProviderId;
  /** List projects with no chat open under the ones that have some. */
  idleProjects: boolean;
}

export const DEFAULT_CHAT_FILTER: ChatFilter = { idleProjects: true };

export interface Layout {
  tabs: PersistedTab[];
  activeTabId?: string;
  /** Whether the chats sidebar was hidden. */
  chatsHidden?: boolean;
  /** Projects whose tab group was collapsed. */
  collapsed?: string[];
  /** The side panel that was open, if one was. */
  sidePanel?: "review" | "run" | "checklist" | "document";
  /** Widths the sidebar and the side panel were dragged to; unset for their defaults. */
  sidebarWidth?: number;
  sidePanelWidth?: number;
  /** The side panel's width on its Document tab, which reads PDFs and wants more room; unset for half the window. */
  documentPanelWidth?: number;
  /** Unset for every chat. */
  chatFilter?: ChatFilter;
  /** Projects in the order the user dragged them into; sorting never moves them. */
  projectOrder?: string[];
}

// ---- Klein Computer ------------------------------------------------------------------

/** An installed app as Settings > Computer lists it. */
export interface ComputerApp {
  id: string;
  name: string;
  /** Terminal, file manager or system settings: off until its class is turned on. */
  kind?: AppClass;
  /** Why no setting can let an agent use it. */
  blocked?: string;
}

/** Everything Settings > Computer shows, read when it opens. */
export interface ComputerOverview {
  support: ComputerSupport;
  /** One pacman line for everything missing that pacman can install. */
  installMissing?: string;
  state: ComputerState;
  apps: ComputerApp[];
  /** Persistent agent profiles ("chromium", "foot"...). */
  profiles: string[];
  auditDir: string;
  /** Klein's Hyprland plugin (Linux, experimental). */
  windowPlugin?: { state: "off" | "working" | "on" | "failed"; detail?: string };
  /** The Klein browser extension (Linux). */
  browser?: BrowserOverview;
}

/** Settings > Computer > Browser: the extension's connection and its setup. */
export interface BrowserOverview {
  /** This Klein serves the extension's socket. */
  serving: boolean;
  /** Another Klein serves it (a second Klein running beside this one). */
  busy?: boolean;
  /** Browsers with the extension connected now, the most recent first. */
  connections: BrowserConnection[];
  setup: BrowserSetup;
}

/** What main tells the renderer about Klein Computer, on "klein:computer". */
export type ComputerEvent =
  /** A card for the chat: the agent's tool call waits for it. */
  | { type: "prompt"; prompt: ComputerPrompt }
  /** The card was answered, or its call ended without an answer ("closed"). */
  | { type: "prompt-closed"; chatId: string; id: string; answer: PromptAnswer | "closed" }
  | { type: "state"; state: ComputerState }
  /** `klein --computer-show <chat>`: bring that chat forward. */
  | { type: "show"; chatId: string }
  /** Main changed the computer settings (an "Always allow"). */
  | { type: "settings"; computer: ComputerSettings }
  /** Klein's Hyprland plugin was built, tested and loaded, unloaded, or failed (Linux). */
  | { type: "plugin"; status: { state: "off" | "working" | "on" | "failed"; detail?: string } }
  /** A call finished, for the Computer pane's action log and the live view's ripple and highlight. */
  | { type: "action"; action: ComputerAction }
  /** The chat's agent took its first computer step of this turn (the pane opens, unless turned off). */
  | { type: "first-action"; chatId: string }
  /** The live view of the chat gets no frames (reason), or gets them again (no reason). */
  | { type: "stalled"; chatId: string; reason?: string }
  /** The Omarchy theme's accent changed (undefined: not Omarchy, use Klein's own). */
  | { type: "accent"; color?: string }
  /** A browser with the Klein extension connected or went away. */
  | { type: "browser" };

/** A frame of a chat's agent desktop, on "klein:computer-frame". */
export interface ComputerFrame {
  chatId: string;
  seq: number;
  /** JPEG. */
  image: Uint8Array;
  /** The desktop's size; the pointer and the actions' points are in it. */
  width: number;
  height: number;
  pointer?: { x: number; y: number };
}

/** What the renderer shows of Klein Computer: the live view of `chatId` in the pane, or its thumbnail. */
export interface ComputerWatch {
  chatId: string;
  mode: "live" | "thumbnail";
  /** Device pixels the frame is drawn at. */
  width: number;
}

/** The user's input over a taken-over live view, in desktop pixels. */
export type ComputerInput =
  | { type: "move"; x: number; y: number }
  | { type: "down" | "up"; button: PointerButton }
  | { type: "scroll"; dx: number; dy: number }
  | { type: "key"; key: DomKey };

/** Settings > Computer's Omarchy rows. */
export interface ComputerOmarchy {
  bind:
    | { state: "unavailable"; reason: string }
    | { state: "installed"; file: string; applied?: boolean }
    | { state: "conflict"; file: string; boundTo: string }
    | { state: "available"; file: string; lines: string };
  plugin:
    | { state: "unavailable"; reason: string }
    | { state: "available"; target: string }
    | { state: "installed"; target: string; enabled: boolean; outdated: boolean };
}

/** Everything the renderer needs to paint its first frame. */
export interface Bootstrap {
  /** In-memory tabs handed over by the last window, including pending approvals. */
  warmTabs?: import("../renderer/state.js").Tab[];
  /** Sessions to rebind after an unexpected window loss. */
  liveChats?: string[];
  homeDir: string;
  platform: NodeJS.Platform;
  /** The local desktop build, even when a background process owns the workspace. */
  nightly?: boolean;
  projects: Project[];
  chats: ChatSummary[];
  connections: ConnectionInfo[];
  layout: Layout;
  /** The kept workflow runs the layout's tabs show, by run id. */
  workflowRuns: Record<string, SavedWorkflowRun>;
  mobile: MobileStatus;
  /** An update already downloaded and waiting for a restart, if any. */
  update: UpdateReady | null;
  settings: Settings;
  computer: ComputerState;
  /** Klein Computer cards still waiting for an answer (the renderer reloaded while they were up). */
  computerPrompts: ComputerPrompt[];
  /** Remote control of this computer: on or off, and who is in. */
  remote?: RemoteControlState;
  /** The Omarchy theme's accent, for the agent's cursor in the live view. */
  computerAccent?: string;
  /** The colour themes Settings offers: Klein's, the Omarchy theme's, the user's files. */
  themes: ThemeInfo[];
  /** The pets Settings offers: Klein's folder's, then Codex's. */
  pets: PetInfo[];
  /** Klein Live UI: active runtime appearance customizations, buttons, modals, banners, widgets. */
  liveUi?: LiveUiState;
  /** Klein Checklists: persisted live checklists, keyed by chat id. */
  checklists?: Record<string, ChatChecklist>;
  /** Unsent messages kept from last time, by chat id or a new chat page's `draft-…` id. */
  drafts?: Record<string, SavedDraft>;
  /** Why the workspace isn't being saved, when it isn't. */
  storeError?: string;
  /** The terminal "Open in terminal" uses while none is set, e.g. "ghostty". */
  defaultTerminal?: string;
  /** Projects for folders named on the command line (`klein .`): each opens in a new chat. */
  openProjectIds?: string[];
  /** The editor "Open in editor" uses while none is set, e.g. "nvim". */
  defaultEditor?: string;
  /** The code editors installed on this computer, by command. */
  editors?: string[];
  /** Projects removed and still kept aside, newest last: Reopen Closed Tab can bring them back. */
  removedProjects?: Array<{ project: Project; removedAt: number }>;
  /** What deleting last session's removed projects kept on disk (a worktree with work in it, an unmerged branch). */
  kept?: string[];
}

export interface WarmSessionRequest {
  connectionId: string;
  provider: ProviderId;
  projectId: string;
  mode?: PermissionMode;
  model?: string;
  effort?: ReasoningEffort | null;
}

export interface StartAndPromptRequest {
  start: StartSessionRequest;
  input: PromptInput;
  /** Draft attachments owner id (`draft-<tabId>`) when staged files need adopting. */
  draftId?: string;
  /** Draft checklist id (`draft:<tabId>`) when a pre-chat checklist needs adopting. */
  draftChecklistId?: string;
}

export interface StartAndPromptResult {
  result: StartSessionResult;
  /** Attachments adopted from the draft into the new chat. */
  adopted?: Attachment[];
  /** Present when the session started cleanly but dispatching the initial prompt failed. */
  promptError?: string;
}

export interface StartSessionRequest {
  execution?: import("./machines.js").ExecutionHint;
  connectionId: string;
  provider: ProviderId;
  projectId: string;
  /** Resume a stored chat instead of starting a fresh one. */
  chatId?: string;
  /** Replace this exact idle session with a different provider in the same chat. */
  handoff?: { sessionId: string; hasAttachments: boolean };
  /**
   * How the window takes a saved timeline: "rows", with the long texts cut
   * (timeline-rows.ts), or "read" when it is reading a local chat's history
   * itself. Whole without it, for older windows.
   */
  timeline?: "rows" | "read";
  /** Initial model for a new session; saved with the chat for subsequent resumes. */
  model?: string;
  /** New chats only: run in a fresh git worktree cut from the project's HEAD. */
  worktree?: boolean;
  /** Start in this mode instead of the default, e.g. the one picked on a draft. */
  mode?: PermissionMode;
  /** New chats only: the chat whose agent asked for this one as a subthread (start_thread). */
  startedBy?: string;
  /** New chats only: the chat whose agent started this one as a thread of its own. */
  spawnedFrom?: string;
  /** New chats only: hatching this pet (a folder in Klein's pets folder), which the agent may write to. */
  petStudio?: string;
}

/**
 * What an agent's thread tools ask of the window (main/threads.ts), which
 * owns the tabs: start a new chat, or send to one, as if the user had typed
 * there. Answered with the chat's id, or an error.
 */
export type ThreadRequest =
  | {
      kind: "start";
      execution?: import("./machines.js").ExecutionHint;
      projectId: string;
      provider: ProviderId;
      mode: PermissionMode;
      worktree: boolean;
      /** What the agent gets: the prompt, with who sent it. */
      text: string;
      /** What the conversation shows, and the new chat's title comes from: the prompt alone. */
      shown: string;
      /** Who the conversation says sent it. */
      origin: MessageOrigin;
      /** The chat whose agent asked: a subthread's tab opens under it. */
      startedBy: string;
      /** A top-level thread of its own, not a subthread of the asking chat. */
      independent: boolean;
      /** Its model, when the agent picked one; else the agent's default. */
      model?: string;
      /** Its reasoning effort, when the agent picked one; else the default. */
      effort?: ReasoningEffort;
    }
  | {
      kind: "send";
      chatId: string;
      /** The chat whose agent asked: a chat with no tab opens beside it. */
      from: string;
      /** What the agent gets: the message, with who sent it. */
      text: string;
      /** What the conversation shows. */
      shown: string;
      /** Who the conversation says sent it. */
      origin: MessageOrigin;
      /** While a turn runs, steer it now instead of waiting in the queue. */
      steer?: boolean;
    };

export type ThreadReply = { chatId: string; steered?: boolean; steerError?: string } | { error: string };

/**
 * A thread an agent started that reports back to it (start_thread's
 * report_back, review), as the starting chat's card shows it.
 */
export interface ThreadReport {
  machine?: string;
  /** The started thread's chat. */
  chatId: string;
  /** The chat whose agent started it, which shows the card. */
  parentChatId: string;
  provider: ProviderId;
  model?: string;
  title: string;
  /** What it was asked. */
  task: string;
  status: "running" | "completed" | "failed" | "stopped";
  startedAt: number;
  endedAt?: number;
  /** Its reply, once it has finished. */
  summary?: string;
  /** A review's verdict, once it has one. */
  verdict?: "approve" | "revise";
  /** It is a thread of its own now (the user moved it to the top level): it no longer reports back. */
  independent?: boolean;
}

/** What a stored chat has to show before (or without) a live session. */
export interface ChatHistory {
  transcript: TranscriptMessage[];
  /** The full timeline as last saved, when there is one; otherwise seed from `transcript`. */
  timeline?: unknown[];
  /** The saved row each item of `timeline` is in; its items then have their long texts cut. */
  timelineRows?: number[];
  /** Save count when these rows were read. */
  timelineSaves?: number;
  /** Prompts trimmed off the front of `timeline`; those turns come from `transcript`, as text. */
  timelineOffset?: number;
}

export interface StartSessionResult {
  execution?: { id: string; cwd: string };
  sessionId: string;
  chatId: string;
  connectionId: string;
  projectId: string;
  provider: ProviderId;
  cwd: string;
  title: string;
  transcript: TranscriptMessage[];
  /** The full timeline as last saved, when there is one; otherwise seed from `transcript`. */
  timeline?: unknown[];
  /** As `ChatHistory.timelineRows`. */
  timelineRows?: number[];
  /** Save count when these rows were read. */
  timelineSaves?: number;
  /** There may be a timeline, left out as the request said. */
  timelineRead?: boolean;
  /** Prompts trimmed off the front of `timeline`; those turns come from `transcript`, as text. */
  timelineOffset?: number;
  model?: string;
  /** Whether the provider supports changing model mid-session. */
  modelChangeSupported: boolean;
  modelDiscoverySupported: boolean;
  /** Whether this session's agent accepts file or image attachments. */
  attachmentsSupported: boolean;
  /** Reasoning effort can be set per turn. */
  effortSupported: boolean;
  /** How the agent takes a steered prompt: mid-turn ("native"), or by stopping the turn for it. */
  steering: "native" | "emulated";
  /** A prompt can go into the running turn without any risk of stopping it; an older server can't promise that. */
  joinsTurns: boolean;
  /** Runs on this machine, so git, files and checkpoints are reachable. */
  local: boolean;
  worktree?: WorktreeInfo;
  /** A new worktree's setup: what was copied in, and the command it runs. */
  setup?: WorktreeSetupReport;
  /** A window lost before it could pass on its tabs can rebuild the queue and answer open cards. */
  pendingApprovals?: AgentEvent[];
  queued?: import("../renderer/state.js").QueuedPrompt[];
  /** Picked up mid-turn, including an agent running in the background service. */
  running: boolean;
  /** Reattached to a remote session that couldn't replay what it did while this app was closed. */
  missedOutput?: boolean;
  mode: PermissionMode;
  effort: ReasoningEffort | null;
  fastMode?: boolean;
}

export interface ForkRequest {
  chatId: string;
  /** Keep turns up to and including this one; `null` keeps none. */
  throughTurnId: string | null;
  /** The renderer's timeline, already cut at the fork point. */
  timeline: unknown[];
  /** Restore the working tree to before the first dropped turn. */
  restoreFiles?: { turnId: string };
}

/** A side question's copy of a chat, started. */
export interface SideOpened {
  provider: ProviderId;
  /** Forked from the chat's own session, so it has all its agent has; otherwise handed the conversation as text. */
  native: boolean;
}

/** An event from a side question's copy of a chat. */
export interface SideEnvelope {
  sideId: string;
  event: AgentEvent;
}

export type NotifyKind = "done" | "stopped" | "failed" | "approval" | "question";

export interface NotifyRequest {
  tabId: string;
  title: string;
  body: string;
  /** `critical` stays up until dismissed: the chat is blocked on the user. */
  urgency?: "normal" | "critical";
  /** What happened: picks the island's badge and buttons (shared/island.ts). */
  kind?: NotifyKind;
  /** The approval this asks for; the notification is withdrawn once nothing waits on it. */
  approval?: PendingApproval;
  /** A PNG to show instead of Klein's icon: the chat's pet, acting out what happened. */
  icon?: Uint8Array;
}

/** Where an agent hatches a new pet (see main/pets.ts). */
export interface PetHatch {
  /** The pet's folder in Klein's pets folder, which StartSessionRequest.petStudio names. */
  folder: string;
  /** Where pet.json and the sheet go. */
  path: string;
  /** Scratch space for drafts, frames and previews. */
  workPath: string;
  /** Codex's hatch-pet skill, when it's on this computer outside Codex's skills. */
  skillPath?: string;
}

/** An approval a chat or workflow is waiting on. */
export interface PendingApproval {
  /** The chat's session id, or the workflow's run id: request ids are only unique within one. */
  owner: string;
  requestId: string;
}

export interface AddServerRequest {
  label: string;
  url: string;
  token: string;
  /** SHA-256 of the server certificate (hex), pinned for wss:// servers with self-signed certs. */
  fingerprint?: string;
}

/** An edit to a saved server; a blank or absent token keeps the saved one, an absent fingerprint unpins. */
export interface UpdateServerRequest {
  id: string;
  label: string;
  url: string;
  token?: string;
  fingerprint?: string;
}

/** Everything a phone or another PC/Mac needs to pair with this computer over Tailscale. */
export interface MobilePairing {
  token: string;
  /** SHA-256 of the server's TLS certificate (DER), lowercase hex; absent without TLS. */
  fingerprint?: string;
  /** Tailscale route(s) this server listens on. */
  routes: MobileRoute[];
  /** Compact 10- or 13-character Pair Code for PC & Mac control (`XXXXX-XXXXX`). */
  pairCode?: { code: string; expiresAt: number };
  /** This computer's Tailscale IPv4 address. */
  tailscaleIp?: string;
}

/** One computer discovered on the user's Tailscale tailnet. */
export interface TailscalePeerInfo {
  id: string;
  hostName: string;
  dnsName?: string;
  ip: string;
  os?: string;
  online: boolean;
  /** True when Klein Remote answered on this peer's Tailscale IP. */
  kleinRunning: boolean;
  /** Display name advertised by Klein on that peer, if running. */
  kleinHostName?: string;
  /** True when the peer currently has an active Pair Code ready to type. */
  pairCodeActive?: boolean;
}

/** Snapshot of Tailscale status and peers discovered from this computer. */
export interface TailscaleDiscovery {
  running: boolean;
  cliAvailable: boolean;
  selfIp?: string;
  selfHostName?: string;
  tailnetName?: string;
  peers: TailscalePeerInfo[];
}

/** One address a phone can pair on. */
export interface MobileRoute {
  /** "Local network" or "Tailscale". */
  label: string;
  url: string;
  /**
   * klein://connect deep link, rendered as a QR code:
   * `klein://connect?url=<wss://ip:port/ws>&token=<token>&name=<host>&fp=<hex>`.
   */
  payload: string;
}

/**
 * The fields of a pasted klein://connect link (what `klein serve` encodes in
 * its QR code), or undefined when the text isn't one.
 */
export function parseConnectLink(text: string): { url: string; token: string; name?: string; fingerprint?: string } | undefined {
  const trimmed = text.trim();
  if (!/^klein:\/\/connect\?/i.test(trimmed)) return undefined;
  const params = new URLSearchParams(trimmed.slice(trimmed.indexOf("?") + 1));
  const url = params.get("url");
  const token = params.get("token");
  if (!url || !token) return undefined;
  const name = params.get("name");
  const fingerprint = params.get("fp");
  return { url, token, ...(name ? { name } : {}), ...(fingerprint ? { fingerprint } : {}) };
}

/** What "Install the CLI" did. */
export interface CliInstallResult {
  /** "present": it was there already, as it should be. */
  status: "installed" | "updated" | "present";
  /** Where `klein` is, as the user would write it. */
  path: string;
  /** Terminals find it without anything more. */
  onPath: boolean;
  /** The startup file (or "your user PATH") that now puts its folder on PATH: new terminals find it. */
  pathAddedTo?: string;
  /** Another `klein` that comes first on PATH, and so is the one that runs. */
  shadowedBy?: string;
}

/** Whether the embedded mobile server is listening, and where. */
export interface MobileStatus {
  running: boolean;
  url?: string;
  /** Every address it listens on, best first; `url` is on the first. */
  hosts?: string[];
  /** Left on but not listening (no network yet, say): why, while it keeps trying. */
  waiting?: string;
  /** Phones connected right now. */
  phones?: number;
  /**
   * The saved port paired phones know was taken, so this run listens on
   * another. A phone that connects on it scanned the new code, and makes it
   * the saved port.
   */
  portMoved?: { saved: number; port: number };
  /** ufw drops phones' connections to the port: the command that lets the local network in. */
  firewall?: string;
}

/** A packaged build's update, downloaded and ready to install on restart. */
export interface UpdateReady {
  version: string;
}

/**
 * Where the app's own updates stand. `unsupported` builds update some other
 * way (a system package) or not at all (a development run); `note` says which.
 * `available`: a Linux package, which only checks, is behind the releases.
 */
export interface UpdateStatus {
  state: "idle" | "checking" | "current" | "downloading" | "ready" | "available" | "error" | "unsupported";
  /** When the last check finished, in ms since the epoch. */
  checkedAt?: number;
  /** The newer version, while it downloads, once it is ready, or when it is available. */
  version?: string;
  /** How much of it has downloaded, 0 to 100, once the first part arrives. */
  percent?: number;
  /** Where to get an `available` release. */
  url?: string;
  error?: string;
  /** When Klein tries again after an `error`; absent once it waits for the next scheduled check. */
  retryAt?: number;
  note?: string;
}

/** What Settings shows about the running app. */
export interface AboutInfo {
  version: string;
  electron: string;
  update: UpdateStatus;
}

/**
 * A session whose event stream stopped without the agent ending it: the
 * process died, or its server connection dropped. `reattaching` means main
 * will pick it back up by itself once the server is reachable again.
 */
export interface SessionLost {
  sessionId: string;
  /** Why, when nothing else says; empty when the stream just stopped or its error is in the transcript. */
  reason: string;
  reattaching: boolean;
  /** Its server was removed from Klein; adding it back makes the chat resumable. */
  removed?: boolean;
}

/** An agent that has had nothing to do for a while, which Klein would end to free its memory. */
export interface AgentIdle {
  sessionId: string;
  /** Messages in the chat, to tell on waking whether anything was added meanwhile. */
  messages: number;
  /** The chat has to have been off screen since then. */
  unseenSince: number;
}

/** A lost remote session main picked back up. `running` — its agent is mid-turn. */
/** A lost remote session picked back up, with where its turns stand on the server. */
export interface SessionRestored {
  sessionId: string;
  /** A turn is still running there. */
  running: boolean;
  /** The turn running there, which may be one that was queued when the session detached. */
  activeTurnId?: string;
  /** Prompts the server still holds in its queue. */
  queuedTurnIds: string[];
  /** Those of them a Stop left waiting for the user. */
  heldTurnIds?: string[];
  /** Turns the server finished recently, some perhaps while detached. */
  settledTurnIds: string[];
  /** Prompts the server steered into a running or settled turn while detached. */
  steeredTurnIds?: string[];
}

/** Event envelope pushed from main to renderer. `raw` is stripped before IPC. */
export interface EventEnvelope {
  sessionId: string;
  event: AgentEvent;
  /** Prompt sent by another device, before its turn starts or enters the queue. */
  input?: TranscriptMessage;
}

/** What an agent offers a new chat: its models and the controls it supports. */
export interface ProviderModels {
  models: ModelInfo[];
  modelChangeSupported: boolean;
  effortSupported: boolean;
}

/** A file of the chat's folder as the side panel's viewer shows it. */
export interface PanelFile {
  path: string;
  size: number;
  /** Not text (a NUL byte early on): nothing to show. */
  binary: boolean;
  /** Longer than the viewer reads; `text` is its start. */
  truncated: boolean;
  text: string;
}

/** Every file of the chat's folder, for the side panel's Files tree. */
export interface PanelFileList {
  files: string[];
  truncated: boolean;
}

/** Where a Browser tab's page goes, in the window's CSS pixels. */
export interface PanelBrowserBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type PanelBrowserAction = "navigate" | "back" | "forward" | "reload" | "stop" | "external" | "devtools";

/** A Browser tab's page as it is now. */
export interface PanelBrowserState {
  id: string;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  /** Set when the page failed to load or crashed. */
  error?: string;
}

export interface KleinApi {
  machines: import("./machines.js").MachinesApi;
  agentSetup: import("./agent-setup.js").AgentSetupApi;
  bootstrap(): Promise<Bootstrap>;
  detectProviders(connectionId: string): Promise<ProviderStatus[]>;
  /** An agent's models before any chat with it exists, from a short-lived probe session. */
  probeModels(connectionId: string, provider: ProviderId, projectId: string): Promise<ProviderModels>;

  /** Opens a folder picker; returns the project for the chosen directory. */
  addProject(): Promise<Project | null>;
  /** Registers a folder on a remote connection (picked in the in-app browser) as a project. */
  addRemoteProject(connectionId: string, path: string): Promise<Project>;
  /**
   * The same repository, in a folder of the same name, among the folders
   * `connectionId` offers (added as a project there); null when it has none.
   */
  projectCounterpart(projectId: string, connectionId: string): Promise<Project | null>;
  /** Folders a remote connection offers for new chats (projects.list); empty for this computer. */
  listServerFolders(connectionId: string): Promise<ServerFolder[]>;
  /** A remote connection's subfolders of `path` (default: its home, or its projects). */
  listFolders(connectionId: string, path?: string): Promise<FolderListing>;
  /** Creates `name` inside `parent` on a remote connection; returns the new folder's path. */
  makeFolder(connectionId: string, parent: string, name: string): Promise<string>;
  renameProject(id: string, name: string): Promise<void>;
  recolorProject(id: string, color: ProjectColor): Promise<void>;
  pinProject(id: string, pinned: boolean): Promise<void>;
  /** Saves what the project settings changed; returns the project as it now is. */
  updateProject(id: string, changes: ProjectChanges): Promise<Project>;
  /** Opens a folder picker on this computer; the chosen folder's path, or null. */
  pickFolder(): Promise<string | null>;
  /** Opens an image picker; the chosen image scaled to an icon, as a data URL, or null. */
  pickProjectImage(): Promise<string | null>;
  /**
   * Removes the project and every chat inside it. They are kept aside until
   * Klein quits, for `restoreProject`; the next launch deletes them, and
   * tells `onKept` what stayed on disk.
   */
  deleteProject(id: string): Promise<void>;
  /** A project removed this session back, with its chats; null once it's gone for good. */
  restoreProject(id: string): Promise<Project | null>;
  /**
   * The project's automatic icon, the GitHub avatar of its `origin` owner, as
   * a data URL; with `file`, the image icon kept under that name. Null when
   * there isn't one.
   */
  projectAvatar(id: string, file?: string): Promise<string | null>;
  /** How the project's new worktrees are set up: its own settings, the repository's file, and the result. */
  projectSetup(id: string): Promise<ProjectSetupInfo>;
  /**
   * Set the project's own worktree setup; null goes back to the repository's
   * file (or the default). `allowed` is the file's command to let run (null
   * takes that back); left out, it stays as it was.
   */
  saveProjectSetup(id: string, setup: WorktreeSetup | null, allowed?: string | null): Promise<ProjectSetupInfo>;
  /** Worktrees Klein made that nothing uses any more. */
  listOrphanWorktrees(): Promise<OrphanWorktree[]>;
  /**
   * Remove an orphaned worktree and its branch. Without `force` it refuses
   * one with uncommitted work or unmerged commits, which `force` throws away.
   */
  removeOrphanWorktree(path: string, force: boolean): Promise<void>;
  /**
   * Start a worktree chat's setup command as its project's setup has it now
   * (a repository command just allowed, say), in the Run panel's slot for
   * the worktree. Nothing to run says so with no `command`.
   */
  runWorktreeSetup(chatId: string): Promise<Pick<WorktreeSetupReport, "command" | "runId" | "error">>;

  listChats(): Promise<ChatSummary[]>;
  /** Full-text search over stored transcripts; titles are matched in the renderer. */
  searchChats(query: string): Promise<ChatSearchHit[]>;
  /** What the user typed in the project's chats other than `chatId`, newest first, each text once. */
  earlierPrompts(projectId: string, chatId: string): Promise<EarlierPrompt[]>;
  /** Claude Code and Codex chats saved on this computer that Klein can import. */
  listImportableChats(): Promise<ImportList>;
  /** Import chats as Klein chats that go on in the same agent session. */
  importChats(requests: ImportRequest[]): Promise<ImportResult>;
  renameChat(id: string, title: string): Promise<void>;
  pinChat(id: string, pinned: boolean): Promise<void>;
  /** Archiving stops the chat's agent and closes its tabs; unarchiving only puts it back in the lists. */
  archiveChat(id: string, archived: boolean): Promise<void>;
  /** Makes a subthread a top-level thread of its own: it stops working for the chat that started it. */
  promoteThread(id: string): Promise<void>;
  /** Moves a project-less local chat (and any project-less subthreads under it) into a local project. */
  moveChatToProject(id: string, projectId: string): Promise<MoveChatResult>;
  /** The answer to an agent's thread request (onThreadRequest). */
  threadReply(id: string, reply: ThreadReply): Promise<void>;
  /** Resolves with notes on anything kept on disk (a worktree with work in it, an unmerged branch). */
  deleteChat(id: string): Promise<string[]>;

  addServer(request: AddServerRequest): Promise<ConnectionInfo>;
  /** Exchange a short Tailscale Pair Code (`XXXXX-XXXXX`) for permanent credentials and connect immediately. */
  pairWithCode(code: string, label?: string): Promise<ConnectionInfo>;
  /** Discover online computers on your Tailscale network and probe which ones are running Klein. */
  discoverTailscalePeers(): Promise<TailscaleDiscovery>;
  /** Fetch a remote computer's live projects and sessions, mirroring its own Klein workspace. */
  remoteWorkspace(connectionId: string): Promise<RemoteWorkspaceSnapshot>;
  /** Open (or refresh & open) an existing session hosted on a remote computer. */
  openRemoteSession(connectionId: string, sessionId: string): Promise<LinkedChat>;
  updateServer(request: UpdateServerRequest): Promise<ConnectionInfo>;
  removeServer(id: string): Promise<void>;
  reconnectServer(id: string): Promise<void>;
  /** Read or change the MCP endpoint a server hosts, and its API keys. Remote servers only. */
  mcpHost(connectionId: string, action: McpHostAction): Promise<McpHostResult>;
  /** Starts the embedded Tailscale remote server if needed and returns its QR & Pair Code. */
  connectMobile(): Promise<MobilePairing>;
  /** Generate a fresh short-lived PC/Mac Pair Code without revoking existing devices. */
  refreshMobilePairCode(): Promise<MobilePairing>;
  /** Stops the remote server; it stays off across launches until started again. */
  stopMobile(): Promise<void>;
  /** Mints a new token, disconnecting every paired device. Returns the new pairing. */
  revokeMobileDevices(): Promise<MobilePairing | null>;

  analyticsLink(action: "status" | "create" | "join" | "unlink", code?: string):
    Promise<{ available: boolean; linked: boolean; code?: string }>;
  saveSettings(settings: Settings): Promise<Settings>;
  /** Applies a partial settings update atomically against current settings in main (deep-merges backdrop/pet/computer). */
  patchSettings(
    patch: Omit<Partial<Settings>, "backdrop" | "pet" | "computer"> & {
      backdrop?: Partial<BackdropSetting>;
      pet?: Partial<PetSettings>;
      computer?: Partial<ComputerSettings>;
    },
  ): Promise<Settings>;

  searchWallhaven(request: WallhavenSearch): Promise<WallhavenPage>;
  listBackdrops(): Promise<BackdropEntry[]>;
  /** Opens the folder custom theme files go in. */
  openThemesFolder(): Promise<void>;
  /** Main process picks the destination. No path or message contents cross IPC. */
  exportChatHistory(): Promise<{ count: number; name: string } | null>;
  restoreChatHistory(): Promise<number | null>;
  /** Download a wallhaven image to try as the background, without starring it; returns its id. */
  previewWallhaven(wallpaper: WallhavenWallpaper): Promise<string>;
  /** Star a wallhaven image: keep it in the library. */
  starWallhaven(wallpaper: WallhavenWallpaper): Promise<BackdropEntry>;
  /** Pick an image from disk into the library; null when the dialog is cancelled. */
  importBackdrop(): Promise<BackdropEntry | null>;
  /** Unstar: remove from the library. */
  removeBackdrop(id: string): Promise<void>;
  readBackdrop(id: string): Promise<Uint8Array | null>;
  /** Keep a thumbnail the renderer made for a library image the main process can't decode. */
  saveBackdropThumb(id: string, jpeg: Uint8Array, resolution: string): Promise<BackdropEntry | null>;

  /** The pets as last read (bootstrap and onPets carry them too). */
  listPets(): Promise<PetInfo[]>;
  /** A pet's sprite sheet; null when it's gone or can't be used. */
  readPetSheet(id: string): Promise<Uint8Array | null>;
  /** Pick a pet (its folder, pet.json, a zip, or a sheet) into Klein's folder; its id, or null when cancelled. */
  importPet(): Promise<string | null>;
  /** Move one of Klein's pets to the trash. */
  removePet(id: string): Promise<void>;
  /** Opens Klein's pets folder. */
  openPetsFolder(): Promise<void>;
  /** A folder for an agent to hatch a new pet in, and what it needs to know to do it. */
  preparePetHatch(name: string): Promise<PetHatch>;

  startSession(request: StartSessionRequest): Promise<StartSessionResult>;
  /** Speculatively pre-warm a local or remote provider session while the user types in a draft. */
  warmSession(request: WarmSessionRequest): Promise<boolean>;
  /** Start a new session, adopt any draft checklist/attachments, and dispatch its first prompt in one IPC. */
  startAndPrompt(request: StartAndPromptRequest): Promise<StartAndPromptResult>;
  prepareDictation(): Promise<void>;
  transcribe(samples: Float32Array): Promise<string>;
  setDictationRecording(recording: boolean): void;
  cancelDictation(): void;
  pickAttachments(owner: AttachmentOwner): Promise<Attachment[]>;
  stageAttachment(owner: AttachmentOwner, upload: AttachmentUpload): Promise<Attachment>;
  /** Copy files a file manager put on the clipboard; absolute local paths only. */
  importAttachments(owner: AttachmentOwner, paths: string[]): Promise<Attachment[]>;
  /** Move a new chat's draft files into the chat its first prompt just started. */
  adoptAttachments(draftId: string, sessionId: string, attachments: Attachment[]): Promise<Attachment[]>;
  /** `chatId` is the chat, or the new chat's draft id, the file was staged for. */
  discardAttachment(chatId: string, attachment: Attachment): Promise<void>;
  /** Copies another chat's attachments into this session's chat, staged for its composer. */
  copyAttachments(sessionId: string, attachments: Attachment[]): Promise<Attachment[]>;
  prompt(sessionId: string, input: PromptInput): Promise<void>;
  retry(sessionId: string, turnId: string, effort?: ReasoningEffort | null, fastMode?: boolean): Promise<void>;
  cancelQueued(sessionId: string, turnId: string): Promise<void>;
  /**
   * Keeps a queued prompt (and those behind it) from starting while its words
   * are edited, or lets it go. False when it is no longer queued. Rejects
   * where the server or background service is too old to.
   */
  holdQueued(sessionId: string, turnId: string, held: boolean): Promise<boolean>;
  /** Gives a queued prompt new words at its place, and lets it go. False when it is no longer queued. */
  replaceQueued(sessionId: string, turnId: string, input: PromptInput): Promise<boolean>;
  /**
   * Takes a queued prompt back to edit where it can't be held: its files are staged again for the
   * composer, or `problem` says why they couldn't be. Null when its turn
   * started first.
   */
  editQueued(sessionId: string, turnId: string): Promise<{ attachments: Attachment[]; problem?: string } | null>;
  /**
   * Sends a queued prompt now: into the running turn where the agent can
   * take it mid-turn, otherwise by stopping that turn so this one runs next.
   * With `join` it never stops the turn: the prompt stays queued instead.
   * With nothing running it starts, and the others a Stop left waiting follow.
   * Returns false when the turn was no longer queued (e.g. already started),
   * or stays there.
   */
  steerQueued(sessionId: string, turnId: string, join?: boolean): Promise<boolean>;
  /** The user's Stop. What is queued stays there until they send something. */
  interrupt(sessionId: string): Promise<void>;
  closeSession(sessionId: string): Promise<void>;
  /** Answers onAgentIdle. True once an idle agent whose chat the window let go of has ended; false while it still runs. */
  releaseSession(sessionId: string, agreed: boolean): Promise<boolean>;
  setPermissionMode(sessionId: string, mode: PermissionMode): Promise<void>;
  setModel(sessionId: string, model: string): Promise<void>;
  listModels(sessionId: string): Promise<ModelInfo[]>;
  respondPermission(
    sessionId: string,
    requestId: string,
    response: PermissionResponse,
  ): Promise<void>;

  /** Allow a pending check once, and the same command without asking in this project's chats from now on. */
  allowInProject(sessionId: string, requestId: string): Promise<void>;
  /** Keep an unsent message and its stash; null once there's nothing unsent. */
  saveDraft(key: string, draft: SavedDraft | null): Promise<void>;

  /** Persist a chat's rendered timeline so a restored chat shows its tool calls and diffs. */
  saveTimeline(chatId: string, timeline: unknown[]): Promise<void>;
  /** Persist what changed in a timeline since its rows were read or saved; resolves with the row each sent row is in now. */
  changeTimeline(chatId: string, change: TimelineChange): Promise<number[]>;
  /** The long texts cut from saved timeline items, by the ids those give. */
  timelineBodies(ids: number[]): Promise<Map<number, Body>>;
  /** Boil a reply down with the text model, on this computer. */
  summarizeReply(text: string): Promise<ReplySummary>;
  suggestFollowUp(prompt: string, reply: string): Promise<string | null>;
  /** A stored chat's conversation, read without starting its agent; null when the chat is gone. */
  chatHistory(chatId: string): Promise<ChatHistory | null>;
  /** Branch a chat into a new one that carries the conversation up to a turn. */
  forkChat(request: ForkRequest): Promise<ChatSummary>;
  /** Start a copy of a chat to ask side questions, under the renderer's own id for it. */
  openSide(sideId: string, chatId: string): Promise<SideOpened>;
  /** Ask the side copy a question; its answer comes as events (`onSideEvent`). */
  askSide(sideId: string, text: string): Promise<void>;
  stopSide(sideId: string): Promise<void>;
  closeSide(sideId: string): Promise<void>;
  /** What `restoreCheckpoint` would put back, and what it would overwrite. */
  planRestore(chatId: string, turnId: string): Promise<RestorePlan>;
  /** Put the files the chat changed from `turnId` on back as they were before it started. */
  restoreCheckpoint(chatId: string, turnId: string): Promise<void>;
  /** Files the chat's last restore put back that were edited since; undoing it overwrites them. */
  planUndoRestore(chatId: string): Promise<string[]>;
  /** Undo the chat's last restore, putting those files back as they were before it. */
  undoRestore(chatId: string): Promise<void>;
  notify(request: NotifyRequest): Promise<void>;
  /** Withdraws the approval notifications for anything not in `approvals`. */
  pendingApprovals(approvals: PendingApproval[]): Promise<void>;

  /** Git status for the folder a chat runs in (its worktree, or the project). */
  gitStatus(target: DirTarget): Promise<GitStatus>;
  /** Whether a chat's own copy of the files (its worktree) holds uncommitted work; true when git can't tell. */
  gitUncommitted(target: DirTarget): Promise<boolean>;
  /** The branch the chat works on and its PR; null when that isn't a git repo or isn't reachable. */
  gitBranch(target: DirTarget): Promise<BranchInfo | null>;
  /** Working-tree diff against HEAD, untracked files included. */
  gitDiff(target: DirTarget): Promise<FileDiff[]>;
  gitStage(target: DirTarget, paths: string[], stage: boolean): Promise<void>;
  gitDiscard(target: DirTarget, paths: string[]): Promise<void>;
  gitCommit(target: DirTarget, message: string, all: boolean): Promise<void>;
  /** Pushes the current branch, setting its upstream on first push; returns the branch. */
  gitPush(target: DirTarget): Promise<string>;
  /** Opens a pull request with `gh`, returning its URL. */
  gitCreatePr(target: DirTarget, title: string, body: string): Promise<CreatedPr>;
  /** Merge a chat's or a workflow run's worktree branch into the branch it was cut from. */
  mergeWorktree(target: DirTarget): Promise<string>;
  /** That merge, previewed: the two lanes of commits, and conflicts, without merging. */
  mergePreview(target: DirTarget): Promise<MergePreview>;

  listFiles(target: DirTarget, query: string): Promise<FileMatch[]>;
  /** How a message names folders dropped on it; without a target, the chat has no folder of its own. */
  placeFolders(target: DirTarget | null, folders: File[]): Promise<DroppedFolder[]>;
  /** Every file of the target's folder, for the side panel's Files tree. */
  listAllFiles(target: DirTarget): Promise<PanelFileList>;
  /** A file inside the target's folder, as text for the side panel's viewer. */
  readPanelFile(target: DirTarget, path: string): Promise<PanelFile>;
  /** The side panel's Browser tabs: their pages live in the main process, laid over the panel. */
  panelBrowser: {
    open(id: string, url: string): Promise<PanelBrowserState>;
    place(id: string, bounds: PanelBrowserBounds | null): void;
    act(id: string, action: PanelBrowserAction, url?: string): Promise<PanelBrowserState | null>;
    close(id: string): void;
    onState(listener: (state: PanelBrowserState) => void): () => void;
  };
  listCommands(projectId: string): Promise<CustomCommand[]>;
  openInEditor(target: DirTarget, path?: string): Promise<void>;
  /** A file link in a reply, opened or acted on (see FileLinkAction); a program is never run by it. */
  openFileLink(target: DirTarget, path: string, action?: FileLinkAction): Promise<void>;
  /** An image a tool call read, relative to the chat's folder; null unless it's a PNG, JPEG, GIF or WebP. */
  readToolImage(target: DirTarget, path: string): Promise<ToolImage | null>;
  /**
   * A PDF or local HTML file for the document pane: absolute, `~/`, or relative to the target's
   * folder (null target: absolute only).
   */
  readDocument(target: DirTarget | null, path: string): Promise<DocumentFile | HtmlDocumentFile>;
  /** The documents in the target's folder, relative to it, for the document pane's list. */
  listDocuments(target: DirTarget): Promise<string[]>;
  /** A document picked in the system's open dialog; null when cancelled. */
  pickDocument(): Promise<string | null>;
  /** What a visualization saved (window.klein.setState), by its frame's URL; null when nothing. */
  vizState(key: string): Promise<unknown>;
  setVizState(key: string, state: unknown): Promise<void>;
  openTerminal(target: DirTarget): Promise<void>;
  runCommand(
    target: DirTarget,
    command: string,
    expectedDir?: string,
    liveUiPauseEpoch?: number,
    expectedIdentity?: { dev: number; ino: number },
  ): Promise<string>;
  /** Stops a run: SIGTERM first, SIGKILL after a grace period or on a second call. */
  killRun(runId: string): Promise<void>;
  /** The latest run in the target's folder, if any; it outlives the panel that started it. */
  currentRun(target: DirTarget): Promise<RunState | null>;
  /** Forgets a finished run, so its output doesn't come back. */
  clearRun(runId: string): Promise<void>;
  /** The projects with a Run panel command still running somewhere in them. */
  liveRunProjects(): Promise<string[]>;

  cancelWorkflow(runId: string): Promise<void>;
  /** Answer an approval or question a workflow step is waiting on; false when nothing waits on it any more. */
  respondWorkflow(
    runId: string,
    stepId: string,
    requestId: string,
    response: PermissionResponse,
  ): Promise<boolean>;
  /** Keep a workflow tab's view of its run, so the run reopens as it looked. */
  saveWorkflow(runId: string, state: unknown): Promise<void>;
  /** Every kept run, newest first. */
  listWorkflowRuns(): Promise<WorkflowRunSummary[]>;
  /** A kept run and its last saved view, to reopen in a tab; null once it is gone. */
  openWorkflowRun(runId: string): Promise<SavedWorkflowRun | null>;
  /** Run a failed, stopped or interrupted run again from the step it didn't finish. */
  resumeWorkflow(runId: string): Promise<WorkflowResumed>;
  /** Its tab was closed: stop the run if it is still going, and keep it. */
  closeWorkflow(runId: string): Promise<void>;
  /** Stop a run if it is still going and drop it for good, with its worktree if nothing is left in it. */
  forgetWorkflow(runId: string): Promise<void>;

  /** Klein Computer's dependencies, state, apps and profiles, for Settings > Computer. */
  computerOverview(): Promise<ComputerOverview>;
  /** Answers a computer card. */
  respondComputer(promptId: string, answer: PromptAnswer): Promise<void>;
  /** The kill switch: ends every computer call (of one chat, or all) until resumed; `close` also ends the desktops. */
  stopComputer(chatId?: string, close?: boolean): Promise<void>;
  resumeComputer(chatId?: string): Promise<void>;
  /** Deletes an agent profile (the agent's logins and history in that app). */
  resetComputerProfile(profile: string): Promise<void>;
  openComputerAudit(): Promise<void>;
  /** macOS: shows macOS's prompt for Klein Computer's Accessibility or Screen Recording permission; resolves with whether it is granted. */
  requestComputerPermission(permission: "accessibility" | "screen_recording"): Promise<boolean>;
  /** macOS: opens System Settings at that permission's list. */
  openComputerPrivacy(permission: "accessibility" | "screen_recording"): Promise<void>;
  /** macOS: lets agents act again on an app Klein suspended (`pid`), or on every one. */
  resumeComputerApp(pid?: number): Promise<void>;
  /** What the renderer shows of Klein Computer now (undefined: nothing), and which chat is on screen. */
  watchComputer(watch: ComputerWatch | undefined, activeChatId: string | undefined): void;
  /** The chat's recent actions, for a pane that (re)opens. */
  pairedComputerView(chatId: string, machine: string, viewer: string, action: "begin" | "frame" | "end"):
    Promise<{ state: "active" | "hidden" | "ended" | "denied" | "missing"; image?: string }>;
  endPairedComputer(chatId: string, machine: string): Promise<void>;
  pairedComputerPreview(chatId: string, machine: string): Promise<string | undefined>;
  computerLog(chatId: string): Promise<ComputerAction[]>;
  /** Pause holds the agent's next step; resumeComputer lets it go on. */
  pauseComputer(chatId: string): Promise<void>;
  takeOverComputer(chatId: string): Promise<void>;
  /** Gives the desktop back to the agent (answering its handoff card, if one waits). */
  handBackComputer(chatId: string): Promise<void>;
  /** Input over a taken-over live view. */
  computerInput(chatId: string, input: ComputerInput): void;
  /** While a taken-over live view has focus, Klein's menu shortcuts (⌘W, ⌘T...) go to the agent desktop too. */
  captureComputerKeys(capture: boolean): void;
  /**
   * Moves the agent desktop onto the user's watch workspace (or `workspace`;
   * `here`: the one they are on, when they have not chosen one); resolves with it.
   */
  popOutComputer(chatId: string, workspace?: number, here?: boolean): Promise<number>;
  /** Sets the Klein extension's native-messaging host up for the browsers here (Linux). */
  installComputerBrowser(): Promise<BrowserOverview | undefined>;
  uninstallComputerBrowser(): Promise<BrowserOverview | undefined>;
  /** Opens a browser's extensions page, where the user loads the Klein extension. */
  openBrowserExtensions(browserId: string): Promise<void>;
  /** A card's Show tab: the chat's agent tab, in front in the user's browser. */
  showComputerTab(chatId: string, tab: number): Promise<void>;
  sendBackComputer(chatId: string): Promise<void>;
  computerOmarchy(): Promise<ComputerOmarchy>;
  /** Adds the stop key to the user's Hyprland bindings (only after they confirmed the lines). */
  addComputerStopBind(): Promise<ComputerOmarchy>;
  installComputerPlugin(): Promise<ComputerOmarchy>;

  saveLayout(layout: Layout): Promise<void>;
  /** Winds the app down and restarts into the downloaded update. */
  installUpdate(): Promise<void>;
  /** Puts the `klein` command on the user's PATH; says what it did. */
  installCli(): Promise<CliInstallResult & { message: string }>;
  /** Reloads the page; main first stops what the old page's tabs were running. */
  reload(): Promise<void>;
  restart(): Promise<void>;
  windowReady(): Promise<void>;
  onSnapshot(read: () => import("../renderer/state.js").Tab[]): () => void;
  about(): Promise<AboutInfo>;
  /** Opens an editable GitHub issue in the default browser with the app version and platform. */
  openIssueDraft(): Promise<void>;
  /** Opens an unsent draft in the system mail app. No workspace data is passed. */
  openFeedbackDraft(): Promise<void>;
  /** Every agent's plan limits and this machine's last 30 days of tokens, for the Usage page. */
  fetchUsage(): Promise<ProviderUsage[]>;
  /** The same without reading any logs: only how much of each plan is used. */
  fetchPlans(): Promise<ProviderUsage[]>;
  /** The MCP servers in Settings that don't connect, per agent. */
  mcpStanding(): Promise<McpStanding[]>;
  listProviderAccounts(): Promise<ProviderAccount[]>;
  addProviderAccount(input: AddProviderAccount): Promise<ProviderAccount>;
  updateProviderAccount(id: string, enabled: boolean): Promise<void>;
  removeProviderAccount(id: string): Promise<void>;
  /** Pieces of a fetch in flight, each as it's read: a provider's install state, plan or activity. */
  onUsageUpdate(listener: (update: ProviderUsageUpdate) => void): () => void;
  /** Checks for an update now; resolves with the outcome. */
  checkForUpdates(): Promise<UpdateStatus>;
  /** Quits the app, winding sessions down the same way closing the window does. */
  quit(): Promise<void>;

  onEvent(listener: (envelope: EventEnvelope) => void): () => void;
  onEvents(listener: (envelopes: EventEnvelope[]) => void): () => void;
  onWorkspaceChanged(listener: (workspace: { projects: Project[]; chats: ChatSummary[] }) => void): () => void;
  onSideEvent(listener: (envelope: SideEnvelope) => void): () => void;
  onConnection(listener: (info: ConnectionInfo) => void): () => void;
  /** Live push-sync update of a remote computer's projects or sessions. */
  onRemoteWorkspace(listener: (update: RemoteWorkspaceUpdate) => void): () => void;
  onMobileStatus(listener: (status: MobileStatus) => void): () => void;
  onSessionLost(listener: (lost: SessionLost) => void): () => void;
  /** An agent could end (see AgentIdle): let go of its chat and say so with `releaseSession`, or refuse. */
  onAgentIdle(listener: (idle: AgentIdle) => void): () => void;
  /** A lost remote session was reattached under the same id; it is live again. */
  onSessionRestored(listener: (restored: SessionRestored) => void): () => void;
  /** Menu commands: tab shortcuts live in the app menu so macOS doesn't eat ⌘W. */
  onMenuCommand(listener: (command: MenuCommand) => void): () => void;
  /** A downloaded update is ready; offer a restart. */
  onUpdateReady(listener: (update: UpdateReady) => void): () => void;
  onUpdateStatus(listener: (status: UpdateStatus) => void): () => void;
  /** A theme file was added, changed or removed, or Omarchy switched themes. */
  onThemes(listener: (themes: ThemeInfo[]) => void): () => void;
  /** A pet was added, changed or removed, in Klein's folder or Codex's. */
  onPets(listener: (pets: PetInfo[]) => void): () => void;
  onTurnChanges(listener: (changes: TurnChanges) => void): () => void;
  /** A notification was clicked: bring its tab forward. */
  onFocusTab(listener: (tabId: string) => void): () => void;
  /** The text model named a new chat. */
  onChatTitle(listener: (named: { chatId: string; title: string }) => void): () => void;
  /** Saving the workspace started failing (why), or works again (null). */
  onStoreError(listener: (message: string | null) => void): () => void;
  /** Quitting: save what hasn't been yet; main waits until `flush` settles. */
  onFlush(flush: () => Promise<unknown>): () => void;
  /** Folders passed to a second `klein <folder>…` launch, as projects to open a chat in each. */
  onOpenProjects(listener: (projects: Project[]) => void): () => void;
  /** A klein:// link named this chat: open it in front (its project may be new). */
  onOpenChat(listener: (linked: LinkedChat) => void): () => void;
  /** An agent's thread tools want a chat started or sent to; answer with threadReply. */
  onThreadRequest(listener: (message: { id: string; request: ThreadRequest }) => void): () => void;
  /** A started thread that reports back moved on: its card in the chat that started it follows. */
  onThreadReport(listener: (report: ThreadReport) => void): () => void;
  onRunOutput(listener: (output: RunOutput) => void): () => void;
  /** Klein started a command itself (a worktree's setup): Run panels and indicators look again. */
  onRunStarted(listener: (runId: string) => void): () => void;
  onWorkflowUpdate(listener: (update: WorkflowUpdate) => void): () => void;
  onWorkflowUpdates(listener: (updates: WorkflowUpdate[]) => void): () => void;
  onComputer(listener: (event: ComputerEvent) => void): () => void;
  onComputerFrame(listener: (frame: ComputerFrame) => void): () => void;
  /** A paired phone pinned, archived or deleted a chat: its tab follows. */
  onChatChanged(listener: (change: ChatChange) => void): () => void;
  /** Deleting removed projects' chats kept something on disk: notes on what, as `deleteChat` resolves with. */
  onKept(listener: (notes: string[]) => void): () => void;
  /** Settings changed from outside the Settings UI (e.g. an agent calling klein-ui set_appearance). */
  onSettingsChanged(listener: (settings: Settings) => void): () => void;
  /** Klein Sites: Settings › Sites, the site cards, and the question cards Klein asks in a chat. */
  sites: SitesApi;
  /** Klein Live UI: runtime styles, buttons, modals, banners, widgets, and commands. */
  ui: LiveUiApi;
  /** Klein Checklists: per-chat live checklists across every provider. */
  checklists: ChecklistApi;
  /** Remote control: this computer's setting and visitors, and paired computers' screens. */
  remote: RemoteApi;
}

export const SUPPORT_EMAIL = "hello@yves.computer";

export type MenuCommand =
  | "new-tab"
  | "close-tab"
  | "reopen-tab"
  | "search"
  | "find"
  | "toggle-history"
  | "open-project"
  | "next-tab"
  | "prev-tab"
  | "next-attention"
  | "help"
  | "settings"
  | "review"
  | "run"
  | "checklist"
  | "choose-model"
  | "dictate"
  | "pin-chat"
  | "settle-chat"
  | "toggle-live-ui";

/**
 * Each menu command's accelerator, in Electron's syntax. The menu binds
 * these and every hint the renderer shows is written from them, so a key
 * and its label can't drift apart.
 */
export const SHORTCUTS: Record<MenuCommand, string> = {
  "new-tab": "CmdOrCtrl+T",
  "close-tab": "CmdOrCtrl+W",
  "reopen-tab": "CmdOrCtrl+Shift+T",
  search: "CmdOrCtrl+K",
  find: "CmdOrCtrl+F",
  "toggle-history": "CmdOrCtrl+B",
  "open-project": "CmdOrCtrl+O",
  "next-tab": "Ctrl+Tab",
  "prev-tab": "Ctrl+Shift+Tab",
  // A for approvals; free in the app, and in GTK, where Ctrl+Shift+U types Unicode.
  "next-attention": "CmdOrCtrl+Shift+A",
  help: "F1",
  settings: "CmdOrCtrl+,",
  review: "CmdOrCtrl+Shift+D",
  run: "CmdOrCtrl+J",
  checklist: "CmdOrCtrl+Shift+C",
  "choose-model": "CmdOrCtrl+Shift+M",
  // Not D (Review), E (emoji in older IBus), K (CodeMirror deletes the line) or Space (1Password).
  dictate: "CmdOrCtrl+Shift+H",
  "pin-chat": "CmdOrCtrl+Shift+P",
  "settle-chat": "CmdOrCtrl+Shift+S",
  "toggle-live-ui": "CmdOrCtrl+Shift+L",
};

const MAC_KEYS: Record<string, string> = { Ctrl: "⌃", Alt: "⌥", Shift: "⇧", Cmd: "⌘" };

/**
 * An accelerator as the platform writes it: ⇧⌘D on a Mac, where modifiers
 * are glyphs in a fixed order, and Ctrl+Shift+D everywhere else.
 */
export function formatAccelerator(accelerator: string, platform: string): string {
  const mac = platform === "darwin";
  const parts = accelerator.split(/\+(?!$)/);
  const key = parts.pop() ?? "";
  const held = new Set(
    parts.map((part) =>
      part === "CmdOrCtrl" || part === "CommandOrControl"
        ? mac ? "Cmd" : "Ctrl"
        : part === "Command" || part === "Meta" || part === "Super"
          ? "Cmd"
          : part === "Control"
            ? "Ctrl"
            : part === "Option"
              ? "Alt"
              : part,
    ),
  );
  const modifiers = ["Ctrl", "Alt", "Shift", "Cmd"].filter((name) => held.has(name));
  return mac
    ? `${modifiers.map((name) => MAC_KEYS[name]).join("")}${key}`
    : [...modifiers.map((name) => (name === "Cmd" ? "Super" : name)), key].join("+");
}
