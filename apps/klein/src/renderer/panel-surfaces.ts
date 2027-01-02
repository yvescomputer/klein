// What the side panel holds for each chat: its open tabs ("surfaces"), the
// one in front, the one stacked under it, and whether it fills the window.
// Pure state and its changes, plus a hook that keeps it per chat tab and
// saves it, so going back to a chat brings back its panel as it was.
import { useCallback, useEffect, useRef, useState } from "react";

/** Tabs there is one of at most. */
export const SINGLETON_KINDS = ["review", "run", "checklist", "workflow", "computer", "document", "files"] as const;
export type SingletonKind = (typeof SINGLETON_KINDS)[number];
export type SurfaceKind = SingletonKind | "browser" | "file";

export type Surface =
  | { id: SingletonKind; kind: SingletonKind }
  | { id: `browser:${string}`; kind: "browser"; url: string; title?: string }
  | {
      id: `file:${string}`;
      kind: "file";
      path: string;
      /** Kept open; a file only looked at (not kept) gives its tab to the next one looked at. */
      kept?: boolean;
    };

export interface PanelState {
  open: boolean;
  surfaces: Surface[];
  /** The tab in front; null shows the launcher. */
  active: string | null;
  /** A second tab shown under the front one. */
  stacked: string | null;
  /** The panel covers the chat. */
  maximized: boolean;
  /** The front tab's share of the height while one is stacked under it. */
  split: number;
}

export const EMPTY_PANEL: PanelState = {
  open: false,
  surfaces: [],
  active: null,
  stacked: null,
  maximized: false,
  split: 0.55,
};

export type PanelAction =
  /** Open the panel on the tab of that kind, adding it when it isn't there. */
  | { type: "show"; kind: SingletonKind }
  | { type: "open-browser"; url?: string; reuse?: boolean }
  | { type: "open-file"; path: string; keep?: boolean }
  | { type: "activate"; id: string }
  | { type: "close-surface"; id: string }
  | { type: "close-others"; id: string }
  | { type: "move"; id: string; to: number }
  | { type: "stack"; id: string | null }
  | { type: "maximize"; on?: boolean }
  | { type: "split"; ratio: number }
  | { type: "keep"; id: string }
  | { type: "browser-meta"; id: string; url: string; title: string }
  /** Show (with the launcher, when nothing is open) or hide the panel; hiding keeps its tabs. */
  | { type: "set-open"; open: boolean };

export function isSingletonKind(kind: string): kind is SingletonKind {
  return (SINGLETON_KINDS as readonly string[]).includes(kind);
}

let browserCount = 0;
function newBrowserId(): `browser:${string}` {
  browserCount += 1;
  return `browser:${Date.now().toString(36)}${browserCount.toString(36)}`;
}

/** The tab in front, if any. */
export function activeSurface(state: PanelState): Surface | undefined {
  return state.surfaces.find((surface) => surface.id === state.active);
}

/** What the panel shows in front: a tab's kind, "launcher" when none, null when the panel is shut. */
export function frontKind(state: PanelState): SurfaceKind | "launcher" | null {
  if (!state.open) return null;
  return activeSurface(state)?.kind ?? "launcher";
}

export function stackedSurface(state: PanelState): Surface | undefined {
  return state.stacked === null ? undefined : state.surfaces.find((surface) => surface.id === state.stacked);
}

/** Put `id` in front: the tab stacked under it trades places with what was in front. */
function bringForward(state: PanelState, id: string): PanelState {
  if (state.active === id) return { ...state, open: true };
  const stacked = state.stacked === id ? state.active : state.stacked;
  return { ...state, open: true, active: id, stacked: stacked === id ? null : stacked };
}

function withSurface(state: PanelState, surface: Surface, after?: string | null): PanelState {
  const at = after === undefined || after === null ? -1 : state.surfaces.findIndex((entry) => entry.id === after);
  const surfaces = [...state.surfaces];
  surfaces.splice(at === -1 ? surfaces.length : at + 1, 0, surface);
  return { ...state, surfaces };
}

/** Which tab comes to front when `id` closes: the next one along, else the one before. */
function neighbour(state: PanelState, id: string, skip: string | null): string | null {
  const index = state.surfaces.findIndex((surface) => surface.id === id);
  const others = state.surfaces.filter((surface) => surface.id !== id && surface.id !== skip);
  if (others.length === 0) return null;
  const after = state.surfaces.slice(index + 1).find((surface) => surface.id !== skip);
  return (after ?? others[others.length - 1])!.id;
}

export function reducePanel(state: PanelState, action: PanelAction): PanelState {
  switch (action.type) {
    case "show": {
      const present = state.surfaces.some((surface) => surface.id === action.kind);
      const next = present ? state : withSurface(state, { id: action.kind, kind: action.kind }, state.active);
      return bringForward(next, action.kind);
    }
    case "open-browser": {
      if (action.reuse === true) {
        const existing = activeSurface(state)?.kind === "browser"
          ? activeSurface(state)
          : state.surfaces.find((surface) => surface.kind === "browser");
        if (existing !== undefined && existing.kind === "browser") {
          const url = action.url ?? existing.url;
          const surfaces = state.surfaces.map((surface) => (surface.id === existing.id ? { ...existing, url } : surface));
          return bringForward({ ...state, surfaces }, existing.id);
        }
      }
      const surface: Surface = { id: newBrowserId(), kind: "browser", url: action.url ?? "about:blank" };
      return bringForward(withSurface(state, surface, state.active), surface.id);
    }
    case "open-file": {
      const id = `file:${action.path}` as const;
      const present = state.surfaces.find((surface) => surface.id === id);
      if (present !== undefined) {
        const surfaces = action.keep === true
          ? state.surfaces.map((surface) => (surface.id === id && surface.kind === "file" ? { ...surface, kept: true } : surface))
          : state.surfaces;
        return bringForward({ ...state, surfaces }, id);
      }
      const surface: Surface = { id, kind: "file", path: action.path, ...(action.keep === true ? { kept: true } : {}) };
      // A look at a file takes over the tab of the last file only looked at.
      const preview = state.surfaces.find((entry) => entry.kind === "file" && entry.kept !== true && entry.id !== state.stacked);
      if (preview !== undefined && action.keep !== true) {
        const surfaces = state.surfaces.map((entry) => (entry.id === preview.id ? surface : entry));
        return bringForward({ ...state, surfaces, active: state.active === preview.id ? id : state.active }, id);
      }
      return bringForward(withSurface(state, surface, state.active), id);
    }
    case "activate":
      return state.surfaces.some((surface) => surface.id === action.id) ? bringForward(state, action.id) : state;
    case "close-surface": {
      if (!state.surfaces.some((surface) => surface.id === action.id)) return state;
      const surfaces = state.surfaces.filter((surface) => surface.id !== action.id);
      if (action.id === state.stacked) return { ...state, surfaces, stacked: null };
      if (action.id === state.active) {
        // The stacked tab comes up to the front rather than leaving a gap.
        const active = state.stacked ?? neighbour(state, action.id, null);
        return { ...state, surfaces, active, stacked: null, maximized: active === null ? false : state.maximized };
      }
      return { ...state, surfaces };
    }
    case "close-others": {
      const keep = state.surfaces.find((surface) => surface.id === action.id);
      if (keep === undefined) return state;
      return { ...state, surfaces: [keep], active: keep.id, stacked: null };
    }
    case "move": {
      const from = state.surfaces.findIndex((surface) => surface.id === action.id);
      if (from === -1) return state;
      const surfaces = [...state.surfaces];
      const [moved] = surfaces.splice(from, 1);
      surfaces.splice(Math.max(0, Math.min(action.to, surfaces.length)), 0, moved!);
      return { ...state, surfaces };
    }
    case "stack": {
      if (action.id === null) return { ...state, stacked: null };
      if (!state.surfaces.some((surface) => surface.id === action.id)) return state;
      if (action.id === state.active) {
        // Stacking the front tab: the one beside it comes up instead.
        const active = neighbour(state, action.id, null);
        return active === null ? state : { ...state, active, stacked: action.id };
      }
      return { ...state, stacked: action.id };
    }
    case "maximize":
      return { ...state, open: true, maximized: action.on ?? !state.maximized };
    case "split":
      return { ...state, split: Math.max(0.2, Math.min(0.8, action.ratio)) };
    case "keep":
      return {
        ...state,
        surfaces: state.surfaces.map((surface) =>
          surface.id === action.id && surface.kind === "file" ? { ...surface, kept: true } : surface,
        ),
      };
    case "browser-meta": {
      let changed = false;
      const surfaces = state.surfaces.map((surface) => {
        if (surface.id !== action.id || surface.kind !== "browser") return surface;
        if (surface.url === action.url && surface.title === action.title) return surface;
        changed = true;
        return { ...surface, url: action.url, title: action.title };
      });
      return changed ? { ...state, surfaces } : state;
    }
    case "set-open":
      return action.open ? { ...state, open: true } : { ...state, open: false, maximized: false };
  }
}

// ---- persistence ------------------------------------------------------------------------

const STORAGE_KEY = "klein.side-panel.v2";
const SAVE_DELAY_MS = 400;

/** A saved panel, checked over: anything it doesn't understand is dropped rather than trusted. */
export function restorePanel(value: unknown): PanelState | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const surfaces: Surface[] = [];
  for (const entry of Array.isArray(raw["surfaces"]) ? raw["surfaces"] : []) {
    if (entry === null || typeof entry !== "object") continue;
    const surface = entry as Record<string, unknown>;
    const kind = surface["kind"];
    if (typeof kind !== "string") continue;
    if (isSingletonKind(kind)) {
      // The Computer pane's agent desktop doesn't outlive Klein.
      if (kind !== "computer" && !surfaces.some((other) => other.id === kind)) surfaces.push({ id: kind, kind });
    } else if (kind === "browser" && typeof surface["id"] === "string" && surface["id"].startsWith("browser:")) {
      const url = typeof surface["url"] === "string" ? surface["url"] : "about:blank";
      surfaces.push({
        id: surface["id"] as `browser:${string}`,
        kind,
        url,
        ...(typeof surface["title"] === "string" ? { title: surface["title"] } : {}),
      });
    } else if (kind === "file" && typeof surface["path"] === "string" && surface["path"] !== "") {
      surfaces.push({ id: `file:${surface["path"]}`, kind, path: surface["path"], ...(surface["kept"] === true ? { kept: true } : {}) });
    }
  }
  const has = (id: unknown): id is string => typeof id === "string" && surfaces.some((surface) => surface.id === id);
  const active = has(raw["active"]) ? raw["active"] : (surfaces[0]?.id ?? null);
  const stacked = has(raw["stacked"]) && raw["stacked"] !== active ? raw["stacked"] : null;
  const split = typeof raw["split"] === "number" && Number.isFinite(raw["split"]) ? raw["split"] : EMPTY_PANEL.split;
  return {
    // A saved launcher stays open. A tab we could not restore leaves the chat in view.
    open: raw["open"] === true && (active !== null || typeof raw["active"] !== "string"),
    surfaces,
    active,
    stacked,
    maximized: false,
    split: Math.max(0.2, Math.min(0.8, split)),
  };
}

function loadPanels(): Record<string, PanelState> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    if (parsed === null || typeof parsed !== "object") return {};
    const out: Record<string, PanelState> = {};
    for (const [key, value] of Object.entries(parsed)) {
      const state = restorePanel(value);
      if (state !== undefined) out[key] = state;
    }
    return out;
  } catch {
    return {};
  }
}

export interface Panels {
  get(key: string | undefined): PanelState;
  /** Change one chat tab's panel. */
  update(key: string | undefined, change: (state: PanelState) => PanelState): void;
  /** Forget the panels of chat tabs that closed. */
  prune(live: readonly string[]): void;
}

function browserSurfaceIds(panels: Readonly<Record<string, PanelState>>): Set<string> {
  const ids = new Set<string>();
  for (const state of Object.values(panels)) {
    for (const surface of state.surfaces) {
      if (surface.kind === "browser") ids.add(surface.id);
    }
  }
  return ids;
}

/** Every chat tab's panel, kept across launches. */
export function usePanels(onCloseBrowser?: (id: string) => void): Panels {
  const [panels, setPanels] = useState<Record<string, PanelState>>(loadPanels);
  const timer = useRef<number | undefined>(undefined);
  const onCloseBrowserRef = useRef(onCloseBrowser);
  onCloseBrowserRef.current = onCloseBrowser;
  const knownBrowsers = useRef<Set<string> | null>(null);
  useEffect(() => {
    const live = browserSurfaceIds(panels);
    const previous = knownBrowsers.current;
    knownBrowsers.current = live;
    if (previous === null) return;
    for (const id of previous) {
      if (!live.has(id)) onCloseBrowserRef.current?.(id);
    }
  }, [panels]);
  useEffect(() => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(panels));
      } catch {
        // Storage full or unavailable: the panel just isn't remembered.
      }
    }, SAVE_DELAY_MS);
  }, [panels]);
  const get = useCallback((key: string | undefined) => (key === undefined ? EMPTY_PANEL : (panels[key] ?? EMPTY_PANEL)), [panels]);
  const update = useCallback((key: string | undefined, change: (state: PanelState) => PanelState) => {
    if (key === undefined) return;
    setPanels((current) => {
      const before = current[key] ?? EMPTY_PANEL;
      const after = change(before);
      return after === before ? current : { ...current, [key]: after };
    });
  }, []);
  const prune = useCallback((live: readonly string[]) => {
    setPanels((current) => {
      const keep = new Set(live);
      const stale = Object.keys(current).filter((key) => !keep.has(key));
      if (stale.length === 0) return current;
      const next = { ...current };
      for (const key of stale) delete next[key];
      return next;
    });
  }, []);
  return { get, update, prune };
}
