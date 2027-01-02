// Klein's window as a program of its own (window/, written with Hayai) rather
// than a page in a BrowserWindow. It is started here and talks over a private
// socket: its calls reach the very handlers the page's did, and what main sends
// the page goes to it as events. NativeWindow answers to the part of
// BrowserWindow main.ts uses, so a window's life is written down once there.
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { dirname, join } from "node:path";
import type { BrowserWindow, Dialog, IpcMainEvent, IpcMainInvokeEvent, WebContents, WebFrameMain } from "electron";
import { ipcReply } from "../shared/ipc-result.js";
import { workspaceSocket } from "./session-service.js";

/** Where the program finds the socket, and what it must say first. */
export const WINDOW_SOCKET_ENV = "KLEIN_WINDOW_SOCKET";
export const WINDOW_TOKEN_ENV = "KLEIN_WINDOW_TOKEN";

const MAX_HEADER = 64 * 1024 * 1024;
const MAX_BLOB = 256 * 1024 * 1024;
const MAX_BLOBS = 4096;
const MAX_MESSAGE = 1024 * 1024 * 1024;
/** Until a connection has given the token it may say this much and no more. */
const MAX_HELLO = 4096;
/** A window that stopped reading altogether is let go rather than queued for without end. */
const MAX_UNREAD = 1024 * 1024 * 1024;
const HELLO_TIMEOUT_MS = 20_000;
const EXIT_TIMEOUT_MS = 2_000;

// --- Messages -------------------------------------------------------------

export interface WindowMessage {
  t: string;
  id?: number;
  ch?: string;
  [key: string]: unknown;
}

/** Binary parts go beside the JSON. The value itself comes back when it holds none. */
function withoutBytes(value: unknown, blobs: Uint8Array[]): unknown {
  if (typeof value === "bigint") return Number(value);
  if (typeof value !== "object" || value === null || value instanceof Date) return value;
  const bytes = value instanceof ArrayBuffer ? new Uint8Array(value)
    : ArrayBuffer.isView(value) ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength) : undefined;
  if (bytes !== undefined) return { $blob: blobs.push(bytes) - 1 };
  if (value instanceof Map) return withoutBytes(Object.fromEntries(value), blobs);
  if (value instanceof Set) return withoutBytes([...value], blobs);
  if (Array.isArray(value)) {
    let copy: unknown[] | undefined;
    for (let index = 0; index < value.length; index++) {
      const next = withoutBytes(value[index], blobs);
      if (next !== value[index]) (copy ??= [...value])[index] = next;
    }
    return copy ?? value;
  }
  let copy: Record<string, unknown> | undefined;
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    const next = withoutBytes(record[key], blobs);
    if (next !== record[key]) (copy ??= { ...record })[key] = next;
  }
  // An agent's own JSON must not pass for a reference to a blob.
  if (Object.hasOwn(record, "$blob")) {
    copy ??= { ...record };
    copy["$$blob"] = copy["$blob"];
    delete copy["$blob"];
  }
  return copy ?? value;
}

/** A message's parts, in the order they are written. */
export function encodeMessage(message: WindowMessage): Uint8Array[] {
  const blobs: Uint8Array[] = [];
  const header = withoutBytes(message, blobs) as WindowMessage;
  if (blobs.length > MAX_BLOBS || blobs.some((blob) => blob.byteLength > MAX_BLOB)) {
    throw new Error("The reply is too large for Klein's window.");
  }
  const json = JSON.stringify(blobs.length > 0 ? { ...header, blobs: blobs.map((blob) => blob.byteLength) } : header);
  const size = Buffer.byteLength(json);
  if (size > MAX_HEADER) throw new Error("The reply is too large for Klein's window.");
  const head = Buffer.allocUnsafe(4 + size);
  head.writeUInt32BE(size, 0);
  head.write(json, 4);
  return [head, ...blobs.filter((blob) => blob.byteLength > 0)];
}

function withBytes(value: unknown, blobs: readonly Uint8Array[]): unknown {
  if (typeof value !== "object" || value === null) return value;
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index++) value[index] = withBytes(value[index], blobs);
    return value;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length === 1 && keys[0] === "$blob") {
    const blob = blobs[record["$blob"] as number];
    if (blob === undefined) throw new Error("A message names a part it doesn't have.");
    return blob;
  }
  for (const key of keys) {
    // Assigning `__proto__` would change the object rather than add to it.
    if (key !== "__proto__") record[key] = withBytes(record[key], blobs);
  }
  return record;
}

/** Puts messages back together from whatever pieces the socket hands over. Throws on a malformed one. */
export class MessageReader {
  /** The part being read: the header's length, the header, then each blob. */
  #part: Uint8Array = new Uint8Array(4);
  #filled = 0;
  #stage: "length" | "header" | "blob" = "length";
  #message: WindowMessage | undefined;
  #sizes: number[] = [];
  #blobs: Uint8Array[] = [];
  /** Cleared once the token was right. */
  limited = true;

  constructor(private readonly receive: (message: WindowMessage) => void) {}

  push(chunk: Uint8Array): void {
    let start = 0;
    while (start < chunk.length) {
      const piece = chunk.subarray(start, start + this.#part.length - this.#filled);
      this.#part.set(piece, this.#filled);
      this.#filled += piece.length;
      start += piece.length;
      if (this.#filled === this.#part.length) this.#next();
    }
  }

  #expect(stage: "length" | "header" | "blob", size: number): void {
    this.#stage = stage;
    this.#part = new Uint8Array(size);
    this.#filled = 0;
  }

  #next(): void {
    const part = this.#part;
    if (this.#stage === "length") {
      const size = Buffer.from(part.buffer).readUInt32BE(0);
      if (size === 0 || size > (this.limited ? MAX_HELLO : MAX_HEADER)) throw new Error("Invalid message size.");
      this.#expect("header", size);
      return;
    }
    if (this.#stage === "header") {
      const message = JSON.parse(Buffer.from(part.buffer).toString("utf8")) as WindowMessage;
      if (typeof message !== "object" || message === null || typeof message.t !== "string") throw new Error("Invalid message.");
      const sizes = message["blobs"] ?? [];
      const valid = Array.isArray(sizes) && sizes.length <= (this.limited ? 0 : MAX_BLOBS)
        && sizes.every((size) => Number.isSafeInteger(size) && size >= 0 && size <= MAX_BLOB)
        && sizes.reduce((total, size) => total + size, 0) <= MAX_MESSAGE;
      if (!valid) throw new Error("Invalid message parts.");
      this.#message = message;
      this.#sizes = sizes;
      this.#blobs = [];
    } else {
      this.#blobs.push(part);
    }
    // An empty part has no bytes to wait for.
    while (this.#sizes[this.#blobs.length] === 0) this.#blobs.push(new Uint8Array(0));
    const size = this.#sizes[this.#blobs.length];
    if (size !== undefined) {
      this.#expect("blob", size);
      return;
    }
    const message = this.#message!;
    const blobs = this.#blobs;
    this.#message = undefined;
    this.#blobs = [];
    this.#expect("length", 4);
    if (blobs.length > 0) message["parts"] = blobs;
    this.receive(message);
  }
}

// --- Channels -------------------------------------------------------------

/** The page sent these as something other than plain bytes, and their handlers check. */
const BYTES_AS: Record<string, (bytes: Uint8Array) => unknown> = {
  "attachments:stage": (bytes) => bytes.buffer,
  "dictation:transcribe": (bytes) => new Float32Array(bytes.buffer, 0, Math.floor(bytes.byteLength / 4)),
};

type Listener = (event: any, ...args: any[]) => unknown;

/** What main.ts registers the window's channels on: ipcMain for a page, NativeIpc for a program. */
export interface WindowIpc {
  handle(channel: string, listener: (event: IpcMainInvokeEvent, ...args: any[]) => unknown): void;
  on(channel: string, listener: (event: IpcMainEvent, ...args: any[]) => void): any;
  removeListener(channel: string, listener: (...args: any[]) => void): any;
}

/**
 * Takes ipcMain's place for the window's channels. Nothing registered here is
 * in ipcMain, so no page Klein draws for the window could call it.
 */
export class NativeIpc implements WindowIpc {
  readonly #handlers = new Map<string, Listener>();
  readonly #events = new EventEmitter();

  handle(channel: string, listener: (event: IpcMainInvokeEvent, ...args: any[]) => unknown): void {
    if (this.#handlers.has(channel)) throw new Error(`A handler for '${channel}' is already registered.`);
    this.#handlers.set(channel, listener);
  }

  on(channel: string, listener: (event: IpcMainEvent, ...args: any[]) => void): this {
    this.#events.on(channel, listener);
    return this;
  }

  removeListener(channel: string, listener: (...args: any[]) => void): this {
    this.#events.removeListener(channel, listener);
    return this;
  }

  async invoke(event: unknown, channel: string, args: unknown[]): Promise<unknown> {
    const handler = this.#handlers.get(channel);
    if (handler === undefined) throw new Error(`No handler registered for '${channel}'`);
    return handler(event, ...args);
  }

  emit(event: unknown, channel: string, args: unknown[]): void {
    // EventEmitter throws for an "error" nobody listens to.
    if (this.#events.listenerCount(channel) > 0) this.#events.emit(channel, event, ...args);
  }
}

// --- The window -----------------------------------------------------------

type WindowContents = Pick<
  WebContents,
  "send" | "isDestroyed" | "reload" | "reloadIgnoringCache" | "setIgnoreMenuShortcuts" | "on" | "once"
>;

/** What main.ts asks of Klein's window, whichever it is. */
export type KleinWindow = Pick<
  BrowserWindow,
  | "isDestroyed" | "isFocused" | "isVisible" | "isMinimized" | "isMaximized" | "getNormalBounds"
  | "maximize" | "restore" | "show" | "focus" | "close" | "setBackgroundColor" | "setTitleBarOverlay" | "on" | "once"
> & { readonly webContents: WindowContents };

/** What the window says of itself (`window:state`), in logical pixels. On Wayland it has no position. */
export interface NativeWindowState {
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized: boolean;
  minimized: boolean;
  focused: boolean;
  visible: boolean;
  scale: number;
}

/** The answer to `window:options`: how to open. */
export interface NativeWindowOptions {
  width: number;
  height: number;
  x?: number;
  y?: number;
  minWidth: number;
  minHeight: number;
  maximized: boolean;
  /** Shown until the first frame, as #rrggbb. */
  background: string;
  dark: boolean;
}

/** `klein:window-command`, for what main does to the window. */
export type NativeWindowCommand =
  | { command: "show" | "focus" | "maximize" | "restore" }
  | { command: "appearance"; background: string; dark: boolean };

export interface NativeWindowSetup {
  program: string;
  /** A Unix socket's path, or a Windows pipe's name. */
  socket: string;
  ipc: NativeIpc;
  options: Omit<NativeWindowOptions, "maximized" | "dark">;
  dark: () => boolean;
  env?: NodeJS.ProcessEnv;
}

/** One per profile, in the directory only this user can open; Windows pipes have no directory, so the name is a secret. */
export function windowSocket(profile: string): string {
  if (process.platform === "win32") return `\\\\.\\pipe\\klein-window-${randomBytes(16).toString("hex")}`;
  return join(dirname(workspaceSocket(profile)), "window.sock");
}

/** The program: beside the app's other helpers once packaged, else what cargo built last. */
export function windowProgram(packaged: boolean, resources: string, appDir: string, env = process.env): string {
  const name = process.platform === "win32" ? "klein-window.exe" : "klein-window";
  if (packaged) return join(resources, "native", name);
  const builds = ["release", "debug"].map((kind) => join(appDir, "window", "target", kind, name));
  return env["KLEIN_WINDOW_BIN"] || (builds.find((path) => existsSync(path)) ?? builds[0]!);
}

function sameToken(given: unknown, token: string): boolean {
  const digest = (text: string) => createHash("sha256").update(text).digest();
  return typeof given === "string" && timingSafeEqual(digest(given), digest(token));
}

function validState(input: unknown, before: NativeWindowState): NativeWindowState {
  const value = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  const number = (key: string) => (typeof value[key] === "number" && Number.isFinite(value[key]) ? (value[key] as number) : undefined);
  const size = (key: "width" | "height") => Math.max(1, Math.round(number(key) ?? before[key]));
  const flag = (key: "maximized" | "minimized" | "focused" | "visible") =>
    typeof value[key] === "boolean" ? (value[key] as boolean) : before[key];
  const x = number("x") ?? before.x;
  const y = number("y") ?? before.y;
  const scale = number("scale") ?? before.scale;
  return {
    ...(x !== undefined && y !== undefined ? { x: Math.round(x), y: Math.round(y) } : {}),
    width: size("width"),
    height: size("height"),
    maximized: flag("maximized"),
    minimized: flag("minimized"),
    focused: flag("focused"),
    visible: flag("visible"),
    scale: scale > 0 ? Math.min(scale, 8) : before.scale,
  };
}

export class NativeWindow {
  readonly #setup: NativeWindowSetup;
  readonly #events = new EventEmitter();
  readonly #contentEvents = new EventEmitter();
  /** Handed to main's handlers, which check who is asking. */
  readonly #event: { sender: WindowContents; senderFrame: WebFrameMain };
  #child: ChildProcess | undefined;
  #server: Server | undefined;
  #socket: Socket | undefined;
  #helloTimer: NodeJS.Timeout | undefined;
  #destroyed = false;
  #state: NativeWindowState;
  /** The size and spot to go back to from maximized. */
  #normal: { x?: number; y?: number; width: number; height: number };
  #background: string;
  /** Another start, once the last program has left. */
  #starting = false;

  readonly webContents: WindowContents;
  readonly on = ((name: string, listener: (...args: any[]) => void) => this.#events.on(name, listener)) as unknown as BrowserWindow["on"];
  readonly once = ((name: string, listener: (...args: any[]) => void) => this.#events.once(name, listener)) as unknown as BrowserWindow["once"];

  constructor(setup: NativeWindowSetup) {
    this.#setup = setup;
    const { x, y, width, height, background } = setup.options;
    this.#normal = { width, height, ...(x !== undefined && y !== undefined ? { x, y } : {}) };
    this.#background = background;
    this.#state = { ...this.#normal, maximized: false, minimized: false, focused: false, visible: false, scale: 1 };
    const frame = {} as WebFrameMain;
    const reload = () => this.#restart();
    const contents = {
      mainFrame: frame,
      send: (channel: string, payload?: unknown) => { this.send(channel, payload); },
      isDestroyed: () => this.#destroyed,
      reload,
      reloadIgnoringCache: reload,
      // The window owns its shortcuts, and keeps them off the agent's desktop itself.
      setIgnoreMenuShortcuts: () => undefined,
      on: (name: string, listener: (...args: any[]) => void) => this.#contentEvents.on(name, listener),
      once: (name: string, listener: (...args: any[]) => void) => this.#contentEvents.once(name, listener),
    };
    this.webContents = contents as unknown as WindowContents;
    this.#event = { sender: this.webContents, senderFrame: frame };
  }

  /** The program's process, which the compositor knows its window by. */
  get pid(): number {
    return this.#child?.pid ?? process.pid;
  }

  get scale(): number {
    return this.#state.scale;
  }

  isDestroyed(): boolean { return this.#destroyed; }
  isFocused(): boolean { return this.#socket !== undefined && this.#state.focused; }
  isVisible(): boolean { return this.#socket !== undefined && this.#state.visible; }
  isMinimized(): boolean { return this.#state.minimized; }
  isMaximized(): boolean { return this.#state.maximized; }

  /** Without a position on Wayland, where the saved bounds then have none either. */
  getNormalBounds(): { x: number; y: number; width: number; height: number } {
    return { ...this.#normal } as { x: number; y: number; width: number; height: number };
  }

  maximize(): void {
    this.#state.maximized = true;
    this.#command({ command: "maximize" });
  }

  restore(): void { this.#command({ command: "restore" }); }
  show(): void { this.#command({ command: "show" }); }
  focus(): void { this.#command({ command: "focus" }); }

  setBackgroundColor(background: string): void {
    this.#background = background;
    this.#command({ command: "appearance", background, dark: this.#setup.dark() });
  }

  /** The window draws its own controls. */
  setTitleBarOverlay(): void {}

  /** As a click on the window's close button: whoever listens may keep it open. */
  close(): void {
    if (this.#destroyed) return;
    let kept = false;
    this.#events.emit("close", { preventDefault: () => { kept = true; } });
    if (!kept) this.destroy();
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#letGo();
    this.#contentEvents.emit("destroyed");
    this.#events.emit("closed");
  }

  /** Starts the program; the window is there once it has said hello. */
  start(): void {
    if (this.#destroyed || this.#child !== undefined || this.#starting) return;
    this.#starting = true;
    const token = randomBytes(32).toString("hex");
    const { socket: path, program } = this.#setup;
    if (process.platform !== "win32") rmSync(path, { force: true });
    const server = createServer((socket) => this.#greet(socket, token, server));
    // Only the program is expected; a stranger can't take its place by connecting first.
    server.maxConnections = 4;
    this.#server = server;
    server.once("error", () => this.#gone("launch-failed", -1));
    server.listen(path, () => {
      if (this.#server !== server) return;
      const child = spawn(program, [], {
        stdio: ["ignore", "inherit", "inherit"],
        env: { ...(this.#setup.env ?? process.env), [WINDOW_SOCKET_ENV]: path, [WINDOW_TOKEN_ENV]: token },
      });
      this.#child = child;
      this.#starting = false;
      child.once("error", () => { if (this.#child === child) this.#gone("launch-failed", -1); });
      child.once("exit", (code, signal) => {
        if (this.#child === child) this.#gone(signal === "SIGKILL" ? "killed" : "crashed", code ?? -1);
      });
      this.#helloTimer = setTimeout(() => { if (this.#child === child) this.#gone("launch-failed", -1); }, HELLO_TIMEOUT_MS);
    });
  }

  /** False when there is no window to tell. `sent` runs once the message has left for the window, which reads at its own pace. */
  send(channel: string, payload: unknown, sent?: () => void): boolean {
    if (this.#socket === undefined) return false;
    return this.#write(this.#socket, { t: "event", ch: channel, payload: payload ?? null }, sent);
  }

  #command(command: NativeWindowCommand): void {
    this.send("klein:window-command", command);
  }

  #write(socket: Socket, message: WindowMessage, sent?: () => void): boolean {
    if (!socket.writable) return false;
    let parts: Uint8Array[];
    try {
      parts = encodeMessage(message);
    } catch (error) {
      if (message.t === "ok") {
        const reason = error instanceof Error ? error.message : String(error);
        return this.#write(socket, { t: "err", id: message.id!, message: reason });
      }
      console.warn(`[klein] an event for the window could not be sent (${String(message.ch)})`);
      return false;
    }
    if (socket.writableLength > MAX_UNREAD) {
      socket.destroy();
      return false;
    }
    socket.cork();
    parts.forEach((part, index) => socket.write(part, index === parts.length - 1 && sent ? () => sent() : undefined));
    socket.uncork();
    return true;
  }

  #greet(socket: Socket, token: string, server: Server): void {
    const reader = new MessageReader((message) => {
      if (socket === this.#socket) return this.#receive(socket, message);
      if (this.#server !== server || this.#socket !== undefined || message.t !== "hello" || !sameToken(message["token"], token)) {
        throw new Error("Not Klein's window.");
      }
      reader.limited = false;
      this.#accept(socket, server);
    });
    const late = setTimeout(() => { if (socket !== this.#socket) socket.destroy(); }, HELLO_TIMEOUT_MS);
    socket.on("error", () => socket.destroy());
    socket.on("data", (chunk: Buffer) => {
      try {
        reader.push(chunk);
      } catch {
        socket.destroy();
      }
    });
    socket.once("close", () => {
      clearTimeout(late);
      if (this.#socket !== socket) return;
      // Its exit, which says more, is usually right behind. Still running without a connection it is of no use either.
      this.#socket = undefined;
      const child = this.#child;
      setTimeout(() => { if (child !== undefined && this.#child === child) this.#gone("crashed", -1); }, 250).unref();
    });
  }

  #accept(socket: Socket, server: Server): void {
    clearTimeout(this.#helloTimer);
    this.#socket = socket;
    // One window: nobody else gets to try the token.
    server.close();
    if (process.platform !== "win32") rmSync(this.#setup.socket, { force: true });
    this.#events.emit("ready-to-show");
  }

  #receive(socket: Socket, message: WindowMessage): void {
    const { t, id, ch } = message;
    if ((t !== "call" && t !== "send") || typeof ch !== "string") return;
    const args = Array.isArray(message["args"]) ? message["args"] : [];
    const blobs = message["parts"] as Uint8Array[] | undefined;
    const bytes = () => {
      if (blobs === undefined) return args;
      const as = Object.hasOwn(BYTES_AS, ch) ? BYTES_AS[ch] : undefined;
      return withBytes(args, as === undefined ? blobs : (blobs.map(as) as Uint8Array[])) as unknown[];
    };
    if (t === "send") {
      try {
        const given = bytes();
        if (ch === "window:state") this.#update(given[0]);
        else if (ch === "window:close") this.close();
        else this.#setup.ipc.emit(this.#event, ch, given);
      } catch {
        console.warn(`[klein] a message from the window failed (${ch.slice(0, 80)})`);
      }
      return;
    }
    if (!Number.isSafeInteger(id)) return;
    void ipcReply(() => (ch === "window:options" ? this.#options() : this.#setup.ipc.invoke(this.#event, ch, bytes()))).then((reply) => {
      if (socket !== this.#socket) return;
      this.#write(socket, reply.ok
        ? { t: "ok", id: id!, value: reply.value === undefined ? null : reply.value }
        : { t: "err", id: id!, message: reply.message });
    });
  }

  #options(): NativeWindowOptions {
    return {
      ...this.#normal,
      minWidth: this.#setup.options.minWidth,
      minHeight: this.#setup.options.minHeight,
      maximized: this.#state.maximized,
      background: this.#background,
      dark: this.#setup.dark(),
    };
  }

  #update(input: unknown): void {
    const before = this.#state;
    const now = validState(input, before);
    this.#state = now;
    if (!now.maximized && !now.minimized) {
      const { x, y, width, height } = now;
      this.#normal = { width, height, ...(x !== undefined && y !== undefined ? { x, y } : {}) };
    }
    const changed: Array<[boolean, string]> = [
      [now.width !== before.width || now.height !== before.height, "resize"],
      [now.x !== before.x || now.y !== before.y, "move"],
      [now.maximized !== before.maximized, now.maximized ? "maximize" : "unmaximize"],
      [now.minimized !== before.minimized, now.minimized ? "minimize" : "restore"],
      [now.visible !== before.visible, now.visible ? "show" : "hide"],
      [now.focused !== before.focused, now.focused ? "focus" : "blur"],
    ];
    for (const [yes, name] of changed) if (yes) this.#events.emit(name);
  }

  /** Ends the program and everything that belonged to this run of it. */
  #letGo(): void {
    clearTimeout(this.#helloTimer);
    this.#starting = false;
    const { child, server, socket } = { child: this.#child, server: this.#server, socket: this.#socket };
    this.#child = this.#server = this.#socket = undefined;
    server?.close();
    // What was written last still arrives; the program leaves when the socket ends.
    socket?.end();
    if (child === undefined || child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), EXIT_TIMEOUT_MS);
    timer.unref();
    child.once("exit", () => clearTimeout(timer));
  }

  #gone(reason: "crashed" | "killed" | "launch-failed", exitCode: number): void {
    if (this.#destroyed) return;
    this.#letGo();
    const { focused } = this.#state;
    this.#state = { ...this.#state, focused: false, minimized: false, visible: false };
    if (focused) this.#events.emit("blur");
    this.#contentEvents.emit("render-process-gone", {}, { reason, exitCode });
  }

  /** What reloading the page did: the same window afresh, its chats handed over by main. */
  #restart(): void {
    if (this.#destroyed) return;
    const last = this.#child;
    this.#letGo();
    this.#contentEvents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
    if (last === undefined || last.exitCode !== null || last.signalCode !== null || last.pid === undefined) this.start();
    else last.once("exit", () => this.start());
  }
}

// --- Dialogs --------------------------------------------------------------

type OverWindow<Options> = [options: Options] | [window: KleinWindow | undefined, options: Options];

/** Electron's dialogs, over Klein's window where that is Electron's own; a program's window can't be their parent. */
export function windowDialogs(dialog: Dialog) {
  function split<Options>(args: OverWindow<Options>): { parent: BrowserWindow | undefined; options: Options } {
    if (args.length === 1) return { parent: undefined, options: args[0] };
    const [window, options] = args;
    return { parent: window instanceof NativeWindow ? undefined : (window as BrowserWindow | undefined), options };
  }
  return {
    showErrorBox: (title: string, content: string) => dialog.showErrorBox(title, content),
    showMessageBox(...args: OverWindow<Electron.MessageBoxOptions>) {
      const { parent, options } = split(args);
      return parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options);
    },
    showOpenDialog(...args: OverWindow<Electron.OpenDialogOptions>) {
      const { parent, options } = split(args);
      return parent ? dialog.showOpenDialog(parent, options) : dialog.showOpenDialog(options);
    },
    showSaveDialog(...args: OverWindow<Electron.SaveDialogOptions>) {
      const { parent, options } = split(args);
      return parent ? dialog.showSaveDialog(parent, options) : dialog.showSaveDialog(options);
    },
  };
}
