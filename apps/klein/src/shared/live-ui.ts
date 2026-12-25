// Klein Live UI: runtime-modifiable appearance, styles, buttons, modals,
// banners, widgets, and palette commands. Shared across main, preload,
// renderer, and the klein-ui MCP server (no Node or DOM imports).

import type { BackdropSetting, DirTarget, ThemeSetting } from "./ipc.js";
import type { ThemePalette } from "./themes.js";

/** The agent sees the tools under mcp__klein-ui__* (Codex: klein-ui/*). */
export const UI_SERVER_NAME = "klein-ui";
/** Where the stdio server finds Klein's bridge socket, and the chat's token. */
export const UI_SOCKET_ENV = "KLEIN_UI_SOCKET";
export const UI_TOKEN_ENV = "KLEIN_UI_TOKEN";
/** Privileged Electron scheme serving sandboxed interactive HTML modals, widgets and banners. */
export const UI_SCHEME = "klein-ui";

/** Bounds to keep Live UI snappy, safe and recoverable. */
export const UI_MAX_SURFACES = 64;
export const UI_MAX_CSS_BYTES = 128 * 1024;
export const UI_MAX_HTML_BYTES = 512 * 1024;
export const UI_MAX_STATE_BYTES = 64 * 1024;
export const UI_MAX_HISTORY = 30;
export const UI_MAX_BUNDLE_ITEMS = 16;
export const UI_MAX_SEQUENCE_ACTIONS = 8;
export const UI_MAX_COMMAND_CHARS = 2000;
export const UI_MAX_URL_CHARS = 2048;
export const UI_MAX_CONFIRM_MESSAGE = 1000;
export const UI_MAX_CONFIRM_DETAIL = 4000;

const SURFACE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const TOKEN_KEY_RE = /^--[a-zA-Z0-9_-]{1,64}$/;
const FIELD_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$/;

/** Curated icon names rendered natively across buttons, modals, banners and widgets. */
export const UI_ICON_NAMES = [
  "sparkles",
  "wand",
  "palette",
  "sliders",
  "timer",
  "clock",
  "bell",
  "bookmark",
  "star",
  "heart",
  "flame",
  "zap",
  "rocket",
  "coffee",
  "book",
  "terminal",
  "code",
  "play",
  "pause",
  "square",
  "plus",
  "check",
  "x",
  "eye",
  "eye-off",
  "moon",
  "sun",
  "layout",
  "panel-right",
  "layers",
  "compass",
  "music",
  "volume",
  "message",
  "search",
  "settings",
  "shield",
  "lock",
  "unlock",
  "refresh",
  "download",
  "upload",
  "link",
  "folder",
  "file",
  "git-branch",
  "bug",
  "lightbulb",
  "pin",
  "flag",
  "hash",
  "globe",
] as const;

export type UiIconName = (typeof UI_ICON_NAMES)[number];

export const UI_SURFACE_KINDS = ["style", "button", "modal", "banner", "widget", "command"] as const;
export type UiSurfaceKind = (typeof UI_SURFACE_KINDS)[number];

export const UI_BUTTON_SLOTS = ["toolbar", "sidebar-nav", "composer", "floating"] as const;
export type UiButtonSlot = (typeof UI_BUTTON_SLOTS)[number];

export const UI_BANNER_SLOTS = ["top", "bottom"] as const;
export type UiBannerSlot = (typeof UI_BANNER_SLOTS)[number];

export const UI_WIDGET_SLOTS = ["sidebar-top", "floating", "side-panel"] as const;
export type UiWidgetSlot = (typeof UI_WIDGET_SLOTS)[number];

export const UI_KLEIN_COMMANDS = [
  "new-tab",
  "search",
  "settings",
  "review",
  "run",
  "toggle-history",
  "next-attention",
  "find",
] as const;
export type UiKleinCommand = (typeof UI_KLEIN_COMMANDS)[number];

export type UiButtonVariant = "default" | "primary" | "ghost" | "accent" | "danger";
export type UiBannerTone = "neutral" | "accent" | "success" | "warning" | "danger";
export type UiModalSize = "compact" | "medium" | "wide";
export type UiFloatingPosition = "bottom-right" | "bottom-left" | "top-right";

/** What happens when the user clicks a custom button, submits a modal, or invokes a command. */
export type UiAction =
  | { type: "open-modal"; modalId: string }
  | { type: "close-modal" }
  | { type: "toggle-surface"; surfaceId: string }
  | { type: "set-surface-enabled"; surfaceId: string; enabled: boolean }
  | { type: "toggle-style"; styleId: string }
  | { type: "send-prompt"; prompt: string; submit?: boolean }
  | { type: "run-command"; command: string }
  | { type: "set-theme"; colorTheme?: string; mode?: ThemeSetting }
  | { type: "klein-command"; command: UiKleinCommand }
  | { type: "open-url"; url: string }
  | { type: "notify"; message: string; tone?: "info" | "done" | "warning" }
  | { type: "copy"; text: string }
  | { type: "sequence"; actions: UiAction[] };

export interface UiSurfaceBase {
  id: string;
  kind: UiSurfaceKind;
  name: string;
  description?: string;
  enabled: boolean;
  order: number;
  createdAt: number;
  updatedAt: number;
  createdByChatId?: string;
  tags?: string[];
}

/** Named live CSS and/or CSS custom-property token overrides. */
export interface UiStyleSurface extends UiSurfaceBase {
  kind: "style";
  tokens?: Record<string, string>;
  css?: string;
}

/** A custom button mounted into one of Klein's chrome slots. */
export interface UiButtonSurface extends UiSurfaceBase {
  kind: "button";
  slot: UiButtonSlot;
  label: string;
  icon?: string;
  iconOnly?: boolean;
  tooltip?: string;
  badge?: string;
  variant?: UiButtonVariant;
  /** Shows active/pressed state while this style surface is enabled. */
  activeWhenStyleId?: string;
  /** Shows active/pressed state while this surface is enabled or modal is open. */
  activeWhenSurfaceId?: string;
  action: UiAction;
}

export type UiModalFieldType = "text" | "textarea" | "select" | "toggle" | "number" | "range" | "color";

export interface UiModalField {
  id: string;
  label: string;
  type: UiModalFieldType;
  placeholder?: string;
  defaultValue?: string | number | boolean;
  options?: Array<{ value: string; label: string }>;
  min?: number;
  max?: number;
  step?: number;
  hint?: string;
}

export interface UiModalButton {
  id: string;
  label: string;
  variant?: "default" | "primary" | "danger";
  action?: UiAction;
  /** Close the modal after running its action (default true). */
  close?: boolean;
}

export type UiModalContent =
  | {
      kind: "structured";
      body?: string;
      fields?: UiModalField[];
      buttons?: UiModalButton[];
    }
  | {
      kind: "html";
      html: string;
      /** Initial height in pixels (auto-resized by the frame up to 760px). */
      height?: number;
    };

/** A reusable or immediately-opened custom modal dialog. */
export interface UiModalSurface extends UiSurfaceBase {
  kind: "modal";
  title: string;
  subtitle?: string;
  icon?: string;
  size?: UiModalSize;
  content: UiModalContent;
}

export interface UiInlineAction {
  id: string;
  label: string;
  variant?: "default" | "primary" | "ghost" | "danger";
  action: UiAction;
}

/** A slim bar mounted above the panes or along the bottom of the window. */
export interface UiBannerSurface extends UiSurfaceBase {
  kind: "banner";
  slot: UiBannerSlot;
  tone?: UiBannerTone;
  icon?: string;
  text: string;
  subtext?: string;
  dismissible?: boolean;
  actions?: UiInlineAction[];
  /** Optional sandboxed interactive HTML replacing the structured text row. */
  html?: string;
  height?: number;
}

export interface UiWidgetStat {
  label: string;
  value: string;
  tone?: "neutral" | "accent" | "good" | "warn" | "bad";
}

export interface UiWidgetItem {
  id: string;
  label: string;
  detail?: string;
  badge?: string;
  action?: UiAction;
}

export type UiWidgetContent =
  | {
      kind: "structured";
      body?: string;
      stats?: UiWidgetStat[];
      items?: UiWidgetItem[];
      buttons?: UiInlineAction[];
    }
  | {
      kind: "html";
      html: string;
    };

/** A live card or drawer mounted in the sidebar, floating over the workspace, or in the side panel. */
export interface UiWidgetSurface extends UiSurfaceBase {
  kind: "widget";
  slot: UiWidgetSlot;
  title: string;
  icon?: string;
  collapsible?: boolean;
  collapsed?: boolean;
  position?: UiFloatingPosition;
  width?: number;
  height?: number;
  content: UiWidgetContent;
}

/** A custom command registered directly into Klein's Command Palette (Cmd/Ctrl+K). */
export interface UiCommandSurface extends UiSurfaceBase {
  kind: "command";
  label: string;
  hint?: string;
  keywords?: string;
  action: UiAction;
}

export type UiSurface =
  | UiStyleSurface
  | UiButtonSurface
  | UiModalSurface
  | UiBannerSurface
  | UiWidgetSurface
  | UiCommandSurface;

/** Input shape for creating or updating a surface (timestamps/order optional). */
export type UiSurfaceInput =
  | (Omit<UiStyleSurface, "createdAt" | "updatedAt" | "enabled" | "order"> & { enabled?: boolean; order?: number })
  | (Omit<UiButtonSurface, "createdAt" | "updatedAt" | "enabled" | "order"> & { enabled?: boolean; order?: number })
  | (Omit<UiModalSurface, "createdAt" | "updatedAt" | "enabled" | "order"> & { enabled?: boolean; order?: number })
  | (Omit<UiBannerSurface, "createdAt" | "updatedAt" | "enabled" | "order"> & { enabled?: boolean; order?: number })
  | (Omit<UiWidgetSurface, "createdAt" | "updatedAt" | "enabled" | "order"> & { enabled?: boolean; order?: number })
  | (Omit<UiCommandSurface, "createdAt" | "updatedAt" | "enabled" | "order"> & { enabled?: boolean; order?: number });

/** Snapshot pushed to the renderer and returned in bootstrap. */
export interface LiveUiState {
  version: 1;
  /** Safe mode: suspends all custom CSS and surfaces without deleting them. */
  suspended: boolean;
  /** Currently open custom modal id, or null. */
  openModalId: string | null;
  /** Monotonic revision counter for cache-busting HTML frames. */
  revision: number;
  surfaces: UiSurface[];
  undoCount: number;
}

export const EMPTY_LIVE_UI_STATE: LiveUiState = {
  version: 1,
  suspended: false,
  openModalId: null,
  revision: 0,
  surfaces: [],
  undoCount: 0,
};

export interface UiAppearancePatch {
  theme?: ThemeSetting;
  colorTheme?: string;
  backdrop?: Partial<BackdropSetting>;
  createTheme?: {
    id: string;
    name: string;
    light?: ThemePalette;
    dark?: ThemePalette;
  };
}

/** Messages flowing between sandboxed klein-ui:// frames and the renderer host. */
export interface UiFrameTheme {
  dark: boolean;
  vars: Record<string, string>;
}

export interface UiFrameContext {
  surfaceId: string;
  slot: string;
  projectName?: string;
  chatTitle?: string;
}

export type UiFrameMessage =
  | { kleinUi: 1; type: "ready" }
  | { kleinUi: 1; type: "size"; height: number }
  | { kleinUi: 1; type: "state"; state: unknown }
  | { kleinUi: 1; type: "action"; action: UiAction; userActivated?: boolean }
  | { kleinUi: 1; type: "close" }
  | { kleinUi: 1; type: "focus-edge"; direction: "forward" | "backward" }
  | { kleinUi: 1; type: "open"; href: string }
  | { kleinUi: 1; type: "error"; message: string };

export type UiHostMessage =
  | { kleinUi: 1; type: "init"; theme: UiFrameTheme; state: unknown; context: UiFrameContext }
  | { kleinUi: 1; type: "theme"; theme: UiFrameTheme }
  | { kleinUi: 1; type: "context"; context: UiFrameContext };

export interface LiveUiConfirmRequest {
  title: string;
  message: string;
  detail?: string;
  confirmLabel: string;
}

/** window.klein.ui preload surface. */
export interface LiveUiApi {
  getState(): Promise<LiveUiState>;
  upsert(surface: UiSurfaceInput): Promise<LiveUiState>;
  applyBundle(surfaces: UiSurfaceInput[]): Promise<LiveUiState>;
  remove(id: string): Promise<LiveUiState>;
  toggle(id: string, enabled?: boolean): Promise<LiveUiState>;
  setCollapsed(id: string, collapsed: boolean): Promise<LiveUiState>;
  setSuspended(suspended: boolean): Promise<LiveUiState>;
  openModal(modalId: string): Promise<LiveUiState>;
  closeModal(): Promise<LiveUiState>;
  undo(): Promise<LiveUiState>;
  reset(kind?: UiSurfaceKind): Promise<LiveUiState>;
  reorder(ids: string[]): Promise<LiveUiState>;
  surfaceState(id: string, instance?: number): Promise<unknown>;
  setSurfaceState(id: string, state: unknown, instance?: number): Promise<void>;
  /** OS-native confirmation dialog (outside Chromium DOM/CSS) for privileged iframe actions. */
  confirmAction(request: LiveUiConfirmRequest): Promise<boolean>;
  /**
   * Where a Run-tab command for `target` would run, resolved through symlinks
   * (realpath) before anyone approves it, and main's pause epoch: null while
   * Live UI is paused. runCommand checks both again before it starts.
   */
  resolveRunDir(target: DirTarget): Promise<{ dir: string; identity: { dev: number; ino: number }; pauseEpoch: number | null }>;
  openFolder(): Promise<void>;
  onChange(listener: (state: LiveUiState) => void): () => void;
}

// ---- URL helpers -------------------------------------------------------------------------------

export function isUiSurfaceId(id: string): boolean {
  return SURFACE_ID_RE.test(id);
}

/** Fast deterministic FNV-1a 32-bit hex digest so HTML frames reload iff their HTML changes. */
export function uiContentHash(content: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < content.length; i += 1) {
    hash ^= content.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function uiFrameUrl(id: string, version: number | string): string {
  return `${UI_SCHEME}://surface/${encodeURIComponent(id)}?v=${encodeURIComponent(String(version))}`;
}

export function isUiServerTool(name: string): boolean {
  return name.startsWith(`mcp__${UI_SERVER_NAME}__`) || name.startsWith(`${UI_SERVER_NAME}/`);
}

// ---- CSS & token sanitization ------------------------------------------------------------------

/**
 * Decodes CSS backslash escapes (`\75 rl` → `url`, `\69 mport` → `import`,
 * `\@import` → `@import`) so security checks cannot be bypassed with escaped
 * identifiers or function names.
 */
function decodeCssEscapes(input: string): string {
  return input
    .replace(/\\([0-9a-fA-F]{1,6})[ \t\r\n\f]?/g, (_match, hex: string) => {
      const code = Number.parseInt(hex, 16);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return "\uFFFD";
      try {
        return String.fromCodePoint(code);
      } catch {
        return "\uFFFD";
      }
    })
    .replace(/\\([^\r\n\f0-9a-fA-F])/g, "$1");
}

const UNSAFE_TOKEN_VALUE =
  /[;{}\\]|\/\*|\*\/|@import|(?:url|src|image|image-set|cross-fade|expression)\s*\(|(?:javascript|vbscript|http|https|file):|\/\//i;

/** Validates and cleans CSS custom-property token overrides (`--name: value`). */
export function sanitizeTokens(input: unknown): Record<string, string> {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("tokens must be an object mapping --css-variable names to values.");
  }
  const out: Record<string, string> = {};
  const entries = Object.entries(input as Record<string, unknown>);
  if (entries.length > 120) throw new Error("tokens may declare at most 120 custom properties.");
  for (const [rawKey, rawValue] of entries) {
    const key = rawKey.trim();
    if (!TOKEN_KEY_RE.test(key)) {
      throw new Error(`Invalid CSS custom property name "${key}": must start with -- and use letters, digits, - or _.`);
    }
    if (typeof rawValue !== "string") {
      throw new Error(`Token "${key}" must be a string value.`);
    }
    const value = rawValue.trim();
    if (!value || value.length > 512) {
      throw new Error(`Token "${key}" must be 1–512 characters.`);
    }
    const decoded = decodeCssEscapes(value);
    if (UNSAFE_TOKEN_VALUE.test(value) || UNSAFE_TOKEN_VALUE.test(decoded)) {
      throw new Error(`Token "${key}" contains disallowed CSS syntax.`);
    }
    out[key] = value;
  }
  return out;
}

function isSafeCssUrl(target: string): boolean {
  const cleaned = target.trim();
  if (cleaned.startsWith("#")) return true;
  if (/^data:image\/(?:png|jpeg|jpg|gif|webp|svg\+xml);/i.test(cleaned)) return true;
  return false;
}

/**
 * Advances past a CSS backslash escape starting at `slashIdx` per CSS Syntax §4.3.7:
 * handles `\\\r\n`, 1–6 hex digits with an optional single trailing whitespace/CRLF, or any single char.
 */
function advanceCssEscape(input: string, slashIdx: number): number {
  let j = slashIdx + 1;
  if (j >= input.length) return j;
  if (input[j] === "\r" && input[j + 1] === "\n") return j + 2;
  if (/[0-9a-fA-F]/.test(input[j]!)) {
    let digits = 0;
    while (j < input.length && digits < 6 && /[0-9a-fA-F]/.test(input[j]!)) {
      j += 1;
      digits += 1;
    }
    if (input[j] === "\r" && input[j + 1] === "\n") return j + 2;
    if (j < input.length && /[ \t\r\n\f]/.test(input[j]!)) return j + 1;
    return j;
  }
  return j + 1;
}

function isCssIdentOrNumPrev(c: string): boolean {
  return /[a-zA-Z0-9_%-]/.test(c) || c.charCodeAt(0) >= 0x80;
}

function isCssIdentOrNumNext(c: string): boolean {
  return /[a-zA-Z0-9_-]/.test(c) || c.charCodeAt(0) >= 0x80;
}

/**
 * Returns true when removing a CSS comment between `prev` and `next` would fuse two adjacent
 * tokens (e.g. `1px/* *\/2px`, `1/* *\/.5`, `Café/* *\/Bold`, `u/* *\/rl`, `/*`, `</`, `@import`),
 * while keeping compound selectors (`.a/* *\/.b`, `.c1/* *\/.b`, `a/* *\/:hover`, `div/* *\/[x]`)
 * intact without inserting a descendant space.
 */
function needsCssTokenSeparator(
  prev: string | undefined,
  next: string | undefined,
  next2: string | undefined,
): boolean {
  if (prev === undefined || next === undefined) return false;
  if (prev === "/" && next === "*") return true;
  if (/[0-9]/.test(prev) && next === "." && next2 !== undefined && /[0-9]/.test(next2)) return true;
  if (isCssIdentOrNumPrev(prev) && isCssIdentOrNumNext(next)) return true;
  if ((prev === "@" || prev === "#") && isCssIdentOrNumNext(next)) return true;
  if (prev === "<" && next === "/") return true;
  return false;
}

/**
 * Strips `/* ... *\/` comments (and any unclosed `/*`) in a single strict O(N) forward scan,
 * inserting a space ONLY when adjacent tokens would otherwise fuse (preserving `.a/* *\/.b`
 * as `.a.b` and `1px/* *\/2px` as `1px 2px` while preventing `/` + `*` from forming a new `/*`).
 */
function stripCommentsLinear(text: string): string {
  const out: string[] = [];
  let lastOutChar: string | undefined;
  let i = 0;
  while (i < text.length) {
    const start = text.indexOf("/*", i);
    if (start < 0) {
      const tail = text.slice(i);
      if (tail !== "") {
        out.push(tail);
        lastOutChar = tail[tail.length - 1];
      }
      break;
    }
    if (start > i) {
      const chunk = text.slice(i, start);
      out.push(chunk);
      lastOutChar = chunk[chunk.length - 1];
    }
    const end = text.indexOf("*/", start + 2);
    if (end < 0) break;
    if (needsCssTokenSeparator(lastOutChar, text[end + 2], text[end + 3])) {
      out.push(" ");
      lastOutChar = " ";
    }
    i = end + 2;
  }
  return out.join("");
}

/**
 * Strips CSS comments and decodes backslash escapes ONLY outside quoted string literals in a single O(N) pass,
 * preserving valid escaped quotes and hex escapes inside emitted CSS strings (e.g. `content: "a \"b\""`).
 * Outside strings, flushing plain runs before comments ensures hex escapes with trailing whitespace
 * (e.g. `Caf\e9 /**\/Bold`) are decoded before token separation (`Café Bold`), while comments preserve
 * compound selectors (`.a/**\/.b`) and prevent token fusion (`1/**\/.5` -> `1 .5`), guaranteeing strict
 * idempotency in one linear pass.
 * Per CSS Syntax §4.3.5, an unescaped newline immediately closes a string literal.
 */
function preprocessCssOutsideStrings(raw: string): string {
  const out: string[] = [];
  let lastOutChar: string | undefined;
  const pushOut = (chunk: string) => {
    if (chunk === "") return;
    out.push(chunk);
    lastOutChar = chunk[chunk.length - 1];
  };
  let i = 0;
  let quote: '"' | "'" | null = null;
  let plain = "";
  const flushPlain = () => {
    if (plain !== "") {
      const decoded = stripCommentsLinear(decodeCssEscapes(plain)).replace(/["'\\]/g, " ");
      if (decoded !== "") {
        if (needsCssTokenSeparator(lastOutChar, decoded[0], decoded[1])) pushOut(" ");
        pushOut(decoded);
      }
      plain = "";
    }
  };
  while (i < raw.length) {
    const ch = raw[i]!;
    if (quote !== null) {
      if (ch === "\\" && i + 1 < raw.length) {
        const next = advanceCssEscape(raw, i);
        pushOut(raw.slice(i, next));
        i = next;
        continue;
      }
      pushOut(ch);
      if (ch === quote || ch === "\n" || ch === "\r" || ch === "\f") quote = null;
      i += 1;
      continue;
    }
    if (ch === "/" && raw[i + 1] === "*") {
      flushPlain();
      const end = raw.indexOf("*/", i + 2);
      if (end < 0) break;
      i = end + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      flushPlain();
      quote = ch;
      pushOut(ch);
      i += 1;
      continue;
    }
    plain += ch;
    i += 1;
  }
  flushPlain();
  return out.join("");
}

/**
 * Rewrites dangerous CSS constructs in a single strict O(N) pass with a flat output array
 * and explicit frame stack (zero regex backtracking, zero recursive rescanning, O(1) rollback):
 * - Neutralizes `</style` tags everywhere (including inside strings, via `\3c /style` in strings).
 * - Preserves valid quoted strings verbatim (so `content: "@import status";` stays intact).
 * - Strips `@import` rules outside strings with a space (never joining `/` and `*` into `/*`).
 * - Blocks `expression(` and `behavior:` / `-moz-binding:` outside strings.
 * - Sanitizes `url()`, `src()`, `image()`, `image-set()`, `-webkit-image-set()`, `cross-fade()`.
 */
function sanitizeCssResourceFunctions(css: string): string {
  const URL_FNS = new Set(["url", "src"]);
  const IMAGE_FNS = new Set(["image", "image-set", "-webkit-image-set", "cross-fade"]);
  type Frame =
    | { kind: "url"; startLen: number; bodyStart: number; parenDepth: number }
    | { kind: "image"; startLen: number; blocked: boolean; hasVar: boolean; hasUnsafeStr: boolean; parenDepth: number }
    | { kind: "type"; parenDepth: number };

  const out: string[] = [];
  const stack: Frame[] = [];
  const markParentBlocked = () => {
    const parent = stack[stack.length - 1];
    if (parent !== undefined && parent.kind === "image") parent.blocked = true;
  };
  const isIdentChar = (c: string | undefined) => c !== undefined && /[a-zA-Z0-9_-]/.test(c);

  let i = 0;
  while (i < css.length) {
    const ch = css[i]!;
    const top = stack[stack.length - 1];

    // Quoted string literal (ends on matching quote or unescaped newline per CSS Syntax §4.3.5).
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let j = i + 1;
      while (j < css.length) {
        const cur = css[j]!;
        if (cur === "\\" && j + 1 < css.length) {
          j = advanceCssEscape(css, j);
          continue;
        }
        if (cur === quote) {
          j += 1;
          break;
        }
        if (cur === "\n" || cur === "\r" || cur === "\f") break;
        j += 1;
      }
      const rawLiteral = css.slice(i, j);
      // Neutralize `</style` inside quoted strings without regex backtracking (O(len(literal))).
      const literal = rawLiteral.replace(/<\/(?=style\b)/gi, "\\3c /");
      if (top !== undefined && top.kind === "image") {
        const inner = rawLiteral.endsWith(quote) && rawLiteral.length >= 2 ? rawLiteral.slice(1, -1) : rawLiteral.slice(1);
        if (!isSafeCssUrl(decodeCssEscapes(inner))) top.hasUnsafeStr = true;
      }
      out.push(literal);
      i = j;
      continue;
    }

    // Strip `</style...>` outside strings in strict O(N) without rescanning to EOF on unmatched `<`.
    if (ch === "<" && css.slice(i, i + 7).toLowerCase() === "</style" && !isIdentChar(css[i + 7])) {
      let j = i + 7;
      while (j < css.length && css[j] !== ">" && css[j] !== "<" && css[j] !== "\n" && css[j] !== "\r") j += 1;
      i = css[j] === ">" ? j + 1 : i + 7;
      out.push(" ");
      continue;
    }

    // Inside a url(...) or type(...) frame, only track balanced parens (no nested function dispatch).
    if (top !== undefined && (top.kind === "url" || top.kind === "type")) {
      if (ch === "(") {
        top.parenDepth += 1;
        out.push(ch);
      } else if (ch === ")") {
        top.parenDepth -= 1;
        if (top.parenDepth === 0) {
          stack.pop();
          if (top.kind === "type") {
            out.push(")");
          } else {
            const inner = css.slice(top.bodyStart, i);
            const trimmed = inner.trim();
            const unquoted =
              (trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))
                ? trimmed.slice(1, -1)
                : trimmed;
            if (isSafeCssUrl(decodeCssEscapes(unquoted))) {
              out.push(")");
            } else {
              out.length = top.startLen;
              out.push("none");
              markParentBlocked();
            }
          }
        } else {
          out.push(ch);
        }
      } else {
        out.push(ch);
      }
      i += 1;
      continue;
    }

    // Strip `@import` rules outside strings in a single linear forward scan; emit `" "` so adjacent `/` and `*` never join.
    if (ch === "@" && css.slice(i + 1, i + 7).toLowerCase() === "import" && !isIdentChar(css[i + 7])) {
      let j = i + 7;
      while (j < css.length && css[j] !== ";" && css[j] !== "{" && css[j] !== "}") {
        const c = css[j]!;
        if (c === '"' || c === "'") {
          const q = c;
          j += 1;
          while (j < css.length) {
            const sc = css[j]!;
            if (sc === "\\" && j + 1 < css.length) {
              j = advanceCssEscape(css, j);
              continue;
            }
            if (sc === q) {
              j += 1;
              break;
            }
            if (sc === "\n" || sc === "\r" || sc === "\f") break;
            j += 1;
          }
          continue;
        }
        j += 1;
      }
      if (css[j] === ";") j += 1;
      out.push(" ");
      i = j;
      continue;
    }

    // Outside url/type frames (top-level or inside an image(...) frame): check identifiers followed by `(` or `:`.
    if (/[a-zA-Z_-]/.test(ch)) {
      const start = i;
      while (i < css.length && /[a-zA-Z0-9_-]/.test(css[i]!)) i += 1;
      const ident = css.slice(start, i);
      const lower = ident.toLowerCase();
      let wsEnd = i;
      while (wsEnd < css.length && /\s/.test(css[wsEnd]!)) wsEnd += 1;
      if (css[wsEnd] === "(") {
        if (lower === "expression") {
          out.push("none(");
          i = wsEnd + 1;
          continue;
        }
        if (URL_FNS.has(lower)) {
          const startLen = out.length;
          out.push(`${ident}(`);
          stack.push({ kind: "url", startLen, bodyStart: wsEnd + 1, parenDepth: 1 });
          i = wsEnd + 1;
          continue;
        }
        if (IMAGE_FNS.has(lower)) {
          const startLen = out.length;
          out.push(`${ident}(`);
          stack.push({ kind: "image", startLen, blocked: false, hasVar: false, hasUnsafeStr: false, parenDepth: 1 });
          i = wsEnd + 1;
          continue;
        }
        if (top !== undefined && top.kind === "image") {
          if (lower === "type") {
            out.push(`${ident}(`);
            stack.push({ kind: "type", parenDepth: 1 });
            i = wsEnd + 1;
            continue;
          }
          if (lower === "var") {
            top.hasVar = true;
          }
        }
      } else if (css[wsEnd] === ":" && (lower === "behavior" || lower === "-moz-binding")) {
        out.push("--blocked:");
        i = wsEnd + 1;
        continue;
      }
      out.push(ident);
      continue;
    }

    if (top !== undefined && top.kind === "image") {
      if (ch === "(") {
        top.parenDepth += 1;
        out.push(ch);
      } else if (ch === ")") {
        top.parenDepth -= 1;
        if (top.parenDepth === 0) {
          stack.pop();
          if (top.blocked || top.hasVar || top.hasUnsafeStr) {
            out.length = top.startLen;
            out.push("none");
            markParentBlocked();
          } else {
            out.push(")");
          }
        } else {
          out.push(ch);
        }
      } else {
        out.push(ch);
      }
      i += 1;
      continue;
    }

    out.push(ch);
    i += 1;
  }

  // Any unclosed resource function at EOF collapses cleanly to `none` in O(1).
  if (stack.length > 0) {
    const outermost = stack[0]!;
    if (outermost.kind === "url" || outermost.kind === "image") {
      out.length = outermost.startLen;
      out.push("none");
    }
  }
  return out.join("");
}

const UTF8_ENCODER = new TextEncoder();

function utf8ByteLength(text: string): number {
  return UTF8_ENCODER.encode(text).byteLength;
}

/**
 * Strips dangerous constructs from user/agent CSS while keeping full creative
 * freedom over selectors, layout, colors, animations, keyframes, and variables.
 * Strictly O(N) linear time and strictly idempotent: `sanitizeCustomCss(sanitizeCustomCss(x)) === sanitizeCustomCss(x)`.
 */
export function sanitizeCustomCss(raw: string): string {
  if (utf8ByteLength(raw) > UI_MAX_CSS_BYTES) {
    throw new Error(`CSS exceeds the ${Math.round(UI_MAX_CSS_BYTES / 1024)} KB limit.`);
  }
  const preprocessed = preprocessCssOutsideStrings(raw.replaceAll("\0", ""));
  const cleaned = sanitizeCssResourceFunctions(preprocessed);
  if (utf8ByteLength(cleaned) > UI_MAX_CSS_BYTES) {
    throw new Error(`CSS exceeds the ${Math.round(UI_MAX_CSS_BYTES / 1024)} KB limit.`);
  }
  return cleaned;
}

/** Compiles all enabled style surfaces into a single CSS string for <style id="klein-custom-css">. */
export function compileLiveCss(state: LiveUiState): string {
  if (state.suspended) return "";
  const styles = state.surfaces
    .filter((surface): surface is UiStyleSurface => surface.kind === "style" && surface.enabled)
    .sort((a, b) => a.order - b.order || a.createdAt - b.createdAt);
  if (styles.length === 0) return "";
  const chunks: string[] = [];
  for (const surface of styles) {
    const parts: string[] = [];
    if (surface.tokens !== undefined && Object.keys(surface.tokens).length > 0) {
      const decls = Object.entries(surface.tokens)
        .filter(([k, v]) => TOKEN_KEY_RE.test(k) && !UNSAFE_TOKEN_VALUE.test(v) && !UNSAFE_TOKEN_VALUE.test(decodeCssEscapes(v)))
        // `!important` lets Live UI token overrides win over Klein's inline `:root` theme style properties.
        .map(([k, v]) => `  ${k}: ${v} !important;`)
        .join("\n");
      if (decls) parts.push(`:root {\n${decls}\n}`);
    }
    if (surface.css !== undefined && surface.css.trim() !== "") {
      try {
        parts.push(sanitizeCustomCss(surface.css));
      } catch {
        // Skip oversized corrupted entry on disk rather than breaking other styles.
      }
    }
    if (parts.length > 0) {
      chunks.push(`/* klein-ui: ${surface.id} */\n${parts.join("\n")}`);
    }
  }
  return chunks.join("\n\n");
}

// ---- Template interpolation for structured modal forms -----------------------------------------

/** Replaces `{{fieldId}}` placeholders with form values (unknown keys become empty string). */
export function interpolateTemplate(template: string, values: Record<string, string | number | boolean>): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_-]+)\s*\}\}/g, (_match, key: string) => {
    const value = values[key];
    if (value === undefined) return "";
    return typeof value === "boolean" ? (value ? "yes" : "no") : String(value);
  });
}

/** Applies `interpolateTemplate` across an action's text fields (for structured modal submission). */
export function interpolateAction(action: UiAction, values: Record<string, string | number | boolean>): UiAction {
  switch (action.type) {
    case "send-prompt":
      return { ...action, prompt: interpolateTemplate(action.prompt, values) };
    case "run-command":
      return { ...action, command: interpolateTemplate(action.command, values) };
    case "open-url":
      return {
        ...action,
        url: action.url.replace(/(?:\{\{|%7B%7B)(?:%20|\s)*([a-zA-Z0-9_-]+)(?:%20|\s)*(?:\}\}|%7D%7D)/gi, (_match, key: string) => {
          const value = values[key];
          if (value === undefined) return "";
          return typeof value === "boolean" ? (value ? "yes" : "no") : String(value);
        }),
      };
    case "notify":
      return { ...action, message: interpolateTemplate(action.message, values) };
    case "copy":
      return { ...action, text: interpolateTemplate(action.text, values) };
    case "sequence":
      return { type: "sequence", actions: action.actions.map((step) => interpolateAction(step, values)) };
    default:
      return action;
  }
}

// ---- Validation --------------------------------------------------------------------------------

function requireString(value: unknown, field: string, maxLen: number): string {
  if (typeof value !== "string") throw new Error(`${field} is required.`);
  const out = value.trim().slice(0, maxLen).trim();
  if (out === "") throw new Error(`${field} is required.`);
  return out;
}

function requireSurfaceId(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${field} is required.`);
  const trimmed = value.trim();
  if (!isUiSurfaceId(trimmed)) {
    throw new Error(`Invalid ${field} "${trimmed.slice(0, 64)}": use lowercase letters, digits, hyphens or underscores (1–64 chars).`);
  }
  return trimmed;
}

function optionalSurfaceId(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new Error(`${field} must be a string.`);
  const trimmed = value.trim();
  if (trimmed === "") return undefined;
  if (!isUiSurfaceId(trimmed)) {
    throw new Error(`Invalid ${field} "${trimmed.slice(0, 64)}": use lowercase letters, digits, hyphens or underscores (1–64 chars).`);
  }
  return trimmed;
}

function optionalString(value: unknown, maxLen: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") return undefined;
  const out = value.trim().slice(0, maxLen).trim();
  return out === "" ? undefined : out;
}

function optionalNumber(value: unknown, min: number, max: number): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function sanitizeIcon(value: unknown): string | undefined {
  const icon = optionalString(value, 32);
  if (icon === undefined) return undefined;
  if ((UI_ICON_NAMES as readonly string[]).includes(icon)) return icon;
  // Allow a short emoji/symbol (up to 4 code points, no angle brackets or whitespace).
  if (!/[<>]|\s/.test(icon) && [...icon].length <= 4) return icon;
  return undefined;
}

export function validateAction(input: unknown, depth = 0): UiAction {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("action must be an object with a `type`.");
  }
  const raw = input as Record<string, unknown>;
  switch (raw["type"]) {
    case "open-modal": {
      const modalId = requireSurfaceId(raw["modalId"], "action.modalId");
      return { type: "open-modal", modalId };
    }
    case "close-modal":
      return { type: "close-modal" };
    case "toggle-surface": {
      const surfaceId = requireSurfaceId(raw["surfaceId"], "action.surfaceId");
      return { type: "toggle-surface", surfaceId };
    }
    case "set-surface-enabled": {
      const surfaceId = requireSurfaceId(raw["surfaceId"], "action.surfaceId");
      if (typeof raw["enabled"] !== "boolean") throw new Error("action.enabled must be true or false.");
      return { type: "set-surface-enabled", surfaceId, enabled: raw["enabled"] };
    }
    case "toggle-style": {
      const styleId = requireSurfaceId(raw["styleId"], "action.styleId");
      return { type: "toggle-style", styleId };
    }
    case "send-prompt": {
      const submit = raw["submit"] === true;
      if (typeof raw["prompt"] !== "string" || raw["prompt"].trim() === "") {
        throw new Error("action.prompt is required.");
      }
      const trimmed = raw["prompt"].trim();
      if (submit && trimmed.length > UI_MAX_CONFIRM_DETAIL) {
        throw new Error(
          `action.prompt exceeds the ${UI_MAX_CONFIRM_DETAIL}-character limit for auto-submit (omit submit to prefill the composer instead).`,
        );
      }
      const prompt = trimmed.slice(0, 16_000).trim();
      return { type: "send-prompt", prompt, ...(submit ? { submit: true } : {}) };
    }
    case "run-command": {
      if (typeof raw["command"] !== "string" || raw["command"].trim() === "") {
        throw new Error("action.command is required.");
      }
      const command = raw["command"].trim();
      if (command.length > UI_MAX_COMMAND_CHARS) {
        throw new Error(`action.command exceeds the ${UI_MAX_COMMAND_CHARS}-character limit.`);
      }
      return { type: "run-command", command };
    }
    case "set-theme": {
      const colorTheme = optionalString(raw["colorTheme"], 200);
      const mode = raw["mode"];
      if (mode !== undefined && mode !== "system" && mode !== "light" && mode !== "dark") {
        throw new Error('action.mode must be "system", "light", or "dark".');
      }
      if (colorTheme === undefined && mode === undefined) {
        throw new Error("set-theme action needs colorTheme or mode.");
      }
      return {
        type: "set-theme",
        ...(colorTheme !== undefined ? { colorTheme } : {}),
        ...(mode !== undefined ? { mode } : {}),
      };
    }
    case "klein-command": {
      const command = raw["command"];
      if (typeof command !== "string" || !(UI_KLEIN_COMMANDS as readonly string[]).includes(command)) {
        throw new Error(`action.command must be one of: ${UI_KLEIN_COMMANDS.join(", ")}.`);
      }
      return { type: "klein-command", command: command as UiKleinCommand };
    }
    case "open-url": {
      if (typeof raw["url"] !== "string" || raw["url"].trim() === "") {
        throw new Error("action.url is required.");
      }
      const rawUrl = raw["url"].trim();
      if (rawUrl.length > UI_MAX_URL_CHARS) {
        throw new Error(`action.url exceeds the ${UI_MAX_URL_CHARS}-character limit.`);
      }
      let parsed: URL;
      try {
        parsed = new URL(rawUrl);
      } catch {
        throw new Error("action.url must be a valid https:// URL.");
      }
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        throw new Error("action.url must use http:// or https://.");
      }
      const normalized = parsed.toString();
      if (normalized.length > UI_MAX_URL_CHARS) {
        throw new Error(`action.url exceeds the ${UI_MAX_URL_CHARS}-character limit after normalization.`);
      }
      // Preserve modal `{{field}}` / `{{ field }}` placeholders that URL path normalization percent-encodes.
      const preserved = /\{\{\s*[a-zA-Z0-9_-]+\s*\}\}/.test(rawUrl)
        ? normalized.replace(/%7B%7B(?:%20|\s)*([a-zA-Z0-9_-]+)(?:%20|\s)*%7D%7D/gi, "{{$1}}")
        : normalized;
      return { type: "open-url", url: preserved };
    }
    case "notify": {
      const message = requireString(raw["message"], "action.message", 240);
      const tone = raw["tone"];
      if (tone !== undefined && tone !== "info" && tone !== "done" && tone !== "warning") {
        throw new Error('action.tone must be "info", "done", or "warning".');
      }
      return { type: "notify", message, ...(tone !== undefined ? { tone } : {}) };
    }
    case "copy": {
      const text = requireString(raw["text"], "action.text", 16_000);
      return { type: "copy", text };
    }
    case "sequence": {
      if (depth > 0) throw new Error("Nested sequence actions are not allowed.");
      if (!Array.isArray(raw["actions"]) || raw["actions"].length === 0) {
        throw new Error("sequence action needs a non-empty actions array.");
      }
      if (raw["actions"].length > UI_MAX_SEQUENCE_ACTIONS) {
        throw new Error(`sequence action may have at most ${UI_MAX_SEQUENCE_ACTIONS} steps.`);
      }
      return { type: "sequence", actions: raw["actions"].map((step) => validateAction(step, depth + 1)) };
    }
    default:
      throw new Error(`Unknown action type "${String(raw["type"])}".`);
  }
}

function validateInlineActions(input: unknown): UiInlineAction[] | undefined {
  if (input === undefined) return undefined;
  if (!Array.isArray(input)) throw new Error("actions must be an array.");
  if (input.length > 6) throw new Error("At most 6 inline actions are allowed.");
  return input.map((item, index) => {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`actions[${index}] must be an object.`);
    }
    const raw = item as Record<string, unknown>;
    const id = optionalString(raw["id"], 48) ?? `action-${index + 1}`;
    const label = requireString(raw["label"], `actions[${index}].label`, 48);
    const variant = raw["variant"];
    if (variant !== undefined && !["default", "primary", "ghost", "danger"].includes(String(variant))) {
      throw new Error(`Invalid actions[${index}].variant.`);
    }
    return {
      id,
      label,
      ...(variant !== undefined ? { variant: variant as NonNullable<UiInlineAction["variant"]> } : {}),
      action: validateAction(raw["action"]),
    };
  });
}

function validateModalFields(input: unknown): UiModalField[] | undefined {
  if (input === undefined) return undefined;
  if (!Array.isArray(input)) throw new Error("fields must be an array.");
  if (input.length > 20) throw new Error("At most 20 modal fields are allowed.");
  const seen = new Set<string>();
  return input.map((item, index) => {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`fields[${index}] must be an object.`);
    }
    const raw = item as Record<string, unknown>;
    if (typeof raw["id"] !== "string" || raw["id"].trim() === "") {
      throw new Error(`fields[${index}].id is required.`);
    }
    const id = raw["id"].trim();
    if (!FIELD_ID_RE.test(id)) throw new Error(`Invalid field id "${id.slice(0, 48)}".`);
    if (seen.has(id)) throw new Error(`Duplicate field id "${id}".`);
    seen.add(id);
    const label = requireString(raw["label"], `fields[${index}].label`, 80);
    const type = raw["type"];
    if (!["text", "textarea", "select", "toggle", "number", "range", "color"].includes(String(type))) {
      throw new Error(`Invalid field type "${String(type)}".`);
    }
    const field: UiModalField = { id, label, type: type as UiModalFieldType };
    const placeholder = optionalString(raw["placeholder"], 160);
    if (placeholder !== undefined) field.placeholder = placeholder;
    const hint = optionalString(raw["hint"], 200);
    if (hint !== undefined) field.hint = hint;
    if (
      typeof raw["defaultValue"] === "string"
      || (typeof raw["defaultValue"] === "number" && Number.isFinite(raw["defaultValue"]))
      || typeof raw["defaultValue"] === "boolean"
    ) {
      field.defaultValue = raw["defaultValue"];
    }
    if (typeof raw["min"] === "number" && Number.isFinite(raw["min"])) field.min = raw["min"];
    if (typeof raw["max"] === "number" && Number.isFinite(raw["max"])) field.max = raw["max"];
    if (typeof raw["step"] === "number" && Number.isFinite(raw["step"]) && raw["step"] > 0) field.step = raw["step"];
    if (type === "select") {
      if (!Array.isArray(raw["options"]) || raw["options"].length === 0) {
        throw new Error(`Select field "${id}" needs options.`);
      }
      field.options = raw["options"].slice(0, 50).map((opt, optIdx) => {
        if (typeof opt === "string") {
          const val = requireString(opt, `options[${optIdx}]`, 120);
          return { value: val, label: val };
        }
        if (opt === null || typeof opt !== "object") throw new Error(`Invalid option at fields[${index}].options[${optIdx}].`);
        const rec = opt as Record<string, unknown>;
        const val = requireString(rec["value"], `options[${optIdx}].value`, 120);
        const lbl = optionalString(rec["label"], 120) ?? val;
        return { value: val, label: lbl };
      });
      // Normalize select defaultValue to match normalized option values (avoiding silent fallback to options[0]).
      if (typeof field.defaultValue === "string") {
        const normalizedDefault = optionalString(field.defaultValue, 120);
        if (normalizedDefault !== undefined && field.options.some((opt) => opt.value === normalizedDefault)) {
          field.defaultValue = normalizedDefault;
        } else {
          delete field.defaultValue;
        }
      } else if (field.defaultValue !== undefined) {
        delete field.defaultValue;
      }
    }
    return field;
  });
}

function validateModalButtons(input: unknown): UiModalButton[] | undefined {
  if (input === undefined) return undefined;
  if (!Array.isArray(input)) throw new Error("buttons must be an array.");
  if (input.length > 6) throw new Error("At most 6 modal buttons are allowed.");
  return input.map((item, index) => {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`buttons[${index}] must be an object.`);
    }
    const raw = item as Record<string, unknown>;
    const id = optionalString(raw["id"], 48) ?? `btn-${index + 1}`;
    const label = requireString(raw["label"], `buttons[${index}].label`, 48);
    const variant = raw["variant"];
    if (variant !== undefined && !["default", "primary", "danger"].includes(String(variant))) {
      throw new Error(`Invalid buttons[${index}].variant.`);
    }
    return {
      id,
      label,
      ...(variant !== undefined ? { variant: variant as NonNullable<UiModalButton["variant"]> } : {}),
      ...(raw["action"] !== undefined ? { action: validateAction(raw["action"]) } : {}),
      ...(typeof raw["close"] === "boolean" ? { close: raw["close"] } : {}),
    };
  });
}

function checkHtml(html: unknown, label: string): string {
  if (typeof html !== "string" || html.trim() === "") throw new Error(`${label} must be a non-empty HTML string.`);
  if (utf8ByteLength(html) > UI_MAX_HTML_BYTES) {
    throw new Error(`${label} exceeds the ${Math.round(UI_MAX_HTML_BYTES / 1024)} KB limit.`);
  }
  return html;
}

/** Validates and normalizes an incoming surface definition, preserving existing timestamps when updating. */
export function validateSurface(
  input: unknown,
  options: { existing?: UiSurface; now?: number; chatId?: string } = {},
): UiSurface {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Surface must be an object.");
  }
  const raw = input as Record<string, unknown>;
  const id = requireSurfaceId(raw["id"], "id");
  const kind = raw["kind"];
  if (typeof kind !== "string" || !(UI_SURFACE_KINDS as readonly string[]).includes(kind)) {
    throw new Error(`kind must be one of: ${UI_SURFACE_KINDS.join(", ")}.`);
  }
  const now = options.now ?? Date.now();
  const existing = options.existing;
  const name = optionalString(raw["name"], 80) ?? optionalString(raw["title"], 80) ?? optionalString(raw["label"], 80) ?? id;
  const description = optionalString(raw["description"], 240);
  const enabled = typeof raw["enabled"] === "boolean" ? raw["enabled"] : (existing?.enabled ?? true);
  const order = typeof raw["order"] === "number" && Number.isFinite(raw["order"]) ? Math.round(raw["order"]) : (existing?.order ?? 0);
  const tags = Array.isArray(raw["tags"])
    ? raw["tags"]
        .filter((tag): tag is string => typeof tag === "string" && tag.trim() !== "")
        .map((tag) => tag.trim().slice(0, 32).trim())
        .filter(Boolean)
        .slice(0, 8)
    : existing?.tags;
  const base: Omit<UiSurfaceBase, "kind"> = {
    id,
    name,
    enabled,
    order,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    ...(description !== undefined ? { description } : {}),
    ...(options.chatId !== undefined
      ? { createdByChatId: options.chatId }
      : existing?.createdByChatId !== undefined
        ? { createdByChatId: existing.createdByChatId }
        : {}),
    ...(tags !== undefined && tags.length > 0 ? { tags } : {}),
  };

  switch (kind as UiSurfaceKind) {
    case "style": {
      const tokens = raw["tokens"] !== undefined ? sanitizeTokens(raw["tokens"]) : undefined;
      const sanitizedCss = typeof raw["css"] === "string" && raw["css"].trim() !== "" ? sanitizeCustomCss(raw["css"]).trim() : "";
      const css = sanitizedCss !== "" ? sanitizedCss : undefined;
      if ((tokens === undefined || Object.keys(tokens).length === 0) && css === undefined) {
        throw new Error("A style surface needs `tokens` and/or `css`.");
      }
      return {
        ...base,
        kind: "style",
        ...(tokens !== undefined && Object.keys(tokens).length > 0 ? { tokens } : {}),
        ...(css !== undefined ? { css } : {}),
      };
    }
    case "button": {
      // Keep saved buttons accessible now that search owns the sidebar footer.
      const slot = raw["slot"] === "sidebar-footer" ? "sidebar-nav" : raw["slot"];
      if (typeof slot !== "string" || !(UI_BUTTON_SLOTS as readonly string[]).includes(slot)) {
        throw new Error(`button.slot must be one of: ${UI_BUTTON_SLOTS.join(", ")}.`);
      }
      const label = requireString(raw["label"], "button.label", 48);
      const icon = sanitizeIcon(raw["icon"]);
      const tooltip = optionalString(raw["tooltip"], 160);
      const badge = optionalString(raw["badge"], 16);
      const variant = raw["variant"];
      if (variant !== undefined && !["default", "primary", "ghost", "accent", "danger"].includes(String(variant))) {
        throw new Error("Invalid button.variant.");
      }
      const activeWhenStyleId = optionalSurfaceId(raw["activeWhenStyleId"], "button.activeWhenStyleId");
      const activeWhenSurfaceId = optionalSurfaceId(raw["activeWhenSurfaceId"], "button.activeWhenSurfaceId");
      return {
        ...base,
        kind: "button",
        slot: slot as UiButtonSlot,
        label,
        action: validateAction(raw["action"]),
        ...(icon !== undefined ? { icon } : {}),
        ...(raw["iconOnly"] === true ? { iconOnly: true } : {}),
        ...(tooltip !== undefined ? { tooltip } : {}),
        ...(badge !== undefined ? { badge } : {}),
        ...(variant !== undefined ? { variant: variant as UiButtonVariant } : {}),
        ...(activeWhenStyleId !== undefined ? { activeWhenStyleId } : {}),
        ...(activeWhenSurfaceId !== undefined ? { activeWhenSurfaceId } : {}),
      };
    }
    case "modal": {
      const title = requireString(raw["title"] ?? raw["name"], "modal.title", 100);
      const subtitle = optionalString(raw["subtitle"], 200);
      const icon = sanitizeIcon(raw["icon"]);
      const size = raw["size"];
      if (size !== undefined && size !== "compact" && size !== "medium" && size !== "wide") {
        throw new Error('modal.size must be "compact", "medium", or "wide".');
      }
      let content: UiModalContent;
      if (typeof raw["html"] === "string" && raw["html"].trim() !== "") {
        const height = optionalNumber(raw["height"], 120, 760);
        content = { kind: "html", html: checkHtml(raw["html"], "modal.html"), ...(height !== undefined ? { height } : {}) };
      } else if (raw["content"] !== null && typeof raw["content"] === "object" && !Array.isArray(raw["content"])) {
        const c = raw["content"] as Record<string, unknown>;
        if (c["kind"] === "html") {
          const height = optionalNumber(c["height"] ?? raw["height"], 120, 760);
          content = { kind: "html", html: checkHtml(c["html"], "modal.content.html"), ...(height !== undefined ? { height } : {}) };
        } else {
          const body = optionalString(c["body"], 8000);
          const fields = validateModalFields(c["fields"]);
          const buttons = validateModalButtons(c["buttons"]);
          content = {
            kind: "structured",
            ...(body !== undefined ? { body } : {}),
            ...(fields !== undefined ? { fields } : {}),
            ...(buttons !== undefined ? { buttons } : {}),
          };
        }
      } else {
        const body = optionalString(raw["body"], 8000);
        const fields = validateModalFields(raw["fields"]);
        const buttons = validateModalButtons(raw["buttons"]);
        content = {
          kind: "structured",
          ...(body !== undefined ? { body } : {}),
          ...(fields !== undefined ? { fields } : {}),
          ...(buttons !== undefined ? { buttons } : {}),
        };
      }
      return {
        ...base,
        kind: "modal",
        title,
        content,
        ...(subtitle !== undefined ? { subtitle } : {}),
        ...(icon !== undefined ? { icon } : {}),
        ...(size !== undefined ? { size } : {}),
      };
    }
    case "banner": {
      const slot = raw["slot"];
      if (typeof slot !== "string" || !(UI_BANNER_SLOTS as readonly string[]).includes(slot)) {
        throw new Error(`banner.slot must be one of: ${UI_BANNER_SLOTS.join(", ")}.`);
      }
      const tone = raw["tone"];
      if (tone !== undefined && !["neutral", "accent", "success", "warning", "danger"].includes(String(tone))) {
        throw new Error("Invalid banner.tone.");
      }
      const html = typeof raw["html"] === "string" && raw["html"].trim() !== "" ? checkHtml(raw["html"], "banner.html") : undefined;
      const text = html !== undefined ? (optionalString(raw["text"], 300) ?? name) : requireString(raw["text"], "banner.text", 300);
      const subtext = optionalString(raw["subtext"], 300);
      const icon = sanitizeIcon(raw["icon"]);
      const actions = validateInlineActions(raw["actions"]);
      const height = optionalNumber(raw["height"], 28, 160);
      return {
        ...base,
        kind: "banner",
        slot: slot as UiBannerSlot,
        text,
        ...(tone !== undefined ? { tone: tone as UiBannerTone } : {}),
        ...(icon !== undefined ? { icon } : {}),
        ...(subtext !== undefined ? { subtext } : {}),
        ...(raw["dismissible"] === true ? { dismissible: true } : {}),
        ...(actions !== undefined ? { actions } : {}),
        ...(html !== undefined ? { html } : {}),
        ...(height !== undefined ? { height } : {}),
      };
    }
    case "widget": {
      // Keep saved widgets accessible now that search owns the sidebar footer.
      const slot = raw["slot"] === "sidebar-bottom" ? "sidebar-top" : raw["slot"];
      if (typeof slot !== "string" || !(UI_WIDGET_SLOTS as readonly string[]).includes(slot)) {
        throw new Error(`widget.slot must be one of: ${UI_WIDGET_SLOTS.join(", ")}.`);
      }
      const title = requireString(raw["title"] ?? raw["name"], "widget.title", 80);
      const icon = sanitizeIcon(raw["icon"]);
      const position = raw["position"];
      if (position !== undefined && !["bottom-right", "bottom-left", "top-right"].includes(String(position))) {
        throw new Error('widget.position must be "bottom-right", "bottom-left", or "top-right".');
      }
      const width = optionalNumber(raw["width"], 220, 560);
      const height = optionalNumber(raw["height"], 64, 700);
      let content: UiWidgetContent;
      if (typeof raw["html"] === "string" && raw["html"].trim() !== "") {
        content = { kind: "html", html: checkHtml(raw["html"], "widget.html") };
      } else if (raw["content"] !== null && typeof raw["content"] === "object" && !Array.isArray(raw["content"])) {
        const c = raw["content"] as Record<string, unknown>;
        if (c["kind"] === "html") {
          content = { kind: "html", html: checkHtml(c["html"], "widget.content.html") };
        } else {
          content = validateStructuredWidgetContent(c);
        }
      } else {
        content = validateStructuredWidgetContent(raw);
      }
      return {
        ...base,
        kind: "widget",
        slot: slot as UiWidgetSlot,
        title,
        content,
        ...(icon !== undefined ? { icon } : {}),
        ...(raw["collapsible"] === true ? { collapsible: true } : {}),
        ...(raw["collapsed"] === true ? { collapsed: true } : {}),
        ...(position !== undefined ? { position: position as UiFloatingPosition } : {}),
        ...(width !== undefined ? { width } : {}),
        ...(height !== undefined ? { height } : {}),
      };
    }
    case "command": {
      const label = requireString(raw["label"] ?? raw["name"], "command.label", 80);
      const hint = optionalString(raw["hint"], 120);
      const keywords = optionalString(raw["keywords"], 200);
      return {
        ...base,
        kind: "command",
        label,
        action: validateAction(raw["action"]),
        ...(hint !== undefined ? { hint } : {}),
        ...(keywords !== undefined ? { keywords } : {}),
      };
    }
  }
}

function validateStructuredWidgetContent(raw: Record<string, unknown>): Extract<UiWidgetContent, { kind: "structured" }> {
  const body = optionalString(raw["body"], 4000);
  let stats: UiWidgetStat[] | undefined;
  if (raw["stats"] !== undefined) {
    if (!Array.isArray(raw["stats"])) throw new Error("widget.stats must be an array.");
    stats = raw["stats"].slice(0, 8).map((entry, idx) => {
      if (entry === null || typeof entry !== "object") throw new Error(`stats[${idx}] must be an object.`);
      const rec = entry as Record<string, unknown>;
      const tone = rec["tone"];
      return {
        label: requireString(rec["label"], `stats[${idx}].label`, 40),
        value: requireString(rec["value"], `stats[${idx}].value`, 40),
        ...(tone !== undefined && ["neutral", "accent", "good", "warn", "bad"].includes(String(tone))
          ? { tone: tone as NonNullable<UiWidgetStat["tone"]> }
          : {}),
      };
    });
  }
  let items: UiWidgetItem[] | undefined;
  if (raw["items"] !== undefined) {
    if (!Array.isArray(raw["items"])) throw new Error("widget.items must be an array.");
    items = raw["items"].slice(0, 20).map((entry, idx) => {
      if (entry === null || typeof entry !== "object") throw new Error(`items[${idx}] must be an object.`);
      const rec = entry as Record<string, unknown>;
      const detail = optionalString(rec["detail"], 120);
      const badge = optionalString(rec["badge"], 24);
      return {
        id: optionalString(rec["id"], 48) ?? `item-${idx + 1}`,
        label: requireString(rec["label"], `items[${idx}].label`, 80),
        ...(detail !== undefined ? { detail } : {}),
        ...(badge !== undefined ? { badge } : {}),
        ...(rec["action"] !== undefined ? { action: validateAction(rec["action"]) } : {}),
      };
    });
  }
  const buttons = validateInlineActions(raw["buttons"]);
  return {
    kind: "structured",
    ...(body !== undefined ? { body } : {}),
    ...(stats !== undefined && stats.length > 0 ? { stats } : {}),
    ...(items !== undefined && items.length > 0 ? { items } : {}),
    ...(buttons !== undefined && buttons.length > 0 ? { buttons } : {}),
  };
}

// ---- Starter Templates (for Settings > Appearance > Live UI gallery) ---------------------------

export interface LiveUiStarter {
  id: string;
  name: string;
  description: string;
  icon: UiIconName;
  surfaces: UiSurfaceInput[];
}

export const LIVE_UI_STARTERS: readonly LiveUiStarter[] = [
  {
    id: "focus-pomodoro",
    name: "Focus Timer",
    description: "Adds a Timer button to the toolbar that opens an interactive Pomodoro modal.",
    icon: "timer",
    surfaces: [
      {
        id: "focus-pomodoro-modal",
        kind: "modal",
        name: "Focus Timer Modal",
        title: "Focus Timer",
        subtitle: "Stay in flow with 25/5 Pomodoro sprints.",
        icon: "timer",
        size: "compact",
        tags: ["starter", "focus"],
        content: {
          kind: "html",
          height: 270,
          html: `<div id="pomo-root" style="display:flex;flex-direction:column;align-items:center;gap:14px;padding:8px 4px;">
  <div style="display:flex;justify-content:center;flex-wrap:wrap;gap:6px;">
    <button class="btn sm" data-mins="25">25m Focus</button>
    <button class="btn sm" data-mins="50">50m Deep</button>
    <button class="btn sm" data-mins="5">5m Break</button>
  </div>
  <div id="pomo-clock" class="tabular-nums" style="font-size:52px;font-weight:600;letter-spacing:-0.03em;line-height:1.1;font-family:var(--font-mono);">25:00</div>
  <div style="width:100%;height:5px;border-radius:999px;background:var(--muted);overflow:hidden;">
    <div id="pomo-bar" style="height:100%;width:100%;background:var(--blue);transition:width 0.3s ease;"></div>
  </div>
  <div style="display:flex;gap:8px;width:100%;justify-content:center;margin-top:2px;">
    <button id="pomo-toggle" class="btn btn-primary" style="min-width:96px;">Start</button>
    <button id="pomo-reset" class="btn">Reset</button>
  </div>
  <div id="pomo-sessions" class="text-small text-muted">Completed sessions: 0</div>
</div>
<script>
(() => {
  const clock = document.getElementById("pomo-clock");
  const bar = document.getElementById("pomo-bar");
  const toggleBtn = document.getElementById("pomo-toggle");
  const resetBtn = document.getElementById("pomo-reset");
  const sessionsEl = document.getElementById("pomo-sessions");
  const presetBtns = [...document.querySelectorAll("[data-mins]")];
  const saved = window.klein.state || {};
  let total = Number(saved.total) || 1500;
  let remaining = Number.isFinite(saved.remaining) ? Number(saved.remaining) : total;
  let running = Boolean(saved.running);
  let endsAt = Number(saved.endsAt) || 0;
  let sessions = Number(saved.sessions) || 0;

  if (running && endsAt > 0) {
    remaining = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
    if (remaining === 0) running = false;
  }

  const persist = () => window.klein.setState({ total, remaining, running, endsAt, sessions });
  const fmt = (sec) => {
    const m = Math.floor(sec / 60).toString().padStart(2, "0");
    const s = Math.floor(sec % 60).toString().padStart(2, "0");
    return m + ":" + s;
  };
  const render = () => {
    clock.textContent = fmt(remaining);
    bar.style.width = Math.max(0, Math.min(100, (remaining / Math.max(1, total)) * 100)) + "%";
    toggleBtn.textContent = running ? "Pause" : remaining < total && remaining > 0 ? "Resume" : "Start";
    sessionsEl.textContent = "Completed sessions: " + sessions;
    for (const b of presetBtns) b.setAttribute("aria-pressed", String(Number(b.dataset.mins) * 60 === total));
  };
  const tick = () => {
    if (!running) return;
    remaining = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
    render();
    if (remaining <= 0) {
      running = false;
      endsAt = 0;
      sessions += 1;
      persist();
      render();
      window.klein.notify("Focus timer finished!", "done");
    }
  };
  setInterval(tick, 250);
  toggleBtn.addEventListener("click", () => {
    if (running) {
      running = false;
      endsAt = 0;
    } else {
      if (remaining <= 0) remaining = total;
      running = true;
      endsAt = Date.now() + remaining * 1000;
    }
    persist();
    render();
  });
  resetBtn.addEventListener("click", () => {
    running = false;
    endsAt = 0;
    remaining = total;
    persist();
    render();
  });
  for (const b of presetBtns) {
    b.addEventListener("click", () => {
      running = false;
      endsAt = 0;
      total = Number(b.dataset.mins) * 60;
      remaining = total;
      persist();
      render();
    });
  }
  render();
})();
</script>`,
        },
      },
      {
        id: "focus-pomodoro-btn",
        kind: "button",
        name: "Focus Timer Button",
        slot: "toolbar",
        label: "Focus",
        icon: "timer",
        tooltip: "Open Focus Timer",
        variant: "ghost",
        activeWhenSurfaceId: "focus-pomodoro-modal",
        tags: ["starter", "focus"],
        action: { type: "open-modal", modalId: "focus-pomodoro-modal" },
      },
    ],
  },
  {
    id: "wide-reading",
    name: "Wide Reading Layout",
    description: "Widens the conversation column and adds a toolbar toggle button for Focus Width.",
    icon: "layout",
    surfaces: [
      {
        id: "wide-reading-style",
        kind: "style",
        name: "Wide Reading Column",
        description: "Expands the chat column to 920px with comfortable line spacing.",
        tags: ["starter", "layout"],
        tokens: { "--column": "920px" },
        css: `.thread-inner { line-height: 1.62; }`,
      },
      {
        id: "wide-reading-btn",
        kind: "button",
        name: "Wide Column Toggle",
        slot: "toolbar",
        label: "Wide",
        icon: "layout",
        tooltip: "Toggle Wide Reading Column",
        variant: "ghost",
        activeWhenStyleId: "wide-reading-style",
        tags: ["starter", "layout"],
        action: { type: "toggle-style", styleId: "wide-reading-style" },
      },
    ],
  },
  {
    id: "quick-scratchpad",
    name: "Quick Scratchpad",
    description: "A persistent floating notes widget for jotting down ideas while you work.",
    icon: "book",
    surfaces: [
      {
        id: "quick-scratchpad-widget",
        kind: "widget",
        name: "Quick Scratchpad",
        title: "Scratchpad",
        icon: "book",
        slot: "floating",
        position: "bottom-right",
        width: 300,
        height: 220,
        collapsible: true,
        tags: ["starter", "notes"],
        content: {
          kind: "html",
          html: `<div id="pad-root" style="display:flex;flex-direction:column;gap:8px;">
  <textarea id="pad-text" aria-label="Scratchpad" placeholder="Jot down notes, formulas, or TODOs…" style="width:100%;min-height:145px;resize:vertical;padding:8px 10px;line-height:1.5;font-size:13px;"></textarea>
  <div style="display:flex;justify-content:space-between;align-items:center;">
    <span id="pad-meta" class="text-small text-muted">Saved locally</span>
    <button id="pad-send" class="btn sm btn-primary">Send to chat</button>
  </div>
</div>
<script>
(() => {
  const area = document.getElementById("pad-text");
  const meta = document.getElementById("pad-meta");
  const sendBtn = document.getElementById("pad-send");
  const initial = window.klein.state && typeof window.klein.state.text === "string" ? window.klein.state.text : "";
  area.value = initial;
  const updateMeta = () => {
    const words = area.value.trim() ? area.value.trim().split(/\\s+/).length : 0;
    sendBtn.disabled = words === 0;
    meta.textContent = words === 0 ? "Saved locally" : words + (words === 1 ? " word" : " words");
  };
  let timer;
  area.addEventListener("input", () => {
    updateMeta();
    clearTimeout(timer);
    timer = setTimeout(() => window.klein.setState({ text: area.value }), 250);
  });
  sendBtn.addEventListener("click", () => {
    if (!area.value.trim()) return;
    window.klein.sendPrompt(area.value.trim(), { submit: false });
    window.klein.notify("Copied scratchpad to composer", "done");
  });
  updateMeta();
})();
</script>`,
        },
      },
    ],
  },
];
