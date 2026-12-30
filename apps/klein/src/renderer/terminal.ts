import { FitAddon } from "@xterm/addon-fit";
import { Terminal, type ITheme } from "@xterm/xterm";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { MachineCalls, TerminalDestination } from "../shared/machines.js";
import { cleanMessage } from "./machine-status.js";

type Shell = MachineCalls["terminal.open"]["result"];

const theme = {
  background: "#0c0d10", foreground: "#e6e9ef", cursor: "#f0f3fa", cursorAccent: "#121318",
  selectionBackground: "#34599e", black: "#292c33", brightBlack: "#8f96a5",
  red: "#ff858a", green: "#7bdda0", yellow: "#eecb78", blue: "#85b2ff",
  magenta: "#c69bff", cyan: "#76d8eb", white: "#dce0ea",
  brightRed: "#ffa8ab", brightGreen: "#99e7b7", brightYellow: "#ffe096",
  brightBlue: "#a5c6ff", brightMagenta: "#dbbbff", brightCyan: "#97e9f9", brightWhite: "#ffffff",
};

type Status = { shell?: Shell; end?: { error?: string; code?: number } };
export type TerminalSessions = Map<string, ReturnType<typeof connectTerminal>>;

export interface TerminalCache {
  sessions: TerminalSessions;
  sessionKey: string;
}

function panelTheme(): ITheme {
  const style = getComputedStyle(document.documentElement);
  const color = (name: string) => style.getPropertyValue("--" + name).trim();
  const foreground = color("foreground"), background = color("background");
  const palette = {
    red: color("p-rose"), green: color("p-green"), yellow: color("p-amber"),
    blue: color("p-blue"), magenta: color("p-violet"), cyan: color("p-teal"),
  };
  return {
    background, foreground, cursor: foreground, cursorAccent: background,
    selectionBackground: color("accent") + "66", brightBlack: color("muted"), ...palette,
    brightRed: palette.red, brightGreen: palette.green, brightYellow: palette.yellow,
    brightBlue: palette.blue, brightMagenta: palette.magenta, brightCyan: palette.cyan,
  };
}

/** The PTY and xterm's parser, scrollback and screen stay together, even
 * while the panel is hidden. Only the mounted view receives status changes. */
function connectTerminal(host: HTMLElement, destination: TerminalDestination) {
  const element = document.createElement("div");
  element.className = "terminal-screen";
  host.append(element);
  const panel = "target" in destination || destination.chatId !== undefined;
  const state: Status = {};
  const view: { update?: (state: Status) => void; focusControls?: () => void } = {};
  const term = new Terminal({
    theme: panel ? panelTheme() : theme, fontFamily: getComputedStyle(element).getPropertyValue("--mono"),
    fontSize: 13, lineHeight: 1.25, fontWeightBold: 650, cursorBlink: true,
    scrollback: 5000, screenReaderMode: true, disableStdin: true,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(element);
  const updateTheme = () => { term.options.theme = panelTheme(); };
  const mode = matchMedia("(prefers-color-scheme: dark)");
  const colors = new MutationObserver(updateTheme);
  if (panel) {
    colors.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "data-theme-overrides"] });
    mode.addEventListener("change", updateTheme);
  }
  const api = window.klein.machines;
  let id: string | undefined;
  let stopped = false;
  const release = () => {
    stopped = true;
    if (id) void api.call("terminal.close", { id }).catch(() => {});
    id = undefined;
  };
  const fail = (error: unknown) => {
    if (stopped) return;
    term.options.disableStdin = true;
    release();
    state.end = { error: cleanMessage(error) };
    view.update?.({ ...state });
  };
  const resize = () => {
    if (element.clientWidth && element.clientHeight) fit.fit();
  };
  const observer = new ResizeObserver(resize);
  observer.observe(element);
  term.onResize(({ cols, rows }) => {
    if (id) void api.call("terminal.resize", { id, cols, rows }).catch(fail);
  });

  // Clipboard access is a user gesture. Never let a remote escape sequence
  // fetch or replace the local clipboard. Chromium handles native paste.
  term.parser.registerOscHandler(52, () => true);
  term.attachCustomKeyEventHandler((event) => {
    if (event.type !== "keydown") return true;
    if (event.shiftKey && event.key === "Escape") {
      event.preventDefault();
      view.focusControls?.();
      return false;
    }
    if (event.metaKey || (event.ctrlKey && event.shiftKey)) {
      if (event.key.toLowerCase() === "v") return false;
      if (event.key.toLowerCase() === "c") {
        event.preventDefault();
        if (term.hasSelection()) void navigator.clipboard.writeText(term.getSelection()).catch(() => {});
        return false;
      }
    }
    return true;
  });

  // Coalesce keystrokes while a write is in flight. Keep a paste ordered
  // across the wire without dividing a surrogate pair between packets.
  let writing = false;
  let pending = "";
  const flush = async () => {
    writing = true;
    while (id && pending) {
      let size = Math.min(pending.length, 32 * 1024);
      if (size < pending.length && /[\uD800-\uDBFF]/.test(pending[size - 1]!)) size--;
      const data = pending.slice(0, size);
      pending = pending.slice(size);
      await api.call("terminal.write", { id, data });
    }
    writing = false;
  };
  term.onData((data) => {
    if (!id) return;
    pending += data;
    if (!writing) void flush().catch(fail);
  });

  const connect = async () => {
    await document.fonts.ready;
    if (stopped) return;
    resize();
    const cols = term.cols, rows = term.rows;
    const session = await api.call("terminal.open", { ...destination, cols, rows });
    id = session.id;
    if (stopped) return release();
    if (cols !== term.cols || rows !== term.rows) {
      await api.call("terminal.resize", { id, cols: term.cols, rows: term.rows });
      if (stopped) return;
    }
    state.shell = session;
    view.update?.({ ...state });
    term.options.disableStdin = false;
    while (!stopped) {
      const { data, exitCode } = await api.call("terminal.read", { id: session.id });
      if (stopped) return;
      if (exitCode !== undefined) {
        // The host has already dropped its handle. Keep the last bytes
        // selectable without sending more input or resizes.
        term.options.disableStdin = true;
        id = undefined;
      }
      // Waiting for xterm's parser gives a fast producer backpressure.
      if (data) await new Promise<void>((done) => term.write(data, done));
      if (exitCode !== undefined && !stopped) {
        stopped = true;
        state.end = { code: exitCode };
        view.update?.({ ...state });
      }
    }
  };
  void connect().catch(fail);
  const dispose = () => {
    release();
    observer.disconnect();
    colors.disconnect();
    mode.removeEventListener("change", updateTheme);
    element.remove();
    term.dispose();
  };
  return { element, term, view, state, dispose, resize };
}

export function useTerminal(
  destination: TerminalDestination,
  { cache, visible = true }: { cache?: TerminalCache; visible?: boolean },
) {
  const viewport = useRef<HTMLDivElement>(null);
  const clear = useRef<HTMLButtonElement>(null);
  const terminal = useRef<Terminal>();
  const [status, setStatus] = useState<Status>({});
  const [attempt, restart] = useState(0);
  const [focused, setFocused] = useState(false);
  const { sessions, sessionKey } = cache ?? {};
  const key = sessionKey ?? ("connectionId" in destination ? destination.connectionId : undefined);

  useLayoutEffect(() => {
    const host = viewport.current!;
    const cached = sessionKey !== undefined ? sessions?.get(sessionKey) : undefined;
    const session = cached ?? connectTerminal(host, destination);
    if (cached) {
      host.append(session.element);
      session.resize();
    }
    if (sessionKey !== undefined) sessions?.set(sessionKey, session);
    terminal.current = session.term;
    session.view.focusControls = () => clear.current?.focus();
    session.view.update = setStatus;
    setStatus({ ...session.state });
    return () => {
      delete session.view.update;
      delete session.view.focusControls;
      terminal.current = undefined;
      session.term.blur();
      session.element.remove();
      if (!cache || cache.sessions.get(cache.sessionKey) !== session) session.dispose();
    };
    // A draft becoming a chat in the same folder keeps its shell.
  }, [key, sessions, attempt]);

  useEffect(() => {
    if (!visible || !focused) return;
    window.klein.captureComputerKeys(true);
    return () => window.klein.captureComputerKeys(false);
  }, [visible, focused]);

  const retry = () => {
    if (cache) cache.sessions.delete(cache.sessionKey);
    restart(attempt + 1);
  };
  const events = {
    onFocus: () => setFocused(true),
    onBlur: () => setFocused(false),
    onKeyDown: (event: React.KeyboardEvent) => event.stopPropagation(),
    onKeyUp: (event: React.KeyboardEvent) => event.stopPropagation(),
  };
  return { ...status, viewport, clear, terminal, retry, events };
}
