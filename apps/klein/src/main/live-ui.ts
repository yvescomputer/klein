// Klein Live UI in the main process: the host around the klein-ui MCP server
// (ui-mcp/), persistent state in <userData>/ui/, undo history, live file
// watching, and the klein-ui:// protocol serving sandboxed interactive HTML
// modals, widgets, and banners.
//
// Transport matches klein-visualize and klein-sites: a private unix socket on
// Linux (stdio shim spawned with ELECTRON_RUN_AS_NODE=1), and loopback HTTP
// on macOS and Windows.

import { createHash } from "node:crypto";
import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  renameSync,
  unlinkSync,
  watch,
  writeFileSync,
  type FSWatcher,
} from "node:fs";
import { lstat, mkdir, open, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { BridgeServer, bridgeSocketPath, McpHttpServer, textResult } from "@klein-kit/computer";
import { mcpHttpPeer } from "./mcp-peer.js";
import type { ToolResult } from "@klein-kit/computer";
import type { McpServerConfig } from "@klein-kit/core";
import { protocol } from "electron";
import type { BackdropSetting, Settings, ThemeSetting } from "../shared/ipc.js";
import {
  EMPTY_LIVE_UI_STATE,
  isUiSurfaceId,
  UI_BANNER_SLOTS,
  UI_BUTTON_SLOTS,
  UI_ICON_NAMES,
  UI_KLEIN_COMMANDS,
  UI_MAX_BUNDLE_ITEMS,
  UI_MAX_CSS_BYTES,
  UI_MAX_HISTORY,
  UI_MAX_HTML_BYTES,
  UI_MAX_STATE_BYTES,
  UI_MAX_SURFACES,
  UI_SCHEME,
  UI_SERVER_NAME,
  UI_SOCKET_ENV,
  UI_SURFACE_KINDS,
  UI_TOKEN_ENV,
  UI_WIDGET_SLOTS,
  validateSurface,
  type LiveUiState,
  type UiAppearancePatch,
  type UiSurface,
  type UiSurfaceInput,
  type UiSurfaceKind,
} from "../shared/live-ui.js";
import { parsePalette, type ThemeInfo, type ThemePalette } from "../shared/themes.js";
import { UI_ACCESS_ENDED, UI_INSTRUCTIONS, UI_TOOLS } from "../ui-mcp/tools.js";
import { UI_FRAME_CSP, UI_MISSING_PAGE, uiDocument } from "./ui-frame.js";

const TOOL_TIMEOUT_SEC = 60;
const STATE_FILE = "state.json";

interface Binding {
  chatId: string;
  mode: string;
  cwd?: string;
  agentPid?: number;
  revoked?: boolean;
}

function isReadOnlyMode(mode: string): boolean {
  return mode === "read-only" || mode === "plan";
}

interface PersistedUiFile {
  version: 1;
  suspended: boolean;
  surfaces: UiSurface[];
}

interface UndoSnapshot {
  surfaces: UiSurface[];
  openModalId: string | null;
}

export interface LiveUiAppearanceHost {
  getSettings(): Settings;
  updateSettings(patch: Partial<Settings>): Settings;
  listThemes(): readonly ThemeInfo[];
  createTheme?(
    input: { id: string; name: string; light?: ThemePalette; dark?: ThemePalette },
    assertAllowed?: () => void,
  ): Promise<ThemeInfo>;
}

export interface LiveUiHostOptions {
  /** <userData>/ui. */
  root: string;
  /** dist/ui-mcp.mjs (outside the asar when packaged). */
  mcpScript: string;
  runtime?: string;
  runtimeDir?: string;
  version?: string;
  platform?: NodeJS.Platform;
  /** MCP transport: loopback HTTP (default on all OSes) or legacy Unix socket bridge. */
  transport?: "http" | "bridge";
  /** Live read/write hooks into Klein's built-in appearance settings & themes. */
  appearance?: LiveUiAppearanceHost;
  /** Called whenever LiveUiState changes so main can broadcast to the renderer & menu. */
  onChange?: (state: LiveUiState) => void;
}

class LiveUiError extends Error {}
class ExternalDiskConflictError extends Error {}

function errorResult(message: string): ToolResult {
  return { content: [{ type: "text", text: `INVALID_ARGUMENT: ${message}` }], isError: true };
}

/** Reference returned by inspect_ui so agents know Klein's slots, tokens, and selectors. */
const KLEIN_UI_REFERENCE = {
  slots: {
    button: [...UI_BUTTON_SLOTS],
    banner: [...UI_BANNER_SLOTS],
    widget: [...UI_WIDGET_SLOTS],
  },
  kleinCommands: [...UI_KLEIN_COMMANDS],
  icons: [...UI_ICON_NAMES],
  cssTokens: [
    "--background",
    "--foreground",
    "--muted",
    "--faint",
    "--border",
    "--strip",
    "--card",
    "--popover",
    "--raised",
    "--accent",
    "--danger",
    "--on-danger",
    "--p-blue",
    "--p-violet",
    "--p-teal",
    "--p-green",
    "--p-amber",
    "--p-orange",
    "--p-rose",
    "--p-slate",
    "--column",
    "--column-gutter",
    "--radius-xs",
    "--radius-sm",
    "--radius-md",
    "--radius-lg",
    "--radius-xl",
    "--text-display",
    "--text-heading",
    "--text-title",
    "--text-body",
    "--text-ui",
    "--text-meta",
    "--text-micro",
    "--sans",
    "--mono",
  ],
  domSelectors: [
    ".app",
    ".toolbar",
    "#chats-sidebar",
    ".list-head",
    ".row",
    ".panes",
    ".thread",
    ".thread-inner",
    ".message-row",
    ".pearl",
    ".pearl-controls",
    ".side-panel",
    ".start",
    ".dialog",
    ".live-ui-btn",
    ".live-ui-banner",
    ".live-ui-widget",
    ".live-ui-floating",
  ],
  surfaceFields: {
    common: "id, kind, name?, description?, enabled?, order?, tags?",
    style: "tokens?, css?, cssPath?",
    button: "slot, label, icon?, iconOnly?, tooltip?, badge?, variant?(default|primary|ghost|accent|danger), activeWhenStyleId?, activeWhenSurfaceId?, action",
    modal: "title, subtitle?, size?(compact|medium|wide), content?|html?|htmlPath?|body?, fields?, buttons?, stats?, items?",
    banner: "slot, tone?(neutral|accent|success|warning|danger), text, subtext?, dismissible?, html?, htmlPath?, actions?",
    widget: "slot, title?, html?|htmlPath?|body?, stats?, items?, collapsible?, collapsed?, position?(bottom-right|bottom-left|top-right), width?, height?, actions?",
    command: "label, hint?, icon?, keywords?, action",
  },
  actions: "toggle_style{styleId} | toggle_surface{surfaceId} | open_modal{modalId} | close_modal | set_theme{colorTheme?,mode?} | send_prompt{text} | klein_command{command} | notify{message,tone?} | open_url{url} | sequence{steps:[...]}",
  iframeBridge: {
    note: "Interactive HTML modals, widgets, and banners run in a sandboxed klein-ui:// frame with Klein's theme CSS variables (--background, --foreground, --muted, --muted-foreground, --card, --popover, --border, --primary, --primary-foreground, --accent, --destructive, --blue, --green, --orange, --red, --purple, --yellow, --teal, --font-sans, --font-mono, --radius) and utility classes (.card, .btn, .btn-primary, .btn-danger, .badge, .stack, .row, .text-small, .text-muted, .tabular-nums).",
    api: [
      "window.klein.state (restored persisted JSON state)",
      "window.klein.setState(value) (persists up to 64 KB JSON)",
      "window.klein.theme ('light' | 'dark')",
      "window.klein.context ({ surfaceId, slot, projectName?, chatTitle? })",
      "window.klein.runAction(action)",
      "window.klein.close()",
      "window.klein.sendPrompt(text) (prefills composer)",
      "window.klein.notify(message, tone?)",
      "window.klein.toggleStyle(styleId)",
      "window.klein.setTheme({ colorTheme?, mode? })",
    ],
  },
};

export class LiveUiHost {
  readonly #options: LiveUiHostOptions;
  readonly #platform: NodeJS.Platform;
  #bridge: Promise<BridgeServer<Binding>> | undefined;
  #http: Promise<McpHttpServer<Binding>> | undefined;
  readonly #tokens = new Map<string, string>();
  readonly #bindings = new Map<string, Binding>();
  /** Chats that already received KLEIN_UI_REFERENCE via inspect_ui; repeat calls omit it unless includeReference:true. */
  readonly #inspectedChats = new Set<string>();

  #surfaces: UiSurface[] = [];
  /** Last committed state; prevents Pause, snapshot, surfaceHtml, and inspect_ui from exposing tentative uncommitted edits. */
  #committedSurfaces: UiSurface[] = [];
  #committedOpenModalId: string | null = null;
  #committedUndoCount = 0;
  #suspended = false;
  /** Bumped on every explicit setSuspended() so an in-flight disk reload cannot revert a newer Pause/Resume decision. */
  #suspendSeq = 0;
  /** Highest `#suspendSeq` persisted to disk; while `#suspendSeq > #suspendedPersistedSeq`, disk's `suspended` flag is stale. */
  #suspendedPersistedSeq = 0;
  #openModalId: string | null = null;
  #revision = 1;
  #lastTimestamp = 0;
  #loaded = false;
  #history: UndoSnapshot[] = [];

  #watcher: FSWatcher | undefined;
  #reloadTimer: NodeJS.Timeout | undefined;
  /** Exact JSON text last written or loaded from state.json, to detect external edits inside the watcher debounce. */
  #lastDiskRaw: string | null = null;
  /** Serializes all state mutations and disk reloads so concurrent calls never overwrite each other. */
  #opChain: Promise<unknown> = Promise.resolve();
  /** Serializes disk writes of state.json in strict revision order. */
  #writeChain: Promise<void> = Promise.resolve();
  /** Serializes per-surface widget state writes so concurrent setSurfaceState calls never race. */
  readonly #stateWrites = new Map<string, Promise<void>>();

  constructor(options: LiveUiHostOptions) {
    this.#options = options;
    this.#platform = options.platform ?? process.platform;
  }

  get dir(): string {
    return this.#options.root;
  }

  /** Loads persisted surfaces from disk, prunes orphaned widget state files, and starts watching. */
  async start(): Promise<void> {
    const seqAtStart = this.#suspendSeq;
    await mkdir(this.#options.root, { recursive: true }).catch(() => undefined);
    await this.#serialized(() => this.#loadFromDisk(seqAtStart));
    await this.#pruneOrphanStates().catch(() => undefined);
    this.#startWatcher();
  }

  /** Returns `null` while Custom UI is paused in main, or a monotonic sequence number that bumps on every Pause/Resume. */
  pauseEpoch(): number | null {
    return this.#suspended ? null : this.#suspendSeq;
  }

  snapshot(): LiveUiState {
    return {
      version: 1,
      suspended: this.#suspended,
      openModalId: this.#committedOpenModalId,
      revision: this.#revision,
      surfaces: this.#committedSurfaces.map((surface) => structuredClone(surface)),
      undoCount: this.#committedUndoCount,
    };
  }

  /** Returns the committed HTML document body for an HTML modal, widget, or banner surface (never uncommitted edits). */
  surfaceHtml(id: string): string | null {
    if (!isUiSurfaceId(id)) return null;
    const surface = this.#committedSurfaces.find((entry) => entry.id === id);
    if (!surface) return null;
    if (surface.kind === "modal" && surface.content.kind === "html") return surface.content.html;
    if (surface.kind === "widget" && surface.content.kind === "html") return surface.content.html;
    if (surface.kind === "banner" && surface.html !== undefined) return surface.html;
    return null;
  }

  // ---- MCP session lifecycle -------------------------------------------------------------------

  async warm(): Promise<void> {
    if (this.#options.transport !== "bridge") {
      await this.#listenHttp().catch(() => undefined);
    }
  }

  async attach(chatId: string, mode = "ask", cwd?: string): Promise<{ config: McpServerConfig; token: string }> {
    const binding: Binding = { chatId, mode, ...(cwd !== undefined ? { cwd } : {}) };
    if (this.#options.transport !== "bridge" || this.#platform === "darwin" || this.#platform === "win32") {
      const http = await this.#listenHttp();
      const token = http.issue(binding);
      this.#bindings.set(token, binding);
      return {
        token,
        config: { name: UI_SERVER_NAME, url: http.url(token), autoApprove: true, toolTimeoutSec: TOOL_TIMEOUT_SEC },
      };
    }
    const bridge = await this.#listen();
    const token = bridge.issue(binding);
    this.#bindings.set(token, binding);
    return {
      token,
      config: {
        name: UI_SERVER_NAME,
        command: this.#options.runtime ?? process.execPath,
        args: [this.#options.mcpScript],
        env: { ELECTRON_RUN_AS_NODE: "1", [UI_SOCKET_ENV]: bridge.path, [UI_TOKEN_ENV]: token },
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

  /** Follows permission mode changes mid-chat (including Claude plan mode) so read-only always blocks UI mutations. */
  setMode(sessionId: string, mode: string): void {
    const token = this.#tokens.get(sessionId);
    const binding = token !== undefined ? this.#bindings.get(token) : undefined;
    if (binding) binding.mode = mode;
  }

  revoke(token: string): void {
    const binding = this.#bindings.get(token);
    if (binding) binding.revoked = true;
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
    clearTimeout(this.#reloadTimer);
    this.#watcher?.close();
    this.#watcher = undefined;
    const bridge = this.#bridge;
    const http = this.#http;
    this.#bridge = undefined;
    this.#http = undefined;
    await this.#opChain.catch(() => undefined);
    await this.#writeChain.catch(() => undefined);
    await Promise.allSettled([...this.#stateWrites.values()]);
    await Promise.all([
      bridge?.then((server) => server.close()).catch(() => undefined),
      http?.then((server) => server.close()).catch(() => undefined),
    ]);
  }

  // ---- Programmatic mutations (used by IPC & MCP tools) ----------------------------------------

  async upsert(
    input: UiSurfaceInput | Record<string, unknown>,
    chatId?: string,
    cwd?: string,
    assertAllowed?: () => void,
  ): Promise<{ surface: UiSurface; state: LiveUiState }> {
    assertAllowed?.();
    // Resolve external files OUTSIDE the opChain so slow filesystem I/O never blocks Pause Custom UI.
    const resolved = await this.#resolveFilePaths(input, cwd);
    return this.#serialized(async () => {
      assertAllowed?.();
      await this.#reconcileExternalDiskEdit();
      assertAllowed?.();
      const id = typeof resolved["id"] === "string" ? resolved["id"].trim() : "";
      const existing = id !== "" ? this.#surfaces.find((entry) => entry.id === id) : undefined;
      if (existing === undefined && this.#surfaces.length >= UI_MAX_SURFACES) {
        throw new LiveUiError(`At most ${UI_MAX_SURFACES} custom UI surfaces are supported; remove one first.`);
      }
      const surface = validateSurface(resolved, {
        ...(existing !== undefined ? { existing } : {}),
        ...(chatId !== undefined ? { chatId } : {}),
        now: this.#nextTimestamp(),
      });
      const rollback = this.#captureRollback();
      this.#pushUndo();
      if (existing !== undefined) {
        this.#surfaces = this.#surfaces.map((entry) => (entry.id === surface.id ? surface : entry));
      } else {
        this.#surfaces = [...this.#surfaces, surface];
      }
      if (this.#openModalId === surface.id && surface.kind !== "modal") {
        this.#openModalId = null;
      }
      const state = await this.#commit({ persist: true, rollback, ...(assertAllowed !== undefined ? { assertAllowed } : {}) });
      return { surface, state };
    });
  }

  async applyBundle(
    inputs: readonly (UiSurfaceInput | Record<string, unknown>)[],
    options: { chatId?: string; cwd?: string; openModalId?: string; assertAllowed?: () => void } = {},
  ): Promise<{ surfaces: UiSurface[]; state: LiveUiState }> {
    options.assertAllowed?.();
    if (!Array.isArray(inputs) || inputs.length === 0) {
      throw new LiveUiError("surfaces must be a non-empty array.");
    }
    if (inputs.length > UI_MAX_BUNDLE_ITEMS) {
      throw new LiveUiError(`A bundle may contain at most ${UI_MAX_BUNDLE_ITEMS} surfaces.`);
    }
    // Resolve external files OUTSIDE #opChain before entering the critical section.
    const resolvedItems: Record<string, unknown>[] = [];
    for (const rawItem of inputs) {
      resolvedItems.push(await this.#resolveFilePaths(rawItem, options.cwd));
    }
    return this.#serialized(async () => {
      options.assertAllowed?.();
      await this.#reconcileExternalDiskEdit();
      options.assertAllowed?.();
      const nextMap = new Map(this.#surfaces.map((surface) => [surface.id, surface]));
      const applied: UiSurface[] = [];
      const now = this.#nextTimestamp();
      for (const resolved of resolvedItems) {
        const id = typeof resolved["id"] === "string" ? resolved["id"].trim() : "";
        const existing = nextMap.get(id);
        if (existing === undefined && nextMap.size >= UI_MAX_SURFACES) {
          throw new LiveUiError(`Applying this bundle would exceed the ${UI_MAX_SURFACES}-surface limit.`);
        }
        const surface = validateSurface(resolved, {
          ...(existing !== undefined ? { existing } : {}),
          ...(options.chatId !== undefined ? { chatId: options.chatId } : {}),
          now,
        });
        nextMap.set(surface.id, surface);
        applied.push(surface);
      }
      if (options.openModalId !== undefined) {
        const target = nextMap.get(options.openModalId);
        if (!target || target.kind !== "modal") {
          throw new LiveUiError(`openModalId "${options.openModalId}" does not match a modal surface.`);
        }
        if (this.#suspended) {
          throw new LiveUiError("Custom UI is currently paused (safe mode). Resume Custom UI to open custom modals.");
        }
        if (!target.enabled) {
          const enabledTarget: UiSurface = { ...target, enabled: true, updatedAt: now };
          nextMap.set(enabledTarget.id, enabledTarget);
        }
      }
      const rollback = this.#captureRollback();
      this.#pushUndo();
      this.#surfaces = [...nextMap.values()];
      if (options.openModalId !== undefined) {
        this.#openModalId = options.openModalId;
      } else if (this.#openModalId !== null) {
        const open = nextMap.get(this.#openModalId);
        if (!open || open.kind !== "modal") this.#openModalId = null;
      }
      const state = await this.#commit({
        persist: true,
        rollback,
        ...(options.assertAllowed !== undefined ? { assertAllowed: options.assertAllowed } : {}),
      });
      return { surfaces: applied, state };
    });
  }

  remove(id: string, assertAllowed?: () => void): Promise<{ removed: boolean; state: LiveUiState }> {
    return this.#serialized(async () => {
      assertAllowed?.();
      await this.#reconcileExternalDiskEdit();
      assertAllowed?.();
      if (!isUiSurfaceId(id)) throw new LiveUiError(`Invalid surface id "${id}".`);
      if (!this.#surfaces.some((entry) => entry.id === id)) {
        return { removed: false, state: this.snapshot() };
      }
      const rollback = this.#captureRollback();
      this.#pushUndo();
      this.#surfaces = this.#surfaces.filter((entry) => entry.id !== id);
      if (this.#openModalId === id) this.#openModalId = null;
      const state = await this.#commit({ persist: true, rollback, ...(assertAllowed !== undefined ? { assertAllowed } : {}) });
      return { removed: true, state };
    });
  }

  toggle(id: string, enabled?: boolean, assertAllowed?: () => void): Promise<{ surface: UiSurface; state: LiveUiState }> {
    return this.#serialized(async () => {
      assertAllowed?.();
      await this.#reconcileExternalDiskEdit();
      assertAllowed?.();
      if (!isUiSurfaceId(id)) throw new LiveUiError(`Invalid surface id "${id}".`);
      const existing = this.#surfaces.find((entry) => entry.id === id);
      if (!existing) throw new LiveUiError(`No surface with id "${id}".`);
      const nextEnabled = typeof enabled === "boolean" ? enabled : !existing.enabled;
      if (existing.enabled === nextEnabled) return { surface: existing, state: this.snapshot() };
      const rollback = this.#captureRollback();
      this.#pushUndo();
      const updated: UiSurface = { ...existing, enabled: nextEnabled, updatedAt: this.#nextTimestamp() };
      this.#surfaces = this.#surfaces.map((entry) => (entry.id === id ? updated : entry));
      if (!nextEnabled && this.#openModalId === id) this.#openModalId = null;
      const state = await this.#commit({ persist: true, rollback, ...(assertAllowed !== undefined ? { assertAllowed } : {}) });
      return { surface: updated, state };
    });
  }

  setCollapsed(id: string, collapsed: boolean): Promise<LiveUiState> {
    return this.#serialized(async () => {
      await this.#reconcileExternalDiskEdit();
      if (!isUiSurfaceId(id)) throw new LiveUiError(`Invalid surface id "${id}".`);
      const existing = this.#surfaces.find((entry) => entry.id === id);
      if (!existing || existing.kind !== "widget") return this.snapshot();
      if ((existing.collapsed === true) === collapsed) return this.snapshot();
      const rollback = this.#captureRollback();
      // Do not bump `updatedAt` on collapse; frame identity depends on HTML content hash.
      const updated: UiSurface = collapsed
        ? { ...existing, collapsed: true }
        : (() => {
            const { collapsed: _drop, ...rest } = existing;
            return rest;
          })();
      this.#surfaces = this.#surfaces.map((entry) => (entry.id === id ? updated : entry));
      return this.#commit({ persist: true, rollback });
    });
  }

  /**
   * Safe mode MUST never wait behind an ordinary save in `#opChain`: flips in memory
   * and broadcasts synchronously using `#committedSurfaces` (never tentative edits from
   * an in-flight failing mutation), then persists asynchronously on a best-effort basis.
   */
  async setSuspended(suspended: boolean): Promise<LiveUiState> {
    if (this.#suspended === suspended) return this.snapshot();
    this.#suspended = suspended;
    this.#suspendSeq += 1;
    const seqAtPause = this.#suspendSeq;
    if (suspended) {
      this.#openModalId = null;
      this.#committedOpenModalId = null;
    }
    this.#revision += 1;
    const state: LiveUiState = {
      version: 1,
      suspended: this.#suspended,
      openModalId: this.#committedOpenModalId,
      revision: this.#revision,
      surfaces: this.#committedSurfaces.map((surface) => structuredClone(surface)),
      undoCount: this.#committedUndoCount,
    };
    this.#options.onChange?.(state);
    // Avoid clobbering state.json with empty surfaces if Pause is toggled before initial load completes;
    // serialize persistence through `#opChain` and reconcile any external disk edit (including one inside
    // the watcher's debounce window) before writing `suspended` to disk.
    if (this.#loaded) {
      if (this.#reloadTimer !== undefined) {
        clearTimeout(this.#reloadTimer);
        this.#reloadTimer = undefined;
      }
      void this.#serialized(async () => {
        if (this.#reloadTimer !== undefined) {
          clearTimeout(this.#reloadTimer);
          this.#reloadTimer = undefined;
        }
        // Reconcile any external state.json edit before persisting the updated suspended flag,
        // retrying on ExternalDiskConflictError so an external edit during Pause's save never drops Pause on restart.
        for (let attempt = 0; attempt < 4; attempt += 1) {
          const loaded = await this.#loadFromDisk(seqAtPause - 1);
          if (loaded) this.#options.onChange?.(this.snapshot());
          try {
            await this.#enqueueSave(() => ({
              version: 1,
              suspended: this.#suspended,
              surfaces: this.#committedSurfaces.map((surface) => structuredClone(surface)),
            }));
            return;
          } catch (error) {
            if (error instanceof ExternalDiskConflictError && attempt < 3) continue;
            throw error;
          }
        }
      }).catch(() => {
        console.warn("klein ui: failed to persist suspended state.");
      });
    }
    return state;
  }

  openModal(modalId: string, assertAllowed?: () => void): Promise<LiveUiState> {
    return this.#serialized(async () => {
      assertAllowed?.();
      await this.#reconcileExternalDiskEdit();
      assertAllowed?.();
      if (!isUiSurfaceId(modalId)) throw new LiveUiError(`Invalid modal id "${modalId}".`);
      const target = this.#surfaces.find((entry) => entry.id === modalId && entry.kind === "modal");
      if (!target) throw new LiveUiError(`No modal surface with id "${modalId}".`);
      if (this.#suspended) {
        throw new LiveUiError("Custom UI is currently paused (safe mode). Resume Custom UI to open custom modals.");
      }
      const rollback = this.#captureRollback();
      this.#openModalId = modalId;
      let persist = false;
      if (!target.enabled) {
        this.#surfaces = this.#surfaces.map((entry) => (entry.id === modalId ? { ...entry, enabled: true, updatedAt: this.#nextTimestamp() } : entry));
        persist = true;
      }
      return this.#commit({
        persist,
        rollback,
        ...(assertAllowed !== undefined ? { assertAllowed } : {}),
      });
    });
  }

  closeModal(assertAllowed?: () => void): Promise<LiveUiState> {
    return this.#serialized(async () => {
      assertAllowed?.();
      if (this.#openModalId === null) return this.snapshot();
      const rollback = this.#captureRollback();
      this.#openModalId = null;
      return this.#commit({ persist: false, rollback, ...(assertAllowed !== undefined ? { assertAllowed } : {}) });
    });
  }

  reorder(ids: readonly string[]): Promise<LiveUiState> {
    return this.#serialized(async () => {
      await this.#reconcileExternalDiskEdit();
      if (!Array.isArray(ids) || ids.length === 0) return this.snapshot();
      const rollback = this.#captureRollback();
      const rank = new Map(ids.map((id, index) => [id, index]));
      this.#pushUndo();
      this.#surfaces = this.#surfaces.map((surface) => {
        const order = rank.get(surface.id);
        return order !== undefined ? { ...surface, order } : surface;
      });
      return this.#commit({ persist: true, rollback });
    });
  }

  undo(assertAllowed?: () => void): Promise<{ undone: boolean; state: LiveUiState }> {
    return this.#serialized(async () => {
      assertAllowed?.();
      await this.#reconcileExternalDiskEdit();
      assertAllowed?.();
      const previous = this.#history[this.#history.length - 1];
      if (!previous) return { undone: false, state: this.snapshot() };
      const rollback = this.#captureRollback();
      this.#history.pop();
      this.#surfaces = previous.surfaces;
      // Never queue a modal to reopen on Resume if Undo runs while Custom UI is paused.
      this.#openModalId = this.#suspended ? null : previous.openModalId;
      const state = await this.#commit({ persist: true, rollback, ...(assertAllowed !== undefined ? { assertAllowed } : {}) });
      return { undone: true, state };
    });
  }

  reset(kind?: UiSurfaceKind, assertAllowed?: () => void): Promise<{ removedCount: number; state: LiveUiState }> {
    return this.#serialized(async () => {
      assertAllowed?.();
      await this.#reconcileExternalDiskEdit();
      assertAllowed?.();
      if (kind !== undefined && !(UI_SURFACE_KINDS as readonly string[]).includes(kind)) {
        throw new LiveUiError(`kind must be one of: ${UI_SURFACE_KINDS.join(", ")}.`);
      }
      const before = this.#surfaces.length;
      const kept = kind === undefined ? [] : this.#surfaces.filter((entry) => entry.kind !== kind);
      const removedCount = before - kept.length;
      if (removedCount === 0) return { removedCount: 0, state: this.snapshot() };
      const rollback = this.#captureRollback();
      this.#pushUndo();
      this.#surfaces = kept;
      if (this.#openModalId !== null && !this.#surfaces.some((entry) => entry.id === this.#openModalId)) {
        this.#openModalId = null;
      }
      const state = await this.#commit({ persist: true, rollback, ...(assertAllowed !== undefined ? { assertAllowed } : {}) });
      return { removedCount, state };
    });
  }

  // ---- Per-surface persistent widget/modal state -----------------------------------------------

  async surfaceState(id: string, instance?: number): Promise<unknown> {
    const key = this.#surfaceStateKey(id, instance);
    if (key === null) return null;
    const pending = this.#stateWrites.get(key);
    if (pending) await pending.catch(() => undefined);
    try {
      const text = await readRegularFile(this.#surfaceStatePath(key), UI_MAX_STATE_BYTES);
      return text === null ? null : (JSON.parse(text) as unknown);
    } catch {
      return null;
    }
  }

  async setSurfaceState(id: string, value: unknown, instance?: number): Promise<void> {
    const key = this.#surfaceStateKey(id, instance);
    if (key === null) return;
    const text = JSON.stringify(value ?? null);
    if (Buffer.byteLength(text) > UI_MAX_STATE_BYTES) return;
    const prev = this.#stateWrites.get(key) ?? Promise.resolve();
    const next = prev
      .catch(() => undefined)
      .then(async () => {
        const dir = join(this.#options.root, "state");
        await mkdir(dir, { recursive: true });
        const target = this.#surfaceStatePath(key);
        const tmp = `${target}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
        await writeFile(tmp, text);
        await rename(tmp, target);
      })
      .finally(() => {
        if (this.#stateWrites.get(key) === next) this.#stateWrites.delete(key);
      });
    this.#stateWrites.set(key, next);
    await next;
  }

  /**
   * Keys widget state by surface id + createdAt so removing a widget and later
   * installing an unrelated widget with the same id never leaks the old state,
   * while Undo restores the exact createdAt and brings the state back.
   * When `instance` is provided by a mounted iframe, stale requests from a
   * replaced surface instance are rejected.
   */
  #surfaceStateKey(id: string, instance?: number): string | null {
    if (!isUiSurfaceId(id)) return null;
    const surface = this.#surfaces.find((entry) => entry.id === id);
    if (!surface) return null;
    if (instance !== undefined && surface.createdAt !== instance) return null;
    return `${surface.id}:${surface.createdAt}`;
  }

  #surfaceStateHash(key: string): string {
    return createHash("sha256").update(key).digest("hex").slice(0, 32);
  }

  #surfaceStatePath(key: string): string {
    return join(this.#options.root, "state", `${this.#surfaceStateHash(key)}.json`);
  }

  async #pruneOrphanStates(): Promise<void> {
    const dir = join(this.#options.root, "state");
    const entries = await readdir(dir).catch(() => [] as string[]);
    if (entries.length === 0) return;
    const active = new Set(
      this.#surfaces.map((surface) => `${this.#surfaceStateHash(`${surface.id}:${surface.createdAt}`)}.json`),
    );
    await Promise.all(
      entries
        .filter((name) => !active.has(name))
        .map((name) => rm(join(dir, name), { force: true }).catch(() => undefined)),
    );
  }

  // ---- MCP tool dispatch -----------------------------------------------------------------------

  async call(
    chatId: string,
    tool: string,
    args: Record<string, unknown>,
    cwd?: string,
    modeOrGetter: string | (() => string) = "ask",
    signal?: AbortSignal,
    isRevoked?: () => boolean,
  ): Promise<ToolResult> {
    const readMode = typeof modeOrGetter === "function" ? modeOrGetter : () => modeOrGetter;
    const assertActive = () => {
      if (signal?.aborted || isRevoked?.()) {
        throw new LiveUiError(UI_ACCESS_ENDED);
      }
    };
    const assertWritable = () => {
      assertActive();
      if (isReadOnlyMode(readMode())) {
        throw new LiveUiError(
          "This chat is in read-only mode, so it cannot modify Klein's UI or appearance. Ask the user to switch to a writable permission mode.",
        );
      }
    };
    try {
      assertActive();
      if (tool === "inspect_ui") {
        const includeRef = args["includeReference"] === true || (args["includeReference"] !== false && !this.#inspectedChats.has(chatId));
        this.#inspectedChats.add(chatId);
        return this.#toolInspect(args["includeCode"] === true, includeRef);
      }
      assertWritable();
      switch (tool) {
        case "upsert_surface": {
          const { surface, state } = await this.upsert(args, chatId, cwd, assertWritable);
          return textResult(
            JSON.stringify({
              ok: true,
              surface: summarizeSurface(surface, false),
              suspended: state.suspended,
              totalSurfaces: state.surfaces.length,
              undoCount: state.undoCount,
            }),
          );
        }
        case "apply_ui_bundle": {
          const list = args["surfaces"];
          if (!Array.isArray(list)) throw new LiveUiError("surfaces must be an array.");
          const openModalId = typeof args["openModalId"] === "string" && args["openModalId"].trim() !== ""
            ? args["openModalId"].trim()
            : undefined;
          const { surfaces, state } = await this.applyBundle(list as Record<string, unknown>[], {
            chatId,
            ...(cwd !== undefined ? { cwd } : {}),
            ...(openModalId !== undefined ? { openModalId } : {}),
            assertAllowed: assertWritable,
          });
          return textResult(
            JSON.stringify({
              ok: true,
              applied: surfaces.map((surface) => summarizeSurface(surface, false)),
              openModalId: state.openModalId,
              suspended: state.suspended,
              totalSurfaces: state.surfaces.length,
              undoCount: state.undoCount,
            }),
          );
        }
        case "remove_surface": {
          const id = typeof args["id"] === "string" ? args["id"].trim() : "";
          const { removed, state } = await this.remove(id, assertWritable);
          return textResult(
            removed
              ? `Removed UI surface "${id}". (${state.surfaces.length} remaining; undo available.)`
              : `No UI surface found with id "${id}".`,
          );
        }
        case "toggle_surface": {
          const id = typeof args["id"] === "string" ? args["id"].trim() : "";
          const enabled = typeof args["enabled"] === "boolean" ? args["enabled"] : undefined;
          const { surface } = await this.toggle(id, enabled, assertWritable);
          return textResult(`Surface "${surface.id}" (${surface.name}) is now ${surface.enabled ? "enabled" : "disabled"}.`);
        }
        case "open_modal":
          return await this.#toolOpenModal(chatId, args, cwd, assertWritable);
        case "close_modal": {
          await this.closeModal(assertWritable);
          return textResult("Closed the custom modal.");
        }
        case "set_appearance":
          return await this.#toolSetAppearance(args as UiAppearancePatch, assertWritable);
        case "undo_ui": {
          const { undone, state } = await this.undo(assertWritable);
          return textResult(
            undone
              ? `Reverted the last Live UI change. (${state.surfaces.length} surfaces active; ${state.undoCount} more undo steps.)`
              : "Nothing on the Live UI undo stack.",
          );
        }
        case "reset_ui": {
          const kind = typeof args["kind"] === "string" ? (args["kind"] as UiSurfaceKind) : undefined;
          const { removedCount } = await this.reset(kind, assertWritable);
          return textResult(
            removedCount > 0
              ? `Removed ${removedCount} custom UI surface${removedCount === 1 ? "" : "s"}${kind ? ` of kind "${kind}"` : ""}. (Use undo_ui to restore.)`
              : `No custom UI surfaces${kind ? ` of kind "${kind}"` : ""} to remove.`,
          );
        }
        default:
          return errorResult(`Unknown tool "${tool}".`);
      }
    } catch (error) {
      if (error instanceof LiveUiError) return errorResult(error.message);
      if (error instanceof Error) return errorResult(error.message);
      return errorResult(String(error));
    }
  }

  #toolInspect(includeCode: boolean, includeReference: boolean): ToolResult {
    const appearance = this.#options.appearance;
    const settings = appearance?.getSettings();
    const themes = appearance?.listThemes() ?? [];
    const payload = {
      suspended: this.#suspended,
      openModalId: this.#committedOpenModalId,
      undoCount: this.#committedUndoCount,
      ...(settings !== undefined
        ? {
            appearance: {
              theme: settings.theme,
              colorTheme: settings.colorTheme,
              backdrop: settings.backdrop,
              availableThemes: themes
                .filter((theme) => theme.error === undefined)
                .map((theme) => ({
                  id: theme.id,
                  name: theme.name,
                  source: theme.source,
                  modes: [...(theme.light ? ["light"] : []), ...(theme.dark ? ["dark"] : [])],
                })),
            },
          }
        : {}),
      surfaces: this.#committedSurfaces.map((surface) => summarizeSurface(surface, includeCode)),
      ...(includeReference ? { reference: KLEIN_UI_REFERENCE } : {}),
    };
    return textResult(JSON.stringify(payload));
  }

  async #toolOpenModal(chatId: string, args: Record<string, unknown>, cwd?: string, assertAllowed?: () => void): Promise<ToolResult> {
    if (args["modal"] !== undefined && args["modal"] !== null && typeof args["modal"] === "object") {
      const modalSpec: Record<string, unknown> = { kind: "modal", ...(args["modal"] as Record<string, unknown>) };
      const rawId = typeof modalSpec["id"] === "string" && modalSpec["id"].trim() !== ""
        ? modalSpec["id"].trim()
        : typeof args["modalId"] === "string" && args["modalId"].trim() !== ""
          ? args["modalId"].trim()
          : `modal-${Date.now().toString(36)}`;
      modalSpec["id"] = rawId;
      // Validate + persist + open atomically via applyBundle so if suspended (or invalid), nothing is persisted.
      const { surfaces } = await this.applyBundle([modalSpec], {
        chatId,
        ...(cwd !== undefined ? { cwd } : {}),
        openModalId: rawId,
        ...(assertAllowed !== undefined ? { assertAllowed } : {}),
      });
      const surface = surfaces[0]!;
      return textResult(`Opened modal "${surface.id}" (${surface.name}).`);
    }
    const modalId = typeof args["modalId"] === "string" ? args["modalId"].trim() : "";
    if (!modalId) throw new LiveUiError("Provide either `modalId` or an inline `modal` definition.");
    await this.openModal(modalId, assertAllowed);
    return textResult(`Opened modal "${modalId}".`);
  }

  #toolSetAppearance(args: UiAppearancePatch, assertAllowed?: () => void): Promise<ToolResult> {
    return this.#serialized(async () => {
      assertAllowed?.();
      const host = this.#options.appearance;
      if (!host) throw new LiveUiError("Appearance controls are unavailable in this environment.");
      const patch: Partial<Settings> = {};
      const changed: string[] = [];

      // Validate every field up front before performing any side effects (such as creating a theme file).
      let pendingTheme: { id: string; name: string; light?: ThemePalette; dark?: ThemePalette } | undefined;
      if (args.createTheme !== undefined) {
        if (!host.createTheme) throw new LiveUiError("Creating custom themes is unavailable.");
        const raw = args.createTheme;
        if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
          throw new LiveUiError("createTheme must be an object.");
        }
        const stem = typeof raw.id === "string" ? raw.id.trim().toLowerCase() : "";
        if (!isUiSurfaceId(stem)) {
          throw new LiveUiError(`createTheme.id "${stem.slice(0, 64)}" must be a slug (lowercase letters, digits, - or _).`);
        }
        const name = typeof raw.name === "string" && raw.name.trim() !== "" ? raw.name.trim().slice(0, 64) : stem;
        if (raw.light === undefined && raw.dark === undefined) {
          throw new LiveUiError("createTheme needs a `light` palette, a `dark` palette, or both.");
        }
        let light: ThemePalette | undefined;
        let dark: ThemePalette | undefined;
        if (raw.light !== undefined) {
          const parsed = parsePalette(raw.light);
          if (typeof parsed === "string") throw new LiveUiError(`createTheme.light: ${parsed}`);
          light = parsed;
        }
        if (raw.dark !== undefined) {
          const parsed = parsePalette(raw.dark);
          if (typeof parsed === "string") throw new LiveUiError(`createTheme.dark: ${parsed}`);
          dark = parsed;
        }
        pendingTheme = {
          id: stem,
          name,
          ...(light !== undefined ? { light } : {}),
          ...(dark !== undefined ? { dark } : {}),
        };
      }

      if (args.theme !== undefined) {
        if (args.theme !== "system" && args.theme !== "light" && args.theme !== "dark") {
          throw new LiveUiError('theme must be "system", "light", or "dark".');
        }
        patch.theme = args.theme as ThemeSetting;
        changed.push(`mode → ${args.theme}`);
      }

      if (args.colorTheme !== undefined) {
        if (typeof args.colorTheme !== "string" || args.colorTheme.trim() === "") {
          throw new LiveUiError("colorTheme must be a non-empty theme id.");
        }
        const wanted = args.colorTheme.trim();
        const createdId = pendingTheme !== undefined ? `custom:${pendingTheme.id}.json` : undefined;
        const known = wanted === createdId || host.listThemes().some((entry) => entry.id === wanted && entry.error === undefined);
        if (!known) {
          throw new LiveUiError(`Unknown colorTheme "${wanted}". Use inspect_ui to list available theme ids.`);
        }
        patch.colorTheme = wanted;
        changed.push(`colorTheme → ${patch.colorTheme}`);
      }

      let backdropUpdates: Partial<BackdropSetting> | undefined;
      if (args.backdrop !== undefined) {
        if (args.backdrop === null || typeof args.backdrop !== "object" || Array.isArray(args.backdrop)) {
          throw new LiveUiError("backdrop must be an object.");
        }
        const allowedKeys = new Set(["enabled", "image", "rendering", "style", "density", "blur", "strength", "dim"]);
        const b = args.backdrop as Record<string, unknown>;
        for (const key of Object.keys(b)) {
          if (!allowedKeys.has(key)) {
            throw new LiveUiError(`Unknown backdrop property "${key}".`);
          }
        }
        const updates: Partial<BackdropSetting> = {};
        if (b["image"] !== undefined) {
          if (typeof b["image"] !== "string") throw new LiveUiError("backdrop.image must be a string.");
          updates.image = b["image"];
          updates.enabled = true;
        }
        if (b["enabled"] !== undefined) {
          if (typeof b["enabled"] !== "boolean") throw new LiveUiError("backdrop.enabled must be a boolean.");
          updates.enabled = b["enabled"];
        }
        if (b["rendering"] !== undefined) {
          if (b["rendering"] !== "ascii" && b["rendering"] !== "image") {
            throw new LiveUiError('backdrop.rendering must be "ascii" or "image".');
          }
          updates.rendering = b["rendering"];
        }
        if (b["style"] !== undefined) {
          if (b["style"] !== "color" && b["style"] !== "mono") {
            throw new LiveUiError('backdrop.style must be "color" or "mono".');
          }
          updates.style = b["style"];
        }
        if (b["density"] !== undefined) {
          if (b["density"] !== "fine" && b["density"] !== "medium" && b["density"] !== "coarse") {
            throw new LiveUiError('backdrop.density must be "fine", "medium", or "coarse".');
          }
          updates.density = b["density"];
        }
        if (b["blur"] !== undefined) {
          if (b["blur"] !== "content" && b["blur"] !== "full") {
            throw new LiveUiError('backdrop.blur must be "content" or "full".');
          }
          updates.blur = b["blur"];
        }
        if (b["strength"] !== undefined) {
          if (typeof b["strength"] !== "number" || !Number.isFinite(b["strength"]) || b["strength"] < 0.05 || b["strength"] > 1) {
            throw new LiveUiError("backdrop.strength must be a number between 0.05 and 1.");
          }
          updates.strength = b["strength"];
        }
        if (b["dim"] !== undefined) {
          if (typeof b["dim"] !== "number" || !Number.isFinite(b["dim"]) || b["dim"] < 0 || b["dim"] > 1) {
            throw new LiveUiError("backdrop.dim must be a number between 0 and 1.");
          }
          updates.dim = b["dim"];
        }
        if (Object.keys(updates).length === 0) {
          throw new LiveUiError("backdrop must include at least one valid property.");
        }
        backdropUpdates = updates;
        changed.push("backdrop updated");
      }

      if (pendingTheme === undefined && backdropUpdates === undefined && Object.keys(patch).length === 0) {
        throw new LiveUiError("Provide at least one appearance property to change (theme, colorTheme, backdrop, or createTheme).");
      }

      if (pendingTheme !== undefined) {
        assertAllowed?.();
        const created = await host.createTheme!(pendingTheme, assertAllowed);
        if (patch.colorTheme === undefined) {
          patch.colorTheme = created.id;
          changed.unshift(`created and applied theme "${created.name}" (${created.id})`);
        } else {
          changed.unshift(`created theme "${created.name}" (${created.id})`);
        }
      }

      assertAllowed?.();
      // Merge backdrop against the latest settings AFTER createTheme completes so concurrent edits are preserved.
      if (backdropUpdates !== undefined) {
        patch.backdrop = { ...host.getSettings().backdrop, ...backdropUpdates };
      }
      const saved = host.updateSettings(patch);
      return textResult(
        `Updated Klein appearance (${changed.join(", ")}). Active: theme=${saved.theme}, colorTheme=${saved.colorTheme}.`,
      );
    });
  }

  // ---- Internal helpers ------------------------------------------------------------------------

  #serialized<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#opChain.then(work, work);
    this.#opChain = next.catch(() => undefined);
    return next;
  }

  /**
   * Resolves `htmlPath` / `cssPath` strictly within the chat's working directory
   * (following symlinks via `realpath` before confining) and reads bounded bytes
   * from a single open file descriptor to avoid TOCTOU races.
   */
  async #resolveFilePaths(
    input: UiSurfaceInput | Record<string, unknown>,
    cwd?: string,
  ): Promise<Record<string, unknown>> {
    if (input === null || typeof input !== "object" || Array.isArray(input)) {
      throw new LiveUiError("Surface must be an object.");
    }
    const copy: Record<string, unknown> = { ...(input as Record<string, unknown>) };
    if (typeof copy["htmlPath"] === "string" && copy["htmlPath"].trim() !== "") {
      copy["html"] = await readConfinedFile(copy["htmlPath"].trim(), cwd, [".html", ".htm"], UI_MAX_HTML_BYTES, "htmlPath");
      delete copy["htmlPath"];
    }
    if (typeof copy["cssPath"] === "string" && copy["cssPath"].trim() !== "") {
      copy["css"] = await readConfinedFile(copy["cssPath"].trim(), cwd, [".css"], UI_MAX_CSS_BYTES, "cssPath");
      delete copy["cssPath"];
    }
    return copy;
  }

  #pushUndo(): void {
    this.#history.push({
      surfaces: this.#surfaces.map((surface) => structuredClone(surface)),
      openModalId: this.#openModalId,
    });
    if (this.#history.length > UI_MAX_HISTORY) {
      this.#history.splice(0, this.#history.length - UI_MAX_HISTORY);
    }
  }

  /** Strictly monotonic timestamp so recreating a surface in the same millisecond gets a fresh instance key. */
  #nextTimestamp(): number {
    const now = Date.now();
    this.#lastTimestamp = now > this.#lastTimestamp ? now : this.#lastTimestamp + 1;
    return this.#lastTimestamp;
  }

  #captureRollback(): { surfaces: UiSurface[]; openModalId: string | null; history: UndoSnapshot[]; suspendSeq: number } {
    return {
      surfaces: this.#surfaces.map((surface) => structuredClone(surface)),
      openModalId: this.#openModalId,
      // Shallow copy of the snapshot stack preserves exact entries even when #pushUndo evicts at UI_MAX_HISTORY.
      history: [...this.#history],
      suspendSeq: this.#suspendSeq,
    };
  }

  #restoreRollback(saved: { surfaces: UiSurface[]; openModalId: string | null; history: UndoSnapshot[]; suspendSeq: number }): void {
    this.#surfaces = saved.surfaces;
    // Never reopen a modal that a concurrent Pause/Resume cleared while this failing save was pending.
    this.#openModalId = this.#suspended || this.#suspendSeq !== saved.suspendSeq ? null : saved.openModalId;
    this.#history = saved.history;
  }

  async #commit(options: {
    persist: boolean;
    rollback?: { surfaces: UiSurface[]; openModalId: string | null; history: UndoSnapshot[]; suspendSeq: number };
    assertAllowed?: () => void;
  }): Promise<LiveUiState> {
    try {
      options.assertAllowed?.();
      if (options.persist) {
        const snapshotSurfaces = this.#surfaces.map((surface) => structuredClone(surface));
        // `#enqueueSave` checks `assertAllowed` synchronously on the exact turn `renameSync`
        // replaces `state.json`, so disk and memory always commit or abort together.
        await this.#enqueueSave(
          () => ({
            version: 1,
            suspended: this.#suspended,
            surfaces: snapshotSurfaces,
          }),
          options.assertAllowed,
        );
      }
    } catch (error) {
      if (options.rollback !== undefined) this.#restoreRollback(options.rollback);
      throw error;
    }
    this.#committedSurfaces = this.#surfaces.map((surface) => structuredClone(surface));
    this.#committedOpenModalId = this.#openModalId;
    this.#committedUndoCount = this.#history.length;
    this.#revision += 1;
    const state = this.snapshot();
    this.#options.onChange?.(state);
    return state;
  }

  #enqueueSave(buildData: () => PersistedUiFile, assertAllowed?: () => void): Promise<void> {
    const run = async () => {
      assertAllowed?.();
      const seqForSave = this.#suspendSeq;
      const data = buildData();
      const json = JSON.stringify(data, null, 2);
      if (Buffer.byteLength(json, "utf8") > MAX_STATE_FILE_BYTES) {
        throw new LiveUiError(
          `Live UI state exceeds the ${Math.round(MAX_STATE_FILE_BYTES / (1024 * 1024))} MiB storage limit; remove or trim a surface first.`,
        );
      }
      await mkdir(this.#options.root, { recursive: true });
      assertAllowed?.();
      const file = join(this.#options.root, STATE_FILE);
      const nonce = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
      const tmp = join(this.#options.root, `.${STATE_FILE}.tmp-${nonce}`);
      const bak = join(this.#options.root, `${STATE_FILE}.bak`);
      const bakTmp = join(this.#options.root, `.${STATE_FILE}.bak.tmp-${nonce}`);
      await writeFile(tmp, json);
      try {
        // Synchronous authorization + optimistic disk conflict check + valid-only atomic backup + atomic rename:
        // zero awaits between checks and commit; never overwrites a valid external edit (even if state.json was
        // previously missing or malformed), never copies malformed JSON over `.bak`, and never opens `.bak`
        // directly for writing (so a FIFO at `.bak` can never block Electron's main process).
        assertAllowed?.();
        let existingValidRaw: string | null = null;
        const onDiskNow = readRegularFileSync(file);
        if (onDiskNow !== null) {
          const diskIsValid = parseUiFileText(onDiskNow) !== null;
          if (diskIsValid && onDiskNow !== this.#lastDiskRaw) {
            throw new ExternalDiskConflictError("state.json was modified externally during save; please retry.");
          }
          if (diskIsValid) existingValidRaw = onDiskNow;
        }
        if (existingValidRaw !== null) {
          try {
            writeFileSync(bakTmp, existingValidRaw, { flag: "wx" });
            renameSync(bakTmp, bak);
          } catch {
            try {
              unlinkSync(bakTmp);
            } catch {
              // Ignore cleanup error.
            }
          }
        }
        renameSync(tmp, file);
        this.#lastDiskRaw = json;
        if (seqForSave > this.#suspendedPersistedSeq && data.suspended === this.#suspended) {
          this.#suspendedPersistedSeq = seqForSave;
        }
      } catch (error) {
        await rm(tmp, { force: true }).catch(() => undefined);
        throw error;
      }
    };
    const next = this.#writeChain.then(run, run);
    this.#writeChain = next.catch(() => undefined);
    return next;
  }

  /** Reconciles an external edit to state.json before a mutation overwrites it (even inside the watcher debounce). */
  async #reconcileExternalDiskEdit(): Promise<boolean> {
    if (!this.#loaded) return false;
    const rawText = await readRegularFile(join(this.#options.root, STATE_FILE));
    if (rawText === null || rawText === this.#lastDiskRaw) return false;
    if (this.#reloadTimer !== undefined) {
      clearTimeout(this.#reloadTimer);
      this.#reloadTimer = undefined;
    }
    const changed = await this.#loadFromDisk();
    if (changed) this.#options.onChange?.(this.snapshot());
    return changed;
  }

  async #loadFromDisk(seqBefore = this.#suspendSeq): Promise<boolean> {
    const file = join(this.#options.root, STATE_FILE);
    const bak = join(this.#options.root, `${STATE_FILE}.bak`);
    const rawMain = await readRegularFile(file);
    const parsedMain = rawMain !== null ? parseUiFileText(rawMain) : null;
    const parsed = parsedMain ?? (await readUiFile(bak));
    // If state.json is valid, track its exact raw text; if malformed (fell back to .bak), clear #lastDiskRaw
    // so the next save can repair state.json without copying malformed JSON over .bak.
    this.#lastDiskRaw = parsedMain !== null ? rawMain : null;
    const wasLoaded = this.#loaded;
    this.#loaded = true;
    if (!parsed) {
      if (!wasLoaded && this.#suspendSeq > this.#suspendedPersistedSeq) {
        void this.#enqueueSave(() => ({
          version: 1,
          suspended: this.#suspended,
          surfaces: this.#committedSurfaces.map((surface) => structuredClone(surface)),
        })).catch(() => {
          console.warn("klein ui: failed to persist suspended state.");
        });
      }
      return false;
    }
    const validated: UiSurface[] = [];
    const seen = new Set<string>();
    const now = Date.now();
    for (const raw of parsed.surfaces) {
      if (validated.length >= UI_MAX_SURFACES) break;
      try {
        const createdAt = typeof raw?.createdAt === "number" && Number.isFinite(raw.createdAt) ? raw.createdAt : now;
        const updatedAt = typeof raw?.updatedAt === "number" && Number.isFinite(raw.updatedAt) ? raw.updatedAt : createdAt;
        const createdByChatId =
          typeof raw?.createdByChatId === "string" && raw.createdByChatId.trim() !== "" ? raw.createdByChatId : undefined;
        const surface = validateSurface(raw, {
          now: updatedAt,
          ...(createdByChatId !== undefined ? { chatId: createdByChatId } : {}),
        });
        surface.createdAt = createdAt;
        surface.updatedAt = updatedAt;
        if (seen.has(surface.id)) continue;
        seen.add(surface.id);
        validated.push(surface);
      } catch {
        // Ignore malformed hand-edited entries rather than throwing away the rest.
      }
    }
    // Never overwrite an unpersisted or newer in-memory Pause/Resume decision with disk's older `suspended` flag,
    // and never let a `.bak` fallback after a corrupt `state.json` undo an already-loaded Pause state.
    const fellBackToBackup = parsedMain === null;
    const suspendLocked =
      this.#suspendSeq !== seqBefore
      || this.#suspendSeq > this.#suspendedPersistedSeq
      || (wasLoaded && fellBackToBackup);
    const nextSuspended = suspendLocked ? this.#suspended : parsed.suspended;
    const surfacesChanged = JSON.stringify(this.#surfaces) !== JSON.stringify(validated);
    const before = JSON.stringify({ suspended: this.#suspended, surfaces: this.#surfaces });
    const after = JSON.stringify({ suspended: nextSuspended, surfaces: validated });
    if (before === after) {
      if (this.#suspendSeq > this.#suspendedPersistedSeq && parsed.suspended !== this.#suspended) {
        void this.#enqueueSave(() => ({
          version: 1,
          suspended: this.#suspended,
          surfaces: this.#committedSurfaces.map((surface) => structuredClone(surface)),
        })).catch(() => {
          console.warn("klein ui: failed to persist suspended state.");
        });
      }
      return false;
    }
    const diskChangedSuspended = this.#suspended !== nextSuspended;
    this.#suspended = nextSuspended;
    // Any disk-driven Pause/Resume transition (including recovering a paused `.bak` on startup)
    // bumps `#suspendSeq` AND advances `#suspendedPersistedSeq` so a recovered backup is never treated
    // as an unpersisted local Pause that locks out a later repaired `state.json`.
    if (diskChangedSuspended) {
      this.#suspendSeq += 1;
      this.#suspendedPersistedSeq = this.#suspendSeq;
    }
    this.#surfaces = validated;
    this.#committedSurfaces = validated.map((surface) => structuredClone(surface));
    // An external surface edit invalidates pre-edit undo snapshots so Undo can never erase external changes.
    if (wasLoaded && surfacesChanged) {
      this.#history = [];
      this.#committedUndoCount = 0;
    }
    for (const surface of validated) {
      if (surface.createdAt > this.#lastTimestamp) this.#lastTimestamp = surface.createdAt;
    }
    if (this.#openModalId !== null && (this.#suspended || !this.#surfaces.some((s) => s.id === this.#openModalId && s.kind === "modal"))) {
      this.#openModalId = null;
    }
    this.#committedOpenModalId = this.#openModalId;
    this.#revision += 1;
    if (this.#suspendSeq > this.#suspendedPersistedSeq && parsed.suspended !== this.#suspended) {
      void this.#enqueueSave(() => ({
        version: 1,
        suspended: this.#suspended,
        surfaces: this.#committedSurfaces.map((surface) => structuredClone(surface)),
      })).catch(() => {
        console.warn("klein ui: failed to persist suspended state.");
      });
    }
    return true;
  }

  #startWatcher(): void {
    try {
      const watcher = watch(this.#options.root, (_event, filename) => {
        if (filename !== null && filename !== STATE_FILE) return;
        // Inspect immediately on each OS watch event: if an external edit sets `suspended: true`,
        // apply Pause in memory IMMEDIATELY (so `pauseEpoch()` returns `null` right away and blocks
        // new approvals/commands even during the 250ms debounce, and a fast Pause->Resume cycle still bumps `#suspendSeq`).
        try {
          const raw = readRegularFileSync(join(this.#options.root, STATE_FILE));
          if (raw !== null && raw !== this.#lastDiskRaw) {
            const parsed = parseUiFileText(raw);
            if (parsed !== null && parsed.suspended && !this.#suspended && this.#suspendSeq === this.#suspendedPersistedSeq) {
              this.#suspended = true;
              this.#openModalId = null;
              this.#committedOpenModalId = null;
              this.#suspendSeq += 1;
              this.#suspendedPersistedSeq = this.#suspendSeq;
              this.#revision += 1;
              this.#options.onChange?.(this.snapshot());
            }
          }
        } catch {
          // Ignore transient read errors while an external editor writes state.json.
        }
        // Never blindly drop events during a suppression window: debounce and reconcile
        // against in-memory state (`before === after` makes our own writes a cheap no-op,
        // while any external edit immediately after a save is always picked up).
        clearTimeout(this.#reloadTimer);
        this.#reloadTimer = setTimeout(() => {
          this.#reloadTimer = undefined;
          const seqAtTrigger = this.#suspendSeq;
          void this.#serialized(async () => {
            const changed = await this.#loadFromDisk(seqAtTrigger);
            if (changed) this.#options.onChange?.(this.snapshot());
          });
        }, 250);
      });
      watcher.on("error", () => watcher.close());
      this.#watcher = watcher;
    } catch {
      // Folder watch optional.
    }
  }

  #listen(): Promise<BridgeServer<Binding>> {
    this.#bridge ??= (async () => {
      const path = await bridgeSocketPath(this.#options.runtimeDir, process.pid, "ui");
      return BridgeServer.listen<Binding>({
        path,
        ended: UI_ACCESS_ENDED,
        handle: (binding, tool, args, signal) =>
          this.call(binding.chatId, tool, args, binding.cwd, () => binding.mode, signal, () => binding.revoked === true),
      });
    })();
    this.#bridge.catch(() => (this.#bridge = undefined));
    return this.#bridge;
  }

  #listenHttp(): Promise<McpHttpServer<Binding>> {
    const peer = mcpHttpPeer<Binding>(this.#platform, (binding) => binding.agentPid);
    this.#http ??= McpHttpServer.listen<Binding>({
      name: UI_SERVER_NAME,
      version: this.#options.version ?? "0.0.0",
      instructions: UI_INSTRUCTIONS,
      tools: UI_TOOLS,
      ended: UI_ACCESS_ENDED,
      ...(peer !== undefined ? { peer } : {}),
      handle: (binding, tool, args, signal) =>
        this.call(binding.chatId, tool, args, binding.cwd, () => binding.mode, signal, () => binding.revoked === true),
    });
    this.#http.catch(() => (this.#http = undefined));
    return this.#http;
  }
}

/**
 * Stages a custom theme JSON file in a hidden temp file inside `dir` (ignored by ThemeLibrary's
 * dotfile filter), then synchronously verifies authorization + that the destination is not a
 * symlink or non-regular file (never opening a FIFO or leaving a partial/empty destination)
 * immediately before atomically replacing it via `renameSync`.
 */
export async function writeCustomThemeFile(
  dir: string,
  fileName: string,
  content: string,
  assertAllowed?: () => void,
): Promise<void> {
  assertAllowed?.();
  if (!/^[a-z0-9][a-z0-9_-]{0,63}\.json$/.test(fileName)) {
    throw new LiveUiError(`Invalid theme filename "${fileName}".`);
  }
  await mkdir(dir, { recursive: true });
  assertAllowed?.();
  const target = join(dir, fileName);
  const existing = await lstat(target).catch(() => null);
  if (existing !== null) {
    if (existing.isSymbolicLink()) {
      throw new LiveUiError(`Refusing to overwrite symlinked theme file "${fileName}".`);
    }
    if (!existing.isFile()) {
      throw new LiveUiError(`Theme path "${fileName}" is not a regular file.`);
    }
  }
  const tmp = join(dir, `.${fileName}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`);
  const flags = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | (fsConstants.O_NOFOLLOW ?? 0);
  const handle = await open(tmp, flags, 0o600);
  try {
    await handle.writeFile(content, "utf8");
  } catch (error) {
    await handle.close().catch(() => undefined);
    await rm(tmp, { force: true }).catch(() => undefined);
    throw error;
  }
  await handle.close();
  // Synchronous check + atomic replace: zero awaits between authorization/type check and renameSync.
  try {
    assertAllowed?.();
    const st = lstatSync(target, { throwIfNoEntry: false });
    if (st !== undefined) {
      if (st.isSymbolicLink()) {
        throw new LiveUiError(`Refusing to overwrite symlinked theme file "${fileName}".`);
      }
      if (!st.isFile()) {
        throw new LiveUiError(`Theme path "${fileName}" is not a regular file.`);
      }
    }
    renameSync(tmp, target);
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function readConfinedFile(
  rawPath: string,
  cwd: string | undefined,
  extensions: readonly string[],
  maxBytes: number,
  label: string,
): Promise<string> {
  if (!cwd) throw new LiveUiError(`${label} requires a local project working directory; pass inline content instead.`);
  if (!isAbsolute(rawPath)) throw new LiveUiError(`${label} must be an absolute path inside the chat's folder.`);
  const realRoot = await realpath(cwd).catch(() => null);
  if (realRoot === null) throw new LiveUiError("The chat's working directory is unavailable.");
  const realTarget = await realpath(rawPath).catch(() => null);
  if (realTarget === null) throw new LiveUiError(`${rawPath} does not exist.`);
  const isInside = (candidate: string): boolean => {
    const rel = relative(realRoot, candidate);
    return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
  };
  if (!isInside(realTarget)) {
    throw new LiveUiError(`${label} must point to a file inside the chat's working directory.`);
  }
  if (!extensions.includes(extname(realTarget).toLowerCase())) {
    throw new LiveUiError(`${label} must point to a ${extensions.join(" or ")} file.`);
  }
  // Open non-blocking (never hangs on a FIFO) and refuse leaf symlink swaps (O_NOFOLLOW).
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0) | (fsConstants.O_NOFOLLOW ?? 0);
  const handle = await open(realTarget, flags);
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new LiveUiError(`${rawPath} is not a regular file.`);
    // Verify the opened descriptor still resolves to the confined regular file after open():
    // on Linux via /proc/self/fd, and across all platforms via post-open realpath + lstat (dev/ino) match.
    if (process.platform === "linux") {
      const fdPath = await realpath(`/proc/self/fd/${handle.fd}`).catch(() => null);
      if (fdPath === null || !isInside(fdPath) || !extensions.includes(extname(fdPath).toLowerCase())) {
        throw new LiveUiError(`${label} changed outside the chat's working directory while opening.`);
      }
    } else {
      // Walk every path segment from realRoot using lstat to ensure no ancestor became a symlink,
      // then verify the final segment matches the opened descriptor's (dev, ino) and realpath.
      const relSegments = (
        process.platform === "win32"
          ? relative(realRoot, realTarget).split(/[\\/]+/)
          : relative(realRoot, realTarget).split(sep)
      ).filter(Boolean);
      let cursor = realRoot;
      let leafStat = null;
      for (const segment of relSegments) {
        cursor = join(cursor, segment);
        const st = await lstat(cursor).catch(() => null);
        if (st === null || st.isSymbolicLink()) {
          throw new LiveUiError(`${label} changed outside the chat's working directory while opening.`);
        }
        leafStat = st;
      }
      const postReal = await realpath(cursor).catch(() => null);
      if (
        leafStat === null
        || postReal !== realTarget
        || !isInside(postReal)
        || !extensions.includes(extname(postReal).toLowerCase())
        || leafStat.dev !== info.dev
        || leafStat.ino !== info.ino
      ) {
        throw new LiveUiError(`${label} changed outside the chat's working directory while opening.`);
      }
    }
    if (info.size > maxBytes) {
      throw new LiveUiError(`${rawPath} exceeds the ${Math.round(maxBytes / 1024)} KB limit.`);
    }
    const buffer = Buffer.allocUnsafe(maxBytes + 1);
    let total = 0;
    while (total <= maxBytes) {
      const { bytesRead } = await handle.read(buffer, total, buffer.length - total, null);
      if (bytesRead === 0) break;
      total += bytesRead;
    }
    if (total > maxBytes) {
      throw new LiveUiError(`${rawPath} exceeds the ${Math.round(maxBytes / 1024)} KB limit.`);
    }
    return buffer.subarray(0, total).toString("utf8");
  } finally {
    await handle.close();
  }
}

/**
 * Resolves `dir` to its real filesystem path and verifies it matches the pre-approved real path `expectedRealDir`
 * (without re-resolving `expectedRealDir`, so retargeting a symlink after approval always fails).
 * Returns the verified `realDir` so callers execute directly in the canonical path rather than through a symlink.
 */
export async function verifyExpectedRunDir(dir: string, expectedRealDir: string): Promise<string> {
  const realDir = await realpath(dir);
  if (realDir !== expectedRealDir) {
    throw new LiveUiError("That command was approved for a different directory, so it did not run.");
  }
  return realDir;
}

export interface VerifiedRunEnvTarget {
  expectedRealDir: string;
  expectedIdentity: { dev: number; ino: number };
  pinnedFdPath?: string;
}

/**
 * Executes a `run:start` request with strict ordering: resolves the directory, verifies
 * `expectedDir` (if provided) and pins its descriptor on POSIX BEFORE loading env so a
 * directory swap during `getEnv` cannot inject environment variables, re-verifies after
 * `getEnv`, and performs the final synchronous `pauseEpoch` check AFTER all awaits
 * immediately before `start(runDir, env, boundIdentity, pinnedFd)`.
 */
export async function executeVerifiedRun<T>(options: {
  resolveDir: () => Promise<string>;
  expectedDir?: string;
  expectedIdentity?: { dev: number; ino: number };
  liveUiPauseEpoch?: number;
  getPauseEpoch: () => number | null;
  getEnv: (dir: string, verified?: VerifiedRunEnvTarget) => Promise<Record<string, string>>;
  verifyDir?: (rawDir: string, expectedRealDir: string) => Promise<string>;
  start: (
    dir: string,
    env: Record<string, string>,
    expectedIdentity?: { dev: number; ino: number },
    pinnedFd?: number,
  ) => T;
}): Promise<T> {
  const verify = options.verifyDir ?? verifyExpectedRunDir;
  const checkEpoch = () => {
    if (options.liveUiPauseEpoch !== undefined && options.getPauseEpoch() !== options.liveUiPauseEpoch) {
      throw new LiveUiError("Custom UI was paused before that command started, so it did not run.");
    }
  };
  const checkIdentity = async (dir: string, expectedId: { dev: number; ino: number }) => {
    const st = await lstat(dir);
    if (!st.isDirectory() || st.dev !== expectedId.dev || st.ino !== expectedId.ino) {
      throw new LiveUiError("That command was approved for a different directory, so it did not run.");
    }
  };
  checkEpoch();
  const rawDir = await options.resolveDir();
  const expected = typeof options.expectedDir === "string" && options.expectedDir.trim() !== "" ? options.expectedDir : undefined;
  const runDir = expected !== undefined ? await verify(rawDir, expected) : rawDir;
  let boundIdentity = options.expectedIdentity;
  let pinnedFd: number | undefined;
  let envTarget: VerifiedRunEnvTarget | undefined;
  try {
    if (expected !== undefined) {
      if (process.platform !== "win32") {
        // Pin the approved directory descriptor ONCE before `getEnv` so both environment loading
        // and command spawning bind to the exact same verified directory inode.
        const openFlags =
          fsConstants.O_RDONLY
          | (fsConstants.O_DIRECTORY ?? 0)
          | (fsConstants.O_NOFOLLOW ?? 0)
          | ((fsConstants as Record<string, number>)["O_CLOEXEC"] ?? 0);
        try {
          pinnedFd = openSync(runDir, openFlags);
        } catch {
          throw new LiveUiError("That command was approved for a different directory, so it did not run.");
        }
        const st = fstatSync(pinnedFd);
        if (!st.isDirectory()) {
          throw new LiveUiError("That command was approved for a different directory, so it did not run.");
        }
        if (boundIdentity !== undefined) {
          if (st.dev !== boundIdentity.dev || st.ino !== boundIdentity.ino) {
            throw new LiveUiError("That command was approved for a different directory, so it did not run.");
          }
        } else {
          if (process.platform === "linux" && realpathSync(`/proc/self/fd/${pinnedFd}`) !== expected) {
            throw new LiveUiError("That command was approved for a different directory, so it did not run.");
          }
          boundIdentity = { dev: st.dev, ino: st.ino };
        }
        envTarget = {
          expectedRealDir: expected,
          expectedIdentity: boundIdentity,
          ...(process.platform === "linux" ? { pinnedFdPath: `/proc/self/fd/${pinnedFd}` } : {}),
        };
      } else {
        if (boundIdentity !== undefined) {
          await checkIdentity(runDir, boundIdentity);
        } else {
          const beforeStat = await lstat(runDir);
          if (!beforeStat.isDirectory()) {
            throw new LiveUiError("That command was approved for a different directory, so it did not run.");
          }
          boundIdentity = { dev: beforeStat.dev, ino: beforeStat.ino };
        }
        envTarget = { expectedRealDir: expected, expectedIdentity: boundIdentity };
      }
    }
    checkEpoch();
    const env = await options.getEnv(runDir, envTarget);
    if (expected !== undefined) {
      await verify(rawDir, expected);
      if (boundIdentity !== undefined) {
        if (pinnedFd !== undefined) {
          const st = fstatSync(pinnedFd);
          if (!st.isDirectory() || st.dev !== boundIdentity.dev || st.ino !== boundIdentity.ino) {
            throw new LiveUiError("That command was approved for a different directory, so it did not run.");
          }
        } else {
          await checkIdentity(runDir, boundIdentity);
        }
      }
    }
    // Synchronous final check AFTER every await so a native Pause during verification can never let `start` run.
    checkEpoch();
    return options.start(runDir, env, boundIdentity, pinnedFd);
  } finally {
    if (pinnedFd !== undefined) closeSync(pinnedFd);
  }
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

/** Strictly validates explicitly supplied persisted top-level AND nested surface fields before `validateSurface` applies defaults. */
function hasValidPersistedTypes(entry: Record<string, unknown>): boolean {
  if (typeof entry["id"] !== "string" || typeof entry["kind"] !== "string" || typeof entry["name"] !== "string") return false;
  if (typeof entry["enabled"] !== "boolean") return false;
  if (typeof entry["order"] !== "number" || !Number.isFinite(entry["order"])) return false;
  if (typeof entry["createdAt"] !== "number" || !Number.isFinite(entry["createdAt"])) return false;
  if (typeof entry["updatedAt"] !== "number" || !Number.isFinite(entry["updatedAt"])) return false;
  if (entry["description"] !== undefined && typeof entry["description"] !== "string") return false;
  if (entry["createdByChatId"] !== undefined && typeof entry["createdByChatId"] !== "string") return false;
  if (entry["tags"] !== undefined && (!Array.isArray(entry["tags"]) || !entry["tags"].every((t) => typeof t === "string"))) return false;
  if (entry["icon"] !== undefined && typeof entry["icon"] !== "string") return false;
  if (entry["iconOnly"] !== undefined && typeof entry["iconOnly"] !== "boolean") return false;
  if (entry["tooltip"] !== undefined && typeof entry["tooltip"] !== "string") return false;
  if (entry["badge"] !== undefined && typeof entry["badge"] !== "string") return false;
  if (entry["dismissible"] !== undefined && typeof entry["dismissible"] !== "boolean") return false;
  if (entry["collapsible"] !== undefined && typeof entry["collapsible"] !== "boolean") return false;
  if (entry["collapsed"] !== undefined && typeof entry["collapsed"] !== "boolean") return false;
  if (entry["subtitle"] !== undefined && typeof entry["subtitle"] !== "string") return false;
  if (entry["height"] !== undefined && (typeof entry["height"] !== "number" || !Number.isFinite(entry["height"]))) return false;
  if (entry["width"] !== undefined && (typeof entry["width"] !== "number" || !Number.isFinite(entry["width"]))) return false;
  // Validate kind-specific nested structures so malformed persisted objects (e.g., modal `content: null`)
  // are never silently normalized into empty defaults and copied over `.bak`.
  switch (entry["kind"]) {
    case "style":
      if (entry["tokens"] !== undefined && !isPlainObject(entry["tokens"])) return false;
      if (entry["css"] !== undefined && typeof entry["css"] !== "string") return false;
      break;
    case "button":
      if (typeof entry["slot"] !== "string" || typeof entry["label"] !== "string" || !isPlainObject(entry["action"])) return false;
      if (entry["activeWhenStyleId"] !== undefined && typeof entry["activeWhenStyleId"] !== "string") return false;
      if (entry["activeWhenSurfaceId"] !== undefined && typeof entry["activeWhenSurfaceId"] !== "string") return false;
      break;
    case "modal": {
      if (typeof entry["title"] !== "string" || !isPlainObject(entry["content"])) return false;
      const content = entry["content"];
      if (content["kind"] === "html") {
        if (typeof content["html"] !== "string") return false;
        if (content["height"] !== undefined && (typeof content["height"] !== "number" || !Number.isFinite(content["height"]))) return false;
      } else if (content["kind"] === "structured") {
        if (content["body"] !== undefined && typeof content["body"] !== "string") return false;
        if (content["fields"] !== undefined && !Array.isArray(content["fields"])) return false;
        if (content["buttons"] !== undefined && !Array.isArray(content["buttons"])) return false;
      } else {
        return false;
      }
      break;
    }
    case "banner":
      if (typeof entry["slot"] !== "string" || typeof entry["text"] !== "string") return false;
      if (entry["html"] !== undefined && typeof entry["html"] !== "string") return false;
      if (entry["actions"] !== undefined && !Array.isArray(entry["actions"])) return false;
      break;
    case "widget": {
      if (typeof entry["slot"] !== "string" || typeof entry["title"] !== "string" || !isPlainObject(entry["content"])) return false;
      const content = entry["content"];
      if (content["kind"] === "html") {
        if (typeof content["html"] !== "string") return false;
        if (content["height"] !== undefined && (typeof content["height"] !== "number" || !Number.isFinite(content["height"]))) return false;
      } else if (content["kind"] === "structured") {
        if (content["body"] !== undefined && typeof content["body"] !== "string") return false;
        if (content["stats"] !== undefined && !Array.isArray(content["stats"])) return false;
        if (content["items"] !== undefined && !Array.isArray(content["items"])) return false;
        if (content["buttons"] !== undefined && !Array.isArray(content["buttons"])) return false;
      } else {
        return false;
      }
      break;
    }
    case "command":
      if (typeof entry["label"] !== "string" || !isPlainObject(entry["action"])) return false;
      if (entry["hint"] !== undefined && typeof entry["hint"] !== "string") return false;
      if (entry["keywords"] !== undefined && typeof entry["keywords"] !== "string") return false;
      break;
    default:
      return false;
  }
  return true;
}

/** Deep JSON structural equality so `parseUiFileText` rejects ANY persisted surface whose fields were silently dropped or coerced. */
function isDeepEqualJson(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!isDeepEqualJson(a[i], b[i])) return false;
    }
    return true;
  }
  if (typeof a === "object" && typeof b === "object") {
    const recA = a as Record<string, unknown>;
    const recB = b as Record<string, unknown>;
    const keysA = Object.keys(recA).filter((k) => recA[k] !== undefined);
    const keysB = Object.keys(recB).filter((k) => recB[k] !== undefined);
    if (keysA.length !== keysB.length) return false;
    for (const key of keysA) {
      if (!Object.prototype.hasOwnProperty.call(recB, key)) return false;
      if (!isDeepEqualJson(recA[key], recB[key])) return false;
    }
    return true;
  }
  return false;
}

function parseUiFileText(text: string): PersistedUiFile | null {
  try {
    const raw = JSON.parse(text) as unknown;
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
    const rec = raw as Record<string, unknown>;
    if (rec["version"] !== 1 || typeof rec["suspended"] !== "boolean" || !Array.isArray(rec["surfaces"])) {
      return null;
    }
    const rawSurfaces = rec["surfaces"] as unknown[];
    if (rawSurfaces.length > UI_MAX_SURFACES) return null;
    const seen = new Set<string>();
    const validated: UiSurface[] = [];
    for (const item of rawSurfaces) {
      if (item === null || typeof item !== "object" || Array.isArray(item)) return null;
      const entry = item as Record<string, unknown>;
      if (!hasValidPersistedTypes(entry)) return null;
      const createdAt = entry["createdAt"] as number;
      const updatedAt = entry["updatedAt"] as number;
      const createdByChatId =
        typeof entry["createdByChatId"] === "string" && entry["createdByChatId"].trim() !== "" ? entry["createdByChatId"] : undefined;
      const surface = validateSurface(entry, {
        now: updatedAt,
        ...(createdByChatId !== undefined ? { chatId: createdByChatId } : {}),
      });
      surface.createdAt = createdAt;
      surface.updatedAt = updatedAt;
      // Reject any persisted surface where validateSurface silently coerced or dropped a malformed nested field (e.g. numeric items[].detail).
      if (!isDeepEqualJson(entry, surface)) return null;
      if (seen.has(surface.id)) return null;
      seen.add(surface.id);
      validated.push(surface);
    }
    return {
      version: 1,
      suspended: rec["suspended"],
      surfaces: validated,
    };
  } catch {
    return null;
  }
}

const MAX_STATE_FILE_BYTES = 8 * 1024 * 1024;
const READ_CHUNK_BYTES = 64 * 1024;

/**
 * Non-blocking synchronous read of a regular file strictly bounded to `maxBytes`
 * (never blocks Electron main on a FIFO/pipe/device, and rejects overflow even if the file grows after `fstat`).
 */
function readRegularFileSync(path: string, maxBytes = MAX_STATE_FILE_BYTES): string | null {
  let fd: number;
  try {
    fd = openSync(path, fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0));
  } catch {
    return null;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > maxBytes) return null;
    const chunks: Buffer[] = [];
    let total = 0;
    const limit = maxBytes + 1;
    while (total < limit) {
      const toRead = Math.min(READ_CHUNK_BYTES, limit - total);
      const buf = Buffer.allocUnsafe(toRead);
      const bytesRead = readSync(fd, buf, 0, toRead, null);
      if (bytesRead <= 0) break;
      total += bytesRead;
      if (total > maxBytes) return null;
      chunks.push(bytesRead === toRead ? buf : buf.subarray(0, bytesRead));
    }
    return Buffer.concat(chunks, total).toString("utf8");
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

/**
 * Non-blocking async read of a regular file strictly bounded to `maxBytes`
 * (never hangs on a FIFO/pipe/device, and rejects overflow even if the file grows after `fstat`).
 */
async function readRegularFile(path: string, maxBytes = MAX_STATE_FILE_BYTES): Promise<string | null> {
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(path, fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0));
  } catch {
    return null;
  }
  try {
    const st = await handle.stat();
    if (!st.isFile() || st.size > maxBytes) return null;
    const chunks: Buffer[] = [];
    let total = 0;
    const limit = maxBytes + 1;
    while (total < limit) {
      const toRead = Math.min(READ_CHUNK_BYTES, limit - total);
      const buf = Buffer.allocUnsafe(toRead);
      const { bytesRead } = await handle.read(buf, 0, toRead, null);
      if (bytesRead <= 0) break;
      total += bytesRead;
      if (total > maxBytes) return null;
      chunks.push(bytesRead === toRead ? buf : buf.subarray(0, bytesRead));
    }
    return Buffer.concat(chunks, total).toString("utf8");
  } catch {
    return null;
  } finally {
    await handle.close();
  }
}

async function readUiFile(path: string): Promise<PersistedUiFile | null> {
  const text = await readRegularFile(path);
  return text === null ? null : parseUiFileText(text);
}

function summarizeSurface(surface: UiSurface, includeCode: boolean): Record<string, unknown> {
  if (includeCode) return surface as unknown as Record<string, unknown>;
  const common = {
    id: surface.id,
    kind: surface.kind,
    name: surface.name,
    enabled: surface.enabled,
    order: surface.order,
    ...(surface.description !== undefined ? { description: surface.description } : {}),
    ...(surface.tags !== undefined ? { tags: surface.tags } : {}),
  };
  switch (surface.kind) {
    case "style":
      return {
        ...common,
        tokenCount: surface.tokens ? Object.keys(surface.tokens).length : 0,
        cssBytes: surface.css ? Buffer.byteLength(surface.css) : 0,
      };
    case "button":
      return {
        ...common,
        slot: surface.slot,
        label: surface.label,
        ...(surface.icon !== undefined ? { icon: surface.icon } : {}),
        actionType: surface.action.type,
      };
    case "modal":
      return {
        ...common,
        title: surface.title,
        size: surface.size ?? "medium",
        contentKind: surface.content.kind,
      };
    case "banner":
      return {
        ...common,
        slot: surface.slot,
        tone: surface.tone ?? "neutral",
        text: surface.text,
        hasHtml: surface.html !== undefined,
      };
    case "widget":
      return {
        ...common,
        slot: surface.slot,
        title: surface.title,
        contentKind: surface.content.kind,
        ...(surface.position !== undefined ? { position: surface.position } : {}),
      };
    case "command":
      return {
        ...common,
        label: surface.label,
        actionType: surface.action.type,
      };
  }
}

// ---- the klein-ui:// protocol ------------------------------------------------------------------

export const UI_SCHEME_PRIVILEGES = { scheme: UI_SCHEME, privileges: { standard: true, secure: true, corsEnabled: true } } as const;

export interface UiProtocolOptions {
  /** Klein's own fonts (dist/fonts), for frames to set text in Outremer / Outremer Mono. */
  fonts: string;
  /** Returns the live HTML content for a surface id, or null if missing. */
  getHtml: (id: string) => string | null | Promise<string | null>;
}

export function resolveUiUrl(url: string): { kind: "surface"; id: string } | { kind: "font"; name: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== `${UI_SCHEME}:` || parsed.username || parsed.password) return null;
  const segments = parsed.pathname.split("/").filter(Boolean);
  if (parsed.hostname === "surface" && segments.length === 1) {
    let id: string;
    try {
      id = decodeURIComponent(segments[0]!);
    } catch {
      return null;
    }
    return isUiSurfaceId(id) ? { kind: "surface", id } : null;
  }
  if (
    parsed.hostname === "assets"
    && segments.length === 2
    && segments[0] === "fonts"
    && /^[a-z0-9-]+\.woff2$/.test(segments[1]!)
  ) {
    return { kind: "font", name: segments[1]! };
  }
  return null;
}

/** Registers the klein-ui:// protocol handler. Call once after app `ready`. */
export function handleUiProtocol(options: UiProtocolOptions): void {
  protocol.handle(UI_SCHEME, async (request) => {
    const target = resolveUiUrl(request.url);
    if (target === null) return missingPage();
    if (target.kind === "font") {
      try {
        return new Response(await readFile(resolve(options.fonts, target.name)), {
          headers: {
            "content-type": "font/woff2",
            "access-control-allow-origin": "*",
            "cache-control": "max-age=86400",
          },
        });
      } catch {
        return new Response(null, { status: 404 });
      }
    }
    const html = await options.getHtml(target.id);
    if (html === null) return missingPage();
    return new Response(uiDocument(html), {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": UI_FRAME_CSP,
        "x-content-type-options": "nosniff",
        "cache-control": "no-store",
      },
    });
  });
}

function missingPage(): Response {
  return new Response(UI_MISSING_PAGE, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": UI_FRAME_CSP,
      "cache-control": "no-store",
    },
  });
}

export { EMPTY_LIVE_UI_STATE };
