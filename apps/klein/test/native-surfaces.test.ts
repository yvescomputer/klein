import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({ windows: [] as any[], external: [] as string[], sessions: new Map<string, unknown>(), viz: undefined as undefined | ((request: { url: string }) => Promise<Response>) }));

vi.mock("electron", async () => {
  const { EventEmitter: Emitter } = await import("node:events");
  class FakeWindow extends Emitter {
    destroyed = false;
    size: number[];
    webContents: any;
    constructor(readonly options: any) {
      super();
      this.size = [options.width, options.height];
      let url = "";
      const commands: unknown[][] = [];
      const detach = vi.fn(() => { debug.attached = false; });
      const debug = Object.assign(new Emitter(), {
        attached: false,
        commands,
        attach: () => { debug.attached = true; },
        detach,
        isAttached: () => debug.attached,
        sendCommand: async (...call: unknown[]) => { commands.push(call); return {}; },
      });
      this.webContents = Object.assign(new Emitter(), {
        debugger: debug,
        history: vi.fn(),
        isDestroyed: () => this.destroyed,
        loadURL: async (next: string) => { url = next; this.webContents.emit("did-navigate", {}, next); this.webContents.emit("dom-ready"); },
        getURL: () => url, getTitle: () => "A page", isLoading: () => false,
        navigationHistory: { canGoBack: () => false, canGoForward: () => false, clear: () => undefined, goBack: () => undefined, goForward: () => undefined },
        setFrameRate: () => undefined, setWindowOpenHandler: (handler: unknown) => { this.webContents.opener = handler; },
        startPainting: vi.fn(), stopPainting: vi.fn(), invalidate: vi.fn(), reload: vi.fn(),
        getZoomFactor: () => this.webContents.zoom, zoom: 1, setZoomFactor: (zoom: number) => { this.webContents.zoom = zoom; },
        executeJavaScript: vi.fn(async () => undefined), copy: vi.fn(),
      });
      fake.windows.push(this);
    }
    removeMenu() {}
    setBackgroundColor() {}
    setContentSize(width: number, height: number) { this.size = [width, height]; }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; }
  }
  const session = () => {
    let handled = false;
    return Object.assign(new Emitter(), {
      setPermissionRequestHandler: () => undefined, setPermissionCheckHandler: () => undefined, setSpellCheckerEnabled: () => undefined,
      protocol: { isProtocolHandled: () => handled, handle: (scheme: string, handler: any) => { handled = true; if (scheme === "klein-viz") fake.viz = handler; } },
    });
  };
  const sessions = fake.sessions;
  return {
    BrowserWindow: FakeWindow,
    WebContentsView: class {},
    net: { fetch: async () => new Response("<html>", { headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": "default-src 'none'" } }) },
    session: { fromPartition: (name: string) => sessions.get(name) ?? (sessions.set(name, session()), sessions.get(name)) },
    shell: { openExternal: (url: string) => { fake.external.push(url); } },
    protocol: { handle: () => undefined },
  };
});

const { cursorName, keyCode, NativeSurfaces, PageInput, Picture, readMedia, validInput } = await import("../src/main/native-surfaces.js");

const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
const fill = (width: number, height: number, value: number) => new Uint8Array(width * height * 4).fill(value);
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

describe("Picture", () => {
  it("gives only what changed, as it is now", () => {
    const picture = new Picture();
    picture.draw({ width: 4, height: 4 }, box(0, 0, 4, 4), fill(4, 4, 1));
    expect(picture.take()).toMatchObject({ width: 4, height: 4, dirty: [0, 0, 4, 4] });
    expect(picture.take()).toBeUndefined();
    picture.draw({ width: 4, height: 4 }, box(1, 1, 1, 1), fill(1, 1, 7));
    picture.draw({ width: 4, height: 4 }, box(2, 2, 1, 1), fill(1, 1, 8));
    picture.draw({ width: 4, height: 4 }, box(2, 2, 1, 1), fill(1, 1, 9));
    const frame = picture.take()!;
    expect(frame.dirty).toEqual([1, 1, 2, 2]);
    expect([...frame.pixels].filter((_, at) => at % 4 === 0)).toEqual([7, 1, 1, 9]);
  });

  it("leaves out rows painted again as they were, and starts over at a new size", () => {
    const picture = new Picture();
    picture.draw({ width: 2, height: 4 }, box(0, 0, 2, 4), fill(2, 4, 1));
    picture.take();
    picture.draw({ width: 2, height: 4 }, box(0, 0, 2, 4), fill(2, 4, 1));
    expect(picture.take()).toBeUndefined();
    const next = fill(2, 4, 1);
    next[2 * 8] = 5;
    picture.draw({ width: 2, height: 4 }, box(0, 0, 2, 4), next);
    expect(picture.take()!.dirty).toEqual([0, 2, 2, 1]);
    picture.draw({ width: 1, height: 1 }, box(0, 0, 1, 1), fill(1, 1, 0));
    expect(picture.take()).toMatchObject({ width: 1, height: 1, dirty: [0, 0, 1, 1] });
    picture.draw({ width: 1, height: 1 }, box(0, 0, 2, 1), fill(2, 1, 3));
    expect(picture.take()).toBeUndefined();
  });
});

describe("PageInput", () => {
  const contents = { copy: vi.fn() } as never;

  it("types as a keyboard does, and leaves shortcuts to the page", async () => {
    const cdp = vi.fn(async (..._call: unknown[]): Promise<any> => ({}));
    const input = new PageInput(cdp, contents, false);
    input.add({ type: "key", down: true, key: "A", code: "KeyQ", text: "A", shift: true });
    input.add({ type: "key", down: false, key: "A", code: "KeyQ" });
    input.add({ type: "key", down: true, key: "c", code: "KeyC", text: "c", ctrl: true });
    input.add({ type: "compose", text: "ni", start: 9 });
    input.add({ type: "text", text: "你" });
    await settle();
    expect(cdp.mock.calls.map((call) => call[1])).toMatchObject([
      { type: "keyDown", text: "A", modifiers: 8, windowsVirtualKeyCode: 65 },
      { type: "keyUp", windowsVirtualKeyCode: 65 },
      { type: "rawKeyDown", modifiers: 2, windowsVirtualKeyCode: 67 },
      { text: "ni", selectionStart: 2, selectionEnd: 2 },
      { text: "你" },
    ]);
    expect(cdp.mock.calls[2]![1]).not.toHaveProperty("text");
  });

  it("gives a page that is behind the newest move and all of the scrolling", async () => {
    let free = () => {};
    const cdp = vi.fn(async (..._call: unknown[]): Promise<any> => { await new Promise<void>((resolve) => { free = resolve; }); return {}; });
    const input = new PageInput(cdp, contents, false);
    for (const x of [1, 2, 3]) input.add({ type: "move", x, y: 0 });
    for (const dy of [5, 6]) input.add({ type: "wheel", x: 3, y: 0, dx: 0, dy });
    for (let round = 0; round < 5; round++) { await settle(); free(); }
    await settle();
    expect(cdp.mock.calls.map((call) => call[1])).toMatchObject([{ x: 1 }, { x: 3 }, { type: "mouseWheel", deltaY: 11 }]);
  });

  it("finds a frame in another process, and keeps a drag with the page it began in", async () => {
    const calls: unknown[][] = [];
    const cdp = async (method: string, params: any, session?: string): Promise<any> => {
      if (method === "Runtime.evaluate") return { result: !session && / (\d+)\)$/.exec(params.expression)?.[1] !== "0" ? { objectId: "frame" } : {} };
      if (method === "DOM.describeNode") return { node: { frameId: "F" } };
      if (method === "DOM.getBoxModel") return { model: { content: [100, 50] } };
      calls.push([params.type, params.x, params.y, session]);
      return {};
    };
    const input = new PageInput(cdp, contents, false);
    input.attached("F", "S");
    input.add({ type: "down", x: 110, y: 60, button: "left" });
    input.add({ type: "move", x: 5, y: 0 });
    input.add({ type: "up", x: 5, y: 0, button: "left" });
    input.add({ type: "move", x: 6, y: 0 });
    input.add({ type: "key", down: true, key: "a", code: "KeyA", text: "a" });
    await settle();
    expect(calls).toEqual([
      ["mouseMoved", -1, -1, undefined],
      ["mousePressed", 10, 10, "S"],
      ["mouseMoved", -95, -50, "S"],
      ["mouseReleased", -95, -50, "S"],
      ["mouseMoved", -1, -1, "S"],
      ["mouseMoved", 6, 0, undefined],
      ["keyDown", undefined, undefined, "S"],
    ]);
  });

  it("refuses what no keyboard or mouse could send", () => {
    for (const bad of [null, {}, { type: "move", x: "1", y: 2 }, { type: "down", x: 1, y: 2, button: "constructor" }, { type: "wheel", x: 1, y: 1, dx: NaN, dy: 0 },
      { type: "key", key: "a", code: 3 }, { type: "edit", command: "openDevTools" }, { type: "text" }]) expect(validInput(bad)).toBeNull();
    expect(validInput({ type: "move", x: 1, y: 2 })).not.toBeNull();
  });

  it("knows keys by what they type, then by where they are", () => {
    expect([keyCode("a", "KeyQ"), keyCode("ф", "KeyA"), keyCode("!", "Digit1"), keyCode("3", "Numpad3"), keyCode("F5", "F5"), keyCode("Enter", "Enter"), keyCode("?", "Unknown")])
      .toEqual([65, 65, 49, 99, 116, 13, 0]);
    expect(["pointer", "hand", "text", "ns-no-resize", "ne-panning"].map(cursorName)).toEqual(["default", "pointer", "text", "ns-resize", "all-scroll"]);
  });
});

describe("NativeSurfaces", () => {
  const sent: Array<{ channel: string; payload: any; done?: () => void }> = [];
  const surfaces = () => new NativeSurfaces((channel, payload, done) => { sent.push({ channel, payload, ...(done ? { done } : {}) }); return true; }, { appDir: "/app", scale: () => 2 });
  const on = (channel: string) => sent.filter((entry) => entry.channel === channel);
  const image = (width: number, height: number, value: number): any => ({
    getSize: () => ({ width, height }), toBitmap: () => Buffer.from(fill(width, height, value)), crop: (part: any) => image(part.width, part.height, value),
  });
  beforeEach(() => {
    fake.windows.length = fake.external.length = sent.length = 0;
    fake.sessions.clear();
  });
  const html = { id: "v", kind: "html" as const, html: "<p>Hi</p>", width: 2, height: 2 };

  it("draws a page with no preload and no reach, in a session of its own", async () => {
    surfaces().open({ id: "b", kind: "browser", url: "example.com", width: 300, height: 200 });
    await settle();
    const { options, webContents } = fake.windows[0];
    expect(options).toMatchObject({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, webviewTag: false, offscreen: { deviceScaleFactor: 2 } } });
    expect(options.webPreferences).not.toHaveProperty("preload");
    expect(webContents.getURL()).toBe("https://example.com");
    const blocked = vi.fn();
    webContents.emit("will-navigate", { preventDefault: blocked }, "file:///etc/passwd");
    expect(blocked).toHaveBeenCalled();
  });

  it("opens only the addresses each kind has", () => {
    const all = surfaces();
    for (const [kind, url] of [["viz", "https://example.com"], ["viz", "klein-viz://document/x"], ["viz", "klein-viz://page/x"], ["document", "klein-viz://v/x"], ["document", "file:///x"], ["video", "file:///x.mp4"], ["video", "klein-viz://v/x"], ["other", "klein-viz://v/x"], ["viz", undefined]]) {
      expect(() => all.open({ id: "x", kind: kind as "viz", ...(url ? { url } : {}), width: 1, height: 1 })).toThrow("can't be shown");
    }
    expect(fake.windows).toHaveLength(0);
  });

  it("gives a page that is its own top frame what the chat's iframe had: scripts, and no origin", async () => {
    surfaces().open(html);
    await settle();
    const own = await fake.viz!({ url: "klein-viz://page/v" });
    expect(own.headers.get("content-security-policy")).toMatch(/^default-src 'none'.*; sandbox allow-scripts$/);
    expect(await own.text()).toContain("<p>Hi</p>");
    expect((await fake.viz!({ url: "klein-viz://v/some" })).headers.get("content-security-policy")).toBe("default-src 'none'; sandbox allow-scripts");
    expect((await fake.viz!({ url: "klein-viz://page/other" })).status).toBe(404);
    const { webContents } = fake.windows[0];
    expect(webContents.opener({ url: "https://example.com" })).toEqual({ action: "deny" });
    const blocked = vi.fn();
    webContents.emit("will-navigate", { preventDefault: blocked }, "https://example.com");
    expect(blocked).toHaveBeenCalled();
  });

  it("plays a video in a page that may load nothing else, and makes that page again", async () => {
    const all = surfaces();
    all.open({ id: "film", kind: "video", url: 'https://example.com/a.mp4?a="1"&b=2', width: 160, height: 90 });
    await settle();
    const page = await fake.viz!({ url: "klein-viz://page/film" });
    expect(page.headers.get("content-security-policy")).toBe("default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; media-src klein-media: https: http:; sandbox allow-scripts");
    expect(await page.text()).toContain('<video src="https://example.com/a.mp4?a=&quot;1&quot;&amp;b=2" controls');
    all.navigate("film", "reload");
    expect((await fake.viz!({ url: "klein-viz://page/film" })).status).toBe(200);
  });

  it("restores video and chart sizes when a chat remounts an already loaded page", async () => {
    const all = surfaces();
    const video = { id: "film", kind: "video" as const, url: "https://example.com/a.mp4", width: 160, height: 90 };
    const chart = { id: "chart", kind: "viz" as const, url: "klein-viz://v/demo", width: 600, height: 160 };
    all.open(video);
    all.open(chart);
    await settle();
    const sizes = [{ type: "size", width: 900, height: 1800 }, { type: "size", height: 304 }];
    sizes.forEach((message, index) => fake.windows[index].webContents.debugger.emit("message", {}, "Runtime.bindingCalled", {
      name: "kleinPost", payload: JSON.stringify({ message, active: false }),
    }));
    all.show(video.id, false);
    all.show(chart.id, false);
    sent.length = 0;
    all.open(video);
    all.open(chart);
    expect(on("klein:surface-message").map(({ payload }) => payload.message)).toEqual(sizes);
    expect(fake.windows).toHaveLength(2);
  });

  it("reads an image for the window, and only from where the chat may show one", async () => {
    const fetch = vi.fn(async (_source: string, _options: object) => new Response(new Uint8Array([1, 2])));
    expect(await readMedia("klein-media://files/x", fetch as never)).toEqual(new Uint8Array([1, 2]));
    expect(fetch.mock.calls[0]).toEqual(["klein-media://files/x", { credentials: "omit", referrerPolicy: "no-referrer" }]);
    await expect(readMedia("file:///etc/passwd", fetch as never)).rejects.toThrow("can't be loaded");
    await expect(readMedia("https://example.com", (async () => new Response(null, { status: 404 })) as never)).rejects.toThrow("can't be loaded");
    await expect(readMedia("https://example.com", (async () => new Response("", { headers: { "content-length": "99999999" } })) as never)).rejects.toThrow("can't be loaded");
  });

  it("sends one frame at a time, then the newest", async () => {
    surfaces().open(html);
    const { webContents } = fake.windows[0];
    webContents.emit("paint", {}, box(0, 0, 4, 4), image(4, 4, 255));
    expect(on("klein:surface-frame")).toHaveLength(0); // White, before the page.
    await settle();
    webContents.emit("paint", {}, box(0, 0, 2, 2), image(4, 4, 1));
    expect(on("klein:surface-frame")).toHaveLength(1);
    expect(on("klein:surface-frame")[0]!.payload).toMatchObject({ id: "v", width: 4, height: 4, dirty: [0, 0, 4, 4] });
    for (const value of [2, 3, 4]) webContents.emit("paint", {}, box(0, 0, 1, 1), image(4, 4, value));
    webContents.emit("paint", {}, box(0, 0, 0, 0), image(4, 4, 255));
    expect(on("klein:surface-frame")).toHaveLength(1);
    on("klein:surface-frame")[0]!.done!();
    expect(on("klein:surface-frame")).toHaveLength(2);
    expect(on("klein:surface-frame")[1]!.payload).toMatchObject({ dirty: [0, 0, 1, 1], pixels: new Uint8Array([4, 4, 4, 4]) });
    on("klein:surface-frame")[1]!.done!();
    expect(on("klein:surface-frame")).toHaveLength(2);
  });

  it("draws a remote screen in a page that takes its frames and nothing else", async () => {
    const all = surfaces();
    all.open({ id: "screen", kind: "screen", width: 160, height: 90 });
    await settle();
    const page = await fake.viz!({ url: "klein-viz://page/screen" });
    expect(page.headers.get("content-security-policy")).toContain("default-src 'none'; script-src 'unsafe-inline'");
    expect(await page.text()).toContain("new VideoDecoder(");
    const { webContents } = fake.windows[0];
    webContents.executeJavaScript.mockClear();
    all.message("screen", { type: "theme" });
    expect(webContents.executeJavaScript).not.toHaveBeenCalled();
    all.message("screen", { type: "frame", seq: 1, keyframe: true, data: "AAAA" });
    expect(webContents.executeJavaScript).toHaveBeenCalledOnce();
    const say = (message: object) => webContents.debugger.emit("message", {}, "Runtime.bindingCalled", { name: "kleinPost", payload: JSON.stringify({ message, active: false }) });
    sent.length = 0;
    for (const type of ["drawn", "followup", "size"]) say({ type });
    expect(on("klein:surface-message").map(({ payload }) => payload.message.type)).toEqual(["drawn", "size"]);
  });

  it("loads a visualization again as a new page, with its html, size and place", async () => {
    const all = surfaces();
    all.open({ ...html, width: 30, height: 20 });
    await settle();
    all.show("v", false);
    expect(all.navigate("v", "reload")).toMatchObject({ id: "v", loading: true });
    await settle();
    expect(fake.windows.map((window) => window.destroyed)).toEqual([true, false]);
    expect(fake.windows[1].webContents.getURL()).toBe("klein-viz://page/v");
    expect(fake.windows[1].webContents.stopPainting).toHaveBeenCalled();
    expect(await (await fake.viz!({ url: "klein-viz://page/v" })).text()).toContain("<p>Hi</p>");
  });

  it("passes on what a visualization says, and keeps a document from acting by itself", async () => {
    const all = surfaces();
    all.open(html);
    all.open({ id: "d", kind: "document", url: "klein-viz://document/L2EuaHRtbA", width: 2, height: 2 });
    await settle();
    const say = (at: number, message: object, active = false) => fake.windows[at].webContents.debugger.emit("message", {}, "Runtime.bindingCalled", { name: "kleinPost", payload: JSON.stringify({ message, active }) });
    for (const at of [0, 1]) {
      say(at, { type: "ready" });
      say(at, { type: "state", state: 1 });
      say(at, { type: "other" });
      say(at, { type: "open", href: `https://example.com/${at}` });
      say(at, { type: "open", href: "file:///x" }, true);
    }
    expect(on("klein:surface-message").map(({ payload }) => [payload.id, payload.message.type])).toEqual([["v", "ready"], ["v", "state"], ["d", "ready"]]);
    expect(fake.external).toEqual(["https://example.com/0"]);
    say(1, { type: "open", href: "https://example.com/clicked" }, true);
    expect(fake.external).toHaveLength(2);
    all.message("v", { type: "init", theme: {}, state: null });
    all.message("v", { type: "ready" });
    const told = fake.windows[0].webContents.executeJavaScript.mock.calls.filter(([code]: [string]) => code.includes("postMessage"));
    expect(told).toEqual([[`window.postMessage({"type":"init","theme":{},"state":null,"kleinViz":1}, "*")`]]);
  });

  it("lets go of the browser pages longest out of sight, and never of one in sight", async () => {
    const all = surfaces();
    const open = (id: string) => all.open({ id, kind: "browser", url: "about:blank", width: 2, height: 2 });
    for (let at = 0; at < 8; at++) open(`t${at}`);
    all.show("t3", false);
    await settle();
    all.show("t1", false);
    expect(on("klein:surface-closed")).toHaveLength(0);
    open("t8");
    expect(on("klein:surface-closed").map(({ payload }) => payload.id)).toEqual(["t3"]);
    await settle();
    expect(fake.windows[3].destroyed).toBe(true);
    // Electron crashes when a page goes with the debugger on.
    expect(fake.windows[3].webContents.debugger.detach).toHaveBeenCalled();
  });

  it("scales with the screen its window is on, points and all", async () => {
    const all = surfaces();
    all.open({ ...html, width: 100, height: 50 });
    await settle();
    all.resize("v", 100, 50, 3);
    expect([fake.windows[0].size, fake.windows[0].webContents.zoom]).toEqual([[150, 75], 1.5]);
    all.input("v", { type: "move", x: 10, y: 20 });
    await settle();
    expect(fake.windows[0].webContents.debugger.commands.at(-1)).toMatchObject(["Input.dispatchMouseEvent", { x: 15, y: 30 }, undefined]);
  });

  it("answers the panel's own channels with the same pages", async () => {
    const all = surfaces();
    const handlers = new Map<string, (...args: any[]) => any>();
    const register = (channel: string, handler: any) => { handlers.set(channel, handler); };
    all.register({ handle: register, on: register } as never);
    expect(handlers.get("panel-browser:open")!({}, { id: "b", url: "https://example.com/" })).toMatchObject({ id: "b", url: "https://example.com/", loading: true });
    handlers.get("panel-browser:place")!({}, { id: "b", bounds: { x: 1, y: 1, width: 320, height: 240 } });
    expect(fake.windows[0].size).toEqual([320, 240]);
    await settle();
    fake.windows[0].webContents.emit("page-title-updated");
    expect(on("klein:panel-browser").at(-1)!.payload).toEqual(on("klein:surface-state").at(-1)!.payload);
    expect(() => handlers.get("surface:navigate")!({}, { id: "b", action: "navigate", url: "javascript:alert(1)" })).toThrow();
    expect(() => handlers.get("surface:navigate")!({}, { id: "b", action: "print" })).toThrow();
    handlers.get("panel-browser:place")!({}, { id: "b", bounds: null });
    expect(fake.windows[0].webContents.stopPainting).toHaveBeenCalled();
  });
});
