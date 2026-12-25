// The Computer pane: a chat's agent desktop, live, in the side panel. It
// shows what the agent sees and does (its cursor, a ripple where it clicks,
// the window or element it acts on, in the Omarchy theme's accent), what
// state it is in, and the controls: Pause, Stop, Take over / Hand back,
// Pop out / Send back. Under the view, what the agent did in plain words.
//
// Taking over makes the view interactive: the pointer and keys over it go to
// the agent desktop's own seat (klein-input and wtype in main). The user's
// real cursor and keyboard focus stay theirs; focus stays on Klein. Popping
// out also gives the user control (their own pointer and keyboard reach the
// desktop on their workspace); the view then only watches.
//
// On macOS there is no agent desktop: the agent works in the user's own apps,
// and the view shows the window it works in (the helper's capture of just
// that window) with its cursor where it last clicked. Take over and Pop out
// are not there; the user simply uses the app.

import { Facts } from "./facts.js";
import { Button, IconButton, SelectField } from "./controls.js";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { CircleStop, Ellipsis, Hand, Monitor, MonitorUp, Pause, Play, PictureInPicture2, ShieldAlert } from "./icons/index.js";
import { WATCH_WORKSPACES } from "@klein-kit/computer/settings";
import type { ChatComputerState, ComputerAction, ComputerFrame, ComputerInput, ComputerState } from "../shared/ipc.js";
import { ContextMenu } from "./menu.js";
import type { MenuItem } from "./menu.js";

function message(error: unknown): string {
  return error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(error);
}

/** The chat's agent works in the user's own Mac apps (no agent desktop). */
function onMac(state?: ChatComputerState): boolean {
  return state?.desktop?.id === "mac" || document.body.dataset["platform"] === "darwin";
}

/** The state pill: what the agent is doing, in a word or two. */
function computerStatus(state: ChatComputerState | undefined): { label: string; tone: "busy" | "waiting" | "paused" | "stopped" | "user" | "idle" } {
  if (!state) return { label: "Not started", tone: "idle" };
  if (state.stopped) return { label: "Stopped", tone: "stopped" };
  if (state.control === "user") return { label: "You have control", tone: "user" };
  if (state.waiting) return { label: "Waiting for you", tone: "waiting" };
  if (state.paused) return { label: "Paused", tone: "paused" };
  if (state.busy) return { label: "Working", tone: "busy" };
  return { label: state.desktop || state.pairedTargets?.length ? "Idle" : "Starting", tone: "idle" };
}

/**
 * The latest frame of `chatId`'s desktop as an object URL, with the desktop
 * size and the agent's pointer that came with it. The previous URL is freed
 * once the next one has replaced it.
 */
function useComputerFrame(chatId: string | undefined) {
  const [frame, setFrame] = useState<{ url: string; width: number; height: number; pointer?: { x: number; y: number } } | null>(null);
  useEffect(() => {
    setFrame(null);
    if (chatId === undefined) return;
    let current: string | undefined;
    const off = window.klein.onComputerFrame((next: ComputerFrame) => {
      if (next.chatId !== chatId) return;
      const url = URL.createObjectURL(new Blob([next.image as Uint8Array<ArrayBuffer>], { type: "image/jpeg" }));
      const previous = current;
      current = url;
      setFrame({ url, width: next.width, height: next.height, ...(next.pointer ? { pointer: next.pointer } : {}) });
      // One frame later: the <img> has switched to the new URL by then.
      if (previous) window.setTimeout(() => URL.revokeObjectURL(previous), 1000);
    });
    return () => {
      off();
      if (current) {
        const last = current;
        window.setTimeout(() => URL.revokeObjectURL(last), 1000);
      }
    };
  }, [chatId]);
  return frame;
}

const BUTTONS = ["left", "middle", "right", "back", "forward"] as const;

/** A mark on the live view that fades after a moment: a click ripple or a highlight box. */
interface Mark {
  id: number;
  point?: { x: number; y: number };
  rect?: { x: number; y: number; width: number; height: number };
}

let nextMark = 1;

/**
 * Resume for one chat, from its strip or its pane. During Stop All that is
 * lifted first (the chat was stopped with every other); the chat's own Stop
 * or Pause, if it has one as well, goes too.
 */
async function resumeChat(chatId: string, allStopped: boolean): Promise<void> {
  if (allStopped) await window.klein.resumeComputer();
  await window.klein.resumeComputer(chatId);
}

/** Default to the latest observation. Request live captures only while
 * explicitly watching a separately approved session. */
function PairedPreview({ chatId, target }: { chatId: string; target: NonNullable<ChatComputerState["pairedTargets"]>[number] }) {
  const [image, setImage] = useState<string>();
  const [viewer, setViewer] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const { id, previewAt } = target;
  useEffect(() => {
    if (viewer) return;
    let active = true;
    if (previewAt !== undefined) {
      void window.klein.pairedComputerPreview(chatId, id).then(
        (data) => { if (active) setImage(data); },
        () => { if (active) setImage(undefined); },
      );
    } else setImage(undefined);
    return () => { active = false; };
  }, [chatId, id, previewAt, viewer]);

  // A view grant belongs to this explicit request. Never automatically
  // re-request it on reconnection, navigation or returning to this pane.
  useEffect(() => {
    if (!viewer) return;
    let active = true;
    let timer: number | undefined;
    const stop = (reason?: string) => {
      setViewer(undefined);
      setImage(undefined);
      setNotice(reason);
    };
    const visibility = () => { if (document.hidden) stop(); };
    const view = async (action: "begin" | "frame") => {
      try {
        const result = await window.klein.pairedComputerView(chatId, id, viewer, action);
        if (!active) return;
        if (result.state === "denied") return stop("Live view declined or already in use.");
        if (result.state === "ended") return stop("Live view ended.");
        if (action === "begin") {
          if (result.state !== "active") return stop("Live view is unavailable right now.");
          void view("frame");
          return;
        }
        setImage(result.image);
        setNotice(result.state === "hidden" ? "Live view paused" : result.image ? undefined : "Waiting for a window…");
        timer = window.setTimeout(() => void view("frame"), result.image ? 400 : 1000);
      } catch (error) {
        if (active) stop(message(error));
      }
    };
    document.addEventListener("visibilitychange", visibility);
    void view("begin");
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", visibility);
      window.clearTimeout(timer);
      void window.klein.pairedComputerView(chatId, id, viewer, "end").catch(() => {});
    };
  }, [chatId, id, viewer]);

  const label = viewer ? "Live view" : "Last observation";
  return (
    <figure className="computer-paired-preview">
      {image ? (
        <img src={`data:image/jpeg;base64,${image}`} alt={`${label} from ${target.label}`} />
      ) : (
        <div className="computer-empty">
          <Monitor size={20} />
          <span>{target.approved ? target.label : "Waiting for connection approval"}</span>
          {!viewer && <small>{target.approved ? "The next screenshot the agent receives will appear here." : "Both desktops need to approve Computer Use."}</small>}
        </div>
      )}
      <figcaption>
        <span>{notice ?? (viewer ? "Live view" : previewAt !== undefined && <Facts text={`Last observation · ${new Date(previewAt).toLocaleTimeString()}`} />)}</span>
        {viewer ? (
          <Button size="sm" onClick={() => { setViewer(undefined); setImage(undefined); setNotice(undefined); }}>Stop watching</Button>
        ) : target.desktop && target.approved && (
          <Button size="sm" onClick={() => {
            setImage(undefined);
            setNotice("Waiting for live view approval…");
            setViewer(crypto.randomUUID());
          }}>Watch live</Button>
        )}
      </figcaption>
    </figure>
  );
}

export function ComputerPane({
  chatId,
  state,
  allStopped,
  watchWorkspace,
  stalled,
  suspended,
  onPickWorkspace,
}: {
  chatId: string;
  state: ChatComputerState | undefined;
  /** Every chat was stopped at once (Super+Shift+Esc, Stop all): Resume lifts that as well as this chat's own stop. */
  allStopped: boolean;
  /** The workspace Pop out goes to, or null when none is chosen. */
  watchWorkspace: number | null;
  /** Why no frames come, when they do not. */
  stalled: string | undefined;
  /** macOS: apps Klein stopped acting on because an action took the user's focus. */
  suspended?: ComputerState["suspended"];
  onPickWorkspace: (workspace: number) => void;
}) {
  const frame = useComputerFrame(chatId);
  const [log, setLog] = useState<ComputerAction[]>([]);
  const [marks, setMarks] = useState<Mark[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [focused, setFocused] = useState(false);
  const viewRef = useRef<HTMLDivElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const handBackRef = useRef<HTMLButtonElement>(null);
  const desktop = state?.desktop;
  const control = state?.control === "user" && desktop !== undefined;
  const [selected, setSelected] = useState<string>();
  const paired = state?.pairedTargets ?? [];
  const remote = control ? undefined : paired.find((entry) => entry.id === selected) ?? (!desktop ? paired[0] : undefined);
  /** Input over the view goes to the desktop: taken over here, not popped out. */
  const interactive = control && desktop?.poppedOut === undefined;
  const status = computerStatus(state);
  const mac = onMac(state);
  const size = desktop ? { width: desktop.width, height: desktop.height } : frame ? { width: frame.width, height: frame.height } : undefined;

  const act = useCallback((work: Promise<unknown>) => {
    setError(null);
    work.catch((failure: unknown) => setError(message(failure)));
  }, []);

  // The log: what was there when the pane opened, then every new action.
  useEffect(() => {
    let cancelled = false;
    setLog([]);
    void window.klein.computerLog(chatId).then((entries) => {
      if (!cancelled) setLog((current) => [...entries, ...current.filter((entry) => !entries.some((old) => old.at === entry.at && old.tool === entry.tool))]);
    });
    const off = window.klein.onComputer((event) => {
      if (event.type !== "action" || event.action.chatId !== chatId) return;
      const { action } = event;
      setLog((current) => [...current, action].slice(-200));
      if (action.point || action.rect) {
        const mark: Mark = { id: nextMark++, ...(action.point ? { point: action.point } : {}), ...(action.rect ? { rect: action.rect } : {}) };
        setMarks((current) => [...current, mark]);
        window.setTimeout(() => setMarks((current) => current.filter((entry) => entry.id !== mark.id)), 650);
      }
    });
    return () => {
      cancelled = true;
      off();
    };
  }, [chatId]);

  // Follow the log while it is scrolled to its end.
  useLayoutEffect(() => {
    const element = logRef.current;
    if (element && element.scrollHeight - element.scrollTop - element.clientHeight < 48) element.scrollTop = element.scrollHeight;
  }, [log]);

  // ---- Taking over: the view's pointer and keys go to the agent desktop -----------

  const send = useCallback((input: ComputerInput) => window.klein.computerInput(chatId, input), [chatId]);

  /** A point on the view, in desktop pixels. */
  const toDesktop = useCallback(
    (clientX: number, clientY: number) => {
      const element = viewRef.current;
      if (!element || !size) return undefined;
      const box = element.getBoundingClientRect();
      return {
        x: Math.max(0, Math.min(size.width - 1, Math.round(((clientX - box.left) / box.width) * size.width))),
        y: Math.max(0, Math.min(size.height - 1, Math.round(((clientY - box.top) / box.height) * size.height))),
      };
    },
    [size?.width, size?.height],
  );

  // Moves at most once a frame, the last one winning.
  const pendingMove = useRef<{ x: number; y: number } | null>(null);
  const moveFrame = useRef<number | undefined>(undefined);
  const queueMove = (point: { x: number; y: number }) => {
    pendingMove.current = point;
    moveFrame.current ??= window.requestAnimationFrame(() => {
      moveFrame.current = undefined;
      const next = pendingMove.current;
      pendingMove.current = null;
      if (next) send({ type: "move", ...next });
    });
  };
  const flushMove = () => {
    if (moveFrame.current !== undefined) window.cancelAnimationFrame(moveFrame.current);
    moveFrame.current = undefined;
    const next = pendingMove.current;
    pendingMove.current = null;
    if (next) send({ type: "move", ...next });
  };

  // The wheel needs a non-passive listener to keep the page from scrolling.
  useEffect(() => {
    const element = viewRef.current;
    if (!element || !interactive) return;
    let carry = 0;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      // Pixels (trackpads) add up to steps; a mouse wheel notch is one step.
      carry += event.deltaMode === 0 ? event.deltaY / 50 : event.deltaY;
      const steps = Math.trunc(carry);
      if (steps === 0) return;
      carry -= steps;
      const point = toDesktop(event.clientX, event.clientY);
      if (point) {
        pendingMove.current = point;
        flushMove();
      }
      send({ type: "scroll", dx: 0, dy: Math.max(-10, Math.min(10, steps)) });
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [interactive, toDesktop, send]);

  // Taking over focuses the view, so the keys go there at once.
  useEffect(() => {
    if (interactive) viewRef.current?.focus();
  }, [interactive]);

  // Buttons held on the desktop: let go of when the browser takes the pointer away (no pointerup comes then).
  const pressed = useRef(new Set<(typeof BUTTONS)[number]>());
  const releaseAll = () => {
    for (const button of pressed.current) send({ type: "up", button });
    pressed.current.clear();
  };
  useEffect(() => {
    if (!interactive) pressed.current.clear();
  }, [interactive]);

  // While the view has the keys, Klein's own menu shortcuts let them through too.
  const capturing = interactive && focused;
  useEffect(() => {
    if (!capturing) return;
    window.klein.captureComputerKeys(true);
    return () => window.klein.captureComputerKeys(false);
  }, [capturing]);

  const handlers = interactive
    ? {
        tabIndex: 0,
        onPointerMove: (event: React.PointerEvent) => {
          const point = toDesktop(event.clientX, event.clientY);
          if (point) queueMove(point);
        },
        onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => {
          event.preventDefault();
          event.currentTarget.focus();
          event.currentTarget.setPointerCapture(event.pointerId);
          const point = toDesktop(event.clientX, event.clientY);
          if (point) {
            pendingMove.current = point;
            flushMove();
          }
          const button = BUTTONS[event.button];
          if (button) {
            pressed.current.add(button);
            send({ type: "down", button });
          }
        },
        onPointerUp: (event: React.PointerEvent<HTMLDivElement>) => {
          flushMove();
          const button = BUTTONS[event.button];
          if (button) {
            pressed.current.delete(button);
            send({ type: "up", button });
          }
        },
        onPointerCancel: releaseAll,
        onLostPointerCapture: releaseAll,
        onContextMenu: (event: React.MouseEvent) => event.preventDefault(),
        onKeyDown: (event: React.KeyboardEvent) => {
          // Keep Tab and Escape usable inside the desktop. Reserve one way back to Klein.
          event.preventDefault();
          event.stopPropagation();
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape" && event.ctrlKey && event.altKey) {
            handBackRef.current?.focus();
            return;
          }
          send({
            type: "key",
            key: { key: event.key, code: event.code, ctrl: event.ctrlKey, alt: event.altKey, shift: event.shiftKey, meta: event.metaKey },
          });
        },
        onKeyUp: (event: React.KeyboardEvent) => {
          event.preventDefault();
          event.stopPropagation();
        },
        onFocus: () => setFocused(true),
        onBlur: () => setFocused(false),
      }
    : {};

  // ---- Controls --------------------------------------------------------------------

  const popOut = (event: React.MouseEvent) => {
    if (desktop?.poppedOut !== undefined) return act(window.klein.sendBackComputer(chatId));
    if (watchWorkspace !== null) return act(window.klein.popOutComputer(chatId));
    pickWorkspace((event.currentTarget as HTMLElement).getBoundingClientRect());
  };

  /** The user picks the workspace to pop out to here, and it is remembered. */
  const pickWorkspace = (box: DOMRect) => {
    setMenu({
      x: box.left,
      y: box.bottom + 4,
      items: [
        { label: "Show it on your workspace…", disabled: true, onSelect: () => {} },
        ...WATCH_WORKSPACES.map((workspace) => ({
          label: `Workspace ${workspace}`,
          onSelect: () => {
            onPickWorkspace(workspace);
            act(window.klein.popOutComputer(chatId, workspace));
          },
        })),
      ],
    });
  };

  const more = (event: React.MouseEvent) => {
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    setMenu({
      x: box.right - 220,
      y: box.bottom + 4,
      items: [
        // The one it goes to is remembered, so changing it is here.
        ...(watchWorkspace !== null && !mac && !remote && desktop?.poppedOut === undefined
          ? [{ label: "Pop out to another workspace…", disabled: !desktop, onSelect: () => pickWorkspace(box) }]
          : []),
        ...(mac ? [] : [{ label: "Stop and close the desktop", danger: true, disabled: !desktop, onSelect: () => act(window.klein.stopComputer(chatId, true)) }]),
        { label: "Open the audit log", onSelect: () => act(window.klein.openComputerAudit()) },
      ],
    });
  };

  const apps = [...new Set((desktop?.windows ?? []).map((window) => window.app).filter((app): app is string => !!app))];
  const pointer = frame?.pointer;

  return (
    <div className="computer-pane">
      <div className="computer-pane-head">
        <Monitor size={14} />
        {paired.length > 0 ? (
          <SelectField
            aria-label="Computer to watch"
            disabled={control}
            value={remote?.id ?? ""}
            onChange={(event) => setSelected(event.target.value)}
          >
            {desktop && <option value="">This computer</option>}
            {paired.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
          </SelectField>
        ) : <span className="computer-pane-title">{mac ? "Your apps" : "Agent desktop"}</span>}
        {remote && <span className="computer-chip">{remote.tool.replaceAll("_", " ")}</span>}
        {!remote && apps.length > 0 && (
          <span className="computer-pane-apps">
            {apps.map((app) => (
              <span className="computer-chip" key={app}>
                {app}
              </span>
            ))}
          </span>
        )}
        <span className="computer-pill" role="status" data-tone={status.tone}>
          <span className="computer-pill-dot" />
          {status.label}
        </span>
      </div>

      <div className="computer-stage">
        {remote ? <PairedPreview chatId={chatId} key={JSON.stringify([chatId, remote.id])} target={remote} /> : desktop || frame ? (
          <div
            aria-label={interactive ? "Agent desktop. Press Control Alt Escape to focus Klein controls." : mac ? "The window the agent works in, live" : "The agent desktop, live"}
            className="computer-view"
            data-control={interactive ? "true" : "false"}
            data-focused={focused ? "true" : "false"}
            ref={viewRef}
            role={interactive ? "application" : "img"}
            style={size ? { aspectRatio: `${size.width} / ${size.height}` } : undefined}
            {...handlers}
          >
            {frame && <img alt="" className="computer-frame" draggable={false} src={frame.url} />}
            {size &&
              marks.map((mark) => (
                <span key={mark.id}>
                  {mark.rect && (
                    <span
                      className="computer-highlight"
                      style={{
                        left: `${(mark.rect.x / size.width) * 100}%`,
                        top: `${(mark.rect.y / size.height) * 100}%`,
                        width: `${(mark.rect.width / size.width) * 100}%`,
                        height: `${(mark.rect.height / size.height) * 100}%`,
                      }}
                    />
                  )}
                  {mark.point && (
                    <span
                      className="computer-ripple"
                      style={{ left: `${(mark.point.x / size.width) * 100}%`, top: `${(mark.point.y / size.height) * 100}%` }}
                    />
                  )}
                </span>
              ))}
            {size && pointer && !interactive && (
              <svg
                aria-hidden="true"
                className="computer-cursor"
                height="20"
                style={{ left: `${(pointer.x / size.width) * 100}%`, top: `${(pointer.y / size.height) * 100}%` }}
                viewBox="0 0 16 20"
                width="16"
              >
                <path d="M1 1 L1 16 L5 12 L8 19 L11 18 L8 11 L14 11 Z" />
              </svg>
            )}
            {!frame && <div className="computer-view-note">{mac ? "Looking at the window…" : "Connecting to the agent desktop…"}</div>}
            {stalled !== undefined && <div className="computer-view-badge">{stalled}</div>}
            {interactive && <div className="computer-view-badge" data-tone="user">{focused ? <Facts text="Keys go to the desktop · Ctrl+Alt+Esc returns to Klein" /> : "Focus the desktop to type into it"}</div>}
            {desktop?.poppedOut !== undefined && (
              <div className="computer-view-badge" data-tone="user">
                Popped out to workspace {desktop.poppedOut}: the agent waits until you send it back
              </div>
            )}
          </div>
        ) : (
          <div className="computer-empty">
            <Monitor size={20} />
            {mac ? (
              <>
                <span>The agent has not used an app in this chat yet.</span>
                <small>It works in your own apps in the background, and asks before it uses each one. In the app you're using it waits until you pause, and it never moves your pointer: its own blue cursor shows where it acts. The window it works in shows here.</small>
              </>
            ) : (
              <>
                <span>No agent desktop in this chat yet.</span>
                <small>It starts when the agent opens an app, on a private screen of its own. It never uses your cursor, keyboard or windows.</small>
              </>
            )}
          </div>
        )}
      </div>

      <div className="computer-controls" role="group" aria-label="Computer controls">
        {state?.stopped || state?.paused ? (
          <Button size="sm" onClick={() => act(resumeChat(chatId, allStopped))} title="Let the agent go on">
            <Play size={12} /> Resume
          </Button>
        ) : (
          <Button size="sm" disabled={!state} onClick={() => act(window.klein.pauseComputer(chatId))} title="The agent finishes this step and waits">
            <Pause size={12} /> Pause
          </Button>
        )}
        <Button
          size="sm"
          disabled={!state || state.stopped}
          onClick={() => act(window.klein.stopComputer(chatId))}
          title={paired.length ? "Stop this chat on all computers and end paired access" : "End the agent's computer use in this chat now (its desktop stays)"}
        >
          <CircleStop size={12} /> Stop
        </Button>
        {remote && (
          <Button
            size="sm"
            onClick={() => act(window.klein.endPairedComputer(chatId, remote.id))}
            title={`End access to ${remote.label} and close its private desktop`}>End access</Button>
        )}
        {mac || remote ? null : control ? (
          <Button size="sm" variant="primary" ref={handBackRef} onClick={() => act(window.klein.handBackComputer(chatId))} title="Let the agent use its desktop again">
            <Hand size={12} /> Hand back
          </Button>
        ) : (
          <Button
            size="sm"
            disabled={!desktop}
            onClick={() => act(window.klein.takeOverComputer(chatId))}
            title="Use the agent desktop yourself, here in Klein; the agent waits"
          >
            <Hand size={12} /> Take over
          </Button>
        )}
        {!mac && !remote && (
        <Button
          size="sm"
          disabled={!desktop}
          onClick={popOut}
          title={
            desktop?.poppedOut !== undefined
              ? "Hide the agent desktop again and let the agent use it"
              : watchWorkspace !== null
                ? `Show the agent desktop on your workspace ${watchWorkspace}; the agent waits meanwhile`
                : "Show the agent desktop on one of your workspaces; the agent waits meanwhile"
          }
        >
          {desktop?.poppedOut !== undefined ? <PictureInPicture2 size={12} /> : <MonitorUp size={12} />}
          {desktop?.poppedOut !== undefined ? "Send back" : "Pop out"}
        </Button>
        )}
        <span className="review-spacer" />
        <IconButton aria-label="More computer actions" aria-haspopup="menu" aria-expanded={menu !== null} onClick={more} title="More">
          <Ellipsis size={14} />
        </IconButton>
      </div>

      {error !== null && <div className="review-error" role="alert">{error}</div>}
      {(suspended ?? []).map((entry) => (
        <div className="computer-suspended" role="alert" key={entry.pid}>
          <ShieldAlert size={12} />
          <span>
            Klein stopped acting on {entry.name ?? entry.appId ?? `process ${entry.pid}`}: {entry.reason}.
          </span>
          <Button size="sm" onClick={() => act(window.klein.resumeComputerApp(entry.pid))} title="Let agents act in this app again">
            <Play size={12} /> Resume it
          </Button>
        </div>
      ))}

      <div className="computer-log" tabIndex={0} role="region" aria-label="Computer activity" ref={logRef}>
        {log.length === 0 ? (
          <div className="computer-log-empty">What the agent does shows here.</div>
        ) : (
          log.map((action, index) => (
            <div
              className="computer-log-row"
              data-outcome={action.refused ? "refused" : action.ok ? "ok" : "failed"}
              key={`${action.at}-${index}`}
              title={new Date(action.at).toLocaleTimeString()}
            >
              {action.refused && <ShieldAlert size={12} />}
              <span className="computer-log-text">{action.text}</span>
              <span className="computer-log-ms">{action.ms >= 1000 ? `${(action.ms / 1000).toFixed(1)} s` : `${action.ms} ms`}</span>
            </div>
          ))
        )}
      </div>

      {menu !== null && <ContextMenu key={`${menu.x},${menu.y}`} items={menu.items} x={menu.x} y={menu.y} onClose={() => setMenu(null)} />}
    </div>
  );
}
