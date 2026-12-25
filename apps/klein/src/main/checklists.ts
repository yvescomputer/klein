// Klein Checklists in the main process: persisted per-chat live checklists,
// the klein-checklist MCP server (for Claude, Codex, Antigravity, OpenCode,
// and Pi), native checklist.updated merging, and prompt-context / fenced-block
// synchronization for providers without MCP (such as Cursor) and remote chats.

import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BridgeServer, bridgeSocketPath, McpHttpServer, textResult } from "@klein-kit/computer";
import { mcpHttpPeer } from "./mcp-peer.js";
import type { ToolResult } from "@klein-kit/computer";
import type { ChecklistItem as CoreChecklistItem, McpServerConfig } from "@klein-kit/core";
import {
  CHECKLIST_MAX_GROUP,
  CHECKLIST_MAX_ITEMS,
  CHECKLIST_MAX_NOTE,
  CHECKLIST_MAX_TEXT,
  CHECKLIST_MAX_TITLE,
  CHECKLIST_SERVER_NAME,
  CHECKLIST_SOCKET_ENV,
  CHECKLIST_TOKEN_ENV,
  checklistProgress,
  formatChecklistForPrompt,
  mergeNativeChecklist,
  normalizeChecklistStatus,
  normalizeMatchKey,
  normalizeStepInput,
  parseChecklistBlocks,
  parseMarkdownChecklistInput,
  sanitizeFiles,
  toggledStatus,
  type ChatChecklist,
  type ChecklistChangeEvent,
  type ChecklistOrigin,
  type ChecklistStatus,
  type ChecklistStep,
  type ChecklistStepInput,
  type ChecklistStepPatch,
} from "../shared/checklists.js";
import {
  CHECKLIST_ACCESS_ENDED,
  CHECKLIST_INSTRUCTIONS,
  CHECKLIST_TOOLS,
} from "../checklist-mcp/tools.js";

const TOOL_TIMEOUT_SEC = 30;

interface Binding {
  chatId: string;
  agentPid?: number;
}

export interface ChecklistHostOptions {
  /** Where per-chat checklists are persisted (<userData>/checklists). */
  root: string;
  /** dist/checklist-mcp.mjs (outside the asar when packaged). */
  mcpScript: string;
  runtime?: string;
  runtimeDir?: string;
  version?: string;
  platform?: NodeJS.Platform;
  /** MCP transport: loopback HTTP (default on all OSes) or legacy Unix socket bridge. */
  transport?: "http" | "bridge";
  onChange?: (event: ChecklistChangeEvent) => void;
}

function errorResult(message: string): ToolResult {
  return { content: [{ type: "text", text: `INVALID_ARGUMENT: ${message}` }], isError: true };
}

function fileNameFor(chatId: string): string {
  // Deterministic safe filename for any chat id (UUID or draft key).
  return `${createHash("sha256").update(chatId).digest("hex").slice(0, 32)}.json`;
}

function shortId(): string {
  return randomUUID().slice(0, 8);
}

function clip(value: string, max: number): string {
  const trimmed = value.trim();
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

function findStepIndex(items: readonly ChecklistStep[], id?: string, match?: string): number {
  if (typeof id === "string" && id.trim()) {
    const exactId = items.findIndex((item) => item.id === id.trim());
    if (exactId >= 0) return exactId;
  }
  if (typeof match === "string" && match.trim()) {
    const needle = normalizeMatchKey(match);
    const exact = items.findIndex((item) => normalizeMatchKey(item.text) === needle);
    if (exact >= 0) return exact;
    const partial = items.findIndex((item) => normalizeMatchKey(item.text).includes(needle));
    if (partial >= 0) return partial;
  }
  return -1;
}

function parsePersisted(raw: unknown): ChatChecklist | undefined {
  if (raw === null || typeof raw !== "object") return undefined;
  const record = raw as Record<string, unknown>;
  if (typeof record["chatId"] !== "string" || !record["chatId"]) return undefined;
  if (!Array.isArray(record["items"])) return undefined;
  const now = typeof record["updatedAt"] === "number" ? record["updatedAt"] : Date.now();
  const items: ChecklistStep[] = [];
  for (const entry of record["items"]) {
    if (entry === null || typeof entry !== "object") continue;
    const step = normalizeStepInput(entry as ChecklistStepInput, shortId(), now);
    if (step !== undefined) {
      const updated = (entry as Record<string, unknown>)["updatedAt"];
      items.push({ ...step, updatedAt: typeof updated === "number" ? updated : now });
    }
    if (items.length >= CHECKLIST_MAX_ITEMS) break;
  }
  const source: ChecklistOrigin =
    record["source"] === "user" || record["source"] === "mcp" || record["source"] === "native" || record["source"] === "parsed"
      ? record["source"]
      : "user";
  const version = typeof record["version"] === "number" && record["version"] >= 0 ? record["version"] : 1;
  const agentSyncedVersion =
    typeof record["agentSyncedVersion"] === "number" && record["agentSyncedVersion"] >= 0
      ? record["agentSyncedVersion"]
      : 0;
  return {
    chatId: record["chatId"],
    title: typeof record["title"] === "string" && record["title"].trim() ? clip(record["title"], CHECKLIST_MAX_TITLE) : "Checklist",
    items,
    source,
    version,
    agentSyncedVersion,
    ...(record["autoTrack"] === true ? { autoTrack: true } : {}),
    updatedAt: now,
  };
}

export class ChecklistHost {
  readonly #options: ChecklistHostOptions;
  readonly #platform: NodeJS.Platform;
  readonly #lists = new Map<string, ChatChecklist>();
  readonly #writes = new Map<string, Promise<void>>();
  #bridge: Promise<BridgeServer<Binding>> | undefined;
  #http: Promise<McpHttpServer<Binding>> | undefined;
  readonly #tokens = new Map<string, string>();
  readonly #bindings = new Map<string, Binding>();

  constructor(options: ChecklistHostOptions) {
    this.#options = options;
    this.#platform = options.platform ?? process.platform;
  }

  /** Loads all persisted checklists from disk at startup in bounded-parallel batches. */
  async load(): Promise<void> {
    const names = (await readdir(this.#options.root).catch(() => [] as string[])).filter((name) => name.endsWith(".json"));
    const BATCH_SIZE = 64;
    for (let i = 0; i < names.length; i += BATCH_SIZE) {
      const batch = names.slice(i, i + BATCH_SIZE);
      const texts = await Promise.all(
        batch.map((name) => readFile(join(this.#options.root, name), "utf8").catch(() => undefined)),
      );
      for (const text of texts) {
        if (text === undefined) continue;
        try {
          const parsed = parsePersisted(JSON.parse(text));
          if (parsed !== undefined) this.#lists.set(parsed.chatId, parsed);
        } catch {
          // Ignore corrupt checklist files rather than blocking app boot.
        }
      }
    }
  }

  /** All known checklists, keyed by chatId (for app bootstrap). */
  snapshot(): Record<string, ChatChecklist> {
    const out: Record<string, ChatChecklist> = {};
    for (const [chatId, checklist] of this.#lists) {
      out[chatId] = checklist;
    }
    return out;
  }

  get(chatId: string): ChatChecklist | null {
    return this.#lists.get(chatId) ?? null;
  }

  // ---- MCP server lifecycle --------------------------------------------------------------------

  async warm(): Promise<void> {
    if (this.#options.transport !== "bridge") {
      await this.#listenHttp().catch(() => undefined);
    }
  }

  async attach(chatId: string): Promise<{ config: McpServerConfig; token: string }> {
    const binding: Binding = { chatId };
    if (this.#options.transport !== "bridge" || this.#platform === "darwin" || this.#platform === "win32") {
      const http = await this.#listenHttp();
      const token = http.issue(binding);
      this.#bindings.set(token, binding);
      return {
        token,
        config: {
          name: CHECKLIST_SERVER_NAME,
          url: http.url(token),
          autoApprove: true,
          toolTimeoutSec: TOOL_TIMEOUT_SEC,
        },
      };
    }
    const bridge = await this.#listen();
    const token = bridge.issue(binding);
    this.#bindings.set(token, binding);
    return {
      token,
      config: {
        name: CHECKLIST_SERVER_NAME,
        command: this.#options.runtime ?? process.execPath,
        args: [this.#options.mcpScript],
        env: {
          ELECTRON_RUN_AS_NODE: "1",
          [CHECKLIST_SOCKET_ENV]: bridge.path,
          [CHECKLIST_TOKEN_ENV]: token,
        },
        autoApprove: true,
        toolTimeoutSec: TOOL_TIMEOUT_SEC,
        startupTimeoutSec: 30,
      },
    };
  }

  agentStarted(token: string, pid: number): void {
    const binding = this.#bindings.get(token);
    if (binding) binding.agentPid = pid;
  }

  bindSession(sessionId: string, token: string): void {
    this.#tokens.set(sessionId, token);
  }

  revoke(token: string): void {
    this.#bindings.delete(token);
    void this.#bridge?.then((bridge) => bridge.revoke(token)).catch(() => undefined);
    void this.#http?.then((http) => http.revoke(token)).catch(() => undefined);
  }

  detach(sessionId: string): void {
    const token = this.#tokens.get(sessionId);
    this.#tokens.delete(sessionId);
    if (token !== undefined) this.revoke(token);
  }

  async close(): Promise<void> {
    const bridge = this.#bridge;
    const http = this.#http;
    this.#bridge = undefined;
    this.#http = undefined;
    await Promise.all([
      bridge?.then((server) => server.close()).catch(() => undefined),
      http?.then((server) => server.close()).catch(() => undefined),
      ...this.#writes.values(),
    ]);
  }

  // ---- Agent tool execution (MCP) --------------------------------------------------------------

  async call(chatId: string, tool: string, args: Record<string, unknown>): Promise<ToolResult> {
    switch (tool) {
      case "checklist_get":
        return this.#mcpGet(chatId);
      case "checklist_set":
        return this.#mcpSet(chatId, args);
      case "checklist_update":
        return this.#mcpUpdate(chatId, args);
      case "checklist_clear":
        return this.#mcpClear(chatId);
      default:
        return errorResult(`Unknown checklist tool "${tool}".`);
    }
  }

  #mcpGet(chatId: string): ToolResult {
    const current = this.#lists.get(chatId);
    if (current === undefined || current.items.length === 0) {
      return textResult(JSON.stringify({ title: current?.title ?? null, items: [], progress: checklistProgress(current) }));
    }
    if (current.agentSyncedVersion < current.version) {
      this.#commit(chatId, { ...current, agentSyncedVersion: current.version }, false);
    }
    return textResult(
      JSON.stringify({
        title: current.title,
        source: current.source,
        progress: checklistProgress(current),
        items: current.items.map((item) => ({
          id: item.id,
          text: item.text,
          status: item.status,
          ...(item.group !== undefined ? { group: item.group } : {}),
          ...(item.note !== undefined ? { note: item.note } : {}),
          ...(item.files !== undefined ? { files: item.files } : {}),
        })),
      }),
    );
  }

  #mcpSet(chatId: string, args: Record<string, unknown>): ToolResult {
    if (!Array.isArray(args["items"])) {
      return errorResult("`items` must be an array of checklist steps.");
    }
    const title = typeof args["title"] === "string" && args["title"].trim()
      ? clip(args["title"], CHECKLIST_MAX_TITLE)
      : undefined;
    const rawItems = args["items"] as ChecklistStepInput[];
    const next = this.set(chatId, {
      ...(title !== undefined ? { title } : {}),
      items: rawItems,
      source: "mcp",
    });
    const summary = checklistProgress(next);
    return textResult(
      JSON.stringify({
        ok: true,
        title: next.title,
        progress: `${summary.done}/${summary.total}`,
        items: next.items.map((item) => ({ id: item.id, status: item.status })),
      }),
    );
  }

  #mcpUpdate(chatId: string, args: Record<string, unknown>): ToolResult {
    const now = Date.now();
    const existing = this.#lists.get(chatId);
    let title = existing?.title ?? "Checklist";
    if (typeof args["title"] === "string" && args["title"].trim()) {
      title = clip(args["title"], CHECKLIST_MAX_TITLE);
    }
    const items: ChecklistStep[] = existing ? existing.items.map((item) => ({ ...item })) : [];

    // 1. Remove steps
    const removed: string[] = [];
    if (Array.isArray(args["remove"])) {
      for (const target of args["remove"]) {
        if (typeof target !== "string") continue;
        const index = findStepIndex(items, target, target);
        if (index >= 0) {
          const [dropped] = items.splice(index, 1);
          if (dropped) removed.push(dropped.id);
        }
      }
    }

    // 2. Patch existing steps
    const notFound: string[] = [];
    const updated: Array<{ id: string; status: string }> = [];
    if (Array.isArray(args["updates"])) {
      for (const rawPatch of args["updates"]) {
        if (rawPatch === null || typeof rawPatch !== "object") continue;
        const patch = rawPatch as Record<string, unknown>;
        const id = typeof patch["id"] === "string" ? patch["id"] : undefined;
        const match = typeof patch["match"] === "string" ? patch["match"] : undefined;
        const index = findStepIndex(items, id, match);
        if (index < 0) {
          notFound.push(id ?? match ?? "(unspecified)");
          continue;
        }
        const current = items[index]!;
        const nextText = typeof patch["text"] === "string" && patch["text"].trim()
          ? clip(patch["text"], CHECKLIST_MAX_TEXT)
          : current.text;
        const nextStatus = patch["status"] !== undefined
          ? normalizeChecklistStatus(patch["status"], current.status)
          : current.status;
        const nextGroup = patch["group"] === null || patch["group"] === ""
          ? undefined
          : typeof patch["group"] === "string" && patch["group"].trim()
            ? clip(patch["group"], CHECKLIST_MAX_GROUP)
            : current.group;
        const nextNote = patch["note"] === null || patch["note"] === ""
          ? undefined
          : typeof patch["note"] === "string" && patch["note"].trim()
            ? clip(patch["note"], CHECKLIST_MAX_NOTE)
            : current.note;
        const nextFiles = patch["files"] === null || (Array.isArray(patch["files"]) && patch["files"].length === 0)
          ? undefined
          : Array.isArray(patch["files"])
            ? sanitizeFiles(patch["files"])
            : current.files;
        items[index] = {
          id: current.id,
          text: nextText,
          status: nextStatus,
          ...(nextGroup !== undefined ? { group: nextGroup } : {}),
          ...(nextNote !== undefined ? { note: nextNote } : {}),
          ...(nextFiles !== undefined ? { files: nextFiles } : {}),
          owner: current.owner ?? "agent",
          updatedAt: now,
        };
        updated.push({ id: current.id, status: nextStatus });
      }
    }

    // 3. Add steps
    const added: Array<{ id: string; status: string }> = [];
    if (Array.isArray(args["add"])) {
      for (const rawAdd of args["add"]) {
        if (items.length >= CHECKLIST_MAX_ITEMS) break;
        if (rawAdd === null || typeof rawAdd !== "object") continue;
        const record = rawAdd as Record<string, unknown>;
        const step = normalizeStepInput(record as unknown as ChecklistStepInput, shortId(), now, "agent");
        if (step === undefined) continue;
        const afterId = typeof record["afterId"] === "string" ? record["afterId"] : undefined;
        const afterIndex = afterId !== undefined ? findStepIndex(items, afterId) : -1;
        if (afterIndex >= 0) items.splice(afterIndex + 1, 0, step);
        else items.push(step);
        added.push({ id: step.id, status: step.status });
      }
    }

    const version = (existing?.version ?? 0) + 1;
    const next: ChatChecklist = {
      chatId,
      title,
      items,
      source: existing?.source === "user" ? "user" : "mcp",
      version,
      agentSyncedVersion: version,
      ...(existing?.autoTrack !== undefined ? { autoTrack: existing.autoTrack } : {}),
      updatedAt: now,
    };
    this.#commit(chatId, next);
    const summary = checklistProgress(next);
    return textResult(
      JSON.stringify({
        ok: true,
        progress: `${summary.done}/${summary.total}`,
        ...(updated.length > 0 ? { updated } : {}),
        ...(added.length > 0 ? { added } : {}),
        ...(removed.length > 0 ? { removed } : {}),
        ...(notFound.length > 0 ? { notFound } : {}),
      }),
    );
  }

  #mcpClear(chatId: string): ToolResult {
    this.clear(chatId, true);
    return textResult(JSON.stringify({ ok: true, cleared: true }));
  }

  // ---- Provider-agnostic ingestion (native events & Cursor/fenced output) ----------------------

  /** Folds a provider's native `checklist.updated` event into the canonical store. */
  applyNativeUpdate(chatId: string, nativeItems: readonly CoreChecklistItem[]): ChatChecklist | null {
    const existing = this.#lists.get(chatId);
    const next = mergeNativeChecklist(chatId, existing, nativeItems, Date.now(), () => shortId());
    if (next === existing) return existing ?? null;
    if (next === undefined) {
      this.#removeState(chatId);
      return null;
    }
    this.#commit(chatId, next);
    return next;
  }

  /**
   * Parses explicit ```` ```klein-checklist ```` blocks emitted by non-MCP
   * providers (such as Cursor or remote sessions) into the canonical store.
   */
  applyAssistantText(chatId: string, text: string): ChatChecklist | null {
    if (!text.includes("klein-checklist")) return null;
    const parsed = parseChecklistBlocks(text);
    if (parsed === undefined || parsed.items.length === 0) return null;
    const existing = this.#lists.get(chatId);
    const now = Date.now();
    const prevIds = new Map<string, ChecklistStep>();
    if (existing !== undefined) {
      for (const step of existing.items) {
        prevIds.set(normalizeMatchKey(step.text), step);
      }
    }
    const items: ChecklistStep[] = [];
    for (const input of parsed.items) {
      if (items.length >= CHECKLIST_MAX_ITEMS) break;
      const prev = prevIds.get(normalizeMatchKey(input.text));
      const step = normalizeStepInput(
        {
          ...input,
          ...(prev !== undefined ? { id: prev.id } : {}),
          ...(input.files === undefined && prev?.files !== undefined ? { files: prev.files } : {}),
        },
        shortId(),
        now,
        prev?.owner ?? "agent",
      );
      if (step !== undefined) items.push(step);
    }
    if (items.length === 0) return null;

    const title = parsed.title ?? existing?.title ?? "Checklist";
    const unchanged =
      existing !== undefined &&
      existing.title === title &&
      existing.items.length === items.length &&
      existing.items.every(
        (step, i) =>
          step.text === items[i]?.text &&
          step.status === items[i]?.status &&
          step.group === items[i]?.group &&
          step.note === items[i]?.note,
      );
    if (unchanged) return existing;

    const version = (existing?.version ?? 0) + 1;
    const next: ChatChecklist = {
      chatId,
      title,
      items,
      source: "parsed",
      version,
      agentSyncedVersion: version,
      ...(existing?.autoTrack !== undefined ? { autoTrack: existing.autoTrack } : {}),
      updatedAt: now,
    };
    this.#commit(chatId, next);
    return next;
  }

  /**
   * Produces the prompt context to prepend on a turn for Cursor / non-MCP
   * sessions or whenever the user edited the checklist in the UI.
   */
  promptContextFor(chatId: string, options: { hasMcp: boolean; forceInline?: boolean }): string | undefined {
    const current = this.#lists.get(chatId);
    const context = formatChecklistForPrompt(current, options);
    if (context !== undefined && current !== undefined && current.agentSyncedVersion < current.version) {
      this.#commit(chatId, { ...current, agentSyncedVersion: current.version }, false);
    }
    return context;
  }

  // ---- User / UI mutations (IPC) ---------------------------------------------------------------

  set(
    chatId: string,
    input: { title?: string; items: readonly ChecklistStepInput[]; source?: ChecklistOrigin; autoTrack?: boolean },
  ): ChatChecklist {
    const now = Date.now();
    const existing = this.#lists.get(chatId);
    const source: ChecklistOrigin = input.source ?? "user";
    const defaultOwner = source === "user" ? "user" : "agent";
    const prevByKey = new Map<string, string>();
    if (existing !== undefined) {
      for (const step of existing.items) {
        prevByKey.set(normalizeMatchKey(step.text), step.id);
      }
    }
    const items: ChecklistStep[] = [];
    for (const raw of input.items) {
      if (items.length >= CHECKLIST_MAX_ITEMS) break;
      const fallbackId = (typeof raw?.text === "string" ? prevByKey.get(normalizeMatchKey(raw.text)) : undefined) ?? shortId();
      const step = normalizeStepInput(raw, fallbackId, now, defaultOwner);
      if (step !== undefined) items.push(step);
    }
    const version = (existing?.version ?? 0) + 1;
    const title = typeof input.title === "string" && input.title.trim()
      ? clip(input.title, CHECKLIST_MAX_TITLE)
      : existing?.title ?? "Checklist";
    const autoTrack = input.autoTrack ?? existing?.autoTrack;
    const next: ChatChecklist = {
      chatId,
      title,
      items,
      source,
      version,
      agentSyncedVersion: source === "mcp" || source === "native" || source === "parsed" ? version : (existing?.agentSyncedVersion ?? 0),
      ...(autoTrack === true ? { autoTrack: true } : {}),
      updatedAt: now,
    };
    this.#commit(chatId, next);
    return next;
  }

  setTitle(chatId: string, title: string): ChatChecklist | null {
    const existing = this.#lists.get(chatId);
    if (existing === undefined) return null;
    const trimmed = clip(title, CHECKLIST_MAX_TITLE);
    if (!trimmed || trimmed === existing.title) return existing;
    const next: ChatChecklist = {
      ...existing,
      title: trimmed,
      version: existing.version + 1,
      updatedAt: Date.now(),
    };
    this.#commit(chatId, next);
    return next;
  }

  setAutoTrack(chatId: string, enabled: boolean): ChatChecklist {
    const existing = this.#lists.get(chatId);
    const now = Date.now();
    const next: ChatChecklist = existing !== undefined
      ? {
          ...existing,
          ...(enabled ? { autoTrack: true } : { autoTrack: false }),
          updatedAt: now,
        }
      : {
          chatId,
          title: "Checklist",
          items: [],
          source: "user",
          version: 1,
          agentSyncedVersion: 0,
          autoTrack: enabled,
          updatedAt: now,
        };
    if (!enabled) delete next.autoTrack;
    this.#commit(chatId, next);
    return next;
  }

  addItem(chatId: string, input: ChecklistStepInput): ChatChecklist {
    const now = Date.now();
    const existing = this.#lists.get(chatId);
    const items = existing ? [...existing.items] : [];
    const step = normalizeStepInput(input, shortId(), now, "user");
    if (step !== undefined && items.length < CHECKLIST_MAX_ITEMS) {
      items.push(step);
    }
    const next: ChatChecklist = {
      chatId,
      title: existing?.title ?? "Checklist",
      items,
      source: existing?.source === "mcp" ? "mcp" : "user",
      version: (existing?.version ?? 0) + 1,
      agentSyncedVersion: existing?.agentSyncedVersion ?? 0,
      ...(existing?.autoTrack !== undefined ? { autoTrack: existing.autoTrack } : {}),
      updatedAt: now,
    };
    this.#commit(chatId, next);
    return next;
  }

  updateItem(chatId: string, itemId: string, patch: ChecklistStepPatch): ChatChecklist | null {
    const existing = this.#lists.get(chatId);
    if (existing === undefined) return null;
    const index = existing.items.findIndex((item) => item.id === itemId);
    if (index < 0) return existing;
    const current = existing.items[index]!;
    const now = Date.now();
    const text = patch.text !== undefined && patch.text.trim() ? clip(patch.text, CHECKLIST_MAX_TEXT) : current.text;
    const status = patch.status !== undefined ? normalizeChecklistStatus(patch.status, current.status) : current.status;
    const group = patch.group === null
      ? undefined
      : patch.group !== undefined
        ? (patch.group.trim() ? clip(patch.group, CHECKLIST_MAX_GROUP) : undefined)
        : current.group;
    const note = patch.note === null
      ? undefined
      : patch.note !== undefined
        ? (patch.note.trim() ? clip(patch.note, CHECKLIST_MAX_NOTE) : undefined)
        : current.note;
    const files = patch.files === null
      ? undefined
      : patch.files !== undefined
        ? sanitizeFiles(patch.files)
        : current.files;
    const items = [...existing.items];
    items[index] = {
      id: current.id,
      text,
      status,
      ...(group !== undefined ? { group } : {}),
      ...(note !== undefined ? { note } : {}),
      ...(files !== undefined ? { files } : {}),
      owner: current.owner ?? "user",
      updatedAt: now,
    };
    const next: ChatChecklist = {
      ...existing,
      items,
      version: existing.version + 1,
      updatedAt: now,
    };
    this.#commit(chatId, next);
    return next;
  }

  toggleItem(chatId: string, itemId: string, status?: ChecklistStatus): ChatChecklist | null {
    const existing = this.#lists.get(chatId);
    const current = existing?.items.find((item) => item.id === itemId);
    if (current === undefined) return existing ?? null;
    return this.updateItem(chatId, itemId, { status: status ?? toggledStatus(current.status) });
  }

  removeItem(chatId: string, itemId: string): ChatChecklist | null {
    const existing = this.#lists.get(chatId);
    if (existing === undefined) return null;
    const items = existing.items.filter((item) => item.id !== itemId);
    if (items.length === existing.items.length) return existing;
    const next: ChatChecklist = {
      ...existing,
      items,
      version: existing.version + 1,
      updatedAt: Date.now(),
    };
    this.#commit(chatId, next);
    return next;
  }

  reorder(chatId: string, orderedIds: readonly string[]): ChatChecklist | null {
    const existing = this.#lists.get(chatId);
    if (existing === undefined) return null;
    const byId = new Map(existing.items.map((item) => [item.id, item]));
    const reordered: ChecklistStep[] = [];
    const seen = new Set<string>();
    for (const id of orderedIds) {
      const item = byId.get(id);
      if (item !== undefined && !seen.has(id)) {
        seen.add(id);
        reordered.push(item);
      }
    }
    for (const item of existing.items) {
      if (!seen.has(item.id)) reordered.push(item);
    }
    const next: ChatChecklist = {
      ...existing,
      items: reordered,
      version: existing.version + 1,
      updatedAt: Date.now(),
    };
    this.#commit(chatId, next);
    return next;
  }

  importMarkdown(chatId: string, markdown: string, title?: string): ChatChecklist {
    const parsed = parseMarkdownChecklistInput(markdown, true);
    const existing = this.#lists.get(chatId);
    return this.set(chatId, {
      title: title?.trim() || parsed.title || existing?.title || "Checklist",
      items: parsed.items,
      source: "user",
    });
  }

  clear(chatId: string, fromAgent = false): void {
    const existing = this.#lists.get(chatId);
    if (existing === undefined) return;
    if (!fromAgent && existing.items.length > 0) {
      // Keep an empty tombstoned version briefly when cleared by user? Simpler & cleaner: remove directly.
      this.#removeState(chatId);
      return;
    }
    this.#removeState(chatId);
  }

  /** Copies a checklist (e.g. on fork or cross-provider handoff) into a target chat. */
  clone(fromChatId: string, toChatId: string, options: { onlyRemaining?: boolean } = {}): ChatChecklist | null {
    const source = this.#lists.get(fromChatId);
    if (source === undefined || source.items.length === 0) return null;
    const now = Date.now();
    const filtered = options.onlyRemaining === true
      ? source.items.filter((item) => item.status !== "completed" && item.status !== "skipped")
      : source.items;
    const items = (filtered.length > 0 ? filtered : source.items).map((item) => ({
      ...item,
      id: shortId(),
      updatedAt: now,
    }));
    const next: ChatChecklist = {
      chatId: toChatId,
      title: source.title,
      items,
      source: "user",
      version: 1,
      agentSyncedVersion: 0,
      updatedAt: now,
    };
    this.#commit(toChatId, next);
    return next;
  }

  /** Moves a draft checklist onto a newly created chat id. */
  adopt(fromId: string, toChatId: string): ChatChecklist | null {
    if (fromId === toChatId) return this.#lists.get(toChatId) ?? null;
    const source = this.#lists.get(fromId);
    if (source === undefined) return null;
    const next: ChatChecklist = { ...source, chatId: toChatId };
    this.#removeState(fromId, false);
    this.#commit(toChatId, next);
    return next;
  }

  delete(chatId: string): void {
    this.#removeState(chatId);
  }

  // ---- Internal persistence & servers ----------------------------------------------------------

  #commit(chatId: string, checklist: ChatChecklist, notify = true): void {
    this.#lists.set(chatId, checklist);
    this.#scheduleWrite(chatId, checklist);
    if (notify) this.#options.onChange?.({ chatId, checklist });
  }

  #removeState(chatId: string, notify = true): void {
    const existed = this.#lists.delete(chatId);
    this.#scheduleDelete(chatId);
    if (notify && existed) this.#options.onChange?.({ chatId, checklist: null });
  }

  #scheduleWrite(chatId: string, checklist: ChatChecklist): void {
    const prev = this.#writes.get(chatId) ?? Promise.resolve();
    const payload = JSON.stringify(checklist, null, 2);
    const next = prev
      .catch(() => undefined)
      .then(async () => {
        await mkdir(this.#options.root, { recursive: true });
        const target = join(this.#options.root, fileNameFor(chatId));
        const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
        await writeFile(tmp, payload, "utf8");
        await rename(tmp, target);
      })
      .catch(() => undefined);
    this.#writes.set(chatId, next);
  }

  #scheduleDelete(chatId: string): void {
    const prev = this.#writes.get(chatId) ?? Promise.resolve();
    const next = prev
      .catch(() => undefined)
      .then(async () => {
        await rm(join(this.#options.root, fileNameFor(chatId)), { force: true });
      })
      .catch(() => undefined);
    this.#writes.set(chatId, next);
  }

  #listen(): Promise<BridgeServer<Binding>> {
    this.#bridge ??= (async () => {
      const path = await bridgeSocketPath(this.#options.runtimeDir, process.pid, "checklist");
      return BridgeServer.listen<Binding>({
        path,
        ended: CHECKLIST_ACCESS_ENDED,
        handle: (binding, tool, args) => this.call(binding.chatId, tool, args),
      });
    })();
    this.#bridge.catch(() => (this.#bridge = undefined));
    return this.#bridge;
  }

  #listenHttp(): Promise<McpHttpServer<Binding>> {
    const peer = mcpHttpPeer<Binding>(this.#platform, (binding) => binding.agentPid);
    this.#http ??= McpHttpServer.listen<Binding>({
      name: CHECKLIST_SERVER_NAME,
      version: this.#options.version ?? "0.0.0",
      instructions: CHECKLIST_INSTRUCTIONS,
      tools: CHECKLIST_TOOLS,
      ended: CHECKLIST_ACCESS_ENDED,
      ...(peer !== undefined ? { peer } : {}),
      handle: (binding, tool, args) => this.call(binding.chatId, tool, args),
    });
    this.#http.catch(() => (this.#http = undefined));
    return this.#http;
  }
}
