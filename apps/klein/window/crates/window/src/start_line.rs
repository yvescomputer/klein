//! One long curve of light crossing the window behind a new chat, sharp where it is in focus and blurred where it is not.

use std::cell::Cell;
use std::time::Duration;

use hayai::*;
use klein_look::motion::{Curve, eased};
use klein_look::tokens;

/// As long as the line takes to fade.
const FADE: f32 = 0.6;
const EASE_OUT: Curve = Curve(0.16, 1.0, 0.3, 1.0);
/// Seconds a crossing takes, and the dark between two.
const PASS: f32 = 12.0;
const REST: f32 = 1.5;
/// What stands still where motion is off.
const STILL: f32 = 5.0;

/// One crossing. Lengths are in window heights from the middle; angles in radians.
struct Pass {
    /// The way the light runs along the curve: 1 is left to right.
    way: f32,
    angle: [f32; 2],
    /// How far the curve sits from the middle, across its own direction.
    offset: [f32; 2],
    /// How deep the curve bows.
    bend: [f32; 2],
}
const PASSES: [Pass; 4] = [
    Pass { way: 1.0, angle: [0.38, 0.12], offset: [-0.4, 0.04], bend: [0.5, 0.3] },
    Pass { way: -1.0, angle: [-0.24, -0.5], offset: [0.36, 0.02], bend: [-0.3, -0.52] },
    Pass { way: 1.0, angle: [-0.36, -0.08], offset: [0.4, 0.1], bend: [-0.46, -0.28] },
    Pass { way: -1.0, angle: [0.2, 0.5], offset: [-0.34, 0.06], bend: [0.3, 0.5] },
];

/// Angle, offset, bend, swell; way, head, tail, level: where everything is, this many seconds after the page opened.
fn pose_at(seconds: f32) -> [f32; 8] {
    let smooth = |x: f32| {
        let t = x.clamp(0.0, 1.0);
        t * t * (3.0 - 2.0 * t)
    };
    let cycle = PASS + REST;
    let count = (seconds / cycle).floor();
    let pass = &PASSES[count as usize % PASSES.len()];
    let u = ((seconds - count * cycle) / PASS).min(1.0);
    let v = 2.0 * u - 1.0;
    let drift = smooth(u);
    let mix = |[a, b]: [f32; 2]| a + (b - a) * drift;
    let speed = 0.3 + 2.1 * v * v;
    [
        // In quickly, slow through the middle, away again.
        mix(pass.angle), mix(pass.offset), mix(pass.bend), seconds * 0.23, pass.way, 0.3 * v + 0.7 * v * v * v, 0.55 + 0.32 * speed,
        smooth(u / 0.05) * smooth((1.0 - u) / 0.12),
    ]
}

const PIXEL: &str = "
fn grain(at: vec2f) -> f32 {
    var q = fract(vec3f(at.x, at.y, at.x) * 0.1031);
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
}
fn pixel(at: vec2f) -> vec4f {
    var p = vec2f(at.x - 0.5 * size.x, 0.5 * size.y - at.y) / size.y;
    let s = sin(param(0)); let c = cos(param(0));
    p = vec2f(c * p.x + s * p.y, c * p.y - s * p.x);
    let bend = param(2);

    // How far this point is from the curve, and on which side of it.
    let wave = 2.1 * p.x + param(3); let wave2 = 3.7 * p.x - 1.6 * param(3);
    let y = param(1) + bend * p.x * p.x + 0.085 * sin(wave) + 0.022 * sin(wave2);
    let slope = 2.0 * bend * p.x + 0.1785 * cos(wave) + 0.0814 * cos(wave2);
    let d = (p.y - y) / sqrt(1.0 + slope * slope);

    // Along the way the light runs: a soft front, a long tail.
    let head = param(5); let tail = param(6);
    let reach = 0.5 * size.x / size.y + 0.2;
    let x = param(4) * p.x - head * reach - max(head, 0.0) * tail;
    let front = 1.0 - smoothstep(-0.12, 0.3, x);
    let behind = min(x, 0.0) / tail;
    let body = front * exp(-behind * behind);

    // In focus just behind the front, further out of it the further away.
    let off = x + 0.18;
    let blur = 0.0012 + 0.05 * off * off / (0.14 + abs(off));
    let line = exp(-d * d / (blur * blur)) * pow(0.0012 / blur, 0.5);

    // Light spills to the inside of the bow, and barely over the other edge.
    let inside = d * select(-1.0, 1.0, bend >= 0.0);
    let wide = select(0.012 + blur, 0.16, inside > 0.0);
    let glow = exp(-abs(d) / wide);

    let a = param(7) * body;
    let core = a * param(14) * line;
    let haze = a * param(15) * glow;
    let alpha = core + haze * (1.0 - core);
    let ink = vec3f(param(8), param(9), param(10)); let tint = vec3f(param(11), param(12), param(13));
    let color = mix(tint, ink, clamp(core / max(alpha, 1e-4), 0.0, 1.0));
    // A step of noise, so eight bits of black to grey don't show as rings.
    var step = (grain(at * scale) + grain(at * scale + 71.7) - 1.0) / 255.0;
    step *= smoothstep(0.0, 0.012, alpha);
    return vec4f(color, clamp(alpha + step, 0.0, 1.0));
}";

thread_local! {
    /// Each new chat starts on the next curve.
    static OPENED: Cell<u32> = const { Cell::new(0) };
}

/// The line over the whole window while a new chat's page is `shown`.
pub fn start_line(shown: impl Fn() -> bool + 'static) -> El {
    let shown = memo(shown);
    let seen = eased(move || if shown.get() { 1.0_f32 } else { 0.0 }, FADE, EASE_OUT);
    let there = memo(move || (shown.get() || seen.get() > 0.0) && !tokens().solid && !system().high_contrast.get());
    col().fill().click_through().semantics(|s| s.hidden = true).child_if(there, move || line().opacity(seen))
}

fn line() -> El {
    let time = signal(if reduced_motion() { STILL } else {
        OPENED.replace(OPENED.get() + 1) as f32 * (PASS + REST)
    });
    let e = col().fill();
    if !reduced_motion() {
        // 60 frames a second on faster screens too: on edges this soft more can't be told apart. Behind other windows it
        // waits in the dark between two crossings.
        let step = 1.0 / 60.0;
        let timer = every(Duration::from_secs_f32(step), move || {
            let dark = time.peek() % (PASS + REST) > PASS;
            let active = e.window().is_none_or(|window| window_state(window).peek().active);
            if active || !dark {
                time.update(|time| *time += step);
            }
        });
        on_cleanup(move || timer.stop());
    }
    e.child(shader(PIXEL).fill().params(move || {
        let t = tokens();
        let (ground, text, tint) = (parts(t.background), parts(t.foreground), parts(t.accent));
        let pose = pose_at(time.get());
        // Light on a dark ground; on a light one, a stroke of thin ink.
        let dark = ground[0] * 0.3 + ground[1] * 0.6 + ground[2] * 0.1 < 0.4;
        let (ink, line, glow) = if dark {
            ([text[0], text[1], text[2]], 0.9, 0.2)
        } else {
            ([text[0] * 0.4 + tint[0] * 0.6, text[1] * 0.4 + tint[1] * 0.6, text[2] * 0.4 + tint[2] * 0.6], 0.6, 0.12)
        };
        let [angle, offset, bend, swell, way, head, tail, level] = pose;
        [angle, offset, bend, swell, way, head, tail, level, ink[0], ink[1], ink[2], tint[0], tint[1], tint[2], line, glow]
    }))
}

/// Red, green and blue, 0 to 1.
fn parts(color: Color) -> [f32; 3] {
    [0, 8, 16].map(|at| (color.0 >> at & 0xFF) as f32 / 255.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crosses_and_rests() {
        assert_eq!(pose_at(0.0)[7], 0.0);
        assert!((pose_at(0.0)[5] + 1.0).abs() < 1e-6 && (pose_at(PASS)[5] - 1.0).abs() < 1e-6);
        assert!(pose_at(PASS / 2.0)[7] > 0.99);
        assert_eq!(pose_at(PASS + 1.0)[7], 0.0);
        assert_eq!(pose_at(PASS + REST + 1.0)[4], -1.0);
    }
}
