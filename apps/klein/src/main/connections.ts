import type { IncomingMessage } from "node:http";
import WebSocket from "ws";
import * as core from "@klein-kit/core";
import { createAgent, detectProviders, resumeSession } from "@klein-kit/core";
import { holdClaudeModes } from "./claude-modes.js";
import type {
  AgentSession,
  CreateAgentOptions,
  McpServerConfig,
  PermissionMode,
  ProviderId,
  ProviderStatus,
  ReasoningEffort,
  ResumeSessionOptions,
  TurnOptions,
  UserInput,
} from "@klein-kit/core";
import {
  connect,
  DEFAULT_PORT,
  exchangePairCode,
  isLoopbackHost,
  isTailscaleHost,
  normalizeServerUrl,
  probeKleinPeer,
  RemoteError,
} from "@klein-kit/client";
import type { KleinClient, WebSocketInit, WebSocketLike } from "@klein-kit/client";
import { discoverTailscaleStatus, repoIdentity } from "@klein-kit/server";
import { isSecureServerUrl, LOCAL_CONNECTION_ID } from "../shared/ipc.js";
import type { AccountsStanding } from "../shared/provider-accounts.js";
import type {
  AddServerRequest,
  ConnectionInfo,
  ConnectionStatus,
  FolderListing,
  ServerFolder,
  TailscaleDiscovery,
  TailscalePeerInfo,
  UpdateServerRequest,
  McpHostAction,
  McpHostResult,
  McpHostStatus,
  RemoteSessionSummary,
  RemoteWorkspaceUpdate,
  TranscriptMessage,
  RepoIdentity,
} from "../shared/ipc.js";
import { remoteTimeline } from "./remote-history.js";
import { requestMedia } from "./remote-media.js";
import type { SavedTimeline } from "./timelines.js";
import { Backoff } from "./backoff.js";
import { isFingerprint, normalizeFingerprint } from "./tls-identity.js";
import type { ServerRecord, WorkspaceStore } from "./store.js";

/** One session a server hosts, live or saved, as `session.list` reports it. */
export type HostedSessionInfo = Awaited<ReturnType<KleinClient["listSessions"]>>[number];

/** Normalize a remote SessionInfo into the IPC summary sent to the renderer. */
export function toRemoteSessionSummary(info: HostedSessionInfo): RemoteSessionSummary {
  return {
    sessionId: info.sessionId,
    provider: info.provider,
    status: info.status,
    createdAt: info.createdAt,
    updatedAt: info.updatedAt ?? info.createdAt,
    ...(info.resumable !== undefined ? { resumable: info.resumable } : {}),
    ...(info.cwd !== undefined ? { cwd: info.cwd } : {}),
    ...(info.projectId !== undefined ? { projectId: info.projectId } : {}),
    ...(info.projectName !== undefined ? { projectName: info.projectName } : {}),
    ...(info.title !== undefined ? { title: info.title } : {}),
    ...(info.model !== undefined ? { model: info.model } : {}),
    ...(info.permissionMode !== undefined ? { permissionMode: info.permissionMode } : {}),
    ...(info.busy !== undefined ? { busy: info.busy } : {}),
    ...(info.pendingPermissions !== undefined ? { pendingPermissions: info.pendingPermissions } : {}),
    ...(info.pinned !== undefined ? { pinned: info.pinned } : {}),
    ...(info.archived !== undefined ? { archived: info.archived } : {}),
  };
}

/** Attach after seq to pick up where the desktop history or legacy snapshot ends. */
export type HostedHistory = {
  seq: number;
  nativeSessionId?: string;
  model?: string;
  timeline?: SavedTimeline;
} & ({ messages: TranscriptMessage[] } | {
  turns: Array<{
    turnId: string;
    input?: UserInput;
    steered?: Array<{ turnId: string; input?: UserInput }>;
    reply?: string;
    error?: string;
  }>;
  activeTurnId?: string;
  activeInput?: UserInput;
  activeSteers?: Array<{ turnId: string; input?: UserInput }>;
});

/** Optional initial prompt pipelined onto session.create / session.resume (1-RTT remote start). */
export interface InitialPromptPayload {
  turnId: string;
  input: UserInput;
  options?: TurnOptions;
}

export interface WarmSessionParams {
  provider: ProviderId;
  cwd: string;
  permissionMode?: PermissionMode;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  additionalDirectories?: readonly string[];
  mcpServers?: readonly McpServerConfig[];
  onSpawn?: (pid: number) => void;
}

export interface AttachOptions {
  permissionMode?: PermissionMode;
  cursorOnly?: boolean;
}

export type CreateConnectionAgentOptions = CreateAgentOptions & {
  beforeTurnTiming?: "before-send" | "parallel";
  initialPrompt?: InitialPromptPayload;
};

export type ResumeConnectionSessionOptions = ResumeSessionOptions & {
  beforeTurnTiming?: "before-send" | "parallel";
  initialPrompt?: InitialPromptPayload;
};

/**
 * Where a session runs. The local connection uses @klein-kit/core directly;
 * remote ones drive a @klein-kit/server through @klein-kit/client, which hands
 * back objects implementing the same AgentSession interface — so everything
 * downstream of here is transport-blind.
 */
export interface Connection {
  readonly info: ConnectionInfo;
  /** The authenticated transport for host-specific capabilities. Remote only. */
  client?(keepAlive?: boolean): Promise<KleinClient>;
  detect(): Promise<ProviderStatus[]>;
  createAgent(options: CreateConnectionAgentOptions): Promise<AgentSession>;
  resumeSession(options: ResumeConnectionSessionOptions): Promise<AgentSession>;
  /** Speculatively pre-warm a provider session/daemon (best-effort, never throws). */
  warmSession(params: WarmSessionParams): Promise<boolean>;
  /**
   * Re-mirror a session still hosted elsewhere, under the same id, replaying
   * what came after `afterSeq` when the server still has it. Remote only.
   */
  attach(sessionId: string, afterSeq?: number, options?: AttachOptions): Promise<AgentSession>;
  /**
   * End a hosted session. Kept (across restarts, too) until the server has
   * it, so an offline close isn't lost with the agent left running. Remote only.
   */
  closeHosted(sessionId: string): Promise<void>;
  /** The provider's accounts on the machine; undefined when its Klein is too old to say. Remote only. */
  accounts?(provider: ProviderId): Promise<AccountsStanding | undefined>;
  /** The account that provider's chats there run on, but for those with one picked in them. Remote only. */
  preferAccount?(provider: ProviderId, account: string): Promise<void>;
  /** The permission modes the machine allows, connecting first; undefined means all. */
  permissionModes(): Promise<readonly PermissionMode[] | undefined>;
  /** Folders the machine offers for new chats (its projects or recent folders). Remote only. */
  listProjects(): Promise<ServerFolder[]>;
  /** Browse the machine's folders. Remote only: this computer uses the native picker. */
  listFolders(path?: string): Promise<FolderListing>;
  /** Create a folder; returns its path. Remote only. */
  makeFolder(parent: string, name: string): Promise<string>;
  /**
   * Each folder's git repository, in order (null: none). Undefined when the
   * machine can't say: a server too old to have fs.repo.
   */
  repos(paths: readonly string[]): Promise<Array<RepoIdentity | null> | undefined>;
  /** The server's MCP endpoint and API keys. Remote only. */
  mcpHost(action: McpHostAction): Promise<McpHostResult>;
  /** The sessions the machine hosts, live or stopped (its MCP clients' too). Remote only. */
  listSessions(): Promise<HostedSessionInfo[]>;
  /**
   * What a hosted session has said so far, read without staying attached.
   * Not for a session this app already mirrors: that would detach it. Remote only.
   */
  sessionHistory(sessionId: string): Promise<HostedHistory>;
  /** Store a file on the server machine for a remote session's prompt parts; returns its remote path. Remote only. */
  upload(name: string, data: Uint8Array): Promise<string>;
  /** Asks for a picture, video or page a reply of a hosted session shows. Remote only. */
  media?(sessionId: string, id: string): Promise<IncomingMessage>;
  /** False once removed/disposed: nothing on it will come back. */
  readonly available: boolean;
  /** Check the link now (the computer woke up): reconnect at once if it's dead. */
  check(): void;
  reconnect(): Promise<void>;
  dispose(): Promise<void>;
}

class LocalConnection implements Connection {
  readonly info: ConnectionInfo;

  constructor(label: string) {
    this.info = { id: LOCAL_CONNECTION_ID, kind: "local", label, status: "connected" };
  }

  detect(): Promise<ProviderStatus[]> {
    return detectProviders();
  }

  async createAgent(options: CreateConnectionAgentOptions): Promise<AgentSession> {
    if (options.provider === "claude") await holdClaudeModes();
    return createAgent(options as CreateAgentOptions);
  }

  async resumeSession(options: ResumeConnectionSessionOptions): Promise<AgentSession> {
    if (options.provider === "claude") await holdClaudeModes();
    return resumeSession(options as ResumeSessionOptions);
  }

  async warmSession(params: WarmSessionParams): Promise<boolean> {
    const warm = (core as unknown as { warmSession?: (opts: WarmSessionParams) => Promise<boolean> }).warmSession;
    if (typeof warm !== "function") return false;
    if (params.provider === "claude") await holdClaudeModes();
    return warm(params).catch(() => false);
  }

  async attach(): Promise<AgentSession> {
    throw new Error("local sessions cannot be reattached");
  }

  async closeHosted(): Promise<void> {
    // Local sessions are closed through their own object.
  }

  async permissionModes(): Promise<undefined> {
    return undefined;
  }

  async listProjects(): Promise<ServerFolder[]> {
    return [];
  }

  async listFolders(): Promise<FolderListing> {
    throw new Error("Folders on this computer are picked with the system dialog.");
  }

  async makeFolder(): Promise<string> {
    throw new Error("Folders on this computer are picked with the system dialog.");
  }

  async repos(paths: readonly string[]): Promise<Array<RepoIdentity | null>> {
    return Promise.all(paths.map(async (path) => (await repoIdentity(path).catch(() => undefined)) ?? null));
  }

  async mcpHost(): Promise<McpHostResult> {
    throw new Error("MCP is hosted by klein serve on one of your servers, not by this computer");
  }

  async listSessions(): Promise<HostedSessionInfo[]> {
    return [];
  }

  async sessionHistory(): Promise<HostedHistory> {
    throw new Error("Sessions on this computer are its own chats.");
  }

  async upload(): Promise<string> {
    throw new Error("Uploads are only used for remote servers.");
  }

  get available(): boolean {
    return true;
  }

  check(): void {
    // Nothing to check; the agents run in this process.
  }

  async reconnect(): Promise<void> {
    // Nothing to reconnect to; the agents run in this process.
  }

  async dispose(): Promise<void> {
    // Sessions are closed by the caller.
  }
}

/** What a chat on a server that was removed from Klein says when it's used. */
export const SERVER_REMOVED = "This chat's server was removed from Klein. Add it again under Manage connections… to continue.";

/**
 * Stands in for a server that's no longer saved, so a chat that ran there
 * says so instead of quietly resuming its remote session on this computer.
 */
class RemovedConnection implements Connection {
  readonly info: ConnectionInfo;

  constructor(id: string) {
    this.info = { id, kind: "remote", label: "Removed server", status: "closed", error: SERVER_REMOVED };
  }

  async detect(): Promise<ProviderStatus[]> {
    throw new Error(SERVER_REMOVED);
  }

  async createAgent(): Promise<AgentSession> {
    throw new Error(SERVER_REMOVED);
  }

  async resumeSession(): Promise<AgentSession> {
    throw new Error(SERVER_REMOVED);
  }

  async warmSession(): Promise<boolean> {
    return false;
  }

  async attach(): Promise<AgentSession> {
    throw new Error(SERVER_REMOVED);
  }

  async closeHosted(): Promise<void> {
    // Nothing to send it to; the server's idle timeout ends the session.
  }

  async permissionModes(): Promise<undefined> {
    throw new Error(SERVER_REMOVED);
  }

  async listProjects(): Promise<ServerFolder[]> {
    throw new Error(SERVER_REMOVED);
  }

  async listFolders(): Promise<FolderListing> {
    throw new Error(SERVER_REMOVED);
  }

  async makeFolder(): Promise<string> {
    throw new Error(SERVER_REMOVED);
  }

  async repos(): Promise<undefined> {
    return undefined;
  }

  async mcpHost(): Promise<McpHostResult> {
    throw new Error(SERVER_REMOVED);
  }

  async listSessions(): Promise<HostedSessionInfo[]> {
    throw new Error(SERVER_REMOVED);
  }

  async sessionHistory(): Promise<HostedHistory> {
    throw new Error(SERVER_REMOVED);
  }

  async upload(): Promise<string> {
    throw new Error(SERVER_REMOVED);
  }

  get available(): boolean {
    return false;
  }

  check(): void {
    // Nothing to check.
  }

  async reconnect(): Promise<void> {
    // Nothing to reconnect to.
  }

  async dispose(): Promise<void> {
    // Nothing is open.
  }
}

/**
 * Electron's main process is Node 20 — no global WebSocket, so `ws` supplies
 * one. The two-parameter form carries the token as an Authorization header
 * (not in the URL) and hands ws the client's pre-verified TLS socket when a
 * certificate fingerprint is pinned.
 */
const socketFactory = (url: string, init: WebSocketInit): WebSocketLike =>
  new WebSocket(url, init.protocols, init as WebSocket.ClientOptions) as unknown as WebSocketLike;

/** A server from before fs.list answers with an unknown-op error; say what to do about it. */
function olderServer(error: unknown, label: string): unknown {
  if (error instanceof RemoteError && /unknown op/i.test(error.message)) {
    return new Error(`${label} runs an older klein server without folder browsing. Update it and try again.`);
  }
  return error;
}

/** Why a hosted session couldn't be reattached. A server that restarted has simply forgotten it. */
export function reattachFailure(error: unknown): string {
  if (error instanceof RemoteError && error.code === "NOT_FOUND") return "The server no longer has this session.";
  return error instanceof Error ? error.message : String(error);
}

/** How long to wait between reconnect attempts when the whole client is gone. */
const RECONNECT_BACKOFF = { baseMs: 250, maxMs: 10_000 };

/** What a server that was only probed says once its link drops; it isn't retried until used. */
const DROPPED_UNUSED = "connection lost; it reconnects when you use it";
const TOKEN_UNREADABLE = "can't read the saved token: unlock the keyring and restart Klein, or add this server again";

class RemoteConnection implements Connection {
  readonly info: ConnectionInfo;

  #url: string;
  /** null: saved, but the keyring couldn't decrypt it. */
  #token: string | null;
  #fingerprint: string | undefined;
  #client: KleinClient | undefined;
  #connecting: Promise<KleinClient> | undefined;
  #onChange: (info: ConnectionInfo) => void;
  #onReconnected: () => void;
  #onWorkspaceUpdate: (update: RemoteWorkspaceUpdate) => void;
  #backoff = new Backoff(RECONNECT_BACKOFF);
  #retryTimer: ReturnType<typeof setTimeout> | undefined;
  /** Set once anything has used this connection; only then is it kept alive. */
  #wanted = false;
  /** A client has connected before, so the next successful connect is a reconnect. */
  #hadClient = false;
  #disposed = false;
  /** Bumped per connect attempt, and by #close(): a connect that finishes stale is thrown away. */
  #attempt = 0;
  /** Hosted sessions closed while the server was out of reach; saved with the server. */
  #pendingCloses: Set<string>;
  /** Of those, the closes on the wire right now. */
  #sendingCloses = new Set<string>();
  #savePendingCloses: (sessionIds: string[]) => void;

  constructor(
    record: ServerRecord,
    token: string | null,
    onChange: (info: ConnectionInfo) => void,
    onReconnected: () => void,
    savePendingCloses: (sessionIds: string[]) => void = () => undefined,
    onWorkspaceUpdate: (update: RemoteWorkspaceUpdate) => void = () => undefined,
  ) {
    this.#url = record.url;
    this.#token = token;
    this.#fingerprint = record.fingerprint;
    this.#onChange = onChange;
    this.#onReconnected = onReconnected;
    this.#onWorkspaceUpdate = onWorkspaceUpdate;
    this.#pendingCloses = new Set(record.pendingCloses ?? []);
    this.#savePendingCloses = savePendingCloses;
    this.info = {
      id: record.id,
      kind: "remote",
      label: record.label,
      url: record.url,
      ...(record.fingerprint !== undefined ? { fingerprint: record.fingerprint } : {}),
      // Connecting without the token would only get it rejected, and say so wrongly.
      ...(token === null ? { status: "blocked" as const, error: TOKEN_UNREADABLE } : { status: "closed" as const }),
    };
  }

  #setStatus(status: ConnectionStatus, error?: string): void {
    this.info.status = status;
    if (error === undefined) delete this.info.error;
    else this.info.error = error;
    this.#onChange({ ...this.info });
  }

  /**
   * Connect on first use; a failed attempt is not cached, so retrying is
   * enough. `want` is false for the launch-time probe: it shows whether the
   * server is up, but a server nothing uses isn't retried forever.
   */
  client(keepAlive = true): Promise<KleinClient> {
    return this.#ensure(keepAlive);
  }

  async #ensure(want = true): Promise<KleinClient> {
    if (this.#disposed) throw new Error("This server was removed.");
    if (this.#token === null) throw new Error(TOKEN_UNREADABLE);
    if (want) this.#wanted = true;
    if (this.#client) return this.#client;
    if (this.#connecting) return this.#connecting;
    this.#cancelRetry();
    this.#setStatus(this.#hadClient ? "reconnecting" : "connecting");
    const attempt = ++this.#attempt;
    const stale = (): boolean => this.#disposed || attempt !== this.#attempt;
    this.#connecting = connect(this.#url, {
      ...(this.#token ? { token: this.#token } : {}),
      ...(this.#fingerprint !== undefined ? { fingerprint: this.#fingerprint } : {}),
      webSocket: socketFactory,
    })
      .then((client) => {
        // Removed, or superseded by a reconnect, while this was connecting:
        // its socket would otherwise live on, reconnecting forever.
        if (stale()) {
          void client.close().catch(() => undefined);
          if (this.#disposed) throw new Error("This server was removed.");
          return this.#ensure(want);
        }
        this.#client = client;
        this.#connecting = undefined;
        this.#backoff.reset();
        if (client.permissionModes !== undefined) this.info.permissionModes = [...client.permissionModes];
        else delete this.info.permissionModes;
        if (client.maxUploadBytes !== undefined) this.info.maxUploadBytes = client.maxUploadBytes;
        else delete this.info.maxUploadBytes;
        this.#setStatus(client.state);
        client.onSessions((sessions) => {
          if (this.#client !== client) return;
          this.#onWorkspaceUpdate({
            connectionId: this.info.id,
            sessions: sessions.map(toRemoteSessionSummary),
          });
        });
        client.onProjects((projects) => {
          if (this.#client !== client) return;
          this.#onWorkspaceUpdate({
            connectionId: this.info.id,
            projects: projects.map(({ name, path }) => ({ name, path })),
          });
        });
        client.onStateChange((state, reason) => {
          // A client we already replaced or closed has nothing left to report.
          if (this.#client !== client) return;
          if (state === "reconnecting" && !this.#keepAlive()) {
            // Only probed, never used: don't keep retrying a server nobody needs.
            void this.#close(DROPPED_UNUSED);
            return;
          }
          if (state === "connected") {
            this.#flushCloses(client);
            // A restarted server may allow other modes now; the menus follow.
            if (client.permissionModes !== undefined) this.info.permissionModes = [...client.permissionModes];
            else delete this.info.permissionModes;
            if (client.maxUploadBytes !== undefined) this.info.maxUploadBytes = client.maxUploadBytes;
            else delete this.info.maxUploadBytes;
          }
          this.#setStatus(
            state,
            state === "blocked" ? (reason ?? client.lastError)?.message ?? "server rejected the token" : undefined,
          );
          if (state === "closed") {
            this.#client = undefined;
            this.#scheduleRetry();
          }
        });
        this.#flushCloses(client);
        const reconnected = this.#hadClient;
        this.#hadClient = true;
        if (reconnected) this.#onReconnected();
        return client;
      })
      .catch((error: unknown) => {
        if (stale()) throw error;
        this.#connecting = undefined;
        const message = error instanceof Error ? error.message : String(error);
        // A rejected token, a certificate that no longer matches its pin, or
        // a protocol mismatch won't fix itself by retrying.
        const code = error instanceof RemoteError ? error.code : undefined;
        const blocked = code === "UNAUTHORIZED" || code === "BAD_REQUEST";
        this.#setStatus(blocked ? "blocked" : "closed", message);
        if (!blocked) this.#scheduleRetry();
        throw error;
      });
    return this.#connecting;
  }

  /**
   * The client retries transient drops by itself; this covers the cases it
   * gives up on (a first connect that failed, a client that closed), for
   * connections something is actually using. A rejected token is final.
   */
  #scheduleRetry(): void {
    if (this.#disposed || !this.#keepAlive() || this.#retryTimer) return;
    const delay = this.#backoff.next();
    this.#retryTimer = setTimeout(() => {
      this.#retryTimer = undefined;
      void this.#ensure().catch(() => undefined);
    }, delay);
    this.#retryTimer.unref?.();
  }

  /** Something uses this server, or still owes it a close. */
  #keepAlive(): boolean {
    return this.#wanted || this.#pendingCloses.size > 0;
  }

  /** Send the closes still owed; each is dropped once the server has it, or never knew the session. */
  #flushCloses(client: KleinClient): void {
    for (const sessionId of this.#pendingCloses) {
      if (this.#sendingCloses.has(sessionId)) continue;
      this.#sendingCloses.add(sessionId);
      void client
        .request("session.close", { sessionId }, { wait: false })
        .then(
          () => this.#closeSent(sessionId),
          (error: unknown) => {
            if (error instanceof RemoteError && error.code === "NOT_FOUND") this.#closeSent(sessionId);
          },
        )
        .finally(() => this.#sendingCloses.delete(sessionId));
    }
  }

  #closeSent(sessionId: string): void {
    if (!this.#pendingCloses.delete(sessionId)) return;
    this.#savePendingCloses([...this.#pendingCloses]);
  }

  #cancelRetry(): void {
    if (this.#retryTimer) clearTimeout(this.#retryTimer);
    this.#retryTimer = undefined;
  }

  async detect(): Promise<ProviderStatus[]> {
    const client = await this.#ensure();
    return client.detect();
  }

  async createAgent(options: CreateConnectionAgentOptions): Promise<AgentSession> {
    const client = await this.#ensure();
    return (client.createAgent as (opts: CreateConnectionAgentOptions) => Promise<AgentSession>)(options);
  }

  async resumeSession(options: ResumeConnectionSessionOptions): Promise<AgentSession> {
    const client = await this.#ensure();
    return (client.resumeSession as (opts: ResumeConnectionSessionOptions) => Promise<AgentSession>)(options);
  }

  async warmSession(params: WarmSessionParams): Promise<boolean> {
    // Only warm when already connected — never trigger an unwanted dial or throw.
    const client = this.#client;
    if (client === undefined || client.state !== "connected") return false;
    const warm = (client as unknown as { warmSession?: (p: Omit<WarmSessionParams, "mcpServers" | "additionalDirectories" | "onSpawn">) => Promise<boolean> }).warmSession;
    if (typeof warm !== "function") return false;
    const wireParams = {
      provider: params.provider,
      cwd: params.cwd,
      ...(params.permissionMode !== undefined ? { permissionMode: params.permissionMode } : {}),
      ...(params.model !== undefined ? { model: params.model } : {}),
      ...(params.reasoningEffort !== undefined ? { reasoningEffort: params.reasoningEffort } : {}),
    };
    return warm(wireParams).catch(() => false);
  }

  async attach(sessionId: string, afterSeq?: number, options?: AttachOptions): Promise<AgentSession> {
    const client = await this.#ensure();
    const attachOpts: Record<string, unknown> = {
      ...(afterSeq !== undefined ? { afterSeq, cursorOnly: options?.cursorOnly ?? true } : {}),
      ...(options?.permissionMode !== undefined ? { permissionMode: options.permissionMode } : {}),
    };
    const session = await (
      client.attach as (id: string, opts: Record<string, unknown>) => ReturnType<KleinClient["attach"]>
    )(sessionId, attachOpts);
    if (session.closed) {
      // Ended while nobody watched (it is kept a while for late readers):
      // there's nothing to mirror, so don't keep it registered either.
      client.forget(session.id);
      void client.request("session.detach", { sessionId: session.id }).catch(() => undefined);
      throw new RemoteError("NOT_FOUND", "the session ended on the server");
    }
    return session;
  }

  async closeHosted(sessionId: string): Promise<void> {
    this.#pendingCloses.add(sessionId);
    this.#savePendingCloses([...this.#pendingCloses]);
    // Unreachable now: the connection keeps trying while a close is owed,
    // and sends it once it's back.
    const client = await this.#ensure(false).catch(() => undefined);
    if (client?.state === "connected") this.#flushCloses(client);
  }

  async permissionModes(): Promise<readonly PermissionMode[] | undefined> {
    return (await this.#ensure()).permissionModes;
  }

  async accounts(provider: ProviderId): Promise<AccountsStanding | undefined> {
    const found = await (await this.#ensure()).accounts(provider);
    // Only those in use there are told.
    return found && { switching: found.switching, accounts: found.accounts.map((account) => ({ ...account, provider, enabled: true })) };
  }

  async preferAccount(provider: ProviderId, account: string): Promise<void> {
    await (await this.#ensure()).preferAccount(provider, account);
  }

  async listSessions(): Promise<HostedSessionInfo[]> {
    const client = await this.#ensure();
    // Stopped ones too: attaching brings them back under their id.
    return client.listSessions({ stopped: true });
  }

  async sessionHistory(sessionId: string): Promise<HostedHistory> {
    const client = await this.#ensure();
    if (client.serverCapabilities.has("session-history")) {
      const { seq, messages, timeline } = await client.request("session.history", { sessionId });
      return {
        seq,
        messages: messages.map(({ role, text, turnId }) => ({
          role, text, ...(turnId !== undefined ? { turnId } : {}),
        })),
        ...(timeline ? { timeline: remoteTimeline(timeline) } : {}),
      };
    }
    // A plain attach, not a mirror: the chat that opens it next attaches for
    // real, after `seq`. Frames sent meanwhile are held by the client and
    // dropped by that mirror's cursor.
    const { snapshot } = await client.request("session.attach", { sessionId });
    void client.request("session.detach", { sessionId }).catch(() => undefined);
    return {
      seq: snapshot.seq,
      ...(snapshot.nativeSessionId !== undefined ? { nativeSessionId: snapshot.nativeSessionId } : {}),
      ...(snapshot.model !== undefined ? { model: snapshot.model } : {}),
      turns: snapshot.settledTurns.map((turn) => ({
        turnId: turn.turnId,
        ...(turn.input !== undefined ? { input: turn.input } : {}),
        ...(turn.steered !== undefined && turn.steered.length > 0 ? { steered: turn.steered } : {}),
        ...(turn.outcome === "completed" ? { reply: turn.result.text } : { error: turn.error.message }),
      })),
      ...(snapshot.activeTurnId !== undefined ? { activeTurnId: snapshot.activeTurnId } : {}),
      ...(snapshot.activeTurnInput !== undefined ? { activeInput: snapshot.activeTurnInput } : {}),
      ...(snapshot.activeTurnSteers !== undefined && snapshot.activeTurnSteers.length > 0
        ? { activeSteers: snapshot.activeTurnSteers }
        : {}),
    };
  }

  async upload(name: string, data: Uint8Array): Promise<string> {
    const client = await this.#ensure();
    try {
      return (await client.upload(name, data)).path;
    } catch (error) {
      if (error instanceof RemoteError && /unknown op/i.test(error.message)) {
        throw new Error(`${this.info.label} runs an older klein server without file uploads. Update it and try again.`);
      }
      throw error;
    }
  }

  media(sessionId: string, id: string): Promise<IncomingMessage> {
    if (this.#token === null) return Promise.reject(new Error(TOKEN_UNREADABLE));
    return requestMedia({ url: this.#url, token: this.#token, fingerprint: this.#fingerprint }, sessionId, id);
  }

  async listProjects(): Promise<ServerFolder[]> {
    const client = await this.#ensure();
    return (await client.request("projects.list", {})).projects.map(({ name, path }) => ({ name, path }));
  }

  async listFolders(path?: string): Promise<FolderListing> {
    const client = await this.#ensure();
    try {
      return await client.request("fs.list", path !== undefined ? { path } : {});
    } catch (error) {
      throw olderServer(error, this.info.label);
    }
  }

  async makeFolder(parent: string, name: string): Promise<string> {
    const client = await this.#ensure();
    try {
      return (await client.request("fs.mkdir", { parent, name })).path;
    } catch (error) {
      throw olderServer(error, this.info.label);
    }
  }

  async repos(paths: readonly string[]): Promise<Array<RepoIdentity | null> | undefined> {
    if (paths.length === 0) return [];
    const client = await this.#ensure();
    try {
      return (await client.request("fs.repo", { paths: [...paths] })).repos;
    } catch (error) {
      if (error instanceof RemoteError && /unknown op/i.test(error.message)) return undefined;
      throw error;
    }
  }

  async mcpHost(action: McpHostAction): Promise<McpHostResult> {
    const client = await this.#ensure().catch((error: unknown) => {
      // Only transport failures mean "unreachable"; a rejected or unreadable token says so itself.
      if (!(error instanceof RemoteError) || error.code === "UNAUTHORIZED") throw error;
      throw new Error(`Can't reach ${this.info.label}. Check that klein serve is running there.`);
    });
    // A server bound to every interface reports 0.0.0.0; show the address this app reaches it at.
    const reachable = (status: McpHostStatus): McpHostStatus => {
      const url = new URL(status.url);
      if (url.hostname !== "0.0.0.0" && url.hostname !== "[::]") return status;
      url.hostname = new URL(this.#url).hostname;
      return { ...status, url: url.toString() };
    };
    try {
      switch (action.kind) {
        case "status":
          return { status: reachable(await client.request("mcp.status", {})) };
        case "configure":
          return {
            status: reachable(
              await client.request("mcp.configure", {
                ...(action.enabled !== undefined ? { enabled: action.enabled } : {}),
                ...(action.publicUrl !== undefined ? { publicUrl: action.publicUrl } : {}),
              }),
            ),
          };
        case "create-key": {
          const { key, secret, status } = await client.request("mcp.keys.create", {
            name: action.name,
            maxMode: action.maxMode,
          });
          return { status: reachable(status), created: { key, secret } };
        }
        case "revoke-key":
          return { status: reachable(await client.request("mcp.keys.revoke", { keyId: action.keyId })) };
      }
    } catch (error) {
      if (error instanceof RemoteError && /unknown op/i.test(error.message)) {
        throw new Error(`${this.info.label} runs an older klein server without MCP. Update it and restart klein serve.`);
      }
      if (error instanceof RemoteError && /does not host MCP/i.test(error.message)) {
        throw new Error(`${this.info.label} can't host MCP. Only klein serve can, not the Klein app's mobile server.`);
      }
      throw error;
    }
  }

  get available(): boolean {
    return !this.#disposed;
  }

  /** Show at launch whether the server is up, without keeping an unused one retrying. */
  probe(): void {
    void this.#ensure(false).catch(() => undefined);
  }

  check(): void {
    if (this.#client) {
      this.#client.checkNow();
    } else if (this.#retryTimer) {
      this.#backoff.reset();
      void this.#ensure().catch(() => undefined);
    }
  }

  /**
   * A live or reconnecting client is checked rather than dropped: a ping
   * proves a healthy link without cutting every chat on it, and a reconnect
   * waiting out its backoff goes now. A blocked or closed one is replaced by
   * a fresh client (its sessions detach, still running on the server).
   */
  async reconnect(): Promise<void> {
    if (this.#connecting) {
      await this.#connecting;
      return;
    }
    const state = this.#client?.state;
    if (state === "connected" || state === "reconnecting") {
      this.#client?.checkNow();
      return;
    }
    await this.#close();
    this.#backoff.reset();
    await this.#ensure();
  }

  /**
   * Take an edited record (a rotated token, a new certificate or address).
   * A changed link is dropped and dialed again; its chats detach and are
   * reattached once it connects, the same as after a reconnect.
   */
  async reconfigure(record: ServerRecord, token: string | null): Promise<void> {
    this.info.label = record.label;
    const relink = record.url !== this.#url || token !== this.#token || record.fingerprint !== this.#fingerprint;
    if (!relink) {
      this.#onChange({ ...this.info });
      return;
    }
    this.#url = record.url;
    this.info.url = record.url;
    this.#token = token;
    this.#fingerprint = record.fingerprint;
    if (record.fingerprint !== undefined) this.info.fingerprint = record.fingerprint;
    else delete this.info.fingerprint;
    await this.#close();
    this.#backoff.reset();
    if (token === null) {
      // The keyring is locked: say so rather than dial and be refused.
      this.info.status = "blocked";
      this.info.error = TOKEN_UNREADABLE;
      this.#onChange({ ...this.info });
      return;
    }
    void this.#ensure(false).catch(() => undefined);
  }

  async dispose(): Promise<void> {
    this.#disposed = true;
    await this.#close();
  }

  async #close(error?: string): Promise<void> {
    this.#cancelRetry();
    const client = this.#client;
    this.#client = undefined;
    this.#attempt += 1; // A connect still in flight is stale now.
    this.#connecting = undefined;
    await client?.close().catch(() => undefined);
    this.#setStatus("closed", error);
  }
}

/** Owns the local connection plus one per saved server. */
export class ConnectionRegistry {
  #connections = new Map<string, Connection>();
  #store: WorkspaceStore;
  #onChange: (info: ConnectionInfo) => void;
  #onReconnected: (connectionId: string) => void;
  #onWorkspaceUpdate: (update: RemoteWorkspaceUpdate) => void;

  constructor(
    store: WorkspaceStore,
    localLabel: string,
    onChange: (info: ConnectionInfo) => void,
    onReconnected: (connectionId: string) => void = () => undefined,
    onWorkspaceUpdate: (update: RemoteWorkspaceUpdate) => void = () => undefined,
  ) {
    this.#store = store;
    this.#onChange = onChange;
    this.#onReconnected = onReconnected;
    this.#onWorkspaceUpdate = onWorkspaceUpdate;
    this.#connections.set(LOCAL_CONNECTION_ID, new LocalConnection(localLabel));
    // Probe saved servers so the lists say whether they're up, rather than
    // "not connected" for a server that's fine but hasn't been used yet.
    for (const saved of store.servers()) {
      const url = migrateSavedUrl(saved.url);
      const record =
        url === saved.url
          ? saved
          : (store.updateServer(saved.id, {
              // Unnamed, it was labeled with the old address: take the new one.
              label: saved.label === saved.url ? "" : saved.label,
              url,
              ...(saved.fingerprint !== undefined ? { fingerprint: saved.fingerprint } : {}),
            }) ?? saved);
      this.#adopt(record).probe();
    }
  }

  #adopt(record: ServerRecord): RemoteConnection {
    const connection = new RemoteConnection(
      record,
      this.#store.serverToken(record),
      this.#onChange,
      () => this.#onReconnected(record.id),
      (sessionIds) => this.#store.setPendingCloses(record.id, sessionIds),
      this.#onWorkspaceUpdate,
    );
    this.#connections.set(record.id, connection);
    return connection;
  }

  list(): ConnectionInfo[] {
    return [...this.#connections.values()].map((connection) => ({ ...connection.info }));
  }

  /** Strictly by id: for actions aimed at one server, where falling back would mislead. */
  require(id: string): Connection {
    const found = this.#connections.get(id);
    if (found === undefined) throw new Error("that server was removed");
    return found;
  }

  /**
   * A chat saved against a server that was removed gets a stand-in that
   * refuses to run anything, never this computer: its session and folder
   * live on that server.
   */
  get(id: string): Connection {
    return this.#connections.get(id) ?? new RemovedConnection(id);
  }

  add(input: AddServerRequest): ConnectionInfo {
    // The server always has one, so a blank token could only ever be rejected.
    if (!input.token.trim()) throw new Error("Paste the token klein serve printed.");
    const checked = checkServer(input, this.#store.servers());
    const record = this.#store.addServer({ ...checked, token: input.token.trim() });
    const connection = this.#adopt(record);
    // Probe immediately: the UI shows the outcome instead of waiting for use.
    void connection.detect().catch(() => undefined);
    return { ...connection.info };
  }

  /**
   * Exchange a compact Tailscale Pair Code (`XXXXX-XXXXX`) for permanent
   * credentials, save (or update in-place if the same computer is already
   * saved by fingerprint or URL), and connect immediately.
   */
  async pairWithCode(code: string, label?: string): Promise<ConnectionInfo> {
    const exchanged = await exchangePairCode(code);
    const url = normalizeServerUrl(exchanged.url);
    const fingerprint = exchanged.fingerprint ? normalizeFingerprint(exchanged.fingerprint) : undefined;
    const chosenLabel = label?.trim() || exchanged.name || url;
    const existing = this.#store.servers().find(
      (entry) => (fingerprint !== undefined && entry.fingerprint === fingerprint) || entry.url === url,
    );
    if (existing !== undefined) {
      return this.update({
        id: existing.id,
        label: chosenLabel,
        url,
        token: exchanged.token,
        ...(fingerprint !== undefined ? { fingerprint } : {}),
      });
    }
    return this.add({
      label: chosenLabel,
      url,
      token: exchanged.token,
      ...(fingerprint !== undefined ? { fingerprint } : {}),
    });
  }

  /**
   * Discover computers on the user's Tailscale network and probe online peers
   * in parallel to see which ones are currently running Klein Remote.
   */
  async discoverTailscalePeers(): Promise<TailscaleDiscovery> {
    const status = await discoverTailscaleStatus();
    const peers: TailscalePeerInfo[] = await Promise.all(
      status.peers.map(async (peer): Promise<TailscalePeerInfo> => {
        if (!peer.online) {
          return { ...peer, kleinRunning: false };
        }
        const health = await probeKleinPeer(peer.ip, DEFAULT_PORT, 800);
        return {
          ...peer,
          kleinRunning: health !== undefined,
          ...(health?.hostName !== undefined ? { kleinHostName: health.hostName } : {}),
          ...(health?.pairCodeActive !== undefined ? { pairCodeActive: health.pairCodeActive } : {}),
        };
      }),
    );
    peers.sort((a, b) => {
      if (a.kleinRunning !== b.kleinRunning) return a.kleinRunning ? -1 : 1;
      if (a.online !== b.online) return a.online ? -1 : 1;
      return a.hostName.localeCompare(b.hostName);
    });
    return {
      running: status.running,
      cliAvailable: status.cliAvailable,
      ...(status.selfIp !== undefined ? { selfIp: status.selfIp } : {}),
      ...(status.selfHostName !== undefined ? { selfHostName: status.selfHostName } : {}),
      ...(status.tailnetName !== undefined ? { tailnetName: status.tailnetName } : {}),
      peers,
    };
  }

  /** Edit a saved server in place: its id, and with it every chat and folder on it, stays. */
  async update(input: UpdateServerRequest): Promise<ConnectionInfo> {
    const connection = this.#connections.get(input.id);
    if (!(connection instanceof RemoteConnection)) throw new Error("That server is no longer saved.");
    const checked = checkServer(input, this.#store.servers().filter((entry) => entry.id !== input.id));
    const token = input.token?.trim();
    const record = this.#store.updateServer(input.id, { ...checked, ...(token ? { token } : {}) });
    if (record === undefined) throw new Error("That server is no longer saved.");
    await connection.reconfigure(record, this.#store.serverToken(record));
    return { ...connection.info };
  }

  async remove(id: string): Promise<void> {
    if (id === LOCAL_CONNECTION_ID) return;
    const connection = this.#connections.get(id);
    this.#connections.delete(id);
    this.#store.removeServer(id);
    await connection?.dispose();
  }

  async reconnect(id: string): Promise<void> {
    await this.#connections.get(id)?.reconnect();
  }

  /** After sleep or a screen unlock: links may have died while nothing could notice. */
  checkAll(): void {
    for (const connection of this.#connections.values()) connection.check();
  }

  async disposeAll(): Promise<void> {
    await Promise.all([...this.#connections.values()].map((entry) => entry.dispose()));
  }
}

/**
 * Check what the Connections form sent and make it canonical: the address
 * normalized (a missing port is klein serve's), a pin only on wss:// and
 * well formed, and no second entry for an
 * address that's already saved. Throws what to fix, in the form's words.
 */
export function checkServer(
  input: { label: string; url: string; fingerprint?: string },
  others: readonly ServerRecord[],
): { label: string; url: string; fingerprint?: string } {
  const url = normalizeServerUrl(input.url);
  const host = new URL(url).hostname;
  if (!isTailscaleHost(host) && !isLoopbackHost(host)) {
    throw new Error(
      "Klein Remote requires Tailscale. Enter a Pair Code, a Tailscale IP (100.64.0.0/10), or a *.ts.net hostname.",
    );
  }
  const fingerprint = input.fingerprint?.trim();
  if (fingerprint) {
    if (!isSecureServerUrl(url)) throw new Error("A certificate fingerprint only applies to wss:// servers.");
    if (!isFingerprint(fingerprint)) throw new Error("The fingerprint must be a SHA-256 hash: 64 hex digits.");
  }
  const twin = others.find((entry) => entry.url === url);
  if (twin !== undefined) throw new Error(`That server is already added, as ${twin.label}.`);
  return {
    label: input.label.trim() || url,
    url,
    ...(fingerprint ? { fingerprint: normalizeFingerprint(fingerprint) } : {}),
  };
}

/**
 * Addresses saved before they were normalized dialed the scheme's default
 * port when they named none (80, or 443 for a server behind a TLS proxy),
 * never 12199: name that port, so what worked keeps working.
 */
export function migrateSavedUrl(url: string): string {
  const trimmed = url.trim();
  const schemed = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `ws://${trimmed}`;
  const start = schemed.indexOf("://") + 3;
  const authority = schemed.slice(start).split(/[/?#]/)[0] ?? "";
  const pinned = /:\d+$/.test(authority)
    ? schemed
    : `${schemed.slice(0, start + authority.length)}:${isSecureServerUrl(schemed) ? 443 : 80}${schemed.slice(start + authority.length)}`;
  try {
    return normalizeServerUrl(pinned);
  } catch {
    return url; // Unusable either way; its connect error says so.
  }
}
