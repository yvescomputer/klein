// The window's side of Live UI's sandboxed frames (main/ui-frame.ts runs
// inside them), mirroring viz-frames.ts: one message listener for every
// klein-ui:// frame on the page. It answers a frame's hello with Klein's theme,
// the state the surface saved and where it is mounted; sizes the frame to its
// content; keeps what it saves; and hands the actions it asks for, checked, to
// whoever mounted it. A theme change reaches every frame as it happens.
//
// A frame is untrusted: its messages count only from its own opaque origin,
// it gets one handshake per load, and what it asks for is checked here, never
// on its word (it can claim a click it never had). Its prompts only prefill;
// its shell commands and links go to the host, which asks the user first.

import { useEffect, useRef } from "react";
import {
  uiFrameUrl,
  validateAction,
  type LiveUiConfirmRequest,
  type UiAction,
  type UiFrameContext,
  type UiFrameMessage,
  type UiFrameTheme,
  type UiHostMessage,
} from "../shared/live-ui.js";
import { frameTheme } from "./frame-theme.js";

const MIN_HEIGHT = 28;

export function currentUiTheme(): UiFrameTheme {
  return frameTheme("live-ui");
}

/**
 * The custom surface an action came from: every Live UI control passes one.
 * The host asks natively before a surface's command or link; a frame (whose
 * script can act without a click) also never sends a prompt by itself.
 */
export interface UiActionOrigin {
  surfaceId: string;
  /** How the user knows it: named in the confirmation. */
  title: string;
  /** From a sandboxed HTML frame rather than a native control. */
  fromFrame?: boolean;
}

/** Runs a Live UI action; frames pass where it came from. */
export type UiActionRunner = (action: UiAction, origin?: UiActionOrigin) => void;

/**
 * Whether custom UI may act, as a token: null while it's paused or shielded,
 * otherwise a number that grows each time it gets paused or shielded. Work
 * that waits on the user (a confirmation, a sequence) holds on to the token it
 * started with, and stops when that changes: a pause and resume in between
 * counts, even though custom UI is running again by then.
 */
export type LiveUiToken = () => number | null;

/** Actions the host only runs for a custom surface after the user agrees. */
export function needsConfirmation(action: UiAction): boolean {
  return (
    action.type === "run-command"
    || action.type === "open-url"
    // Sending, not prefilling: custom CSS could dress the button up as something else.
    || (action.type === "send-prompt" && action.submit === true)
  );
}

/**
 * The question Klein asks, in an OS dialog custom CSS can't reach, before
 * running a custom surface's privileged step; null when it needs none (not
 * from a custom surface, or nothing privileged). The command or link is the dialog's detail,
 * shown whole.
 */
export function frameConfirmation(
  action: UiAction,
  origin: UiActionOrigin | undefined,
  where: string,
): LiveUiConfirmRequest | null {
  if (origin === undefined || !needsConfirmation(action)) return null;
  const asker = `“${origin.title}”`;
  if (action.type === "run-command") {
    // The directory goes in the detail with the command: a long path is shown whole there, never cut off.
    return { title: "Run this command?", message: `${asker} wants to run a command.`, detail: `Directory: ${where}\n\n${action.command}`, confirmLabel: "Run" };
  }
  if (action.type === "open-url") {
    return { title: "Open external link?", message: `${asker} wants to open a link in your browser.`, detail: action.url, confirmLabel: "Open" };
  }
  if (action.type === "send-prompt") {
    return { title: "Send this prompt?", message: `${asker} wants to send a prompt to ${where}.`, detail: action.prompt, confirmLabel: "Send" };
  }
  return null;
}

/**
 * Whether to go ahead with a step: Klein's own chrome always may; a custom
 * surface's privileged step (a command, a link, a prompt it sends) only once
 * the user says yes in the OS dialog, and only if custom UI wasn't paused or
 * shielded meanwhile. Without a way
 * to ask (or if asking fails), the answer is no.
 */
export async function frameAllows(
  action: UiAction,
  origin: UiActionOrigin | undefined,
  where: string,
  confirm: ((request: LiveUiConfirmRequest) => Promise<boolean>) | undefined,
  /** The Live UI token (see LiveUiToken): null while paused or shielded. */
  token: LiveUiToken = () => 0,
): Promise<boolean> {
  const ask = frameConfirmation(action, origin, where);
  if (ask === null) return true;
  const start = token();
  if (confirm === undefined || start === null) return false;
  const yes = (await confirm(ask).catch(() => false)) === true;
  // Paused or shielded at any point while the OS dialog was up, even if over again by now: the yes no longer counts.
  return yes && token() === start;
}

/**
 * What a frame may ask for. Whatever it says about user activation, its
 * prompts only fill the composer, inside sequences too; shell commands and
 * links pass through, for the host to confirm (see needsConfirmation).
 */
export function guardFrameAction(input: unknown): UiAction | null {
  let action: UiAction;
  try {
    action = validateAction(input);
  } catch (error) {
    console.warn("klein: a custom UI frame asked for an invalid action.");
    return null;
  }
  const guard = (step: UiAction): UiAction =>
    step.type === "send-prompt" && step.submit === true ? { type: "send-prompt", prompt: step.prompt } : step;
  return action.type === "sequence" ? { type: "sequence", actions: action.actions.map(guard) } : guard(action);
}

interface FrameEntry {
  surfaceId: string;
  /** The surface's createdAt: a replacement under the same id is another instance, with its own state. */
  instance: number | undefined;
  slot: string;
  title: string;
  maxHeight: number;
  context: Omit<UiFrameContext, "surfaceId" | "slot">;
  /** This load has sent its ready; any later one is ignored until the src changes. */
  greeted: boolean;
  /** Init went out for this load: theme and context updates may follow, over `port`. */
  ready: boolean;
  /**
   * This load's own channel, handed over the moment it says ready: from then on the
   * frame is heard only here. A document that replaces it (a navigation) can't
   * reach the port, and Klein closes it on a new src, a reload, or unmount.
   */
  port: MessagePort | null;
  /** Loads seen for this src; a second one is the frame navigating or reloading itself. */
  loads: number;
  /** Reloaded itself under the same src: deaf and mute until React gives it a new one. */
  invalid: boolean;
  onAction: UiActionRunner;
  onClose: () => void;
  onFocusEdge: ((direction: "forward" | "backward") => void) | undefined;
}

const frames = new Map<HTMLIFrameElement, FrameEntry>();

function contextOf(entry: FrameEntry): UiFrameContext {
  return { surfaceId: entry.surfaceId, slot: entry.slot, ...entry.context };
}

function frameOf(source: MessageEventSource | null): [HTMLIFrameElement, FrameEntry] | undefined {
  if (source === null) return undefined;
  for (const pair of frames) if (pair[0].contentWindow === source) return pair;
  return undefined;
}

/** Ends this load's channel: nothing more is heard from it, or sent to it. */
function release(entry: FrameEntry): void {
  entry.port?.close();
  entry.port = null;
  entry.ready = false;
}

function resize(frame: HTMLIFrameElement, entry: FrameEntry, reported: unknown): void {
  const height = Math.min(entry.maxHeight, Math.max(MIN_HEIGHT, Math.ceil(Number(reported) || 0)));
  frame.style.height = `${height}px`;
  frame.dataset["sized"] = "true";
}

/** What a frame says over its port, once its load was greeted. */
function fromPort(frame: HTMLIFrameElement, entry: FrameEntry, port: MessagePort, raw: unknown): void {
  if (entry.port !== port || entry.invalid) return;
  const data = raw as UiFrameMessage | undefined;
  if (data === null || typeof data !== "object" || data.kleinUi !== 1) return;
  const origin: UiActionOrigin = { surfaceId: entry.surfaceId, title: entry.title, fromFrame: true };
  switch (data.type) {
    case "size":
      resize(frame, entry, data.height);
      return;
    case "state":
      void window.klein?.ui?.setSurfaceState(entry.surfaceId, data.state, entry.instance).catch(() => {
        console.warn("klein: custom UI couldn't save its state.");
      });
      return;
    case "action": {
      const action = guardFrameAction(data.action);
      if (action !== null) entry.onAction(action, origin);
      return;
    }
    case "close":
      entry.onClose();
      return;
    case "focus-edge":
      // Tab ran off the frame's first or last control: the host takes focus back.
      if (data.direction === "forward" || data.direction === "backward") entry.onFocusEdge?.(data.direction);
      return;
    case "open": {
      // A link the frame followed: the host asks before opening it in the browser.
      const action = guardFrameAction({ type: "open-url", url: data.href });
      if (action !== null) entry.onAction(action, origin);
      return;
    }
    case "error":
      console.warn("klein: custom UI reported an error.");
      return;
  }
}

let installed = false;
let lastTheme = "";

/** Starts listening to the page's Live UI frames; once is enough. */
export function ensureLiveUiFrameController(): void {
  if (installed) return;
  installed = true;
  // On the window, only the handshake: a frame's ready (once per load), and
  // what it reports before that (its size, errors). Everything after ready,
  // init included, travels over the load's own port (fromPort).
  window.addEventListener("message", (event: MessageEvent) => {
    const data = event.data as UiFrameMessage | undefined;
    if (data === null || typeof data !== "object" || data.kleinUi !== 1) return;
    // sandbox="allow-scripts" without allow-same-origin: a real frame's origin is always opaque.
    if (event.origin !== "null") return;
    const found = frameOf(event.source);
    if (found === undefined) return;
    const [frame, entry] = found;
    if (entry.invalid || entry.port !== null) return;
    switch (data.type) {
      case "ready": {
        if (entry.greeted) return;
        entry.greeted = true;
        // The load's own channel goes over at once, before anything is awaited:
        // from here on this document is heard only on it, and init travels on it.
        const channel = new MessageChannel();
        const port = channel.port1;
        entry.port = port;
        port.onmessage = (message: MessageEvent) => fromPort(frame, entry, port, message.data);
        frame.contentWindow?.postMessage({ kleinUi: 1, type: "attach" }, "*", [channel.port2]);
        const load = window.klein?.ui?.surfaceState(entry.surfaceId, entry.instance) ?? Promise.resolve(null);
        void load
          .catch(() => null)
          .then((state) => {
            // Reloaded, removed or replaced while the state was read: its port is gone, and so is this init.
            if (entry.port !== port || entry.invalid || !frame.isConnected || frames.get(frame) !== entry) return;
            entry.ready = true;
            port.postMessage({ kleinUi: 1, type: "init", theme: currentUiTheme(), state: state ?? null, context: contextOf(entry) } satisfies UiHostMessage);
          });
        return;
      }
      case "size":
        // It measures itself before it says ready; a height grants nothing.
        resize(frame, entry, data.height);
        return;
      case "error":
        console.warn("klein: custom UI reported an error.");
        return;
      default:
        // State, actions, closing, links, focus: only ever over the port.
        return;
    }
  });
  // The theme can change under the frames: a new palette, light to dark, a live token.
  const broadcast = () => {
    if (frames.size === 0) return;
    const theme = currentUiTheme();
    const text = JSON.stringify(theme);
    if (text === lastTheme) return;
    lastTheme = text;
    for (const entry of frames.values()) if (entry.ready) entry.port?.postMessage({ kleinUi: 1, type: "theme", theme } satisfies UiHostMessage);
  };
  let pending = 0;
  const soon = () => {
    if (pending) return;
    pending = requestAnimationFrame(() => {
      pending = 0;
      broadcast();
    });
  };
  const watch = { attributes: true, attributeFilter: ["style", "class", "data-theme", "data-mode"] };
  new MutationObserver(soon).observe(document.documentElement, watch);
  new MutationObserver(soon).observe(document.body, watch);
  // Live CSS can change a token without touching an attribute.
  new MutationObserver(soon).observe(document.head, { childList: true, subtree: true, characterData: true });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", soon);
  lastTheme = JSON.stringify(currentUiTheme());
}

/** A sandboxed klein-ui:// frame showing one surface's HTML. */
export function LiveUiFrame({
  surfaceId,
  slot,
  revision,
  instance,
  title,
  initialHeight,
  maxHeight = 760,
  context,
  onAction,
  onClose,
  onFocusEdge,
}: {
  surfaceId: string;
  slot: string;
  /** Changes only when the surface's HTML does (uiContentHash), so the frame loads it again. */
  revision: number | string;
  /** The surface's createdAt, so its saved state is only ever its own (main checks it). */
  instance?: number;
  title: string;
  initialHeight?: number;
  maxHeight?: number;
  context?: { projectName?: string; chatTitle?: string };
  onAction: UiActionRunner;
  onClose: () => void;
  /** Tab or Shift+Tab left the frame's content (dialogs: put focus back in the dialog). */
  onFocusEdge?: (direction: "forward" | "backward") => void;
}) {
  const ref = useRef<HTMLIFrameElement>(null);
  const entry = useRef<FrameEntry>({
    surfaceId,
    slot,
    title,
    maxHeight,
    context: {},
    instance,
    greeted: false,
    ready: false,
    loads: 0,
    invalid: false,
    port: null,
    onAction,
    onClose,
    onFocusEdge,
  });
  const projectName = context?.projectName;
  const chatTitle = context?.chatTitle;
  // The latest of everything, for messages arriving between renders.
  Object.assign(entry.current, {
    surfaceId,
    instance,
    onFocusEdge,
    slot,
    title,
    maxHeight,
    onAction,
    onClose,
    context: {
      ...(projectName !== undefined ? { projectName } : {}),
      ...(chatTitle !== undefined ? { chatTitle } : {}),
    },
  });

  useEffect(() => {
    ensureLiveUiFrameController();
    const frame = ref.current;
    if (frame === null) return undefined;
    const current = entry.current;
    frames.set(frame, current);
    return () => {
      release(current);
      frames.delete(frame);
    };
  }, []);

  // A new load (mount, or a new src) starts the handshake again, once.
  useEffect(() => {
    release(entry.current);
    entry.current.greeted = false;
    entry.current.loads = 0;
    entry.current.invalid = false;
    delete ref.current?.dataset["invalid"];
  }, [surfaceId, revision, instance]);

  // Where it is mounted moved on (another chat, another project): tell it.
  useEffect(() => {
    if (!entry.current.ready) return;
    entry.current.port?.postMessage({ kleinUi: 1, type: "context", context: contextOf(entry.current) } satisfies UiHostMessage);
  }, [projectName, chatTitle]);

  const start = Math.min(maxHeight, Math.max(MIN_HEIGHT, initialHeight ?? MIN_HEIGHT));
  return (
    <iframe
      className="live-ui-frame"
      data-surface-id={surfaceId}
      onLoad={(event) => {
        // One load per src. Another under the same src means the frame navigated
        // or reloaded itself: whatever runs there now isn't what Klein served.
        const current = entry.current;
        current.loads += 1;
        if (current.loads > 1 && !current.invalid) {
          current.invalid = true;
          release(current);
          event.currentTarget.dataset["invalid"] = "true";
          console.warn("klein: custom UI reloaded itself. Ignoring it until its content changes.");
        }
      }}
      ref={ref}
      // Scripts, nothing else: no same origin, no popups, no navigating Klein.
      sandbox="allow-scripts"
      src={uiFrameUrl(surfaceId, revision)}
      style={{ height: start, maxHeight }}
      title={title}
    />
  );
}
