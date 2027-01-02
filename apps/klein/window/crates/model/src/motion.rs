//! Movement that only depends on the time: the line of light behind a new chat (`ui/start-line-draw.ts`) and the slow
//! clock of everything that moves while an agent works (`ambient.ts`).

/// One crossing. Lengths are in window heights from the middle; angles in radians.
struct Pass {
    /// The way the light runs along the curve: 1 is left to right.
    way: f64,
    angle: [f64; 2],
    /// How far the curve sits from the middle, across its own direction.
    offset: [f64; 2],
    /// How deep the curve bows.
    bend: [f64; 2],
}

const PASSES: [Pass; 4] = [
    Pass {
        way: 1.0,
        angle: [0.38, 0.12],
        offset: [-0.4, 0.04],
        bend: [0.5, 0.3],
    },
    Pass {
        way: -1.0,
        angle: [-0.24, -0.5],
        offset: [0.36, 0.02],
        bend: [-0.3, -0.52],
    },
    Pass {
        way: 1.0,
        angle: [-0.36, -0.08],
        offset: [0.4, 0.1],
        bend: [-0.46, -0.28],
    },
    Pass {
        way: -1.0,
        angle: [0.2, 0.5],
        offset: [-0.34, 0.06],
        bend: [0.3, 0.5],
    },
];

/// Seconds a crossing takes, and the dark between two.
pub const PASS_S: f64 = 12.0;
pub const REST_S: f64 = 1.5;

#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pose {
    pub angle: f64,
    pub offset: f64,
    pub bend: f64,
    /// A slow swell on top of the bow, so the curve is never a plain arc.
    pub swell: f64,
    pub way: f64,
    /// Where the front of the light is along the curve, in half-lengths: -1 and 1 are past the window's edges.
    pub head: f64,
    /// How long the light trails: stretched while it is quick, gathered while it lingers.
    pub tail: f64,
    pub level: f64,
}

fn smooth(x: f64) -> f64 {
    let t = x.clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

/// In quickly, slow through the middle, away again: -1 to 1 over 0 to 1.
pub fn travel(u: f64) -> f64 {
    let v = 2.0 * u - 1.0;
    0.3 * v + 0.7 * v.powi(3)
}

/// Where everything is `seconds` after the page opened.
pub fn pose_at(seconds: f64) -> Pose {
    let cycle = PASS_S + REST_S;
    let count = (seconds / cycle).floor();
    let pass = &PASSES[count as usize % PASSES.len()];
    let u = ((seconds - count * cycle) / PASS_S).min(1.0);
    let drift = smooth(u);
    let mix = |[from, to]: [f64; 2]| from + (to - from) * drift;
    let speed = 0.3 + 2.1 * (2.0 * u - 1.0).powi(2);
    Pose {
        angle: mix(pass.angle),
        offset: mix(pass.offset),
        bend: mix(pass.bend),
        swell: seconds * 0.23,
        way: pass.way,
        head: travel(u),
        tail: 0.55 + 0.32 * speed,
        level: smooth(u / 0.05) * smooth((1.0 - u) / 0.12),
    }
}

/// Spinners, shimmering labels, pulsing dots and the orbs all move in the same frame, this many times a second, and not
/// at all while another window has the keyboard.
pub const AMBIENT_FPS: f64 = 10.0;
const STEP: f64 = 1000.0 / AMBIENT_FPS;

/// How long from `now` to the next step, in milliseconds. A timer may fire a little before its step; that step is not
/// run twice.
pub fn until_next_step(now: f64) -> f64 {
    let left = STEP - (now % STEP);
    if left < STEP / 4.0 { left + STEP } else { left }
}
