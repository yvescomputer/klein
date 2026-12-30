import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  write,
  writeFileSync,
  fsync,
} from "node:fs";
import { copyFile, link, mkdir, open, readFile, rm } from "node:fs/promises";
import { basename, dirname, join, posix } from "node:path";
import { promisify } from "node:util";
import { safeStorage } from "electron";
import { legacyScratchId } from "./legacy-chat-folders.js";
import { ChatDatabase, chatDatabasePath, oldWorkspacePath, type ChatSave } from "./chat-database.js";
import { isDamaged, NewerDatabase, removeDatabase, setAside } from "./database.js";
import { changeLine, digest, journalHeader, replay, type Pieces } from "./workspace-journal.js";
import type { PermissionMode, ProviderId, ReasoningEffort, ReplyMedia } from "@klein-kit/core";
import { defaultChatMode } from "../shared/chat-modes.js";
import { DEFAULT_SETTINGS, LOCAL_CONNECTION_ID, NO_PROJECT, normalizeAutoPermissionSettings, normalizeModelSelection, normalizeHiddenModels, normalizePinnedModels, PROJECT_COLORS } from "../shared/ipc.js";
import { isChecklistPrompt } from "../shared/checklists.js";
import { isPassage } from "../shared/passages.js";
import { projectFamilies } from "../shared/project-families.js";
import { normalizePresets } from "../shared/presets.js";
import { normalizePetSettings } from "../shared/pets.js";
import { searchSnippet } from "../shared/search-snippet.js";
import { promptTitle } from "../shared/title.js";
import type {
  ChatSearchHit,
  ChatSummary,
  EarlierPrompt,
  Layout,
  PersistedTab,
  Project,
  ProjectColor,
  ProjectIcon,
  RepoIdentity,
  Settings,
  TranscriptMessage,
  WorktreeInfo,
  WorktreeSetup,
} from "../shared/ipc.js";

/** Working-tree snapshots taken around one turn (tree ids pinned under refs/klein/; commit ids from older versions). */
export interface CheckpointRecord {
  turnId: string;
  before: string;
  after?: string;
}

/** Kept per chat; a long session shouldn't grow the workspace file without bound. */
const MAX_CHECKPOINTS = 200;

export interface ChatRecord {
  /** Directory of a synced checkout, independent of the sidebar project. */
  execution?: { id: string; cwd: string };
  id: string;
  projectId: string;
  /** The original chat's folder, shared by forks and subthreads even after it is deleted. */
  scratchId?: string;
  connectionId: string;
  provider: ProviderId;
  nativeSessionId?: string;
  /**
   * A remote chat's session on its server, which outlives this app: the
   * next launch attaches to it rather than starting a second agent.
   */
  hostedSessionId?: string;
  /**
   * The hosted session's event seq when this chat's timeline was last saved:
   * the next launch replays what came after it (output from while the app
   * was closed) instead of losing it.
   */
  hostedLastSeq?: number;
  /**
   * Opened from a klein:// link to a session someone else runs (an MCP
   * client, say): closing the chat lets go of it, never ends it.
   */
  sharedSession?: boolean;
  title: string;
  /** The model the agent last reported running on; shown, not passed back to it. */
  model?: string;
  /**
   * Picked in the chat; it wakes up with them rather than the defaults. The
   * model is only one the user chose: a reported one can be a display name
   * (Cursor's "Claude 4 Sonnet") its CLI won't take back.
   */
  pickedModel?: string;
  mode?: PermissionMode;
  effort?: ReasoningEffort | null;
  fastMode?: boolean;
  createdAt: number;
  updatedAt: number;
  transcript: TranscriptMessage[];
  worktree?: WorktreeInfo;
  /**
   * Without a worktree, the project folder's branch as this chat's last turn
   * left it: chats there share one checkout, so a PR is only theirs when they
   * worked on its branch.
   */
  branch?: string;
  forkedFrom?: string;
  /**
   * A subthread: the chat whose agent started this one to work for it (its
   * start_thread tool). Subthreads may talk to other threads but not start
   * threads themselves.
   */
  startedBy?: string;
  /** A top-level thread an agent started, or a subthread made independent: the chat it came from. */
  spawnedFrom?: string;
  /** Conversation carried into a fresh session, sent ahead of its first prompt. */
  forkContext?: string;
  /** Hatching this pet (a folder in Klein's pets folder): its agent may write there, on every resume. */
  petStudio?: string;
  checkpoints?: CheckpointRecord[];
  /**
   * The last restore, kept until the next turn so it can be undone: how
   * `paths` were before it (`snapshot`) and right after it (`result`), and
   * the turn it went back to before.
   */
  lastRestore?: { snapshot: string; paths: string[]; turnId?: string; result?: string };
  pinned?: boolean;
  /** Put away: out of the list, until it is opened, prompted again, or its agent has something to show. */
  archived?: boolean;
  archivedAt?: number;
}

/** A removed project and the chats that went with it, kept until the next launch deletes them. */
export interface RemovedProject {
  project: Project;
  chats: ChatRecord[];
  removedAt: number;
}

export interface ServerRecord {
  id: string;
  label: string;
  url: string;
  /** base64 of safeStorage-encrypted bytes, or the raw token when unavailable. */
  token: string;
  encrypted: boolean;
  /** Pinned SHA-256 of a wss:// server's certificate, lowercase hex. */
  fingerprint?: string;
  /** Hosted sessions closed while the server was out of reach, to end once it's back. */
  pendingCloses?: string[];
}

export interface WindowBounds {
  width: number;
  height: number;
  x?: number;
  y?: number;
  /** Maximized when last closed; the rest are the bounds to unmaximize to. */
  maximized?: boolean;
}

interface Persisted {
  /**
   * 3: chats are in chats.db, and `chats` in the file only says which
   * worktrees they work in, for another Klein to leave alone. 2: all of them
   * are in the file.
   */
  version: 2 | 3;
  projects: Project[];
  chats: ChatRecord[];
  servers: ServerRecord[];
  /**
   * Servers removed lately, by URL: adding one back reuses its id, so the
   * chats and folders saved against it are its again.
   */
  removedServers?: Array<{ id: string; url: string }>;
  /**
   * Projects removed this session, with their chats: Reopen Closed Tab can
   * still put them back. The next launch deletes them for good.
   */
  removedProjects?: RemovedProject[];
  layout: Layout;
  window?: WindowBounds;
  /** Bearer token the embedded mobile server presents, stable across launches. */
  mobile?: { token: string; encrypted: boolean };
  /** Port the embedded mobile server last bound, so pairings survive restarts. */
  mobilePort?: number;
  /** The mobile server only listens while this is on; the user turns it on and off. */
  mobileEnabled?: boolean;
  /** The owner's devices may control this computer's screen. Not one of `settings`: only the window's own switch writes it. */
  remoteControl?: boolean;
  /** Agents on paired computers may ask to use this one. Kept beside it for the same reason; before, a computer setting. */
  pairedAgents?: boolean;
  /** Self-signed TLS identity for the mobile server; the key is safeStorage-encrypted. */
  mobileTls?: { cert: string; key: string; encrypted: boolean };
  /** Permission modes paired phones may use; omitted means all four. */
  mobilePermissionModes?: PermissionMode[];
  settings?: Partial<Settings> & { defaultModels?: unknown };
}

/**
 * How the workspace file was read at launch. `fresh` — nothing on disk yet;
 * `loaded` — the primary file parsed; `recovered` — the primary was missing or
 * unreadable and `workspace.json.bak` was used; `corrupt` — neither parsed,
 * the damaged file was moved aside and the app started empty.
 */
export type StoreLoadState = "fresh" | "loaded" | "recovered" | "corrupt";

/** Pre-projects shape, migrated on first launch of this version. */
interface LegacyEntry {
  id: string;
  provider: ProviderId;
  cwd: string;
  nativeSessionId?: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  transcript: TranscriptMessage[];
}

/** Enough to undo a few removals; older ones are forgotten. */
const MAX_REMOVED_SERVERS = 20;

const FILE_VERSION = 3;

const EMPTY: Persisted = {
  version: FILE_VERSION,
  projects: [],
  chats: [],
  servers: [],
  layout: { tabs: [] },
};

/** How long a write waits for the saves after it to stop coming. */
const SAVE_QUIET_MS = 250;
/** The longest a save can be put off by a steady stream of others. */
const SAVE_MAX_WAIT_MS = 1_000;
/** A journal past this is folded into workspace.json by the next save. */
const MAX_JOURNAL_BYTES = 1024 * 1024;
/** Transcripts kept in memory once read, besides ones with messages to save. */
const MAX_TRANSCRIPTS = 24;

/** A chat's messages: how many there are and, once something asks for them, which. */
interface Transcript {
  count: number;
  list?: TranscriptMessage[];
  /** Messages from here on aren't in the database yet; `replace` when others are there in their place. */
  unsaved?: { from: number; replace: boolean };
}

const transcripts = new WeakMap<object, Transcript>();

/** How many messages a chat has, without reading them. */
export function messageCount(chat: ChatRecord): number {
  return transcripts.get(chat)?.count ?? chat.transcript.length;
}

/**
 * The workspace in Electron's userData dir. Projects (tab groups), settings,
 * saved servers and the open chats to restore on next launch are in
 * workspace.json; the chats and their transcripts in chats.db. A record's
 * `transcript` is read from there when something first asks for it.
 */
export class WorkspaceStore {
  readonly #file: string;
  readonly #backupFile: string;
  /** What changed since `#file` was written (workspace-journal.ts). */
  readonly #journalFile: string;
  readonly #legacyFile: string;
  readonly #dataDir: string;
  readonly #hasWorker: boolean;
  readonly #scratchRoot: string;
  #chatDb: ChatDatabase | undefined;
  /** Chats in the database. */
  readonly #storedChats = new Set<string>();
  /** Chats whose record has changes the database doesn't. */
  readonly #changedChats = new Set<string>();
  /** Records whose transcript is in memory, the one asked for last at the end. */
  readonly #readChats = new Set<ChatRecord>();
  #chatsRecovered = false;
  /** Something kept in workspace.json changed. */
  #fileDirty = false;
  #data: Persisted;
  /** O(1) lookup indexes kept in sync with #data arrays. */
  #projectsById = new Map<string, Project>();
  #chatsById = new Map<string, ChatRecord>();
  #removedChatsById = new Map<string, ChatRecord>();
  /** Cached sorted/normalized views, invalidated only when underlying data mutates. */
  #projectsCache: Project[] | undefined;
  #chatsCache: ChatSummary[] | undefined;
  #settingsCache: Settings | undefined;
  /** Monotonic revision bumped whenever projects or chat summaries change (for IPC dedupe). */
  #workspaceRevision = 1;
  /** What is on disk, journal included; undefined when that isn't certain, so the next save writes it all. */
  #saved: Pieces | undefined;
  /** The workspace.json this process wrote, to notice if anything else touches it. */
  #baseStamp: string | undefined;
  #oldJournalStamp: string | undefined;
  #journal: Journal | undefined;
  /** The journal on disk adds to the current workspace.json; true at launch for one an earlier run left. */
  #journalInUse = true;
  /** Saves that must still write the whole file, so something deleted leaves the backup too. */
  #fullWrites = 0;
  #clearBackup = false;
  #cliDefaults: string | undefined;

  #saveTimer: ReturnType<typeof setTimeout> | undefined;
  /** When the pending write must happen by, however busy things stay. */
  #saveDue: number | undefined;
  /** Bumped on every write attempt so a stale background write can't overwrite a newer flush. */
  #writeGen = 0;
  /** True when mutations happened while an async write was already in flight. */
  #dirty = false;
  /** Currently running background save, serialized so disk writes never overlap. */
  #asyncWrite: Promise<void> | undefined;
  #loadState: StoreLoadState = "fresh";
  /** Where a corrupt workspace file was moved, when that happened this launch. */
  #corruptPath: string | undefined;
  /** Never write over an unreadable or newer workspace. */
  #writable = true;
  /** Why the last write failed, until one succeeds again. */
  #writeError: string | undefined;
  /** Told when saving starts failing (with why), and again (with undefined) once it works. */
  onWriteError: ((message: string | undefined) => void) | undefined;
  /** Chats an older Klein went on with after this profile was already converted. */
  readonly continuedElsewhere: string[] = [];
  /** Told once chats are gone from the database, for the copies of it to follow. */
  onChatsDeleted: (() => void) | undefined;
  /** Told when the database's log has grown long enough to fold in. */
  onLongLog: (() => void) | undefined;

  constructor(userDataDir: string, dataDir = userDataDir, { worker = false }: { worker?: boolean } = {}) {
    this.#dataDir = userDataDir;
    this.#hasWorker = worker;
    this.#scratchRoot = join(dataDir, "chats");
    this.#file = join(userDataDir, "workspace.json");
    this.#backupFile = `${this.#file}.bak`;
    this.#journalFile = join(userDataDir, "workspace.journal");
    this.#legacyFile = join(userDataDir, "sessions.json");
    this.#data = this.#load();
    // From here on only the owner's choice counts, not what a later settings patch says.
    const computer = this.#data.settings?.computer;
    this.#data.pairedAgents ??= computer?.enabled === true && computer.allowPaired === true;
    this.#openChats();
    let migrated = this.#adoptLegacyFolders();
    const settings = this.#data.settings;
    if (settings && typeof settings === "object" && "defaultModels" in settings) {
      if (settings.defaultModel === undefined) settings.defaultModel = this.#legacyDefault(settings.defaultModels);
      delete settings.defaultModels;
      migrated = true;
    }
    // Older strip profiles could have a dormant hidden-sidebar flag. Only
    // reset it on migration. Preserve a sidebar user's intentional choice.
    if (settings && typeof settings === "object" && "tabLayout" in settings) {
      if (settings.tabLayout === "tabs") this.#data.layout.chatsHidden = false;
      delete settings.tabLayout;
    }
    this.#rebuildIndexes();
    this.#encryptSecrets();
    if (migrated) this.save();
  }

  /** Take over chats made while a pre-projectless Linux service was finishing active turns. */
  #adoptLegacyFolders(): boolean {
    const folders = new Map<string, string>();
    for (const project of this.#data.projects) {
      const id = legacyScratchId(this.#scratchRoot, project);
      if (id) folders.set(project.id, id);
    }
    if (!folders.size) return false;
    this.#data.projects = this.#data.projects.filter((project) => !folders.has(project.id));
    for (const chat of this.#data.chats) {
      const id = folders.get(chat.projectId);
      if (!id) continue;
      chat.scratchId = id;
      chat.projectId = NO_PROJECT;
      this.#changedChats.add(chat.id);
    }
    for (const tab of this.#data.layout.tabs) {
      if (folders.has(tab.projectId)) tab.projectId = NO_PROJECT;
    }
    return true;
  }

  /** Monotonic revision bumped when projects or chat summaries change. */
  get workspaceRevision(): number {
    return this.#workspaceRevision;
  }

  #rebuildIndexes(): void {
    this.#projectsById.clear();
    for (const project of this.#data.projects) this.#projectsById.set(project.id, project);
    this.#chatsById.clear();
    for (const chat of this.#data.chats) this.#chatsById.set(chat.id, chat);
    this.#removedChatsById.clear();
    for (const entry of this.#data.removedProjects ?? []) {
      for (const chat of entry.chats) this.#removedChatsById.set(chat.id, chat);
    }
    this.#projectsCache = undefined;
    this.#chatsCache = undefined;
    this.#settingsCache = undefined;
  }

  #invalidateProjects(): void {
    this.#projectsCache = undefined;
    this.#workspaceRevision += 1;
  }

  #invalidateChats(): void {
    this.#chatsCache = undefined;
    this.#workspaceRevision += 1;
  }

  /**
   * Tokens and keys saved while no keyring was available (Hyprland, before
   * Klein asked for the Secret Service) move into one once there is. Written
   * twice, so the backup doesn't keep them in plaintext either.
   */
  #encryptSecrets(): void {
    // Asking for the keyring can block startup on an unlock prompt, so only
    // when there is something to move into it.
    const pending =
      this.#data.servers.some((server) => !server.encrypted)
      || (this.#data.mobile !== undefined && !this.#data.mobile.encrypted)
      || (this.#data.mobileTls !== undefined && !this.#data.mobileTls.encrypted);
    if (!pending || !encryptionAvailable()) return;
    let changed = false;
    for (const server of this.#data.servers) {
      if (server.encrypted) continue;
      Object.assign(server, encodeToken(server.token));
      changed = true;
    }
    const mobile = this.#data.mobile;
    if (mobile !== undefined && !mobile.encrypted) {
      this.#data.mobile = encodeToken(mobile.token);
      changed = true;
    }
    const tls = this.#data.mobileTls;
    if (tls !== undefined && !tls.encrypted) {
      const encoded = encodeToken(tls.key);
      this.#data.mobileTls = { cert: tls.cert, key: encoded.token, encrypted: encoded.encrypted };
      changed = true;
    }
    if (!changed) return;
    this.flush();
    this.flush();
  }

  get loadState(): StoreLoadState {
    return this.#loadState;
  }

  get corruptPath(): string | undefined {
    return this.#corruptPath;
  }

  /** The chats came from their daily copy. */
  get chatsRecovered(): boolean {
    return this.#chatsRecovered;
  }

  /** False when this session saves nothing, to keep a damaged file it couldn't move aside. */
  get writable(): boolean {
    return this.#writable;
  }

  /** Why changes aren't reaching the disk, while they aren't. */
  get writeError(): string | undefined {
    return this.#writeError;
  }

  #readOnly(path: string, reason: string): Persisted {
    this.#loadState = "corrupt";
    this.#corruptPath = path;
    this.#writable = false;
    this.#writeError = reason;
    return structuredClone(EMPTY);
  }

  /**
   * Primary file, then its backup. A missing primary with a backup present is
   * the crash window inside flush(); an unparseable one is never replaced by
   * an empty workspace without first being moved aside for recovery.
   */
  #load(): Persisted {
    // Before reading: an older Klein might save again while a large file parses.
    try {
      this.#baseStamp = stamp(this.#file);
      this.#oldJournalStamp = stamp(this.#journalFile);
    } catch {
      return this.#readOnly(this.#file, "the workspace file couldn't be read");
    }
    const primary = readWorkspace(this.#file, this.#journalFile);
    if (primary.ok) {
      this.#loadState = "loaded";
      return primary.data;
    }
    if (primary.protected) return this.#readOnly(this.#file, primary.protected);
    const backup = readWorkspace(this.#backupFile, this.#journalFile);
    if (backup.ok) {
      if (!primary.missing) this.#setAside(this.#file);
      this.#loadState = "recovered";
      return backup.data;
    }
    if (backup.protected) return this.#readOnly(this.#backupFile, backup.protected);
    if (primary.missing && backup.missing) return this.#migrateLegacy();
    if (!primary.missing) this.#setAside(this.#file);
    if (!backup.missing) this.#setAside(this.#backupFile);
    this.#loadState = "corrupt";
    return structuredClone(EMPTY);
  }

  /** The chats from their database, and into it when workspace.json still had them. */
  #openChats(): void {
    if (!this.#writable) return;
    const path = chatDatabasePath(this.#dataDir);
    let stored: ReturnType<ChatDatabase["load"]> | undefined;
    // Without the file either, a copy still says that there were chats.
    const missed = (this.#data.version === FILE_VERSION && this.#loadState === "loaded") || existsSync(`${path}.bak`);
    try {
      // SQLite opens a truncated file as a brand new database.
      const file = statSync(path, { throwIfNoEntry: false });
      if (missed && (file === undefined || (file.isFile() && file.size === 0))) {
        if (file !== undefined) this.#corruptPath = setAside(path);
        this.#useCopy(path);
      }
      stored = this.#openDatabase(path);
    } catch (error) {
      if (!isDamaged(error)) {
        this.#data = this.#readOnly(path, error instanceof NewerDatabase ? "the saved chats need a newer version of Klein" : "the saved chats couldn't be opened");
        return;
      }
      try {
        this.#corruptPath = setAside(path);
        this.#useCopy(path);
        stored = this.#openDatabase(path);
      } catch {
        this.#data = this.#readOnly(path, "the saved chats are damaged");
        return;
      }
    }
    this.#importChats(stored);
  }

  #openDatabase(path: string): ReturnType<ChatDatabase["load"]> {
    const database = new ChatDatabase(path, this.#hasWorker);
    try {
      const stored = database.load();
      database.db.onLongLog = () => this.onLongLog?.();
      this.#chatDb = database;
      return stored;
    } catch (error) {
      database.close();
      throw error;
    }
  }

  /** The chats' database is missing or was set aside: take its last copy, when there is one. */
  #useCopy(path: string): void {
    removeDatabase(path);
    this.#loadState = "corrupt";
    const copy = statSync(`${path}.bak`, { throwIfNoEntry: false });
    if (!copy) return;
    if (!copy.isFile() || !copy.size) throw new Error("The saved chats' copy can't be read.");
    copyFileSync(`${path}.bak`, path, constants.COPYFILE_EXCL);
    this.#chatsRecovered = true;
    this.#loadState = "recovered";
  }

  /**
   * Puts the database's chats in the workspace. Ones that came with an older
   * workspace.json go into the database, unless it has a newer version of
   * them: that file can be one an older Klein was started with again.
   */
  #importChats(stored: ReturnType<ChatDatabase["load"]>): void {
    const { removedProjects = [] } = this.#data;
    if (this.#data.version !== FILE_VERSION || this.#data.chats.length > 0) {
      // The database may have committed a deletion before the file was replaced.
      const keep = (chat: ChatRecord) => !this.#chatDb!.deleted(chat.id);
      this.#data.chats = this.#data.chats.filter(keep);
      for (const entry of removedProjects) entry.chats = entry.chats.filter(keep);
      this.#data.layout.tabs = this.#data.layout.tabs.filter((tab) => tab.chatId === undefined || !this.#chatDb!.deleted(tab.chatId));
      this.#keepOldWorkspace();
      this.save();
    }
    const inFile = this.#data.chats;
    const aside = new Map<string, RemovedProject>();
    const old = new Map<string, ChatRecord>(inFile.map((chat) => [chat.id, chat]));
    for (const entry of removedProjects) {
      for (const chat of entry.chats) old.set(chat.id, chat);
      for (const id of (entry as { chatIds?: string[] }).chatIds ?? []) aside.set(id, entry);
      delete (entry as { chatIds?: string[] }).chatIds;
    }

    const kept: ChatRecord[] = [];
    for (const { record, messages } of stored) {
      const chat = record as unknown as ChatRecord;
      if (!validRecord(chat)) continue;
      this.#storedChats.add(chat.id);
      const other = old.get(chat.id);
      if (other !== undefined && other.updatedAt > chat.updatedAt) {
        this.continuedElsewhere.push(chat.id);
        continue;
      }
      this.#attach(chat, { count: messages });
      if (other !== undefined) {
        for (const list of [inFile, ...removedProjects.map((entry) => entry.chats)]) {
          const at = list.indexOf(other);
          if (at >= 0) list[at] = chat;
        }
        old.delete(chat.id);
      } else {
        // The file and the database can be a save apart after a move.
        const removed = aside.get(chat.id);
        if (removed?.project.id === chat.projectId) removed.chats.push(chat);
        else kept.push(chat);
      }
    }
    for (const chat of old.values()) {
      // Its old copies need cleaning up even if deleted before the first save.
      this.#storedChats.add(chat.id);
      const list = chat.transcript;
      this.#attach(chat, { count: list.length, list, unsaved: { from: 0, replace: true } });
      this.#changedChats.add(chat.id);
    }
    this.#data.chats = [...inFile, ...kept];
    // Their project was lost with workspace.json, or made since the one an older
    // Klein went on with. They can still be read, and moved into another.
    const projects = new Set(this.#data.projects.map((project) => project.id));
    for (const chat of this.#data.chats) {
      if (chat.projectId === NO_PROJECT || projects.has(chat.projectId)) continue;
      chat.projectId = NO_PROJECT;
      this.#changedChats.add(chat.id);
    }
    if (this.#changedChats.size > 0) this.save();
  }

  /** What the older Klein saved stays beside the database, to go back to it with. Not the secrets: those have one home. */
  #keepOldWorkspace(): void {
    const { servers: _servers, removedServers: _removed, mobile: _mobile, mobileTls: _tls, ...rest } = this.#data;
    try {
      const temp = `${oldWorkspacePath(this.#dataDir)}.tmp`;
      writeFileSync(temp, JSON.stringify({ ...rest, version: 2, servers: [] }), { mode: 0o600 });
      renameSync(temp, oldWorkspacePath(this.#dataDir));
    } catch (error) {
      console.warn("klein: the previous workspace couldn't be kept.", error);
    }
  }

  /** Give a record its `transcript`: not one of its own fields, so copying or encoding a record doesn't read it. */
  #attach(chat: ChatRecord, transcript: Transcript): ChatRecord {
    transcripts.set(chat, transcript);
    Object.defineProperty(chat, "transcript", {
      configurable: true,
      enumerable: false,
      get: () => this.#transcript(chat),
      set: (list: TranscriptMessage[]) => {
        transcripts.set(chat, { count: list.length, list, unsaved: { from: 0, replace: true } });
        this.#changedChats.add(chat.id);
      },
    });
    return chat;
  }

  #transcript(chat: ChatRecord): TranscriptMessage[] {
    const transcript = transcripts.get(chat)!;
    if (transcript.list === undefined) {
      transcript.list = this.#chatDb!.transcript(chat.id);
      transcript.count = transcript.list.length;
    }
    if (transcript.unsaved === undefined) this.#keepTranscript(chat);
    return transcript.list;
  }

  /** This saved transcript was used just now; the one not used for longest goes when there are too many. */
  #keepTranscript(chat: ChatRecord): void {
    this.#readChats.delete(chat);
    this.#readChats.add(chat);
    if (this.#readChats.size <= MAX_TRANSCRIPTS) return;
    const [oldest] = this.#readChats;
    this.#readChats.delete(oldest!);
    const held = transcripts.get(oldest!)!;
    // One changed since is kept again once that is saved.
    if (held.unsaved === undefined) delete held.list;
  }

  /** Move a damaged file to `<name>.corrupt-<timestamp>` so nothing overwrites it. */
  #setAside(path: string): void {
    let stamp = Date.now();
    while (existsSync(`${path}.corrupt-${stamp}`)) ++stamp;
    const target = `${path}.corrupt-${stamp}`;
    try {
      renameSync(path, target);
      this.#corruptPath ??= target;
    } catch {
      // Couldn't move it (permissions, transient I/O): leave it untouched and
      // run read-only rather than risk writing over the only copy.
      this.#writable = false;
      this.#writeError = "the damaged file couldn't be moved aside";
      this.#corruptPath = path;
    }
  }

  /** Fold the flat pre-projects history into one project per distinct cwd. */
  #migrateLegacy(): Persisted {
    let text: string;
    try {
      text = readFileSync(this.#legacyFile, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return structuredClone(EMPTY);
      return this.#readOnly(this.#legacyFile, "the previous chat history couldn't be read");
    }
    let entries: LegacyEntry[];
    try {
      entries = JSON.parse(text) as LegacyEntry[];
      if (!Array.isArray(entries) || !entries.every((entry) => validHistory(entry) && typeof entry.cwd === "string")) {
        throw new Error("Invalid legacy history");
      }
      separateIds(entries);
    } catch {
      this.#setAside(this.#legacyFile);
      this.#loadState = "corrupt";
      return structuredClone(EMPTY);
    }
    const migrated: Persisted = structuredClone(EMPTY);
    const byPath = new Map<string, Project>();
    for (const entry of entries) {
      let project = byPath.get(entry.cwd);
      if (!project) {
        project = makeProject(entry.cwd, byPath.size);
        project.createdAt = entry.createdAt;
        project.lastOpenedAt = entry.updatedAt;
        byPath.set(entry.cwd, project);
        migrated.projects.push(project);
      }
      project.lastOpenedAt = Math.max(project.lastOpenedAt, entry.updatedAt);
      migrated.chats.push({
        id: entry.id,
        projectId: project.id,
        connectionId: "local",
        provider: entry.provider,
        ...(entry.nativeSessionId !== undefined
          ? { nativeSessionId: entry.nativeSessionId }
          : {}),
        title: entry.title,
        createdAt: entry.createdAt,
        updatedAt: entry.updatedAt,
        transcript: entry.transcript,
      });
    }
    return migrated;
  }

  // ---- projects -------------------------------------------------------------

  projects(): Project[] {
    if (this.#projectsCache === undefined) {
      this.#projectsCache = [...this.#data.projects].sort(
        (a, b) => Number(b.pinned === true) - Number(a.pinned === true) || b.lastOpenedAt - a.lastOpenedAt,
      );
    }
    return this.#projectsCache.slice();
  }

  project(id: string): Project | undefined {
    return this.#projectsById.get(id);
  }

  /** Session-only folder descriptor. Never indexed, saved as a project, or offered in folder pickers. */
  scratchProject(id: string): Project & { scratchId: string } {
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error("Invalid chat folder id.");
    return {
      id: NO_PROJECT, scratchId: id, path: join(this.#scratchRoot, id),
      name: "No project", color: "slate", createdAt: 0, lastOpenedAt: 0,
    };
  }

  chatProject(chat: ChatRecord): Project | undefined {
    if (chat.execution) {
      const project = this.project(chat.projectId);
      if (!project) return undefined;
      const { connectionId, additionalFolders, ...base } = project;
      return { ...base, path: chat.execution.cwd, ...(chat.connectionId !== LOCAL_CONNECTION_ID && { connectionId: chat.connectionId }) };
    }
    if (chat.projectId !== NO_PROJECT) return this.project(chat.projectId);
    return chat.connectionId === LOCAL_CONNECTION_ID ? this.scratchProject(chat.scratchId ?? chat.id) : undefined;
  }

  scratchInUse(id: string): boolean {
    return this.#data.chats.some((chat) => chat.projectId === NO_PROJECT && (chat.scratchId ?? chat.id) === id)
      || this.#data.projects.some((project) => project.connectionId === undefined && project.path === join(this.#scratchRoot, id));
  }

  /** The project for a folder, created on first use; `connectionId` places it on a remote machine. */
  ensureProject(path: string, connectionId?: string): Project {
    const existing = this.#data.projects.find(
      (project) => project.path === path && project.connectionId === connectionId,
    );
    if (existing) {
      existing.lastOpenedAt = Date.now();
      this.#invalidateProjects();
      this.save();
      return existing;
    }
    const created = makeProject(path, this.#data.projects.length, connectionId);
    this.#data.projects.push(created);
    this.#projectsById.set(created.id, created);
    this.#invalidateProjects();
    this.save();
    return created;
  }

  touchProject(id: string): void {
    const project = this.project(id);
    if (!project) return;
    const now = Date.now();
    if (project.lastOpenedAt === now) return;
    project.lastOpenedAt = now;
    this.#invalidateProjects();
    this.save();
  }

  renameProject(id: string, name: string): void {
    const project = this.project(id);
    if (!project) return;
    const next = name.trim() || basename(project.path) || project.path;
    if (project.name === next) return;
    project.name = next;
    this.#invalidateProjects();
    this.save();
  }

  recolorProject(id: string, color: ProjectColor): void {
    const project = this.project(id);
    if (!project || project.color === color) return;
    project.color = color;
    this.#invalidateProjects();
    this.save();
  }

  pinProject(id: string, pinned: boolean): void {
    const project = this.project(id);
    if (!project || (project.pinned === true) === pinned) return;
    if (pinned) project.pinned = true;
    else delete project.pinned;
    this.#invalidateProjects();
    this.save();
  }

  /**
   * Takes the project out of the workspace with its chats and any tabs
   * pointing at them, but keeps them aside until `takeRemovedProjects` (the
   * next launch), so `restoreProject` can still put them back.
   */
  removeProject(id: string): ChatRecord[] {
    const project = this.project(id);
    if (!project) return [];
    const chats = this.#data.chats.filter((chat) => chat.projectId === id);
    const kept = (this.#data.removedProjects ?? []).filter((entry) => entry.project.id !== id);
    this.#data.removedProjects = [...kept, { project, chats, removedAt: Date.now() }];
    for (const chat of chats) this.#removedChatsById.set(chat.id, chat);
    this.deleteProject(id);
    return chats;
  }

  /**
   * A removed project back in the workspace, with its chats. If its folder
   * was added again meanwhile, the chats join that project instead. Undefined
   * when it is gone for good.
   */
  restoreProject(id: string): Project | undefined {
    const all = this.#data.removedProjects ?? [];
    const removed = all.find((entry) => entry.project.id === id);
    if (!removed) return undefined;
    this.#data.removedProjects = all.filter((entry) => entry !== removed);
    for (const chat of removed.chats) this.#removedChatsById.delete(chat.id);
    const again = this.#data.projects.find(
      (project) => project.path === removed.project.path && project.connectionId === removed.project.connectionId,
    );
    const project = again ?? { ...removed.project, lastOpenedAt: Date.now() };
    if (again === undefined) {
      this.#data.projects.push(project);
      this.#projectsById.set(project.id, project);
    }
    for (const chat of removed.chats) {
      if (!this.#chatsById.has(chat.id)) {
        chat.projectId = project.id;
        this.#data.chats.push(chat);
        this.#chatsById.set(chat.id, chat);
        this.#changedChats.add(chat.id);
      }
    }
    this.#invalidateProjects();
    this.#invalidateChats();
    this.save();
    return project;
  }

  /**
   * Set how the project's new worktrees are set up; null goes back to the
   * repository's file or the default. `allowed` is the file's command that
   * may run (null takes it back); undefined leaves it.
   */
  setProjectSetup(id: string, setup: WorktreeSetup | null, allowed?: string | null): Project | undefined {
    const project = this.project(id);
    if (!project) return undefined;
    if (setup === null) delete project.worktreeSetup;
    else project.worktreeSetup = setup;
    if (allowed === null) delete project.worktreeSetupAllowed;
    else if (allowed !== undefined) project.worktreeSetupAllowed = allowed;
    this.#invalidateProjects();
    this.save();
    return project;
  }

  /**
   * Set a project's name, color, icon or additional folders (main has
   * checked them); null takes its own icon back, and an empty list its
   * folders. An empty name goes back to the folder's.
   */
  updateProject(
    id: string,
    changes: { name?: string; color?: ProjectColor; icon?: ProjectIcon | null; additionalFolders?: string[]; pet?: string | null; allowedCommands?: string[] },
  ): Project | undefined {
    const project = this.project(id);
    if (!project) return undefined;
    if (changes.name !== undefined) {
      project.name = changes.name.trim() || basename(project.path) || project.path;
    }
    if (changes.color !== undefined) project.color = changes.color;
    if (changes.icon === null) delete project.icon;
    else if (changes.icon !== undefined) project.icon = changes.icon;
    if (changes.pet === null) delete project.pet;
    else if (changes.pet !== undefined) project.pet = changes.pet;
    if (changes.allowedCommands !== undefined) {
      if (changes.allowedCommands.length === 0) delete project.allowedCommands;
      else project.allowedCommands = [...changes.allowedCommands];
    }
    if (changes.additionalFolders !== undefined) {
      if (changes.additionalFolders.length === 0) delete project.additionalFolders;
      else project.additionalFolders = changes.additionalFolders;
    }
    this.#invalidateProjects();
    this.save();
    return project;
  }

  /**
   * Record the repositories the projects' folders are in (null: not one);
   * projects left out keep what they had. True when anything changed.
   */
  setProjectRepos(repos: ReadonlyMap<string, RepoIdentity | null>): boolean {
    let changed = false;
    for (const [id, repo] of repos) {
      const project = this.project(id);
      if (!project || sameRepoIdentity(project.repo ?? null, repo)) continue;
      if (repo === null) delete project.repo;
      else project.repo = repo;
      changed = true;
    }
    if (changed) {
      this.#invalidateProjects();
      this.save();
    }
    return changed;
  }

  /** The image files projects use as icons, removed projects still kept aside included. */
  projectImageFiles(): Set<string> {
    const all = [...this.#data.projects, ...(this.#data.removedProjects ?? []).map((entry) => entry.project)];
    return new Set(all.flatMap((project) => (project.icon?.kind === "image" ? [project.icon.file] : [])));
  }

  /** Projects removed and still kept aside, newest last, with when each went. */
  removedProjects(): Array<{ project: Project; removedAt: number }> {
    return (this.#data.removedProjects ?? []).map(({ project, removedAt }) => ({ project, removedAt }));
  }

  /**
   * Removed projects still kept aside, now let go of: their chats' files are
   * the caller's to delete. Only from a workspace read back intact: a backup
   * can be a save behind, and still list a project restored since.
   */
  takeRemovedProjects(): RemovedProject[] {
    if (this.#loadState !== "loaded") return [];
    const removed = this.#data.removedProjects ?? [];
    if (removed.length === 0) return [];
    delete this.#data.removedProjects;
    this.#removedChatsById.clear();
    this.save();
    return removed;
  }

  /** Drops the project, its chats, and any tabs pointing at them. */
  deleteProject(id: string): void {
    if (id === NO_PROJECT) return;
    const removedChats = new Set<string>();
    const keptChats: ChatRecord[] = [];
    for (const chat of this.#data.chats) {
      if (chat.projectId === id) {
        removedChats.add(chat.id);
        this.#chatsById.delete(chat.id);
      } else {
        keptChats.push(chat);
      }
    }
    this.#projectsById.delete(id);
    this.#data.projects = this.#data.projects.filter((project) => project.id !== id);
    this.#data.chats = keptChats;
    this.#data.layout.tabs = this.#data.layout.tabs.filter((tab) => tab.projectId !== id);
    if (this.#data.layout.collapsed !== undefined) {
      this.#data.layout.collapsed = this.#data.layout.collapsed.filter((projectId) => projectId !== id);
    }
    if (this.#data.layout.projectOrder !== undefined) {
      this.#data.layout.projectOrder = this.#data.layout.projectOrder.filter((projectId) => projectId !== id);
    }
    this.#invalidateProjects();
    if (removedChats.size > 0) this.#invalidateChats();
    this.save();
  }

  // ---- chats ----------------------------------------------------------------

  /** Stored chats, pinned then newest first; one nothing was ever said in isn't one to go back to. */
  chats(): ChatSummary[] {
    if (this.#chatsCache === undefined) {
      const nonEmpty: ChatRecord[] = [];
      for (const chat of this.#data.chats) {
        if (!isEmptyChat(chat)) nonEmpty.push(chat);
      }
      nonEmpty.sort((a, b) => Number(b.pinned === true) - Number(a.pinned === true) || b.updatedAt - a.updatedAt);
      this.#chatsCache = nonEmpty.map(summarize);
    }
    return this.#chatsCache.slice();
  }

  /** Non-empty chat records, pinned then newest first (avoids summarizing + re-looking up by id). */
  activeChats(): ChatRecord[] {
    const nonEmpty: ChatRecord[] = [];
    for (const chat of this.#data.chats) {
      if (!isEmptyChat(chat)) nonEmpty.push(chat);
    }
    nonEmpty.sort((a, b) => Number(b.pinned === true) - Number(a.pinned === true) || b.updatedAt - a.updatedAt);
    return nonEmpty;
  }

  pinChat(id: string, pinned: boolean): void {
    const chat = this.#writableChat(id);
    if (!chat || (chat.pinned === true) === pinned) return;
    if (pinned) chat.pinned = true;
    else delete chat.pinned;
    this.#invalidateChats();
    this.save(chat);
  }

  archiveChat(id: string, archived: boolean): void {
    const chat = this.#writableChat(id);
    if (!chat || (chat.archived === true) === archived) return;
    if (archived) {
      chat.archived = true;
      chat.archivedAt = Date.now();
    } else {
      delete chat.archived;
      delete chat.archivedAt;
    }
    this.#invalidateChats();
    this.save(chat);
  }

  summary(id: string): ChatSummary | undefined {
    const chat = this.chat(id);
    return chat !== undefined ? summarize(chat) : undefined;
  }

  chat(id: string): ChatRecord | undefined {
    return this.#chatsById.get(id);
  }

  /** Every chat in the workspace, empty ones too, as saved: for a link to find the one it means. */
  chatRecords(): readonly ChatRecord[] {
    return this.#data.chats;
  }

  /** Add validated text copies, never reconnecting to a provider session or granting a folder. */
  restoreHistory(copies: readonly Pick<ChatRecord, "title" | "provider" | "createdAt" | "updatedAt" | "transcript">[]): void {
    if (!this.#writable) throw new Error("This workspace is read-only.");
    if (!copies.length) return;
    // Finish pending workspace writes first. A failed file rotation after a
    // committed restore would report failure and import duplicates on retry.
    const failure = "Klein couldn't save the restored chats. Check the available disk space and folder permissions.";
    this.flush();
    if (this.#writeError) throw new Error(failure);
    const restored = copies.map(({ title, provider, createdAt, updatedAt, transcript }): ChatRecord => {
      const chat = {
        id: randomUUID(), projectId: NO_PROJECT, connectionId: LOCAL_CONNECTION_ID, archived: true, mode: "ask",
        title, provider, createdAt, updatedAt,
      } as ChatRecord;
      const list = transcript.map(({ role, text }) => ({ role, text }));
      return this.#attach(chat, { count: list.length, list, unsaved: { from: 0, replace: true } });
    });
    const original = this.#data.chats;
    this.#data.chats = original.concat(restored);
    for (const chat of restored) {
      this.#chatsById.set(chat.id, chat);
      this.#changedChats.add(chat.id);
    }
    try {
      this.#saveChats();
    } catch (error) {
      this.#data.chats = original;
      for (const chat of restored) {
        this.#chatsById.delete(chat.id);
        this.#changedChats.delete(chat.id);
      }
      this.#reportWriteResult(writeFailure(error, this.#dataDir));
      throw new Error(failure);
    }
    try {
      this.#chatDb!.db.syncNow();
    } catch (error) {
      this.#reportWriteResult(writeFailure(error, this.#dataDir));
    }
    this.#invalidateChats();
  }

  /** A chat's summary, as the chat lists carry it. */
  chatSummary(id: string): ChatSummary | undefined {
    const chat = this.chat(id);
    return chat !== undefined ? summarize(chat) : undefined;
  }

  /**
   * A chat to write to: one in the workspace, or one set aside with its
   * removed project. A turn still winding down as the project went keeps its
   * last reply and session that way, for when the project comes back.
   */
  #writableChat(id: string): ChatRecord | undefined {
    return this.#chatsById.get(id) ?? this.#removedChatsById.get(id);
  }

  /** The folders chats work in inside their worktrees, counting chats set aside with a removed project. */
  chatWorktrees(): string[] {
    const aside = (this.#data.removedProjects ?? []).flatMap((entry) => entry.chats);
    return [...this.#data.chats, ...aside].flatMap((chat) => (chat.worktree !== undefined ? [chat.worktree.path] : []));
  }

  /** The worktrees chats work in outside a project's own repository, by id. As above, a removed project's chats count. */
  chatExecutions(): Set<string> {
    const aside = (this.#data.removedProjects ?? []).flatMap((entry) => entry.chats);
    return new Set([...this.#data.chats, ...aside].flatMap((chat) => (chat.execution !== undefined ? [chat.execution.id] : [])));
  }

  /** Whether any chat still works in this worktree; a fork shares its source's. */
  worktreeInUse(path: string): boolean {
    return this.#data.chats.some((chat) => chat.worktree?.path === path);
  }

  chatIdsForProject(projectId: string): string[] {
    return this.#data.chats
      .filter((chat) => chat.projectId === projectId)
      .map((chat) => chat.id);
  }

  attachmentPaths(): Set<string> {
    if (!this.#saveChatsNow()) return this.#attachmentsInMemory();
    return new Set(this.#chatDb!.attachments().flatMap(({ chatId, paths }) => (this.#chatsById.has(chatId) ? paths : [])));
  }

  /** While the database can't be written to, only the records have it all. */
  #attachmentsInMemory(): Set<string> {
    return new Set(this.#data.chats.flatMap((chat) =>
      chat.transcript.flatMap((message) => (message.attachments ?? []).map((attachment) => attachment.path))));
  }

  /** Brings the database up to date for a question to it; false when it can't be. */
  #saveChatsNow(): boolean {
    if (this.#chatDb === undefined) return false;
    try {
      this.#saveChats();
      return true;
    } catch {
      // The save that is due reports why.
      return false;
    }
  }

  /**
   * Chats whose transcript contains `query`, newest first — one hit per chat,
   * clipped around its first occurrence. Titles are matched in the renderer,
   * which already has them and can rank them as you type.
   */
  searchChats(query: string, limit = 60): ChatSearchHit[] {
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    const candidates = this.#saveChatsNow() ? this.#chatDb!.candidates(needle) : undefined;
    const hits: ChatSearchHit[] = [];
    for (const chat of [...this.#data.chats].sort((a, b) => b.updatedAt - a.updatedAt)) {
      if (hits.length >= limit) break;
      for (const message of this.#searched(chat, candidates)) {
        const at = message.text.toLowerCase().indexOf(needle);
        if (at < 0) continue;
        hits.push({ chatId: chat.id, role: message.role, snippet: searchSnippet(message.text, at, needle.length) });
        break;
      }
    }
    return hits;
  }

  /**
   * What the user typed in the project's other chats, newest first and each
   * text once, for Up in the message box to go on to. The project is the one
   * the sidebar shows: its clones on other machines count, and chats without a
   * project are a group of their own. Left out is what the user didn't type:
   * messages from threads and from Klein, and sessions mirrored from another
   * machine, which don't say who wrote what.
   */
  earlierPrompts(projectId: string, exceptChatId: string, limit = 200): EarlierPrompt[] {
    const families = projectFamilies(this.#data.projects);
    const groupOf = (id: string) => families.get(id) ?? id;
    const group = groupOf(projectId);
    const chats = this.#data.chats
      .filter((chat) => chat.id !== exceptChatId && chat.sharedSession !== true && groupOf(chat.projectId) === group)
      .sort((a, b) => b.updatedAt - a.updatedAt);
    const typed = new Map<string, { at: number; message: TranscriptMessage }>();
    for (const chat of chats) {
      // Nothing in this chat, or in the older ones after it, is newer than these.
      if (typed.size >= limit && [...typed.values()].filter(({ at }) => at >= chat.updatedAt).length >= limit) break;
      // Not through `transcript`, which would keep the chat's whole history in memory.
      const messages = transcripts.get(chat)?.list?.filter((message) => message.role === "user") ?? this.#chatDb?.userMessages(chat.id) ?? [];
      // One saved without its time is as old as the next one that has it.
      let at = chat.updatedAt;
      for (const message of messages.reverse()) {
        at = Math.min(message.at ?? at, chat.updatedAt);
        const text = message.text.trim();
        if (message.from !== undefined || text === "" || isChecklistPrompt(text)) continue;
        const known = typed.get(text);
        if (known === undefined || known.at < at) typed.set(text, { at, message });
      }
    }
    return [...typed.values()].sort((a, b) => b.at - a.at).slice(0, limit).map(({ message }) => {
      const passages = message.references?.filter(isPassage) ?? [];
      return { text: message.text, ...(passages.length > 0 ? { passages } : {}) };
    });
  }

  /** The messages of a chat to look in: those the index names, or all of them without one. */
  *#searched(chat: ChatRecord, candidates: Map<string, number[]> | undefined): Iterable<{ role: TranscriptMessage["role"]; text: string }> {
    if (candidates === undefined) {
      const loaded = transcripts.get(chat)?.list;
      yield* loaded ?? this.#chatDb?.transcript(chat.id) ?? [];
      return;
    }
    for (const id of candidates.get(chat.id) ?? []) {
      const message = this.#chatDb!.message(chat.id, id);
      if (message !== undefined) yield message;
    }
  }

  createChat(input: {
    id?: string;
    projectId: string;
    scratchId?: string;
    connectionId: string;
    provider: ProviderId;
    title?: string;
    transcript?: TranscriptMessage[];
    worktree?: WorktreeInfo;
    forkedFrom?: string;
    startedBy?: string;
    spawnedFrom?: string;
    forkContext?: string;
    checkpoints?: CheckpointRecord[];
    petStudio?: string;
  }): ChatRecord {
    const now = Date.now();
    const list = input.transcript ?? [];
    const chat = this.#attach({
      id: input.id ?? randomUUID(),
      projectId: input.projectId,
      ...(input.scratchId !== undefined ? { scratchId: input.scratchId } : {}),
      connectionId: input.connectionId,
      provider: input.provider,
      title: input.title ?? "New chat",
      createdAt: now,
      updatedAt: now,
      ...(input.worktree !== undefined ? { worktree: input.worktree } : {}),
      ...(input.forkedFrom !== undefined ? { forkedFrom: input.forkedFrom } : {}),
      ...(input.startedBy !== undefined ? { startedBy: input.startedBy } : {}),
      ...(input.spawnedFrom !== undefined ? { spawnedFrom: input.spawnedFrom } : {}),
      ...(input.forkContext !== undefined ? { forkContext: input.forkContext } : {}),
      ...(input.checkpoints !== undefined ? { checkpoints: input.checkpoints } : {}),
      ...(input.petStudio !== undefined ? { petStudio: input.petStudio } : {}),
    } as ChatRecord, { count: list.length, list, unsaved: { from: 0, replace: true } });
    this.#data.chats.push(chat);
    this.#chatsById.set(chat.id, chat);
    if (!isEmptyChat(chat)) this.#invalidateChats();
    this.save(chat);
    return chat;
  }

  updateChat(id: string, patch: Partial<Omit<ChatRecord, "id">>): void {
    const chat = this.#writableChat(id);
    if (!chat) return;
    let changed = false;
    let summaryChanged = false;
    const record = chat as unknown as Record<string, unknown>;
    for (const [key, value] of Object.entries(patch)) {
      if (record[key] === value) continue;
      record[key] = value;
      changed = true;
      if (SUMMARY_KEYS.has(key)) summaryChanged = true;
    }
    if (!changed) return;
    if (summaryChanged) this.#invalidateChats();
    this.save(chat);
  }

  /** A subthread becomes a top-level thread of its own: its starter is only where it came from now. */
  promoteChat(id: string): void {
    const chat = this.#writableChat(id);
    if (chat?.startedBy === undefined) return;
    chat.spawnedFrom = chat.startedBy;
    delete chat.startedBy;
    this.#invalidateChats();
    this.save(chat);
  }

  /**
   * Moves a project-less local chat into a local project. Clears session and
   * scratch-folder state bound to the old working directory so the next
   * session starts fresh inside the project folder with `forkContext`.
   */
  moveChatToProject(
    id: string,
    projectId: string,
    options: { promote?: boolean; forkContext?: string } = {},
  ): ChatRecord {
    const chat = this.chat(id);
    if (chat === undefined) throw new Error("That chat no longer exists.");
    if (chat.projectId !== NO_PROJECT) throw new Error("Only chats without a project can be moved into a project.");
    if (chat.connectionId !== LOCAL_CONNECTION_ID) throw new Error("Only local chats can be moved into a project.");
    const project = this.project(projectId);
    if (project === undefined) throw new Error("That project no longer exists.");
    if (project.connectionId !== undefined) throw new Error("Chats without a project can only be moved to a local project.");
    chat.projectId = projectId;
    delete chat.scratchId;
    delete chat.nativeSessionId;
    delete chat.hostedSessionId;
    delete chat.hostedLastSeq;
    delete chat.sharedSession;
    delete chat.checkpoints;
    delete chat.lastRestore;
    delete chat.branch;
    delete chat.worktree;
    if (options.promote === true && chat.startedBy !== undefined) {
      chat.spawnedFrom = chat.startedBy;
      delete chat.startedBy;
    }
    if (options.forkContext !== undefined && options.forkContext !== "") {
      chat.forkContext = options.forkContext;
    }
    for (const tab of this.#data.layout.tabs) {
      if (tab.chatId === id) tab.projectId = projectId;
    }
    project.lastOpenedAt = Date.now();
    this.#invalidateProjects();
    this.#invalidateChats();
    this.save(chat);
    this.save();
    return chat;
  }

  appendMessage(id: string, message: TranscriptMessage): void {
    const chat = this.#writableChat(id);
    const text = message.text.trim();
    const attachments = message.attachments ?? [];
    const references = message.references ?? [];
    if (!chat || (!text && !message.media?.length && attachments.length === 0 && references.length === 0)) return;
    const list = chat.transcript;
    if (list.length === 0 && message.role === "user") {
      chat.title = promptTitle(text, attachments, references);
    }
    const transcript = transcripts.get(chat)!;
    transcript.unsaved ??= { from: list.length, replace: false };
    chat.updatedAt = Date.now();
    transcript.count = list.push(message.role === "user" ? { ...message, at: chat.updatedAt } : message);
    this.#invalidateChats();
    this.save(chat);
  }

  /** Media found later for replies saved before they kept it. */
  restoreMedia(id: string, byTurn: ReadonlyMap<string, ReplyMedia[]>): void {
    const chat = this.#writableChat(id);
    if (!chat || byTurn.size === 0) return;
    chat.transcript = chat.transcript.map((message) => {
      const media = message.role === "assistant" && message.turnId !== undefined && !message.media ? byTurn.get(message.turnId) : undefined;
      return media ? { ...message, media } : message;
    });
    this.save(chat);
  }

  /** Keep history, user preferences and project grouping, but no native handles or restore points from the old host. */
  relocateChat(id: string, connectionId: string, context: string): ChatRecord {
    const chat = this.#writableChat(id);
    if (!chat) throw new Error("That chat no longer exists.");
    chat.connectionId = connectionId;
    chat.forkContext = context;
    delete chat.nativeSessionId;
    delete chat.hostedSessionId;
    delete chat.hostedLastSeq;
    delete chat.sharedSession;
    delete chat.execution;
    delete chat.checkpoints;
    delete chat.lastRestore;
    delete chat.worktree;
    delete chat.branch;
    for (const tab of this.#data.layout.tabs) if (tab.chatId === id) tab.connectionId = connectionId;
    this.#invalidateChats();
    this.save(chat);
    this.save();
    return chat;
  }

  /** Commit a provider change once the new session has started. Only the old session's settings expire. */
  handoffChat(id: string, provider: ProviderId, context: string, model?: string, keepHost = false): ChatRecord {
    const chat = this.chat(id);
    if (chat === undefined) throw new Error("That chat no longer exists.");
    chat.provider = provider;
    delete chat.nativeSessionId;
    // Another device can change the agent behind the same hosted thread.
    if (!keepHost) {
      delete chat.hostedSessionId;
      delete chat.hostedLastSeq;
      delete chat.sharedSession;
    }
    delete chat.model;
    delete chat.effort;
    delete chat.fastMode;
    if (model === undefined) delete chat.pickedModel;
    else chat.pickedModel = model;
    if (context === "") delete chat.forkContext;
    else chat.forkContext = context;
    this.#invalidateChats();
    this.save(chat);
    return chat;
  }

  /**
   * The agent no longer has the chat's session: the next start begins a new
   * one, and `forkContext`, when given, goes ahead of its first prompt.
   */
  forgetNativeSession(id: string, forkContext?: string): void {
    const chat = this.#writableChat(id);
    if (!chat || chat.nativeSessionId === undefined) return;
    delete chat.nativeSessionId;
    if (forkContext !== undefined) chat.forkContext = forkContext;
    this.save(chat);
  }

  clearHostedSession(id: string): void {
    const chat = this.#writableChat(id);
    if (!chat || (chat.hostedSessionId === undefined && chat.hostedLastSeq === undefined)) return;
    delete chat.hostedSessionId;
    delete chat.hostedLastSeq;
    this.#invalidateChats();
    this.save(chat);
  }

  clearForkContext(id: string): void {
    const chat = this.#writableChat(id);
    if (!chat || chat.forkContext === undefined) return;
    delete chat.forkContext;
    if (messageCount(chat) === 0) this.#invalidateChats();
    this.save(chat);
  }

  /** Returns the records trimmed to make room, whose snapshots can then be let go. */
  addCheckpoint(id: string, record: CheckpointRecord): CheckpointRecord[] {
    const chat = this.#writableChat(id);
    if (!chat) return [];
    const list = (chat.checkpoints ??= []);
    const existing = list.find((entry) => entry.turnId === record.turnId);
    if (existing) Object.assign(existing, record);
    else list.push(record);
    const trimmed = list.length > MAX_CHECKPOINTS ? list.splice(0, list.length - MAX_CHECKPOINTS) : [];
    this.save(chat);
    return trimmed;
  }

  setLastRestore(id: string, restore: ChatRecord["lastRestore"]): void {
    const chat = this.#writableChat(id);
    if (!chat || (restore === undefined && chat.lastRestore === undefined)) return;
    if (restore === undefined) delete chat.lastRestore;
    else chat.lastRestore = restore;
    this.save(chat);
  }

  checkpoint(id: string, turnId: string): CheckpointRecord | undefined {
    return this.chat(id)?.checkpoints?.find((entry) => entry.turnId === turnId);
  }

  deleteChat(id: string): void {
    const existed = this.#chatsById.delete(id);
    if (existed) {
      this.#data.chats = this.#data.chats.filter((chat) => chat.id !== id);
    }
    this.#data.layout.tabs = this.#data.layout.tabs.filter((tab) => tab.chatId !== id);
    if (existed) this.#invalidateChats();
    this.save();
  }

  /**
   * Drop chats nothing was ever said in — a /clear left as it was, a first
   * prompt that failed before its turn began. A tab that showed one comes
   * back as a new-chat page. One with a worktree stays: only it knows where
   * that is, and work may be waiting there. Returns what went, for its files
   * to follow.
   */
  pruneEmptyChats(): ChatRecord[] {
    const empty = this.#data.chats.filter((chat) => isEmptyChat(chat) && chat.worktree === undefined);
    if (empty.length === 0) return [];
    const gone = new Set(empty.map((chat) => chat.id));
    for (const id of gone) this.#chatsById.delete(id);
    this.#data.chats = this.#data.chats.filter((chat) => !gone.has(chat.id));
    this.#data.layout.tabs = this.#data.layout.tabs.map((tab): PersistedTab => {
      if (tab.chatId === undefined || !gone.has(tab.chatId)) return tab;
      const { chatId: _gone, unread: _unread, unreadEnd: _end, ...draft } = tab;
      return draft;
    });
    this.#invalidateChats();
    this.save();
    return empty;
  }

  // ---- servers --------------------------------------------------------------

  servers(): ServerRecord[] {
    return [...this.#data.servers];
  }

  addServer(input: { label: string; url: string; token: string; fingerprint?: string }): ServerRecord {
    const url = input.url.trim();
    const removed = this.#data.removedServers ?? [];
    const previous = removed.find((entry) => entry.url === url);
    const record: ServerRecord = {
      id: previous?.id ?? randomUUID(),
      label: input.label.trim() || url,
      url,
      ...encodeToken(input.token),
      ...(input.fingerprint !== undefined ? { fingerprint: input.fingerprint } : {}),
    };
    if (previous !== undefined) this.#data.removedServers = removed.filter((entry) => entry !== previous);
    this.#data.servers.push(record);
    this.save();
    return record;
  }

  /** Change a saved server in place, so its id (and every chat on it) stays. A blank token keeps the old one. */
  updateServer(
    id: string,
    patch: { label: string; url: string; token?: string; fingerprint?: string },
  ): ServerRecord | undefined {
    const server = this.#data.servers.find((entry) => entry.id === id);
    if (!server) return undefined;
    const url = patch.url.trim();
    server.label = patch.label.trim() || url;
    server.url = url;
    if (patch.token?.trim()) Object.assign(server, encodeToken(patch.token.trim()));
    if (patch.fingerprint !== undefined) server.fingerprint = patch.fingerprint;
    else delete server.fingerprint;
    this.save();
    return { ...server };
  }

  setPendingCloses(id: string, sessionIds: string[]): void {
    const server = this.#data.servers.find((entry) => entry.id === id);
    if (!server) return;
    if (sessionIds.length > 0) server.pendingCloses = sessionIds;
    else delete server.pendingCloses;
    this.save();
  }

  removeServer(id: string): void {
    const server = this.#data.servers.find((entry) => entry.id === id);
    if (!server) return;
    this.#data.servers = this.#data.servers.filter((entry) => entry !== server);
    const removed = (this.#data.removedServers ?? []).filter((entry) => entry.url !== server.url);
    this.#data.removedServers = [{ id, url: server.url }, ...removed].slice(0, MAX_REMOVED_SERVERS);
    this.save();
  }

  /** Plaintext token for a saved server; null when the keyring can't give it back. */
  serverToken(record: ServerRecord): string | null {
    const secret = decodeSecret(record.token, record.encrypted);
    return secret.ok ? secret.value : null;
  }

  /**
   * Stable token for the embedded mobile server, minted on first use so a
   * paired phone keeps working across app restarts.
   */
  mobileToken(): string {
    const saved = this.#data.mobile;
    if (saved) {
      const secret = decodeSecret(saved.token, saved.encrypted);
      if (secret.ok && secret.value) return secret.value;
      // Still in a keyring that's locked: minting over it would unpair every phone.
      if (!secret.ok && secret.reason === "locked") throw new Error(KEYRING_LOCKED);
      // The keyring lost the key; mint a fresh token below.
    }
    const token = randomBytes(24).toString("base64url");
    this.#data.mobile = encodeToken(token);
    this.flush();
    return token;
  }

  /** Mint a new mobile token, unpairing every phone that knew the old one. */
  rotateMobileToken(): string {
    const token = randomBytes(24).toString("base64url");
    this.#data.mobile = encodeToken(token);
    this.flush();
    return token;
  }

  mobileEnabled(): boolean {
    return this.#data.mobileEnabled === true;
  }

  setMobileEnabled(enabled: boolean): void {
    this.#data.mobileEnabled = enabled;
    this.flush();
  }

  remoteControl(): boolean {
    return this.#data.remoteControl === true;
  }

  setRemoteControl(enabled: boolean): void {
    this.#data.remoteControl = enabled;
    this.flush();
  }

  pairedAgents(): boolean {
    return this.#data.pairedAgents === true;
  }

  setPairedAgents(allowed: boolean): void {
    this.#data.pairedAgents = allowed;
    // An older Klein opening this profile reads it there: taking access away holds for it too.
    if (!allowed && this.#data.settings?.computer?.allowPaired) {
      const { allowPaired: _old, ...computer } = this.#data.settings.computer;
      this.saveSettings({ ...this.settings(), computer });
    }
    this.flush();
  }

  /**
   * The saved TLS identity, or undefined when none exists or its key is lost.
   * Throws while the keyring is locked: a new certificate would break every
   * phone that pinned this one.
   */
  mobileTls(): { cert: string; key: string } | undefined {
    const saved = this.#data.mobileTls;
    if (!saved) return undefined;
    const secret = decodeSecret(saved.key, saved.encrypted);
    if (!secret.ok && secret.reason === "locked") throw new Error(KEYRING_LOCKED);
    return secret.ok && secret.value ? { cert: saved.cert, key: secret.value } : undefined;
  }

  saveMobileTls(tls: { cert: string; key: string }): void {
    const encoded = encodeToken(tls.key);
    this.#data.mobileTls = { cert: tls.cert, key: encoded.token, encrypted: encoded.encrypted };
    this.flush();
  }

  mobilePort(): number | undefined {
    return this.#data.mobilePort;
  }

  saveMobilePort(port: number): void {
    this.#data.mobilePort = port;
    this.flush();
  }

  mobilePermissionModes(): PermissionMode[] | undefined {
    const modes = this.#data.mobilePermissionModes;
    return Array.isArray(modes) && modes.length > 0 ? [...modes] : undefined;
  }

  saveMobilePermissionModes(modes: PermissionMode[] | null): void {
    if (modes === null || modes.length === 0) {
      delete this.#data.mobilePermissionModes;
    } else {
      this.#data.mobilePermissionModes = [...modes];
    }
    this.flush();
  }

  // ---- settings ---------------------------------------------------------------

  /** Prefer the most recently used local agent when several legacy defaults exist. */
  #legacyDefault(value: unknown): Settings["defaultModel"] {
    if (!value || typeof value !== "object") return null;
    const hidden = normalizeHiddenModels(this.#data.settings?.hiddenModels);
    const choices = Object.entries(value).map(([provider, model]) => normalizeModelSelection({ provider, model }))
      .filter((choice) => choice !== null)
      .filter((choice) => !hidden[choice.provider]?.includes(choice.model));
    if (choices.length < 2) return choices[0] ?? null;
    let preferred = choices[0] ?? null;
    let latest = -Infinity;
    for (const chat of this.#data.chats) {
      if (chat.connectionId !== LOCAL_CONNECTION_ID || chat.updatedAt <= latest) continue;
      const choice = choices.find((entry) => entry.provider === chat.provider);
      if (choice) {
        preferred = choice;
        latest = chat.updatedAt;
      }
    }
    return preferred;
  }

  settings(): Settings {
    if (this.#settingsCache === undefined) {
      this.#settingsCache = {
        ...DEFAULT_SETTINGS,
        ...this.#data.settings,
        backdrop: { ...DEFAULT_SETTINGS.backdrop, ...this.#data.settings?.backdrop },
        defaultMode: defaultChatMode(this.#data.settings?.defaultMode),
        defaultModel: normalizeModelSelection(this.#data.settings?.defaultModel),
        hiddenModels: normalizeHiddenModels(this.#data.settings?.hiddenModels),
        pinnedModels: normalizePinnedModels(this.#data.settings?.pinnedModels),
        presets: normalizePresets(this.#data.settings?.presets),
        pet: normalizePetSettings(this.#data.settings?.pet),
        autoPermission: normalizeAutoPermissionSettings(this.#data.settings?.autoPermission),
      };
    }
    return {
      ...this.#settingsCache,
      backdrop: { ...this.#settingsCache.backdrop },
      pet: { ...this.#settingsCache.pet },
      autoPermission: { ...this.#settingsCache.autoPermission },
    };
  }

  saveSettings(settings: Settings): Settings {
    this.#data.settings = settings;
    this.#settingsCache = undefined;
    this.save();
    return this.settings();
  }

  // ---- layout / window --------------------------------------------------------

  layout(): Layout {
    return this.#data.layout;
  }

  saveLayout(layout: Layout): void {
    layout = checkedLayout(layout);
    if (JSON.stringify(this.#data.layout) === JSON.stringify(layout)) return;
    this.#data.layout = layout;
    this.save();
  }

  windowBounds(): WindowBounds | undefined {
    return this.#data.window;
  }

  saveWindowBounds(bounds: WindowBounds): void {
    const prev = this.#data.window;
    if (
      prev !== undefined
      && prev.width === bounds.width
      && prev.height === bounds.height
      && prev.x === bounds.x
      && prev.y === bounds.y
      && prev.maximized === bounds.maximized
    ) {
      return;
    }
    this.#data.window = bounds;
    this.save();
  }

  /**
   * Coalesces the write bursts that streaming turns produce: the write waits
   * for a quiet moment, but a steady stream still lands once a second,
   * and the waiting for the disk happens off the main thread. `chat`: only
   * that chat's record changed.
   */
  save(chat?: ChatRecord): void {
    if (chat !== undefined) this.#changedChats.add(chat.id);
    else this.#fileDirty = true;
    this.#dirty = true;
    const now = Date.now();
    this.#saveDue ??= now + SAVE_MAX_WAIT_MS;
    if (this.#saveTimer) clearTimeout(this.#saveTimer);
    this.#saveTimer = setTimeout(() => {
      this.#saveTimer = undefined;
      this.#saveDue = undefined;
      void this.#flushAsync();
    }, Math.max(0, Math.min(SAVE_QUIET_MS, this.#saveDue - now)));
    this.#saveTimer.unref?.();
  }

  /**
   * Postpone a scheduled save briefly (e.g. during the pre-first-token TTFT
   * window) so it never lands right when the first streaming delta arrives.
   */
  deferSave(ms = 1_200): void {
    if (!this.#dirty || this.#saveTimer === undefined) return;
    const delayMs = Math.max(SAVE_QUIET_MS, Math.min(2_000, ms));
    clearTimeout(this.#saveTimer);
    this.#saveDue = Date.now() + delayMs;
    this.#saveTimer = setTimeout(() => {
      this.#saveTimer = undefined;
      this.#saveDue = undefined;
      void this.#flushAsync();
    }, delayMs);
    this.#saveTimer.unref?.();
  }

  /** Tiny (<1KB) sidecar for `klein chat` CLI so it skips parsing multi-MB workspace.json. */
  #cliDefaultsJson(): string {
    const settings = this.settings();
    if (settings.defaultModel) {
      return JSON.stringify({ version: 1, mode: settings.defaultMode, effort: settings.defaultEffort, ...settings.defaultModel });
    }
    const byProject: Record<string, { provider: ProviderId; model?: string; updatedAt: number }> = {};
    let latest: { provider: ProviderId; model?: string; updatedAt: number } | undefined;
    for (const chat of this.#data.chats) {
      if (chat.connectionId !== "local") continue;
      const entry = {
        provider: chat.provider,
        ...(chat.model !== undefined && chat.model !== "" ? { model: chat.model } : {}),
        updatedAt: chat.updatedAt,
      };
      if (latest === undefined || entry.updatedAt > latest.updatedAt) latest = entry;
      const project = this.#projectsById.get(chat.projectId);
      if (project !== undefined && project.connectionId === undefined) {
        const prev = byProject[project.path];
        if (prev === undefined || entry.updatedAt > prev.updatedAt) byProject[project.path] = entry;
      }
    }
    const projects: Record<string, { provider: ProviderId; model?: string }> = {};
    for (const [path, info] of Object.entries(byProject)) {
      projects[path] = { provider: info.provider, ...(info.model !== undefined ? { model: info.model } : {}) };
    }
    return JSON.stringify({
      version: 1,
      mode: settings.defaultMode,
      ...(settings.defaultEffort !== null ? { effort: settings.defaultEffort } : {}),
      ...(latest !== undefined ? { provider: latest.provider, ...(latest.model !== undefined ? { model: latest.model } : {}) } : {}),
      projects,
    });
  }

  #writeCliDefaultsAsync(): void {
    try {
      const target = join(dirname(this.#file), "cli-defaults.json");
      const json = this.#cliDefaultsJson();
      if (json === this.#cliDefaults) return;
      this.#cliDefaults = json;
      const gen = this.#writeGen;
      void writeAtomicAsync(target, `${target}.bak`, json, () => this.#writeGen === gen).catch(() => {
        this.#cliDefaults = undefined;
      });
    } catch {
      // Best-effort CLI acceleration cache.
    }
  }

  /** Wait until any background save in flight has settled on disk (used before shutdown flush). */
  async settled(): Promise<void> {
    while (this.#asyncWrite !== undefined) await this.#asyncWrite;
  }

  /** Lets go of the chats' database. Nothing is saved after this. */
  close(): void {
    if (this.#saveTimer) clearTimeout(this.#saveTimer);
    this.#saveTimer = undefined;
    this.#writable = false;
    this.#chatDb?.close();
  }

  /** What changed in the chats, into their database. Throws, and keeps it for the next save, when that fails. */
  #saveChats(): void {
    const deleted = [...this.#storedChats].filter((id) => !this.#chatsById.has(id) && !this.#removedChatsById.has(id));
    const saved: ChatRecord[] = [];
    const changed = [...this.#changedChats].flatMap((id): ChatSave[] => {
      const chat = this.#writableChat(id);
      if (chat === undefined) return [];
      const transcript = transcripts.get(chat)!;
      const { unsaved, list = [] } = transcript;
      if (unsaved !== undefined) saved.push(chat);
      return [{
        id,
        record: JSON.stringify(chat),
        ...(unsaved !== undefined ? { messages: { ...unsaved, list: list.slice(unsaved.from) } } : {}),
      }];
    });
    this.#chatDb!.save(changed, deleted);
    this.#changedChats.clear();
    for (const chat of saved) {
      delete transcripts.get(chat)!.unsaved;
      this.#keepTranscript(chat);
    }
    for (const { id } of changed) this.#storedChats.add(id);
    for (const id of deleted) this.#storedChats.delete(id);
    // The file says which worktrees are in use.
    if (!this.#fileDirty) this.#fileDirty = changed.some(({ id }) => this.#chatsById.get(id)?.worktree?.path !== this.#saved?.worktrees.get(id));
    if (deleted.length === 0) return;
    // A backup from before the chats had a database still has them.
    this.#fullWrites = Math.max(this.#fullWrites, 2);
    this.#clearBackup = true;
    if (this.onChatsDeleted !== undefined) return this.onChatsDeleted();
    this.#chatDb!.forget(this.#dataDir, deleted);
  }

  #reportWriteResult(failure: string | undefined): void {
    if (failure === this.#writeError) return;
    this.#writeError = failure;
    this.onWriteError?.(failure);
  }

  /** What workspace.json holds: of the chats only which worktrees they work in, and of removed projects which chats they had. */
  #fileData() {
    const { chats, removedProjects, ...rest } = this.#data;
    return {
      ...rest,
      version: FILE_VERSION,
      ...(removedProjects !== undefined
        ? { removedProjects: removedProjects.map(({ chats: aside, ...entry }) => ({ ...entry, chatIds: aside.map((chat) => chat.id) })) }
        : {}),
      chats: chats.flatMap(({ id, worktree }) => (worktree !== undefined ? [{ id, worktree }] : [])),
    };
  }

  #pieces(): Pieces {
    const { chats, layout, ...rest } = this.#fileData();
    const { tabs, ...frame } = layout;
    const pieces: Pieces = { fields: new Map(), tabs: new Map(), chats: new Map(), worktrees: new Map(), ambiguous: false };
    for (const [key, value] of Object.entries({ ...rest, layout: frame })) {
      const json = JSON.stringify(value) as string | undefined;
      if (json !== undefined) pieces.fields.set(key, json);
    }
    for (const tab of tabs) pieces.tabs.set(tab.id, JSON.stringify(tab));
    for (const chat of chats) {
      pieces.chats.set(chat.id, Buffer.from(JSON.stringify(chat)));
      pieces.worktrees.set(chat.id, chat.worktree.path);
    }
    pieces.ambiguous = pieces.tabs.size !== tabs.length || pieces.chats.size !== chats.length;
    return pieces;
  }

  /** An older process can still be saving chats in the file we are about to replace. */
  #canReplace(): boolean {
    const changed = this.#data.version !== FILE_VERSION && this.#loadState === "loaded" && stamp(this.#journalFile) !== this.#oldJournalStamp;
    if (!changed && stamp(this.#file) === this.#baseStamp) return true;
    const current = readWorkspace(this.#file, this.#journalFile);
    if (changed || (current.ok ? current.data.version !== FILE_VERSION : current.protected)) {
      throw new Error("Another version of Klein changed the workspace. Quit both versions and reopen Klein.");
    }
    return true;
  }

  /** What this save has to write: a journal line, the whole file, or nothing. */
  #change(next: Pieces): Buffer | "full" | undefined {
    const line = this.#saved === undefined ? "full" : changeLine(this.#saved, next);
    if (line === undefined) return this.#fullWrites > 0 ? "full" : undefined;
    // A deletion, a secret, or an unknown file: this write and the next, so the backup loses it too.
    if (line === "full") {
      this.#fullWrites = 2;
      return "full";
    }
    if (this.#fullWrites > 0) return "full";
    // Folded in when it has grown, or when something else wrote the file.
    if ((this.#journal?.size ?? 0) + line.length > MAX_JOURNAL_BYTES || stamp(this.#file) !== this.#baseStamp) return "full";
    return line;
  }

  /** Add one line to the journal, starting it if need be. False when a flush overtook it or the file isn't ours any more. */
  async #append(change: Buffer, gen: number): Promise<boolean> {
    let journal = this.#journal;
    let bytes = change;
    if (journal === undefined) {
      // Windows won't replace a file that is open: a flush during an async read
      // would fail, and lose the newest changes when Klein is quitting.
      const contents = process.platform === "win32" ? readFileSync(this.#file) : await readFile(this.#file);
      if (this.#writeGen !== gen) return false;
      if (stamp(this.#file) !== this.#baseStamp) {
        this.#saved = undefined;
        this.#dirty = true;
        return false;
      }
      // The backup becomes this same file, so the journal adds to either.
      await writeAtomicAsync(this.#backupFile, undefined, contents, () => this.#writeGen === gen);
      if (this.#writeGen !== gen) return false;
      rmSync(this.#journalFile, { force: true });
      journal = { fd: openSync(this.#journalFile, "ax", 0o600), size: 0, busy: false, dropped: false };
      this.#journal = journal;
      this.#journalInUse = true;
      bytes = Buffer.concat([journalHeader(digest(contents)), change]);
    }
    const started = journal.size === 0;
    journal.busy = true;
    try {
      for (let at = 0; at < bytes.length;) at += (await writeAsync(journal.fd, bytes, at)).bytesWritten;
      await fsyncAsync(journal.fd);
      journal.size += bytes.length;
    } finally {
      journal.busy = false;
      if (journal.dropped) closeSync(journal.fd);
    }
    if (started) await fsyncDirectoryAsync(dirname(this.#file));
    return this.#writeGen === gen;
  }

  #dropJournal(): void {
    const journal = this.#journal;
    this.#journal = undefined;
    if (journal === undefined) return;
    if (journal.busy) journal.dropped = true;
    else closeSync(journal.fd);
  }

  /**
   * workspace.json was just replaced and the old one is the backup. The
   * journal still adds to that backup; the write after this one removes it.
   * A crash at any point is fine: the journal says which file it adds to.
   */
  #replaced(saved: Pieces): void {
    this.#dropJournal();
    if (this.#data.version !== FILE_VERSION || this.#clearBackup) {
      // Rotate once more so the backup and journal no longer carry old chats or their tabs.
      writeAtomic(this.#file, this.#backupFile, readFileSync(this.#file));
      this.#journalInUse = false;
      this.#data.version = FILE_VERSION;
      this.#clearBackup = false;
    }
    this.#saved = saved;
    this.#baseStamp = stamp(this.#file);
    if (this.#fullWrites > 0) this.#fullWrites -= 1;
    if (!this.#journalInUse) {
      try {
        rmSync(this.#journalFile, { force: true });
      } catch { /* It adds to neither file now, so it is never read. */ }
    }
    this.#journalInUse = false;
  }

  /** Something couldn't be written: what is on disk is unknown until a whole file lands. */
  #forgetSaved(): void {
    this.#fileDirty = true;
    this.#dropJournal();
    this.#saved = undefined;
  }

  #flushAsync(): Promise<void> {
    if (!this.#writable || !this.#dirty) return this.#asyncWrite ?? Promise.resolve();
    if (this.#asyncWrite !== undefined) return this.#asyncWrite;
    const run = (async () => {
      while (this.#dirty && this.#writable) {
        this.#dirty = false;
        const gen = ++this.#writeGen;
        let failure: string | undefined;
        try {
          this.#saveChats();
          const next = this.#fileDirty || this.#fullWrites > 0 ? this.#pieces() : undefined;
          this.#fileDirty = false;
          const change = next && this.#change(next);
          if (next === undefined) this.#writeCliDefaultsAsync();
          else if (change === "full") {
            await writeAtomicAsync(this.#file, this.#backupFile, JSON.stringify(this.#fileData()), () => this.#writeGen === gen && this.#canReplace());
            if (this.#writeGen === gen) {
              this.#replaced(next);
              this.#writeCliDefaultsAsync();
            }
          } else if (change !== undefined && await this.#append(change, gen)) {
            this.#saved = next;
            this.#writeCliDefaultsAsync();
          }
          await this.#chatDb!.db.synced();
        } catch (error) {
          if (this.#writeGen === gen) this.#forgetSaved();
          failure = writeFailure(error, dirname(this.#file));
        }
        if (this.#writeGen === gen) this.#reportWriteResult(failure);
      }
    })().finally(() => {
      if (this.#asyncWrite === run) this.#asyncWrite = undefined;
      // Mutations that arrived after the loop exited re-enter once.
      if (this.#dirty && this.#writable && this.#saveTimer === undefined) void this.#flushAsync();
    });
    this.#asyncWrite = run;
    return run;
  }

  /**
   * Crash-safe synchronous write: the new contents go to a temp file in the
   * same directory and are fsynced before a rename swaps them in, so the file
   * on disk is always either the old or the new workspace, never a torn one.
   * The previous version is kept as `workspace.json.bak`.
   */
  flush(): void {
    if (this.#saveTimer) {
      clearTimeout(this.#saveTimer);
      this.#saveTimer = undefined;
    }
    this.#saveDue = undefined;
    this.#dirty = false;
    // A write under way is given up for this one.
    const overtakes = this.#asyncWrite !== undefined;
    this.#writeGen += 1;
    if (!this.#writable) return;
    let failure: string | undefined;
    try {
      this.#saveChats();
      this.#chatDb!.db.syncNow();
      this.#fileDirty = false;
      const next = this.#pieces();
      // Written in full whatever changed; this also notes a deletion, for the write after it.
      if (this.#change(next) !== undefined || overtakes || this.#fullWrites > 0 || this.#journal !== undefined) {
        this.#canReplace();
        writeAtomic(this.#file, this.#backupFile, JSON.stringify(this.#fileData()));
        this.#replaced(next);
      }
      try {
        const cliDefaults = join(dirname(this.#file), "cli-defaults.json");
        writeAtomic(cliDefaults, `${cliDefaults}.bak`, this.#cliDefaultsJson());
      } catch {
        // Best-effort CLI acceleration cache.
      }
    } catch (error) {
      this.#forgetSaved();
      // A full disk or read-only userData dir shouldn't take the app down,
      // but the user is told their changes aren't being kept — once, so by
      // its code: the message names a temp file that differs every time.
      failure = writeFailure(error, dirname(this.#file));
    }
    this.#reportWriteResult(failure);
  }
}

/** The open journal. `dropped`: replaced while a line was being written, so that write closes it. */
interface Journal {
  fd: number;
  size: number;
  busy: boolean;
  dropped: boolean;
}

const writeAsync = promisify(write) as (fd: number, bytes: Buffer, offset: number) => Promise<{ bytesWritten: number }>;
const fsyncAsync = promisify(fsync);

/** Changes whenever a file is replaced or written to; undefined when it isn't there. */
function stamp(path: string): string | undefined {
  const info = statSync(path, { bigint: true, throwIfNoEntry: false });
  return info && `${info.ino}:${info.size}:${info.mtimeNs}`;
}

/** Whether two JSON values are equal. Several times faster than isDeepStrictEqual, and this runs over every message. */
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const other = b as unknown[];
    if (a.length !== other.length) return false;
    for (let i = 0; i < a.length; i += 1) if (!sameJson(a[i], other[i])) return false;
    return true;
  }
  let extra = 0;
  for (const key in a) {
    if (!Object.hasOwn(b, key) || !sameJson((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key])) return false;
    extra += 1;
  }
  for (const _ in b) extra -= 1;
  return extra === 0;
}

const COMMA = Buffer.from(",");
const WORKSPACE_END = Buffer.from("]}");

/** Chat records are JSON data. Copy mutable containers, sharing immutable
 * strings so the cache doesn't hold a second copy of every message's text. */
function snapshotJson(value: unknown): unknown {
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(snapshotJson);
  const copy: Record<string, unknown> = { ...value };
  for (const key of Object.keys(copy)) copy[key] = snapshotJson(copy[key]);
  return copy;
}

/** Why a write failed, worded for the user and the same for every attempt that fails the same way. */
function writeFailure(error: unknown, directory: string): string {
  const { code, errcode } = (error ?? {}) as NodeJS.ErrnoException & { errcode?: number };
  // SQLITE_FULL, and SQLITE_READONLY.
  if (code === "ENOSPC" || code === "EDQUOT" || errcode === 13) return "the disk is full";
  if (code === "EACCES" || code === "EPERM" || code === "EROFS" || (errcode !== undefined && (errcode & 0xff) === 8)) return `its folder can't be written to (${directory})`;
  if (code !== undefined) return `it couldn't be written (${code})`;
  return error instanceof Error ? error.message : String(error);
}

/** ChatRecord fields reflected in ChatSummary (changing others needn't invalidate the summary cache). */
const SUMMARY_KEYS = new Set([
  "mode",
  "hostedSessionId",
  "execution",
  "projectId",
  "connectionId",
  "provider",
  "title",
  "model",
  "createdAt",
  "updatedAt",
  "transcript",
  "worktree",
  "branch",
  "forkedFrom",
  "startedBy",
  "spawnedFrom",
  "forkContext",
  "pinned",
  "archived",
  "archivedAt",
]);

function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function sameRepoIdentity(a: RepoIdentity | null, b: RepoIdentity | null): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return sameStringList(a.roots, b.roots) && sameStringList(a.remotes, b.remotes);
}

/** Nothing was ever said in it, and it carries no conversation from a fork. */
function isEmptyChat(chat: ChatRecord): boolean {
  return messageCount(chat) === 0 && chat.forkContext === undefined;
}

function summarize(chat: ChatRecord): ChatSummary {
  return {
    ...(chat.hostedSessionId !== undefined ? { hostedSessionId: chat.hostedSessionId } : {}),
    ...(chat.execution && { execution: chat.execution }),
    id: chat.id,
    projectId: chat.projectId,
    connectionId: chat.connectionId,
    provider: chat.provider,
    title: chat.title,
    ...(chat.model !== undefined ? { model: chat.model } : {}),
    ...(chat.effort != null ? { effort: chat.effort } : {}),
    ...(chat.mode !== undefined ? { mode: chat.mode } : {}),
    createdAt: chat.createdAt,
    updatedAt: chat.updatedAt,
    messageCount: messageCount(chat),
    ...(chat.worktree !== undefined ? { worktree: chat.worktree } : {}),
    ...(chat.branch !== undefined ? { branch: chat.branch } : {}),
    ...(chat.forkedFrom !== undefined ? { forkedFrom: chat.forkedFrom } : {}),
    ...(chat.startedBy !== undefined ? { startedBy: chat.startedBy } : {}),
    ...(chat.spawnedFrom !== undefined ? { spawnedFrom: chat.spawnedFrom } : {}),
    ...(chat.pinned === true ? { pinned: true } : {}),
    ...(chat.archived === true ? { archived: true } : {}),
    ...(chat.archived === true && chat.archivedAt !== undefined ? { archivedAt: chat.archivedAt } : {}),
  };
}

type ReadResult =
  | { ok: true; data: Persisted }
  | { ok: false; missing: boolean; protected?: string };

function validHistory(chat: ChatRecord | LegacyEntry): boolean {
  return typeof chat?.id === "string" && typeof chat.provider === "string" && typeof chat.title === "string"
    && Number.isFinite(chat.createdAt) && Number.isFinite(chat.updatedAt)
    && Array.isArray(chat.transcript) && chat.transcript.every((message) =>
      (message?.role === "user" || message?.role === "assistant") && typeof message.text === "string"
      && (message.attachments === undefined || (Array.isArray(message.attachments)
        && message.attachments.every((attachment) => typeof attachment?.path === "string"))));
}

/** A chat's record from the database, whose transcript is only read when needed. */
function validRecord(chat: ChatRecord): boolean {
  return typeof chat?.id === "string" && typeof chat.provider === "string" && typeof chat.title === "string"
    && Number.isFinite(chat.createdAt) && Number.isFinite(chat.updatedAt)
    && typeof chat.projectId === "string" && typeof chat.connectionId === "string";
}

/** The database has one record per id: a second chat with one gets an id of its own, the same each time it is read. */
function separateIds(chats: Array<{ id: string }>): void {
  const seen = new Set<string>();
  for (const chat of chats) {
    const { id } = chat;
    for (let copy = 1; seen.has(chat.id); copy += 1) {
      chat.id = createHash("sha256").update(`${id} ${copy}`).digest("hex").replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/, "$1-$2-$3-$4-$5");
    }
    seen.add(chat.id);
  }
}

function validChat(chat: ChatRecord): boolean {
  return validHistory(chat) && typeof chat.projectId === "string" && typeof chat.connectionId === "string";
}

function validProject(project: Project): boolean {
  return typeof project?.id === "string" && typeof project.path === "string" && typeof project.name === "string";
}

/** A malformed unread mark must never cost the user their workspace. */
function checkedLayout(layout: Layout): Layout {
  const tabs = layout.tabs.map((tab) => {
    const { unread, unreadEnd, ...rest } = tab;
    if (unread !== true || !tab.chatId) return rest;
    return {
      ...rest, unread: true,
      ...(unreadEnd === "failed" || unreadEnd === "stopped" ? { unreadEnd } : {}),
    };
  });
  return { ...layout, tabs };
}

/** The file with the changes journaled since it was written. A journal that doesn't fit leaves the file as it is. */
function withJournal(parsed: Persisted, contents: Buffer, path: string): Persisted {
  if (!existsSync(path)) return parsed;
  try {
    return replay(parsed, digest(contents), readFileSync(path)) as Persisted;
  } catch (error) {
    console.error("klein: the workspace journal couldn't be read.", error);
    return parsed;
  }
}

/** Don't silently turn e.g. {} or a damaged array into an empty history, then rotate it over a valid backup. */
function readWorkspace(path: string, journal: string): ReadResult {
  let contents: Buffer;
  try {
    contents = readFileSync(path);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? { ok: false, missing: true }
      : { ok: false, missing: false, protected: "the workspace file couldn't be read" };
  }
  try {
    let parsed = JSON.parse(contents.toString("utf8")) as Persisted | null;
    if (parsed && parsed.version > EMPTY.version) {
      return { ok: false, missing: false, protected: "the workspace needs a newer version of Klein" };
    }
    if (parsed && Array.isArray(parsed.chats)) parsed = withJournal(parsed, contents, journal);
    if (parsed?.version === FILE_VERSION) {
      // Only worktrees are listed: the chats are in their database.
      parsed.chats = [];
      for (const entry of parsed.removedProjects ?? []) {
        const ids = (entry as { chatIds?: unknown }).chatIds;
        if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string")) return { ok: false, missing: false };
        entry.chats = [];
      }
    }
    if (!parsed || !Array.isArray(parsed.projects) || !parsed.projects.every(validProject)
      || !Array.isArray(parsed.chats) || !parsed.chats.every(validChat)
      || (parsed.layout !== undefined && (!Array.isArray(parsed.layout?.tabs)
        || !parsed.layout.tabs.every((tab) => typeof tab?.id === "string" && typeof tab.projectId === "string")))
      || (parsed.servers !== undefined && (!Array.isArray(parsed.servers) || !parsed.servers.every((server) =>
        typeof server?.id === "string" && typeof server.url === "string" && typeof server.token === "string")))
      || (parsed.mobile !== undefined && typeof parsed.mobile?.token !== "string")
      || (parsed.mobileTls !== undefined && typeof parsed.mobileTls?.key !== "string")
      || (parsed.removedProjects !== undefined && (!Array.isArray(parsed.removedProjects)
        || !parsed.removedProjects.every((entry) => validProject(entry?.project)
          && Array.isArray(entry.chats) && entry.chats.every(validChat))))) {
      return { ok: false, missing: false };
    }
    separateIds([...parsed.chats, ...(parsed.removedProjects ?? []).flatMap((entry) => entry.chats)]);
    return {
      ok: true,
      data: { ...parsed, servers: parsed.servers ?? [], layout: parsed.layout ? checkedLayout(parsed.layout) : { tabs: [] } },
    };
  } catch {
    return { ok: false, missing: false };
  }
}

function temporaryFile(file: string): string {
  return join(dirname(file), `.${basename(file)}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`);
}

/** Write the entire buffer before replacing either filename. The old backup survives a failed copy. */
export function writeAtomic(file: string, backup: string, contents: string | Buffer): void {
  const directory = dirname(file);
  mkdirSync(directory, { recursive: true });
  const temp = temporaryFile(file);
  const previous = temporaryFile(backup);
  const fd = openSync(temp, "wx", 0o600);
  let staged = false;
  try {
    try {
      writeFileSync(fd, contents);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if (existsSync(file)) {
      try {
        linkSync(file, previous);
      } catch {
        copyFileSync(file, previous, constants.COPYFILE_EXCL);
      }
      staged = true;
      renameSync(previous, backup);
    }
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  } finally {
    // POSIX rename is a no-op when the previous attempt already linked these names.
    if (staged && existsSync(previous)) {
      try { rmSync(previous, { force: true }); } catch { /* stale temp */ }
    }
  }
  fsyncDirectory(directory);
}

/** Skip rotation entirely when the current file is damaged and the backup is the only good copy. */
export async function writeAtomicAsync(
  file: string,
  backup: string | undefined,
  contents: string | Buffer,
  shouldCommit?: () => boolean,
): Promise<void> {
  const directory = dirname(file);
  await mkdir(directory, { recursive: true });
  const temp = temporaryFile(file);
  const previous = backup && temporaryFile(backup);
  const handle = await open(temp, "wx", 0o600);
  let staged = false;
  let committed = false;
  try {
    try {
      await handle.writeFile(contents);
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (shouldCommit && !shouldCommit()) return;
    if (previous) {
      try {
        await link(file, previous);
        staged = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          await copyFile(file, previous, constants.COPYFILE_EXCL);
          staged = true;
        }
      }
    }
    // No await between checking the generation and replacing both names. A
    // synchronous flush arriving in that gap used to lose its newer writes.
    if (shouldCommit && !shouldCommit()) return;
    if (staged && previous && backup) renameSync(previous, backup);
    renameSync(temp, file);
    committed = true;
    await fsyncDirectoryAsync(directory);
  } finally {
    if (!committed) await rm(temp, { force: true }).catch(() => undefined);
    if (staged && previous) await rm(previous, { force: true }).catch(() => undefined);
  }
}

/** Persist the rename itself; not supported (or needed) on Windows. */
function fsyncDirectory(directory: string): void {
  if (process.platform === "win32") return;
  try {
    const fd = openSync(directory, "r");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch {
    // Best effort.
  }
}

/** Async version of fsyncDirectory so background writes never block the main event loop. */
async function fsyncDirectoryAsync(directory: string): Promise<void> {
  if (process.platform === "win32") return;
  try {
    const handle = await open(directory, "r");
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch {
    // Best effort.
  }
}

function makeProject(path: string, index: number, connectionId?: string): Project {
  const now = Date.now();
  return {
    id: randomUUID(),
    path,
    // Remote paths are the server's (POSIX) paths, whatever this machine uses.
    name: (connectionId !== undefined ? posix.basename(path) : basename(path)) || path,
    color: PROJECT_COLORS[index % PROJECT_COLORS.length] ?? "blue",
    createdAt: now,
    lastOpenedAt: now,
    ...(connectionId !== undefined ? { connectionId } : {}),
  };
}

const KEYRING_LOCKED =
  "Klein couldn't open the system keyring, where your phone pairing is kept. Unlock it and restart Klein.";

function encryptionAvailable(): boolean {
  try {
    return safeStorage.isEncryptionAvailable();
  } catch {
    return false;
  }
}

/**
 * A saved secret, decrypted. `locked`: the keyring isn't available this
 * session, so the secret is still there to read later. `lost`: the keyring is
 * there but can't decrypt it, so it never will.
 */
function decodeSecret(
  value: string,
  encrypted: boolean,
): { ok: true; value: string } | { ok: false; reason: "locked" | "lost" } {
  if (!encrypted) return { ok: true, value };
  if (!encryptionAvailable()) return { ok: false, reason: "locked" };
  try {
    return { ok: true, value: safeStorage.decryptString(Buffer.from(value, "base64")) };
  } catch {
    return { ok: false, reason: "lost" };
  }
}

function encodeToken(token: string): { token: string; encrypted: boolean } {
  try {
    if (safeStorage.isEncryptionAvailable()) {
      return { token: safeStorage.encryptString(token).toString("base64"), encrypted: true };
    }
  } catch {
    // Fall through to plaintext on platforms without a keychain.
  }
  return { token, encrypted: false };
}
