import type { ProviderId } from "@klein-kit/core";
import { createBed, turn, type Camera, type Logo, type Stroke } from "../../../../marketing/site/pigment/bed.js";
import { MARKS } from "../../../../marketing/site/pigment/marks.js";
import { createTape } from "../../../../marketing/site/pigment/thread.js";
import { createDust } from "./pigment-dust.js";

/**
 * The first run's world: a tray of Klein blue pigment, on the engine that draws
 * the website. In the opening the lamp comes up, Klein drops in and ploughs its
 * name with the camera close behind. During setup the same ground fills the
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

// The opening, in seconds.
const LANDS = 1.25;
const WRITES = 1.75;
const WRITTEN = 7;
const SETTLED = 8.4;

const SMALLEST_PANEL = "(max-width: 899px)";
const DETAIL = [1, 0.8, 0.64, 0.5];

const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const mix = (a: number, b: number, k: number) => a + (b - a) * k;
const ease = (k: number) => k * k * (3 - 2 * k);
const ramp = (from: number, to: number, value: number) => ease(clamp((value - from) / (to - from)));

export function createPigmentScene(canvas: HTMLCanvasElement, calm: boolean): PigmentScene | null {
  const tape = createTape();
  const segments = tape.segments.filter((segment) => segment[4]! < tape.rest);
  const bed = createBed(canvas, { marks: LOGOS.map((id) => MARKS[id]!), segments });
  if (bed === null) return null;
  const dust = calm ? null : createDust(bed);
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
  let shake = 0;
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
    const name = { x: 2.95, y: 1, w: wide(9.2, 6), pitch: 0.36, yaw: 0, sx: 0, sy: 0.1 };
    const back = ramp(WRITTEN - 1.5, SETTLED, time);
    if (back === 1) return name;
    // Low and close behind Klein, swinging from one side of the word to the other.
    const at = tape.pose(head);
    const through = clamp(head / tape.rest);
    const chase = { x: at.x + 0.15, y: at.y + 0.25, w: mix(4.6, 3.7, ramp(0, WRITES + 0.6, time)), pitch: mix(0.95, 0.86, through), yaw: mix(-0.6, 0.5, through), sx: 0, sy: -0.05 };
    const blend = (key: keyof Camera) => mix(chase[key], name[key], back);
    return { x: blend("x"), y: blend("y"), w: blend("w"), pitch: blend("pitch"), yaw: blend("yaw"), sx: blend("sx"), sy: blend("sy") };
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

  function draw(dt: number, now: number): boolean {
    const pace = (rate: number) => calm ? 1 : 1 - Math.exp(-dt * rate);
    let moving = false;

    // Where Klein is.
    let air = 0;
    let heading = [0, 0];
    if (time < SETTLED) {
      time = Math.min(SETTLED, time + dt * (step === "Opening" ? 1 : 6));
      moving = true;
    }
    const before = head;
    const k = clamp((time - WRITES) / (WRITTEN - WRITES));
    head = tape.rest * mix(k, ease(k), 0.6);
    const pose = tape.pose(head);
    if (step === "Opening" && !hop) spot = { x: pose.x, y: pose.y };
    if (head < tape.rest) {
      air = pose.air;
      heading = [pose.dx, pose.dy];
      if (time < LANDS) air = 9 * (1 - (time / LANDS) ** 2);
      else if (!landed) {
        landed = true;
        shake = 1;
        crater(start.x, start.y);
        dust?.puff(start.x, start.y, 700, 1.7);
      }
      if (pose.air === 0 && head > before) dust?.puff(pose.x, pose.y, 6, 0.75);
    }
    if (hop) {
      hop.k = Math.min(1, hop.k + (calm ? 1 : dt / 1.05));
      const along = ease(hop.k);
      spot = { x: mix(hop.from.x, hop.to.x, along), y: mix(hop.from.y, hop.to.y, along) };
      air = 4 * hop.k * (1 - hop.k) * 1.5;
      moving = true;
      if (hop.k === 1) {
        hop = null;
        crater(spot.x, spot.y);
        dust?.puff(spot.x, spot.y, 400, 1.2);
      }
    }

    // Where the camera is.
    const want = wanted();
    if (camera === null || calm) camera = want;
    else {
      const rate = pace(step === "Opening" ? 3.4 : 4.2);
      for (const key of Object.keys(want) as (keyof Camera)[]) {
        if (Math.abs(camera[key] - want[key]) > 0.002) moving = true;
        camera[key] = mix(camera[key], want[key], rate);
      }
    }
    shake *= Math.exp(-dt * 6);
    bed!.aim({ ...camera, x: camera.x + Math.sin(now * 0.07) * shake * 0.05, y: camera.y + Math.cos(now * 0.09) * shake * 0.07 });

    // The powder: fingers plough it, and it slowly closes again.
    if (strokes.length > 0 || stir > 0 || moving) {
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
    look = look.map((value, i) => mix(value, gaze[i]!, pace(11)));
    const lean = [air > 0 ? 0.3 - Math.min(air, 1) * 0.5 : 0.3 + heading[1]! * 0.13, heading[0]! * 0.2, -heading[0]! * 0.16 + (hop ? Math.sin(hop.k * Math.PI) * 0.4 : 0)];
    tilt = tilt.map((value, i) => mix(value, lean[i]!, pace(11)));
    if (look.some((value, i) => Math.abs(value - gaze[i]!) > 0.002) || tilt.some((value, i) => Math.abs(value - lean[i]!) > 0.004)) moving = true;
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

    const lamp = ramp(0.1, 2.2, time);
    const far = ramp(WRITTEN - 1.5, SETTLED, time);
    bed!.draw({
      head,
      tiles: [{ x: spot.x, y: spot.y, z: 0.1 + air, size: 0.27, turn: turn(tilt[0]!, tilt[1]!, tilt[2]!), look, lid }],
      logos,
      // Raking light at first, so every grain throws a shadow; higher once the name is there to read.
      sun: [mix(-0.85, -0.62, far), mix(0.4, 0.5, far), mix(0.26, 0.5, far)],
      pool: [mix(-0.5, -0.35, far), mix(0.3, 0.6, far), mix(0, 1.08, lamp)],
      fade: ramp(0, 0.7, time),
      rake: { ...GARDEN, r: 7.1, on: camera.y < -14 ? 1 : 0 },
    });
    if (dust?.draw(dt, lamp)) moving = true;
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
    if (draw(clamp(gap / 1000, 0.001, 0.05), now)) request = requestAnimationFrame(frame);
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
