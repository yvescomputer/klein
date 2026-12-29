import type { AgentEvent, AgentSession, PermissionRequest, UserInput } from "@klein-kit/core";
import { OpError, SessionHost } from "@klein-kit/server";
import type { KleinServerOptions, SessionSource } from "@klein-kit/server";
import { remoteText, remoteTimeline } from "./remote-history.js";
import type { SavedTimeline } from "./timelines.js";
import type { ChatRecord } from "./store.js";
import type { ComputerEvent, ComputerPrompt, Project, PromptAnswer, TranscriptMessage } from "../shared/ipc.js";

type SettledTurn = ReturnType<SessionHost["snapshot"]>["settledTurns"][number];
type SessionInfo = ReturnType<SessionSource["list"]>[number];
type ThreadChanges = Parameters<NonNullable<SessionSource["update"]>>[1];

type ProjectInfo = ReturnType<NonNullable<KleinServerOptions["suggestedProjects"]>>[number];

/**
 * This computer's projects as the sidebar lists them, for a phone to list
 * them the same way: pinned ones first, each part in the order the user
 * dragged them into, and any that order doesn't name yet after it.
 */
export function projectsForPhones(projects: readonly Project[], savedOrder: readonly string[] = []): ProjectInfo[] {
  const local = projects.filter((project) => project.connectionId === undefined);
  const place = new Map(savedOrder.map((id, index) => [id, index]));
  const at = (project: Project) => place.get(project.id) ?? Number.MAX_SAFE_INTEGER;
  // The sort is stable: projects the order doesn't name keep the store's order.
  return [...local]
    .sort((a, b) => Number(b.pinned === true) - Number(a.pinned === true) || at(a) - at(b))
    .map((project) => ({
      name: project.name,
      path: project.path,
      id: project.id,
      ...(project.pinned === true ? { pinned: true } : {}),
    }));
}

const COMPUTER_REQUEST_PREFIX = "klein-computer:";
const COMPUTER_HANDOFF_KEY_PREFIX = "klein-computer-handoff:";

const ACTION_CATEGORY_LABELS: Record<string, string> = {
  delete: "Deletes something",
  send: "Sends or posts",
  pay: "Pays or buys",
  submit: "Submits final work",
  install: "Installs software",
  settings: "Changes settings",
  credentials: "Uses credentials",
  other: "A risky step",
};

function computerRequest(prompt: ComputerPrompt): PermissionRequest | undefined {
  const base = { id: COMPUTER_REQUEST_PREFIX + prompt.id, requiresUserInteraction: true };
  const question = (
    title: string,
    text: string,
    options: { label: string; description?: string }[],
    detail?: string,
  ): PermissionRequest => ({
    ...base, kind: "question", title,
    ...(detail !== undefined ? { detail } : {}),
    questions: [{ id: "decision", question: text, options }],
  });
  switch (prompt.kind) {
    case "handoff":
    case "screen":
      // The user needs the computer's app, browser or screen to finish the step.
      return undefined;
    case "action": {
      const category = ACTION_CATEGORY_LABELS[prompt.category] ?? "A risky step";
      const target = prompt.app?.name ? `${category} in ${prompt.app.name}` : category;
      const detail = [target, prompt.summary, prompt.tab?.title, prompt.tab?.url].filter(Boolean).join("\n");
      return {
        ...base, kind: "other", title: `${prompt.summary.replace(/[.?!]$/, "")}?`, detail,
        ...(prompt.preview !== undefined ? { preview: prompt.preview } : {}),
      };
    }
    case "access": {
      const options = prompt.persistable === false
        ? [{ label: "Allow for this chat" }]
        : [
            { label: "Allow for this chat" },
            { label: "Always allow", description: "Saved in Klein Settings > Computer use" },
          ];
      return question(
        `Let the agent use ${prompt.app.name}?`,
        prompt.scope === "agent" ? "The agent uses its own copy of the app." : "The agent acts in your app.",
        options,
        [prompt.warning, prompt.detail].filter(Boolean).join("\n"),
      );
    }
    case "site":
      return question(
        `Let the agent use ${prompt.site}?`,
        "The agent uses this site in your browser, signed in as you.",
        [
          { label: "Allow for this chat" },
          { label: "Always allow", description: "Saved in Klein Settings > Computer use" },
        ],
        prompt.title ? `${prompt.title}\n${prompt.url}` : prompt.url,
      );
    case "enable":
      return question(
        "Turn on Klein Computer?",
        "The agent can request access to your apps or browser. You can turn it off in Settings.",
        [{ label: "Turn on Klein Computer" }],
      );
  }
}

export interface DesktopSessionsOptions {
  chats(): ChatRecord[];
  projects(): Project[];
  /** Optional O(1) lookup helpers to avoid linear scans over all chats/projects. */
  chat?(id: string): ChatRecord | undefined;
  chatProject?(chat: ChatRecord): Project | undefined;
  readTimeline?(chat: ChatRecord): Promise<SavedTimeline | undefined>;
  /** Looks for media of replies saved before they kept it, and adds it to the transcript. */
  restoreMedia?(chat: ChatRecord): Promise<void>;
  start(chat: ChatRecord): Promise<AgentSession>;
  /** A phone is about to use a running chat: its agent isn't idle from here on. */
  used?(chatId: string): void;
  create: SessionSource["create"];
  warmSession?: NonNullable<SessionSource["warmSession"]>;
  prompt: NonNullable<SessionSource["prompt"]>;
  replaceQueued?: NonNullable<SessionSource["replaceQueued"]>;
  handoff?: NonNullable<SessionSource["handoff"]>;
  setModel: NonNullable<SessionSource["setModel"]>;
  setPermissionMode: NonNullable<SessionSource["setPermissionMode"]>;
  answerComputerPrompt?(chatId: string, promptId: string, answer: PromptAnswer): boolean;
  /** What phones may do to a thread; each goes through the same code as the desktop's own menu. */
  threadActions?: NonNullable<SessionSource["threadActions"]>;
  update?(chat: ChatRecord, changes: ThreadChanges): Promise<void>;
  delete?(chat: ChatRecord): Promise<void>;
  /** The new chat, carrying on from the whole conversation. */
  fork?(chat: ChatRecord): Promise<ChatRecord>;
}

/** A transport read model over the workspace, never a second owner of its agents. */
export class DesktopSessions implements SessionSource {
  readonly #options: DesktopSessionsOptions;
  readonly #hosts = new Map<string, SessionHost>();
  /** Last sequence number seen for chats whose ended SessionHost was retired, keeping cursors monotonic. */
  readonly #lastSeq = new Map<string, number>();
  readonly #opening = new Map<string, Promise<SessionHost>>();
  readonly #handoffs = new Set<string>();
  /** Per chat, in-flight or completed pass restoring older replies' media. */
  readonly #media = new Map<string, Promise<void>>();
  readonly #mediaDone = new Set<string>();
  readonly #listeners = new Set<(urgent?: boolean) => void>();

  constructor(options: DesktopSessionsOptions) {
    this.#options = options;
    this.threadActions = options.threadActions ?? [];
  }

  readonly threadActions: NonNullable<SessionSource["threadActions"]>;

  onChange(listener: (urgent?: boolean) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  notifyChanged(urgent = false): void {
    for (const listener of [...this.#listeners]) listener(urgent);
  }

  list(): ReturnType<SessionSource["list"]> {
    const projects = new Map(this.#options.projects().map((project) => [project.id, project]));
    return this.#options.chats().flatMap((chat) => {
      const project = projects.get(chat.projectId) ?? this.#options.chatProject?.(chat);
      return project === undefined ? [] : [this.#info(chat, project)];
    });
  }

  #info(chat: ChatRecord, project: Project): SessionInfo {
    const host = this.#hosts.get(chat.id);
    const hostInfo = host?.info();
    return {
      ...hostInfo,
      sessionId: chat.id,
      provider: chat.provider,
      status: host?.live ? "live" as const : "ended" as const,
      resumable: true,
      createdAt: chat.createdAt,
      // Between turns a thread is as old as its last message. Its agent's
      // own events (starting up because a phone opened it, settings, usage)
      // aren't activity, and mustn't move it up the list.
      updatedAt: hostInfo?.busy === true ? Math.max(chat.updatedAt, hostInfo.updatedAt ?? 0) : chat.updatedAt,
      cwd: chat.execution?.cwd ?? chat.worktree?.path ?? project.path,
      projectId: project.id,
      projectName: project.name,
      title: chat.title,
      lastSeq: host?.lastSeq ?? this.#lastSeq.get(chat.id) ?? 0,
      ...(chat.model !== undefined ? { model: chat.model } : {}),
      ...(chat.mode !== undefined && hostInfo?.permissionMode === undefined ? { permissionMode: chat.mode } : {}),
      ...(chat.pinned === true ? { pinned: true } : {}),
      ...(chat.archived === true ? { archived: true } : {}),
      ...(chat.startedBy !== undefined ? { startedBy: chat.startedBy } : {}),
    };
  }

  #findChat(id: string): ChatRecord | undefined {
    return this.#options.chat ? this.#options.chat(id) : this.#options.chats().find((chat) => chat.id === id);
  }

  #findProject(chat: ChatRecord): Project | undefined {
    return this.#options.chatProject ? this.#options.chatProject(chat) : this.#options.projects().find((project) => project.id === chat.projectId);
  }

  /** A listed chat and its project, or NOT_FOUND: the same reach as `get`. */
  #listed(id: string): { chat: ChatRecord; project: Project } {
    const chat = this.#findChat(id);
    const project = chat !== undefined ? this.#findProject(chat) : undefined;
    if (chat === undefined || project === undefined) throw new OpError("NOT_FOUND", `unknown session "${id}"`);
    return { chat, project };
  }

  history: NonNullable<SessionSource["history"]> = async (id) => {
    const listed = this.#listed(id);
    const saved = await this.#options.readTimeline?.(listed.chat).catch(() => undefined);
    // Sample the transcript and cursor together after disk I/O. A cold host
    // starts at the same initial sequence bind() will give it.
    const { chat } = this.#listed(id);
    const host = this.#hosts.get(id);
    const replay = host?.live ? host.activeReplay() : undefined;
    const seq = host?.live ? host.lastSeq : (host?.lastSeq ?? this.#lastSeq.get(id) ?? 0) + 1;
    const active = replay ? chat.transcript.findLastIndex((m) => m.turnId === replay.turnId && m.role === "user") : -1;
    // Keep the active prompt visible during startup. Its steers and output
    // will follow in their original order through the event stream.
    const transcript = active < 0 ? chat.transcript : chat.transcript.slice(0, active + 1);
    const messages = transcript.map((m) => ({
      role: m.role, text: remoteText(m), ...(m.turnId !== undefined ? { turnId: m.turnId } : {}),
    }));
    const timeline = saved && remoteTimeline(saved);
    if (timeline && replay) {
      const start = timeline.items.findIndex((item) => item.kind === "user" && item.turnId === replay.turnId);
      if (start >= 0) timeline.items.length = start;
    }
    return { seq: replay?.afterSeq ?? seq, messages, ...(timeline ? { timeline } : {}) };
  };

  update: NonNullable<SessionSource["update"]> = async (id, changes) => {
    const { chat, project } = this.#listed(id);
    if (this.#options.update === undefined) throw new OpError("BAD_REQUEST", "threads can't be changed here");
    await this.#options.update(chat, changes);
    // The store changes its record in place, unless the change replaced it.
    return this.#info(this.#findChat(id) ?? chat, project);
  };

  delete: NonNullable<SessionSource["delete"]> = async (id) => {
    const { chat } = this.#listed(id);
    if (this.#options.delete === undefined) throw new OpError("BAD_REQUEST", "threads can't be deleted here");
    await this.#options.delete(chat);
    this.forget(id);
  };

  /** Drop any host, cursor and media-restore bookkeeping for a deleted chat. */
  forget(id: string): void {
    const host = this.#hosts.get(id);
    if (host !== undefined) {
      this.#hosts.delete(id);
      host.dispose();
    }
    this.#lastSeq.delete(id);
    this.#media.delete(id);
    this.#mediaDone.delete(id);
  }

  fork: NonNullable<SessionSource["fork"]> = async (id) => {
    const { chat, project } = this.#listed(id);
    if (this.#options.fork === undefined) throw new OpError("BAD_REQUEST", "threads can't be forked here");
    const fork = await this.#options.fork(chat);
    return this.#info(fork, this.#findProject(fork) ?? project);
  };

  get(id: string): SessionHost | undefined {
    // A removed project or deleted chat must stop being reachable immediately.
    const chat = this.#findChat(id);
    if (chat === undefined || this.#findProject(chat) === undefined) return undefined;
    return this.#hosts.get(id);
  }

  open(id: string): Promise<SessionHost> {
    const host = this.get(id);
    if (host?.live) {
      this.#options.used?.(id);
      return Promise.resolve(host);
    }
    const pending = this.#opening.get(id);
    if (pending !== undefined) return pending;
    const chat = this.#findChat(id);
    if (chat === undefined || this.#findProject(chat) === undefined) {
      return Promise.reject(new OpError("NOT_FOUND", `unknown session "${id}"`));
    }
    const opening = this.#options.start(chat).then(async (session) => {
      const host = this.bind(chat, session);
      await this.#media.get(id);
      return host;
    })
      .finally(() => this.#opening.delete(id));
    this.#opening.set(id, opening);
    return opening;
  }

  create: SessionSource["create"] = (...args) => this.#options.create(...args);
  warmSession: NonNullable<SessionSource["warmSession"]> = async (params) =>
    this.#options.warmSession ? this.#options.warmSession(params) : false;
  prompt: NonNullable<SessionSource["prompt"]> = (host, params) => {
    if (host.hasAcceptedTurn(params.turnId)) return Promise.resolve({ turnId: params.turnId, deduped: true });
    this.#options.used?.(host.id);
    return this.#options.prompt(host, params);
  };
  replaceQueued: NonNullable<SessionSource["replaceQueued"]> = (host, turnId, input) =>
    this.#options.replaceQueued ? this.#options.replaceQueued(host, turnId, input) : host.replaceQueued(turnId, input);

  handoff: NonNullable<SessionSource["handoff"]> = async (host, params) => {
    if (!this.#options.handoff || !this.threadActions.includes("handoff")) {
      throw new OpError("BAD_REQUEST", "This computer doesn't support context handoffs.");
    }
    if (host.hasAcceptedTurn(params.turnId)) return { turnId: params.turnId, deduped: true };
    if (this.get(params.sessionId) !== host || !host.live || host.session.provider !== params.from) {
      throw new OpError("BAD_REQUEST", "This chat or its agent changed. Pick the new agent again.");
    }
    return this.#options.handoff(host, params);
  };

  setModel: NonNullable<SessionSource["setModel"]> = (host, model) => this.#options.setModel(host, model);
  setPermissionMode: NonNullable<SessionSource["setPermissionMode"]> = (host, mode) => this.#options.setPermissionMode(host, mode);

  bind(chat: ChatRecord, session: AgentSession): SessionHost {
    const old = this.#hosts.get(chat.id);
    if (old?.session === session) return old;
    // A provider change keeps attached phones on this thread. Reopening a
    // stopped session still needs a fresh host and a new snapshot below.
    if (old?.live && old.session.provider !== session.provider) {
      old.rebind(session, {
        ...(chat.model !== undefined ? { model: chat.model } : {}),
        ...(chat.mode !== undefined ? { permissionMode: chat.mode } : {}),
      });
      return old;
    }
    old?.dispose();
    const cwd = chat.execution?.cwd ?? chat.worktree?.path ?? this.#findProject(chat)?.path;
    const host = new SessionHost(session, {
      maxBufferedEvents: 5000,
      maxSettledTurns: 100,
      retainClosedMs: 0,
      idleSessionTimeoutMs: 0,
    }, {
      id: chat.id,
      ...(cwd && { cwd }),
      externalEvents: true,
      respondPermission: (request, response) => {
        if (!request.id.startsWith(COMPUTER_REQUEST_PREFIX)) return false;
        if (response.behavior !== "allow" && response.behavior !== "deny") {
          throw new OpError("BAD_REQUEST", "invalid approval decision");
        }
        const options = request.questions?.[0]?.options.map((option) => option.label) ?? [];
        const picked = response.answers?.["decision"]?.[0];
        if (response.behavior === "allow" && options.length > 0 && (picked === undefined || !options.includes(picked))) {
          throw new OpError("BAD_REQUEST", "choose an approval option");
        }
        const answer: PromptAnswer =
          response.behavior === "deny"
            ? "deny"
            : picked === "Always allow"
              ? "always"
              : picked === "Allow for this chat"
                ? "chat"
                : "allow";
        if (!this.#options.answerComputerPrompt?.(chat.id, request.id.slice(COMPUTER_REQUEST_PREFIX.length), answer)) {
          throw new OpError("NOT_FOUND", "computer approval is no longer pending");
        }
        return true;
      },
      createdAt: chat.createdAt,
      updatedAt: chat.updatedAt,
      title: chat.title,
      ...(chat.model !== undefined ? { model: chat.model } : {}),
      ...(chat.mode !== undefined ? { permissionMode: chat.mode } : {}),
      settledTurns: savedTurns(chat.id, chat.transcript),
      onListChange: (urgent) => this.notifyChanged(urgent),
      // No buffer covers the seeded transcript: the first attach must use
      // its snapshot. Replacement agents also invalidate the previous cursor.
      initialSeq: (old?.lastSeq ?? this.#lastSeq.get(chat.id) ?? 0) + 1,
    }, (retired) => {
      if (this.#hosts.get(chat.id) !== retired) return;
      this.#lastSeq.set(chat.id, retired.lastSeq);
      this.#hosts.delete(chat.id);
      retired.dispose();
    });
    this.#hosts.set(chat.id, host);
    this.#restoreMedia(chat);
    this.notifyChanged(true);
    return host;
  }

  #restoreMedia({ id, transcript }: ChatRecord): void {
    if (this.#mediaDone.has(id) || this.#media.has(id) || !this.#options.restoreMedia) return;
    if (!transcript.some((message) => message.role === "assistant" && message.turnId !== undefined && !message.media)) return;
    const restoring = this.#options.restoreMedia(this.#findChat(id)!).then(() => {
      const chat = this.#findChat(id);
      if (chat === undefined) return;
      this.#hosts.get(id)?.restoreMedia(new Map(savedTurns(id, chat.transcript).flatMap((turn) =>
        turn.outcome === "completed" && turn.result.media ? [[turn.turnId, turn.result.media] as const] : [])));
    }).catch(() => undefined).finally(() => {
      if (this.#media.get(id) === restoring) {
        this.#media.delete(id);
        this.#mediaDone.add(id);
      }
    });
    this.#media.set(id, restoring);
  }

  receive(chatId: string, session: AgentSession, event: AgentEvent, input?: UserInput): void {
    const host = this.#hosts.get(chatId);
    if (host?.session === session) host.receive(event, input);
  }

  computerEvent(event: ComputerEvent): void {
    if (event.type !== "prompt" && event.type !== "prompt-closed") return;
    const host = this.get(event.type === "prompt" ? event.prompt.chatId : event.chatId);
    if (!host?.live) return;
    const base = { provider: host.session.provider, sessionId: host.session.id, timestamp: Date.now(), raw: undefined };
    if (event.type === "prompt") {
      if (event.prompt.kind === "handoff" || event.prompt.kind === "screen") {
        this.#handoffs.add(event.prompt.id);
        host.receive({
          ...base,
          type: "notice",
          level: "warning",
          key: COMPUTER_HANDOFF_KEY_PREFIX + event.prompt.id,
          message: `Waiting on ${event.prompt.kind === "screen" ? event.prompt.computerName : "your computer"}: ${event.prompt.reason}`,
        });
        return;
      }
      const request = computerRequest(event.prompt);
      if (request !== undefined) host.receive({ ...base, type: "permission.requested", request });
    } else {
      if (this.#handoffs.delete(event.id)) {
        host.receive({
          ...base,
          type: "notice",
          level: "info",
          key: COMPUTER_HANDOFF_KEY_PREFIX + event.id,
          message: event.answer === "done" ? "Handed back on the computer." : "Computer handoff closed.",
        });
        return;
      }
      const requestId = COMPUTER_REQUEST_PREFIX + event.id;
      const pending = host.snapshot().pendingPermissions.find((request) => request.id === requestId);
      if (pending === undefined) return;
      const behavior = event.answer === "closed" ? "canceled" : event.answer === "deny" ? "deny" : "allow";
      const answers =
        pending.kind === "question" && behavior === "allow"
          ? {
              decision: [
                event.answer === "always"
                  ? "Always allow"
                  : event.answer === "chat"
                    ? "Allow for this chat"
                    : (pending.questions?.[0]?.options[0]?.label ?? "Allowed"),
              ],
            }
          : undefined;
      host.receive({
        ...base,
        type: "permission.resolved",
        requestId,
        behavior,
        ...(answers !== undefined ? { answers } : {}),
      });
    }
  }
}

/** Stable ids let reconnect snapshots merge the saved transcript without duplicates. */
export function savedTurns(chatId: string, transcript: readonly TranscriptMessage[]): SettledTurn[] {
  const turns: SettledTurn[] = [];
  for (const [index, message] of transcript.entries()) {
    const turn = turns.at(-1);
    if (message.role === "assistant" && turn?.outcome === "completed" && turn.result.text === "") {
      turn.result.text = message.text;
      if (message.media) turn.result.media = message.media;
      continue;
    }
    const turnId = message.turnId ?? `${chatId}:saved:${index}`;
    turns.push({
      turnId,
      outcome: "completed",
      ...(message.role === "user" ? { input: transcriptInput(message) } : {}),
      ...(message.role === "user" && message.handoff !== undefined ? { handoff: message.handoff } : {}),
      result: {
        turnId, text: message.role === "assistant" ? message.text : "", stopReason: "completed", filesChanged: [],
        ...(message.media ? { media: message.media } : {}),
      },
    });
  }
  return turns;
}

export function transcriptInput(message: TranscriptMessage): UserInput {
  if (!message.attachments?.length) return message.text;
  return [
    { type: "text", text: message.text },
    ...message.attachments.map((file) => ({ type: file.kind, path: file.path })),
  ];
}
