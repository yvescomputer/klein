import type { AgentEvent, AgentSession, PermissionMode, ProviderId, ReasoningEffort } from "@klein-kit/core";
import { resultOnly } from "@klein-kit/core";
import type { SideOpened, TranscriptMessage } from "../shared/ipc.js";
import { PROVIDER_LABELS, allowedMode } from "../shared/ipc.js";
import { unseen } from "../shared/unseen-events.js";
import type { Connection } from "./connections.js";
import { withDeadline } from "./deadline.js";
import { conversationBlock } from "./handoff.js";

/*
 * Side questions: a copy of a chat that answers questions about it, in a
 * window over it, while the chat itself goes on untouched. Claude Code and
 * Codex fork the chat's own session, so the copy has everything its agent
 * has (files read, tool output); other agents, and chats on a server, get
 * a new session handed the conversation as text. Either way the copy is
 * kept current: each question carries what the chat said since the last.
 * Nothing of it is saved, here or in the agent's history.
 */

/** What the copy is told, on top of the agent's own instructions. */
export const SIDE_INSTRUCTIONS = `Side-question copy of this conversation (the main chat never sees this).
- Answer briefly from context; read files only if needed.
- Read-only: make no edits, mutating commands, or main-task work; say if it belongs in the main chat.`;

/**
 * The instructions again, at the head of the first question: a forked Codex
 * thread keeps its own and drops new ones, and a copy has to know it is one
 * before the conversation it inherits sends it back to work.
 */
const SIDE_RULES = `<side-question>\n${SIDE_INSTRUCTIONS}\n</side-question>\n\n`;

/** Shown in the side chat when its agent asked to do something and was turned down. */
const TURNED_DOWN = "Side chats can't change anything, so that was turned down. Ask for it in the chat itself.";

/** Said to the agent when it asks to do something a side question can't. */
const DENIED =
  "Read-only side question: cannot edit or run mutating commands. Answer from context/reads and note what belongs in the main chat.";

/** How much of a conversation a copy without the session is handed, and how much news each question carries. */
const CONTEXT_CHARS = 24_000;
const NEWS_CHARS = 12_000;

/** Agents whose sessions fork natively; core refuses the rest. */
const FORKABLE = new Set<ProviderId>(["claude", "codex"]);

/** The chat a side question is about, as the copy needs it. */
export interface SideSource {
  connection: Connection;
  provider: ProviderId;
  cwd: string;
  additionalDirectories: readonly string[];
  /** The model the user picked for the chat, if any; otherwise the agent's default. */
  model?: string;
  /** The provider account the chat runs on. */
  account?: string;
  effort?: ReasoningEffort;
  fastMode?: boolean;
  /** The chat's session, to fork; undefined when it has none to resume. */
  nativeSessionId?: string;
  transcript: readonly TranscriptMessage[];
}

export interface SideDeps {
  /** The chat as it is now; throws when it can't be asked about. */
  source(chatId: string): Promise<SideSource>;
  /** The chat's messages as they are now, for what it said since. */
  transcript(chatId: string): readonly TranscriptMessage[] | undefined;
  send(sideId: string, event: AgentEvent): void;
  startTimeoutMs: number;
  /** Codex config for a local copy (e.g. plugins it must not use). */
  codexConfig?: Record<string, unknown>;
}

interface Side {
  chatId: string;
  session: AgentSession;
  fastMode?: boolean;
  /** The chat's messages the copy already knows. */
  seen: number;
  /** What goes ahead of the first question: the rules, and for a copy without the session, the conversation. */
  context: string | undefined;
}

export class SideQuestions {
  readonly #sides = new Map<string, Side>();
  /** Side ids being opened, each by its latest open: a close, or a newer open, that comes first wins. */
  readonly #opening = new Map<string, symbol>();

  constructor(private readonly deps: SideDeps) {}

  get openCount(): number {
    return this.#sides.size + this.#opening.size;
  }

  /** Start the copy of `chatId` that `sideId` asks; replaces one already open under that id. */
  async open(sideId: string, chatId: string): Promise<SideOpened> {
    const attempt = Symbol(sideId);
    this.#opening.set(sideId, attempt);
    const previous = this.#sides.get(sideId);
    this.#sides.delete(sideId);
    try {
      await previous?.session.close().catch(() => undefined);
      const source = await this.deps.source(chatId);
      const local = source.connection.info.kind === "local";
      // Claude Code's read-only mode is plan mode, which talks in plans; it
      // asks instead, and every ask is turned down below.
      const wanted: PermissionMode = local && source.provider === "claude" ? "ask" : "read-only";
      const permissionMode = allowedMode(await source.connection.permissionModes(), wanted);
      const options = {
        provider: source.provider,
        cwd: source.cwd,
        ...(source.additionalDirectories.length > 0 ? { additionalDirectories: [...source.additionalDirectories] } : {}),
        permissionMode,
        systemPrompt: SIDE_INSTRUCTIONS,
        mcpServers: [],
        ...(source.model !== undefined ? { model: source.model } : {}),
        ...(local && source.account !== undefined ? { account: source.account } : {}),
        ...(source.effort !== undefined ? { reasoningEffort: source.effort } : {}),
        ...(FORKABLE.has(source.provider)
          ? {
              providerOptions: {
                ephemeral: true,
                ...(local && source.provider === "codex" && this.deps.codexConfig !== undefined
                  ? { config: this.deps.codexConfig }
                  : {}),
              },
            }
          : {}),
      };
      const label = PROVIDER_LABELS[source.provider];
      const timedOut = `${label} didn't start within ${this.deps.startTimeoutMs / 1000} seconds.`;
      const start = (work: Promise<AgentSession>) =>
        withDeadline(work, this.deps.startTimeoutMs, timedOut, (late) => void late.close().catch(() => undefined));

      let session: AgentSession | undefined;
      // A server may run an older Klein that would resume the chat's own
      // session instead of forking it: there, the copy starts afresh.
      if (local && source.nativeSessionId !== undefined && FORKABLE.has(source.provider)) {
        session = await start(
          source.connection.resumeSession({ ...options, sessionId: source.nativeSessionId, fork: true }),
        ).catch(() => {
          console.warn("Could not fork the chat's session for a side question; handing it the conversation instead.");
          return undefined;
        });
      }
      const native = session !== undefined;
      session ??= await start(source.connection.createAgent(options));
      if (this.#opening.get(sideId) !== attempt) {
        void session.close().catch(() => undefined);
        throw new Error("The side chat was closed.");
      }
      const side: Side = {
        chatId,
        session,
        ...(source.fastMode !== undefined ? { fastMode: source.fastMode } : {}),
        seen: source.transcript.length,
        context: SIDE_RULES + (native ? "" : (contextText(source.transcript) ?? "")),
      };
      this.#sides.set(sideId, side);
      this.#pump(sideId, side);
      return { provider: source.provider, native };
    } finally {
      if (this.#opening.get(sideId) === attempt) this.#opening.delete(sideId);
    }
  }

  /** Ask the copy `text`, with whatever the chat said since it last heard. */
  ask(sideId: string, text: string): void {
    const side = this.#sides.get(sideId);
    if (side === undefined) throw new Error("This side chat has ended.");
    const latest = this.deps.transcript(side.chatId) ?? [];
    const news = latest.length > side.seen ? latest.slice(side.seen) : [];
    side.seen = latest.length;
    const prompt = sidePrompt(text, side.context, news);
    side.context = undefined;
    // A failed turn says so through its events; the rejection itself goes nowhere.
    const options = side.fastMode !== undefined ? { fastMode: side.fastMode } : undefined;
    void resultOnly(side.session.prompt(prompt, options)).catch(() => undefined);
  }

  async stop(sideId: string): Promise<void> {
    await this.#sides.get(sideId)?.session.interrupt().catch(() => undefined);
  }

  async close(sideId: string): Promise<void> {
    this.#opening.delete(sideId);
    const side = this.#sides.get(sideId);
    if (side === undefined) return;
    this.#sides.delete(sideId);
    await side.session.close().catch(() => undefined);
  }

  /** The chat is gone: so are the questions about it. */
  async closeChat(chatId: string): Promise<void> {
    await Promise.all(
      [...this.#sides].filter(([, side]) => side.chatId === chatId).map(([sideId]) => this.close(sideId)),
    );
  }

  async closeAll(): Promise<void> {
    this.#opening.clear();
    const sides = [...this.#sides.values()];
    this.#sides.clear();
    await Promise.allSettled(sides.map((side) => side.session.close()));
  }

  #pump(sideId: string, side: Side): void {
    const { session } = side;
    void (async () => {
      try {
        for await (const event of session) {
          if (event.type === "permission.requested") {
            // A read-only session has turned it down already; this only adds why.
            void session
              .respond(event.request.id, { behavior: "deny", message: DENIED })
              .catch(() => undefined);
            if (this.#sides.get(sideId) === side) {
              this.deps.send(sideId, {
                type: "notice",
                provider: session.provider,
                sessionId: session.id,
                timestamp: Date.now(),
                ...(event.turnId !== undefined ? { turnId: event.turnId } : {}),
                level: "info",
                message: TURNED_DOWN,
                key: "side-turned-down",
              } as AgentEvent);
            }
            continue;
          }
          if (this.#sides.get(sideId) === side && !unseen(event)) this.deps.send(sideId, event);
        }
      } catch (error) {
        if (this.#sides.get(sideId) !== side) return;
        this.deps.send(sideId, {
          type: "session.error",
          provider: session.provider,
          sessionId: session.id,
          timestamp: Date.now(),
          error: { code: "SIDE_FAILED", message: error instanceof Error ? error.message : String(error) },
        } as AgentEvent);
      }
      // An agent that went away on its own takes the side chat with it.
      if (this.#sides.get(sideId) === side) this.#sides.delete(sideId);
    })();
  }
}

/** The conversation, for a copy that starts without its session. */
export function contextText(transcript: readonly TranscriptMessage[]): string | undefined {
  if (transcript.length === 0) return undefined;
  return `Here is the conversation so far:\n\n${conversationBlock(transcript, CONTEXT_CHARS)}\n\n`;
}

/** A question as the copy gets it: the conversation (the first time), what the chat said since, then the question. */
export function sidePrompt(text: string, context: string | undefined, news: readonly TranscriptMessage[]): string {
  const since =
    news.length > 0
      ? `Since you last heard, the main conversation went on:\n\n${conversationBlock(news, NEWS_CHARS)}\n\n`
      : "";
  if (context === undefined && since === "") return text;
  return `${context ?? ""}${since}The side question:\n\n${text}`;
}
