// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ComputerCard } from "../src/renderer/computer.js";
import { liveUiShieldHeld } from "../src/renderer/live-ui-shield.js";
import { focusMachines } from "../src/renderer/machine-status.js";
import { RemoteKeys } from "../src/renderer/remote-keys.js";
import RemoteScreen, { cursorStyle } from "../src/renderer/remote-screen.js";
import { PeerScreen, RemoteAccess, ThisScreen } from "../src/renderer/remote-settings.js";
import { avcCodec } from "../src/renderer/remote-video.js";
import type { PromptAnswer } from "../src/shared/ipc.js";
import type { RemoteApi, RemoteClientMessage, RemoteControlOverview, RemoteEvent, RemoteFrame, RemoteHostMessage, ScreenPrompt } from "../src/shared/remote.js";

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { constructor(readonly tell: (entries: unknown[]) => void) {} observe() { this.tell([{ contentRect: { width: 640, height: 400 } }]); } disconnect() {} });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  document.body.dataset["platform"] = "linux";
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const button = (name: string) => {
  const found = [...host.querySelectorAll("button")].find((entry) => entry.textContent!.trim() === name || entry.getAttribute("aria-label") === name);
  if (!found) throw new Error(`no button "${name}" in ${host.textContent}`);
  return found;
};
const click = (name: string) => act(async () => { button(name).click(); });

// ---- keys ----------------------------------------------------------------------

type Press = Partial<KeyboardEvent> & { altGr?: boolean };
const event = (key: string, code: string, extra: Press = {}) => ({
  key, code, repeat: false, isComposing: false, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false,
  getModifierState: (name: string) => name === "AltGraph" && extra.altGr === true, ...extra,
});

function keyboard(options: { mac?: boolean; swap?: boolean } = {}) {
  const sent: RemoteClientMessage[] = [];
  const keys = new RemoteKeys((message) => sent.push(message), { mac: false, swap: false, ...options });
  const log = () => sent.splice(0).map((message) =>
    message.t === "key" ? (message.down ? "+" : "-") + message.code : message.t === "text" ? `"${message.text}"` : message.t);
  return { keys, log };
}

describe("what a key becomes there", () => {
  it("sends characters as the text this keyboard makes of them", () => {
    const { keys, log } = keyboard();
    keys.down(event("Shift", "ShiftLeft", { shiftKey: true }));
    // German Shift-7, and a letter with an accent of its own.
    expect(keys.down(event("/", "Digit7", { shiftKey: true }))).toBe(true);
    keys.up(event("/", "Digit7"));
    keys.up(event("Shift", "ShiftLeft"));
    keys.down(event("ö", "Semicolon"));
    keys.down(event("Q", "KeyQ", { shiftKey: true }));
    expect(log()).toEqual(['"/"', '"ö"', '"Q"']);
    expect(keys.holding).toBe(false);
  });

  it("types what AltGr and a Mac's Option make, and leaves dead keys to the text field", () => {
    const linux = keyboard();
    linux.keys.down(event("AltGraph", "AltRight", { altGr: true }));
    linux.keys.down(event("@", "KeyQ", { altGr: true, ctrlKey: true, altKey: true }));
    expect(linux.log()).toEqual(['"@"']);
    const mac = keyboard({ mac: true });
    mac.keys.down(event("Alt", "AltLeft", { altKey: true }));
    mac.keys.down(event("@", "KeyL", { altKey: true }));
    mac.keys.up(event("Alt", "AltLeft"));
    expect(mac.log()).toEqual(['"@"']);
    expect(mac.keys.down(event("Dead", "KeyU", { altKey: true }))).toBe(false);
    expect(linux.keys.down(event("Process", "KeyA"))).toBe(false);
  });

  it("sends chords by the character on a US keyboard, not by the place of the key", () => {
    const { keys, log } = keyboard();
    keys.down(event("Control", "ControlLeft", { ctrlKey: true }));
    // Z sits on KeyY on a German keyboard.
    keys.down(event("z", "KeyY", { ctrlKey: true }));
    keys.up(event("z", "KeyY"));
    // Shift-7 there is a slash; here its Shift would make a question mark.
    keys.down(event("Shift", "ShiftLeft", { ctrlKey: true, shiftKey: true }));
    keys.down(event("/", "Digit7", { ctrlKey: true, shiftKey: true }));
    keys.up(event("/", "Digit7"));
    keys.up(event("Shift", "ShiftLeft"));
    // A plus without Shift there needs one on a US keyboard.
    keys.down(event("+", "BracketRight", { ctrlKey: true }));
    keys.up(event("+", "BracketRight"));
    // Another script: the key in that place.
    keys.down(event("с", "KeyC", { ctrlKey: true }));
    keys.up(event("с", "KeyC"));
    keys.up(event("Control", "ControlLeft"));
    expect(log()).toEqual([
      "+ControlLeft", "+KeyZ", "-KeyZ", "+Slash", "-Slash", "+ShiftLeft", "+Equal", "-Equal", "-ShiftLeft", "+KeyC", "-KeyC", "-ControlLeft",
    ]);
  });

  it("holds Shift and Alt for keys that act, and repeats nothing itself", () => {
    const { keys, log } = keyboard();
    keys.down(event("Shift", "ShiftLeft", { shiftKey: true }));
    keys.down(event("ArrowLeft", "ArrowLeft", { shiftKey: true }));
    keys.down(event("ArrowLeft", "ArrowLeft", { shiftKey: true, repeat: true }));
    expect(keys.holding).toBe(true);
    keys.up(event("ArrowLeft", "ArrowLeft"));
    keys.up(event("Shift", "ShiftLeft"));
    keys.down(event("Alt", "AltLeft", { altKey: true }));
    keys.down(event("Tab", "Tab", { altKey: true }));
    keys.up(event("Tab", "Tab"));
    keys.up(event("Alt", "AltLeft"));
    expect(log()).toEqual(["+ShiftLeft", "+ArrowLeft", "-ArrowLeft", "-ShiftLeft", "+AltLeft", "+Tab", "-Tab", "-AltLeft"]);
  });

  it("sends Command where a Mac expects it, and Control the other way round", () => {
    const { keys, log } = keyboard({ swap: true });
    keys.down(event("Control", "ControlLeft", { ctrlKey: true }));
    keys.down(event("c", "KeyC", { ctrlKey: true }));
    keys.up(event("c", "KeyC"));
    keys.up(event("Control", "ControlLeft"));
    keys.down(event("Meta", "MetaLeft", { metaKey: true }));
    keys.up(event("Meta", "MetaLeft"));
    expect(log()).toEqual(["+MetaLeft", "+KeyC", "-KeyC", "-MetaLeft", "+ControlLeft", "-ControlLeft"]);
  });

  it("taps each key under Command on a Mac, which never says they went up", () => {
    const { keys, log } = keyboard({ mac: true });
    keys.down(event("Meta", "MetaLeft", { metaKey: true }));
    keys.down(event("z", "KeyZ", { metaKey: true }));
    keys.down(event("z", "KeyZ", { metaKey: true, repeat: true }));
    keys.up(event("Meta", "MetaLeft"));
    expect(log()).toEqual(["+MetaLeft", "+KeyZ", "-KeyZ", "+KeyZ", "-KeyZ", "-MetaLeft"]);
    expect(keys.holding).toBe(false);
  });

  it("lets go of a modifier before typing, and of one released elsewhere", () => {
    const { keys, log } = keyboard();
    keys.down(event("Control", "ControlLeft", { ctrlKey: true }));
    keys.down(event("€", "KeyE", { ctrlKey: true, altKey: true, altGr: true }));
    keys.down(event("Enter", "Enter"));
    expect(log()).toEqual(["+ControlLeft", "-ControlLeft", '"€"', "+Enter"]);
  });

  it("knows of a modifier that went down before the picture had the keyboard", () => {
    const { keys, log } = keyboard();
    keys.down(event("c", "KeyC", { ctrlKey: true }));
    keys.up(event("c", "KeyC"));
    // Which of the two it was shows only now.
    keys.up(event("Control", "ControlRight"));
    expect(log()).toEqual(["+ControlLeft", "+KeyC", "-KeyC", "-ControlLeft"]);
    keys.beforeClick(event("", "", { shiftKey: true }));
    keys.up(event("Shift", "ShiftLeft"));
    expect(log()).toEqual(["+ShiftLeft", "-ShiftLeft"]);
    keys.down(event("Enter", "Enter", { altGr: true, ctrlKey: true, altKey: true }));
    expect(log()).toEqual(["+Enter"]);
    const swapped = keyboard({ swap: true });
    swapped.keys.down(event("v", "KeyV", { ctrlKey: true }));
    expect(swapped.log()).toEqual(["+MetaLeft", "+KeyV"]);
  });

  it("passes a lone modifier on, and one held for a click", () => {
    const { keys, log } = keyboard();
    keys.down(event("Alt", "AltLeft", { altKey: true }));
    keys.up(event("Alt", "AltLeft"));
    keys.down(event("Shift", "ShiftRight", { shiftKey: true }));
    keys.beforeClick(event("Shift", "ShiftRight", { shiftKey: true }));
    keys.up(event("Shift", "ShiftRight"));
    expect(log()).toEqual(["+AltLeft", "-AltLeft", "+ShiftRight", "-ShiftRight"]);
  });
});

// ---- the viewer ------------------------------------------------------------------

const DISPLAYS = [{ id: "one", name: "Studio Display", width: 1280, height: 800, scale: 2, primary: true }, { id: "two", name: "TV", width: 1280, height: 800, scale: 1, primary: false }];
const hello = (extra: Partial<Extract<RemoteHostMessage, { t: "hello" }>> = {}): RemoteHostMessage =>
  ({ t: "hello", session: "s", platform: "linux", displays: DISPLAYS, display: "one", locked: false, viewOnly: false, cursor: true, ...extra });

/** A VideoDecoder that hands each chunk straight back as a picture. */
class FakeDecoder {
  static made: FakeDecoder[] = [];
  state = "unconfigured";
  config: unknown;
  constructor(readonly on: { output: (frame: unknown) => void; error: (error: Error) => void }) { FakeDecoder.made.push(this); }
  configure(config: unknown) { this.config = config; this.state = "configured"; }
  decode(chunk: { timestamp: number }) { this.on.output({ timestamp: chunk.timestamp, displayWidth: 1280, displayHeight: 800, close() {} }); }
  close() { this.state = "closed"; }
}

function api() {
  const sent: RemoteClientMessage[] = [];
  const events = new Set<(event: RemoteEvent) => void>();
  const frames = new Set<(frame: RemoteFrame) => void>();
  const opens: string[] = [];
  const remote = {
    open: vi.fn(async ({ viewer }) => { opens.push(viewer); }), close: vi.fn(), stop: vi.fn(async () => {}),
    send: (_viewer, message) => { sent.push(message); },
    onEvent: (listener) => { events.add(listener); return () => events.delete(listener); },
    onFrame: (listener) => { frames.add(listener); return () => frames.delete(listener); },
  } as Partial<RemoteApi> as RemoteApi;
  const klein = { remote, captureComputerKeys: vi.fn(), respondComputer: vi.fn(async () => {}) };
  vi.stubGlobal("klein", klein);
  return {
    ...klein, sent, opens,
    tell: (message: RemoteHostMessage) => act(async () => { for (const listener of events) listener({ type: "message", viewer: opens.at(-1)!, message }); }),
    show: (frame: Partial<RemoteFrame>) => act(async () => {
      for (const listener of frames) listener({ viewer: opens.at(-1)!, seq: 1, keyframe: true, data: new Uint8Array([0, 0, 0, 1, 0x67, 0x64, 0, 0x2a, 1]), ...frame });
    }),
    take: () => sent.splice(0),
  };
}

const view = async (props: Partial<Parameters<typeof RemoteScreen>[0]> = {}) => {
  await act(async () => root.render(<RemoteScreen computer="studio" label="Studio" visible close={() => {}} {...props} />));
};
const canvas = () => host.querySelector("canvas")!;
const catcher = () => host.querySelector("textarea")!;

describe("the viewer", () => {
  beforeEach(() => {
    FakeDecoder.made = [];
    vi.stubGlobal("VideoDecoder", FakeDecoder);
    vi.stubGlobal("EncodedVideoChunk", class { timestamp: number; constructor(init: { timestamp: number }) { this.timestamp = init.timestamp; } });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: vi.fn() } as never);
    vi.spyOn(HTMLCanvasElement.prototype, "getBoundingClientRect").mockReturnValue({ left: 100, top: 50, width: 640, height: 400 } as DOMRect);
    HTMLElement.prototype.setPointerCapture ??= () => {};
  });

  it("draws, then acknowledges, and asks again from a keyframe when it loses its place", async () => {
    const klein = api();
    await view();
    await klein.tell(hello());
    expect(klein.take()).toEqual([{ t: "view", width: 640, height: 400 }]);
    await klein.show({ seq: 1, keyframe: false });
    expect(FakeDecoder.made).toHaveLength(0);
    // Of no use, but the other end mustn't wait for it.
    expect(klein.take()).toEqual([{ t: "ack", seq: 1 }]);
    await klein.show({ seq: 2 });
    expect(FakeDecoder.made[0]!.config).toEqual({ codec: "avc1.64002a", optimizeForLatency: true });
    expect(klein.take()).toEqual([{ t: "ack", seq: 2 }]);
    expect([canvas().width, canvas().height]).toEqual([1280, 800]);
    act(() => FakeDecoder.made[0]!.on.error(new Error("bad data")));
    expect(klein.take()).toEqual([{ t: "refresh" }]);
    await klein.show({ seq: 3, keyframe: false });
    expect(klein.take()).toEqual([{ t: "ack", seq: 3 }]);
    await klein.show({ seq: 4 });
    expect(FakeDecoder.made).toHaveLength(2);
  });

  it("points and clicks where the pointer is, and lets go when the window loses focus", async () => {
    const klein = api();
    await view();
    await klein.tell(hello());
    klein.take();
    const mouse = (type: string, init: MouseEventInit) => act(() => { canvas().dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...init })); });
    mouse("mousemove", { clientX: 420, clientY: 150 });
    mouse("mousedown", { clientX: 420, clientY: 150, detail: 2 });
    expect(klein.take()).toEqual([
      { t: "move", x: 0.5, y: 0.25 }, { t: "button", button: "left", down: true, x: 0.5, y: 0.25, clicks: 2 },
    ]);
    act(() => { window.dispatchEvent(new Event("blur")); });
    expect(klein.take()).toEqual([{ t: "release" }]);
    // Already let go of: the late mouseup says nothing.
    mouse("mouseup", { clientX: 420, clientY: 150 });
    expect(klein.take()).toEqual([]);
    act(() => { canvas().dispatchEvent(new WheelEvent("wheel", { deltaY: 3, deltaMode: 1, bubbles: true, cancelable: true })); });
    expect(klein.take()).toEqual([{ t: "scroll", dx: 0, dy: 48 }]);
  });

  it("types through the text field, with Shift Escape as the way out", async () => {
    const klein = api();
    await view();
    await klein.tell(hello());
    expect(document.activeElement).toBe(catcher());
    expect(klein.captureComputerKeys).toHaveBeenLastCalledWith(true);
    klein.take();
    const press = (key: string, init: KeyboardEventInit = {}) => {
      const pressed = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
      act(() => { catcher().dispatchEvent(pressed); });
      return pressed;
    };
    expect(press("a", { code: "KeyA" }).defaultPrevented).toBe(true);
    press("Enter", { code: "Enter" });
    expect(klein.take()).toEqual([{ t: "text", id: 1, text: "a" }, { t: "key", code: "Enter", down: true }]);
    // An input method's result comes through the field, which doesn't keep it.
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(catcher(), "日本");
      catcher().dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(klein.take()).toEqual([{ t: "text", id: 2, text: "日本" }]);
    expect(catcher().value).toBe("");
    press("Escape", { code: "Escape", shiftKey: true });
    expect(document.activeElement).toBe(button("Expand screen"));
    expect(klein.take()).toEqual([{ t: "release" }]);
    expect(klein.captureComputerKeys).toHaveBeenLastCalledWith(false);
  });

  it("keeps saying it is there while something is held", async () => {
    vi.useFakeTimers();
    const klein = api();
    await view();
    await klein.tell(hello());
    act(() => { vi.advanceTimersByTime(1000); });
    expect(klein.take().filter(({ t }) => t === "ping")).toEqual([]);
    act(() => { catcher().dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", code: "ArrowDown", bubbles: true })); });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(klein.take().filter(({ t }) => t === "ping")).toHaveLength(4);
  });

  it("types a password without keeping it", async () => {
    const klein = api();
    await view();
    await klein.tell(hello());
    await click("Password");
    klein.take();
    const field = host.querySelector<HTMLInputElement>('input[type="password"]')!;
    field.value = "hunter2";
    await act(async () => { field.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    const [message] = klein.take();
    expect(message).toEqual({ t: "text", id: expect.any(Number), text: "hunter2", secret: true, enter: true });
    expect(field.value).toBe("");
    expect(host.innerHTML).not.toContain("hunter2");
    await klein.tell({ t: "typed", id: (message as { id: number }).id, ok: true });
    expect(host.querySelector('input[type="password"]')).toBeNull();
    expect(document.activeElement).toBe(catcher());
  });

  it("unlocks a locked computer, and says when the password was wrong", async () => {
    const klein = api();
    await view();
    await klein.tell(hello({ locked: true }));
    expect(host.textContent).toContain("Studio is locked.");
    const field = host.querySelector<HTMLInputElement>('input[type="password"]')!;
    klein.take();
    field.value = "wrong";
    await act(async () => { field.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    const [message] = klein.take() as [Extract<RemoteClientMessage, { t: "unlock" }>];
    expect(message).toEqual({ t: "unlock", id: expect.any(Number), password: "wrong" });
    await klein.tell({ t: "unlocked", id: message.id, ok: false });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("didn’t unlock");
    await klein.tell({ t: "state", locked: false });
    expect(host.querySelector('input[type="password"]')).toBeNull();
  });

  it("only watches when that is all it may do", async () => {
    const klein = api();
    await view();
    await klein.tell(hello({ viewOnly: true }));
    klein.take();
    act(() => { canvas().dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: 200, clientY: 100 })); });
    expect(klein.take()).toEqual([]);
    expect(catcher().disabled).toBe(true);
    expect(() => button("Password")).toThrow();
    expect(host.textContent).toContain("View only");
  });

  it("comes back by itself after a drop, but not after a Stop", async () => {
    vi.useFakeTimers();
    const klein = api();
    await view();
    await klein.tell(hello());
    await klein.tell({ t: "end", reason: "failed" });
    expect(host.textContent).toContain("Reconnecting");
    await act(async () => { vi.advanceTimersByTime(600); });
    expect(klein.opens).toHaveLength(2);
    await klein.tell(hello());
    await klein.tell({ t: "end", reason: "stopped" });
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(klein.opens).toHaveLength(2);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Someone stopped it");
    await click("Open again");
    expect(klein.opens).toHaveLength(3);
  });

  it("gives up on a computer that fails each time, and says why all along", async () => {
    vi.useFakeTimers();
    const klein = api();
    const why = "This computer has no working video encoder.";
    await view();
    const round = async (lastsMs = 0) => {
      await klein.tell(hello());
      await klein.show({});
      act(() => { vi.advanceTimersByTime(lastsMs); });
      await klein.tell({ t: "end", reason: "failed", message: why });
    };
    for (let i = 0; i < 5; i++) {
      await round();
      expect(host.querySelector(".mc-overlay")?.textContent).toBe(`Reconnecting… ${why}`);
      await act(async () => { vi.advanceTimersByTime(8_000); });
    }
    // One that worked for a while starts the count anew.
    await round(10_000);
    for (let i = 0; i < 20; i++) {
      await act(async () => { vi.advanceTimersByTime(8_000); });
      if (host.querySelector('[role="alert"]')) break;
      await round();
    }
    expect(klein.opens).toHaveLength(6 + 8);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(why);
  });

  it("stops the video while hidden, and closes with the page", async () => {
    const klein = api();
    await view();
    await klein.tell(hello());
    klein.take();
    await view({ visible: false });
    expect(klein.take()).toContainEqual({ t: "pause" });
    await view();
    expect(klein.take()).toContainEqual({ t: "resume" });
    await act(async () => root.render(<div />));
    expect(klein.remote.close).toHaveBeenCalledWith(klein.opens[0]);
  });

  it("answers the step it was opened for", async () => {
    const klein = api();
    const close = vi.fn();
    await view({ handoff: { id: "h1", reason: "Type the sudo password" }, close });
    expect(klein.remote.open).toHaveBeenCalledWith(expect.objectContaining({ computer: "studio", handoff: "h1" }));
    expect(host.textContent).toContain("Your turn: Type the sudo password");
    await click("Done");
    expect(klein.respondComputer).toHaveBeenCalledWith("h1", "done");
    expect(close).toHaveBeenCalled();
  });

  it("offers Control as Command for a Mac, and picks displays", async () => {
    const klein = api();
    await view();
    await klein.tell(hello({ platform: "macos" }));
    expect(host.textContent).toContain("Ctrl is ⌘ there");
    klein.take();
    act(() => { catcher().dispatchEvent(new KeyboardEvent("keydown", { key: "Control", code: "ControlLeft", ctrlKey: true, bubbles: true })); });
    expect(klein.take()).toEqual([{ t: "key", code: "MetaLeft", down: true }]);
    expect(host.querySelector('[aria-label="Display"]')?.textContent).toContain("Studio Display");
  });
});

it("reads the codec from a keyframe, and a pointer's size from its picture", () => {
  expect(avcCodec(new Uint8Array([0, 0, 0, 1, 9, 0x10, 0, 0, 1, 0x67, 0x42, 0xc0, 0x1f, 0]))).toBe("avc1.42c01f");
  expect(avcCodec(new Uint8Array([0, 0, 1, 0x41, 1, 2, 3, 4]))).toBeUndefined();
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 48, 0, 0, 0, 48]), Buffer.alloc(20)]).toString("base64");
  expect(cursorStyle({ t: "cursor-image", id: "a", png, width: 24, height: 24, hotX: 4, hotY: 3 })).toMatch(/2x\) 4 3, default$/);
});

// ---- cards, rows and the notice ------------------------------------------------------

describe("the handed-off step's card", () => {
  const prompt: ScreenPrompt = { id: "h1", chatId: "c", kind: "screen", reason: "Type the sudo password", computer: "studio", computerName: "Studio" };
  const card = (extra: Partial<ScreenPrompt> = {}, answer?: PromptAnswer | "closed") => {
    const onAnswer = vi.fn();
    act(() => root.render(
      <ComputerCard onAnswer={onAnswer} item={{ kind: "permission", id: 1 as never, request: { id: "h1", kind: "other", title: "Your turn on Studio: Type the sudo password" }, computer: { ...prompt, ...extra }, ...(answer ? { answer } : {}) } as never} />,
    ));
    return onAnswer;
  };

  it("says what and where, opens a paired computer's screen, and takes an answer", async () => {
    const onAnswer = card();
    expect(host.textContent).toContain("Your turn on Studio: Type the sudo password");
    expect(host.textContent).toContain("never sees what you type");
    const opened = vi.fn();
    window.addEventListener("klein:machines-open", (raised) => opened((raised as CustomEvent).detail), { once: true });
    await click("Open screen");
    expect(opened).toHaveBeenCalledWith({ section: "Screen", id: "studio", handoff: { id: "h1", reason: "Type the sudo password" } });
    await click("Done");
    await click("I can't");
    expect(onAnswer.mock.calls).toEqual([["h1", "done"], ["h1", "deny"]]);
  });

  it("has no screen to open for this computer, and nothing to press once answered", () => {
    card({ computer: "self" });
    expect(() => button("Open screen")).toThrow();
    card({}, "done");
    expect(host.querySelectorAll("button")).toHaveLength(0);
    expect(host.textContent).toContain("Handed back");
  });
});

describe("this computer's setting", () => {
  const overview = (extra: Partial<RemoteControlOverview> = {}): RemoteControlOverview => ({
    enabled: false, remoteAccess: true, log: [], screen: { id: "self", name: "Mac mini", platform: "linux", available: true }, ...extra,
  });
  const show = async (first: RemoteControlOverview, mac?: { helper: boolean; accessibility: boolean; screenRecording: boolean }) => {
    const remote = {
      overview: vi.fn(async () => first), setEnabled: vi.fn(async (enabled: boolean) => ({ ...first, enabled })),
      requestPermissions: vi.fn(async () => first), onEvent: () => () => {},
    };
    vi.stubGlobal("klein", { remote, computerOverview: async () => ({ support: { macos: mac } }) });
    const onConnections = vi.fn();
    await act(async () => root.render(<ThisScreen onConnections={onConnections} />));
    return { remote, onConnections };
  };

  it("is off, and turns on with one switch and a yes", async () => {
    const { remote } = await show(overview());
    const toggle = host.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(host.textContent).toContain("Let me control this computer from my devices");
    await act(async () => toggle.click());
    expect(host.ownerDocument.querySelector('[role="alertdialog"]')?.textContent).toContain("Let your devices control this computer?");
    // An agent's CSS may have stretched the switch, but doesn't reach the question.
    expect(liveUiShieldHeld()).toBe(true);
    await click("Cancel");
    expect(remote.setEnabled).not.toHaveBeenCalled();
    expect(liveUiShieldHeld()).toBe(false);
    await act(async () => toggle.click());
    await click("Turn on");
    expect(remote.setEnabled).toHaveBeenCalledWith(true);
    expect(host.querySelector('[role="switch"]')!.getAttribute("aria-checked")).toBe("true");
  });

  it("shows a Mac's two permissions and asks for the missing one", async () => {
    const { remote } = await show(
      overview({ screen: { id: "self", name: "Mac", platform: "macos", available: false, unavailable: "permission" } }),
      { helper: true, accessibility: true, screenRecording: false },
    );
    expect(host.textContent).toMatch(/Screen Recording[\s\S]*Allow…[\s\S]*Accessibility[\s\S]*Granted/);
    await click("Allow…");
    expect(remote.requestPermissions).toHaveBeenCalled();
  });

  it("leads to Remote Access when nothing could reach it, and says why it can't work", async () => {
    const { onConnections } = await show(overview({ enabled: true, remoteAccess: false }));
    await click("Set up…");
    expect(onConnections).toHaveBeenCalled();
    act(() => root.unmount());
    root = createRoot(host);
    await show(overview({ screen: { id: "self", name: "PC", available: false, unavailable: "unsupported", message: "GNOME isn’t supported yet." } }));
    expect(host.querySelector('[role="switch"]')).toBeNull();
    expect(host.textContent).toContain("GNOME isn’t supported yet.");
  });

  it("lists who was here, and never what they did", async () => {
    await show(overview({ log: [{ at: Date.UTC(2026, 11, 1), endedAt: Date.UTC(2026, 11, 1, 0, 4), device: "iPhone", address: "100.64.0.7", screen: "Mac mini" }] }));
    expect(host.textContent).toContain("iPhone controlled Mac mini");
    expect(host.textContent).toContain("4 min");
  });
});

it("opens a paired computer's screen only on a click", async () => {
  const open = vi.fn();
  vi.stubGlobal("klein", { remote: { computers: async () => [{ id: "studio", name: "Studio", available: true, locked: true }] } });
  await act(async () => root.render(<PeerScreen id="studio" label="Studio" online open={open} />));
  expect(open).not.toHaveBeenCalled();
  expect(host.textContent).toContain("unlock it from here");
  await click("Open screen");
  expect(open).toHaveBeenCalledOnce();
  await act(async () => root.render(<PeerScreen key="other" id="other" label="Old PC" online open={open} />));
  expect(host.textContent).toContain("Old PC doesn’t offer its screen");
});

it("names everyone who has a screen open, each with a Stop", async () => {
  const stop = vi.fn(async () => {});
  vi.stubGlobal("klein", { remote: { stop } });
  act(() => root.render(<RemoteAccess state={{ enabled: true, controllers: [
    { id: "1", device: "Ada’s iPhone", viewOnly: false, since: 1 }, { id: "2", device: "iPad", through: "Studio", viewOnly: true, since: 1 },
  ] }} />));
  expect([...host.querySelectorAll("[role=status]")].map((line) => line.textContent)).toEqual([
    "Ada’s iPhone is controlling this computer", "iPad is watching Studio",
  ]);
  // Custom CSS can't hide it.
  expect(liveUiShieldHeld()).toBe(true);
  await act(async () => host.querySelectorAll("button")[1]!.click());
  expect(stop).toHaveBeenCalledWith("2");
  act(() => root.render(<RemoteAccess state={{ enabled: true, controllers: [] }} />));
  expect(host.innerHTML).toBe("");
  expect(liveUiShieldHeld()).toBe(false);
});

it("takes the notification to the switch", () => {
  const opened = vi.fn();
  window.addEventListener("klein:machines-open", (raised) => opened((raised as CustomEvent).detail), { once: true });
  focusMachines("machines:screen");
  expect(opened).toHaveBeenCalledWith({ section: "Screen", id: "local" });
});
