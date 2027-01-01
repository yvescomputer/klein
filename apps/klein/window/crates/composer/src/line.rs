//! The line of light behind a new chat: one long curve crossing the window, sharp where it is in focus and blurred where it
//! is not. It belongs behind everything in the window, the list too: the shell puts [`start_line`] there.

use hayai::*;
use klein_look::motion::{Curve, eased};
use klein_look::tokens;
use std::cell::Cell;

/// One crossing. Lengths are in window heights from the middle; angles in radians. Each goes from the one to the other.
struct Pass {
    /// The way the light runs along the curve: 1 is left to right.
    way: f32,
    angle: (f32, f32),
    /// How far the curve sits from the middle, across its own direction.
    offset: (f32, f32),
    /// How deep the curve bows.
    bend: (f32, f32),
}
const PASSES: [Pass; 4] = [
    Pass { way: 1.0, angle: (0.38, 0.12), offset: (-0.4, 0.04), bend: (0.5, 0.3) },
    Pass { way: -1.0, angle: (-0.24, -0.5), offset: (0.36, 0.02), bend: (-0.3, -0.52) },
    Pass { way: 1.0, angle: (-0.36, -0.08), offset: (0.4, 0.1), bend: (-0.46, -0.28) },
    Pass { way: -1.0, angle: (0.2, 0.5), offset: (-0.34, 0.06), bend: (0.3, 0.5) },
];
/// Seconds a crossing takes, and the dark between two.
pub const PASS_S: f64 = 12.0;
pub const REST_S: f64 = 1.5;
const CYCLE: f64 = PASS_S + REST_S;
/// What stands still where motion is off.
const STILL_S: f64 = 5.0;
const FADE: f32 = 0.6;

#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Pose {
    pub angle: f32,
    pub offset: f32,
    pub bend: f32,
    /// A slow swell on top of the bow, so the curve is never a plain arc.
    pub swell: f32,
    pub way: f32,
    /// Where the front of the light is along the curve, in half lengths: -1 and 1 are past the window's edges.
    pub head: f32,
    /// How long the light trails: stretched while it is quick, gathered while it lingers.
    pub tail: f32,
    pub level: f32,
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
/// Where everything is so many seconds after the page opened.
pub fn pose_at(seconds: f64) -> Pose {
    let count = (seconds / CYCLE).floor();
    let pass = &PASSES[count as usize % PASSES.len()];
    let u = ((seconds - count * CYCLE) / PASS_S).min(1.0);
    let drift = smooth(u) as f32;
    let mix = |(a, b): (f32, f32)| a + (b - a) * drift;
    Pose {
        angle: mix(pass.angle),
        offset: mix(pass.offset),
        bend: mix(pass.bend),
        swell: (seconds * 0.23) as f32,
        way: pass.way,
        head: travel(u) as f32,
        tail: (0.55 + 0.32 * (0.3 + 2.1 * (2.0 * u - 1.0).powi(2))) as f32,
        level: (smooth(u / 0.05) * smooth((1.0 - u) / 0.12)) as f32,
    }
}

const SHADER: &str = "
fn grain(p: vec2f) -> f32 {
    var q = fract(vec3f(p.x, p.y, p.x) * 0.1031);
    q = q + dot(q, q.yzx + vec3f(33.33));
    return fract((q.x + q.y) * q.z);
}
fn pixel(at: vec2f) -> vec4f {
    let angle = param(0);
    let bend = param(2);
    let swell = param(3);
    let way = param(4);
    let head = param(5);
    let tail = param(6);
    let ink = vec3f(param(8), param(9), param(10));
    let tint = vec3f(param(11), param(12), param(13));
    // From the middle and upwards.
    let m = vec2f(at.x - 0.5 * size.x, 0.5 * size.y - at.y) / size.y;
    let s = sin(angle);
    let c = cos(angle);
    let p = vec2f(c * m.x + s * m.y, c * m.y - s * m.x);

    // How far this point is from the curve, and on which side of it.
    let wave = 2.1 * p.x + swell;
    let wave2 = 3.7 * p.x - 1.6 * swell;
    let y = param(1) + bend * p.x * p.x + 0.085 * sin(wave) + 0.022 * sin(wave2);
    let slope = 2.0 * bend * p.x + 0.1785 * cos(wave) + 0.0814 * cos(wave2);
    let d = (p.y - y) / sqrt(1.0 + slope * slope);

    // Along the way the light runs: a soft front, a long tail.
    let reach = 0.5 * size.x / size.y + 0.2;
    let x = way * p.x - head * reach - max(head, 0.0) * tail;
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
    let color = mix(tint, ink, clamp(core / max(alpha, 0.0001), 0.0, 1.0));
    // A step of noise, so eight bits of black to grey don't show as rings.
    let px = at * scale;
    let noise = (grain(px) + grain(px + 71.7) - 1.0) / 255.0 * smoothstep(0.0, 0.012, alpha);
    let shown = clamp(alpha + noise, 0.0, 1.0);
    let sent = clamp(color * alpha + noise, vec3f(0.0), vec3f(shown));
    return vec4f(sent / max(shown, 0.0001), shown);
}";

/// Shown while `on`: a new chat is in front and no wallpaper behind it. It fades in and out.
pub fn start_line(on: impl Fn() -> bool + 'static) -> El {
    let on = memo(on);
    let keeps = signal(on.peek());
    let level = eased(move || if on.get() { 1.0 } else { 0.0 }, FADE, Curve(0.0, 0.0, 0.58, 1.0));
    effect(move || {
        let (on, seen) = (on.get(), level.get());
        if on { keeps.set(true) } else if seen <= 0.0 { keeps.set(false) }
    });
    // With less transparency or more contrast asked for, it only takes from what is on it.
    let there = memo(move || keeps.get() && !tokens().solid);
    col().pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0)).click_through().semantics(|s| s.hidden = true).child_if(there, move || drawing().opacity(level))
}

fn drawing() -> El {
    thread_local!(static OPENED: Cell<u32> = const { Cell::new(0) });
    let still = reduced_motion();
    // Each new chat starts on the next curve.
    let time = signal(if still { STILL_S } else { CYCLE * f64::from(OPENED.replace(OPENED.get().wrapping_add(1))) });
    let state = window_state(this_window());
    // The dark between two crossings needs no frames. Behind other windows it waits there.
    let dark = signal(false);
    if !still {
        let runs = memo(move || !dark.get());
        effect(move || if runs.get() {
            on_frame(move |dt| {
                // A gap (another workspace, a busy moment) holds the line rather than skipping it ahead.
                time.update(|t| *t += f64::from(dt.min(0.05)));
                if time.peek().rem_euclid(CYCLE) >= PASS_S {
                    dark.set(true);
                }
            });
        });
        effect(move || if dark.get() && state.get().active {
            let rest = CYCLE - time.peek().rem_euclid(CYCLE);
            _ = after(std::time::Duration::from_secs_f64(rest), move || {
                time.update(|t| *t += rest);
                dark.set(false);
            });
        });
    }
    shader(SHADER).fill().params(move || {
        let (p, t) = (pose_at(time.get()), tokens());
        let of = |c: Color| {
            let [r, g, b, _] = c.0.to_le_bytes();
            [r, g, b].map(|v| f32::from(v) / 255.0)
        };
        let (ground, text, tint) = (of(t.background), of(t.foreground), of(t.accent));
        // Light on a dark ground; on a light one, a stroke of thin ink.
        let (ink, line, glow) = if ground[0] * 0.3 + ground[1] * 0.6 + ground[2] * 0.1 < 0.4 { (text, 0.9, 0.2) } else {
            ([0, 1, 2].map(|i| text[i] * 0.4 + tint[i] * 0.6), 0.6, 0.12)
        };
        [p.angle, p.offset, p.bend, p.swell, p.way, p.head, p.tail, p.level, ink[0], ink[1], ink[2], tint[0], tint[1], tint[2], line, glow]
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_light_crosses_and_rests_in_the_dark() {
        assert_eq!((travel(0.0), travel(0.5), travel(1.0)), (-1.0, 0.0, 1.0));
        // Slow through the middle.
        assert!(travel(0.55) - travel(0.45) < travel(0.1) - travel(0.0));
        assert_eq!(pose_at(0.0).level, 0.0);
        assert_eq!(pose_at(6.0).level, 1.0);
        assert!(pose_at(PASS_S + 0.5).level == 0.0);
        // Every crossing is another curve, and after the fourth the first again.
        let ways: Vec<f32> = (0..5).map(|i| pose_at(CYCLE * f64::from(i) + 6.0).way).collect();
        assert_eq!(ways, [1.0, -1.0, 1.0, -1.0, 1.0]);
        assert!((pose_at(CYCLE).angle - PASSES[1].angle.0).abs() < 1e-5);
    }

    #[test]
    fn it_never_jumps_while_it_can_be_seen() {
        let mut t = 0.0;
        while t < 4.0 * CYCLE {
            let (a, b) = (pose_at(t), pose_at(t + 1.0 / 60.0));
            t += 1.0 / 60.0;
            if a.level == 0.0 || b.level == 0.0 {
                continue;
            }
            for (a, b) in [(a.angle, b.angle), (a.offset, b.offset), (a.bend, b.bend), (a.head, b.head), (a.swell, b.swell)] {
                assert!((a - b).abs() < 0.01, "at {t}");
            }
        }
    }

    #[test]
    fn the_shader_compiles() {
        check_shader(SHADER).unwrap();
    }
}
