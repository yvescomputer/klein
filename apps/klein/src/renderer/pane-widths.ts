/**
 * Widths of the panes either side of the chat: the chats sidebar (sidebar
 * layout) on the left and the side panel (Changes, Run) on the right. The
 * stylesheet lays them out (--sidebar-w and .side-panel in styles.css); these
 * mirror it, so the drag handles know where their pane's edge is and how far
 * it can go.
 */

/** Must match --sidebar-width's and --side-panel-width's fallbacks in styles.css. */
export const SIDEBAR_DEFAULT = 248;
export const SIDE_PANEL_DEFAULT = 460;
/** The side panel's default never takes more than this share of the window (42vw). */
export const SIDE_PANEL_DEFAULT_SHARE = 0.42;
/** The Document tab (PDFs) takes about half the window until its edge is dragged. */
export const DOCUMENT_PANEL_SHARE = 0.5;

/**
 * The Document tab's width before it is dragged: half the window, never less
 * than the panel's usual default. paneLayout and the stylesheet still keep
 * the chat its CHAT_MIN.
 */
export function documentPanelDefault(windowWidth: number): number {
  return Math.max(SIDE_PANEL_DEFAULT, Math.round(windowWidth * DOCUMENT_PANEL_SHARE));
}
/**
 * Bounds for the drag handles. The chat between the panes keeps CHAT_MIN, and
 * the side panel's minimum plus CHAT_MIN fit the 720px minimum window (main.ts),
 * where the chats list steps aside for the panel (the 1100px breakpoint).
 */
export const SIDEBAR_MIN = 200;
export const SIDEBAR_MAX = 420;
export const SIDE_PANEL_MIN = 300;
export const CHAT_MIN = 420;

/** How far one arrow-key press moves a pane's edge, and with Shift held. */
export const KEY_STEP_PX = 16;
export const KEY_STEP_LARGE_PX = 64;

export function clampWidth(value: number, min: number, max: number): number {
  return Math.round(Math.min(Math.max(value, min), Math.max(min, max)));
}

/**
 * A width read back from the saved layout, kept within [min, max]; anything
 * that isn't a usable number (a hand-edited or older workspace file) falls
 * back to the pane's default.
 */
export function restoredWidth(value: unknown, min: number, max: number): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? clampWidth(value, min, max) : undefined;
}

export interface PaneBounds {
  /** The width as laid out now: dragged or default, within the window's room. */
  width: number;
  min: number;
  max: number;
}

/**
 * Both panes as the stylesheet lays them out. The sidebar gives way first to
 * the chat and the side panel's minimum, the side panel then to the chat; on
 * a window too small for even the minimums, the panes hold them and the chat
 * gives (the stylesheet's floors do the same).
 */
export function paneLayout({
  windowWidth,
  sidebarWidth,
  sidePanelWidth,
  sidebarShown,
  panelOpen,
}: {
  windowWidth: number;
  /** Dragged widths; undefined for the defaults. */
  sidebarWidth: number | undefined;
  sidePanelWidth: number | undefined;
  /** Whether the chats sidebar takes room beside the chat. */
  sidebarShown: boolean;
  panelOpen: boolean;
}): { sidebar: PaneBounds; panel: PaneBounds } {
  const sidebarMax = Math.max(
    SIDEBAR_MIN,
    Math.min(SIDEBAR_MAX, windowWidth - CHAT_MIN - (panelOpen ? SIDE_PANEL_MIN : 0)),
  );
  const sidebar = Math.min(sidebarWidth ?? SIDEBAR_DEFAULT, sidebarMax);
  const panelMax = Math.max(SIDE_PANEL_MIN, windowWidth - (sidebarShown ? sidebar : 0) - CHAT_MIN);
  const panelDefault = Math.min(SIDE_PANEL_DEFAULT, windowWidth * SIDE_PANEL_DEFAULT_SHARE);
  const panel = Math.max(SIDE_PANEL_MIN, Math.min(sidePanelWidth ?? panelDefault, panelMax));
  return {
    sidebar: { width: sidebar, min: SIDEBAR_MIN, max: sidebarMax },
    panel: { width: panel, min: SIDE_PANEL_MIN, max: panelMax },
  };
}

/** Which side of its pane a handle sits on: dragging away from the pane widens it. */
export type PaneEdge = "left" | "right";

/**
 * The width a key press on a focused handle asks for, or undefined when the
 * key isn't one of the handle's. Arrows move the edge the way they point
 * (Shift for bigger steps); Home and End give the pane its smallest and
 * largest width, as a window splitter's do.
 */
export function keyedWidth(
  key: string,
  shift: boolean,
  { edge, width, min, max }: { edge: PaneEdge } & PaneBounds,
): number | undefined {
  if (key === "Home") return clampWidth(min, min, max);
  if (key === "End") return clampWidth(max, min, max);
  const direction = key === "ArrowRight" ? 1 : key === "ArrowLeft" ? -1 : 0;
  if (direction === 0) return undefined;
  const sign = edge === "right" ? 1 : -1;
  return clampWidth(width + sign * direction * (shift ? KEY_STEP_LARGE_PX : KEY_STEP_PX), min, max);
}

/**
 * The pointer over a handle: both ways while the pane can grow and shrink,
 * one way once it's at a limit, so the cursor says which way is left. Not on
 * Windows, which draws e-resize and w-resize as the same two-way arrow, so
 * there the split-bar cursor would only swap for a plainer one at a limit.
 */
export function resizeCursor({ edge, width, min, max }: { edge: PaneEdge } & PaneBounds, platform?: string | undefined): string {
  if (platform === "win32" || max <= min) return "col-resize";
  const grows = edge === "right" ? "e-resize" : "w-resize";
  const shrinks = edge === "right" ? "w-resize" : "e-resize";
  if (Math.round(width) <= min) return grows;
  if (Math.round(width) >= Math.round(max)) return shrinks;
  return "col-resize";
}
