// @vitest-environment jsdom
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  EMPTY_LIVE_UI_STATE,
  UI_MAX_COMMAND_CHARS,
  uiContentHash,
  validateAction,
  validateSurface,
  type LiveUiState,
  type UiAction,
  type UiSurface,
} from "../src/shared/live-ui.js";
import { frameAllows, frameConfirmation, guardFrameAction, LiveUiFrame } from "../src/renderer/live-ui-frame.js";
import { uiDocument } from "../src/main/ui-frame.js";
import { PetSection } from "../src/renderer/pet-settings.js";
import { DEFAULT_PET_SETTINGS } from "../src/shared/pets.js";
import { changedFields, createSettingsFlusher, mergeSettingsPatch, patchDelta, type SettingsPatch } from "../src/renderer/settings-patch.js";
import { askingUser } from "../src/renderer/attention.js";
import { ConfirmDialog } from "../src/renderer/menu.js";
import {
  bumpLiveUiEpoch,
  getLiveUiEpoch,
  liveUiShieldHeld,
  useLiveUiShield,
  useLiveUiShieldCount,
} from "../src/renderer/live-ui-shield.js";
import { runFolder, SidePanel, type RunSeed } from "../src/renderer/side-panel.js";
import { EMPTY_PANEL } from "../src/renderer/panel-surfaces.js";
import { ModeMenu } from "../src/renderer/ui/mode-menu.js";
import { Select } from "../src/renderer/select.js";
import type { Tab } from "../src/renderer/state.js";
import type { Settings } from "../src/shared/ipc.js";
import { DEFAULT_SETTINGS } from "../src/shared/ipc.js";
import {
  buttonActive,
  LIVE_UI_STYLE_ID,
  LiveUiBanners,
  LiveUiButtons,
  LiveUiModal,
  LiveUiPausedChip,
  liveUiPaletteActions,
  LiveUiWidgets,
  runSteps,
  shieldLiveUi,
  staleLiveUi,
  useLiveUiStyle,
} from "../src/renderer/live-ui.js";
import { choicesFor, LiveUiEditorDialog, LiveUiSection, settledAction } from "../src/renderer/live-ui-settings.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has no matchMedia; the frame controller watches the colour scheme with it.
window.matchMedia ??= ((query: string) =>
  ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined }) as unknown as MediaQueryList);

const at = 1_000;
const base = { enabled: true, order: 0, createdAt: at, updatedAt: at };

const style: UiSurface = { ...base, id: "wide", kind: "style", name: "Wide", tokens: { "--column": "920px" } };
const modal: UiSurface = {
  ...base,
  id: "ask",
  kind: "modal",
  name: "Ask",
  title: "Ask about a topic",
  content: {
    kind: "structured",
    body: "Pick a topic.",
    fields: [{ id: "topic", label: "Topic", type: "text", defaultValue: "CSS" }],
    buttons: [{ id: "go", label: "Ask", variant: "primary", action: { type: "send-prompt", prompt: "Explain {{topic}}" } }],
  },
};
const toolbarButton: UiSurface = {
  ...base,
  id: "wide-btn",
  kind: "button",
  name: "Wide toggle",
  slot: "toolbar",
  label: "Wide",
  icon: "layout",
  activeWhenStyleId: "wide",
  action: { type: "toggle-style", styleId: "wide" },
};
const modalButton: UiSurface = {
  ...base,
  id: "ask-btn",
  kind: "button",
  name: "Ask button",
  slot: "toolbar",
  label: "Ask",
  icon: "🔥",
  activeWhenSurfaceId: "ask",
  order: 1,
  action: { type: "open-modal", modalId: "ask" },
};
const banner: UiSurface = {
  ...base,
  id: "note",
  kind: "banner",
  name: "Note",
  slot: "top",
  tone: "warning",
  text: "Deploy freeze",
  subtext: "until Friday",
  dismissible: true,
};
const widget: UiSurface = {
  ...base,
  id: "stats",
  kind: "widget",
  name: "Stats",
  title: "Today",
  slot: "sidebar-top",
  content: {
    kind: "structured",
    stats: [{ label: "Chats", value: "4", tone: "good" }],
    items: [{ id: "a", label: "Open review", action: { type: "klein-command", command: "review" } }],
  },
};
const command: UiSurface = { ...base, id: "cmd", kind: "command", name: "Cmd", label: "Say hi", action: { type: "notify", message: "hi" } };

function stateWith(surfaces: UiSurface[], patch: Partial<LiveUiState> = {}): LiveUiState {
  return { ...EMPTY_LIVE_UI_STATE, surfaces, ...patch };
}

let container: HTMLDivElement;
let root: Root;
const ui = {
  toggle: vi.fn(async () => EMPTY_LIVE_UI_STATE),
  closeModal: vi.fn(async () => EMPTY_LIVE_UI_STATE),
  setSuspended: vi.fn(async () => EMPTY_LIVE_UI_STATE),
  applyBundle: vi.fn(async () => EMPTY_LIVE_UI_STATE),
  surfaceState: vi.fn(async (): Promise<unknown> => ({ saved: true })),
  setSurfaceState: vi.fn(async () => undefined),
};

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  (window as unknown as { klein: unknown }).klein = { ui };
  for (const fn of Object.values(ui)) fn.mockClear();
});

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
  container.remove();
  delete (window as unknown as { klein?: unknown }).klein;
});

describe("guardFrameAction", () => {
  it("drops invalid actions", () => {
    expect(guardFrameAction({ type: "nope" })).toBeNull();
    expect(guardFrameAction({ type: "open-url", url: "javascript:alert(1)" })).toBeNull();
  });

  it("never lets a frame send a prompt, whatever it claims, inside sequences too", () => {
    expect(guardFrameAction({ type: "send-prompt", prompt: "hi", submit: true })).toEqual({ type: "send-prompt", prompt: "hi" });
    expect(
      guardFrameAction({
        type: "sequence",
        actions: [
          { type: "run-command", command: "ls" },
          { type: "send-prompt", prompt: "go", submit: true },
        ],
      }),
    ).toEqual({ type: "sequence", actions: [{ type: "run-command", command: "ls" }, { type: "send-prompt", prompt: "go" }] });
  });
});

describe("frameConfirmation", () => {
  const origin = { surfaceId: "pad", title: "Pad", fromFrame: true };

  it("asks, in an OS dialog, before a frame's command or link, showing it whole", () => {
    expect(frameConfirmation({ type: "run-command", command: "rm -rf build" }, origin, "klein")).toEqual({
      title: "Run this command?",
      message: "“Pad” wants to run a command.",
      detail: "Directory: klein\n\nrm -rf build",
      confirmLabel: "Run",
    });
    expect(frameConfirmation({ type: "open-url", url: "https://example.com/a?b=c" }, origin, "klein")).toEqual({
      title: "Open external link?",
      message: "“Pad” wants to open a link in your browser.",
      detail: "https://example.com/a?b=c",
      confirmLabel: "Open",
    });
  });

  it("asks nothing of Klein's own chrome, or for harmless steps", () => {
    expect(frameConfirmation({ type: "run-command", command: "ls" }, undefined, "klein")).toBeNull();
    expect(frameConfirmation({ type: "notify", message: "hi" }, origin, "klein")).toBeNull();
  });
});

/** Ports handed to frames in tests, closed after each so none keeps the run alive. */
const openPorts: MessagePort[] = [];
afterEach(() => {
  for (const port of openPorts.splice(0)) port.close();
});

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });

/** Posts as the frame's document would, on the window (only the handshake is heard there). */
function fromWindow(frame: HTMLIFrameElement, data: object, origin = "null") {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data: { kleinUi: 1, ...data }, origin, source: frame.contentWindow }));
  });
}

/** Greets the host as a freshly loaded frame does: ready on the window, then everything over the port it's handed. */
async function handshake(frame: HTMLIFrameElement) {
  const posted = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => undefined);
  const heard: Record<string, unknown>[] = [];
  fromWindow(frame, { type: "ready" });
  // The port goes over at once, with ready: before the saved state is even read.
  const attach = posted.mock.calls.find(([message]) => (message as { type: string }).type === "attach");
  const port = ((attach as unknown[] | undefined)?.[2] as MessagePort[] | undefined)?.[0];
  if (port !== undefined) {
    openPorts.push(port);
    port.onmessage = (event) => heard.push(event.data as Record<string, unknown>);
  }
  await settle();
  const inits = () => heard.filter((message) => message["type"] === "init");
  const attaches = () => posted.mock.calls.filter(([message]) => (message as { type: string }).type === "attach");
  const send = async (data: object) => {
    port?.postMessage({ kleinUi: 1, ...data });
    await settle();
  };
  return { init: inits()[0], port, posted, heard, inits, attaches, send };
}

describe("frameAllows", () => {
  const origin = { surfaceId: "pad", title: "Pad", fromFrame: true };
  const run = { type: "run-command", command: "make" } as const;

  it("lets Klein's own chrome and harmless frame steps through without asking", async () => {
    const confirm = vi.fn(async () => false);
    expect(await frameAllows(run, undefined, "klein", confirm)).toBe(true);
    expect(await frameAllows({ type: "notify", message: "hi" }, origin, "klein", confirm)).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("runs a frame's privileged step only on the OS dialog's yes", async () => {
    const yes = vi.fn(async () => true);
    expect(await frameAllows(run, origin, "klein", yes)).toBe(true);
    expect(yes).toHaveBeenCalledWith(expect.objectContaining({ title: "Run this command?", detail: "Directory: klein\n\nmake" }));
    expect(await frameAllows(run, origin, "klein", async () => false)).toBe(false);
    expect(await frameAllows(run, origin, "klein", async () => Promise.reject(new Error("no window")))).toBe(false);
    expect(await frameAllows({ type: "open-url", url: "https://example.com/" }, origin, "klein", undefined)).toBe(false);
  });
});

describe("native custom controls", () => {
  it("ask natively before a custom button's command or link too, not only a frame's", async () => {
    const button = { surfaceId: "deploy-btn", title: "Deploy" };
    const confirm = vi.fn(async () => false);
    expect(await frameAllows({ type: "run-command", command: "./deploy.sh" }, button, "klein", confirm)).toBe(false);
    expect(await frameAllows({ type: "open-url", url: "https://example.com/" }, button, "klein", confirm)).toBe(false);
    expect(confirm).toHaveBeenCalledWith({
      title: "Run this command?",
      message: "“Deploy” wants to run a command.",
      detail: "Directory: klein\n\n./deploy.sh",
      confirmLabel: "Run",
    });
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it("pass where they came from with every click", () => {
    const onAction = vi.fn();
    const runButton: UiSurface = { ...toolbarButton, id: "deploy-btn", name: "Deploy", action: { type: "run-command", command: "./deploy.sh" } } as UiSurface;
    act(() => root.render(<LiveUiButtons slot="toolbar" state={stateWith([runButton])} onAction={onAction} />));
    act(() => container.querySelector("button")!.click());
    expect(onAction).toHaveBeenCalledWith({ type: "run-command", command: "./deploy.sh" }, { surfaceId: "deploy-btn", title: "Deploy" });
  });
});

describe("settings patches", () => {
  it("merge nested settings field by field", () => {
    const next = mergeSettingsPatch(DEFAULT_SETTINGS, { backdrop: { strength: 0.5 }, theme: "dark" });
    expect(next.backdrop).toEqual({ ...DEFAULT_SETTINGS.backdrop, strength: 0.5 });
    expect(next.theme).toBe("dark");
    const pending = mergeSettingsPatch<SettingsPatch>({ backdrop: { strength: 0.5 } }, { backdrop: { dim: 0.2 } });
    expect(pending).toEqual({ backdrop: { strength: 0.5, dim: 0.2 } });
    expect(mergeSettingsPatch<SettingsPatch>({}, { computer: { watchWorkspace: 9 } })).toEqual({
      computer: { watchWorkspace: 9 },
    });
  });

  it("send only the backdrop fields that moved", () => {
    const before = DEFAULT_SETTINGS.backdrop;
    expect(changedFields(before, { ...before, strength: 0.9 })).toEqual({ strength: 0.9 });
    expect(changedFields(before, { ...before })).toEqual({});
  });

  it("go out one save at a time, never sending a field twice, and come back on failure", async () => {
    const saves: { patch: SettingsPatch; settle: (ok: boolean) => void }[] = [];
    const onSaved = vi.fn();
    const flusher = createSettingsFlusher({
      send: (patch) =>
        new Promise<Settings>((resolve, reject) =>
          saves.push({ patch, settle: (ok) => (ok ? resolve(mergeSettingsPatch(DEFAULT_SETTINGS, patch)) : reject(new Error("disk"))) }),
        ),
      onSaved,
    });
    flusher.queue({ backdrop: { strength: 0.5 } });
    const first = flusher.flush();
    // Changed while the first save is out; the backdrop timer and the settings timer both flush.
    flusher.queue({ backdrop: { dim: 0.3 } });
    const second = flusher.flush();
    const third = flusher.flush();
    expect(saves.map((save) => save.patch)).toEqual([{ backdrop: { strength: 0.5 } }]);
    // Main's settings don't show either yet: an agent's broadcast now must not drop them.
    expect(flusher.unsaved()).toEqual({ backdrop: { strength: 0.5, dim: 0.3 } });
    saves[0]!.settle(true);
    await first;
    await Promise.resolve();
    await Promise.resolve();
    // strength went out once; only dim follows.
    expect(saves.map((save) => save.patch)).toEqual([{ backdrop: { strength: 0.5 } }, { backdrop: { dim: 0.3 } }]);
    // That save fails: its change goes back in the queue, under anything newer.
    flusher.queue({ pet: { size: "large" } });
    saves[1]!.settle(false);
    await expect(second).rejects.toThrow("disk");
    await Promise.resolve();
    await Promise.resolve();
    // The flush still waiting in line sends it again, with the newer change, once.
    expect(saves.map((save) => save.patch)).toEqual([
      { backdrop: { strength: 0.5 } },
      { backdrop: { dim: 0.3 } },
      { backdrop: { dim: 0.3 }, pet: { size: "large" } },
    ]);
    saves[2]!.settle(true);
    await third;
    expect(flusher.unsaved()).toEqual({});
    expect(onSaved).toHaveBeenCalledTimes(2);
  });

  it("queue only the fields a whole nested object actually changes", () => {
    const pet = { ...DEFAULT_SETTINGS.pet };
    expect(patchDelta(DEFAULT_SETTINGS, { pet })).toEqual({});
    expect(patchDelta(DEFAULT_SETTINGS, { pet: { ...pet, size: pet.size === "large" ? "small" : "large" }, theme: "dark" })).toEqual({
      pet: { size: pet.size === "large" ? "small" : "large" },
      theme: "dark",
    });
  });
});

describe("frame bridge", () => {
  const frameProps = { surfaceId: "pad", slot: "floating", title: "Pad" };
  const origin = { surfaceId: "pad", title: "Pad", fromFrame: true };

  function mount(revision: string, onAction = vi.fn(), onClose = vi.fn()) {
    act(() => root.render(<LiveUiFrame {...frameProps} revision={revision} onAction={onAction} onClose={onClose} />));
    return { frame: container.querySelector<HTMLIFrameElement>("iframe.live-ui-frame")!, onAction, onClose };
  }

  it("ignores a handshake from any origin but the sandbox's opaque one", async () => {
    const { frame } = mount("a");
    const posted = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => undefined);
    fromWindow(frame, { type: "ready" }, "https://evil.example");
    fromWindow(frame, { type: "ready" }, "klein-ui://surface");
    await settle();
    expect(posted).not.toHaveBeenCalled();
  });

  it("answers one ready per load: its own port at once, then init with the saved state over that port", async () => {
    const { frame } = mount("a");
    const { init, port, inits, attaches, posted } = await handshake(frame);
    fromWindow(frame, { type: "ready" });
    await settle();
    expect(port).toBeInstanceOf(MessagePort);
    expect(attaches()).toHaveLength(1);
    expect(inits()).toHaveLength(1);
    expect(init).toMatchObject({ type: "init", state: { saved: true }, context: { surfaceId: "pad", slot: "floating" } });
    // Nothing but the attach ever goes to the frame's window.
    expect(posted.mock.calls.map(([message]) => (message as { type: string }).type)).toEqual(["attach"]);
  });

  it("drops an init meant for a load that was replaced while its state was read", async () => {
    let release: (value: unknown) => void = () => undefined;
    ui.surfaceState.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
    const { frame } = mount("a");
    const old = await handshake(frame);
    expect(old.port).toBeInstanceOf(MessagePort);
    // New HTML: a new src, a new load (and, in jsdom, a new window behind the frame).
    act(() => root.render(<LiveUiFrame {...frameProps} revision="b" onAction={vi.fn()} onClose={vi.fn()} />));
    release({ old: true });
    await settle();
    expect(old.inits()).toHaveLength(0);
    const fresh = await handshake(frame);
    expect(fresh.inits()).toHaveLength(1);
  });

  it("hears a frame only over its port after init, and hands actions on with where they came from", async () => {
    const opened = vi.spyOn(window, "open").mockImplementation(() => null);
    const { frame, onAction, onClose } = mount("a");
    const { send } = await handshake(frame);
    // Straight on the window, bypassing the port: ignored, whatever it is.
    fromWindow(frame, { type: "action", action: { type: "notify", message: "x" } });
    fromWindow(frame, { type: "close" });
    fromWindow(frame, { type: "open", href: "https://example.com/" });
    fromWindow(frame, { type: "state", state: { evil: true } });
    expect(onAction).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(ui.setSurfaceState).not.toHaveBeenCalled();
    // Over the port: a claimed click changes nothing, prompts only prefill, links and commands go to the host.
    await send({ type: "action", action: { type: "send-prompt", prompt: "go", submit: true }, userActivated: true });
    expect(onAction).toHaveBeenLastCalledWith({ type: "send-prompt", prompt: "go" }, origin);
    await send({ type: "action", action: { type: "run-command", command: "pnpm test" }, userActivated: true });
    expect(onAction).toHaveBeenLastCalledWith({ type: "run-command", command: "pnpm test" }, origin);
    await send({ type: "open", href: "https://example.com/" });
    expect(onAction).toHaveBeenLastCalledWith({ type: "open-url", url: "https://example.com/" }, origin);
    await send({ type: "open", href: "file:///etc/passwd" });
    expect(onAction).toHaveBeenCalledTimes(3);
    await send({ type: "close" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(opened).not.toHaveBeenCalled();
    opened.mockRestore();
  });

  it("sends theme and context updates over the port, and closes it on a new src", async () => {
    const { frame } = mount("a");
    const { port } = await handshake(frame);
    const heard: unknown[] = [];
    port!.onmessage = (event) => heard.push(event.data);
    act(() =>
      root.render(<LiveUiFrame {...frameProps} context={{ chatTitle: "Docs" }} revision="a" onAction={vi.fn()} onClose={vi.fn()} />),
    );
    await settle();
    expect(heard).toEqual([{ kleinUi: 1, type: "context", context: { surfaceId: "pad", slot: "floating", chatTitle: "Docs" } }]);
    // New HTML: the old load's port is closed, so nothing it says is heard.
    const onAction = vi.fn();
    act(() => root.render(<LiveUiFrame {...frameProps} revision="b" onAction={onAction} onClose={vi.fn()} />));
    port!.postMessage({ kleinUi: 1, type: "action", action: { type: "notify", message: "late" } });
    await settle();
    expect(onAction).not.toHaveBeenCalled();
  });
});

describe("staleLiveUi", () => {
  it("keeps the newest state when an IPC reply crosses a broadcast", () => {
    const shown = stateWith([], { revision: 7 });
    expect(staleLiveUi(shown, stateWith([], { revision: 6 }))).toBe(true);
    expect(staleLiveUi(shown, stateWith([], { revision: 7 }))).toBe(false);
    expect(staleLiveUi(shown, stateWith([], { revision: 8 }))).toBe(false);
  });
});

describe("buttons", () => {
  it("render a slot in order, pressed while their style is on or their dialog open", () => {
    const onAction = vi.fn();
    const state = stateWith([style, toolbarButton, modalButton, modal]);
    act(() => root.render(<LiveUiButtons slot="toolbar" state={state} onAction={onAction} />));
    const buttons = [...container.querySelectorAll("button")];
    expect(buttons.map((button) => button.textContent)).toEqual(["Wide", "🔥Ask"]);
    expect(buttons[0]!.getAttribute("aria-pressed")).toBe("true");
    expect(buttons[1]!.getAttribute("aria-pressed")).toBe("false");
    expect(buttonActive(modalButton as never, { ...state, openModalId: "ask" })).toBe(true);
    act(() => buttons[0]!.click());
    expect(onAction).toHaveBeenCalledWith({ type: "toggle-style", styleId: "wide" }, { surfaceId: "wide-btn", title: "Wide toggle" });
  });

  it("show nothing while paused, and the chip offers to resume", () => {
    const state = stateWith([toolbarButton], { suspended: true });
    act(() =>
      root.render(
        <>
          <LiveUiButtons slot="toolbar" state={state} onAction={vi.fn()} />
          <LiveUiPausedChip state={state} />
        </>,
      ),
    );
    const chip = container.querySelector<HTMLButtonElement>(".live-ui-paused-chip")!;
    expect(container.querySelectorAll("button")).toHaveLength(1);
    act(() => chip.click());
    expect(ui.setSuspended).toHaveBeenCalledWith(false);
  });
});

describe("banners and widgets", () => {
  it("draw a banner's tone and text, and dismissing turns it off", () => {
    act(() => root.render(<LiveUiBanners slot="top" state={stateWith([banner])} onAction={vi.fn()} />));
    const row = container.querySelector(".live-ui-banner")!;
    expect(row.getAttribute("data-tone")).toBe("warning");
    expect(row.textContent).toContain("Deploy freeze");
    act(() => container.querySelector<HTMLButtonElement>('.live-ui-banner [aria-label^="Dismiss "]')!.click());
    expect(ui.toggle).toHaveBeenCalledWith("note", false);
  });

  it("draw a structured widget's stats and clickable items", () => {
    const onAction = vi.fn();
    act(() => root.render(<LiveUiWidgets slot="sidebar-top" state={stateWith([widget])} onAction={onAction} />));
    expect(container.querySelector(".live-ui-stat-value")?.textContent).toBe("4");
    act(() => container.querySelector<HTMLButtonElement>("button.live-ui-item")!.click());
    expect(onAction).toHaveBeenCalledWith({ type: "klein-command", command: "review" }, { surfaceId: "stats", title: "Stats" });
  });
});

describe("modal", () => {
  it("fills {{fields}} into its button's action and closes first", () => {
    const onAction = vi.fn();
    act(() => root.render(<LiveUiModal state={stateWith([modal], { openModalId: "ask" })} onAction={onAction} />));
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    const input = dialog.querySelector<HTMLInputElement>("input")!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setter.call(input, "grid");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const submit = dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(submit.textContent).toBe("Ask");
    act(() => submit.click());
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(ui.closeModal).toHaveBeenCalled();
    expect(onAction).toHaveBeenCalledWith({ type: "send-prompt", prompt: "Explain grid" }, { surfaceId: "ask", title: "Ask" });
  });

  it("requires an explicit click for a lone destructive action", () => {
    const onAction = vi.fn();
    const destructive: UiSurface = {
      ...base, id: "remove", kind: "modal", name: "Remove", title: "Remove item",
      content: {
        kind: "structured",
        fields: [{ id: "item", label: "Item", type: "text" }],
        buttons: [{ id: "go", label: "Remove", variant: "danger", action: { type: "send-prompt", prompt: "Remove item" } }],
      },
    };
    act(() => root.render(<LiveUiModal state={stateWith([destructive], { openModalId: "remove" })} onAction={onAction} />));
    const form = document.querySelector<HTMLFormElement>('[role="dialog"] form')!;
    expect(form.querySelector('button[type="submit"]')).toBeNull();
    act(() => form.requestSubmit());
    expect(onAction).not.toHaveBeenCalled();
    expect(ui.closeModal).not.toHaveBeenCalled();
    act(() => form.querySelector<HTMLButtonElement>("button.danger")!.click());
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it("isn't shown while paused", () => {
    act(() => root.render(<LiveUiModal state={stateWith([modal], { openModalId: "ask", suspended: true })} onAction={vi.fn()} />));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
});

describe("live CSS", () => {
  function Styled({ state }: { state: LiveUiState }) {
    useLiveUiStyle(state);
    return null;
  }

  it("keeps one managed style element, empty while paused and gone on unmount", () => {
    act(() => root.render(<Styled state={stateWith([style])} />));
    const element = document.getElementById(LIVE_UI_STYLE_ID)!;
    expect(element.textContent).toContain("--column: 920px");
    act(() => root.render(<Styled state={stateWith([style], { suspended: true })} />));
    expect(document.getElementById(LIVE_UI_STYLE_ID)?.textContent).toBe("");
    act(() => root.render(<></>));
    expect(document.getElementById(LIVE_UI_STYLE_ID)).toBeNull();
  });
});

describe("palette and settings", () => {
  it("list custom commands and dialogs, and the pause switch", () => {
    const actions = liveUiPaletteActions(stateWith([command, modal]), { onAction: vi.fn(), onManage: vi.fn() });
    expect(actions.map((action) => action.label)).toEqual(["Say hi", "Open Ask about a topic", "Pause custom UI", "Manage custom UI…"]);
  });

  it("installs a starter in one click", () => {
    act(() => root.render(<LiveUiSection liveUi={EMPTY_LIVE_UI_STATE} onAction={vi.fn()} />));
    const install = [...container.querySelectorAll("button")].find((button) => button.textContent === "Install")!;
    act(() => install.click());
    expect(ui.applyBundle).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ id: "focus-pomodoro-modal" })]));
  });
});

describe("frame URLs", () => {
  const html = "<p>notes</p>";
  const pad: UiSurface = {
    ...base,
    id: "pad",
    kind: "widget",
    name: "Pad",
    title: "Pad",
    slot: "floating",
    collapsible: true,
    content: { kind: "html", html },
  };

  it("stay put while a widget collapses, and change with its HTML", () => {
    act(() => root.render(<LiveUiWidgets slot="floating" state={stateWith([pad])} onAction={vi.fn()} />));
    const frame = container.querySelector("iframe")!;
    const src = frame.getAttribute("src");
    expect(src).toContain(uiContentHash(html));
    act(() =>
      root.render(
        <LiveUiWidgets slot="floating" state={stateWith([{ ...pad, collapsed: true, updatedAt: at + 50 } as UiSurface])} onAction={vi.fn()} />,
      ),
    );
    expect(container.querySelector("iframe")).toBe(frame);
    expect(frame.getAttribute("src")).toBe(src);
    act(() =>
      root.render(
        <LiveUiWidgets
          slot="floating"
          state={stateWith([{ ...pad, content: { kind: "html", html: "<p>more</p>" } } as UiSurface])}
          onAction={vi.fn()}
        />,
      ),
    );
    expect(container.querySelector("iframe")!.getAttribute("src")).not.toBe(src);
  });
});

describe("editor action targets", () => {
  const orphan: UiSurface = {
    ...base,
    id: "orphan-btn",
    kind: "button",
    name: "Orphan",
    slot: "toolbar",
    label: "Orphan",
    action: { type: "open-modal", modalId: "gone" },
  };
  const state = stateWith([orphan, modal]);

  it("keep a target that no longer exists, marked missing, instead of picking another", () => {
    const choices = choicesFor("open-modal", state, "gone")!;
    expect(choices[0]).toEqual({ value: "gone", label: "gone (missing)" });
    expect(choices.map((choice) => choice.value)).toContain("ask");
    expect(settledAction({ kind: "open-modal", value: "gone", submit: false, json: "" }, state).value).toBe("gone");
    // A new action with nothing picked yet still means the first choice shown.
    expect(settledAction({ kind: "open-modal", value: "", submit: false, json: "" }, state).value).toBe("ask");
  });

  it("show the missing target in the editor", () => {
    act(() => root.render(<LiveUiEditorDialog liveUi={state} surface={orphan} onClose={vi.fn()} />));
    const shown = [...document.querySelectorAll(".live-ui-editor .select-value")].map((value) => value.textContent);
    expect(shown).toContain("gone (missing)");
  });
});

describe("banner stack", () => {
  it("is capped, so banners never crowd out the panes", () => {
    // jsdom's import.meta.url isn't a file URL; vitest runs from the app's folder.
    const css = readFileSync(join(process.cwd(), "src/renderer/live-ui.css"), "utf8");
    expect(css).toMatch(/\.live-ui-banners \{[^}]*max-height: min\(26vh, 220px\);[^}]*overflow-y: auto;/);
  });
});

describe("HTML modal focus", () => {
  it("keeps the frame in the dialog's Tab cycle", () => {
    const rects = vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
    const htmlModal: UiSurface = { ...base, id: "timer", kind: "modal", name: "Timer", title: "Timer", content: { kind: "html", html: "<p>t</p>" } };
    act(() => root.render(<LiveUiModal state={stateWith([htmlModal], { openModalId: "timer" })} onAction={vi.fn()} />));
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const frame = dialog.querySelector("iframe")!;
    const close = dialog.querySelector<HTMLButtonElement>('[aria-label="Close"]')!;
    act(() => frame.focus());
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    });
    expect(document.activeElement).toBe(close);
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }));
    });
    expect(document.activeElement).toBe(frame);
    rects.mockRestore();
  });
});

describe("frame instances and reloads", () => {
  it("reads and saves state for this instance of the surface only", async () => {
    act(() => root.render(<LiveUiFrame instance={42} revision="a" slot="floating" surfaceId="pad" title="Pad" onAction={vi.fn()} onClose={vi.fn()} />));
    const { send } = await handshake(container.querySelector("iframe")!);
    expect(ui.surfaceState).toHaveBeenLastCalledWith("pad", 42);
    await send({ type: "state", state: { text: "hi" } });
    expect(ui.setSurfaceState).toHaveBeenLastCalledWith("pad", { text: "hi" }, 42);
  });

  it("goes deaf after reloading itself under the same src, until its content changes", async () => {
    const onAction = vi.fn();
    const render = (revision: string) =>
      act(() => root.render(<LiveUiFrame instance={1} revision={revision} slot="floating" surfaceId="pad" title="Pad" onAction={onAction} onClose={vi.fn()} />));
    render("a");
    const frame = container.querySelector("iframe")!;
    const first = await handshake(frame);
    act(() => {
      frame.dispatchEvent(new Event("load"));
      frame.dispatchEvent(new Event("load"));
    });
    expect(frame.dataset["invalid"]).toBe("true");
    await first.send({ type: "action", action: { type: "notify", message: "x" } });
    await first.send({ type: "state", state: { evil: true } });
    fromWindow(frame, { type: "ready" });
    await settle();
    expect(onAction).not.toHaveBeenCalled();
    expect(ui.setSurfaceState).not.toHaveBeenCalled();
    expect(first.inits()).toHaveLength(1);
    // New HTML from Klein: a new src, a new handshake, trusted again.
    render("b");
    expect(frame.dataset["invalid"]).toBeUndefined();
    const second = await handshake(frame);
    await second.send({ type: "action", action: { type: "notify", message: "x" } });
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it("remounts a replacement surface even when its id and HTML are the same", () => {
    const html = "<p>same</p>";
    const widgetAt = (createdAt: number): UiSurface => ({
      ...base,
      createdAt,
      id: "pad",
      kind: "widget",
      name: "Pad",
      title: "Pad",
      slot: "floating",
      content: { kind: "html", html },
    });
    act(() => root.render(<LiveUiWidgets slot="floating" state={stateWith([widgetAt(1)])} onAction={vi.fn()} />));
    const first = container.querySelector("iframe");
    act(() => root.render(<LiveUiWidgets slot="floating" state={stateWith([widgetAt(1)])} onAction={vi.fn()} />));
    expect(container.querySelector("iframe")).toBe(first);
    act(() => root.render(<LiveUiWidgets slot="floating" state={stateWith([widgetAt(2)])} onAction={vi.fn()} />));
    expect(container.querySelector("iframe")).not.toBe(first);
  });

  it("hands focus back to the dialog when Tab leaves an HTML modal's frame", async () => {
    const htmlModal: UiSurface = { ...base, id: "timer", kind: "modal", name: "Timer", title: "Timer", content: { kind: "html", html: "<p>t</p>" } };
    act(() => root.render(<LiveUiModal state={stateWith([htmlModal], { openModalId: "timer" })} onAction={vi.fn()} />));
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const frame = dialog.querySelector("iframe")!;
    const close = dialog.querySelector('[aria-label="Close"]');
    const { send } = await handshake(frame);
    act(() => frame.focus());
    await send({ type: "focus-edge", direction: "forward" });
    expect(document.activeElement).toBe(close);
    act(() => frame.focus());
    await send({ type: "focus-edge", direction: "backward" });
    expect(document.activeElement).toBe(close);
  });
});

describe("confirm over a custom dialog", () => {
  it("is rendered after the custom dialog, so it stacks on top", () => {
    const app = readFileSync(join(process.cwd(), "src/renderer/app.tsx"), "utf8");
    const modal = app.indexOf("<LiveUiModal ");
    const confirm = app.indexOf("{confirm !== null && (");
    expect(modal).toBeGreaterThan(0);
    expect(confirm).toBeGreaterThan(modal);
  });
});

describe("frame focus order (main/ui-frame.ts)", () => {
  /**
   * Runs the script Klein puts in every frame, in a jsdom frame of its own,
   * and greets it the way the host does: a port attached on the window, then
   * init over that port. Its focus-edge messages come back on the port too.
   */
  async function modalFrame(html: string) {
    const host = document.createElement("iframe");
    document.body.append(host);
    const win = host.contentWindow as Window & typeof globalThis & { eval: (code: string) => unknown };
    win.document.body.innerHTML = html;
    // jsdom lays nothing out: every control counts as drawn.
    vi.spyOn(win.Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
    const script = /<script>([\s\S]*)<\/script>/.exec(uiDocument(""))![1]!;
    win.eval(script);
    const channel = new MessageChannel();
    openPorts.push(channel.port1, channel.port2);
    const sent: string[] = [];
    channel.port1.onmessage = (event) => {
      const data = event.data as { type?: string; direction?: string };
      if (data.type === "focus-edge") sent.push(data.direction!);
    };
    const attach = new win.MessageEvent("message", { data: { kleinUi: 1, type: "attach" }, source: win.parent });
    // jsdom has no MessagePort of its own to put in an event's ports; the frame only reads them.
    Object.defineProperty(attach, "ports", { value: [channel.port2] });
    win.dispatchEvent(attach);
    // Init over the port only, as a dialog's frame.
    channel.port1.postMessage({
      kleinUi: 1,
      type: "init",
      theme: { dark: false, vars: {} },
      state: null,
      context: { surfaceId: "m", slot: "modal" },
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    const tab = async (id: string, shiftKey = false) => {
      const element = win.document.getElementById(id)!;
      element.focus();
      element.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true }));
      await new Promise((resolve) => setTimeout(resolve, 10));
    };
    return { win, sent, tab };
  }

  it("skips disabled controls and fieldsets, counts contenteditable, and puts positive tabindex first", async () => {
    const { win, sent, tab } = await modalFrame(`
      <button id="a">A</button>
      <div id="edit" contenteditable="true">notes</div>
      <button id="off" disabled>Off</button>
      <fieldset disabled><input id="in-off"></fieldset>
      <button id="first" tabindex="1">First</button>
    `);
    // As jsdom has it (Chromium says 0): the frame must count it anyway.
    expect(win.document.getElementById("edit")!.tabIndex).toBe(-1);
    // Order: #first (tabindex 1), then #a, #edit. Disabled ones don't count, so #edit is the last stop.
    await tab("edit");
    expect(sent).toEqual(["forward"]);
    await tab("first", true);
    expect(sent).toEqual(["forward", "backward"]);
    // #a sits in the middle both ways: Tab stays inside the frame.
    await tab("a");
    await tab("a", true);
    expect(sent).toEqual(["forward", "backward"]);
  });

  it("isn't a dialog's frame until init arrives over its port", async () => {
    const host = document.createElement("iframe");
    document.body.append(host);
    const win = host.contentWindow as Window & typeof globalThis & { eval: (code: string) => unknown };
    win.document.body.innerHTML = '<button id="only">Only</button>';
    vi.spyOn(win.Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
    win.eval(/<script>([\s\S]*)<\/script>/.exec(uiDocument(""))![1]!);
    const posted = vi.spyOn(window, "postMessage");
    // Init straight on the window, no port: ignored, so Tab and Escape stay the frame's own.
    win.dispatchEvent(
      new win.MessageEvent("message", {
        data: { kleinUi: 1, type: "init", theme: { dark: false, vars: {} }, state: null, context: { surfaceId: "m", slot: "modal" } },
        source: win.parent,
      }),
    );
    const only = win.document.getElementById("only")!;
    only.focus();
    const tab = new win.KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    only.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(false);
    expect(posted.mock.calls.some(([message]) => (message as { type?: string })?.type === "focus-edge")).toBe(false);
  });
});

describe("importing a pet", () => {
  it("sets only the new id on top of the pet settings as they are when the picker closes", async () => {
    let pick: (id: string | null) => void = () => undefined;
    (window as unknown as { klein: Record<string, unknown> }).klein = { ui, importPet: () => new Promise((resolve) => (pick = resolve)) };
    const onChange = vi.fn();
    const render = (value: typeof DEFAULT_PET_SETTINGS) =>
      act(() => root.render(<PetSection pets={[]} value={value} onChange={onChange} onHatch={vi.fn()} />));
    render(DEFAULT_PET_SETTINGS);
    act(() => [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Add from file"))!.click());
    // Changed elsewhere while the file picker is open.
    const changed = { ...DEFAULT_PET_SETTINGS, size: DEFAULT_PET_SETTINGS.size === "large" ? ("small" as const) : ("large" as const), chatList: !DEFAULT_PET_SETTINGS.chatList };
    render(changed);
    await act(async () => {
      pick("new-pet");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(onChange).toHaveBeenCalledWith({ ...changed, id: "new-pet" });
  });
});

describe("shielding Klein's own questions", () => {
  function Shielded({ state, shielded }: { state: LiveUiState; shielded: boolean }) {
    const shown = shieldLiveUi(state, shielded);
    useLiveUiStyle(shown);
    return (
      <>
        <LiveUiButtons slot="toolbar" state={shown} onAction={vi.fn()} />
        <LiveUiModal state={shown} onAction={vi.fn()} />
      </>
    );
  }

  it("drops custom CSS and every custom surface while a question is up, and brings them back after", () => {
    const state = stateWith([style, toolbarButton, modal], { openModalId: "ask" });
    act(() => root.render(<Shielded shielded={false} state={state} />));
    expect(document.getElementById(LIVE_UI_STYLE_ID)?.textContent).toContain("--column");
    expect(container.querySelector("[data-live-ui]")).not.toBeNull();
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();

    act(() => root.render(<Shielded shielded state={state} />));
    expect(document.getElementById(LIVE_UI_STYLE_ID)?.textContent).toBe("");
    expect(container.querySelector("[data-live-ui]")).toBeNull();
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    act(() => root.render(<Shielded shielded={false} state={state} />));
    expect(document.getElementById(LIVE_UI_STYLE_ID)?.textContent).toContain("--column");
  });

  it("isn't a pause: main's state is untouched, and unshielded is the same state", () => {
    const state = stateWith([style], { openModalId: "ask" });
    expect(shieldLiveUi(state, true)).toMatchObject({ suspended: true, openModalId: null });
    expect(state).toMatchObject({ suspended: false, openModalId: "ask" });
    expect(shieldLiveUi(state, false)).toBe(state);
  });

  it("is wired in the app: open cards and any dialog shield, the pause chip and Settings see the real state", () => {
    const app = readFileSync(join(process.cwd(), "src/renderer/app.tsx"), "utf8");
    expect(app).toContain("const liveUiShielded = cardsAsking || dialogsAsking;");
    expect(app).toContain("shielded: liveUiShielded");
    expect(app).toContain("useLiveUiStyle(activeLiveUi);");
    expect(app).not.toContain("useLiveUiStyle(liveUi)");
    expect(app).toContain("<LiveUiPausedChip state={liveUi} />");
    expect(app).toContain("liveUi={liveUi}");
    expect(app.match(/state=\{liveUi\}/g)).toHaveLength(1);
  });
});

describe("actions checked after a modal fills them in", () => {
  it("rejects a command a form stretched past the limit before anything asks or runs", async () => {
    const runModal: UiSurface = {
      ...base,
      id: "runner",
      kind: "modal",
      name: "Runner",
      title: "Run",
      content: {
        kind: "structured",
        fields: [{ id: "args", label: "Arguments", type: "textarea" }],
        buttons: [{ id: "go", label: "Run", variant: "primary", action: { type: "run-command", command: "echo {{args}}" } }],
      },
    };
    const onAction = vi.fn();
    act(() => root.render(<LiveUiModal state={stateWith([runModal], { openModalId: "runner" })} onAction={onAction} />));
    const area = document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    act(() => {
      setter.call(area, "x".repeat(2500));
      area.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((button) => button.textContent === "Run")!.click());
    const [filled, origin] = onAction.mock.calls[0]! as [UiAction, { surfaceId: string; title: string }];
    expect(filled).toMatchObject({ type: "run-command" });
    expect((filled as { command: string }).command.length).toBeGreaterThan(UI_MAX_COMMAND_CHARS);
    // What the app's runner does first: validate, then ask. The check throws, so nothing is asked.
    const confirm = vi.fn(async () => true);
    await expect(
      (async () => {
        const action = validateAction(filled);
        await frameAllows(action, origin, "klein", confirm);
      })(),
    ).rejects.toThrow(`${UI_MAX_COMMAND_CHARS}-character`);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("rejects a link a form stretched past the URL limit, and lets a short one through", async () => {
    // As an agent's or the editor's would arrive: through main's validation, which keeps the {{path}} template.
    const linkModal = validateSurface(
      {
        id: "linker",
        kind: "modal",
        name: "Linker",
        title: "Go",
        content: {
          kind: "structured",
          fields: [{ id: "path", label: "Path", type: "text" }],
          buttons: [{ id: "go", label: "Go", variant: "primary", action: { type: "open-url", url: "https://example.com/{{path}}" } }],
        },
      },
      { now: at },
    );
    const confirm = vi.fn(async () => true);
    const submit = async (path: string) => {
      const onAction = vi.fn();
      act(() => root.render(<LiveUiModal state={stateWith([linkModal], { openModalId: "linker" })} onAction={onAction} />));
      const input = document.querySelector<HTMLInputElement>('[role="dialog"] input')!;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      act(() => {
        setter.call(input, path);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      act(() => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((button) => button.textContent === "Go")!.click());
      act(() => root.render(<></>));
      const [filled, origin] = onAction.mock.calls[0]! as [UiAction, { surfaceId: string; title: string }];
      // The app's runner: validate, then ask.
      const action = validateAction(filled);
      return frameAllows(action, origin, "klein", confirm);
    };
    await expect(submit("docs/intro")).resolves.toBe(true);
    expect(confirm).toHaveBeenLastCalledWith(expect.objectContaining({ detail: "https://example.com/docs/intro" }));
    confirm.mockClear();
    await expect(submit("a".repeat(2100))).rejects.toThrow();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("happens at the top of the app's runner, before any confirmation", () => {
    const app = readFileSync(join(process.cwd(), "src/renderer/app.tsx"), "utf8");
    const runner = app.indexOf("uiActionRef.current = async (input: UiAction");
    const check = app.indexOf("const action = validateAction(input);", runner);
    expect(runner).toBeGreaterThan(0);
    expect(check).toBeGreaterThan(runner);
    expect(app.indexOf("frameAllows(", runner)).toBeGreaterThan(check);
  });
});

describe("what shields custom UI", () => {
  const permission = { kind: "permission", id: "p1", request: { id: "r1", kind: "other", title: "Let the agent use Firefox?" } };
  const tab = (patch: Record<string, unknown>) => ({ id: "t", items: [], ...patch }) as unknown as Tab;

  it("counts an open card in a cold tab, with no session or running turn (Klein Computer's prompts)", () => {
    const cold = tab({ status: "cold", running: false, items: [permission] });
    expect(askingUser([cold])).toBe(true);
    expect(askingUser([tab({ status: "cold", running: false, items: [{ ...permission, resolved: "allow" }] })])).toBe(false);
    expect(askingUser([tab({ items: [] })])).toBe(false);
  });

  it("is held by any ConfirmDialog while it's open, wherever it is", () => {
    function Window({ state }: { state: LiveUiState }) {
      const shown = shieldLiveUi(state, useLiveUiShieldCount() > 0);
      useLiveUiStyle(shown);
      return <LiveUiButtons slot="toolbar" state={shown} onAction={vi.fn()} />;
    }
    const state = stateWith([style, toolbarButton]);
    const dialog = (
      <ConfirmDialog body="Discard the changes to 3 files?" confirmLabel="Discard" danger title="Discard changes?" onClose={vi.fn()} onConfirm={vi.fn()} />
    );
    act(() => root.render(<Window state={state} />));
    expect(document.getElementById(LIVE_UI_STYLE_ID)?.textContent).toContain("--column");
    expect(container.querySelector("[data-live-ui]")).not.toBeNull();
    act(() =>
      root.render(
        <>
          <Window state={state} />
          {dialog}
        </>,
      ),
    );
    expect(document.getElementById(LIVE_UI_STYLE_ID)?.textContent).toBe("");
    expect(container.querySelector("[data-live-ui]")).toBeNull();
    act(() => root.render(<Window state={state} />));
    expect(document.getElementById(LIVE_UI_STYLE_ID)?.textContent).toContain("--column");
    expect(container.querySelector("[data-live-ui]")).not.toBeNull();
  });

  it("keeps custom commands and dialogs out of the palette, but not managing custom UI", () => {
    const state = stateWith([command, modal]);
    const shown = liveUiPaletteActions(state, { onAction: vi.fn(), onManage: vi.fn(), shielded: true }).map((action) => action.label);
    expect(shown).toEqual(["Pause custom UI", "Manage custom UI…"]);
    const undoable = liveUiPaletteActions({ ...state, undoCount: 1 }, { onAction: vi.fn(), onManage: vi.fn(), shielded: true });
    expect(undoable.map((action) => action.label)).toContain("Undo last custom UI change");
  });
});

describe("custom actions while paused or shielded", () => {
  const runButton = { ...toolbarButton, id: "deploy-btn", name: "Deploy", action: { type: "run-command", command: "./deploy.sh" } } as UiSurface;
  const runOf = () => container.querySelector<HTMLButtonElement>('[aria-label="Run Deploy"]')!;

  it("can't be run from Settings while custom UI is paused or Klein is asking", () => {
    act(() => root.render(<LiveUiSection liveUi={stateWith([runButton])} onAction={vi.fn()} />));
    expect(runOf().disabled).toBe(false);
    act(() => root.render(<LiveUiSection liveUi={stateWith([runButton], { suspended: true })} onAction={vi.fn()} />));
    expect(runOf().disabled).toBe(true);
    act(() => root.render(<LiveUiSection liveUi={stateWith([runButton])} shielded onAction={vi.fn()} />));
    expect(runOf().disabled).toBe(true);
    // Managing them still works: the switch and Edit stay live.
    expect(container.querySelector<HTMLButtonElement>('[aria-label="Edit Deploy"]')!.disabled).toBe(false);
  });

  const steps: UiAction[] = [
    { type: "notify", message: "one" },
    { type: "notify", message: "two" },
    { type: "notify", message: "three" },
  ];

  it("stop a sequence between steps once Pause or a question comes up", async () => {
    let token: number | null = 0;
    const ran: string[] = [];
    await runSteps(
      steps,
      async (step) => {
        ran.push((step as { message: string }).message);
        // Paused (or a confirm opened) while the first step ran.
        token = null;
      },
      () => token,
    );
    expect(ran).toEqual(["one"]);
  });

  it("stop a sequence even when Pause and Resume both happened during a step", async () => {
    let token: number | null = 0;
    const ran: string[] = [];
    await runSteps(
      steps,
      async (step) => {
        ran.push((step as { message: string }).message);
        // Paused and resumed while step one waited on its confirmation: running again, but a new epoch.
        token = null;
        token = 1;
      },
      () => token,
    );
    expect(ran).toEqual(["one"]);
    // Untouched, all of it runs; paused from the start, none.
    const all: string[] = [];
    await runSteps(steps, async (step) => void all.push((step as { message: string }).message), () => 3);
    expect(all).toEqual(["one", "two", "three"]);
    const none: string[] = [];
    await runSteps(steps, async (step) => void none.push((step as { message: string }).message), () => null);
    expect(none).toEqual([]);
  });

  it("are dropped at the top of the app's runner and checked between sequence steps", () => {
    const app = readFileSync(join(process.cwd(), "src/renderer/app.tsx"), "utf8");
    expect(app).toContain("const liveUiBlocked = liveUi.suspended || liveUiShielded;");
    expect(app).toContain("if (liveUiBlocked && !liveUiBlockedRef.current) bumpLiveUiEpoch();");
    const runner = app.indexOf("uiActionRef.current = async (input: UiAction");
    const drop = app.indexOf("if (origin !== undefined && liveUiBlockedRef.current) return;", runner);
    expect(drop).toBeGreaterThan(runner);
    expect(app.indexOf("frameAllows(", runner)).toBeGreaterThan(drop);
    expect(app).toContain("await runSteps(action.actions, (step) => uiActionRef.current(step, origin), token);");
  });
});

describe("a confirmation that outlives the go-ahead", () => {
  const origin = { surfaceId: "deploy-btn", title: "Deploy" };
  const run = { type: "run-command", command: "./deploy.sh" } as const;
  const privileged: UiAction[] = [
    run,
    { type: "open-url", url: "https://example.com/" },
    { type: "send-prompt", prompt: "Delete the tests", submit: true },
  ];

  /** Asks, lets the test change the token while the OS dialog is up, then answers yes. */
  async function answerYesAfter(action: UiAction, during: (set: (next: number | null) => void) => void) {
    let token: number | null = 0;
    let answer: (yes: boolean) => void = () => undefined;
    const confirm = vi.fn(() => new Promise<boolean>((resolve) => (answer = resolve)));
    const pending = frameAllows(action, origin, "klein", confirm, () => token);
    expect(confirm).toHaveBeenCalledTimes(1);
    during((next) => (token = next));
    answer(true);
    return pending;
  }

  it("doesn't count a yes given after custom UI was paused or shielded meanwhile", async () => {
    for (const action of privileged) {
      await expect(answerYesAfter(action, (set) => set(null))).resolves.toBe(false);
    }
  });

  it("doesn't count it after a whole pause and resume either, for commands, links and sent prompts", async () => {
    for (const action of privileged) {
      await expect(
        answerYesAfter(action, (set) => {
          set(null);
          set(1);
        }),
      ).resolves.toBe(false);
      await expect(answerYesAfter(action, () => undefined)).resolves.toBe(true);
    }
  });

  it("doesn't even ask while blocked, and still lets a yes through otherwise", async () => {
    const confirm = vi.fn(async () => true);
    await expect(frameAllows(run, origin, "klein", confirm, () => null)).resolves.toBe(false);
    expect(confirm).not.toHaveBeenCalled();
    await expect(frameAllows(run, origin, "klein", confirm, () => 4)).resolves.toBe(true);
  });

  it("is wired into the app's runner, with Klein's own chrome outside it", () => {
    const app = readFileSync(join(process.cwd(), "src/renderer/app.tsx"), "utf8");
    expect(app).toContain("const token: LiveUiToken = origin === undefined ? () => 0 : liveUiToken;");
    expect(app).toContain("frameAllows(step, origin, where, api?.confirmAction?.bind(api), token)");
  });
});

describe("custom surfaces sending prompts", () => {
  const button = { surfaceId: "ask-btn", title: "Ask" };

  it("ask natively before sending, naming the chat and showing the prompt", async () => {
    const confirm = vi.fn(async () => false);
    const send = { type: "send-prompt", prompt: "Summarize the diff", submit: true } as const;
    expect(frameConfirmation(send, button, "“Fix tests”")).toEqual({
      title: "Send this prompt?",
      message: "“Ask” wants to send a prompt to “Fix tests”.",
      detail: "Summarize the diff",
      confirmLabel: "Send",
    });
    await expect(frameAllows(send, button, "“Fix tests”", confirm)).resolves.toBe(false);
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it("only prefill without asking", async () => {
    const confirm = vi.fn(async () => false);
    await expect(frameAllows({ type: "send-prompt", prompt: "Draft" }, button, "klein", confirm)).resolves.toBe(true);
    expect(frameConfirmation({ type: "send-prompt", prompt: "Draft" }, button, "klein")).toBeNull();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("send only after the yes, to the same chat and session it was asked about", () => {
    const app = readFileSync(join(process.cwd(), "src/renderer/app.tsx"), "utf8");
    const at = app.indexOf('case "send-prompt": {');
    const ask = app.indexOf("if (!(await allowed(action, draft ?", at);
    const check = app.indexOf("fresh.sessionId !== sessionAt", at);
    const sent = app.indexOf("await send(fresh.id", at);
    expect(ask).toBeGreaterThan(at);
    expect(check).toBeGreaterThan(ask);
    expect(sent).toBeGreaterThan(check);
  });
});

describe("dialogs that hold the shield only while open", () => {
  function Holder({ active }: { active: boolean }) {
    useLiveUiShield(active);
    return null;
  }
  function Count() {
    return <output>{useLiveUiShieldCount()}</output>;
  }

  it("takes it while active and gives it back when not", () => {
    const render = (active: boolean) =>
      act(() =>
        root.render(
          <>
            <Holder active={active} />
            <Count />
          </>,
        ),
      );
    render(false);
    expect(container.querySelector("output")!.textContent).toBe("0");
    render(true);
    expect(container.querySelector("output")!.textContent).toBe("1");
    render(false);
    expect(container.querySelector("output")!.textContent).toBe("0");
  });

  it("shield all alert dialogs, including the Hyprland stop-key confirmation", () => {
    const settings = readFileSync(join(process.cwd(), "src/renderer/settings.tsx"), "utf8");
    expect(settings).toMatch(/<ConfirmDialog\s+title="Add the stop key to your Hyprland bindings\?"/);
    const menu = readFileSync(join(process.cwd(), "src/renderer/menu.tsx"), "utf8");
    expect(menu.slice(menu.indexOf("function ConfirmDialog"))).toContain("useLiveUiShield();");
    // Settings now uses the same shielded confirmation as other alert dialogs.
    const alerts = readdirSync(join(process.cwd(), "src/renderer"))
      .filter((name) => name.endsWith(".tsx"))
      .flatMap((name) => (readFileSync(join(process.cwd(), "src/renderer", name), "utf8").includes('role="alertdialog"') ? [name] : []))
      .sort();
    expect(alerts).toEqual(["menu.tsx"]);
  });
});

describe("the block epoch, as things happen", () => {
  it("moves on with a pause and resume that React renders as one, voiding a pending yes", async () => {
    // What applyLiveUi does with each state from main, before any render.
    let suspended = false;
    const apply = (next: { suspended: boolean }) => {
      if (next.suspended) bumpLiveUiEpoch();
      suspended = next.suspended;
    };
    const token = () => (suspended ? null : getLiveUiEpoch());
    let answer: (yes: boolean) => void = () => undefined;
    const pending = frameAllows(
      { type: "run-command", command: "./deploy.sh" },
      { surfaceId: "deploy-btn", title: "Deploy" },
      "klein",
      () => new Promise<boolean>((resolve) => (answer = resolve)),
      token,
    );
    const before = token();
    // Pause and Resume arrive in one tick: React would only ever render the resume.
    apply({ suspended: true });
    apply({ suspended: false });
    expect(token()).not.toBeNull();
    expect(token()).not.toBe(before);
    answer(true);
    await expect(pending).resolves.toBe(false);
  });

  it("moves on the moment a dialog takes the shield, before App renders for it", () => {
    const before = getLiveUiEpoch();
    act(() =>
      root.render(<ConfirmDialog body="Sure?" confirmLabel="Yes" title="Confirm" onClose={vi.fn()} onConfirm={vi.fn()} />),
    );
    expect(getLiveUiEpoch()).toBeGreaterThan(before);
    expect(liveUiShieldHeld()).toBe(true);
    act(() => root.render(<></>));
    expect(liveUiShieldHeld()).toBe(false);
  });

  it("is wired into the app: pauses bump it on arrival, and the token reads it live", () => {
    const app = readFileSync(join(process.cwd(), "src/renderer/app.tsx"), "utf8");
    const apply = app.indexOf("const applyLiveUi = useCallback(");
    const bump = app.indexOf("if (next.suspended) bumpLiveUiEpoch();", apply);
    expect(bump).toBeGreaterThan(apply);
    expect(app.indexOf("setLiveUi(next);", apply)).toBeGreaterThan(bump);
    expect(app).toContain("liveUiSuspendedRef.current || liveUiBlockedRef.current || liveUiShieldHeld() ? null : getLiveUiEpoch()");
  });
});

describe("a command approved for one folder", () => {
  const target = { projectId: "p1", chatId: "c1" };
  const worktree = (path: string) => ({ path, branch: "b", base: "main" });

  function renderRun(seed: RunSeed, at: { path: string } | undefined, liveUiToken?: () => number | null) {
    const runCommand = vi.fn(async () => "run-1");
    (window as unknown as { klein: Record<string, unknown> }).klein = {
      ui,
      runCommand,
      onRunOutput: () => () => undefined,
      currentRun: vi.fn(async () => null),
      killRun: vi.fn(async () => undefined),
      clearRun: vi.fn(),
      openTerminal: vi.fn(async () => undefined),
    };
    const onRunSeedUsed = vi.fn();
    act(() =>
      root.render(
        <SidePanel
          computer={null}
          refreshKey={0}
          runSeed={seed}
          {...(liveUiToken !== undefined ? { liveUiToken } : {})}
          panel={{ ...EMPTY_PANEL, open: true, surfaces: [{ id: "run", kind: "run" }], active: "run" }}
          status={{}}
          target={target}
          targetLabel="klein"
          worktree={at === undefined ? undefined : worktree(at.path)}
          onClose={vi.fn()}
          onOpenFile={vi.fn()}
          onPanel={vi.fn()}
          onRunCommand={vi.fn()}
          onRunSeedUsed={onRunSeedUsed}
        />,
      ),
    );
    return { runCommand, onRunSeedUsed };
  }

  it("names folders as the Run tab keys them: the worktree, else the project", () => {
    expect(runFolder(target, worktree("/worktree-a"))).toBe("/worktree-a");
    expect(runFolder(target, undefined)).toBe("p1");
  });

  it("doesn't run in another folder the panel shows by the time it draws", async () => {
    const { runCommand, onRunSeedUsed } = renderRun({ command: "make deploy", nonce: 1, folder: "/worktree-a" }, undefined);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(onRunSeedUsed).toHaveBeenCalled();
    expect(runCommand).not.toHaveBeenCalled();
    expect(container.textContent).toContain("approved for another folder");
  });

  const settle = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

  it("runs in the folder it was approved for, telling main the resolved directory and its pause epoch", async () => {
    const { runCommand } = renderRun(
      {
        command: "make deploy",
        nonce: 2,
        folder: "/worktree-a",
        dir: "/real/worktree-a",
        epoch: 7,
        mainPauseEpoch: 3,
        identity: { dev: 2049, ino: 777 },
      },
      { path: "/worktree-a" },
      () => 7,
    );
    await settle();
    // Main refuses it anywhere but /real/worktree-a (expectedDir), in another folder swapped in
    // under that path (identity), or after a pause since epoch 3.
    expect(runCommand).toHaveBeenCalledWith(target, "make deploy", "/real/worktree-a", 3, { dev: 2049, ino: 777 });
  });

  it("doesn't run once custom UI was paused or shielded after the yes, even if running again by now", async () => {
    for (const now of [null, 8]) {
      const { runCommand, onRunSeedUsed } = renderRun(
        { command: "make deploy", nonce: 3, folder: "/worktree-a", dir: "/worktree-a", epoch: 7 },
        { path: "/worktree-a" },
        () => now,
      );
      await settle();
      expect(onRunSeedUsed).toHaveBeenCalled();
      expect(runCommand).not.toHaveBeenCalled();
      expect(container.textContent).toContain("Custom UI was paused before that command started");
      act(() => root.render(<></>));
    }
  });

  it("doesn't run an approved seed where no token can vouch for it", async () => {
    const { runCommand } = renderRun({ command: "make deploy", nonce: 4, folder: "p1", dir: "/project", epoch: 1 }, undefined);
    await settle();
    expect(runCommand).not.toHaveBeenCalled();
  });

  it("runs a plain /run seed as before, with no directory to insist on", async () => {
    const { runCommand } = renderRun({ command: "ls", nonce: 5 }, undefined);
    await settle();
    expect(runCommand).toHaveBeenCalledWith(target, "ls", undefined, undefined, undefined);
  });

  it("is wired in the app: the dialog names the directory, and the seed carries it and the epoch", () => {
    const app = readFileSync(join(process.cwd(), "src/renderer/app.tsx"), "utf8");
    const at = app.indexOf('case "run-command": {');
    const resolve = app.indexOf("resolved = await api?.resolveRunDir?.(activeTarget);", at);
    const refuse = app.indexOf("if (origin !== undefined && (resolved === undefined || resolved.pauseEpoch === null)) return;", at);
    const ask = app.indexOf("if (!(await allowed(action, dirResolved ?? dirAt))) return;", at);
    expect(resolve).toBeGreaterThan(at);
    expect(refuse).toBeGreaterThan(resolve);
    expect(ask).toBeGreaterThan(refuse);
    const epoch = app.indexOf("const approvedEpoch = token();", at);
    const seed = app.indexOf("...(resolved !== undefined ? { dir: resolved.dir, identity: resolved.identity } : {}),", at);
    expect(app).toContain("...(resolved !== undefined && resolved.pauseEpoch !== null ? { mainPauseEpoch: resolved.pauseEpoch } : {}),");
    expect(app).toContain("...(resolved !== undefined ? { dir: resolved.dir, identity: resolved.identity } : {}),");
    expect(ask).toBeGreaterThan(at);
    expect(epoch).toBeGreaterThan(ask);
    expect(seed).toBeGreaterThan(epoch);
    expect(app).toContain("...(origin !== undefined ? { epoch: approvedEpoch } : {}),");
    expect(app).toContain("liveUiToken={liveUiToken}");
  });
});

describe("permission-mode pickers", () => {
  function Window({ children }: { children: React.ReactNode }) {
    const shown = shieldLiveUi(stateWith([style]), useLiveUiShieldCount() > 0);
    useLiveUiStyle(shown);
    return <>{children}</>;
  }
  const css = () => document.getElementById(LIVE_UI_STYLE_ID)?.textContent;

  it("set custom CSS aside while the composer's mode menu is open, showing Klein's own labels", () => {
    Element.prototype.scrollIntoView ??= () => undefined;
    act(() =>
      root.render(
        <Window>
          <ModeMenu disabled={false} mode="ask" modes={undefined} provider="claude" onModeChange={vi.fn()} />
        </Window>,
      ),
    );
    expect(css()).toContain("--column");
    const trigger = container.querySelector<HTMLButtonElement>(".permission-trigger")!;
    act(() => trigger.click());
    expect(liveUiShieldHeld()).toBe(true);
    expect(css()).toBe("");
    // Klein's own wording for the most permissive mode, unstyled.
    expect(container.textContent).toContain("Full access");
    act(() => trigger.click());
    expect(liveUiShieldHeld()).toBe(false);
    expect(css()).toContain("--column");
  });

  it("set it aside while a shielded Select's list is open, and only those", () => {
    const options = [
      { value: "ask", label: "Ask" },
      { value: "full-auto", label: "Full auto" },
    ];
    const render = (shield: boolean) =>
      act(() =>
        root.render(
          <Window>
            <Select aria-label="Permission mode" options={options} shield={shield} value="ask" onChange={vi.fn()} />
          </Window>,
        ),
      );
    // jsdom draws nothing to scroll; the list scrolls its choice into view.
    Element.prototype.scrollIntoView ??= () => undefined;
    render(true);
    act(() => container.querySelector<HTMLButtonElement>("button")!.click());
    expect(liveUiShieldHeld()).toBe(true);
    expect(css()).toBe("");
    act(() => root.render(<></>));
    render(false);
    act(() => container.querySelector<HTMLButtonElement>("button")!.click());
    expect(liveUiShieldHeld()).toBe(false);
    expect(css()).toContain("--column");
  });

  it("include Settings' default mode and the Klein MCP key's highest mode", () => {
    const enabledShield = /(?:\s|\n)shield(?:\s*=\s*\{\s*true\s*\}|(?!\s*=)(?=[\s/>]))/;
    const settings = readFileSync(join(process.cwd(), "src/renderer/settings.tsx"), "utf8");
    const row = settings.indexOf('title="Permission for new chats"');
    expect(settings.slice(row, row + 300)).toMatch(/<Select\s+\{\.\.\.label\}\s+shield(?:\s*=\s*\{\s*true\s*\}|(?!\s*=)(?=[\s/>]))/);
    const mcp = readFileSync(join(process.cwd(), "src/renderer/mcp-host.tsx"), "utf8");
    expect(mcp).toMatch(/aria-label="Highest permission mode"\s+shield(?:\s*=\s*\{\s*true\s*\}|(?!\s*=)(?=[\s/>]))/);
    // Ensure the matcher itself rejects `shield={false}`, spaced `shield = {false}`, and dynamic expressions.
    expect(enabledShield.test('<Select shield={false} />')).toBe(false);
    expect(enabledShield.test('<Select shield = {false} />')).toBe(false);
    expect(enabledShield.test('<Select shield = { false } />')).toBe(false);
    expect(enabledShield.test('<Select shield={cond} />')).toBe(false);
    expect(enabledShield.test('<Select shield = {cond} />')).toBe(false);
    expect(enabledShield.test('<Select shield />')).toBe(true);
    expect(enabledShield.test('<Select shield={true} />')).toBe(true);
    expect(enabledShield.test('<Select shield = { true } />')).toBe(true);
  });

  it("are every Select offering a permission mode, and each of them is shielded", () => {
    // Recursively audit every .tsx file under src/renderer (including subdirectories):
    // any Select whose options are permission modes (MODE_LABELS / MODE_OPTIONS / full-auto) must pass enabled `shield`.
    const enabledShield = /(?:\s|\n)shield(?:\s*=\s*\{\s*true\s*\}|(?!\s*=)(?=[\s/>]))/;
    const walkTsx = (dir: string): string[] => {
      const files: string[] = [];
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) files.push(...walkTsx(full));
        else if (entry.isFile() && entry.name.endsWith(".tsx")) files.push(full);
      }
      return files;
    };
    const rootDir = join(process.cwd(), "src/renderer");
    const unshielded: string[] = [];
    let found = 0;
    for (const filePath of walkTsx(rootDir)) {
      const source = readFileSync(filePath, "utf8");
      for (const match of source.matchAll(/<Select\b[\s\S]*?\/>/g)) {
        const element = match[0];
        if (!/MODE_LABELS|MODE_OPTIONS|full-auto/.test(element)) continue;
        found += 1;
        if (!enabledShield.test(element)) unshielded.push(`${filePath}: ${element.slice(0, 80)}`);
      }
    }
    expect(found).toBe(2);
    expect(unshielded).toEqual([]);
  });
});

describe("shielded pickers, before anything is measured", () => {
  const options = [
    { value: "ask", label: "Ask" },
    { value: "full-auto", label: "Full auto" },
  ];
  /** Custom CSS kept the way the app keeps it, but nothing re-rendering it for the shield: that's on the shield. */
  function Styled({ children }: { children: React.ReactNode }) {
    useLiveUiStyle(stateWith([style]));
    return <>{children}</>;
  }
  const css = () => document.getElementById(LIVE_UI_STYLE_ID)?.textContent;
  /** What the custom stylesheet held each time something measured itself. */
  function watchMeasuring() {
    const seen: (string | undefined)[] = [];
    const real = Element.prototype.getBoundingClientRect;
    const spy = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      seen.push(css());
      return real.call(this);
    });
    return { seen, restore: () => spy.mockRestore() };
  }

  it("never change a shielded Select from its closed trigger; typing opens the list on the match", () => {
    Element.prototype.scrollIntoView ??= () => undefined;
    const onChange = vi.fn();
    act(() => root.render(<Select aria-label="Permission mode" options={options} shield value="ask" onChange={onChange} />));
    const trigger = container.querySelector<HTMLButtonElement>("button")!;
    act(() => {
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "f", bubbles: true, cancelable: true }));
    });
    expect(onChange).not.toHaveBeenCalled();
    expect(document.querySelector('[role="listbox"]')).not.toBeNull();
    expect(liveUiShieldHeld()).toBe(true);
    act(() => root.render(<></>));
    // An unshielded one still changes as a native select does.
    act(() => root.render(<Select aria-label="Sort" options={options} value="ask" onChange={onChange} />));
    act(() => {
      container.querySelector("button")!.dispatchEvent(new KeyboardEvent("keydown", { key: "f", bubbles: true, cancelable: true }));
    });
    expect(onChange).toHaveBeenCalledWith("full-auto");
  });

  it("clear the custom stylesheet before a shielded Select places its list, and put it back after", () => {
    Element.prototype.scrollIntoView ??= () => undefined;
    act(() =>
      root.render(
        <Styled>
          <Select aria-label="Permission mode" options={options} shield value="ask" onChange={vi.fn()} />
        </Styled>,
      ),
    );
    expect(css()).toContain("--column");
    const watch = watchMeasuring();
    const trigger = container.querySelector<HTMLButtonElement>("button")!;
    act(() => trigger.click());
    watch.restore();
    expect(watch.seen.length).toBeGreaterThan(0);
    expect(watch.seen.every((text) => text === "")).toBe(true);
    act(() => trigger.click());
    expect(css()).toContain("--column");
  });

  it("clear it before the composer's mode menu places itself, and put it back after", () => {
    Element.prototype.scrollIntoView ??= () => undefined;
    act(() =>
      root.render(
        <Styled>
          <ModeMenu disabled={false} mode="ask" modes={undefined} provider="claude" onModeChange={vi.fn()} />
        </Styled>,
      ),
    );
    const watch = watchMeasuring();
    const trigger = container.querySelector<HTMLButtonElement>(".permission-trigger")!;
    act(() => trigger.click());
    watch.restore();
    expect(watch.seen.length).toBeGreaterThan(0);
    expect(watch.seen.every((text) => text === "")).toBe(true);
    act(() => trigger.click());
    expect(css()).toContain("--column");
  });
});
