import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CHAT_MIN,
  clampWidth,
  KEY_STEP_LARGE_PX,
  KEY_STEP_PX,
  keyedWidth,
  paneLayout,
  resizeCursor,
  restoredWidth,
  SIDE_PANEL_DEFAULT,
  SIDE_PANEL_DEFAULT_SHARE,
  SIDE_PANEL_MIN,
  SIDEBAR_DEFAULT,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
} from "../src/renderer/pane-widths.js";

const css = readFileSync(new URL("../src/renderer/styles.css", import.meta.url), "utf8");
const main = readFileSync(new URL("../src/main/main.ts", import.meta.url), "utf8");

const layout = (over: Partial<Parameters<typeof paneLayout>[0]> = {}) =>
  paneLayout({
    windowWidth: 1600,
    sidebarWidth: undefined,
    sidePanelWidth: undefined,
    sidebarShown: true,
    panelOpen: false,
    ...over,
  });

describe("pane widths", () => {
  it("lays out the defaults on a roomy window", () => {
    const { sidebar, panel } = layout({ panelOpen: true });
    expect(sidebar).toEqual({ width: SIDEBAR_DEFAULT, min: SIDEBAR_MIN, max: SIDEBAR_MAX });
    expect(panel.width).toBe(SIDE_PANEL_DEFAULT);
    expect(panel.max).toBe(1600 - SIDEBAR_DEFAULT - CHAT_MIN);
  });

  it("keeps the side panel's default within its share of a smaller window", () => {
    expect(layout({ windowWidth: 1000, sidebarShown: false, panelOpen: true }).panel.width).toBe(
      1000 * SIDE_PANEL_DEFAULT_SHARE,
    );
  });

  it("keeps dragged widths when they fit", () => {
    const { sidebar, panel } = layout({ sidebarWidth: 300, sidePanelWidth: 600, panelOpen: true });
    expect(sidebar.width).toBe(300);
    expect(panel.width).toBe(600);
  });

  it("never squeezes the chat below its minimum while the panes can still give", () => {
    for (let windowWidth = 1101; windowWidth <= 2000; windowWidth += 7) {
      const { sidebar, panel } = layout({ windowWidth, sidebarWidth: SIDEBAR_MAX, sidePanelWidth: 2000, panelOpen: true });
      expect(windowWidth - sidebar.width - panel.width).toBeGreaterThanOrEqual(CHAT_MIN);
      expect(panel.width).toBeGreaterThanOrEqual(SIDE_PANEL_MIN);
    }
  });

  it("makes the sidebar leave room for an open side panel", () => {
    expect(layout({ windowWidth: 1120, sidebarWidth: SIDEBAR_MAX }).sidebar.width).toBe(SIDEBAR_MAX);
    const open = layout({ windowWidth: 1120, sidebarWidth: SIDEBAR_MAX, panelOpen: true });
    expect(open.sidebar.width).toBe(1120 - CHAT_MIN - SIDE_PANEL_MIN);
    expect(open.panel.width).toBe(SIDE_PANEL_MIN);
  });

  it("fits the side panel and the chat in the smallest window", () => {
    const minWidth = Number(/minWidth:\s*(\d+)/.exec(main)?.[1]);
    expect(minWidth).toBeGreaterThan(0);
    expect(SIDE_PANEL_MIN + CHAT_MIN).toBeLessThanOrEqual(minWidth);
    const { panel } = layout({ windowWidth: minWidth, sidebarShown: false, panelOpen: true, sidePanelWidth: 900 });
    expect(panel.width).toBe(minWidth - CHAT_MIN);
    // Without the panel, the sidebar still has room to move.
    expect(layout({ windowWidth: minWidth }).sidebar.max).toBeGreaterThan(SIDEBAR_MIN);
  });

  it("holds the panes' minimums on a window too small for them", () => {
    const { sidebar, panel } = layout({ windowWidth: 500, panelOpen: true });
    expect(sidebar.width).toBe(SIDEBAR_MIN);
    expect(sidebar.max).toBe(SIDEBAR_MIN);
    expect(panel.width).toBe(SIDE_PANEL_MIN);
    expect(panel.max).toBe(SIDE_PANEL_MIN);
  });

  it("restores saved widths within bounds and drops unusable ones", () => {
    expect(restoredWidth(310.4, SIDEBAR_MIN, SIDEBAR_MAX)).toBe(310);
    expect(restoredWidth(10, SIDEBAR_MIN, SIDEBAR_MAX)).toBe(SIDEBAR_MIN);
    expect(restoredWidth(9000, SIDEBAR_MIN, SIDEBAR_MAX)).toBe(SIDEBAR_MAX);
    expect(restoredWidth(undefined, SIDEBAR_MIN, SIDEBAR_MAX)).toBeUndefined();
    expect(restoredWidth("300", SIDEBAR_MIN, SIDEBAR_MAX)).toBeUndefined();
    expect(restoredWidth(Number.NaN, SIDEBAR_MIN, SIDEBAR_MAX)).toBeUndefined();
    expect(restoredWidth(Number.POSITIVE_INFINITY, SIDEBAR_MIN, SIDEBAR_MAX)).toBeUndefined();
    // A window narrower than the saved panel's room still restores the minimum.
    expect(restoredWidth(800, SIDE_PANEL_MIN, 200)).toBe(SIDE_PANEL_MIN);
  });

  it("clamps to [min, max] and rounds", () => {
    expect(clampWidth(250.6, 200, 420)).toBe(251);
    expect(clampWidth(100, 200, 420)).toBe(200);
    expect(clampWidth(500, 200, 420)).toBe(420);
    expect(clampWidth(500, 300, 100)).toBe(300);
  });
});

describe("handle keys", () => {
  const sidebar = { edge: "right" as const, width: 248, min: 200, max: 420 };
  const panel = { edge: "left" as const, width: 460, min: 300, max: 700 };

  it("moves the edge the way the arrow points", () => {
    expect(keyedWidth("ArrowRight", false, sidebar)).toBe(248 + KEY_STEP_PX);
    expect(keyedWidth("ArrowLeft", false, sidebar)).toBe(248 - KEY_STEP_PX);
    // The panel's handle is on its left: moving it left widens the panel.
    expect(keyedWidth("ArrowLeft", false, panel)).toBe(460 + KEY_STEP_PX);
    expect(keyedWidth("ArrowRight", false, panel)).toBe(460 - KEY_STEP_PX);
  });

  it("takes bigger steps with Shift and stops at the limits", () => {
    expect(keyedWidth("ArrowRight", true, sidebar)).toBe(248 + KEY_STEP_LARGE_PX);
    expect(keyedWidth("ArrowLeft", true, sidebar)).toBe(200);
    expect(keyedWidth("ArrowRight", false, { ...sidebar, width: 415 })).toBe(420);
  });

  it("jumps to the smallest and largest width with Home and End", () => {
    expect(keyedWidth("Home", false, sidebar)).toBe(200);
    expect(keyedWidth("End", false, sidebar)).toBe(420);
    expect(keyedWidth("Home", false, panel)).toBe(300);
    expect(keyedWidth("End", false, panel)).toBe(700);
  });

  it("leaves other keys alone", () => {
    expect(keyedWidth("ArrowUp", false, sidebar)).toBeUndefined();
    expect(keyedWidth("Enter", false, sidebar)).toBeUndefined();
    expect(keyedWidth("a", false, sidebar)).toBeUndefined();
  });
});

describe("handle cursor", () => {
  it("shows both ways between the limits and the one way left at either", () => {
    const sidebar = { edge: "right" as const, min: 200, max: 420 };
    expect(resizeCursor({ ...sidebar, width: 300 })).toBe("col-resize");
    expect(resizeCursor({ ...sidebar, width: 200 })).toBe("e-resize");
    expect(resizeCursor({ ...sidebar, width: 420 })).toBe("w-resize");
    const panel = { edge: "left" as const, min: 300, max: 700 };
    expect(resizeCursor({ ...panel, width: 300 })).toBe("w-resize");
    expect(resizeCursor({ ...panel, width: 700 })).toBe("e-resize");
  });

  it("stays plain when the pane has no room to move", () => {
    expect(resizeCursor({ edge: "left", width: 300, min: 300, max: 300 })).toBe("col-resize");
  });

  it("stays plain on Windows, which has no one-way cursor", () => {
    const sidebar = { edge: "right" as const, min: 200, max: 420 };
    expect(resizeCursor({ ...sidebar, width: 200 }, "win32")).toBe("col-resize");
    expect(resizeCursor({ ...sidebar, width: 420 }, "win32")).toBe("col-resize");
    expect(resizeCursor({ ...sidebar, width: 200 }, "linux")).toBe("e-resize");
    expect(resizeCursor({ ...sidebar, width: 420 }, "darwin")).toBe("w-resize");
  });
});

describe("the stylesheet mirrors the pane bounds", () => {
  it("uses the same defaults and minimums", () => {
    const sidebar = /--sidebar-w:\s*([^;]+);/.exec(css)?.[1] ?? "";
    expect(sidebar).toContain(`var(--sidebar-width, ${SIDEBAR_DEFAULT}px)`);
    expect(sidebar).toContain(`max(${SIDEBAR_MIN}px`);
    expect(sidebar).toContain(`100vw - ${CHAT_MIN}px - var(--panel-room)`);
    expect(css).toMatch(new RegExp(`\\.app\\[data-panel="open"\\] \\{\\s*--panel-room: ${SIDE_PANEL_MIN}px;`));
    const panel = /\n\.side-panel \{[^}]*?\n\s*width:\s*([^;]+);/.exec(css)?.[1] ?? "";
    expect(panel).toBe(
      `max(${SIDE_PANEL_MIN}px, min(var(--side-panel-width, min(${SIDE_PANEL_DEFAULT}px, ${SIDE_PANEL_DEFAULT_SHARE * 100}vw)), calc(100vw - var(--chat-left) - ${CHAT_MIN}px)))`,
    );
  });
});
