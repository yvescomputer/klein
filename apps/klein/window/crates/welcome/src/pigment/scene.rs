//! The first run's world, `pigment-scene.ts`: a tray of Klein blue pigment. In the opening the tray sings and figures form
//! in the powder; grains lift off it, turn through one shape after another, and close up into Klein, who drops and ploughs
//! its name. During setup the same ground fills the side panel, and Klein hops to a new place in it for every step.
//!
//! This is only what is where, and when; `bed` draws it.

use std::f64::consts::{PI, TAU};

use super::bed::{Aim, Camera, DUST, GROUND, Grains, Light, Logo, Shot, Stroke, Tile, Wave, turn};
use super::press::MARKS;
use super::sound::Cue;
use super::tape::Tape;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Step {
    Opening,
    Welcome,
    Account,
    Extras,
}

/// The agents the bed has a mark for stand here, two to a row.
const SLOT: (f64, f64) = (3.0, -11.0);
const ACROSS: f64 = 2.15;
const DOWN: f64 = 2.15;
const GARDEN: (f64, f64) = (3.0, -28.0);
const NAME: (f64, f64) = (2.95, 1.0);
/// Where the grains gather and Klein appears, above the middle of the name.
const ALOFT: f64 = 1.3;

// The opening, in seconds.
const LIFTS: f64 = 2.0;
const REVEALS: f64 = 6.4;
const DROPS: f64 = 7.7;
const LANDS: f64 = 8.6;
const WRITES: f64 = 8.8;
const WRITTEN: f64 = 13.0;
const SETTLED: f64 = 14.6;
/// Left open, the light stops drifting after this, so an idle window rests.
const RESTS: f64 = 75.0;

/// Pairs of modes: the figures the powder moves through, simplest first.
const FIGURES: [[f64; 2]; 4] = [[1.0, 3.0], [2.0, 5.0], [3.0, 7.0], [5.0, 8.0]];

fn clamp(v: f64) -> f64 {
    v.clamp(0.0, 1.0)
}
fn mix(a: f64, b: f64, k: f64) -> f64 {
    a + (b - a) * k
}
fn ease(k: f64) -> f64 {
    k * k * (3.0 - 2.0 * k)
}
/// Softer still at both ends: for anything the whole picture follows.
fn glide(k: f64) -> f64 {
    k * k * k * (k * (k * 6.0 - 15.0) + 10.0)
}
fn ramp(from: f64, to: f64, v: f64) -> f64 {
    ease(clamp((v - from) / (to - from)))
}
/// Halves go up, as JavaScript has it.
fn round(v: f64) -> f64 {
    (v + 0.5).floor()
}

/// Numbers from 0 to 1, as good as chance (mulberry32).
pub struct Chance(pub u32);
impl Chance {
    pub fn roll(&mut self) -> f64 {
        self.0 = self.0.wrapping_add(0x6D2B_79F5);
        let a = self.0;
        let mut t = (a ^ (a >> 15)).wrapping_mul(1 | a);
        t = t.wrapping_add((t ^ (t >> 7)).wrapping_mul(61 | t)) ^ t;
        f64::from(t ^ (t >> 14)) / 4_294_967_296.0
    }
}

// ---- Dust ----

struct Mote {
    at: [f64; 3],
    way: [f64; 3],
    size: f64,
    age: f64,
    life: f64,
}
/// Pigment in the air: thrown up where Klein lands and where it ploughs.
#[derive(Default)]
struct Dust(Vec<Mote>);
impl Dust {
    /// Throws some up from a point; `force` is how fast they leave it.
    fn puff(&mut self, chance: &mut Chance, x: f64, y: f64, count: usize, force: f64) {
        for _ in 0..count {
            if self.0.len() >= DUST {
                return;
            }
            let (sin, cos) = (chance.roll() * TAU).sin_cos();
            let out = (0.25 + chance.roll()) * force;
            // Most of it is grit that falls straight back; a little hangs in the light.
            let fine = chance.roll() < 0.3;
            self.0.push(Mote {
                at: [x + cos * 0.2, y + sin * 0.2, 0.02],
                way: [cos * out, sin * out, (0.4 + chance.roll() * 1.3) * force],
                size: if fine { 0.04 + chance.roll() * 0.09 } else { 0.005 + chance.roll() * 0.012 },
                age: 0.0,
                life: if fine { 1.2 + chance.roll() * 1.6 } else { 0.5 + chance.roll() * 0.7 },
            });
        }
    }
    fn blow(&mut self, dt: f64, light: f64) -> Vec<[f32; 5]> {
        self.0.retain_mut(|mote| {
            mote.age += dt;
            mote.age < mote.life
        });
        self.0
            .iter_mut()
            .map(|mote| {
                let fine = mote.size > 0.03;
                let drag = (-dt * if fine { 3.4 } else { 1.0 }).exp();
                mote.way = mote.way.map(|v| v * drag);
                mote.way[2] -= dt * if fine { 0.12 } else { 4.2 };
                for i in 0..3 {
                    mote.at[i] += mote.way[i] * dt;
                }
                mote.at[2] = mote.at[2].max(0.0);
                let left = 1.0 - mote.age / mote.life;
                let (size, seen) = if fine { (mote.size * (2.0 - left), 0.2) } else { (mote.size, 1.0) };
                [mote.at[0], mote.at[1], mote.at[2], size, left * light * seen].map(|v| v as f32)
            })
            .collect()
    }
}

// ---- The scene ----

struct Hop {
    from: (f64, f64),
    to: (f64, f64),
    k: f64,
}

/// What is different from here on is asked for with these; everything else follows from the time.
pub struct Scene {
    calm: bool,
    cue: Box<dyn FnMut(Cue)>,
    pub chance: Chance,
    tape: Tape,
    step: Step,
    /// Which of the marks can chat.
    ready: [bool; MARKS],
    /// Where the pointer is, -1 to 1 with y up, and where on the ground it was last, while it ploughs.
    hand: Option<(f64, f64)>,
    hand_last: Option<(f64, f64)>,

    time: f64,
    landed: bool,
    head: f64,
    hop: Option<Hop>,
    spot: (f64, f64),
    camera: Option<Camera>,
    /// How fast each part of the camera is moving, so that it never starts or stops short.
    speed: [f64; 7],
    lean: [f64; 2],
    since: f64,
    /// The cues that were given.
    rose: bool,
    revealed: bool,
    settled: bool,
    shake: f64,
    glare: f64,
    warm: bool,
    look: [f64; 2],
    tilt: [f64; 3],
    blink_at: f64,
    strokes: Vec<Stroke>,
    stir: f64,
    dust: Dust,
    logos: Vec<Logo>,
}

impl Scene {
    /// `calm` shows where everything ends up, without getting there.
    pub fn new(calm: bool, chance: Chance, cue: impl FnMut(Cue) + 'static) -> Scene {
        let tape = Tape::klein();
        let dot = tape.pose(tape.rest);
        Scene {
            calm,
            cue: Box::new(cue),
            chance,
            step: Step::Opening,
            ready: [false; MARKS],
            hand: None,
            hand_last: None,
            time: if calm { SETTLED } else { 0.0 },
            landed: calm,
            head: if calm { tape.rest } else { 0.0 },
            hop: None,
            spot: (dot.x, dot.y),
            camera: None,
            speed: [0.0; 7],
            lean: [0.0; 2],
            since: 0.0,
            rose: false,
            revealed: false,
            settled: false,
            shake: 0.0,
            glare: 1.6,
            warm: false,
            look: [0.0; 2],
            tilt: [0.3, 0.0, 0.0],
            blink_at: 0.0,
            strokes: vec![],
            stir: 0.0,
            dust: Dust::default(),
            logos: (0..MARKS)
                .map(|i| Logo {
                    x: SLOT.0 + ((i % 2) as f64 - 0.5) * ACROSS,
                    y: SLOT.1 + (1.0 - (i / 2) as f64) * DOWN,
                    half: 1.05,
                    layer: i,
                    rise: 0.3,
                    colour: 0.0,
                    high: 0.17,
                })
                .collect(),
            tape,
        }
    }

    pub fn step(&self) -> Step {
        self.step
    }
    pub fn go(&mut self, step: Step) {
        if step == self.step {
            return;
        }
        self.step = step;
        let dot = self.tape.pose(self.tape.rest);
        let to = match step {
            Step::Opening | Step::Welcome => (dot.x, dot.y),
            Step::Account => (SLOT.0, SLOT.1 - DOWN * 1.72),
            Step::Extras => GARDEN,
        };
        if (to.0 - self.spot.0).hypot(to.1 - self.spot.1) > 0.05 {
            self.hop = Some(Hop { from: self.spot, to, k: 0.0 });
        }
    }
    /// Agents that can chat stand up out of the powder in colour.
    pub fn agents(&mut self, ready: [bool; MARKS]) {
        self.ready = ready;
    }
    /// The pointer is at this place of the picture (-1 to 1, y up), `over` it with nothing in between, or is gone.
    pub fn point(&mut self, hand: Option<(f64, f64)>, over: bool, size: (f64, f64)) {
        let Some(camera) = self.camera else { return };
        self.hand = hand;
        let Some((x, y)) = hand.filter(|_| over && !self.calm && self.landed) else {
            self.hand_last = None;
            return;
        };
        let to = Aim::new(&camera, size, GROUND).ray(x, y, 0.0);
        let from = self.hand_last.replace(to).unwrap_or(to);
        let radius = camera.w * if camera.w > 6.0 { 0.0135 } else { 0.024 };
        let pieces = ((to.0 - from.0).hypot(to.1 - from.1) / (radius * 2.5)).ceil().min(6.0) as usize;
        for i in 0..pieces {
            let at = |n: usize| (mix(from.0, to.0, n as f64 / pieces as f64), mix(from.1, to.1, n as f64 / pieces as f64));
            let (a, b) = (at(i), at(i + 1));
            self.strokes.push(Stroke { line: [a.0, a.1, b.0, b.1], radius, depth: (radius * 0.95).min(0.17) * 0.75 });
        }
        if self.strokes.len() > 24 {
            self.strokes.drain(..self.strokes.len() - 24);
        }
        if pieces > 0 {
            self.stir = 1.0;
        }
    }
    /// How far the first agent stands out of the powder: 0.3 lying in it, 1 up.
    pub fn standing(&self) -> f64 {
        self.logos[0].rise
    }
    /// When Klein blinks next, in milliseconds.
    pub fn blink_at(&self) -> f64 {
        self.blink_at
    }

    fn wanted(&self, aspect: f64) -> Camera {
        let dot = self.tape.pose(self.tape.rest);
        let wide = |w: f64, h: f64| w.max(h * aspect);
        match self.step {
            Step::Welcome => return Camera { x: dot.x + 0.1, y: dot.y - 0.35, w: wide(3.5, 5.2), pitch: 0.62, yaw: -0.14, sx: 0.0, sy: 0.02 },
            Step::Account => return Camera { x: SLOT.0, y: SLOT.1 - 0.7, w: wide(4.8, 9.2), pitch: 0.3, yaw: 0.0, sx: 0.0, sy: 0.0 },
            Step::Extras => return Camera { x: GARDEN.0, y: GARDEN.1 + 0.2, w: wide(5.4, 8.0), pitch: 0.58, yaw: 0.16, sx: 0.0, sy: 0.0 },
            Step::Opening => {}
        }
        // Four places to watch from, each drifting on its own; the camera is always somewhere between two.
        let swing = |from: f64, to: f64| glide(clamp((self.time - from) / (to - from)));
        let name = Camera { x: NAME.0, y: NAME.1, w: 0.0, pitch: 0.0, yaw: 0.0, sx: 0.0, sy: 0.0 };
        // Low over the figures, turning with them.
        let mut seen = Camera { w: mix(5.2, 9.4, swing(0.0, 5.0)), pitch: mix(0.98, 0.5, swing(0.0, 4.6)), yaw: mix(-1.25, 0.1, swing(0.0, 6.4)), sy: -0.1, ..name };
        let views = [
            // Up to what is gathering above them, and closer as it closes up.
            (swing(2.4, 5.2), Camera { w: mix(8.2, 5.4, swing(3.4, 6.6)), pitch: 0.88, yaw: mix(-0.5, 0.42, swing(2.4, 8.0)), sy: -0.42, ..name }),
            // Behind Klein, swinging from one side of the word to the other.
            (swing(DROPS - 0.5, LANDS + 0.5), self.follow()),
            (swing(WRITTEN - 1.9, SETTLED), Camera { w: wide(9.2, 6.0), pitch: 0.4, yaw: 0.0, sy: 0.1, ..name }),
        ];
        for (share, mut view) in views {
            for (to, from) in seen.parts().into_iter().zip(view.parts()) {
                *to = mix(*to, *from, share);
            }
        }
        // Leaning with the pointer is what gives the relief its depth.
        seen.yaw += self.lean[0] * 0.13;
        seen.pitch += self.lean[1] * 0.07 + (self.since * 0.32).sin() * 0.012 * ramp(SETTLED - 1.0, SETTLED + 2.0, self.since);
        seen
    }
    /// The stretch of the word around Klein, averaged, so that the pen's small turns don't shake the camera.
    fn follow(&self) -> Camera {
        let (mut x, mut y) = (0.0, 0.0);
        for i in -6..=6 {
            let at = self.tape.pose((self.head + f64::from(i) * 0.22).clamp(0.0, self.tape.rest));
            x += at.x / 13.0;
            y += at.y / 13.0;
        }
        let through = glide(clamp((self.time - LANDS) / (WRITTEN - LANDS)));
        Camera { x: x + 0.1, y: y + 0.15, w: mix(4.2, 4.7, through), pitch: mix(0.95, 0.8, through), yaw: mix(-0.5, 0.45, through), sx: 0.0, sy: -0.02 }
    }

    /// The powder gives way round Klein where it lands: a dent with a raised edge.
    fn crater(&mut self, x: f64, y: f64) {
        const SIDES: u32 = 14;
        let edge = |i: u32| {
            let (sin, cos) = (f64::from(i) / f64::from(SIDES) * TAU).sin_cos();
            (x + cos * 0.36, y + sin * 0.36)
        };
        for i in 0..SIDES {
            let (a, b) = (edge(i), edge(i + 1));
            self.strokes.push(Stroke { line: [a.0, a.1, b.0, b.1], radius: 0.13, depth: 0.075 });
        }
        self.stir = 1.0;
    }

    /// The next picture, `dt` seconds after the last, at `now` milliseconds, of `size` pixels. And whether there is anything
    /// that still moves.
    pub fn draw(&mut self, dt: f64, now: f64, size: (f64, f64)) -> (Shot, bool) {
        let calm = self.calm;
        let pace = |rate: f64| if calm { 1.0 } else { 1.0 - (-dt * rate).exp() };
        let mut moving = false;
        let opening = self.step == Step::Opening;
        self.since += dt;
        if opening && !calm && self.since < RESTS {
            moving = true;
        }

        // Where Klein is.
        let mut air = 0.0;
        let mut heading = [0.0, 0.0];
        let mut klein = 0.27;
        let mut roll = 0.0;
        if self.time < SETTLED {
            self.time = SETTLED.min(self.time + dt * if opening { 1.0 } else { 9.0 });
            moving = true;
        }
        let time = self.time;
        // Each once, the first time the opening gets this far. Skipped past, a sound would only trail after the picture.
        let due = |given: &mut bool, at: f64| !calm && time >= at && !std::mem::replace(given, true) && opening;
        if due(&mut self.rose, 0.05) {
            (self.cue)(Cue::Rise(REVEALS - time));
        }
        if due(&mut self.revealed, REVEALS) {
            (self.cue)(Cue::Reveal);
            self.shake = 1.3;
        }
        if due(&mut self.settled, WRITTEN + 0.1) {
            (self.cue)(Cue::Settle);
        }
        let before = self.head;
        let k = clamp((time - WRITES) / (WRITTEN - WRITES));
        self.head = self.tape.rest * mix(k, glide(k), 0.4);
        let head = self.head;
        let pose = self.tape.pose(head);
        if opening && self.hop.is_none() {
            self.spot = (pose.x, pose.y);
        }
        let start = self.tape.pose(0.0);
        if time < LANDS {
            // It hangs in the light where the grains closed up, then dives to the start of its name.
            let fall = clamp((time - DROPS) / (LANDS - DROPS));
            let over = glide(fall);
            self.spot = (mix(NAME.0, start.x, over), mix(NAME.1, start.y, over));
            let hang = clamp((time - REVEALS) / (DROPS - REVEALS));
            air = mix(ALOFT + 0.22 * (hang * PI).sin(), 0.0, fall.powf(2.2)) + 0.3 * (fall * PI).sin();
            klein = mix(0.52, 0.27, over);
            roll = (1.0 - glide(clamp((time - REVEALS) / 1.25))) * -1.7 + fall * (1.0 - fall) * 1.6;
        } else if head < self.tape.rest {
            air = pose.air;
            heading = [pose.dx, pose.dy];
            if pose.air == 0.0 && head > before && !calm {
                let count = if self.chance.roll() < dt * 330.0 { 1 + round(dt * 260.0) as usize } else { 0 };
                self.dust.puff(&mut self.chance, pose.x, pose.y, count, 0.75);
            }
        }
        if !self.landed && time >= LANDS {
            self.landed = true;
            if opening {
                self.shake = 0.8;
                self.crater(start.x, start.y);
                self.dust.puff(&mut self.chance, start.x, start.y, 620, 1.6);
                (self.cue)(Cue::Land);
            }
        }
        let ploughs = if opening && head > before && pose.air == 0.0 { clamp((head - before) / dt.max(0.001) / 7.0) } else { 0.0 };
        (self.cue)(Cue::Plough(ploughs, ((pose.x - NAME.0) / 3.5).clamp(-1.0, 1.0)));
        let mut hopping = None;
        if let Some(hop) = &mut self.hop {
            hop.k = (hop.k + if calm { 1.0 } else { dt / 1.15 }).min(1.0);
            let along = glide(hop.k);
            self.spot = (mix(hop.from.0, hop.to.0, along), mix(hop.from.1, hop.to.1, along));
            air = 4.0 * hop.k * (1.0 - hop.k) * 1.6;
            moving = true;
            hopping = Some(hop.k);
            if hop.k == 1.0 {
                self.hop = None;
                hopping = None;
                let (x, y) = self.spot;
                self.crater(x, y);
                if !calm {
                    self.dust.puff(&mut self.chance, x, y, 400, 1.2);
                }
            }
        }

        // Where the camera is: on a spring, so that every change of mind is rounded off.
        let drift = pace(2.6);
        let pointer = self.hand.filter(|_| opening && time > SETTLED - 1.0).map_or([0.0, 0.0], |(x, y)| [x.clamp(-1.0, 1.0), y.clamp(-1.0, 1.0)]);
        self.lean = [0, 1].map(|i| mix(self.lean[i], pointer[i], drift));
        let mut want = self.wanted(size.0 / size.1);
        let mut camera = self.camera.filter(|_| !calm).unwrap_or(want);
        let stiff = if opening { 11.0 } else { 4.6 };
        let slices = (dt / 0.008).ceil().max(1.0);
        for ((at, want), speed) in camera.parts().into_iter().zip(want.parts()).zip(&mut self.speed) {
            for _ in 0..slices as u32 {
                *speed += (stiff * stiff * (*want - *at) - 2.0 * stiff * *speed) * (dt / slices);
                *at += *speed * (dt / slices);
            }
            if (*at - *want).abs() > 0.002 || speed.abs() > 0.004 {
                moving = true;
            }
        }
        self.camera = Some(camera);
        self.shake *= (-dt * 4.5).exp();
        let shaken = Camera { x: camera.x + (now * 0.041).sin() * self.shake * 0.045, y: camera.y + (now * 0.053).cos() * self.shake * 0.06, ..camera };
        let aim = Aim::new(&shaken, size, GROUND);

        // The powder: fingers plough it, and it slowly closes again.
        let strokes = std::mem::take(&mut self.strokes);
        let heal = (!strokes.is_empty() || self.stir > 0.0 || time < SETTLED).then(|| {
            self.stir -= dt / 12.0;
            // The first dent has closed by the time the name is there to read.
            if strokes.is_empty() { (-dt / if time < SETTLED { 1.4 } else { 4.0 }).exp() } else { 1.0 }
        });

        // Klein's own small movements.
        let (px, py) = aim.project(self.spot.0, self.spot.1, 0.2);
        let gaze = match self.hand.filter(|_| time >= SETTLED) {
            Some((x, y)) => [((x - px) * 0.3).clamp(-0.2, 0.2), ((y - py) * 0.28).clamp(-0.17, 0.17)],
            None => [(heading[0] * 0.16).clamp(-0.16, 0.16), (heading[1] * 0.12).clamp(-0.12, 0.12)],
        };
        self.look = [0, 1].map(|i| mix(self.look[i], gaze[i], pace(9.0)));
        let mut facing = [
            if air > 0.0 { 0.3 - air.min(1.0) * 0.5 } else { 0.3 + heading[1] * 0.13 },
            heading[0] * 0.2,
            -heading[0] * 0.16 + hopping.map_or(0.0, |k| (k * PI).sin() * 0.4),
        ];
        // Aloft it leans back to meet the camera's eye.
        if time < LANDS {
            facing[0] = mix(0.62, 0.2, clamp((time - DROPS) / (LANDS - DROPS)));
        }
        self.tilt = [0, 1, 2].map(|i| mix(self.tilt[i], facing[i], pace(9.0)));
        if (0..2).any(|i| (self.look[i] - gaze[i]).abs() > 0.002) || (0..3).any(|i| (self.tilt[i] - facing[i]).abs() > 0.004) {
            moving = true;
        }
        let blinked = now - self.blink_at;
        let lid = if calm || !(0.0..=190.0).contains(&blinked) { 1.0 } else { (blinked / 190.0 - 0.5).abs() * 2.0 };
        if blinked > 190.0 {
            self.blink_at = now + 2200.0 + self.chance.roll() * 3600.0;
        }
        if lid < 1.0 {
            moving = true;
        }

        for (i, logo) in self.logos.iter_mut().enumerate() {
            // They wait for the camera, then come up one after the other.
            let i_ = i as f64;
            let up = self.ready[i] && if self.step == Step::Account { camera.y < SLOT.1 + 1.5 + i_ * 0.02 } else { self.step == Step::Extras };
            let (rise, colour) = if up { (1.0, 1.0) } else { (0.3, 0.0) };
            if (logo.rise - rise).abs() > 0.004 || (logo.colour - colour).abs() > 0.004 {
                moving = true;
            }
            logo.rise = mix(logo.rise, rise, pace(3.4 - i_ * 0.35));
            logo.colour = mix(logo.colour, colour, pace(2.6 - i_ * 0.25));
        }

        let after = time - REVEALS;
        // The figures: shaken up from nothing, thrown flat when Klein appears, and back around the finished name.
        let last = FIGURES.len() - 1;
        let through = clamp((time - 0.4) / (REVEALS - 1.2)) * last as f64;
        let at = (through as usize).min(last - 1);
        let first = ramp(0.3, 1.8, time) * (1.0 - ramp(REVEALS - 0.1, REVEALS + 0.5, time));
        let again = ramp(WRITTEN - 0.4, SETTLED + 0.4, if calm { 1e9 } else if self.since > SETTLED { self.since } else { time }) * ramp(-7.0, -3.4, camera.y);
        let wave = if first > 0.0 {
            let ([a, b], [c, d]) = (FIGURES[at], FIGURES[at + 1]);
            Wave {
                x: NAME.0,
                y: NAME.1,
                high: first * mix(0.19, 0.3, through / last as f64),
                reach: 6.4,
                figure: [a, b, c, d],
                morph: glide(clamp((through - at as f64) * 1.25 - 0.12)),
                still: [1.0, 1.0, 0.0],
            }
        } else {
            Wave { x: NAME.0, y: NAME.1, high: again * 0.21, reach: 9.5, figure: [5.0, 8.0, 3.0, 10.0], morph: 0.5 - 0.5 * (self.since * 0.21).cos(), still: [3.9, 1.75, 1.0] }
        };
        let shock = (after > 0.0 && after < 2.2).then(|| [NAME.0, NAME.1, 0.3 + 5.4 * after.powf(0.72), 0.34 * (-after * 1.7).exp()]);

        let lamp = ramp(0.0, 1.8, time);
        let far = ramp(LANDS, SETTLED, time);
        let gone = |most: f64, rate: f64| if after < 0.0 { 0.0 } else { most * (-after * rate).exp() };
        let burst = gone(1.0, 1.5);
        // Setup is for reading: its panel is lit more quietly.
        self.glare = mix(self.glare, if opening { 1.6 } else { 1.1 }, pace(2.5));
        // The lamp circles the tray while it sings, and every shadow turns with it.
        let turned = mix(2.65 + (self.since * 0.16).sin() * 0.1 * far, -1.5, 1.0 - glide(clamp(time / LANDS)));
        let height = mix(mix(0.3, 0.42, ramp(1.0, 5.0, time)), 0.62, far) + gone(0.55, 0.75);
        let sun = [turned.cos() * 0.84, turned.sin() * 0.84, height];
        let (fx, fy) = aim.project(self.spot.0, self.spot.1, air);
        let gather = ramp(LIFTS, LIFTS + 2.5, time) * (1.0 - ramp(DROPS, LANDS, time));
        // Drawn once in the dark as well, unseen: the first draw is the slow one.
        let grains = (!calm && (!self.warm || (time > LIFTS && after < 3.2))).then(|| Grains {
            centre: [NAME.0, NAME.1, ALOFT + 0.1],
            time,
            form: ((time - LIFTS) / (REVEALS - LIFTS - 0.15)).max(0.0) * 3.45,
            burst: if after < 0.0 { -1.0 } else { after },
            light: if after < 0.0 { 1.25 } else { 0.75 },
        });
        self.warm = true;
        let airborne = self.dust.0.len();
        let dust = self.dust.blow(dt, lamp);
        // One more picture once the last of it is gone.
        if airborne > 0 && !dust.is_empty() {
            moving = true;
        }
        let shot = Shot {
            camera: shaken,
            head,
            tile: (time >= REVEALS).then(|| Tile { at: [self.spot.0, self.spot.1, 0.1 + air], size: klein, turn: turn(self.tilt[0], self.tilt[1], self.tilt[2] + roll), look: self.look, lid }),
            logos: self.logos.clone(),
            wave: (wave.high > 0.001).then_some(wave),
            shock,
            sun,
            pool: [mix(-0.35, fx * 0.6, gather), mix(0.55, fy * 0.6, gather), lamp * mix(1.2, self.glare, far) + gone(0.95, 0.7)],
            fade: ramp(0.0, 0.6, time),
            rake: [GARDEN.0, GARDEN.1, 7.1, if camera.y < -14.0 { 1.0 } else { 0.0 }],
            grains,
            dust,
            light: Some(Light {
                bloom: mix(0.6, 0.45, far) + burst * 0.1,
                rays: ramp(4.6, REVEALS, time) * if after < 0.0 { 0.7 } else { 0.0 } + burst * 0.62,
                beams: lamp * mix(0.3, 0.42, far) * if opening { 1.0 } else { 0.7 },
                flash: if after < 0.0 { ramp(REVEALS - 0.7, REVEALS, time) * 0.25 } else { 0.62 * (-after * 5.0).exp() + 0.16 * (-after * 0.9).exp() },
                point: [fx / 2.0 + 0.5, fy / 2.0 + 0.5],
                time: self.since,
            }),
            heal,
            strokes,
        };
        (shot, moving || self.stir > 0.0)
    }
}
