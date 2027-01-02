// What the native window (native-window.ts) cannot draw itself: the panel's
// browser tabs, visualizations and HTML documents. Each is a page in an
// offscreen window here, with the settings the panel's tabs and the chat's
// frames have. Its pictures go to the window, whose mouse, keys and text come
// back. PDF pages are drawn one at a time, by the pdf.js the document pane uses.
//
// Input goes through the DevTools protocol, not sendInputEvent, which in an
// offscreen page never reaches a frame that has a process of its own.
import { BrowserWindow, net, session as electronSession, shell, type NativeImage, type WebContents } from "electron";
import { join } from "node:path";
import type { PanelBrowserAction, PanelBrowserState } from "../shared/ipc.js";
import { VIZ_SCHEME } from "../shared/visualizations.js";
import type { NativeIpc } from "./native-window.js";
import { actOnPage, MAX_VIEWS, PAGE_PREFERENCES, pageState, panelBrowserUrl, panelSession, watchPage } from "./panel-browser.js";
import { MEDIA_SCHEME_PRIVILEGES } from "./media.js";
import { VIZ_FRAME_CSP, vizDocument } from "./viz-frame.js";

export type SurfaceKind = "browser" | "viz" | "document" | "html" | "video" | "screen";

export interface SurfaceOpen {
  id: string;
  kind: SurfaceKind;
  /** A web address for a browser tab, a klein-viz: URL for a visualization or document, a web or klein-media: one for a video. */
  url?: string;
  /** The page itself, for `html`. */
  html?: string;
  /** Logical pixels. */
  width: number;
  height: number;
  /** Device pixels to a logical one. */
  scale?: number;
}

export interface SurfaceModifiers {
  shift?: boolean;
  ctrl?: boolean;
  alt?: boolean;
  meta?: boolean;
}

/** Positions and distances are in logical pixels from the surface's corner. */
export type SurfaceInput =
  | ({ type: "down" | "up"; x: number; y: number; button: "left" | "middle" | "right"; clicks?: number } & SurfaceModifiers)
  | ({ type: "move"; x: number; y: number } & SurfaceModifiers)
  | { type: "leave" }
  | ({ type: "wheel"; x: number; y: number; dx: number; dy: number } & SurfaceModifiers)
  /** `key` and `code` as a web page sees them; `text` is what the key types, if anything. */
  | ({ type: "key"; down: boolean; key: string; code: string; text?: string; repeat?: boolean } & SurfaceModifiers)
  /** Text from an input method, or pasted by the window. */
  | { type: "text"; text: string }
  /** What an input method is still composing; empty takes it back. */
  | { type: "compose"; text: string; start?: number; end?: number }
  | { type: "focus"; focused: boolean }
  | { type: "edit"; command: "undo" | "redo" | "cut" | "copy" | "paste" | "delete" | "selectAll" };

/** `klein:surface-frame`: the changed part of the picture, BGRA with alpha premultiplied, in device pixels. */
export interface SurfaceFrame {
  id: string;
  width: number;
  height: number;
  dirty: [number, number, number, number];
  pixels: Uint8Array;
}

const MAX_SIDE = 8192;
/** Hidden visualizations kept alive; the chat asks for one again when it scrolls back. */
const MAX_HIDDEN = 24;
const MAX_HTML_BYTES = 32 * 1024 * 1024;
const MAX_MEDIA_BYTES = 64 * 1024 * 1024;
const FRAMES_PARTITION = "klein-surfaces";
const PDF_PARTITION = "klein-pdf";
/** Where `html` surfaces are served from: a name klein-viz: URLs don't use. */
const HTML_HOST = "page";
const WORLD = "klein";

// --- Pictures -------------------------------------------------------------

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The newest picture of a page, and which part of it the window hasn't got. */
export class Picture {
  #width = 0;
  #height = 0;
  #pixels = Buffer.alloc(0);
  #dirty: Box | undefined;

  get size(): { width: number; height: number } {
    return { width: this.#width, height: this.#height };
  }

  /** Takes a changed part in. Chromium repaints more than changes, so rows that are the same above and below don't count. */
  draw(size: { width: number; height: number }, box: Box, pixels: Uint8Array): void {
    if (size.width !== this.#width || size.height !== this.#height) {
      this.#width = size.width;
      this.#height = size.height;
      this.#pixels = Buffer.alloc(size.width * size.height * 4);
      this.#dirty = { x: 0, y: 0, ...size };
    }
    const row = box.width * 4;
    if (pixels.byteLength !== row * box.height || box.x < 0 || box.y < 0 || box.x + box.width > this.#width || box.y + box.height > this.#height) return;
    let first = -1;
    let last = -1;
    for (let y = 0; y < box.height; y++) {
      const at = ((box.y + y) * this.#width + box.x) * 4;
      const next = pixels.subarray(y * row, (y + 1) * row);
      if (this.#pixels.compare(next, 0, row, at, at + row) === 0) continue;
      this.#pixels.set(next, at);
      if (first < 0) first = y;
      last = y;
    }
    if (first >= 0) this.#add({ x: box.x, y: box.y + first, width: box.width, height: last - first + 1 });
  }

  /** For a window that has none of it. */
  renew(): void {
    if (this.#pixels.length > 0) this.#dirty = { x: 0, y: 0, width: this.#width, height: this.#height };
  }

  #add(box: Box): void {
    const old = this.#dirty ?? box;
    const x = Math.min(old.x, box.x);
    const y = Math.min(old.y, box.y);
    this.#dirty = {
      x,
      y,
      width: Math.max(old.x + old.width, box.x + box.width) - x,
      height: Math.max(old.y + old.height, box.y + box.height) - y,
    };
  }

  /** What changed since the last call, as the picture is now. */
  take(): Omit<SurfaceFrame, "id"> | undefined {
    const box = this.#dirty;
    if (box === undefined) return undefined;
    this.#dirty = undefined;
    const row = box.width * 4;
    const pixels = new Uint8Array(row * box.height);
    for (let y = 0; y < box.height; y++) {
      const at = ((box.y + y) * this.#width + box.x) * 4;
      pixels.set(this.#pixels.subarray(at, at + row), y * row);
    }
    return { ...this.size, dirty: [box.x, box.y, box.width, box.height], pixels };
  }
}

// --- Input ----------------------------------------------------------------

type Cdp = (method: string, params?: object, session?: string) => Promise<any>;

/** The frame under a point, or holding the focus, if its page is in another process; frames in this one are looked through. */
const FRAME_AT = `((x, y) => {
  let doc = document;
  for (;;) {
    let at = doc.elementFromPoint(x, y);
    while (at && at.shadowRoot) { const inner = at.shadowRoot.elementFromPoint(x, y); if (!inner || inner === at) break; at = inner; }
    if (!at || !/^I?FRAME$/.test(at.tagName)) return null;
    let inside; try { inside = at.contentDocument; } catch {}
    if (!inside) return at;
    const box = at.getBoundingClientRect();
    x -= box.left + at.clientLeft; y -= box.top + at.clientTop; doc = inside;
  }
})`;
const FOCUSED_FRAME = `(() => {
  let at = document.activeElement;
  for (;;) {
    while (at && at.shadowRoot && at.shadowRoot.activeElement) at = at.shadowRoot.activeElement;
    if (!at || !/^I?FRAME$/.test(at.tagName)) return null;
    let inside; try { inside = at.contentDocument; } catch {}
    if (!inside) return at;
    at = inside.activeElement;
  }
})()`;

/** Windows key codes by `code`, which pages and Chromium's own editing keys still go by. */
const KEY_CODES: Record<string, number> = {
  Backspace: 8, Tab: 9, Enter: 13, NumpadEnter: 13, ShiftLeft: 16, ShiftRight: 16, ControlLeft: 17, ControlRight: 17,
  AltLeft: 18, AltRight: 18, Pause: 19, CapsLock: 20, Escape: 27, Space: 32, PageUp: 33, PageDown: 34, End: 35, Home: 36,
  ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, PrintScreen: 44, Insert: 45, Delete: 46, MetaLeft: 91, MetaRight: 92,
  ContextMenu: 93, NumpadMultiply: 106, NumpadAdd: 107, NumpadSubtract: 109, NumpadDecimal: 110, NumpadDivide: 111, NumLock: 144,
  ScrollLock: 145, Semicolon: 186, Equal: 187, Comma: 188, Minus: 189, Period: 190, Slash: 191, Backquote: 192, BracketLeft: 219,
  Backslash: 220, BracketRight: 221, Quote: 222, IntlBackslash: 226,
};

export function keyCode(key: string, code: string): number {
  // A letter goes by what it types, so Ctrl+A is where the layout has its A.
  if (/^[a-z]$/i.test(key)) return key.toUpperCase().charCodeAt(0);
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return letter[1]!.charCodeAt(0);
  const digit = /^(Digit|Numpad)(\d)$/.exec(code);
  if (digit) return (digit[1] === "Digit" ? 48 : 96) + Number(digit[2]);
  const fn = /^F(\d{1,2})$/.exec(code);
  if (fn) return 111 + Number(fn[1]);
  return KEY_CODES[code] ?? 0;
}

const MAC_COMMANDS: Record<string, string> = { a: "selectAll", c: "copy", v: "paste", x: "cut", z: "undo" };
const BUTTONS = { left: 1, right: 2, middle: 4 } as const;

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** Null for anything that isn't an input the page could have had. */
export function validInput(input: unknown): SurfaceInput | null {
  if (typeof input !== "object" || input === null) return null;
  const value = input as Record<string, unknown>;
  const at = finite(value["x"]) && finite(value["y"]);
  const text = typeof value["text"] === "string" && value["text"].length <= 4 * 1024 * 1024;
  const valid = (() => {
    switch (value["type"]) {
      case "down":
      case "up": return at && Object.hasOwn(BUTTONS, String(value["button"]));
      case "move": return at;
      case "leave": return true;
      case "wheel": return at && finite(value["dx"]) && finite(value["dy"]);
      case "key": return typeof value["key"] === "string" && typeof value["code"] === "string" && (value["text"] === undefined || text);
      case "text":
      case "compose": return text;
      case "focus": return typeof value["focused"] === "boolean";
      case "edit": return ["undo", "redo", "cut", "copy", "paste", "delete", "selectAll"].includes(String(value["command"]));
      default: return false;
    }
  })();
  return valid ? (input as SurfaceInput) : null;
}

/** Plays the window's input into a page, in order. A page that is slow to answer gets the newest move, not each one. */
export class PageInput {
  readonly #queue: SurfaceInput[] = [];
  #running = false;
  #buttons = 0;
  /** Frames in processes of their own, by frame id. */
  readonly #frames = new Map<string, string>();
  /** Where a press went: until its release the moves go there too, as they do in a browser. */
  #held: { session: string | undefined; dx: number; dy: number } | undefined;
  #over: string | undefined;

  constructor(
    private readonly cdp: Cdp,
    private readonly contents: Pick<WebContents, "undo" | "redo" | "cut" | "copy" | "paste" | "delete" | "selectAll">,
    private readonly mac = process.platform === "darwin",
  ) {}

  attached(frame: string, session: string): void { this.#frames.set(frame, session); }

  detached(session: string): void {
    for (const [frame, of] of this.#frames) if (of === session) this.#frames.delete(frame);
    if (this.#held?.session === session) this.#held = undefined;
    if (this.#over === session) this.#over = undefined;
  }

  add(input: SurfaceInput): void {
    const last = this.#queue.at(-1);
    if (input.type === "move" && last?.type === "move") this.#queue[this.#queue.length - 1] = input;
    else if (input.type === "wheel" && last?.type === "wheel") {
      this.#queue[this.#queue.length - 1] = { ...input, dx: last.dx + input.dx, dy: last.dy + input.dy };
    } else this.#queue.push(input);
    if (!this.#running) void this.#run();
  }

  async #run(): Promise<void> {
    this.#running = true;
    for (let input = this.#queue.shift(); input !== undefined; input = this.#queue.shift()) {
      // A page that went away meanwhile misses its input, nothing more.
      await this.#play(input).catch(() => undefined);
    }
    this.#running = false;
  }

  async #frame(expression: string, session: string | undefined): Promise<{ session: string; x: number; y: number } | undefined> {
    if (this.#frames.size === 0) return undefined;
    const { result } = await this.cdp("Runtime.evaluate", { expression }, session);
    if (!result?.objectId) return undefined;
    const { node } = await this.cdp("DOM.describeNode", { objectId: result.objectId }, session);
    const inner = this.#frames.get(node?.frameId);
    if (inner === undefined) return undefined;
    const { model } = await this.cdp("DOM.getBoxModel", { objectId: result.objectId }, session);
    return { session: inner, x: model.content[0], y: model.content[1] };
  }

  async #at(x: number, y: number): Promise<{ session: string | undefined; dx: number; dy: number }> {
    let session: string | undefined;
    let dx = 0;
    let dy = 0;
    for (let depth = 0; depth < 8; depth++) {
      const frame = await this.#frame(`${FRAME_AT}(${x - dx}, ${y - dy})`, session).catch(() => undefined);
      if (frame === undefined) break;
      session = frame.session;
      dx += frame.x;
      dy += frame.y;
    }
    return { session, dx, dy };
  }

  async #focused(): Promise<string | undefined> {
    let session: string | undefined;
    for (let depth = 0; depth < 8; depth++) {
      const frame = await this.#frame(FOCUSED_FRAME, session).catch(() => undefined);
      if (frame === undefined) break;
      session = frame.session;
    }
    return session;
  }

  /** The pointer left the frame it was over: that page hears of it, or keeps its hover. */
  async #left(next: string | undefined): Promise<void> {
    const old = this.#over;
    this.#over = next;
    if (old !== next) await this.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: -1, y: -1 }, old).catch(() => undefined);
  }

  async #play(input: SurfaceInput): Promise<void> {
    const modifiers = "x" in input || input.type === "key"
      ? (input.alt ? 1 : 0) | (input.ctrl ? 2 : 0) | (input.meta ? 4 : 0) | (input.shift ? 8 : 0) : 0;
    switch (input.type) {
      case "down":
      case "up":
      case "move":
      case "wheel": {
        const target = (input.type !== "wheel" && this.#held) || (await this.#at(input.x, input.y));
        if (this.#over !== target.session) await this.#left(target.session);
        const at = { x: input.x - target.dx, y: input.y - target.dy, modifiers };
        if (input.type === "wheel") {
          await this.cdp("Input.dispatchMouseEvent", { type: "mouseWheel", ...at, deltaX: input.dx, deltaY: input.dy, buttons: this.#buttons }, target.session);
          return;
        }
        if (input.type === "move") {
          const button = this.#buttons & 1 ? "left" : this.#buttons & 2 ? "right" : this.#buttons & 4 ? "middle" : "none";
          await this.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", ...at, button, buttons: this.#buttons }, target.session);
          return;
        }
        if (input.type === "down") {
          this.#buttons |= BUTTONS[input.button];
          this.#held = target;
        } else {
          this.#buttons &= ~BUTTONS[input.button];
          if (this.#buttons === 0) this.#held = undefined;
        }
        await this.cdp("Input.dispatchMouseEvent", {
          type: input.type === "down" ? "mousePressed" : "mouseReleased",
          ...at,
          button: input.button,
          buttons: this.#buttons,
          clickCount: Math.min(3, Math.max(1, Math.round(finite(input.clicks) ? input.clicks : 1))),
        }, target.session);
        return;
      }
      case "leave":
        if (this.#held === undefined) await this.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: -1, y: -1 }, this.#over);
        return;
      case "key": {
        const text = input.down && !input.ctrl && !input.meta && input.text ? input.text : undefined;
        const command = this.mac && input.down && input.meta ? MAC_COMMANDS[input.key.toLowerCase()] : undefined;
        await this.cdp("Input.dispatchKeyEvent", {
          type: !input.down ? "keyUp" : text !== undefined ? "keyDown" : "rawKeyDown",
          key: input.key,
          code: input.code,
          modifiers,
          windowsVirtualKeyCode: keyCode(input.key, input.code),
          isKeypad: input.code.startsWith("Numpad"),
          autoRepeat: input.repeat === true,
          ...(text !== undefined ? { text } : {}),
          ...(command !== undefined ? { commands: [command === "undo" && input.shift ? "redo" : command] } : {}),
        }, await this.#focused());
        return;
      }
      case "text":
        await this.cdp("Input.insertText", { text: input.text }, await this.#focused());
        return;
      case "compose": {
        const clamp = (value: unknown) => (finite(value) ? Math.min(input.text.length, Math.max(0, Math.round(value))) : input.text.length);
        await this.cdp("Input.imeSetComposition",
          { text: input.text, selectionStart: clamp(input.start), selectionEnd: clamp(input.end ?? input.start) }, await this.#focused());
        return;
      }
      case "focus":
        await this.cdp("Emulation.setFocusEmulationEnabled", { enabled: input.focused });
        return;
      case "edit":
        this.contents[input.command]();
    }
  }
}

/** Chromium's name for the pointer as CSS has it, which the window goes by. */
export function cursorName(type: string): string {
  const names: Record<string, string> = {
    pointer: "default", hand: "pointer", nodrop: "no-drop", null: "default", custom: "default", "drag-drop-none": "no-drop",
    "drag-drop-move": "move", "drag-drop-copy": "copy", "drag-drop-link": "alias",
  };
  if (type.endsWith("-panning") || type === "m-panning") return "all-scroll";
  return names[type] ?? type.replace("-no-resize", "-resize");
}

// --- Surfaces -------------------------------------------------------------

/** Sends an event to the window; `sent` runs once the window has taken it. False: there is no window. */
export type SurfaceSend = (channel: string, payload: unknown, sent?: () => void) => boolean;

interface Surface {
  id: string;
  kind: SurfaceKind;
  window: BrowserWindow;
  contents: WebContents;
  input: PageInput;
  picture: Picture;
  /** The window can remount a kept page without another metadata or layout event. */
  measured?: { type: "size"; width?: number; height: number };
  /** Paints before the page's own first are white, over what should be the chat. */
  drawn: boolean;
  /** The page to load once this one is set up; empty from then on. */
  next: string;
  /** Once it can be loaded, or closed. */
  ready: Promise<void>;
  /** A frame is on its way: the next goes once the window has it. */
  sending: boolean;
  /** The next paint is taken whole, as its changed part can't be trusted. */
  whole: boolean;
  visible: boolean;
  shownAt: number;
  width: number;
  height: number;
  /** What the page opened at; a later one is made up for with zoom. */
  openedScale: number;
  scale: number;
  cdp: Cdp;
}

/** A page kept here. One of Klein's own has its policy with it, and nothing of a visualization around it. */
interface FramePage {
  html: string;
  policy?: string;
  /** The address a video was asked for by, to make its page again. */
  source?: string;
}

const VIDEO_CSP = `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; media-src ${MEDIA_SCHEME_PRIVILEGES.scheme}: https: http:`;

/** Report the intrinsic size. The window fits both axes without feeding its own resize back into the aspect ratio. */
function videoPage(source: string): string {
  const url = source.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  return `<style>html,body{margin:0;height:100%;overflow:hidden;background:#000}video{display:block;width:100%;height:100%}</style>
<video src="${url}" controls playsinline preload="metadata"></video><script>
const video = document.querySelector("video");
const say = (message) => postMessage({ kleinViz: 1, ...message }, "*");
const size = () => { if (video.videoWidth && video.videoHeight) say({ type: "size", width: video.videoWidth, height: video.videoHeight }); };
video.addEventListener("loadedmetadata", size);
video.addEventListener("error", () => say({ type: "missing" }));
video.addEventListener("resize", size);
say({ type: "ready" });
</script>`;
}

const SCREEN_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'";

/**
 * The picture of a remote screen (renderer/remote-video.ts), for a window that can't decode H.264 itself: each frame is
 * drawn as soon as it is decoded, and said to be drawn once it is, or once it can't be.
 */
const SCREEN_PAGE = `<style>html,body{margin:0;height:100%;overflow:hidden;background:#000}canvas{display:block;width:100%;height:100%}</style>
<canvas></canvas><script>
const canvas = document.querySelector("canvas");
let decoder, codec, session, waiting = true;
// The session goes with every word: what is late from the one before it is nobody's.
const say = (message) => postMessage({ kleinViz: 1, session, ...message }, "*");
const close = () => {
  const old = decoder;
  decoder = undefined;
  if (old && old.state !== "closed") old.close();
};
const lost = (seq) => {
  close();
  codec = undefined;
  waiting = true;
  if (seq !== undefined) say({ type: "drawn", seq });
  say({ type: "lost" });
};
const draw = (picture) => {
  const { displayWidth: width, displayHeight: height } = picture;
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
    say({ type: "size", width, height });
  }
  canvas.getContext("2d", { alpha: false }).drawImage(picture, 0, 0);
};
const configure = (next) => {
  if (!next || (next === codec && decoder?.state === "configured")) return;
  close();
  codec = next;
  const own = new VideoDecoder({
    output(picture) {
      if (decoder === own) draw(picture);
      picture.close();
      if (decoder === own) say({ type: "drawn", seq: picture.timestamp });
    },
    error() { if (decoder === own) lost(); },
  });
  decoder = own;
  own.configure({ codec, optimizeForLatency: true });
};
addEventListener("message", ({ data: message }) => {
  if (message?.type !== "frame") return;
  const { seq, keyframe } = message;
  if (message.session !== session) {
    close();
    ({ session } = message);
    codec = undefined;
    waiting = true;
  }
  try {
    if (keyframe) configure(message.codec);
    if ((waiting && !keyframe) || !decoder) return say({ type: "drawn", seq });
    waiting = false;
    const data = Uint8Array.from(atob(message.data), (char) => char.charCodeAt(0));
    decoder.decode(new EncodedVideoChunk({ type: keyframe ? "key" : "delta", timestamp: seq, data }));
  } catch {
    lost(seq);
  }
});
say({ type: "ready" });
</script>`;

/** What a page may say to the window, and the window to a page. */
const SAYS: Partial<Record<SurfaceKind, readonly string[]>> = { document: ["ready", "missing"], screen: ["ready", "drawn", "lost", "size"] };
const HEARS: Partial<Record<SurfaceKind, readonly string[]>> = { screen: ["frame"] };

/** An image the chat shows, for a window that can't load it from its address. */
export async function readMedia(source: unknown, fetch: typeof net.fetch = net.fetch): Promise<Uint8Array> {
  if (typeof source !== "string" || !/^(klein-media|https?):\/\//i.test(source)) throw new Error("This image can't be loaded.");
  const answer = await fetch(source, { credentials: "omit", referrerPolicy: "no-referrer" });
  if (!answer.ok || Number(answer.headers.get("content-length")) > MAX_MEDIA_BYTES) throw new Error("This image can't be loaded.");
  const bytes = new Uint8Array(await answer.arrayBuffer());
  if (bytes.byteLength > MAX_MEDIA_BYTES) throw new Error("This image can't be loaded.");
  return bytes;
}

/** Visualizations and documents: a session with nothing in it, and only klein-viz: pages, each an origin of its own. */
function framesSession(pages: ReadonlyMap<string, FramePage>): Electron.Session {
  const session = electronSession.fromPartition(FRAMES_PARTITION);
  if (session.protocol.isProtocolHandled(VIZ_SCHEME)) return session;
  session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  session.setPermissionCheckHandler(() => false);
  session.setSpellCheckerEnabled(false);
  session.on("will-download", (event) => event.preventDefault());
  session.protocol.handle(VIZ_SCHEME, async (request) => {
    const url = new URL(request.url);
    if (url.hostname === HTML_HOST) {
      const page = pages.get(decodeURIComponent(url.pathname.slice(1)));
      if (page === undefined) return new Response(null, { status: 404 });
      const headers = new Headers({ "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      if (page.policy !== undefined) headers.set("content-security-policy", page.policy);
      return new Response(page.policy === undefined ? vizDocument(page.html) : `<!doctype html><meta charset="utf-8">${page.html}`, { headers: framePolicy(headers) });
    }
    // Klein's own handler (visualizations.ts) is on the default session.
    const answer = await net.fetch(request.url);
    return new Response(answer.body, { status: answer.status, headers: framePolicy(new Headers(answer.headers)) });
  });
  // Only a video's own page may ask for one; the others' policy has no klein-media: in it.
  session.protocol.handle(MEDIA_SCHEME_PRIVILEGES.scheme, (request) => net.fetch(request.url, { headers: request.headers }));
  return session;
}

/** The page is its own top frame here, so what the chat's iframe forbade it comes from the policy. */
function framePolicy(headers: Headers): Headers {
  if (headers.get("content-type")?.startsWith("text/html")) {
    headers.set("content-security-policy", `${headers.get("content-security-policy") ?? VIZ_FRAME_CSP}; sandbox allow-scripts`);
  }
  return headers;
}

/** Hears what a visualization posts to its chat, which here is the page itself. Runs where the page can't reach it. */
const LISTEN = `addEventListener("message", (event) => {
  if (event.source !== window || !event.data || event.data.kleinViz !== 1 || ["init", "theme", "frame"].includes(event.data.type)) return;
  try { kleinPost(JSON.stringify({ message: event.data, active: navigator.userActivation.isActive })); } catch {}
})`;

const isWeb = (url: unknown): url is string => typeof url === "string" && /^https?:\/\//i.test(url);

export class NativeSurfaces {
  readonly #surfaces = new Map<string, Surface>();
  readonly #pages = new Map<string, FramePage>();
  readonly #pdf: PdfPages;

  constructor(private readonly send: SurfaceSend, private readonly options: { appDir: string; scale: () => number }) {
    this.#pdf = new PdfPages(join(options.appDir, "pdf.html"));
  }

  /** The window's channels for surfaces, and the panel's own ones, which mean the same pages. */
  register(ipc: Pick<NativeIpc, "handle" | "on">): void {
    ipc.handle("surface:open", (_event, request: SurfaceOpen) => this.open(request));
    ipc.on("surface:resize", (_event, { id, width, height, scale }) => this.resize(String(id), width, height, scale));
    ipc.on("surface:input", (_event, { id, event }) => this.input(String(id), event));
    ipc.on("surface:show", (_event, { id, visible }) => this.show(String(id), visible === true));
    ipc.on("surface:close", (_event, { id }) => this.close(String(id)));
    ipc.on("surface:message", (_event, { id, message }) => this.message(String(id), message));
    ipc.handle("surface:navigate", (_event, { id, action, url }) => this.navigate(String(id), String(action), url));
    ipc.handle("panel-browser:open", (_event, { id, url }) => {
      const known = this.#surfaces.get(String(id));
      return known ? pageState(known.id, known.contents)
        : this.open({ id: String(id), kind: "browser", url: String(url ?? ""), width: 800, height: 600 });
    });
    ipc.on("panel-browser:place", (_event, { id, bounds }) => {
      const shown = bounds !== null && typeof bounds === "object" && bounds.width >= 2 && bounds.height >= 2;
      if (shown) this.resize(String(id), bounds.width, bounds.height);
      this.show(String(id), shown);
    });
    ipc.handle("panel-browser:act", (_event, { id, action, url }) => this.navigate(String(id), String(action), url));
    ipc.on("panel-browser:close", (_event, { id }) => this.close(String(id)));
    ipc.handle("media:read", (_event, { source }) => readMedia(source));
    ipc.handle("pdf:open", (_event, { id, bytes }) => this.#pdf.open(String(id), bytes));
    ipc.handle("pdf:render", (_event, { id, ...request }) => this.#pdf.render(String(id), request as PdfRender));
    ipc.handle("pdf:text", (_event, { id, page }) => this.#pdf.text(String(id), page));
    ipc.on("pdf:close", (_event, { id }) => this.#pdf.close(String(id)));
  }

  /** The surface's page, made if it isn't there; asked for again it only comes back into view. */
  open(request: SurfaceOpen): PanelBrowserState {
    const id = String(request.id);
    const width = side(request.width);
    const height = side(request.height);
    const scale = this.#scale(request.scale);
    const known = this.#surfaces.get(id);
    if (known !== undefined) {
      this.resize(id, width, height, scale);
      this.show(id, true);
      if (known.measured) this.send("klein:surface-message", { id, message: known.measured });
      known.picture.renew();
      this.#pump(known);
      return pageState(id, known.contents);
    }
    const url = this.#address(id, request);
    const browser = request.kind === "browser";
    const window = new BrowserWindow({
      show: false,
      frame: false,
      transparent: !browser,
      backgroundColor: browser ? "#ffffff" : "#00000000",
      useContentSize: true,
      width,
      height,
      skipTaskbar: true,
      fullscreenable: false,
      webPreferences: {
        ...PAGE_PREFERENCES,
        session: browser ? panelSession() : framesSession(this.#pages),
        backgroundThrottling: false,
        offscreen: { deviceScaleFactor: scale },
      },
    });
    // The app menu's shortcuts must not find this window: Close would end the page.
    window.removeMenu();
    // Opening one no larger than the screen is a rule for windows, which this one is never seen as.
    window.setContentSize(width, height);
    const contents = window.webContents;
    const cdp: Cdp = (method, params, session) => contents.debugger.sendCommand(method, params, session);
    const surface: Surface = {
      id, kind: request.kind, window, contents, cdp,
      input: new PageInput(cdp, contents),
      picture: new Picture(),
      drawn: false, next: url, ready: Promise.resolve(), sending: false, whole: true, visible: true, shownAt: Date.now(),
      width, height, scale, openedScale: scale,
    };
    this.#surfaces.set(id, surface);
    contents.setFrameRate(60);
    contents.on("paint", (_event, dirty, image) => this.#painted(surface, dirty, image));
    contents.on("cursor-changed", (_event, type) => this.send("klein:surface-cursor", { id, cursor: cursorName(type) }));
    // Zoom goes by site, so a new one starts without it.
    contents.on("did-navigate", () => this.#zoom(surface));
    contents.on("dom-ready", () => {
      if (surface.drawn || surface.next) return;
      void (browser ? Promise.resolve() : clearBackground(window)).then(() => {
        surface.drawn = true;
        this.#repaint(surface);
      });
    });
    surface.ready = this.#prepare(surface);
    void surface.ready.then(() => this.#load(surface));
    this.#trim(surface);
    return { ...pageState(id, contents), url, loading: true };
  }

  #address(id: string, { kind, url, html }: SurfaceOpen): string {
    if (kind === "browser") return panelBrowserUrl(String(url ?? "")) ?? "about:blank";
    if (kind === "html") {
      if (typeof html !== "string" || Buffer.byteLength(html) > MAX_HTML_BYTES) throw new Error("This page can't be shown.");
      this.#pages.set(id, { html });
      return `${VIZ_SCHEME}://${HTML_HOST}/${encodeURIComponent(id)}`;
    }
    if (kind === "video") {
      if (!/^(klein-media|https?):\/\//i.test(String(url))) throw new Error("This page can't be shown.");
      this.#pages.set(id, { html: videoPage(String(url)), policy: VIDEO_CSP, source: String(url) });
      return `${VIZ_SCHEME}://${HTML_HOST}/${encodeURIComponent(id)}`;
    }
    if (kind === "screen") {
      this.#pages.set(id, { html: SCREEN_PAGE, policy: SCREEN_CSP });
      return `${VIZ_SCHEME}://${HTML_HOST}/${encodeURIComponent(id)}`;
    }
    const host = URL.canParse(String(url)) && new URL(String(url)).protocol === `${VIZ_SCHEME}:` ? new URL(String(url)).hostname : "";
    if (kind === "viz" ? host === "v" || host === "codex" : kind === "document" && host === "document") return String(url);
    throw new Error("This page can't be shown.");
  }

  /** A frame's rules: nowhere to go but klein-viz:, no windows of its own, and its words to the chat heard. */
  #confine(surface: Surface): void {
    const { contents, id } = surface;
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    const guard = (event: Electron.Event, url: string) => {
      if (!url.startsWith(`${VIZ_SCHEME}://`)) event.preventDefault();
    };
    contents.on("will-navigate", guard);
    contents.on("will-redirect", guard);
    contents.on("will-frame-navigate", (details) => guard(details, details.url));
    contents.on("will-attach-webview", (event) => event.preventDefault());
    const report = () => { if (!contents.isDestroyed()) this.#report(pageState(id, contents)); };
    contents.on("did-stop-loading", report);
    contents.on("page-title-updated", report);
    contents.on("render-process-gone", () => this.#report({ ...pageState(id, contents), error: "The page crashed. Reload to try again." }));
    // The chat's own right-click menu covered its frames; the window draws that now.
    contents.on("context-menu", (_event, params) => this.send("klein:surface-context", {
      id, x: params.x, y: params.y, editable: params.isEditable, selection: params.selectionText, link: isWeb(params.linkURL) ? params.linkURL : "",
      can: { cut: params.editFlags.canCut, copy: params.editFlags.canCopy, paste: params.editFlags.canPaste, selectAll: params.editFlags.canSelectAll },
    }));
  }

  async #prepare(surface: Surface): Promise<void> {
    const { contents, cdp, input } = surface;
    contents.debugger.on("message", (_event, method: string, params: any, session: string) => {
      if (method === "Target.attachedToTarget") {
        input.attached(params.targetInfo.targetId, params.sessionId);
        void cdp("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, params.sessionId).catch(() => undefined);
      } else if (method === "Target.detachedFromTarget") input.detached(params.sessionId);
      else if (method === "Runtime.bindingCalled" && params.name === "kleinPost" && !session) this.#heard(surface, params.payload);
    });
    try {
      // Before its first page there is nothing in it to answer the commands below.
      await contents.loadURL("about:blank");
      contents.debugger.attach("1.3");
      if (surface.kind === "browser") await cdp("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
      else {
        await cdp("Page.enable");
        await cdp("Runtime.enable");
        await cdp("Runtime.addBinding", { name: "kleinPost", executionContextName: WORLD });
        await cdp("Page.addScriptToEvaluateOnNewDocument", { source: LISTEN, worldName: WORLD });
      }
    } catch {
      if (this.#surfaces.get(surface.id) === surface) console.warn("[klein] a page drawn for the window takes no input.");
    }
  }

  async #load(surface: Surface): Promise<void> {
    const { contents } = surface;
    if (this.#surfaces.get(surface.id) !== surface || contents.isDestroyed()) return;
    // The empty page is not somewhere to go back to.
    contents.once("did-navigate", () => contents.navigationHistory.clear());
    if (surface.kind === "browser") watchPage(surface.id, contents, (state) => this.#report(state));
    else this.#confine(surface);
    const url = surface.next;
    surface.next = "";
    await contents.loadURL(url).catch(() => undefined);
  }

  #heard(surface: Surface, payload: string): void {
    let message: any;
    let active = false;
    try {
      ({ message, active } = JSON.parse(payload));
    } catch {
      return;
    }
    const document = surface.kind === "document";
    if (message?.type === "open") {
      // A local file must not launch the browser on its own.
      if (isWeb(message.href) && (!document || active)) void shell.openExternal(message.href);
    } else if (message?.type === "error") {
      if (!document) console.warn("klein: a visualization reported an error.");
    } else if ((SAYS[surface.kind] ?? ["ready", "missing", "size", "state", "followup"]).includes(message?.type)) {
      if (message.type === "size" && finite(message.height)) {
        if (surface.kind === "video" && finite(message.width)) {
          surface.measured = { type: "size", width: message.width, height: message.height };
        } else if (surface.kind === "viz") {
          surface.measured = { type: "size", height: message.height };
        }
      }
      this.send("klein:surface-message", { id: surface.id, message });
    }
  }

  /** The chat's theme and saved state for a visualization (VizHostMessage), and the frames of a remote screen. */
  message(id: string, message: unknown): void {
    const surface = this.#surfaces.get(id);
    const type = String((message as { type?: unknown } | null)?.type);
    if (surface === undefined || surface.kind === "browser" || !(HEARS[surface.kind] ?? ["init", "theme"]).includes(type)) return;
    const json = JSON.stringify({ ...(message as object), kleinViz: 1 });
    void surface.contents.executeJavaScript(`window.postMessage(${json}, "*")`).catch(() => undefined);
  }

  resize(id: string, width: unknown, height: unknown, scale?: unknown): void {
    const surface = this.#surfaces.get(id);
    if (surface === undefined) return;
    const next = { width: side(width), height: side(height), scale: scale === undefined ? surface.scale : this.#scale(scale) };
    if (next.width === surface.width && next.height === surface.height && next.scale === surface.scale) return;
    const scaled = next.scale !== surface.scale;
    Object.assign(surface, next);
    const zoom = surface.scale / surface.openedScale;
    surface.whole = true;
    surface.window.setContentSize(Math.round(next.width * zoom), Math.round(next.height * zoom));
    if (scaled) this.#zoom(surface);
  }

  #zoom(surface: Surface): void {
    const zoom = surface.scale / surface.openedScale;
    if (!surface.contents.isDestroyed() && Math.abs(surface.contents.getZoomFactor() - zoom) > 0.001) surface.contents.setZoomFactor(zoom);
  }

  #scale(scale: unknown): number {
    return Math.min(8, Math.max(0.5, finite(scale) ? scale : this.options.scale()));
  }

  /** A page out of sight is kept but not drawn. */
  show(id: string, visible: boolean): void {
    const surface = this.#surfaces.get(id);
    if (surface === undefined) return;
    surface.shownAt = Date.now();
    if (surface.visible === visible) return;
    surface.visible = visible;
    if (visible) {
      surface.contents.startPainting();
      this.#repaint(surface);
    } else {
      surface.contents.stopPainting();
      this.#trim();
    }
  }

  input(id: string, event: unknown): void {
    const surface = this.#surfaces.get(id);
    const input = validInput(event);
    if (surface === undefined || input === null) return;
    const zoom = surface.scale / surface.openedScale;
    surface.input.add("x" in input && zoom !== 1 ? { ...input, x: input.x * zoom, y: input.y * zoom } : input);
  }

  navigate(id: string, action: string, url?: unknown): PanelBrowserState | null {
    const surface = this.#surfaces.get(id);
    const actions: readonly PanelBrowserAction[] = ["navigate", "back", "forward", "reload", "stop", "external", "devtools"];
    const known = actions.find((entry) => entry === action);
    if (known === undefined || (surface !== undefined && surface.kind !== "browser" && known !== "reload")) throw new Error("Unknown browser action.");
    if (surface === undefined) return null;
    if (surface.kind !== "browser") {
      // Loaded again in place it would be white for good (clearBackground).
      const { kind, width, height, scale, visible, next } = surface;
      const page = this.#pages.get(id);
      const address = page?.source ?? (next || surface.contents.getURL());
      this.close(id);
      const state = this.open({ id, kind, width, height, scale, url: address, ...(page !== undefined ? { html: page.html } : {}) });
      this.show(id, visible);
      return state;
    }
    if (surface.next && known === "navigate") {
      const target = panelBrowserUrl(String(url ?? ""));
      if (target !== null) {
        surface.next = target;
        return { ...pageState(id, surface.contents), url: target, loading: true };
      }
    }
    actOnPage(surface.contents, known, typeof url === "string" ? url : undefined);
    return pageState(id, surface.contents);
  }

  close(id: string): void {
    const surface = this.#surfaces.get(id);
    if (surface === undefined) return;
    this.#surfaces.delete(id);
    this.#pages.delete(id);
    // Electron crashes as a whole when a page goes while the debugger still owes it an answer.
    void surface.ready.then(() => {
      if (surface.window.isDestroyed()) return;
      if (surface.contents.debugger.isAttached()) surface.contents.debugger.detach();
      surface.window.destroy();
    });
  }

  closeAll(): void {
    for (const id of [...this.#surfaces.keys()]) this.close(id);
    this.#pdf.closeAll();
  }

  #report(state: PanelBrowserState): void {
    const surface = this.#surfaces.get(state.id);
    if (surface === undefined) return;
    this.send("klein:surface-state", state);
    if (surface.kind === "browser") this.send("klein:panel-browser", state);
  }

  /** Of the pages out of sight, those gone longest close beyond the limit; the window opens one again when it needs it. */
  #trim(keep?: Surface): void {
    for (const [browser, limit] of [[true, MAX_VIEWS], [false, MAX_HIDDEN]] as const) {
      const all = [...this.#surfaces.values()].filter((entry) => (entry.kind === "browser") === browser);
      const hidden = all.filter((entry) => !entry.visible && entry !== keep).sort((a, b) => a.shownAt - b.shownAt);
      let extra = (browser ? all.length : hidden.length) - limit;
      for (const surface of hidden) {
        if (extra-- <= 0) break;
        this.close(surface.id);
        this.send("klein:surface-closed", { id: surface.id });
      }
    }
  }

  #repaint(surface: Surface): void {
    surface.whole = true;
    if (!surface.contents.isDestroyed()) surface.contents.invalidate();
  }

  #painted(surface: Surface, dirty: Box, image: NativeImage): void {
    const size = image.getSize();
    // A paint with nothing changed comes with a picture of nothing.
    if (!surface.drawn || !surface.visible || dirty.width <= 0 || dirty.height <= 0 || size.width === 0 || size.height === 0) return;
    const before = surface.picture.size;
    const whole = surface.whole || size.width !== before.width || size.height !== before.height;
    surface.whole = false;
    const x = whole ? 0 : Math.max(0, dirty.x);
    const y = whole ? 0 : Math.max(0, dirty.y);
    const box = {
      x, y,
      width: whole ? size.width : Math.min(size.width, dirty.x + dirty.width) - x,
      height: whole ? size.height : Math.min(size.height, dirty.y + dirty.height) - y,
    };
    if (box.width <= 0 || box.height <= 0) return;
    surface.picture.draw(size, box, (whole ? image : image.crop(box)).toBitmap());
    this.#pump(surface);
  }

  /** One frame on the way at a time: what is painted meanwhile adds up to the next one. */
  #pump(surface: Surface): void {
    if (surface.sending || this.#surfaces.get(surface.id) !== surface) return;
    const frame = surface.picture.take();
    if (frame === undefined) return;
    surface.sending = true;
    const sent = this.send("klein:surface-frame", { id: surface.id, ...frame } satisfies SurfaceFrame, () => {
      surface.sending = false;
      this.#pump(surface);
    });
    if (!sent) surface.sending = false;
  }
}

/**
 * A page that replaced another is white where it should be clear, and stays
 * so: Chromium only tells it when opaque changes to clear while it is drawing.
 */
async function clearBackground(window: BrowserWindow): Promise<void> {
  const frames = `new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(0))))`;
  for (const color of ["#ffffffff", "#00000000"]) {
    if (window.isDestroyed()) return;
    window.setBackgroundColor(color);
    // The page may hold its frames back: not for longer than this.
    await Promise.race([window.webContents.executeJavaScript(frames).catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 250))]);
  }
}

function side(value: unknown): number {
  return finite(value) ? Math.min(MAX_SIDE, Math.max(1, Math.round(value))) : 1;
}

// --- PDF ------------------------------------------------------------------

export interface PdfRender {
  /** From 1. */
  page: number;
  /** Device pixels to a CSS pixel of the page at its own size (96 to the inch). */
  scale: number;
  /** A part of the page, in fractions of it. */
  region?: Box;
}

/** Runs in dist/pdf.html, which may load nothing but pdf.js's files (build.mjs). The same reading as the document pane's (renderer/pdf.ts). */
const PDF_SCRIPT = `(async () => {
  const asset = (path) => new URL("./pdfjs/" + path, location.href).href;
  const lib = await import(asset("pdf.min.mjs"));
  lib.GlobalWorkerOptions.workerSrc = asset("pdf.worker.min.mjs");
  class Files {
    constructor(urls) { this.urls = urls; }
    async fetch({ kind, filename }) {
      const response = await fetch(this.urls[kind] + filename);
      if (!response.ok) throw new Error("Unable to load " + filename + ".");
      return new Uint8Array(await response.arrayBuffer());
    }
  }
  const CSS = 96 / 72, MAX_PIXELS = 24e6;
  const open = new Map(), incoming = new Map();
  const doc = (id) => { const entry = open.get(id); if (!entry) throw new Error("This document is closed."); return entry.pdf; };
  const close = (id) => { const entry = open.get(id); open.delete(id); incoming.delete(id); if (entry) void entry.task.destroy(); };
  globalThis.klein = {
    part(id, base64) {
      const text = atob(base64), bytes = new Uint8Array(text.length);
      for (let at = 0; at < text.length; at++) bytes[at] = text.charCodeAt(at);
      incoming.set(id, [...(incoming.get(id) ?? []), bytes]);
    },
    async open(id) {
      const data = new Uint8Array(await new Blob(incoming.get(id) ?? []).arrayBuffer());
      close(id);
      const task = lib.getDocument({ data, cMapUrl: asset("cmaps/"), cMapPacked: true, standardFontDataUrl: asset("standard_fonts/"),
        wasmUrl: asset("wasm/"), BinaryDataFactory: Files, useWorkerFetch: false, enableXfa: false });
      try {
        const pdf = await task.promise;
        open.set(id, { pdf, task });
        return { pages: await Promise.all(Array.from({ length: pdf.numPages }, async (_, index) => {
          const { width, height } = (await pdf.getPage(index + 1)).getViewport({ scale: CSS });
          return { width, height };
        })) };
      } catch (error) { void task.destroy(); return { error: error?.name === "PasswordException" ? "password" : String(error?.message ?? error) }; }
    },
    async render(id, number, scale, region) {
      const page = await doc(id).getPage(number);
      const full = page.getViewport({ scale: CSS });
      const wide = region?.width ?? 1, tall = region?.height ?? 1;
      const fit = Math.min(scale, Math.sqrt(MAX_PIXELS / Math.max(1, full.width * wide * full.height * tall)));
      const viewport = page.getViewport({ scale: fit * CSS });
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, region ? Math.ceil(wide * viewport.width) : Math.floor(viewport.width));
      canvas.height = Math.max(1, region ? Math.ceil(tall * viewport.height) : Math.floor(viewport.height));
      const move = region ? { transform: [1, 0, 0, 1, -Math.floor(region.x * viewport.width), -Math.floor(region.y * viewport.height)] } : {};
      await page.render({ canvas, viewport, background: "#ffffff", ...move }).promise;
      const { data } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
      const pixels = new Uint32Array(data.buffer);
      for (let at = 0; at < pixels.length; at++) {
        const value = pixels[at];
        pixels[at] = (value & 0xff00ff00) | ((value & 0xff) << 16) | ((value >>> 16) & 0xff);
      }
      return { width: canvas.width, height: canvas.height, pixels: new Uint8Array(data.buffer) };
    },
    async text(id, number) {
      const page = await doc(id).getPage(number);
      const { items, styles } = await page.getTextContent();
      return { transform: page.getViewport({ scale: CSS }).transform, items, styles };
    },
    close,
  };
  return true;
})()`;

/** Draws PDF pages in a hidden page of its own, which goes with the last document. */
export class PdfPages {
  #window: BrowserWindow | undefined;
  #ready: Promise<unknown> | undefined;
  readonly #open = new Set<string>();

  constructor(private readonly page: string) {}

  #ensure(): Promise<unknown> {
    if (this.#window && !this.#window.isDestroyed() && this.#ready) return this.#ready;
    const session = electronSession.fromPartition(PDF_PARTITION);
    session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    session.setPermissionCheckHandler(() => false);
    const window = new BrowserWindow({ show: false, skipTaskbar: true, webPreferences: { ...PAGE_PREFERENCES, session, backgroundThrottling: false } });
    window.removeMenu();
    const { webContents: contents } = window;
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-navigate", (event) => event.preventDefault());
    // Its documents went with it; the pane's next question starts a fresh page.
    contents.on("render-process-gone", () => this.closeAll());
    this.#window = window;
    const ready = window.loadFile(this.page).then(() => contents.executeJavaScript(PDF_SCRIPT));
    ready.catch(() => { if (this.#window === window) this.closeAll(); });
    this.#ready = ready;
    return ready;
  }

  #run<T>(call: string, ...args: unknown[]): Promise<T> {
    const contents = this.#window?.webContents;
    if (!contents || contents.isDestroyed()) return Promise.reject(new Error("This document is closed."));
    const list = args.map((arg) => JSON.stringify(arg) ?? "undefined").join(",");
    return contents.executeJavaScript(`klein.${call}(${list})`) as Promise<T>;
  }

  /** Every page's size in CSS pixels. Rejects with "password" for a locked document. */
  async open(id: string, bytes: unknown): Promise<{ pages: Array<{ width: number; height: number }> }> {
    if (!(bytes instanceof Uint8Array)) throw new TypeError("A document is its bytes.");
    this.#open.add(id);
    try {
      await this.#ensure();
      const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      // A multiple of three, so no piece ends in padding.
      const piece = 6 * 1024 * 1024;
      for (let at = 0; at < data.length; at += piece) await this.#run("part", id, data.toString("base64", at, Math.min(data.length, at + piece)));
      const result = await this.#run<{ pages: Array<{ width: number; height: number }> } | { error: string }>("open", id);
      if ("error" in result) throw new Error(result.error);
      if (!this.#open.has(id)) throw new Error("This document is closed.");
      return result;
    } catch (error) {
      this.close(id);
      throw error;
    }
  }

  async render(id: string, { page, scale, region }: PdfRender): Promise<{ width: number; height: number; pixels: Uint8Array }> {
    if (!this.#open.has(id)) throw new Error("This document is closed.");
    const fraction = (value: unknown) => (finite(value) ? Math.min(1, Math.max(0, value)) : 0);
    const part = region && { x: fraction(region.x), y: fraction(region.y), width: fraction(region.width), height: fraction(region.height) };
    return this.#run("render", id, Number(page), Math.min(16, Math.max(0.05, finite(scale) ? scale : 1)), part);
  }

  /** pdf.js's text items, and the matrix from PDF units to the page's CSS pixels. */
  async text(id: string, page: unknown): Promise<unknown> {
    if (!this.#open.has(id)) throw new Error("This document is closed.");
    return this.#run("text", id, Number(page));
  }

  close(id: string): void {
    if (!this.#open.delete(id)) return;
    if (this.#open.size === 0) this.closeAll();
    else void this.#run("close", id).catch(() => undefined);
  }

  closeAll(): void {
    this.#open.clear();
    this.#ready = undefined;
    const window = this.#window;
    this.#window = undefined;
    if (window && !window.isDestroyed()) window.destroy();
  }
}
