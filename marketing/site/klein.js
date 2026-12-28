import { createBed, turn } from "./pigment/bed.js";
import { MARKS, NAMES } from "./pigment/marks.js";
import { AGENTS, END, FORK, GARDEN, TRAY, WINDOW, createTape } from "./pigment/thread.js";

const root = document.documentElement;
const $ = (s, from = document) => from.querySelector(s);
const $$ = (s, from = document) => [...from.querySelectorAll(s)];
const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const mix = (a, b, k) => a + (b - a) * k;
const ease = (k) => k * k * (3 - 2 * k);
const ramp = (a, b, v) => ease(clamp((v - a) / (b - a)));

const canvas = $("#bed");
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const coarse = matchMedia("(pointer: coarse)").matches;
const tape = createTape();
let bed = root.classList.contains("alive") ? createBed(canvas, { marks: NAMES.map((n) => MARKS[n]), segments: tape.segments, small: coarse || innerWidth < 700 }) : null;
if (!bed) root.classList.remove("alive");

/* The conversation ------------------------------------------------------ */

const thread = $("#thread");
const turns = $$(".turns li");
const names = $$(".who button");
const picker = $(".picker");
let turnNow = -1;
function showTurn(i) {
  if (i === turnNow) return;
  const first = turnNow < 0;
  turnNow = i;
  names.forEach((b, n) => (n === i ? b.setAttribute("aria-current", "step") : b.removeAttribute("aria-current")));
  turns.forEach((li, n) => (li.style.opacity = n <= i ? 1 : 0));
  settleTurns();
  $("use", picker).setAttribute("href", $("use", names[i]).getAttribute("href"));
  $("em", picker).textContent = names[i].textContent;
  if (first) return;
  picker.classList.remove("flip");
  void picker.offsetWidth;
  picker.classList.add("flip");
}
function settleTurns() {
  const box = $(".scroll"), li = turns[Math.max(turnNow, 0)];
  const y = li.offsetTop + li.offsetHeight - box.clientHeight;
  $(".turns").style.transform = `translateY(${-Math.max(0, y)}px)`;
}

if (bed) start();

function start() {
  const hero = $("#top"), app = $("#app"), undo = $("#undo"), trees = $("#worktrees"), tray = $("#tools"), asks = $("#questions"), end = $("#access");
  const pane = $("#window"), labels = $$(".tray li"), undoButton = $("#undo-button"), undoCount = $("#undo-count");
  const layer = (n) => NAMES.indexOf(n);

  const agents = AGENTS.map(([x, y], i) => ({ x, y, half: 1.72, layer: i, at: tape.near([x, y]), rise: 1 }));
  agents.forEach((a) => (a.exit = a.at + 0.75));
  const git = { x: GARDEN[0], y: GARDEN[1], half: 1.5, layer: layer("git"), rise: 1, high: 0.2 };
  const tools = ["github", "cloudflare", "tailscale", "mcp", "apple", "hyprland", "linux", "arch"].map((n) => ({ layer: layer(n), half: 1.1, rise: 1, x: 0, y: 0 }));

  /* Layout: where the camera is at which scroll position ------------------ */

  let W = 0, H = 0, tall = false, aspect = 1, keys = [], bands = {}, scale = 0;
  const LOW = [-0.62, 0.5, 0.5], RAKE = [-0.72, 0.42, 0.33], LAMP = [-0.45, 0.45, 1];
  function measure() {
    W = root.clientWidth; H = canvas.clientHeight; aspect = W / H;
    tall = matchMedia("(max-width: 820px), (max-aspect-ratio: 4/5)").matches;
    const vh = innerHeight;
    const band = (el) => { const top = el.getBoundingClientRect().top + scrollY; return { from: top, to: top + el.offsetHeight - vh, height: el.offsetHeight }; };
    bands = { thread: band(thread), app: band(app), undo: band(undo), trees: band(trees), tray: band(tray), asks: band(asks), end: band(end) };
    const wide = (w, h) => Math.max(w, h * aspect);
    keys = [];
    const key = (s, cam, t, more = {}) => keys.push({ s, cam: { pitch: 0, yaw: 0, sx: 0, sy: 0, ...cam }, t, sun: LOW, pool: LAMP, ...more });

    key(0, tall ? { x: 2.95, y: 1.0, w: wide(7.4, 9.4), pitch: 0.3, sy: 0.47 } : { x: 2.95, y: 0.95, w: wide(9.8, 6.1), pitch: 0.36, sy: 0.24 }, tape.rest, { pool: tall ? [-0.3, 0.6, 1] : [-0.35, 0.6, 1.05] });
    const step = (bands.thread.to - bands.thread.from) / 6;
    // Portrait: the logo and Klein share whatever is free between the icons and the words.
    const roof = tall ? $(".who").offsetTop + $(".who").offsetHeight : 0, room = Math.max(90, $(".talk").offsetTop - roof - 12);
    const fit = { w: W / Math.min(room / 3.9, W / 4.9), sy: 1 - (2 * (roof + room * 0.5)) / H };
    agents.forEach((a, i) => key(bands.thread.from + step * (i + 0.5),
      tall ? { x: a.x + 0.1, y: a.y - 0.55, pitch: 0.45, ...fit }
        : { x: a.x, y: a.y - 0.35, w: wide(7.7, 4.8), pitch: 0.62, yaw: i % 2 ? 0.1 : -0.1, sx: -0.2, sy: 0.05 },
      a.at + (tall ? 1.85 : 2.35), { pool: tall ? [-0.3, 0.7, 1.05] : [-0.55, 0.4, 1.05], hold: 0.2 }));
    const A = bands.app, lay = tall ? { x: WINDOW.x, y: WINDOW.y, w: wide(9, 12), sy: 0.16 } : { x: WINDOW.x, y: WINDOW.y, w: wide(13.4, 8.4), sx: 0.27 };
    key(A.from - vh * 0.1, { ...lay, w: lay.w * 0.92, pitch: 0.75, yaw: -0.16 }, tape.near([3, -38.2]));
    key(mix(A.from, A.to, 0.45), lay, tape.near([3, -39.4]));
    key(A.to, lay, tape.near([3, -40.4]));
    const G = bands.undo, garden = tall ? { x: GARDEN[0], y: GARDEN[1], w: wide(7.2, 10), sy: 0.36 } : { x: GARDEN[0], y: GARDEN[1], w: wide(12.6, 7.9), sx: 0.26 };
    key(G.from, garden, tape.near([10.3, -53.4]), { sun: RAKE, pool: tall ? [-0.3, 0.7, 1.15] : [0.05, 0.5, 1.2] });
    key(G.to, garden, tape.near([10.3, -53.8]), { sun: RAKE, pool: tall ? [-0.3, 0.7, 1.15] : [0.05, 0.5, 1.2] });
    const F = bands.trees, lanes = (y) => (tall ? { x: FORK.x, y, w: wide(5.6, 8), pitch: 0.6, sy: 0.3 } : { x: FORK.x, y, w: wide(9.4, 5.9), pitch: 0.66, yaw: -0.12, sx: 0.27 });
    key(F.from, lanes(FORK.top - 1.2), tape.fork + 0.9);
    key(F.to, lanes(FORK.bottom + 2.2), tape.merge - 0.8);
    const T = bands.tray, cols = tall ? 2 : 4, gx = tall ? 2.75 : 3.25, gy = 3.55;
    const desk = tall ? { x: TRAY[0], y: TRAY[1], w: 5.7 } : { x: TRAY[0] - 0.1, y: TRAY[1], w: wide(14.6, 9.6), pitch: 0.16, sy: -0.02 };
    const title = $("h2", tray), below = title.offsetTop + title.offsetHeight + 14, row = (vh - below - 14) / 4, unit = W / 5.7;
    if (tall) tools.forEach((t, i) => {
      const icon = clamp(row - 92, 32, Math.max(84, W * 0.13)); // what the label's four lines leave
      t.half = icon / unit / 1.5;
      t.x = TRAY[0] + ((i % 2) - 0.5) * gx;
      t.y = TRAY[1] + (H / 2 - below - row * Math.floor(i / 2) - icon / 2) / unit;
    });
    else tools.forEach((t, i) => { t.half = 1.12; t.x = TRAY[0] + (i % cols - (cols - 1) / 2) * gx; t.y = TRAY[1] + 1.5 - Math.floor(i / cols) * gy; });
    key(T.from, desk, tape.merge + 9.2, { pool: [-0.3, 0.5, 1.1] });
    key(T.to, desk, tape.merge + 14.5, { pool: [-0.3, 0.5, 1.1] });
    const Q = bands.asks, beside = (y) => (tall ? { x: -1.6, y, w: wide(6.4, 9), pitch: 0.3 } : { x: 0.6, y, w: wide(13.4, 8.4), pitch: 0.4 });
    key(Q.from, beside(-90.4), tape.end - 11.5, { pool: [-0.8, 0.2, 0.8] });
    key(Math.max(Q.from + 10, Q.to), beside(-93), tape.end - 7.5, { pool: [-0.8, 0.2, 0.8] });
    const last = root.scrollHeight - vh;
    key(last - vh * 0.12, { x: END[0], y: END[1], w: tall ? wide(3.4, 5) : wide(6.2, 3.9), pitch: 0.72, sy: 0.3 }, tape.end, { pool: [-0.25, 0.5, 1.1] });
    root.style.setProperty("--slot", tall ? `${Math.min(220, W / 2 - 24)}px` : `${clamp((gx / desk.w) * W - 28, 150, 270)}px`);
    resize();
    settleTurns();
  }
  // Integrated graphics start one step down; anyone who still can't keep up steps down further.
  const LEVELS = [1, 0.8, 0.64, 0.5];
  const card = bed.gl.getExtension("WEBGL_debug_renderer_info");
  let level = /intel|mali|adreno|powervr/i.test(card ? bed.gl.getParameter(card.UNMASKED_RENDERER_WEBGL) : "") ? 1 : 0, quality = LEVELS[level];
  bed.detail(quality);
  function resize() {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const most = coarse ? 1.5e6 : 4.2e6; // pixels
    scale = Math.min(dpr, Math.sqrt(most / (W * H))) * quality;
    const w = Math.max(2, Math.round(W * scale)), h = Math.max(2, Math.round(H * scale));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    wake();
  }

  /** Camera, tape and lamp for a scroll position. */
  function stateAt(s) {
    let i = keys.findIndex((k) => k.s > s);
    if (i < 0) return keys.at(-1);
    if (i === 0) return keys[0];
    let a = keys[i - 1], b = keys[i];
    const k = clamp((s - a.s) / (b.s - a.s));
    if (calm.matches) return k < 0.5 ? a : b;
    const h = Math.max(a.hold ?? 0, b.hold ?? 0), e = ease(clamp((k - h) / (1 - 2 * h)));
    const cam = {};
    for (const n in a.cam) cam[n] = mix(a.cam[n], b.cam[n], e);
    const t = mix(a.t, b.t, mix(k, ease(k), 0.6));
    if (a.hold && b.hold) {
      // Between two logos the camera keeps Klein in view.
      const p = tape.pose(t), pull = 4 * k * (1 - k);
      cam.x = mix(cam.x, p.x, pull * 0.85); cam.y = mix(cam.y, p.y + 0.3, pull * 0.6);
    }
    return { cam, t, sun: a.sun.map((v, n) => mix(v, b.sun[n], e)), pool: a.pool.map((v, n) => mix(v, b.pool[n], e)) };
  }

  /* Pointer: a fingertip in the powder ------------------------------------ */

  const hand = { x: 0, y: 0, nx: 0, ny: 0, inside: false, down: false, last: null, moved: 0 };
  let strokes = [], stir = 0;
  const free = (e) => !(e.target instanceof Element && e.target.closest("dialog, .download-actions, .chat, .button, .bar, details, .who, footer, #window"));
  addEventListener("pointermove", (e) => {
    hand.x = e.clientX; hand.y = e.clientY;
    hand.nx = (e.clientX / W) * 2 - 1; hand.ny = 1 - (e.clientY / H) * 2;
    hand.inside = true;
    if (!free(e) || calm.matches && !e.buttons) hand.last = null;
    else touchGround(e.buttons > 0);
    wake();
  }, { passive: true });
  addEventListener("pointerdown", (e) => { hand.last = null; hand.nx = (e.clientX / W) * 2 - 1; hand.ny = 1 - (e.clientY / H) * 2; });
  for (const n of ["pointerup", "pointercancel"]) addEventListener(n, () => { hand.last = null; });
  root.addEventListener("pointerleave", () => { hand.inside = false; hand.last = null; wake(); });

  function touchGround(pressed) {
    const [x, y] = bed.ray(hand.nx, hand.ny), from = hand.last ?? [x, y], view = shown.cam.w;
    hand.last = [x, y];
    if (from[0] === x && from[1] === y) return;
    plough(from, [x, y], view * (tall ? 0.024 : 0.0125) * (pressed ? 1.35 : 1), pressed ? 1 : 0.62);
  }
  function plough(from, to, radius, force) {
    if (playing) markStroke();
    // Long jumps become short ones, so the powder has time to pile up.
    const n = Math.min(6, Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) / (radius * 2.5)));
    for (let i = 0; i < n; i++) {
      const p = (k) => [mix(from[0], to[0], k), mix(from[1], to[1], k)];
      strokes.push({ line: [...p(i / n), ...p((i + 1) / n)], radius, depth: Math.min(0.17, radius * 0.95) * force });
    }
    if (strokes.length > 24) strokes.splice(0, strokes.length - 24);
    stir = 1;
  }

  /* Undo: every stroke starts with a snapshot, undo puts it back ----------- */

  const KEEP = 5;
  let playing = false, taken = 0, quiet = 0, rewinding = null, demo = null, played = false;
  function markStroke() {
    const now = performance.now();
    if (rewinding) finishRewind();
    if ((now - quiet > 420 || !taken) && taken < KEEP) { flushStrokes(); bed.snapshot(taken++); tell(); }
    quiet = now;
  }
  function tell() {
    undoButton.disabled = !taken;
    undoCount.textContent = taken ? `${taken} ${taken === 1 ? "change" : "changes"}` : played ? "All clean" : "";
  }
  function rewind() {
    if (!taken || rewinding) return;
    demo = null; played = true;
    flushStrokes();
    rewinding = { to: taken - 1, x: GARDEN[0], y: GARDEN[1], r: 0 };
    taken--; quiet = 0;
    tell(); wake();
  }
  function finishRewind() { bed.pushTouch({ undo: { ...rewinding, r: 40 } }); rewinding = null; }
  function flushStrokes() { if (strokes.length) { bed.pushTouch({ strokes }); strokes = []; } }
  undoButton.addEventListener("click", rewind);
  addEventListener("keydown", (e) => {
    if (playing && taken && (e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "z") { e.preventDefault(); rewind(); }
  });
  /** If nobody touches the tray, a ghost finger does, so there is something to undo. */
  function ghost(dt) {
    if (!demo) return;
    demo.t += dt;
    const lines = [(k) => [-4.6 + 9.4 * k, 2.6 - 3.4 * k + Math.sin(k * 9) * 0.8], (k) => [3.6 - 6.4 * k, -4.4 + 3.2 * k + Math.cos(k * 8) * 0.7]];
    const i = Math.floor(demo.t / 1.5), k = clamp((demo.t % 1.5) / 1.05);
    if (i >= lines.length) { demo = null; return; }
    const at = lines[i](ease(k)).map((v, n) => v * (tall ? 0.62 : 1) + GARDEN[n]);
    if (demo.i !== i) { demo.i = i; demo.last = at; quiet = 0; }
    if (k < 1) plough(demo.last, at, tall ? 0.15 : 0.19, 1);
    demo.last = at;
  }

  /* Agent names scroll the thread ------------------------------------------ */

  names.forEach((b, i) => b.addEventListener("click", () => scrollTo({ top: keys[1 + i].s, behavior: calm.matches ? "auto" : "smooth" })));

  /* Frame ------------------------------------------------------------------ */

  let shown = null, seen = scrollY, T = 0, awake = false, before = 0, intro = calm.matches || scrollY > innerHeight * 0.5 ? 1 : 0;
  let blinkAt = 2500, look = [0, 0], up = 0.1, tilt = [0.3, 0, 0], fade = 1, slow = 0, frames = 0, still = 0;
  T = intro ? tape.rest : 0;
  const wake = () => { still = 0; if (!awake && !document.hidden) { awake = true; delete canvas.dataset.rest; before = performance.now(); requestAnimationFrame(frame); } };

  function frame(now) {
    const gap = now - before, dt = clamp(gap / 1000, 0.001, 0.05);
    before = now;
    tune(gap);
    const to = clamp(scrollY, 0, root.scrollHeight);
    seen = calm.matches || Math.abs(to - seen) > innerHeight * 6 ? to : mix(seen, to, 1 - Math.exp(-dt * 9));
    if (Math.abs(to - seen) < 0.3) seen = to;
    const state = stateAt(seen);
    let moving = seen !== to;

    // Klein writes its name, then scroll takes over.
    if (intro < 1) {
      intro = Math.min(1, intro + dt / (scrollY > 40 ? 0.7 : 3.6));
      T = tape.rest * (intro < 0.5 ? mix(intro, 2 * intro * intro, 0.55) : mix(intro, 1 - 2 * (1 - intro) ** 2, 0.55));
      moving = true;
    } else T = state.t;

    const changed = shown && calm.matches && shown.cam.y !== state.cam.y;
    shown = state;
    if (changed) fade = 0;
    if (fade < 1) { fade = Math.min(1, fade + dt * 4); moving = true; }
    bed.aim(state.cam);

    // Touch layer
    const inGarden = seen > bands.undo.from - innerHeight * 0.45 && seen < bands.undo.to + innerHeight * 0.45;
    if (inGarden !== playing) {
      playing = inGarden; taken = 0; quiet = 0; rewinding = null; strokes = []; hand.last = null; tell();
      demo = playing && !played && !calm.matches ? { t: -1.1, i: -1 } : null;
    }
    if (demo && taken && demo.i < 0) demo = null;
    if (demo && demo.t < 0) demo.t += dt; else ghost(dt);
    if (rewinding) {
      rewinding.r += dt * (6 + rewinding.r * 5);
      if (rewinding.r > 13 || calm.matches) { finishRewind(); if (!taken) bed.pushTouch({ heal: 0 }); } else bed.pushTouch({ undo: rewinding });
      stir = 1;
    } else if (strokes.length || stir > 0 || moving) {
      const heal = playing ? 1 : Math.exp(-dt / 3.2);
      bed.pushTouch({ strokes, heal: strokes.length ? 1 : heal });
      strokes = [];
      stir -= dt / (playing ? 1.2 : 10);
    }

    draw(now, dt, state);
    placeWindow(state);
    placeLabels();
    const i = Math.floor(clamp((to - bands.thread.from) / (bands.thread.to - bands.thread.from), 0, 0.999) * 6);
    showTurn(i);

    if (moving || stir > 0 || demo || rewinding || blinking(now) || settling) still = 0; else still++;
    if (still < 4 && !document.hidden) requestAnimationFrame(frame);
    else { awake = false; canvas.dataset.rest = ""; if (!document.hidden) nap(now); }
  }
  let napping = 0, settling = false;
  /** Nothing moves: stop drawing until the next blink. */
  function nap(now) { clearTimeout(napping); if (!calm.matches) napping = setTimeout(wake, Math.max(30, blinkAt - now)); }
  function blinking(now) {
    if (calm.matches) return false;
    if (now > blinkAt + 190) blinkAt = now + 2200 + Math.random() * 3600;
    return now > blinkAt - 20;
  }
  const lid = (now) => { const k = (now - blinkAt) / 190; return k <= 0 || k >= 1 || calm.matches ? 1 : Math.abs(k - 0.5) * 2; };

  let peek = 0;
  const final = $("#final");
  for (const [n, v] of [["pointerenter", 1], ["focus", 1], ["pointerleave", 0], ["blur", 0]]) final.addEventListener(n, () => { peek = v; wake(); });

  function draw(now, dt, { cam, sun, pool }) {
    const p = tape.pose(T), k = 1 - Math.exp(-dt * 11);
    const [px, py] = bed.project(p.x, p.y, 0.2);
    const gaze = hand.inside && !coarse ? [clamp((hand.nx - px) * 0.32, -0.2, 0.2), clamp((hand.ny - py) * 0.3, -0.17, 0.17)] : [clamp(p.dx * 0.16, -0.16, 0.16), clamp(p.dy * 0.12, -0.12, 0.12)];
    look = look.map((v, i) => mix(v, gaze[i], k));
    // At the very end Klein has dug itself in, and comes up if you get close.
    const home = ramp(tape.end - 1.4, tape.end - 0.05, T);
    const near = hand.inside && Math.hypot(hand.nx - px, (hand.ny - py) / aspect) < 0.2 ? 1 : 0;
    const lift = mix(0.1, Math.max(peek, near) ? 0.16 : -0.19, home);
    up = mix(up, lift, 1 - Math.exp(-dt * (lift > up ? 14 : 5)));
    const lean = p.air ? 0.3 - p.air * 0.5 : 0.3 + p.dy * 0.13;
    const want = [mix(lean, 0.04, home), p.dx * 0.2, -p.dx * 0.16 + (p.k ? Math.sin(p.k * Math.PI) * 0.5 : 0)];
    tilt = tilt.map((v, i) => mix(v, want[i], k));
    settling = Math.abs(up - lift) > 0.002 || look.some((v, i) => Math.abs(v - gaze[i]) > 0.002) || tilt.some((v, i) => Math.abs(v - want[i]) > 0.004);
    const size = mix(0.25, 0.31, ramp(tape.rest + 0.4, tape.rest + 3, T));
    // The next logo rises out of the powder as Klein gets close.
    for (const a of agents) a.rise = a.colour = ramp(a.at - 6.5, a.at - 2.2, T);
    if (tall) for (const t of tools) t.rise = t.colour = 1 - ramp(-88.4, -89.8, cam.y);
    const tiles = [];
    const split = ramp(tape.fork + 0.5, tape.fork + 1.7, T) * (1 - ramp(tape.merge - 1.7, tape.merge - 0.5, T));
    const worker = split > 0.5, squint = Math.abs(split * 2 - 1);
    tiles.push({ x: p.x, y: p.y, z: up + p.air, size, turn: turn(...tilt), look: worker ? [0, 0] : look, lid: split > 0 && split < 1 ? Math.min(squint, lid(now)) : lid(now), decal: worker ? layer("claude") : -1 });
    if (T > tape.fork && T < tape.merge) tape.lanes.forEach((pose, i) => {
      const q = pose(T);
      tiles.push({ x: q.x, y: q.y, z: 0.1 - (1 - split) * 0.02, size: size * mix(0.6, 1, split), turn: turn(0.3 + q.dy * 0.13, q.dx * 0.2, -q.dx * 0.16), lid: squint, decal: worker ? layer(i ? "cursorface" : "codex") : -1 });
    });
    bed.draw({ head: T, tiles, logos: [...agents, git, ...tools], sun, pool, fade: calm.matches ? fade : 1,
      slab: { ...WINDOW, on: ramp(-30.5, -34, cam.y) * (cam.y > -50 ? 1 : 0) },
      nest: [END[0], END[1], home * clamp((0.12 - up) / 0.2)],
      rake: { x: GARDEN[0], y: GARDEN[1], r: 7.1, on: cam.y < -40 && cam.y > -70 ? 1 : 0 } });
  }

  /** Lays the screenshot flat in the tray: a homography from its box to four projected corners. */
  function placeWindow({ cam }) {
    const on = cam.y < -31.5 && cam.y > -49;
    pane.style.visibility = on ? "visible" : "hidden";
    if (!on) return;
    const at = (x, y) => { const [nx, ny] = bed.project(WINDOW.x + x * WINDOW.w, WINDOW.y + y * WINDOW.h, 0.03); return [((nx + 1) / 2) * W, ((1 - ny) / 2) * H]; };
    const [a, b, c, d] = [at(-1, 1), at(1, 1), at(1, -1), at(-1, -1)];
    const sx = a[0] - b[0] + c[0] - d[0], sy = a[1] - b[1] + c[1] - d[1];
    const [x1, y1, x2, y2] = [b[0] - c[0], b[1] - c[1], d[0] - c[0], d[1] - c[1]], det = x1 * y2 - x2 * y1;
    const g = (sx * y2 - x2 * sy) / det, h = (x1 * sy - sx * y1) / det;
    const w = pane.offsetWidth, t = pane.offsetHeight;
    pane.style.transform = `matrix3d(${(b[0] - a[0] + g * b[0]) / w},${(b[1] - a[1] + g * b[1]) / w},0,${g / w},${(d[0] - a[0] + h * d[0]) / t},${(d[1] - a[1] + h * d[1]) / t},0,${h / t},0,0,1,0,${a[0]},${a[1]},0,1)`;
  }
  function placeLabels() {
    const top = tray.firstElementChild.getBoundingClientRect().top;
    if (Math.abs(top) > innerHeight * 1.1) return;
    tools.forEach((t, i) => {
      const [nx, ny] = bed.project(t.x, t.y - t.half * 0.92);
      labels[i].style.transform = `translate(calc(${((nx + 1) / 2) * W}px - 50%), ${((1 - ny) / 2) * H - top}px)`;
    });
  }

  /** Drop resolution if the machine can't keep up. */
  function tune(gap) {
    if (gap > 250) return;
    frames++; slow += gap;
    if (frames < 45) return;
    const mean = slow / frames;
    frames = slow = 0;
    if (mean > 23 && level < LEVELS.length - 1) { quality = LEVELS[++level]; bed.detail(quality); resize(); }
  }

  new ResizeObserver(measure).observe(document.body);
  addEventListener("resize", measure);
  addEventListener("scroll", wake, { passive: true });
  document.addEventListener("visibilitychange", wake);
  calm.addEventListener("change", () => { measure(); wake(); });
  canvas.addEventListener("webglcontextlost", () => { document.hidden || root.classList.remove("alive", "ready"); pane.removeAttribute("style"); });
  measure();
  T = intro ? stateAt(seen).t : 0;
  tell();
  root.classList.add("ready");
  wake();
}
if (!bed) { turns.forEach((li) => (li.style.opacity = 1)); }
