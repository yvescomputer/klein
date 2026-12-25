// The island's window: one transparent, always-on-top window along the
// bottom of the screen the pointer is on, which the island page draws its
// pills in. It takes clicks only while the pointer is over a pill, never
// takes focus, and hides once the last pill has gone.
//
// macOS, Windows and X11 place it themselves. Wayland lets no client place
// a window, so on Hyprland it is floated, pinned and moved with hyprctl
// once it maps; anywhere else on Wayland there is no island and Klein uses
// the system's notifications.

import { createRequire } from "node:module";
import { BrowserWindow, ipcMain, screen } from "electron";
import type { IpcMainEvent } from "electron";
import { hostInstance, Hypr, luaCall } from "@klein-kit/computer";
import type { HyprClient, LuaValue } from "@klein-kit/computer";
import type { IslandActionId, IslandToast } from "../shared/island.js";

/** The window: room for a few pills stacked and fanned out. */
export const ISLAND_WIDTH = 560;
export const ISLAND_HEIGHT = 300;
const TITLE = "Klein Island";

export interface IslandOptions {
  preload: string;
  page: string;
  /** island-blur.node: the blur behind the pills on macOS (native/island-blur). */
  blur?: string;
  onAction: (toastId: string, action: IslandActionId) => void;
}

/** native/island-blur's module. */
interface BlurModule {
  attach(handle: Buffer): boolean;
  /** x, y, width, height, radius, alpha per pill. */
  mask(handle: Buffer, shapes: Float64Array): void;
}

function loadBlur(path: string | undefined): BlurModule | undefined {
  if (process.platform !== "darwin" || path === undefined) return undefined;
  try {
    return createRequire(import.meta.url)(path) as BlurModule;
  } catch (error) {
    console.warn("klein island: no blur behind it.");
    return undefined;
  }
}

/** The page's pill shapes, if they are sane: six finite numbers per pill, a handful of pills. */
export function validShapes(input: unknown): Float64Array | undefined {
  if (!Array.isArray(input) || input.length % 6 !== 0 || input.length > 6 * 16) return undefined;
  if (!input.every((value) => typeof value === "number" && Number.isFinite(value))) return undefined;
  return Float64Array.from(input as number[]);
}

/** Where the window goes in a work area: centred, flush with its bottom. */
export function islandBounds(area: { x: number; y: number; width: number; height: number }) {
  return {
    x: Math.round(area.x + (area.width - ISLAND_WIDTH) / 2),
    y: Math.round(area.y + area.height - ISLAND_HEIGHT),
    width: ISLAND_WIDTH,
    height: ISLAND_HEIGHT,
  };
}

interface HyprMonitor {
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number;
  transform?: number;
  focused?: boolean;
  /** left, top, right, bottom: what bars keep for themselves. */
  reserved?: [number, number, number, number];
}

/** The focused monitor's work area in Hyprland's layout (logical) coordinates. */
export function hyprWorkArea(monitors: readonly HyprMonitor[]) {
  const monitor = monitors.find((entry) => entry.focused) ?? monitors[0];
  if (monitor === undefined) return undefined;
  const scale = monitor.scale > 0 ? monitor.scale : 1;
  const turned = monitor.transform !== undefined && monitor.transform % 2 === 1;
  const width = (turned ? monitor.height : monitor.width) / scale;
  const height = (turned ? monitor.width : monitor.height) / scale;
  const [left, top, right, bottom] = monitor.reserved ?? [0, 0, 0, 0];
  return { x: monitor.x + left, y: monitor.y + top, width: width - left - right, height: height - top - bottom };
}

/**
 * A Hyprland window rule that keeps titlebar plugins off the island. Omarchy
 * puts a hyprbars titlebar on floating windows, which drew an empty bar with
 * window buttons across the top of the island's transparent window. Plugin
 * props can't be set with window.set_prop, only by rule; one added later
 * still takes the bar off a window that is already mapped.
 */
export function islandWindowRule(): Record<string, LuaValue> {
  return { name: "klein-island", match: { title: `^${TITLE}$` }, "hyprbars:no_bar": true };
}

/** Whether this desktop can show the island at all. */
export function islandSupported(platform = process.platform, env = process.env): boolean {
  if (platform === "darwin" || platform === "win32") return true;
  if (platform !== "linux") return false;
  const wayland = env.XDG_SESSION_TYPE === "wayland" || !!env.WAYLAND_DISPLAY;
  return !wayland || hostInstance(env) !== undefined;
}

export class Island {
  readonly #options: IslandOptions;
  #window: BrowserWindow | undefined;
  #loaded: Promise<void> | undefined;
  /** Placed on screen since it was last hidden. */
  #placed = false;
  /** Hyprland refused to place it: the system's notifications from now on. */
  #broken = false;
  #last = "";
  readonly #blur: BlurModule | undefined;
  /** The window's NSView, for the blur, once attached. */
  #handle: Buffer | undefined;
  readonly #listeners: Array<[string, (event: IpcMainEvent, ...args: unknown[]) => void]> = [];

  constructor(options: IslandOptions) {
    this.#options = options;
    this.#blur = loadBlur(options.blur);
    this.#listen("island:action", (_event, id, action) => {
      if (typeof id === "string" && (action === "open" || action === "allow" || action === "deny")) {
        this.#options.onAction(id, action);
      }
    });
    this.#listen("island:interactive", (_event, value) => this.#setInteractive(value === true));
    this.#listen("island:shapes", (_event, input) => {
      const shapes = validShapes(input);
      if (shapes !== undefined && this.#handle !== undefined) this.#blur?.mask(this.#handle, shapes);
    });
    this.#listen("island:empty", (_event, last) => {
      // A toast sent after the page went empty is on its way: stay up.
      if (last !== this.#last) return;
      this.#window?.hide();
      this.#placed = false;
    });
  }

  get available(): boolean {
    return !this.#broken && islandSupported();
  }

  /** Shows a toast; false when the island can't, so the caller falls back. */
  async show(toast: IslandToast): Promise<boolean> {
    if (!this.available) return false;
    const window = this.#ensure();
    await this.#loaded;
    if (window.isDestroyed()) return false;
    if (!this.#placed) {
      if (!(await this.#place(window))) {
        this.#broken = true;
        window.hide();
        return false;
      }
      this.#placed = true;
    }
    this.#last = toast.id;
    window.webContents.send("island:show", toast);
    return true;
  }

  withdraw(id: string): void {
    const window = this.#window;
    if (window && !window.isDestroyed() && this.#loaded) window.webContents.send("island:withdraw", id);
  }

  destroy(): void {
    for (const [channel, listener] of this.#listeners) ipcMain.removeListener(channel, listener);
    this.#listeners.length = 0;
    if (this.#window && !this.#window.isDestroyed()) this.#window.destroy();
    this.#window = undefined;
  }

  #listen(channel: string, listener: (event: IpcMainEvent, ...args: unknown[]) => void): void {
    const guarded = (event: IpcMainEvent, ...args: unknown[]) => {
      if (this.#window && !this.#window.isDestroyed() && event.sender === this.#window.webContents) listener(event, ...args);
    };
    ipcMain.on(channel, guarded);
    this.#listeners.push([channel, guarded]);
  }

  #ensure(): BrowserWindow {
    if (this.#window && !this.#window.isDestroyed()) return this.#window;
    const mac = process.platform === "darwin";
    const window = new BrowserWindow({
      title: TITLE,
      width: ISLAND_WIDTH,
      height: ISLAND_HEIGHT,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      focusable: false,
      alwaysOnTop: true,
      // A non-activating panel: clicking a pill doesn't pull Klein forward.
      ...(mac ? { type: "panel" as const, acceptFirstMouse: true, roundedCorners: false } : {}),
      webPreferences: {
        preload: this.#options.preload,
        contextIsolation: true,
        sandbox: true,
        backgroundThrottling: false,
        autoplayPolicy: "no-user-gesture-required",
        spellcheck: false,
      },
    });
    window.setAlwaysOnTop(true, "screen-saver");
    window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    this.#setInteractive(false, window);
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event) => event.preventDefault());
    window.on("closed", () => {
      if (this.#window === window) {
        this.#window = undefined;
        this.#loaded = undefined;
        this.#placed = false;
        this.#handle = undefined;
      }
    });
    this.#window = window;
    // With the blur under it, the page draws its pills lighter.
    const handle = window.getNativeWindowHandle();
    this.#handle = this.#blur?.attach(handle) === true ? handle : undefined;
    const query: Record<string, string> = this.#handle !== undefined ? { blur: "1" } : {};
    this.#loaded = window.loadFile(this.#options.page, { query }).catch(() => {
      console.warn("klein island: update failed.");
    });
    return window;
  }

  /**
   * Clicks pass through to whatever is under the window except over a pill.
   * Where the pointer's moves can't be forwarded meanwhile (Linux), the
   * page couldn't tell it is over a pill, so the window takes clicks all along.
   */
  #setInteractive(value: boolean, window = this.#window): void {
    if (!window || window.isDestroyed()) return;
    if (process.platform === "linux") window.setIgnoreMouseEvents(false);
    else if (value) window.setIgnoreMouseEvents(false);
    else window.setIgnoreMouseEvents(true, { forward: true });
  }

  async #place(window: BrowserWindow): Promise<boolean> {
    const signature = process.platform === "linux" ? hostInstance() : undefined;
    if (signature === undefined) {
      const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      window.setBounds(islandBounds(display.workArea));
      window.showInactive();
      return true;
    }
    const hypr = new Hypr(signature);
    // Before it maps, so the bar never draws. A Hyprland without hyprbars
    // refuses the rule's field: nothing to keep off then.
    await hypr.eval(luaCall("hl.window_rule", islandWindowRule())).catch(() => undefined);
    window.showInactive();
    try {
      await placeOnHyprland(hypr);
      return true;
    } catch (error) {
      console.warn("klein island: couldn't place it on Hyprland, using notifications.");
      return false;
    }
  }
}

/**
 * Floats, pins and moves the island once Hyprland has mapped it. Klein's
 * windows all belong to its main process, so the title tells this one apart.
 * The cosmetic props are each best-effort: a Hyprland that doesn't know one
 * still gets a working island, with a border.
 */
async function placeOnHyprland(hypr: Hypr): Promise<void> {
  let client: HyprClient | undefined;
  for (let attempt = 0; attempt < 25 && client === undefined; attempt++) {
    const clients = await hypr.clients();
    client = clients.find((entry) => entry.pid === process.pid && entry.title === TITLE && entry.mapped);
    if (client === undefined) await new Promise((resolve) => setTimeout(resolve, 60));
  }
  if (client === undefined) throw new Error("its window never mapped");
  const window = `address:${client.address}`;
  const area = hyprWorkArea(await hypr.json<HyprMonitor[]>("monitors"));
  if (area === undefined) throw new Error("no monitor");
  const bounds = islandBounds(area);
  for (const prop of ["no_focus", "no_shadow", "no_blur", "no_anim", "no_dim"]) {
    await hypr.dispatch("window.set_prop", { prop, value: "1", window }).catch(() => undefined);
  }
  for (const prop of ["border_size", "rounding"]) {
    await hypr.dispatch("window.set_prop", { prop, value: "0", window }).catch(() => undefined);
  }
  // Toggles: only flipped when not already so.
  if (!client.floating) await hypr.dispatch("window.float", { window });
  await hypr.dispatch("window.resize", { x: bounds.width, y: bounds.height, window }).catch(() => undefined);
  await hypr.dispatch("window.move", { x: bounds.x, y: bounds.y, window });
  if (client.pinned !== true) await hypr.dispatch("window.pin", { window }).catch(() => undefined);
}
