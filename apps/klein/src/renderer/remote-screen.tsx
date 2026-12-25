// A paired computer's screen, in Settings → Machines → Screen and opened from
// a hand_off_screen card. What is typed goes straight to that computer:
// nothing here keeps it, and the password field is emptied as it is sent.
import { Lock, Maximize2, Minimize2, RotateCcw, Square } from "./icons/index.js";
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { RemoteClientMessage, RemoteEndReason, RemoteHostMessage } from "../shared/remote.js";
import { Button, Checkbox, IconButton, TextArea, TextField } from "./controls.js";
import { cleanMessage, type MachineLocation } from "./machine-status.js";
import { RemoteKeys } from "./remote-keys.js";
import { RemoteVideo } from "./remote-video.js";
import { Select } from "./select.js";

type Hello = Extract<RemoteHostMessage, { t: "hello" }>;
type CursorImage = Extract<RemoteHostMessage, { t: "cursor-image" }>;

const BUTTONS = ["left", "middle", "right"] as const;
/** The other computer lets go of what is held after a second without a word. */
const HOLD_MS = 250;
const RETRY_MS = [500, 1000, 2000, 4000, 8000, 8000, 8000, 8000];
/** A screen that showed a picture for this long worked: trying to get it back starts anew. */
const STEADY_MS = 10_000;
/** Pictures of the pointer are kept, as each comes only once; the oldest go beyond this many characters of them. */
const POINTERS = 16 * 1024 * 1024;

const ENDED: Record<RemoteEndReason, string> = {
  stopped: "Someone stopped it at that computer.",
  replaced: "Another device took over.",
  off: "Remote control was turned off there.",
  idle: "Closed after a while without anyone here.",
  "handoff-ended": "That step is finished.",
  failed: "The connection was lost.",
  closed: "The connection was lost.",
};

/** The host's pointer as a CSS cursor, at the size it has there. */
export function cursorStyle({ png, width, hotX, hotY }: CursorImage): string {
  // A PNG's width is at a fixed place in its header.
  const head = atob(png.slice(0, 32));
  const pixels = head.length >= 20 ? ((head.charCodeAt(18) << 8) | head.charCodeAt(19)) : width;
  const scale = Math.max(0.1, pixels / Math.max(1, width));
  return `image-set(url("data:image/png;base64,${png}") ${Math.round(scale * 100) / 100}x) ${Math.round(hotX)} ${Math.round(hotY)}, default`;
}

export default function RemoteScreen({ computer, label, picker, visible, handoff, close }: {
  computer: string;
  label: string;
  picker?: ReactNode;
  visible: boolean;
  /** The step an agent handed over here. */
  handoff?: MachineLocation["handoff"];
  close: () => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const [hello, setHello] = useState<Hello>();
  const [picture, setPicture] = useState<{ width: number; height: number }>();
  const [state, setState] = useState<{ locked: boolean; secure?: boolean; asleep?: boolean }>({ locked: false });
  const [stalled, setStalled] = useState<string>();
  const [ended, setEnded] = useState<string>();
  /** Waiting to open it again, and why if the other computer said. */
  const [retrying, setRetrying] = useState<{ why?: string }>();
  const [expanded, setExpanded] = useState(false);
  const [focused, setFocused] = useState(false);
  const [password, setPassword] = useState(false);
  const [enter, setEnter] = useState(true);
  const [note, setNote] = useState<{ text: string; error?: boolean }>();
  const [pointer, setPointer] = useState<{ x: number; y: number }>();
  const [cursor, setCursor] = useState<CursorImage>();
  const mac = document.body.dataset["platform"] === "darwin";
  const differs = hello !== undefined && (hello.platform === "macos") !== mac;
  const [swap, setSwap] = useState(true);
  const interactive = hello !== undefined && !hello.viewOnly && ended === undefined && !retrying;

  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const catcher = useRef<HTMLTextAreaElement>(null);
  const wayOut = useRef<HTMLButtonElement>(null);
  const secret = useRef<HTMLInputElement>(null);
  const viewer = useRef<string>();
  const tries = useRef(0);
  const buttons = useRef(new Set<typeof BUTTONS[number]>());
  const last = useRef({ x: 0.5, y: 0.5 });
  /** The `typed` or `unlocked` the password field waits for. */
  const waiting = useRef<number>();
  /** The session that was last told the size, and the one that is paused. */
  const sized = useRef<string>();
  const paused = useRef<string>();

  const send = useCallback((message: RemoteClientMessage) => {
    if (viewer.current !== undefined) window.klein.remote.send(viewer.current, message);
  }, []);
  const keys = useRef<RemoteKeys>();
  keys.current ??= new RemoteKeys(send, { mac, swap: false });

  /** Nothing stays down there once this window isn't the one typing. */
  const letGo = useCallback(() => {
    if (keys.current?.holding || buttons.current.size > 0) send({ t: "release" });
    keys.current?.release();
    buttons.current.clear();
  }, [send]);

  useEffect(() => {
    letGo();
    keys.current!.options.swap = swap && differs;
  }, [swap, differs, letGo]);

  // One session per attempt, reopened by itself when the network drops it.
  useEffect(() => {
    const id = crypto.randomUUID();
    const api = window.klein.remote;
    const images = new Map<string, CursorImage>();
    let pointers = 0;
    let retry: number | undefined;
    let over = false;
    let shownAt: number | undefined;
    const finish = (text: string, again: boolean, why?: string) => {
      if (over) return;
      over = true;
      if (shownAt !== undefined && performance.now() - shownAt >= STEADY_MS) tries.current = 0;
      viewer.current = undefined;
      keys.current?.release();
      buttons.current.clear();
      const wait = again ? RETRY_MS[tries.current++] : undefined;
      if (wait === undefined) {
        setRetrying(undefined);
        setExpanded(false);
        setEnded(text);
        return;
      }
      setRetrying(why === undefined ? {} : { why });
      retry = window.setTimeout(() => setAttempt((n) => n + 1), wait);
    };
    const video = new RemoteVideo(canvas.current!, {
      drawn: (seq) => {
        shownAt ??= performance.now();
        api.send(id, { t: "ack", seq });
      },
      lost: () => api.send(id, { t: "refresh" }),
      size: (width, height) => setPicture({ width, height }),
    });
    const stopFrames = api.onFrame((frame) => { if (frame.viewer === id && !over) video.frame(frame); });
    const stopEvents = api.onEvent((event) => {
      if (event.type !== "message" || event.viewer !== id || over) return;
      const { message } = event;
      switch (message.t) {
        case "hello":
          setHello(message);
          setState({ locked: message.locked });
          setRetrying(undefined);
          setStalled(undefined);
          return;
        case "displays":
          setHello((current) => current && { ...current, displays: message.displays, display: message.display });
          return;
        case "state":
          setState(message);
          return;
        case "cursor-image":
          images.set(message.id, message);
          pointers += message.png.length;
          for (const [oldest, { png }] of images) {
            if (pointers <= POINTERS) break;
            images.delete(oldest);
            pointers -= png.length;
          }
          return;
        case "cursor":
          setPointer(message.visible ? { x: message.x, y: message.y } : undefined);
          if (message.image !== undefined) setCursor(images.get(message.image));
          return;
        case "stalled":
          setStalled(message.message);
          return;
        case "typed": case "unlocked":
          if (message.id !== waiting.current) return;
          waiting.current = undefined;
          if (message.ok) {
            setPassword(false);
            setNote({ text: message.t === "typed" ? "Typed." : "Unlocked." });
            catcher.current?.focus();
          } else {
            setNote({ text: message.message ?? (message.t === "typed" ? "That couldn’t be typed there." : "That didn’t unlock it. Try again."), error: true });
            secret.current?.focus();
          }
          return;
        case "end":
          finish(message.message ?? ENDED[message.reason], message.reason === "failed" || message.reason === "closed", message.message);
          return;
      }
    });
    viewer.current = id;
    setEnded(undefined);
    void api.open({ viewer: id, computer, ...(handoff ? { handoff: handoff.id } : {}) })
      // A first try that fails says why. One after a drop waits for the network.
      .catch((error: unknown) => finish(cleanMessage(error), tries.current > 0));
    return () => {
      window.clearTimeout(retry);
      stopFrames();
      stopEvents();
      video.close();
      if (!over) api.close(id);
      over = true;
      if (viewer.current === id) viewer.current = undefined;
    };
  }, [computer, handoff?.id, attempt]);

  // Fits the picture to the room there is, and asks for no more than fits.
  const [room, setRoom] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setRoom({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(stage.current!);
    return () => observer.disconnect();
  }, []);
  const live = hello !== undefined && !retrying && ended === undefined;
  useEffect(() => {
    const width = Math.round(room.width * devicePixelRatio), height = Math.round(room.height * devicePixelRatio);
    if (!live || width < 16 || height < 16) return;
    const tell = () => send({ t: "view", width, height });
    // At once for a new session; while the window is being dragged, when it settles.
    if (sized.current !== hello.session) {
      sized.current = hello.session;
      return tell();
    }
    const timer = window.setTimeout(tell, 120);
    return () => window.clearTimeout(timer);
  }, [live, hello?.session, room, send]);

  // No video for a view nobody sees.
  useEffect(() => {
    if (!live) return;
    const update = () => {
      const hide = !visible || document.hidden;
      if (hide === (paused.current === hello.session)) return;
      paused.current = hide ? hello.session : undefined;
      if (hide) letGo();
      send({ t: hide ? "pause" : "resume" });
    };
    update();
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, [live, hello?.session, visible, send, letGo]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (keys.current?.holding || buttons.current.size > 0) send({ t: "ping", at: Math.round(performance.now()) });
    }, HOLD_MS);
    window.addEventListener("blur", letGo);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("blur", letGo);
    };
  }, [send, letGo]);

  const typing = focused && visible && interactive;
  useEffect(() => {
    if (!typing) return;
    // Klein's own menu shortcuts go there too.
    window.klein.captureComputerKeys(true);
    return () => window.klein.captureComputerKeys(false);
  }, [typing]);

  useEffect(() => {
    if (interactive && visible && !document.activeElement?.matches("input:not(:placeholder-shown)")) catcher.current?.focus();
  }, [interactive, visible]);

  useEffect(() => {
    if (!note || note.error) return;
    const timer = window.setTimeout(() => setNote(undefined), 3000);
    return () => window.clearTimeout(timer);
  }, [note]);

  // Not passive, so the page behind stays where it is.
  useEffect(() => {
    const element = stage.current;
    if (!element || !interactive) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientHeight : 1;
      send({ t: "scroll", dx: event.deltaX * unit, dy: event.deltaY * unit });
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, [interactive, send]);

  const place = (event: React.MouseEvent) => {
    const box = canvas.current!.getBoundingClientRect();
    if (!box.width || !box.height) return last.current;
    const inside = (value: number) => Math.min(1, Math.max(0, value));
    return last.current = { x: inside((event.clientX - box.left) / box.width), y: inside((event.clientY - box.top) / box.height) };
  };
  const button = (event: React.MouseEvent, down: boolean) => {
    const name = BUTTONS[event.button];
    event.preventDefault();
    if (!name || (!down && !buttons.current.has(name))) return;
    if (down) {
      catcher.current?.focus();
      keys.current?.beforeClick(event);
      buttons.current.add(name);
    } else buttons.current.delete(name);
    send({ t: "button", button: name, down, ...place(event), clicks: Math.min(3, Math.max(1, event.detail)) });
  };
  const mouse = interactive ? {
    onPointerDown: (event: React.PointerEvent) => event.currentTarget.setPointerCapture(event.pointerId),
    onLostPointerCapture: () => { if (buttons.current.size > 0) letGo(); },
    onMouseMove: (event: React.MouseEvent) => { setPointer(undefined); send({ t: "move", ...place(event) }); },
    onMouseDown: (event: React.MouseEvent) => button(event, true),
    onMouseUp: (event: React.MouseEvent) => button(event, false),
    onContextMenu: (event: React.MouseEvent) => event.preventDefault(),
  } : {};

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const field = secret.current!;
    const text = field.value;
    field.value = "";
    if (!text) return;
    const id = waiting.current = keys.current!.nextId();
    setNote(undefined);
    send(state.locked ? { t: "unlock", id, password: text } : { t: "text", id, text, secret: true, ...(enter ? { enter: true } : {}) });
  };

  const shown = hello?.displays.find((display) => display.id === hello.display);
  const shape = picture ?? shown;
  const scale = shape ? Math.min(room.width / shape.width, room.height / shape.height) : 0;
  const size = shape ? { width: Math.floor(shape.width * scale), height: Math.floor(shape.height * scale) } : undefined;
  const asksPassword = interactive && (state.locked || password);
  const message = ended !== undefined ? undefined
    : retrying ? `Reconnecting…${retrying.why !== undefined ? ` ${retrying.why}` : ""}`
    : !hello ? "Connecting…"
    : state.asleep ? "The display is off."
    : stalled ?? (picture ? undefined : "Waiting for the picture…");
  const answer = (value: "done" | "deny") => {
    if (!handoff) return;
    void window.klein.respondComputer(handoff.id, value);
    close();
  };

  return (
    <div className="mc-terminal mc-screen" hidden={!visible} data-expanded={expanded || undefined}>
      {handoff && (
        <div className="mc-row">
          <span className="mc-grow">Your turn: {handoff.reason}</span>
          <Button variant="ghost" onClick={() => answer("deny")}>I can’t</Button>
          <Button variant="primary" onClick={() => answer("done")}>Done</Button>
        </div>
      )}
      <div className="mc-toolbar">
        {picker ?? <strong>{label}</strong>}
        {live && hello.displays.length > 1 && (
          <Select
            aria-label="Display"
            className="mc-display"
            options={hello.displays.map(({ id, name }) => ({ value: id, label: name }))}
            value={hello.display}
            onChange={(id) => send({ t: "display", id })}
          />
        )}
        <span className="mc-shell" role="status">{live && hello.viewOnly ? "View only" : note && !note.error ? note.text : ""}</span>
        {ended === undefined && (
          <>
            {interactive && !state.locked && (
              <Button aria-expanded={password} variant={state.secure ? "primary" : "secondary"} onClick={() => { setPassword(!password); setNote(undefined); }}>
                Password
              </Button>
            )}
            {interactive && !state.locked && (
              <IconButton aria-label={`Lock ${label}`} title="Lock it" onClick={() => { send({ t: "lock" }); catcher.current?.focus(); }}>
                <Lock size={16} />
              </IconButton>
            )}
            <IconButton
              ref={wayOut}
              aria-label={expanded ? "Restore screen size" : "Expand screen"}
              onClick={() => { setExpanded(!expanded); catcher.current?.focus(); }}
            >
              {expanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
            </IconButton>
            <IconButton aria-label="Close screen" onClick={close}><Square size={14} /></IconButton>
          </>
        )}
      </div>
      {asksPassword && (
        <form className="mc-row mc-password" onSubmit={submit}>
          <Lock size={14} aria-hidden="true" />
          <span>{state.locked ? `${label} is locked.` : "Typed there, never saved."}</span>
          <TextField
            ref={secret}
            type="password"
            autoComplete="off"
            autoFocus
            aria-label={state.locked ? `Password for ${label}` : "Password to type"}
            placeholder="Password"
          />
          {!state.locked && <label className="mc-check"><Checkbox checked={enter} onChange={(event) => setEnter(event.currentTarget.checked)} /> Press Return</label>}
          <Button type="submit" variant="primary">{state.locked ? "Unlock" : "Type it"}</Button>
          {note?.error && <span className="mc-error" role="alert">{note.text}</span>}
        </form>
      )}
      <div className="mc-console mc-stage" data-typing={typing || undefined} hidden={ended !== undefined} ref={stage}>
        <canvas
          ref={canvas}
          role="img"
          aria-label={`Screen of ${label}`}
          style={{ ...size, cursor: !interactive ? "default" : !hello.cursor ? "none" : cursor ? cursorStyle(cursor) : "default" }}
          {...mouse}
        />
        {size && pointer && (
          <span
            className="mc-pointer"
            style={{ left: `calc(50% + ${(pointer.x - 0.5) * size.width}px)`, top: `calc(50% + ${(pointer.y - 0.5) * size.height}px)` }}
          >
            {cursor && <img alt="" src={`data:image/png;base64,${cursor.png}`} style={{ width: cursor.width, height: cursor.height, marginLeft: -cursor.hotX, marginTop: -cursor.hotY }} />}
          </span>
        )}
        <TextArea
          inline
          ref={catcher}
          aria-label={`Keyboard for ${label}. Shift Escape leaves it.`}
          autoCapitalize="off"
          autoComplete="off"
          autoCorrect="off"
          className="mc-catcher"
          disabled={!interactive}
          spellCheck={false}
          onFocus={() => setFocused(true)}
          onBlur={() => { setFocused(false); letGo(); }}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.shiftKey && event.key === "Escape") {
              event.preventDefault();
              letGo();
              wayOut.current?.focus();
            } else if (keys.current!.down(event.nativeEvent)) event.preventDefault();
          }}
          onKeyUp={(event) => { event.stopPropagation(); keys.current!.up(event.nativeEvent); }}
          onInput={(event) => {
            if ((event.nativeEvent as InputEvent).isComposing) return;
            const field = event.currentTarget;
            keys.current!.text(field.value);
            field.value = "";
          }}
          onCompositionEnd={(event) => {
            const field = event.currentTarget;
            keys.current!.text(field.value);
            field.value = "";
          }}
        />
        {message !== undefined && (
          <div className="mc-overlay" role="status">
            {message}
            {live && state.asleep && !hello.viewOnly && <Button onClick={() => send({ t: "wake" })}>Turn it on</Button>}
          </div>
        )}
      </div>
      {ended !== undefined ? (
        <div className="mc-row">
          <div className="mc-grow" role="alert">
            <strong>{hello ? `The screen of ${label} closed` : `Can’t open the screen of ${label}`}</strong>
            <p>{ended}</p>
          </div>
          <Button onClick={close}>Close</Button>
          <Button variant="primary" onClick={() => { tries.current = 0; setHello(undefined); setPicture(undefined); setAttempt(attempt + 1); }}>
            <RotateCcw size={14} /> Open again
          </Button>
        </div>
      ) : (
        <div className="mc-terminal-hint">
          {interactive && differs ? (
            <label className="mc-check">
              <Checkbox checked={swap} onChange={(event) => setSwap(event.currentTarget.checked)} />
              {mac ? "⌘ is Ctrl there" : "Ctrl is ⌘ there"}
            </label>
          ) : <span>{live && hello.viewOnly ? "You can watch, not type." : "Closes when you leave Machines."}</span>}
          {interactive && <span><kbd>Shift</kbd> <kbd>Esc</kbd> to leave the keyboard</span>}
        </div>
      )}
    </div>
  );
}
