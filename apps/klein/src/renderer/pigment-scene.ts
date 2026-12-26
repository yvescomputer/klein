import type { ProviderId } from "@klein-kit/core";
import { createBed, turn, type Camera, type Logo, type Stroke } from "../../../../marketing/site/pigment/bed.js";
import { MARKS } from "../../../../marketing/site/pigment/marks.js";
import { createTape } from "../../../../marketing/site/pigment/thread.js";
import { createDust } from "./pigment-dust.js";
import { createGrains } from "./pigment-grains.js";
import { createLight } from "./pigment-light.js";
import type { PigmentSound } from "./pigment-sound.js";

/**
 * The first run's world: a tray of Klein blue pigment, on the engine that draws
 * the website. In the opening the tray sings and figures form in the powder;
 * grains lift off it, turn through one shape after another, and close up into
 * Klein, who drops and ploughs its name. During setup the same ground fills the
 * side panel, and Klein hops to a new place in it for every step.
 */
export type SceneStep = "Opening" | "Welcome" | "Agents" | "Workspace";

export interface PigmentScene {
  go(step: SceneStep): void;
  /** Agents that can chat stand up out of the powder in colour. */
  agents(ready: readonly ProviderId[]): void;
  dispose(): void;
}

/** The agents the bed has a mark for, two to a row. */
const LOGOS: readonly ProviderId[] = ["claude", "codex", "opencode", "cursor", "pi", "antigravity"];
const SLOT = { x: 3, y: -11, across: 2.15, down: 2.15 };
const GARDEN = { x: 3, y: -28 };

const NAME = { x: 2.95, y: 1 };
/** Where the grains gather and Klein appears, above the middle of the name. */
const ALOFT = 1.3;

// The opening, in seconds.
const LIFTS = 2;
const REVEALS = 6.4;
const DROPS = 7.7;
const LANDS = 8.6;
const WRITES = 8.8;
const WRITTEN = 13;
const SETTLED = 14.6;
/** Left open, the light stops drifting after this, so an idle window rests. */
const RESTS = 75;

/** Pairs of modes: the figures the powder moves through, simplest first. */
const FIGURES = [[1, 3], [2, 5], [3, 7], [5, 8]] as const;

const SMALLEST_PANEL = "(max-width: 899px)";
const DETAIL = [1, 0.8, 0.64, 0.5];

const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const mix = (a: number, b: number, k: number) => a + (b - a) * k;
const ease = (k: number) => k * k * (3 - 2 * k);
/** Softer still at both ends: for anything the whole picture follows. */
const glide = (k: number) => k * k * k * (k * (k * 6 - 15) + 10);
const ramp = (from: number, to: number, value: number) => ease(clamp((value - from) / (to - from)));

export function createPigmentScene(canvas: HTMLCanvasElement, calm: boolean, sound: PigmentSound | null = null): PigmentScene | null {
  const tape = createTape();
  const segments = tape.segments.filter((segment) => segment[4]! < tape.rest);
  const bed = createBed(canvas, { marks: LOGOS.map((id) => MARKS[id]!), segments });
  if (bed === null) return null;
  const dust = calm ? null : createDust(bed);
  const grains = calm ? null : createGrains(bed);
  const light = createLight(bed.gl);
  const dot = tape.pose(tape.rest);
  const start = tape.pose(0);
  const spots: Record<SceneStep, { x: number; y: number }> = {
    Opening: dot,
    Welcome: dot,
    Agents: { x: SLOT.x, y: SLOT.y - SLOT.down * 1.72 },
    Workspace: GARDEN,
  };
  const logos: Logo[] = LOGOS.map((_, i) => ({
    x: SLOT.x + ((i % 2) - 0.5) * SLOT.across,
    y: SLOT.y + (1 - Math.floor(i / 2)) * SLOT.down,
    half: 1.05, layer: i, rise: 0.3, colour: 0, high: 0.17,
  }));

  let step: SceneStep = "Opening";
  let ready: readonly ProviderId[] = [];
  let time = calm ? SETTLED : 0;
  let landed = calm;
  let head = calm ? tape.rest : 0;
  let hop: { from: { x: number; y: number }; to: { x: number; y: number }; k: number } | null = null;
  let spot = { x: dot.x, y: dot.y };
  let camera: Required<Camera> | null = null;
  /** How fast each part of the camera is moving, so it never starts or stops short. */
  const speed: Required<Camera> = { x: 0, y: 0, w: 0, pitch: 0, yaw: 0, sx: 0, sy: 0 };
  let lean = [0, 0];
  let since = 0;
  const played = new Set<string>();
  let shake = 0;
  let glare = 1.6;
  let warm = false;
  let look = [0, 0];
  let tilt = [0.3, 0, 0];
  let blinkAt = 0;
  let strokes: Stroke[] = [];
  let stir = 0;
  const hand: { x: number; y: number; inside: boolean; last: [number, number] | null } = { x: 0, y: 0, inside: false, last: null };

  let level = 0;
  let frames = 0;
  let spent = 0;
  function resize(): void {
    const { clientWidth, clientHeight } = canvas;
    if (clientWidth === 0 || clientHeight === 0) return;
    const scale = Math.min(devicePixelRatio, 2, Math.sqrt(4.2e6 / (clientWidth * clientHeight))) * DETAIL[level]!;
    const width = Math.max(2, Math.round(clientWidth * scale));
    const height = Math.max(2, Math.round(clientHeight * scale));
    if (canvas.width === width && canvas.height === height) return;
    canvas.width = width;
    canvas.height = height;
  }
  /** Steps the detail down on a machine that can't keep up. */
  function tune(gap: number): void {
    if (gap > 250) return;
    frames++;
    spent += gap;
    if (frames < 45) return;
    if (spent / frames > 23 && level < DETAIL.length - 1) {
      bed!.detail(DETAIL[++level]!);
      resize();
    }
    frames = spent = 0;
  }

  function wanted(): Required<Camera> {
    const aspect = canvas.width / canvas.height;
    const wide = (w: number, h: number) => Math.max(w, h * aspect);
    if (step === "Welcome") return { x: dot.x + 0.1, y: dot.y - 0.35, w: wide(3.5, 5.2), pitch: 0.62, yaw: -0.14, sx: 0, sy: 0.02 };
    if (step === "Agents") return { x: SLOT.x, y: SLOT.y - 0.7, w: wide(4.8, 9.2), pitch: 0.3, yaw: 0, sx: 0, sy: 0 };
    if (step === "Workspace") return { x: GARDEN.x, y: GARDEN.y + 0.2, w: wide(5.4, 8), pitch: 0.58, yaw: 0.16, sx: 0, sy: 0 };
    // Four places to watch from, each drifting on its own; the camera is always somewhere between two.
    const swing = (from: number, to: number) => glide(clamp((time - from) / (to - from)));
    const views: [number, Required<Camera>][] = [
      // Low over the figures, turning with them.
      [1, { ...NAME, w: mix(5.2, 9.4, swing(0, 5)), pitch: mix(0.98, 0.5, swing(0, 4.6)), yaw: mix(-1.25, 0.1, swing(0, 6.4)), sx: 0, sy: -0.1 }],
      // Up to what is gathering above them, and closer as it closes up.
      [swing(2.4, 5.2), { ...NAME, w: mix(8.2, 5.4, swing(3.4, 6.6)), pitch: 0.88, yaw: mix(-0.5, 0.42, swing(2.4, 8)), sx: 0, sy: -0.42 }],
      // Behind Klein, swinging from one side of the word to the other.
      [swing(DROPS - 0.5, LANDS + 0.5), follow()],
      [swing(WRITTEN - 1.9, SETTLED), { ...NAME, w: wide(9.2, 6), pitch: 0.4, yaw: 0, sx: 0, sy: 0.1 }],
    ];
    const seen = { ...views[0]![1] };
    for (const [share, view] of views) for (const key of Object.keys(seen) as (keyof Camera)[]) seen[key] = mix(seen[key], view[key], share);
    // Leaning with the pointer is what gives the relief its depth.
    seen.yaw += lean[0]! * 0.13;
    seen.pitch += lean[1]! * 0.07 + Math.sin(since * 0.32) * 0.012 * ramp(SETTLED - 1, SETTLED + 2, since);
    return seen;
  }
  /** The stretch of the word around Klein, averaged, so the pen's small turns don't shake the camera. */
  function follow(): Required<Camera> {
    let x = 0;
    let y = 0;
    for (let i = -6; i <= 6; i++) {
      const at = tape.pose(clamp(head + i * 0.22, 0, tape.rest));
      x += at.x / 13;
      y += at.y / 13;
    }
    const through = glide(clamp((time - LANDS) / (WRITTEN - LANDS)));
    return { x: x + 0.1, y: y + 0.15, w: mix(4.2, 4.7, through), pitch: mix(0.95, 0.8, through), yaw: mix(-0.5, 0.45, through), sx: 0, sy: -0.02 };
  }

  /** The powder gives way round Klein where it lands: a dent with a raised edge. */
  function crater(x: number, y: number): void {
    const sides = 14;
    const reach = 0.36;
    const edge = (i: number) => {
      const angle = (i / sides) * Math.PI * 2;
      return [x + Math.cos(angle) * reach, y + Math.sin(angle) * reach];
    };
    for (let i = 0; i < sides; i++) strokes.push({ line: [...edge(i), ...edge(i + 1)], radius: 0.13, depth: 0.075 });
    stir = 1;
  }

  /** Runs once, the first time the opening gets this far. */
  function cue(name: string, at: number, run: () => void): void {
    if (calm || time < at || played.has(name)) return;
    played.add(name);
    // Skipped past, a sound would only trail after the picture.
    if (step === "Opening") run();
  }

  function draw(dt: number, now: number): boolean {
    const pace = (rate: number) => calm ? 1 : 1 - Math.exp(-dt * rate);
    let moving = false;
    const opening = step === "Opening";
    since += dt;
    if (opening && !calm && since < RESTS) moving = true;

    // Where Klein is.
    let air = 0;
    let heading = [0, 0];
    let size = 0.27;
    let roll = 0;
    if (time < SETTLED) {
      time = Math.min(SETTLED, time + dt * (opening ? 1 : 9));
      moving = true;
    }
    cue("rise", 0.05, () => sound?.rise(REVEALS - time));
    cue("reveal", REVEALS, () => { sound?.reveal(); shake = 1.3; });
    cue("settle", WRITTEN + 0.1, () => sound?.settle());
    const before = head;
    const k = clamp((time - WRITES) / (WRITTEN - WRITES));
    head = tape.rest * mix(k, glide(k), 0.4);
    const pose = tape.pose(head);
    if (opening && !hop) spot = { x: pose.x, y: pose.y };
    if (time < LANDS) {
      // It hangs in the light where the grains closed up, then dives to the start of its name.
      const fall = clamp((time - DROPS) / (LANDS - DROPS));
      const over = glide(fall);
      spot = { x: mix(NAME.x, start.x, over), y: mix(NAME.y, start.y, over) };
      const hang = clamp((time - REVEALS) / (DROPS - REVEALS));
      air = mix(ALOFT + 0.22 * Math.sin(hang * Math.PI), 0, fall ** 2.2) + 0.3 * Math.sin(fall * Math.PI);
      size = mix(0.52, 0.27, over);
      roll = (1 - glide(clamp((time - REVEALS) / 1.25))) * -1.7 + fall * (1 - fall) * 1.6;
    } else if (head < tape.rest) {
      air = pose.air;
      heading = [pose.dx, pose.dy];
      if (pose.air === 0 && head > before) dust?.puff(pose.x, pose.y, Math.random() < dt * 330 ? 1 + Math.round(dt * 260) : 0, 0.75);
    }
    if (!landed && time >= LANDS) {
      landed = true;
      if (opening) {
        shake = 0.8;
        crater(start.x, start.y);
        dust?.puff(start.x, start.y, 620, 1.6);
        sound?.land();
      }
    }
    sound?.plough(opening && head > before && pose.air === 0 ? clamp((head - before) / Math.max(dt, 0.001) / 7) : 0, clamp((pose.x - NAME.x) / 3.5, -1, 1));
    if (hop) {
      hop.k = Math.min(1, hop.k + (calm ? 1 : dt / 1.15));
      const along = glide(hop.k);
      spot = { x: mix(hop.from.x, hop.to.x, along), y: mix(hop.from.y, hop.to.y, along) };
      air = 4 * hop.k * (1 - hop.k) * 1.6;
      moving = true;
      if (hop.k === 1) {
        hop = null;
        crater(spot.x, spot.y);
        dust?.puff(spot.x, spot.y, 400, 1.2);
      }
    }

    // Where the camera is: on a spring, so every change of mind is rounded off.
    const drift = pace(2.6);
    const pointer = opening && hand.inside && time > SETTLED - 1 ? [clamp(hand.x, -1, 1), clamp(hand.y, -1, 1)] : [0, 0];
    lean = lean.map((value, i) => mix(value, pointer[i]!, drift));
    const want = wanted();
    if (camera === null || calm) camera = { ...want };
    else {
      const stiff = opening ? 11 : 4.6;
      const slices = Math.max(1, Math.ceil(dt / 0.008));
      for (const key of Object.keys(want) as (keyof Camera)[]) {
        for (let i = 0; i < slices; i++) {
          speed[key] += (stiff * stiff * (want[key] - camera[key]) - 2 * stiff * speed[key]) * (dt / slices);
          camera[key] += speed[key] * (dt / slices);
        }
        if (Math.abs(camera[key] - want[key]) > 0.002 || Math.abs(speed[key]) > 0.004) moving = true;
      }
    }
    shake *= Math.exp(-dt * 4.5);
    bed!.aim({ ...camera, x: camera.x + Math.sin(now * 0.041) * shake * 0.045, y: camera.y + Math.cos(now * 0.053) * shake * 0.06 });

    // The powder: fingers plough it, and it slowly closes again.
    if (strokes.length > 0 || stir > 0 || time < SETTLED) {
      // The first dent has closed by the time the name is there to read.
      const heal = strokes.length > 0 ? 1 : Math.exp(-dt / (time < SETTLED ? 1.4 : 4));
      bed!.pushTouch({ strokes: strokes.splice(0), heal });
      stir -= dt / 12;
    }

    // Klein's own small movements.
    const [px, py] = bed!.project(spot.x, spot.y, 0.2);
    const gaze = hand.inside && time >= SETTLED
      ? [clamp((hand.x - px) * 0.3, -0.2, 0.2), clamp((hand.y - py) * 0.28, -0.17, 0.17)]
      : [clamp(heading[0]! * 0.16, -0.16, 0.16), clamp(heading[1]! * 0.12, -0.12, 0.12)];
    look = look.map((value, i) => mix(value, gaze[i]!, pace(9)));
    const facing = [air > 0 ? 0.3 - Math.min(air, 1) * 0.5 : 0.3 + heading[1]! * 0.13, heading[0]! * 0.2, -heading[0]! * 0.16 + (hop ? Math.sin(hop.k * Math.PI) * 0.4 : 0)];
    // Aloft it leans back to meet the camera's eye.
    if (time < LANDS) facing[0] = mix(0.62, 0.2, clamp((time - DROPS) / (LANDS - DROPS)));
    tilt = tilt.map((value, i) => mix(value, facing[i]!, pace(9)));
    if (look.some((value, i) => Math.abs(value - gaze[i]!) > 0.002) || tilt.some((value, i) => Math.abs(value - facing[i]!) > 0.004)) moving = true;
    const lid = calm || now < blinkAt || now > blinkAt + 190 ? 1 : Math.abs((now - blinkAt) / 190 - 0.5) * 2;
    if (now > blinkAt + 190) blinkAt = now + 2200 + Math.random() * 3600;
    if (lid < 1) moving = true;

    LOGOS.forEach((id, i) => {
      const logo = logos[i]!;
      // They wait for the camera, then come up one after the other.
      const up = ready.includes(id) && (step === "Agents" ? camera!.y < SLOT.y + 1.5 + i * 0.02 : step === "Workspace");
      const rise = up ? 1 : 0.3;
      const colour = up ? 1 : 0;
      if (Math.abs(logo.rise - rise) > 0.004 || Math.abs(logo.colour! - colour) > 0.004) moving = true;
      logo.rise = mix(logo.rise, rise, pace(3.4 - i * 0.35));
      logo.colour = mix(logo.colour!, colour, pace(2.6 - i * 0.25));
    });

    const after = time - REVEALS;
    // The figures: shaken up from nothing, thrown flat when Klein appears, and back around the finished name.
    const through = clamp((time - 0.4) / (REVEALS - 1.2)) * (FIGURES.length - 1);
    const at = Math.min(FIGURES.length - 2, Math.floor(through));
    const first = ramp(0.3, 1.8, time) * (1 - ramp(REVEALS - 0.1, REVEALS + 0.5, time));
    const again = ramp(WRITTEN - 0.4, SETTLED + 0.4, calm ? Infinity : since > SETTLED ? since : time) * ramp(-7, -3.4, camera.y);
    const wave = first > 0
      ? { ...NAME, high: first * mix(0.19, 0.3, through / (FIGURES.length - 1)), reach: 6.4, figure: [...FIGURES[at]!, ...FIGURES[at + 1]!], morph: glide(clamp((through - at) * 1.25 - 0.12)), still: [1, 1, 0] }
      : { ...NAME, high: again * 0.21, reach: 9.5, figure: [5, 8, 3, 10], morph: 0.5 - 0.5 * Math.cos(since * 0.21), still: [3.9, 1.75, 1] };
    const shock = after > 0 && after < 2.2 ? { ...NAME, r: 0.3 + 5.4 * after ** 0.72, high: 0.34 * Math.exp(-after * 1.7) } : undefined;

    const lamp = ramp(0, 1.8, time);
    const far = ramp(LANDS, SETTLED, time);
    const burst = after < 0 ? 0 : Math.exp(-after * 1.5);
    // Setup is for reading: its panel is lit more quietly.
    glare = mix(glare, opening ? 1.6 : 1.1, pace(2.5));
    // The lamp circles the tray while it sings, and every shadow turns with it.
    const turned = mix(2.65 + Math.sin(since * 0.16) * 0.1 * far, -1.5, 1 - glide(clamp(time / LANDS)));
    const height = mix(mix(0.3, 0.42, ramp(1, 5, time)), 0.62, far) + (after < 0 ? 0 : 0.55 * Math.exp(-after * 0.75));
    const sun = [Math.cos(turned) * 0.84, Math.sin(turned) * 0.84, height];
    const [fx, fy] = bed!.project(spot.x, spot.y, air);
    const gather = ramp(LIFTS, LIFTS + 2.5, time) * (1 - ramp(DROPS, LANDS, time));
    bed!.draw({
      head,
      tiles: time >= REVEALS ? [{ x: spot.x, y: spot.y, z: 0.1 + air, size, turn: turn(tilt[0]!, tilt[1]!, tilt[2]! + roll), look, lid }] : [],
      logos,
      wave: wave.high > 0.001 ? wave : undefined,
      shock,
      sun,
      pool: [mix(-0.35, fx * 0.6, gather), mix(0.55, fy * 0.6, gather), lamp * mix(1.2, glare, far) + (after < 0 ? 0 : 0.95 * Math.exp(-after * 0.7))],
      fade: ramp(0, 0.6, time),
      rake: { ...GARDEN, r: 7.1, on: camera.y < -14 ? 1 : 0 },
    });
    // Drawn once in the dark as well, unseen: the first draw is the slow one.
    if (!warm || (time > LIFTS && after < 3.2)) {
      warm = true;
      grains?.draw({ centre: [NAME.x, NAME.y, ALOFT + 0.1], time, form: Math.max(0, (time - LIFTS) / (REVEALS - LIFTS - 0.15)) * 3.45, burst: after < 0 ? -1 : after, light: after < 0 ? 1.25 : 0.75, sun });
    }
    if (dust?.draw(dt, lamp)) moving = true;
    light?.draw({
      bloom: mix(0.6, 0.45, far) + burst * 0.1,
      rays: ramp(4.6, REVEALS, time) * (after < 0 ? 0.7 : 0) + burst * 0.62,
      beams: lamp * mix(0.3, 0.42, far) * (opening ? 1 : 0.7),
      flash: after < 0 ? ramp(REVEALS - 0.7, REVEALS, time) * 0.25 : 0.62 * Math.exp(-after * 5) + 0.16 * Math.exp(-after * 0.9),
    }, [fx / 2 + 0.5, fy / 2 + 0.5], since);
    return moving || stir > 0 || strokes.length > 0;
  }

  // Frames stop while nothing moves, until Klein's next blink.
  let request = 0;
  let nap: number | undefined;
  let last = 0;
  let disposed = false;
  const narrow = matchMedia(SMALLEST_PANEL);
  function wake(): void {
    window.clearTimeout(nap);
    if (request !== 0 || disposed || document.hidden) return;
    last = performance.now();
    request = requestAnimationFrame(frame);
  }
  function frame(now: number): void {
    request = 0;
    const gap = now - last;
    last = now;
    tune(gap);
    // A narrow window has no panel to draw once the opening is over.
    const shown = step === "Opening" || !narrow.matches;
    if (!shown) return;
    if (draw(clamp(gap / 1000, 0.001, 0.08), now)) request = requestAnimationFrame(frame);
    else if (!calm) nap = window.setTimeout(wake, Math.max(30, blinkAt - now));
  }

  const listeners = new AbortController();
  const { signal } = listeners;
  window.addEventListener("pointermove", (event) => {
    const box = canvas.getBoundingClientRect();
    if (box.width === 0 || camera === null) return;
    hand.x = ((event.clientX - box.left) / box.width) * 2 - 1;
    hand.y = 1 - ((event.clientY - box.top) / box.height) * 2;
    hand.inside = true;
    if (event.target !== canvas || calm || !landed) hand.last = null;
    else {
      const to = bed.ray(hand.x, hand.y);
      const from = hand.last ?? to;
      hand.last = to;
      const radius = camera.w * (camera.w > 6 ? 0.0135 : 0.024);
      const pieces = Math.min(6, Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) / (radius * 2.5)));
      for (let i = 0; i < pieces; i++) {
        const at = (n: number) => [mix(from[0], to[0], n / pieces), mix(from[1], to[1], n / pieces)];
        strokes.push({ line: [...at(i), ...at(i + 1)], radius, depth: Math.min(0.17, radius * 0.95) * 0.75 });
      }
      if (strokes.length > 24) strokes.splice(0, strokes.length - 24);
      if (pieces > 0) stir = 1;
    }
    wake();
  }, { passive: true, signal });
  document.documentElement.addEventListener("pointerleave", () => { hand.inside = false; hand.last = null; wake(); }, { signal });
  document.addEventListener("visibilitychange", wake, { signal });
  narrow.addEventListener("change", wake, { signal });
  // Drawn in the same frame as the new size, or the canvas would flash empty.
  const sizes = new ResizeObserver(() => {
    resize();
    if (camera !== null) draw(0.001, performance.now());
    wake();
  });
  sizes.observe(canvas);
  resize();
  wake();

  return {
    go(next) {
      if (next === step) return;
      step = next;
      const to = spots[next];
      if (Math.hypot(to.x - spot.x, to.y - spot.y) > 0.05) hop = { from: { ...spot }, to, k: 0 };
      wake();
    },
    agents(ids) {
      ready = ids;
      wake();
    },
    dispose() {
      disposed = true;
      listeners.abort();
      sizes.disconnect();
      cancelAnimationFrame(request);
      window.clearTimeout(nap);
      bed.gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}
