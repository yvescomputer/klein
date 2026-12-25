import { randomUUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  CodexHistory,
  claudeProjectsDir,
  listClaudeSessions,
  readClaudeSession,
  type FileChange,
  type HistoryAttachment,
  type SessionHistory,
  type SessionSummary,
} from "@klein-kit/core";
import {
  LOCAL_CONNECTION_ID,
  type Attachment,
  type ChatSummary,
  type FileDiff,
  type ImportableChat,
  type ImportList,
  type ImportProvider,
  type ImportRequest,
  type ImportResult,
  type TranscriptMessage,
  type TurnChanges,
} from "../shared/ipc.js";
import { toReference, type Reference } from "../shared/references.js";
import { promptTitle } from "../shared/title.js";
import { addChanges, applyEvent, nextId, type TimelineItem } from "../renderer/timeline.js";
import type { AttachmentStore } from "./attachments.js";
import { parseUnifiedDiff, reportedFiles } from "./git.js";
import type { WorkspaceStore } from "./store.js";
import type { TimelineStore } from "./timelines.js";

/** The most files a turn's changes card lists, as for a turn run here. */
const MAX_TURN_FILES = 400;

/** A session read back from its agent, as a Klein chat keeps it. */
export interface FoldedChat {
  title: string;
  transcript: TranscriptMessage[];
  /** The timeline as the renderer would have folded it live. */
  items: TimelineItem[];
  createdAt: number;
  updatedAt: number;
}

/**
 * Fold a replayed session into the chat Klein would have kept had it run
 * here: each prompt opens its turn as sending it does, the agent's events
 * fold into the timeline through the same reducer the renderer uses live,
 * the transcript gets what the turn bookkeeping would have written, and a
 * turn that changed files gets the changes card the agent's own report
 * makes (no checkpoints were taken, so the files can't be restored).
 *
 * `attachments` holds what each prompt's pictures became, by step index.
 */
export function foldHistory(
  history: SessionHistory,
  attachments: ReadonlyMap<number, Attachment[]> = new Map(),
  cwd: string = history.cwd,
): FoldedChat {
  let items: TimelineItem[] = [];
  const transcript: TranscriptMessage[] = [];
  const reported = new Map<string, { changes: FileChange[]; diff?: string }>();
  for (const [index, step] of history.steps.entries()) {
    const files = attachments.get(index) ?? [];
    const references: Reference[] = step.type === "event" ? [] : (step.quotes ?? []).map((quote) => toReference(quote.text, quote.note));
    const extras = {
      ...(files.length > 0 ? { attachments: files } : {}),
      ...(references.length > 0 ? { references } : {}),
    };
    switch (step.type) {
      case "prompt":
        items = [...items, { kind: "user", id: nextId(), text: step.text, at: step.at, turnId: step.turnId, ...extras }];
        transcript.push({ role: "user", text: step.text, turnId: step.turnId, ...extras });
        break;
      case "steer":
        items = [...items, { kind: "steer", id: nextId(), text: step.text, at: step.at, ...extras }];
        transcript.push({ role: "user", text: step.text, turnId: step.turnId, ...extras });
        break;
      case "event": {
        const { event } = step;
        items = applyEvent(items, event);
        const turnId = event.turnId;
        if (turnId === undefined) break;
        if (event.type === "file.changed" || event.type === "turn.diff") {
          const turn = reported.get(turnId) ?? { changes: [] };
          if (event.type === "file.changed") turn.changes.push(...event.changes);
          else turn.diff = event.diff;
          reported.set(turnId, turn);
        }
        if (event.type === "turn.completed" || event.type === "turn.failed") {
          if (event.type === "turn.completed" && event.result.text.trim()) {
            transcript.push({ role: "assistant", text: event.result.text, turnId });
          }
          const turn = reported.get(turnId);
          reported.delete(turnId);
          const changes = turn === undefined ? undefined : turnChanges(turnId, turn, cwd);
          if (changes !== undefined) items = addChanges(items, changes);
        }
        break;
      }
    }
  }
  const first = transcript.find((message) => message.role === "user");
  const title = history.title?.trim()
    || (first !== undefined ? promptTitle(first.text, first.attachments ?? [], first.references ?? []) : "")
    || "Imported chat";
  return { title, transcript, items, createdAt: history.createdAt, updatedAt: history.updatedAt };
}

/** What a turn did to the files, as the agent reported it: its own diff when it gave one, else its edits. */
function turnChanges(turnId: string, turn: { changes: FileChange[]; diff?: string }, cwd: string): TurnChanges | undefined {
  const files: FileDiff[] = turn.diff ? parseUnifiedDiff(turn.diff) : reportedFiles(turn.changes, cwd);
  if (files.length === 0) return undefined;
  const more = Math.max(0, files.length - MAX_TURN_FILES);
  return {
    sessionId: "",
    turnId,
    files: more > 0 ? files.slice(0, MAX_TURN_FILES) : files,
    ...(more > 0 ? { more } : {}),
    source: "agent",
    restorable: false,
  };
}

// ---- the import service ----------------------------------------------------

export interface ChatImportsOptions {
  store: WorkspaceStore;
  timelines: TimelineStore;
  attachments: AttachmentStore;
  /** The Codex CLI to read its threads with, when it is installed. */
  codexBinary(): Promise<string | undefined>;
  /** Where Claude Code keeps its sessions; its own default otherwise. */
  claudeDir?: string;
}

const PROVIDER_NAMES: Record<ImportProvider, string> = { claude: "Claude Code", codex: "Codex" };

/** Claude Code and Codex chats saved on this computer, listed and brought into Klein as chats. */
export class ChatImports {
  readonly #options: ChatImportsOptions;
  /** Claude Code session files by id, from the last listing. */
  #claudeFiles = new Map<string, string>();

  constructor(options: ChatImportsOptions) {
    this.#options = options;
  }

  async list(): Promise<ImportList> {
    const errors: ImportList["errors"] = [];
    const failed = (provider: ImportProvider) => (error: unknown): SessionSummary[] => {
      errors.push({ provider, message: `Couldn't read ${PROVIDER_NAMES[provider]}'s chats: ${messageOf(error)}` });
      return [];
    };
    const [claude, codex] = await Promise.all([
      listClaudeSessions(this.#options.claudeDir !== undefined ? { dir: this.#options.claudeDir } : {}).catch(failed("claude")),
      this.#withCodex((history) => history.list()).catch(failed("codex")),
    ]);
    this.#claudeFiles = new Map(claude.flatMap((session) => (session.path !== undefined ? [[session.nativeSessionId, session.path]] : [])));
    const held = this.#held();
    const chats = [...claude, ...(codex ?? [])]
      .map((session): ImportableChat => {
        const chatId = held.get(`${session.provider}:${session.nativeSessionId}`);
        // One Klein holds goes by the name it has there.
        const title = chatId !== undefined ? this.#options.store.chat(chatId)?.title ?? session.title : session.title;
        return {
          provider: session.provider,
          nativeSessionId: session.nativeSessionId,
          title,
          ...(session.preview !== undefined ? { preview: session.preview } : {}),
          cwd: session.cwd,
          createdAt: session.createdAt,
          updatedAt: session.updatedAt,
          ...(session.model !== undefined ? { model: session.model } : {}),
          ...(session.branch !== undefined ? { branch: session.branch } : {}),
          ...(chatId !== undefined ? { chatId } : {}),
          ...(!isFolder(session.cwd) ? { missingFolder: true } : {}),
        };
      })
      .sort((a, b) => b.updatedAt - a.updatedAt);
    return { chats, errors };
  }

  /** Import each in turn; one that fails doesn't stop the rest. */
  async import(requests: ImportRequest[]): Promise<ImportResult> {
    const result: ImportResult = { chats: [], failed: [] };
    const wanted = requests
      .filter((request) => request.provider === "claude" || request.provider === "codex")
      .map(({ provider, nativeSessionId }) => ({ provider, nativeSessionId }));
    const codex = wanted.some((request) => request.provider === "codex") ? await this.#openCodex().catch((error: unknown) => error) : undefined;
    try {
      for (const request of wanted) {
        try {
          const existing = this.#held().get(`${request.provider}:${request.nativeSessionId}`);
          const summary = existing !== undefined ? this.#options.store.summary(existing) : undefined;
          if (summary !== undefined) {
            result.chats.push({ ...request, chat: summary });
            continue;
          }
          let history: SessionHistory;
          if (request.provider === "claude") {
            history = await readClaudeSession(await this.#claudeFile(request.nativeSessionId));
          } else {
            if (!(codex instanceof CodexHistory)) throw codex instanceof Error ? codex : new Error("Codex isn't installed.");
            history = await codex.read(request.nativeSessionId);
          }
          result.chats.push({ ...request, chat: await this.#save(history) });
        } catch (error) {
          result.failed.push({ provider: request.provider, nativeSessionId: request.nativeSessionId, message: messageOf(error) });
        }
      }
    } finally {
      if (codex instanceof CodexHistory) await codex.close().catch(() => undefined);
    }
    return result;
  }

  /** A read session as a chat of the project for its folder, resuming the same agent session. */
  async #save(history: SessionHistory): Promise<ChatSummary> {
    if (!isFolder(history.cwd)) throw new Error(`${history.cwd} doesn't exist any more.`);
    const { store, timelines, attachments } = this.#options;
    const chatId = randomUUID();
    const files = new Map<number, Attachment[]>();
    for (const [index, step] of history.steps.entries()) {
      if ((step.type === "prompt" || step.type === "steer") && step.attachments.length > 0) {
        const stored = await this.#storeFiles(chatId, step.attachments);
        if (stored.length > 0) files.set(index, stored);
      }
    }
    const folded = foldHistory(history, files);
    const project = store.ensureProject(history.cwd);
    store.createChat({
      id: chatId,
      projectId: project.id,
      connectionId: LOCAL_CONNECTION_ID,
      provider: history.provider,
      title: folded.title,
      transcript: folded.transcript,
    });
    store.updateChat(chatId, {
      nativeSessionId: history.nativeSessionId,
      createdAt: folded.createdAt,
      updatedAt: folded.updatedAt,
      ...(history.model !== undefined ? { model: history.model } : {}),
    });
    const prompts = folded.transcript.filter((message) => message.role === "user");
    for (const prompt of prompts) {
      if (prompt.attachments !== undefined) attachments.commit(chatId, { text: prompt.text, attachments: prompt.attachments });
    }
    await timelines.write(chatId, folded.items);
    const summary = store.summary(chatId);
    if (summary === undefined) throw new Error("The chat couldn't be saved.");
    return summary;
  }

  /**
   * A prompt's pictures and files as the chat's own copies, as Klein keeps
   * what is sent with a prompt; one that is gone, or too big to keep, is
   * left out.
   */
  async #storeFiles(chatId: string, files: HistoryAttachment[]): Promise<Attachment[]> {
    const { attachments } = this.#options;
    const stored: Attachment[] = [];
    for (const [index, file] of files.entries()) {
      try {
        if (file.data !== undefined) {
          const bytes = Buffer.from(file.data, "base64");
          const mimeType = file.mediaType ?? "image/png";
          const data = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
          const name = file.name ?? `${file.kind === "image" ? "image" : "file"}-${index + 1}${extensionFor(mimeType)}`;
          stored.push(await attachments.importUpload(chatId, { name, mimeType, data }));
        } else if (file.path !== undefined && existsSync(file.path)) {
          stored.push(...(await attachments.importPaths(chatId, [file.path], file.name !== undefined ? [file.name] : undefined)));
        }
      } catch {
        console.warn("A file sent with an imported prompt couldn't be kept.");
      }
    }
    return stored;
  }

  /** Klein's chats by the agent session they hold. */
  #held(): Map<string, string> {
    const { store } = this.#options;
    const held = new Map<string, string>();
    for (const summary of store.chats()) {
      const chat = store.chat(summary.id);
      if (chat?.nativeSessionId !== undefined) held.set(`${chat.provider}:${chat.nativeSessionId}`, chat.id);
    }
    return held;
  }

  async #claudeFile(sessionId: string): Promise<string> {
    const known = this.#claudeFiles.get(sessionId);
    if (known !== undefined && existsSync(known)) return known;
    if (!/^[0-9a-f-]{36}$/i.test(sessionId)) throw new Error("That isn't a Claude Code session.");
    const root = this.#options.claudeDir ?? claudeProjectsDir();
    for (const folder of await readdir(root).catch(() => [] as string[])) {
      const path = join(root, folder, `${sessionId}.jsonl`);
      if (existsSync(path)) return path;
    }
    throw new Error("Claude Code no longer has this chat.");
  }

  async #openCodex(): Promise<CodexHistory> {
    const binary = await this.#options.codexBinary();
    if (binary === undefined) throw new Error("Codex isn't installed.");
    return CodexHistory.open(binary);
  }

  /** Codex's threads, or none when Codex isn't installed. */
  async #withCodex<T>(read: (history: CodexHistory) => Promise<T>): Promise<T | undefined> {
    if ((await this.#options.codexBinary()) === undefined) return undefined;
    const history = await this.#openCodex();
    try {
      return await read(history);
    } finally {
      await history.close().catch(() => undefined);
    }
  }
}

function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function extensionFor(mimeType: string): string {
  switch (mimeType) {
    case "image/jpeg":
      return ".jpg";
    case "image/gif":
      return ".gif";
    case "image/webp":
      return ".webp";
    default:
      return ".png";
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
