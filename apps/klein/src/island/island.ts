// The island page: pills that rise from the bottom of the screen. Each rises
// as a face alone, opens into its message, waits or times out, and drops
// away again. Several stack into a deck that fans out under the pointer.
import type { IslandActionId, IslandBridge, IslandToast, NotifyKind } from "../shared/island.js";

declare global {
  interface Window {
    island: IslandBridge;
  }
}

const LIFE = 6000;
const MAX = 4;
const GAP = 10;
const FACE = 44;
const DECK = { y: 9, scale: 0.07 };

const layer = document.getElementById("layer")!;
const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
const bridge = window.island;
/** Klein put a blur under the window (macOS): the pills can be lighter glass. */
const blurred = new URLSearchParams(location.search).has("blur");
document.body.classList.toggle("blur", blurred);

const GLYPH: Record<NotifyKind, string> = {
  done: '<path d="M3.6 7.3l2.2 2.2 4.6-4.9"/>',
  stopped: '<path d="M5.2 4.6v4.8M8.8 4.6v4.8"/>',
  approval: '<path d="M7 3.6v4.1"/><path d="M7 10.3v.05"/>',
  question: '<path d="M5.2 5.3a1.85 1.85 0 1 1 2.6 1.7c-.5.25-.8.6-.8 1.1v.35"/><path d="M7 10.3v.05"/>',
  failed: '<path d="M4.7 4.7l4.6 4.6M9.3 4.7L4.7 9.3"/>',
};

/** What an answer turns an approval into, before it drops away. */
const ANSWERED: Partial<Record<IslandActionId, { kind: NotifyKind; title: string; body: string }>> = {
  allow: { kind: "done", title: "Allowed", body: "Back to work." },
  deny: { kind: "failed", title: "Denied", body: "It won't run." },
};

type State = "enter" | "live" | "leave";

interface Pill {
  toast: IslandToast;
  el: HTMLElement;
  state: State;
  /** Height and width once open. */
  h: number;
  w: number;
  /** Opened from the face into its message. */
  open: boolean;
  /** Distance from the bottom when the deck is fanned out. */
  off: number;
  /** The transform from the last layout, which a drag adds to. */
  transform: string;
  remaining: number;
  started: number;
  timer: number | undefined;
  dragging: boolean;
  answered: boolean;
}

let pills: Pill[] = [];
let fanned = false;
let collapseTimer: number | undefined;
let emptyTimer: number | undefined;
let last = "";

function escape(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function badge(kind: NotifyKind): string {
  return `<span class="badge k-${kind}"><svg viewBox="0 0 14 14">${GLYPH[kind]}</svg></span>`;
}

function build(toast: IslandToast): HTMLElement {
  const el = document.createElement("div");
  el.className = `t${toast.sticky ? " sticky" : ""}`;
  el.setAttribute("role", toast.sticky ? "alertdialog" : "status");
  el.setAttribute("aria-label", `${toast.title}. ${toast.body}`);
  // Blink out of step with the others.
  const blink = `animation-delay:-${(Math.random() * 4).toFixed(2)}s`;
  const face =
    toast.icon !== undefined
      ? `<img class="pet" alt="" src="${escape(toast.icon)}">`
      : `<div class="face"><span class="eye" style="${blink}"></span><span class="eye" style="${blink}"></span></div>`;
  el.innerHTML = `<div class="t-main">
      <div class="t-icon">${face}${badge(toast.kind)}</div>
      <div class="t-text"><div class="t-title" data-s="2">${escape(toast.title)}</div><div class="t-body" data-s="3">${escape(toast.body)}</div></div>
      <div class="t-actions" data-s="4">${toast.actions
        .map((action) => `<button type="button" class="btn sm${action.primary ? " primary" : ""}" data-action="${action.id}">${escape(action.label)}</button>`)
        .join("")}</div>
    </div>`;
  return el;
}

function place(pill: Pill, index = 0): void {
  const { el } = pill;
  let y = 0;
  let scale = 1;
  let opacity = 1;
  let blur = 0;
  let transition: string;
  if (pill.state === "enter") {
    y = FACE + 34;
    scale = 0.9;
    opacity = 0;
    blur = 4;
    transition = "none";
  } else if (pill.state === "leave") {
    y = FACE + 34;
    scale = 0.85;
    opacity = 0;
    blur = 4;
    transition = "transform 360ms cubic-bezier(.4,0,1,1), opacity 260ms ease-in, filter 300ms ease-in";
  } else {
    if (fanned) y = -pill.off;
    else {
      y = -index * DECK.y;
      scale = 1 - index * DECK.scale;
      opacity = index >= 3 ? 0 : 1;
    }
    el.classList.toggle("behind", !fanned && index > 0);
    // In the deck, a pill behind is no wider than the one in front.
    const front = pills[0];
    if (pill.open) {
      const narrow = !fanned && index > 0 && front !== undefined && front.open;
      el.style.width = `${narrow ? Math.min(pill.w, front.w) : pill.w}px`;
    }
    transition =
      "transform 780ms var(--spring), opacity 380ms var(--ease-out), filter 520ms var(--ease-out), width 640ms var(--spring), height 520ms var(--spring)";
  }
  if (reduce) {
    if (pill.state !== "live") {
      y = 0;
      scale = 1;
      blur = 0;
    }
    if (transition !== "none") transition = "opacity 200ms ease, transform 200ms ease";
  }
  el.style.transition = transition;
  pill.transform = `translateY(${y}px) scale(${scale})`;
  el.style.transform = pill.transform;
  el.style.opacity = String(opacity);
  el.style.filter = blur ? `blur(${blur}px)` : "none";
  el.style.zIndex = String(100 - index);
  trackShapes();
}

/**
 * Tells Klein where the pills are, every frame while anything moves, so the
 * blur under the window follows their shapes; stops once they've been
 * still for a second.
 */
let shapesFrame: number | undefined;
let lastShapes = "";
let stillFrames = 0;
function trackShapes(): void {
  stillFrames = 0;
  if (!blurred || shapesFrame !== undefined) return;
  const tick = () => {
    const shapes: number[] = [];
    const els = layer.querySelectorAll<HTMLElement>(".t");
    for (const el of els) {
      const rect = el.getBoundingClientRect();
      const alpha = Number(getComputedStyle(el).opacity);
      if (alpha < 0.02 || rect.width < 1) continue;
      const scale = el.offsetWidth > 0 ? rect.width / el.offsetWidth : 1;
      shapes.push(rect.x, rect.y, rect.width, rect.height, Math.min(rect.height / 2, 24 * scale), alpha);
    }
    const key = shapes.map((value) => value.toFixed(1)).join(",");
    if (key !== lastShapes) {
      lastShapes = key;
      stillFrames = 0;
      bridge.shapes(shapes);
    } else stillFrames++;
    shapesFrame = els.length > 0 && stillFrames < 60 ? requestAnimationFrame(tick) : undefined;
  };
  shapesFrame = requestAnimationFrame(tick);
}

function layout(): void {
  let off = 0;
  pills.forEach((pill, index) => {
    pill.off = off;
    off += pill.h + GAP;
    if (pill.state !== "enter" && !pill.dragging) place(pill, index);
  });
}

function startTimer(pill: Pill): void {
  if (pill.toast.sticky || pill.answered || pill.timer !== undefined || pill.state === "leave") return;
  pill.started = performance.now();
  pill.timer = window.setTimeout(() => dismiss(pill), pill.remaining);
}

function fan(value: boolean): void {
  if (fanned === value) return;
  fanned = value;
  for (const pill of pills) {
    if (value && pill.timer !== undefined) {
      clearTimeout(pill.timer);
      pill.timer = undefined;
      pill.remaining -= performance.now() - pill.started;
    }
    if (!value) startTimer(pill);
  }
  bridge.interactive(value);
  layout();
}

function show(toast: IslandToast): void {
  clearTimeout(emptyTimer);
  last = toast.id;
  // The same chat again: the newer word replaces the old pill.
  const stale = pills.find((pill) => pill.toast.id === toast.id);
  if (stale) dismiss(stale, true);
  const el = build(toast);
  el.style.transition = "none";
  el.style.visibility = "hidden";
  layer.append(el);
  const pill: Pill = {
    toast,
    el,
    state: "enter",
    w: el.offsetWidth,
    h: el.offsetHeight,
    off: 0,
    transform: "",
    remaining: LIFE,
    started: 0,
    timer: undefined,
    dragging: false,
    answered: false,
    open: false,
  };
  el.style.width = `${FACE}px`;
  el.style.height = `${FACE}px`;
  const open = pill.h;
  pill.h = FACE;
  pills.unshift(pill);
  place(pill, 0);
  el.style.visibility = "";
  layout();
  el.getBoundingClientRect();
  requestAnimationFrame(() => {
    pill.state = "live";
    layout();
    // The face first, then it opens into the message.
    window.setTimeout(
      () => {
        if (pill.state !== "live") return;
        el.style.width = `${pill.w}px`;
        el.style.height = `${open}px`;
        pill.h = open;
        pill.open = true;
        layout();
        window.setTimeout(() => el.classList.add("shown"), reduce ? 0 : 140);
      },
      reduce ? 0 : 430,
    );
  });
  wire(pill);
  if (!fanned) startTimer(pill);
  chime(toast.kind);
  const live = pills.filter((entry) => entry.state !== "leave");
  if (live.length > MAX) dismiss(live[live.length - 1]!);
}

function wire(pill: Pill): void {
  const { el, toast } = pill;
  for (const button of el.querySelectorAll<HTMLButtonElement>(".t-actions .btn")) {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      const action = button.dataset.action as IslandActionId;
      bridge.action(toast.id, action);
      const answered = ANSWERED[action];
      if (answered) answer(pill, answered.kind, answered.title, answered.body);
      else dismiss(pill);
    });
  }
  el.addEventListener("pointerenter", () => {
    clearTimeout(collapseTimer);
    fan(true);
  });
  el.addEventListener("pointerleave", () => {
    clearTimeout(collapseTimer);
    collapseTimer = window.setTimeout(() => fan(false), 160);
  });
  // Click to open its chat; drag down to put it away.
  let y0 = 0;
  let dy = 0;
  el.addEventListener("pointerdown", (event) => {
    if ((event.target as Element).closest("button") || pill.state !== "live") return;
    pill.dragging = true;
    y0 = event.clientY;
    dy = 0;
    el.setPointerCapture(event.pointerId);
    el.style.transition = "none";
  });
  el.addEventListener("pointermove", (event) => {
    if (!pill.dragging) return;
    const raw = event.clientY - y0;
    dy = raw < 0 ? raw / 6 : raw;
    el.style.transform = `${pill.transform} translateY(${dy}px)`;
    trackShapes();
  });
  const end = () => {
    if (!pill.dragging) return;
    pill.dragging = false;
    if (dy > 40) dismiss(pill, true);
    else if (Math.abs(dy) < 4) {
      bridge.action(toast.id, "open");
      dismiss(pill);
    } else layout();
  };
  el.addEventListener("pointerup", end);
  el.addEventListener("pointercancel", () => {
    pill.dragging = false;
    layout();
  });
}

/** An approval answered here: it says so for a moment, then drops away. */
function answer(pill: Pill, kind: NotifyKind, title: string, body: string): void {
  const { el } = pill;
  pill.answered = true;
  clearTimeout(pill.timer);
  el.classList.remove("sticky");
  el.classList.add("resolving");
  window.setTimeout(() => {
    const from = { w: el.offsetWidth, h: el.offsetHeight };
    el.querySelector(".t-title")!.textContent = title;
    el.querySelector(".t-body")!.textContent = body;
    el.querySelector(".t-actions")!.innerHTML = "";
    const mark = el.querySelector(".badge")!;
    mark.className = `badge k-${kind}`;
    mark.innerHTML = `<svg viewBox="0 0 14 14">${GLYPH[kind]}</svg>`;
    el.style.transition = "none";
    el.style.width = "fit-content";
    el.style.height = "auto";
    const to = { w: el.offsetWidth, h: el.offsetHeight };
    el.style.width = `${from.w}px`;
    el.style.height = `${from.h}px`;
    el.getBoundingClientRect();
    el.classList.remove("shown", "resolving");
    pill.h = to.h;
    pill.w = to.w;
    layout();
    el.style.width = `${to.w}px`;
    el.style.height = `${to.h}px`;
    requestAnimationFrame(() => el.classList.add("shown"));
    window.setTimeout(() => dismiss(pill), 1300);
  }, 170);
}

function dismiss(pill: Pill, now = false): void {
  if (pill.state === "leave") return;
  clearTimeout(pill.timer);
  const { el } = pill;
  const go = () => {
    pill.state = "leave";
    pills = pills.filter((entry) => entry !== pill);
    place(pill);
    layout();
    window.setTimeout(() => {
      el.remove();
      trackShapes();
      if (pills.length === 0) {
        if (fanned) fan(false);
        emptyTimer = window.setTimeout(() => bridge.empty(last), 80);
      }
    }, 520);
  };
  if (now || reduce) return go();
  // Close back down to the face, then drop.
  pill.open = false;
  el.classList.remove("shown");
  window.setTimeout(() => {
    el.style.width = `${FACE}px`;
    el.style.height = `${FACE}px`;
    trackShapes();
  }, 110);
  window.setTimeout(go, 460);
}

/** A soft two-note chime; rising when it waits on the user. */
let audio: AudioContext | undefined;
function chime(kind: NotifyKind): void {
  try {
    audio ??= new AudioContext();
    const notes = kind === "approval" || kind === "question" ? [659.25, 987.77] : kind === "failed" ? [523.25, 392] : [783.99, 1046.5];
    const start = audio.currentTime + 0.02;
    notes.forEach((frequency, index) => {
      const at = start + index * 0.11;
      const osc = audio!.createOscillator();
      const gain = audio!.createGain();
      osc.type = "sine";
      osc.frequency.value = frequency;
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(0.05, at + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.5);
      osc.connect(gain).connect(audio!.destination);
      osc.start(at);
      osc.stop(at + 0.55);
    });
  } catch {
    // No sound is fine.
  }
}

bridge.onShow(show);
bridge.onWithdraw((id) => {
  const pill = pills.find((entry) => entry.toast.id === id);
  if (pill && !pill.answered) dismiss(pill);
});
