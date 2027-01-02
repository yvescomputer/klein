import { chmodSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  encodeMessage, MessageReader, NativeIpc, NativeWindow, windowDialogs, windowProgram, windowSocket, type WindowMessage,
} from "../src/main/native-window.js";

const join8 = (message: WindowMessage) => Buffer.concat(encodeMessage(message));
function read(bytes: Uint8Array, size = bytes.length, limited = false): WindowMessage[] {
  const got: WindowMessage[] = [];
  const reader = new MessageReader((message) => got.push(message));
  reader.limited = limited;
  for (let at = 0; at < bytes.length; at += size) reader.push(bytes.subarray(at, at + size));
  return got;
}
/** A frame around a header as it stands, and the parts after it. */
function raw(header: unknown, ...blobs: number[][]): Buffer {
  const json = Buffer.from(typeof header === "string" ? header : JSON.stringify(header));
  const size = Buffer.alloc(4);
  size.writeUInt32BE(json.length);
  return Buffer.concat([size, json, ...blobs.map((blob) => Buffer.from(blob))]);
}

describe("window messages", () => {
  it("puts bytes beside the header, and back together from any pieces", () => {
    const shared = Uint8Array.from([0, 1, 2, 3, 4]);
    const bytes = join8({ t: "event", ch: "klein:frame", payload: { a: "ü", first: shared.subarray(1, 3), rest: [new ArrayBuffer(0), new Uint8Array([9])] } });
    for (const size of [1, 3, 7, bytes.length]) {
      const [first, second] = read(Buffer.concat([bytes, join8({ t: "ok", id: 2, value: null })]), size);
      expect(first).toMatchObject({ blobs: [2, 0, 1], payload: { a: "ü", first: { $blob: 0 }, rest: [{ $blob: 1 }, { $blob: 2 }] } });
      expect((first!["parts"] as Uint8Array[]).map((part) => [...part])).toEqual([[1, 2], [], [9]]);
      expect(second).toEqual({ t: "ok", id: 2, value: null });
    }
  });

  it("writes what the page got as a clone: maps by key, sets as lists, and an agent's own $blob as data", () => {
    const [message] = read(join8({ t: "ok", id: 1, value: { bodies: new Map([[7, { text: "x" }]]), set: new Set([1]), gone: undefined, odd: { $blob: 0 } } }));
    expect(message!["value"]).toEqual({ bodies: { 7: { text: "x" } }, set: [1], odd: { $$blob: 0 } });
  });

  it("leaves a value without bytes as it was", () => {
    const value = Object.freeze({ list: Object.freeze([Object.freeze({ a: 1 })]) });
    expect(() => encodeMessage({ t: "ok", id: 1, value })).not.toThrow();
  });

  it("refuses sizes past the limits, and more than a hello before the token", () => {
    const length = (size: number) => { const head = Buffer.alloc(4); head.writeUInt32BE(size); return head; };
    expect(() => read(length(64 * 1024 * 1024 + 1))).toThrow();
    expect(() => read(length(0))).toThrow();
    expect(() => read(length(5000), 4, true)).toThrow();
    expect(() => read(raw({ t: "hello", blobs: [1] }, [1]), undefined, true)).toThrow();
    expect(() => read(raw({ t: "call", blobs: [256 * 1024 * 1024 + 1] }))).toThrow();
    expect(() => read(raw({ t: "call", blobs: [-1] }))).toThrow();
    expect(() => read(raw("null"))).toThrow();
    expect(() => read(raw("{"))).toThrow();
  });
});

describe("the program and its socket", () => {
  it("takes another program only in a build that isn't packaged", () => {
    const env = { KLEIN_WINDOW_BIN: "/elsewhere/window" };
    expect(windowProgram(false, "/res", "/app", env)).toBe("/elsewhere/window");
    expect(windowProgram(true, "/res", "/app", env)).toMatch(/^[\\/]res[\\/]native[\\/]klein-window/);
  });

  it.skipIf(process.platform === "win32")("has its socket in a directory only this user can open", () => {
    const path = windowSocket(mkdtempSync(join(tmpdir(), "klein-window-profile-")));
    expect(statSync(dirname(path)).mode & 0o777).toBe(0o700);
    rmSync(dirname(path), { recursive: true });
  });
});

describe("dialogs", () => {
  it("stand alone over a native window, and over the page's otherwise", () => {
    const dialog = { showMessageBox: vi.fn(), showOpenDialog: vi.fn(), showSaveDialog: vi.fn(), showErrorBox: vi.fn() };
    const over = windowDialogs(dialog as never);
    const page = {} as never;
    const native = new NativeWindow({
      program: "", socket: "", ipc: new NativeIpc(), dark: () => true, options: { width: 1, height: 1, minWidth: 1, minHeight: 1, background: "#000000" },
    });
    void over.showMessageBox(native, { message: "a" });
    void over.showMessageBox(undefined, { message: "b" });
    void over.showMessageBox({ message: "c" });
    void over.showOpenDialog(page, { title: "d" });
    expect(dialog.showMessageBox.mock.calls).toEqual([[{ message: "a" }], [{ message: "b" }], [{ message: "c" }]]);
    expect(dialog.showOpenDialog).toHaveBeenCalledWith(page, { title: "d" });
  });
});

/** Connects, says hello, then does what its first argument's file says. */
const PROGRAM = `#!${process.execPath}
const s = require("node:net").connect(process.env.KLEIN_WINDOW_SOCKET);
const say = (m, ...b) => { const j = Buffer.from(JSON.stringify(m)), h = Buffer.alloc(4); h.writeUInt32BE(j.length); s.write(Buffer.concat([h, j, ...b])); };
const event = (ch, ...args) => say({ t: "send", ch, args });
s.on("connect", () => { say({ t: "hello", token: process.env.KLEIN_WINDOW_TOKEN }); BODY });
s.on("close", () => process.exit(0));
s.on("error", () => process.exit(0));
let all = Buffer.alloc(0);
s.on("data", (c) => { all = Buffer.concat([all, c]); while (all.length >= 4 && all.length >= 4 + all.readUInt32BE(0)) { const n = all.readUInt32BE(0); const m = JSON.parse(all.subarray(4, 4 + n)); all = all.subarray(4 + n); event("test:got", m); } });
`;

describe.skipIf(process.platform === "win32")("a native window", () => {
  const open: Array<{ window: NativeWindow; dir: string }> = [];
  afterEach(() => {
    for (const { window, dir } of open.splice(0)) {
      window.destroy();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function launch(body: string, ipc = new NativeIpc()) {
    const dir = mkdtempSync(join(tmpdir(), "klein-window-"));
    const program = join(dir, "window.cjs");
    writeFileSync(program, PROGRAM.replace("BODY", () => body));
    chmodSync(program, 0o700);
    const window = new NativeWindow({
      program, socket: join(dir, "window.sock"), ipc, dark: () => true, env: { PATH: process.env["PATH"] },
      options: { x: 3, y: 4, width: 1180, height: 820, minWidth: 720, minHeight: 520, background: "#101010" },
    });
    open.push({ window, dir });
    const got: any[] = [];
    ipc.on("test:got", (_event, message) => got.push(message));
    const events: string[] = [];
    for (const name of ["resize", "move", "maximize", "unmaximize", "minimize", "restore", "show", "hide", "focus", "blur", "closed", "ready-to-show"]) {
      window.on(name as "show", () => events.push(name));
    }
    return { window, ipc, got, events, socket: join(dir, "window.sock") };
  }

  it("reaches registered handlers with the page's arguments, and nothing else", async () => {
    const ipc = new NativeIpc();
    const senders: unknown[] = [];
    ipc.handle("attachments:stage", (event, { upload }) => {
      senders.push(event.sender, event.senderFrame === (event.sender as any).mainFrame);
      return [upload.data instanceof ArrayBuffer, upload.data.byteLength];
    });
    ipc.handle("dictation:transcribe", (_event, samples) => [samples instanceof Float32Array, [...samples]]);
    ipc.handle("plain:bytes", (_event, bytes) => [bytes instanceof Uint8Array, [...bytes]]);
    ipc.handle("fails", () => { throw new Error("In these words."); });
    ipc.handle("nothing", () => undefined);
    ipc.handle("cycle", () => { const loop: any = {}; loop.loop = loop; return loop; });
    const { window, got } = launch(`
      say({ t: "call", id: 1, ch: "attachments:stage", args: [{ upload: { data: { $blob: 0 } } }], blobs: [3] }, Buffer.from([1, 2, 3]));
      say({ t: "call", id: 2, ch: "dictation:transcribe", args: [{ $blob: 0 }], blobs: [8] }, Buffer.from(new Float32Array([0.5, -1]).buffer));
      say({ t: "call", id: 3, ch: "plain:bytes", args: [{ $blob: 0 }], blobs: [2] }, Buffer.from([8, 9]));
      say({ t: "call", id: 4, ch: "fails", args: [] });
      say({ t: "call", id: 5, ch: "nothing" });
      say({ t: "call", id: 6, ch: "constructor", args: [] });
      say({ t: "call", id: 7, ch: "cycle", args: [] });
      say({ t: "call", id: 8, ch: "plain:bytes", args: [{ $blob: 4 }], blobs: [1] }, Buffer.from([1]));
      say({ t: "call", id: 9, ch: "window:options" });`, ipc);
    window.start();
    await vi.waitFor(() => expect(got).toHaveLength(9), 5000);
    const reply = (id: number) => got.find((message) => message.id === id);
    expect(reply(1)).toEqual({ t: "ok", id: 1, value: [true, 3] });
    expect(reply(2)).toEqual({ t: "ok", id: 2, value: [true, [0.5, -1]] });
    expect(reply(3)).toEqual({ t: "ok", id: 3, value: [true, [8, 9]] });
    expect(reply(4)).toEqual({ t: "err", id: 4, message: "In these words." });
    expect(reply(5)).toEqual({ t: "ok", id: 5, value: null });
    expect(reply(6).message).toBe("No handler registered for 'constructor'");
    expect(reply(7).t).toBe("err");
    expect(reply(8).t).toBe("err");
    expect(reply(9).value).toEqual({ x: 3, y: 4, width: 1180, height: 820, minWidth: 720, minHeight: 520, maximized: false, background: "#101010", dark: true });
    expect(senders).toEqual([window.webContents, true]);
  });

  it("is the window its program says it is", async () => {
    const { window, events, got } = launch(`
      event("window:state", { x: 3, y: 4, width: 1180, height: 820, visible: true, focused: true, maximized: false, minimized: false, scale: 2 });
      event("window:state", { x: 9, y: 4, width: 900, height: 700 });
      event("window:state", { x: 0, y: 0, width: 1920, height: 1080, maximized: true });
      event("window:state", { focused: false, width: "wide" });`);
    window.start();
    await vi.waitFor(() => expect(events.at(-1)).toBe("blur"), 5000);
    expect(events).toEqual(["ready-to-show", "show", "focus", "resize", "move", "resize", "move", "maximize", "blur"]);
    expect([window.isMaximized(), window.isVisible(), window.isFocused(), window.scale]).toEqual([true, true, false, 2]);
    // What unmaximizing goes back to.
    expect(window.getNormalBounds()).toEqual({ x: 9, y: 4, width: 900, height: 700 });
    window.setBackgroundColor("#ffffff");
    window.show();
    window.webContents.send("klein:menu", "new-tab");
    await vi.waitFor(() => expect(got).toHaveLength(3), 5000);
    expect(got.map(({ ch, payload }) => [ch, payload])).toEqual([
      ["klein:window-command", { command: "appearance", background: "#ffffff", dark: true }],
      ["klein:window-command", { command: "show" }],
      ["klein:menu", "new-tab"],
    ]);
  });

  it("closes only when nobody objects", async () => {
    const { window, events } = launch(`event("window:close"); setTimeout(() => event("window:close"), 100);`);
    let asked = 0;
    window.on("close", (event) => { if (++asked === 1) event.preventDefault(); });
    window.start();
    await vi.waitFor(() => expect(events).toContain("closed"), 5000);
    expect(asked).toBe(2);
    expect(window.isDestroyed()).toBe(true);
    expect(window.send("klein:menu", "find")).toBe(false);
  });

  it("says when its program crashed or never came, and starts afresh on a reload", async () => {
    const { window, events } = launch(`event("window:state", { focused: true }); setTimeout(() => process.exit(3), 50);`);
    const gone: unknown[] = [];
    const navigations: unknown[] = [];
    window.webContents.on("did-start-navigation", (details) => navigations.push(details));
    window.webContents.on("render-process-gone", (_event, details) => {
      gone.push(details);
      if (gone.length === 1) window.webContents.reload();
    });
    window.start();
    await vi.waitFor(() => expect(gone).toHaveLength(2), 5000);
    expect(gone).toEqual([{ reason: "crashed", exitCode: 3 }, { reason: "crashed", exitCode: 3 }]);
    expect(navigations).toEqual([{ isMainFrame: true, isSameDocument: false }]);
    expect(events.filter((name) => name === "ready-to-show")).toHaveLength(2);
    expect(window.isDestroyed()).toBe(false);

    const missing = new NativeWindow({
      program: "/nowhere/klein-window", socket: join(open[0]!.dir, "other.sock"), ipc: new NativeIpc(), dark: () => false,
      options: { width: 1, height: 1, minWidth: 1, minHeight: 1, background: "#000000" },
    });
    const reason = new Promise((resolve) => missing.webContents.on("render-process-gone", (_event, details) => resolve(details.reason)));
    missing.start();
    expect(await reason).toBe("launch-failed");
    missing.destroy();
  });

  it("ends the last program before a reload starts the next", async () => {
    const ipc = new NativeIpc();
    const pids: number[] = [];
    const { window } = launch(`event("test:pid", process.pid);`, ipc);
    ipc.on("test:pid", (_event, pid) => pids.push(pid));
    window.start();
    await vi.waitFor(() => expect(pids).toHaveLength(1), 5000);
    window.webContents.reloadIgnoringCache();
    await vi.waitFor(() => expect(pids).toHaveLength(2), 5000);
    expect(window.pid).toBe(pids[1]);
    expect(() => process.kill(pids[0]!, 0)).toThrow();
  });

  it("turns away whoever lacks the token, and everyone once its window is there", async () => {
    const ipc = new NativeIpc();
    const told = vi.fn();
    ipc.on("secret", told);
    const { window, events, socket } = launch(`setTimeout(() => event("test:late"), 600);`, ipc);
    let late = false;
    ipc.on("test:late", () => { late = true; });
    window.start();
    const closed = (given: Socket) => new Promise((resolve) => given.once("close", resolve));
    // In before the program, with a guess.
    await vi.waitFor(() => statSync(socket), { timeout: 2000, interval: 1 });
    const stranger = connect(socket);
    stranger.on("error", () => undefined);
    const turned = closed(stranger);
    stranger.write(Buffer.concat([raw({ t: "hello", token: "guess" }), raw({ t: "send", ch: "secret", args: [] })]));
    await turned;
    await vi.waitFor(() => expect(events).toContain("ready-to-show"), 5000);
    const second = connect(socket);
    await new Promise((resolve) => second.once("error", resolve));
    await vi.waitFor(() => expect(late).toBe(true), 5000);
    expect(told).not.toHaveBeenCalled();
  });
});
