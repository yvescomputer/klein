// The thread: every stroke Klein ploughs, in the order it ploughs them.
// Points are hand placed [x, y] with y up; a centripetal spline runs through
// them. Between two strokes Klein is in the air.

const SLANT = 0.2;

/** "Klein" in one hand: x-height 1, baseline 0. */
export const WORD = [
  // K, stem
  [[-0.32, 2.02], [-0.12, 2.3], [0.1, 2.28], [0.12, 1.75], [0.06, 0.95], [0.02, 0.3], [-0.12, 0.0], [-0.42, 0.03]],
  // K, arm and leg, then straight on through l, e, i and n
  [
    [1.42, 2.22], [1.12, 2.05], [0.7, 1.55], [0.3, 1.2], [0.05, 1.16], [0.02, 1.32], [0.24, 1.32], [0.5, 1.04],
    [0.74, 0.62], [0.96, 0.22], [1.26, 0.0], [1.58, 0.12],
    [1.92, 0.5], [2.22, 1.3], [2.28, 2.0], [2.1, 2.3], [1.9, 2.05], [1.86, 1.3], [1.9, 0.5], [2.08, 0.06], [2.42, 0.06],
    [2.82, 0.36], [3.14, 0.72], [3.12, 1.0], [2.86, 1.04], [2.66, 0.74], [2.7, 0.28], [2.98, 0.0], [3.34, 0.1],
    [3.66, 0.5], [3.8, 0.98], [3.76, 0.6], [3.78, 0.2], [3.98, 0.0], [4.24, 0.16],
    [4.48, 0.62], [4.6, 0.98], [4.58, 0.5], [4.56, 0.02], [4.66, 0.5], [4.94, 0.92], [5.24, 0.96], [5.36, 0.62],
    [5.34, 0.24], [5.52, 0.0], [5.86, 0.08],
  ],
];
export const DOT = [3.8, 1.62];

export const slant = ([x, y]) => [x + y * SLANT, y];

/** Even samples along a centripetal Catmull-Rom spline. */
export function spline(points, step) {
  const at = (i) => points[Math.max(0, Math.min(points.length - 1, i))];
  const ghost = (a, b) => [2 * a[0] - b[0], 2 * a[1] - b[1]];
  const dense = [];
  for (let i = 0; i < points.length - 1; i++) {
    const p1 = at(i), p2 = at(i + 1);
    const p0 = i ? at(i - 1) : ghost(p1, p2);
    const p3 = i + 2 < points.length ? at(i + 2) : ghost(p2, p1);
    const knot = (a, b) => Math.max(1e-4, Math.sqrt(Math.hypot(a[0] - b[0], a[1] - b[1])));
    const t1 = knot(p0, p1), t2 = t1 + knot(p1, p2), t3 = t2 + knot(p2, p3);
    const mix = (a, b, ta, tb, t) => {
      const k = (t - ta) / (tb - ta);
      return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
    };
    for (let n = 0; n < 24; n++) {
      const t = t1 + ((t2 - t1) * n) / 24;
      const a1 = mix(p0, p1, 0, t1, t), a2 = mix(p1, p2, t1, t2, t), a3 = mix(p2, p3, t2, t3, t);
      dense.push(mix(mix(a1, a2, 0, t2, t), mix(a2, a3, t1, t3, t), t1, t2, t));
    }
  }
  dense.push(at(points.length - 1));
  const out = [dense[0]];
  let carry = 0;
  for (let i = 1; i < dense.length; i++) {
    const [ax, ay] = dense[i - 1], [bx, by] = dense[i];
    const len = Math.hypot(bx - ax, by - ay);
    let d = step - carry;
    while (d <= len) {
      out.push([ax + ((bx - ax) * d) / len, ay + ((by - ay) * d) / len]);
      d += step;
    }
    carry = len - (d - step);
  }
  return out;
}

/** Where the six agents stand, in the order the thread meets them. */
export const AGENTS = [[1.3, -6.7], [5.3, -11.3], [1.1, -15.9], [5.2, -20.5], [1.1, -25.1], [5.2, -29.7]];
export const WINDOW = { x: 3, y: -39.4, w: 4.1, h: 4.1 / (1140 / 696) };
export const GARDEN = [3, -54];
export const FORK = { x: 3, top: -63.6, bottom: -74.6, lanes: [-1.55, 0, 1.55] };
export const TRAY = [3, -85];
export const END = [3, -99];

/** The one long stroke, from the tail of the n to the last grain. */
const ROUTE = [
  slant([5.86, 0.08]), [6.7, 0.42], [7.7, 0.2], [8.1, -0.9], [7.1, -2.0], [5.1, -2.5], [3.1, -3.0], [2.0, -4.2],
  [2.05, -5.5], [2.1, -6.7], [2.1, -8.0], [2.9, -9.1], [4.2, -9.4], [5.1, -10.1], [5.3, -11.2], [5.3, -12.5], [4.5, -13.7], [2.9, -14.2],
  [1.75, -15.2], [1.3, -16.4], [1.5, -17.7], [2.7, -18.7], [4.3, -19.2], [5.2, -20.3], [5.35, -21.7], [4.5, -23.0],
  [2.8, -23.5], [1.55, -24.5], [1.15, -25.8], [1.5, -27.1], [2.7, -28.0], [4.3, -28.5], [5.1, -29.5], [5.3, -30.9],
  [4.7, -32.6], [3.6, -34.0], [3.1, -35.6], [3, -39.4], [3, -43.4], [4.1, -45.4], [6.9, -46.6], [9.5, -49.2], [10.3, -53.4],
  [9.6, -57.6], [7.2, -60.6], [4.6, -61.3], [3.2, -62.2], [3, -63.6],
];
const lane = (dx) => [
  [FORK.x, FORK.top], [FORK.x + dx * 0.12, FORK.top - 0.7], [FORK.x + dx * 0.88, FORK.top - 1.9], [FORK.x + dx, FORK.top - 2.8],
  [FORK.x + dx, (FORK.top + FORK.bottom) / 2], [FORK.x + dx, FORK.bottom + 2.8], [FORK.x + dx * 0.88, FORK.bottom + 1.9],
  [FORK.x + dx * 0.12, FORK.bottom + 0.7], [FORK.x, FORK.bottom],
];
const HOME = [
  [FORK.x, FORK.bottom], [2.9, -76], [1.2, -77.3], [-2.6, -77.9], [-4.9, -79.6], [-5.3, -83], [-5.2, -87.4], [-4.9, -91.6],
  [-3.2, -94.6], [-0.2, -95.6], [2.3, -96.4], [3, -97.6], END,
];

const STEP = 0.07;
const lerp = (a, b, k) => a + (b - a) * k;

/** Lays every stroke on one tape, so a single number says where Klein is. */
export function createTape() {
  const strokes = [];
  const segments = [];
  let at = 0;
  const stroke = (points, { from = at, length } = {}) => {
    const p = spline(points, STEP);
    const span = length ?? (p.length - 1) * STEP;
    const s = { p, from, to: from + span };
    for (let i = 1; i < p.length; i++) {
      segments.push([...p[i - 1], ...p[i], from + (span * (i - 1)) / (p.length - 1), from + (span * i) / (p.length - 1)]);
    }
    return s;
  };
  const run = (points) => { const s = stroke(points); strokes.push(s); at = s.to; return s; };
  const hop = (a, b, high) => {
    const span = Math.hypot(b[0] - a[0], b[1] - a[1]) * 0.55 + 1.1;
    strokes.push({ hop: [a, b], high, from: at, to: at + span });
    at += span;
  };
  const dot = slant(DOT);
  const word = WORD.map((s) => s.map(slant));
  run(word[0]);
  hop(word[0].at(-1), word[1][0], 0.5);
  run(word[1]);
  hop(word[1].at(-1), dot, 0.75);
  const rest = at;
  hop(dot, ROUTE[0], 0.7);
  const thread = run(ROUTE);
  const fork = at;
  const middle = run(lane(FORK.lanes[1]));
  const lanes = [FORK.lanes[0], FORK.lanes[2]].map((dx) => stroke(lane(dx), { from: middle.from, length: middle.to - middle.from }));
  const merge = at;
  run(HOME);

  const along = (s, t) => {
    const k = Math.max(0, Math.min(1, (t - s.from) / (s.to - s.from))) * (s.p.length - 1);
    const i = Math.min(s.p.length - 2, Math.floor(k));
    const [a, b] = [s.p[i], s.p[i + 1]];
    return { x: lerp(a[0], b[0], k - i), y: lerp(a[1], b[1], k - i), dx: (b[0] - a[0]) / STEP, dy: (b[1] - a[1]) / STEP, air: 0 };
  };
  const pose = (t) => {
    const s = strokes.find((s) => t < s.to) ?? strokes.at(-1);
    if (!s.hop) return along(s, t);
    const k = Math.max(0, Math.min(1, (t - s.from) / (s.to - s.from))), e = k * k * (3 - 2 * k);
    const [a, b] = s.hop;
    return { x: lerp(a[0], b[0], e), y: lerp(a[1], b[1], e), dx: 0, dy: 0, air: 4 * k * (1 - k) * s.high, k };
  };
  /** Tape position closest to a point, on the long stroke. */
  const near = ([x, y]) => {
    let best = 1e9, bi = 0;
    thread.p.forEach((q, i) => { const d = Math.hypot(q[0] - x, q[1] - y); if (d < best) { best = d; bi = i; } });
    return thread.from + ((thread.to - thread.from) * bi) / (thread.p.length - 1);
  };
  segments.sort((a, b) => a[4] - b[4]);
  return { segments, pose, near, rest, fork, merge, thread, end: at, lanes: lanes.map((s) => (t) => along(s, t)) };
}
