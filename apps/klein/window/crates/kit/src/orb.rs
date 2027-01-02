//! The orb beside what an agent is doing, drawn point by point as by `thinking-orbs` (MIT, © 2026 Jakub Antalik), in the one
//! size and the six states Klein uses.

use crate::ambient;
use hayai::*;
use klein_look::tokens;
use std::f64::consts::{PI, TAU};

/// What the orb says. Each tool has one.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum OrbState {
    Working,
    Searching,
    Solving,
    Connecting,
    Weaving,
    Shaping,
}
/// While the agent thinks.
pub const REASONING: OrbState = OrbState::Solving;

impl OrbState {
    /// `TOOL_ORB_STATE`, by the name of the kind of tool.
    pub fn of_tool(kind: &str) -> OrbState {
        match kind {
            "file_edit" => OrbState::Shaping,
            "search" | "web" => OrbState::Searching,
            "mcp" => OrbState::Connecting,
            "task" => OrbState::Weaving,
            _ => OrbState::Working,
        }
    }
    fn speed(self) -> f64 {
        match self {
            OrbState::Working => 3.9,
            OrbState::Searching => 2.665,
            OrbState::Solving => 1.95,
            OrbState::Connecting => 6.63,
            OrbState::Weaving => 2.75,
            OrbState::Shaping => 2.08,
        }
    }
    /// The picture at a time of its own, which runs `speed` times as fast as the clock.
    fn frame(self, t: f64) -> Frame {
        let mut f = match self {
            OrbState::Working => orbits(t),
            OrbState::Searching => globe(t),
            OrbState::Solving => rubik(t),
            OrbState::Connecting => web(t),
            OrbState::Weaving => braid(t),
            OrbState::Shaping => morph(t),
        };
        f.dots.retain(|d| d.a >= 0.02);
        let least = if self == OrbState::Shaping { 0.25 } else { 0.3 };
        f.dots.iter_mut().for_each(|d| d.r = d.r.max(least));
        // Those further away first.
        f.dots.sort_by(|a, b| a.z.total_cmp(&b.z));
        f.lines.retain(|l| l.a >= 0.02);
        f
    }
}

/// Drawn for 20 and shown in 14, as in Klein.
const DRAWN: f64 = 20.0;
const SHOWN: f64 = 14.0;
/// What it shows while nothing may move.
const STILL: f64 = 0.6;

/// Decoration beside a label that says what goes on. It rests while `paused`.
pub fn orb<M, N>(state: impl Prop<OrbState, M>, paused: impl Prop<bool, N>) -> El {
    let (state, paused) = (crate::live(state, OrbState::Working), crate::live(paused, false));
    let clock = ambient::clock(move || !paused.get());
    canvas(move |p| {
        let (s, t) = (state.get(), tokens());
        let f = s.frame(if reduced_motion() { STILL } else { clock.get() * s.speed() });
        let k = (SHOWN / DRAWN) as f32;
        let ink = |white: f64, a: f64| {
            let w = white.clamp(0.0, 1.0);
            let g = ((if t.dark { 1.0 - w } else { w }) * 255.0).round() as u8;
            rgb(u32::from_be_bytes([0, g, g, g])).a(a.min(1.0) as f32)
        };
        for l in &f.lines {
            let [x1, y1, x2, y2] = l.at.map(|v| v as f32 * k);
            p.line(x1, y1, x2, y2, l.w as f32 * k, ink(l.white, l.a));
        }
        for d in &f.dots {
            p.circle(d.x as f32 * k, d.y as f32 * k, d.r as f32 * k, ink(d.white, d.a));
        }
    })
    .size(SHOWN as f32, SHOWN as f32).shrink(0.0).semantics(|s| s.hidden = true)
}

struct Dot {
    x: f64,
    y: f64,
    z: f64,
    r: f64,
    white: f64,
    a: f64,
}
struct Line {
    at: [f64; 4],
    w: f64,
    white: f64,
    a: f64,
}
#[derive(Default)]
struct Frame {
    dots: Vec<Dot>,
    lines: Vec<Line>,
}

fn hash(a: f64, b: f64) -> f64 {
    let h = (a * 12.9898 + b * 78.233).sin() * 43758.5453;
    h - h.floor()
}
fn noise(x: f64, y: f64) -> f64 {
    let (xi, yi) = (x.floor(), y.floor());
    let ease = |v: f64| v * v * (3.0 - 2.0 * v);
    let (fx, fy) = (ease(x - xi), ease(y - yi));
    let (a, b, c, d) = (hash(xi, yi), hash(xi + 1.0, yi), hash(xi, yi + 1.0), hash(xi + 1.0, yi + 1.0));
    a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy
}
/// The `i`th of `n` directions spread evenly over a ball.
fn around(i: usize, n: usize) -> [f64; 3] {
    let y = 1.0 - 2.0 * (i as f64 + 0.5) / n as f64;
    let (r, a) = ((1.0 - y * y).sqrt(), i as f64 * PI * (3.0 - 5f64.sqrt()));
    [r * a.cos(), y, r * a.sin()]
}
/// Turned, tilted and seen from the front, in the middle of the drawing.
fn view(yaw: f64, tilt: f64, scale: f64) -> impl Fn([f64; 3]) -> [f64; 3] {
    let ((st, ct), (sy, cy)) = (tilt.sin_cos(), yaw.sin_cos());
    move |[x, y, z]| {
        let (x1, z1) = (x * cy + z * sy, -x * sy + z * cy);
        [DRAWN / 2.0 + x1 * scale, DRAWN / 2.0 - (y * ct - z1 * st) * scale, y * st + z1 * ct]
    }
}
/// Dots shrink less than the drawing does.
fn smaller() -> f64 {
    (DRAWN / 300.0).powf(0.6)
}

/// The points of a ball in rings: latitude and longitude.
fn rings(rings: usize, density: f64) -> Vec<(f64, f64)> {
    (0..=rings).flat_map(|i| {
        let lat = -PI / 2.0 + i as f64 / rings as f64 * PI;
        let n = (lat.cos().abs() * density).round().max(1.0) as usize;
        (0..n).map(move |j| (lat, j as f64 / n as f64 * TAU))
    }).collect()
}

fn orbits(t: f64) -> Frame {
    const GHOSTS: usize = 10;
    let (big, rs) = (DRAWN / 2.0 * 0.82, smaller());
    let pt = view(t * 0.12, 0.3, 1.0);
    let mut dots = vec![];
    for orbit in 0..3 {
        let [h1, h2, h3] = [1.7, 5.2, 8.9].map(|k| hash(orbit as f64, k));
        let ro = big * (0.45 + 0.52 * h1);
        let (th, phi) = (h1 * TAU, (2.0 * h2 - 1.0).acos());
        let n = [phi.sin() * th.cos(), phi.cos(), phi.sin() * th.sin()];
        let l = (n[0] * n[0] + n[1] * n[1]).sqrt().max(1e-6);
        let u = [-n[1] / l, n[0] / l, 0.0];
        let v = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
        let on = |a: f64| pt([0, 1, 2].map(|i| (u[i] * a.cos() + v[i] * a.sin()) * ro));
        let speed = (0.25 + 0.55 * h3) * if h3 > 0.5 { 1.0 } else { -1.0 };
        for k in 0..GHOSTS {
            let [x, y, z] = on(k as f64 / GHOSTS as f64 * TAU);
            dots.push(Dot { x, y, z, r: 2.16 * rs, white: 0.72, a: 0.5 * (0.4 + 0.6 * (z / ro + 1.0) / 2.0) });
        }
        for m in 0..3 {
            let [x, y, z] = on(t * speed + m as f64 / 3.0 * TAU + h2 * 6.0);
            let depth = (z / ro + 1.0) / 2.0;
            dots.push(Dot { x, y, z, r: (2.88 + 3.84 * depth) * rs, white: 0.3 - 0.22 * depth, a: 1.0 });
        }
    }
    Frame { dots, lines: vec![] }
}

fn globe(t: f64) -> Frame {
    const SPIN: f64 = 0.5;
    const DIM: f64 = 0.45;
    let pt = view(t * SPIN, 0.4 + 0.06 * (t * 0.35).sin(), DRAWN / 2.0 * 0.82);
    let scan = t * (SPIN + (1.7 - SPIN) * 4.335);
    let rs = smaller();
    let dots = rings(6, 14.0).into_iter().map(|(lat, lon)| {
        let [x, y, z] = pt([lat.cos() * lon.cos(), lat.sin(), lat.cos() * lon.sin()]);
        let depth = (z + 1.0) / 2.0;
        let apart = lon + t * SPIN - scan;
        let d = apart.sin().atan2(apart.cos());
        let boost = (-(d * d) / 0.18).exp() * z.max(0.0);
        Dot { x, y, z, r: (1.05 + 2.975 * depth + boost) * rs, white: 0.62 - 0.54 * depth, a: DIM + (1.0 - DIM) * boost.min(1.0) }
    }).collect();
    Frame { dots, lines: vec![] }
}

fn rubik(t: f64) -> Frame {
    const MOVES: usize = 14;
    const SLOT: f64 = 0.42;
    let pt = view(t * 0.55, 0.35 + 0.1 * (t * 0.9).sin(), DRAWN / 2.0 * 0.82);
    let rs = smaller();
    // The layer each move turns, and which way.
    let moves: Vec<(usize, f64, f64)> = (0..MOVES).map(|i| {
        let i = i as f64;
        let axis = (hash(i, 2.3) * 3.0).floor().min(2.0) as usize;
        let lo = -1.0 + 0.5 * (hash(i, 5.9) * 4.0).floor().min(3.0);
        (axis, lo, if hash(i, 7.7) < 0.5 { PI / 2.0 } else { -PI / 2.0 })
    }).collect();
    // How far each is done: one after the other, and back again.
    let (mut amount, mut active) = ([0.0; MOVES], None);
    let whole = 2.0 * MOVES as f64 * SLOT;
    let tc = t % (whole + 1.2);
    if tc < whole {
        let slot = (tc / SLOT).floor() as usize;
        let p = (tc - slot as f64 * SLOT) / SLOT;
        let ep = 1.0 - (1.0 - (p / 0.7).min(1.0)).powi(3);
        let (at, part) = if slot < MOVES { (slot, ep) } else { (2 * MOVES - 1 - slot, 1.0 - ep) };
        amount[..at].fill(1.0);
        amount[at] = part;
        active = Some(at);
    }
    let dots = rings(4, 12.0).into_iter().map(|(lat, lon)| {
        let mut p = [lat.cos() * lon.cos(), lat.sin(), lat.cos() * lon.sin()];
        let mut turning = false;
        for (i, &(axis, lo, angle)) in moves.iter().enumerate() {
            if amount[i] <= 0.0 || p[axis] < lo || p[axis] >= lo + 0.5 {
                continue;
            }
            turning |= active == Some(i);
            let (s, c) = (angle * amount[i]).sin_cos();
            let (a, b) = ((axis + 1) % 3, (axis + 2) % 3);
            (p[a], p[b]) = (p[a] * c - p[b] * s, p[a] * s + p[b] * c);
        }
        let [x, y, z] = pt(p);
        let depth = (z + 1.0) / 2.0;
        Dot { x, y, z, r: (1.14 + 3.23 * depth + if turning { 0.57 } else { 0.0 }) * rs, white: 0.62 - 0.54 * depth - if turning { 0.14 } else { 0.0 }, a: 1.0 }
    }).collect();
    Frame { dots, lines: vec![] }
}

fn web(t: f64) -> Frame {
    const NODES: usize = 8;
    const NEAR: f64 = 0.72;
    let pt = view(t * 0.12, 0.32, DRAWN / 2.0 * 0.8);
    let rs = smaller();
    let unit = |[x, y, z]: [f64; 3]| {
        let l = (x * x + y * y + z * z).sqrt().max(1e-6);
        [x / l, y / l, z / l]
    };
    let nodes: Vec<[f64; 3]> = (0..NODES).map(|i| {
        let (d, k) = (around(i, NODES), i as f64);
        let off = [noise(k * 0.31 + 9.0, t * 0.24), noise(k * 0.53 + 27.0, t * 0.21), noise(k * 0.77 + 55.0, t * 0.27)];
        unit([0, 1, 2].map(|c| d[c] + 0.3 * (off[c] - 0.5) * 2.0))
    }).collect();
    let mut f = Frame::default();
    for (i, a) in nodes.iter().enumerate() {
        for b in &nodes[i + 1..] {
            let apart = (0..3).map(|c| (a[c] - b[c]).powi(2)).sum::<f64>().sqrt();
            if apart < NEAR {
                let ([x1, y1, z1], [x2, y2, z2]) = (pt(*a), pt(*b));
                let depth = ((z1 + z2) / 2.0 + 1.0) / 2.0;
                f.lines.push(Line { at: [x1, y1, x2, y2], w: (0.8 * rs).max(0.6), white: 0.42, a: (1.0 - apart / NEAR) * (0.3 + 0.55 * depth) });
            }
        }
    }
    for (i, n) in nodes.iter().enumerate() {
        let [x, y, z] = pt(*n);
        let depth = (z + 1.0) / 2.0;
        let pulse = 1.0 + 0.25 * (t * 1.4 + i as f64 * 2.7).sin();
        f.dots.push(Dot { x, y, z, r: (2.128 + 2.736 * depth) * pulse * rs, white: 0.55 - 0.45 * depth, a: 1.0 });
    }
    // One signal on its way from node to node.
    let way = t * 0.55;
    let pick = |k: f64| (hash(way.floor(), k) * NODES as f64).floor() as usize;
    let (a, b) = (pick(1.7), pick(4.2));
    if a != b {
        let part = way - way.floor();
        let [x, y, z] = pt(unit([0, 1, 2].map(|c| nodes[a][c] + (nodes[b][c] - nodes[a][c]) * part)));
        let depth = (z + 1.0) / 2.0;
        f.dots.push(Dot { x, y, z, r: (2.128 * 1.5 + 2.736 * depth) * rs, white: 0.05, a: 0.5 + 0.5 * depth });
    }
    f
}

fn braid(t: f64) -> Frame {
    const GHOSTS: usize = 17;
    const STRAND: usize = 6;
    const TURNS: f64 = 3.0;
    let (big, rs) = (DRAWN / 2.0 * 0.76, smaller());
    let pt = view(t * 0.4, 0.3, 1.0);
    let mut dots = vec![];
    for i in 0..GHOSTS {
        let [x, y, z] = pt(around(i, GHOSTS).map(|v| v * big));
        dots.push(Dot { x, y, z, r: 0.8 * rs, white: 0.78, a: 0.1 + 0.22 * (z / big + 1.0) / 2.0 });
    }
    for s in 0..3 {
        let phase = s as f64 / 3.0 * TAU;
        for i in 0..STRAND {
            let along = i as f64 / STRAND as f64 + t * 0.045;
            let u = ((along - along.floor()) * 2.0 - 1.0) * 0.96;
            let end = ((1.0 - u.abs()) / 0.1).min(1.0);
            let a = u * PI * TURNS + phase;
            let weave = 1.0 + 0.075 * (u * PI * TURNS * 2.0 + phase * 2.0 + t * 0.8).sin();
            let r = (1.0 - u * u).max(0.0).sqrt() * big * weave;
            let [x, y, z] = pt([a.cos() * r, u * big * weave, a.sin() * r]);
            let depth = (z / big + 1.0) / 2.0;
            dots.push(Dot { x, y, z, r: (1.632 + 2.448 * depth) * rs, white: 0.55 - 0.45 * depth, a: end * (0.45 + 0.55 * depth) });
        }
    }
    Frame { dots, lines: vec![] }
}

/// The place this part of the way round an outline.
fn along(corners: &[[f64; 2]], part: f64) -> [f64; 2] {
    let n = corners.len();
    let sides: Vec<f64> = (0..n).map(|i| (corners[(i + 1) % n][0] - corners[i][0]).hypot(corners[(i + 1) % n][1] - corners[i][1])).collect();
    let (mut left, mut i) = (part * sides.iter().sum::<f64>(), 0);
    while left > sides[i] && i < n - 1 {
        left -= sides[i];
        i += 1;
    }
    let (a, b) = (corners[i], corners[(i + 1) % n]);
    let k = if sides[i] > 0.0 { (left / sides[i]).min(1.0) } else { 0.0 };
    [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k]
}

/// A circle, which becomes a triangle, which becomes a square.
fn morph(t: f64) -> Frame {
    const HOLD: f64 = 1.4;
    const TURN: f64 = 0.9;
    const SPREAD: f64 = 1.45;
    const M: usize = 160;
    // 34 dots, 0.53 as dense.
    const DOTS: usize = 18;
    let shape = |k: usize, f: f64| match k % 3 {
        0 => {
            let a = -PI / 2.0 + f * TAU;
            [a.cos() * 0.24, a.sin() * 0.24]
        }
        1 => along(&[[0.0, -0.26], [0.24, 0.16], [-0.24, 0.16]], f),
        _ => along(&[[0.0, -0.2], [0.2, -0.2], [0.2, 0.2], [-0.2, 0.2], [-0.2, -0.2]], f),
    };
    let tc = t % ((HOLD + TURN) * 3.0);
    let k = (tc / (HOLD + TURN)).floor() as usize;
    let local = tc - k as f64 * (HOLD + TURN);
    let m = if local > HOLD { (local - HOLD) / TURN } else { 0.0 };
    let m = m * m * (3.0 - 2.0 * m);
    let outline: Vec<[f64; 2]> = (0..M).map(|i| {
        let f = i as f64 / M as f64;
        let (a, b) = (shape(k, f), shape(k + 1, f));
        [(a[0] + (b[0] - a[0]) * m) * SPREAD, (a[1] + (b[1] - a[1]) * m) * SPREAD]
    }).collect();
    let pulse = 1.0 + 0.02 * (local * 3.1).sin();
    let r = (0.021231 * 1.35 * SPREAD * DRAWN).max(0.35);
    let dots = (0..DOTS).map(|i| {
        let [x, y] = along(&outline, i as f64 / DOTS as f64).map(|v| DRAWN / 2.0 + v * pulse * DRAWN);
        Dot { x, y, z: 0.0, r, white: 0.1, a: 1.0 }
    }).collect();
    Frame { dots, lines: vec![] }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `tests/orbs.json` holds what the library itself draws, asked with Node.
    #[test]
    fn orbs_are_those_of_the_library() {
        let all: serde_json::Value = serde_json::from_str(include_str!("../tests/orbs.json")).unwrap();
        for (name, s) in [
            ("working", OrbState::Working), ("searching", OrbState::Searching), ("solving", OrbState::Solving),
            ("connecting", OrbState::Connecting), ("weaving", OrbState::Weaving), ("shaping", OrbState::Shaping),
        ] {
            for shot in all[name].as_array().unwrap() {
                let t = shot["t"].as_f64().unwrap();
                let f = s.frame(t);
                let (dots, lines): (Vec<Vec<f64>>, Vec<Vec<f64>>) = (serde_json::from_value(shot["dots"].clone()).unwrap(), serde_json::from_value(shot["lines"].clone()).unwrap());
                assert_eq!((f.dots.len(), f.lines.len()), (dots.len(), lines.len()), "{name} at {t}");
                // Equally far away they may come in either order.
                for d in &f.dots {
                    let own = [d.x, d.y, d.r, d.white, d.a];
                    assert!(dots.iter().any(|o| o.iter().zip(own).all(|(a, b)| (a - b).abs() < 2e-3)), "{name} at {t}: {own:?}");
                }
                for l in &f.lines {
                    let own = [l.at[0], l.at[1], l.at[2], l.at[3], l.w, l.white, l.a];
                    assert!(lines.iter().any(|o| o.iter().zip(own).all(|(a, b)| (a - b).abs() < 2e-3)), "{name} at {t}: {own:?}");
                }
            }
        }
    }
}
