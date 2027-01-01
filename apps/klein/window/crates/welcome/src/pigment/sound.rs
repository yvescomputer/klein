//! The opening's sound, `pigment-sound.ts`, made on the spot rather than played from a file: a plate that sings while
//! figures form on it, a breath in, and the chord Klein appears on. The scene calls each part as it happens, so the two
//! can't drift.
//!
//! The score is the same as on the web; what Web Audio did for it there (oscillators without aliases, filters, panners,
//! a room and a compressor) is here as well, the way Chromium has it, so that it also sounds the same.

use std::f64::consts::{FRAC_PI_2, PI, TAU};
use std::sync::mpsc::{Receiver, Sender, channel};

use super::scene::Chance;
use super::speaker::Speaker;

/// What happens in the scene, for those who listen.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Cue {
    /// The plate starts to sing; so many seconds later Klein appears.
    Rise(f64),
    Reveal,
    Land,
    /// Klein ploughing: how fast, 0 to 1, and where, -1 to 1.
    Plough(f64, f64),
    Settle,
    Mute(bool),
    /// Fades out.
    Stop,
}

const LOUDNESS: f64 = 0.6;
const BLOCK: usize = 128;

/// From D3.
fn note(semitones: f64) -> f64 {
    146.83 * 2f64.powf(semitones / 12.0)
}

// ---- What changes over time ----

#[derive(Clone, Copy)]
enum Way {
    Set,
    Line,
    Curve,
}
/// A value with a plan: what it is from some time on, or on its way to then.
#[derive(Clone)]
struct Plan {
    first: f64,
    steps: Vec<(Way, f64, f64)>,
    /// How many steps are behind us.
    done: usize,
}
impl Plan {
    fn fixed(first: f64) -> Plan {
        Plan { first, steps: vec![], done: 0 }
    }
    fn set(mut self, to: f64, at: f64) -> Plan {
        self.steps.push((Way::Set, to, at));
        self
    }
    fn line(mut self, to: f64, at: f64) -> Plan {
        self.steps.push((Way::Line, to, at));
        self
    }
    fn curve(mut self, to: f64, at: f64) -> Plan {
        self.steps.push((Way::Curve, to, at));
        self
    }
    fn at(&mut self, t: f64) -> f64 {
        while self.steps.get(self.done).is_some_and(|s| s.2 <= t) {
            self.done += 1;
        }
        let (from, since) = self.done.checked_sub(1).map_or((self.first, 0.0), |i| (self.steps[i].1, self.steps[i].2));
        match self.steps.get(self.done) {
            None | Some((Way::Set, ..)) => from,
            Some((Way::Line, to, until)) => from + (to - from) * (t - since) / (until - since),
            Some((Way::Curve, to, until)) => from * (to / from).powf((t - since) / (until - since)),
        }
    }
}
/// A value that goes after another one.
#[derive(Clone, Copy)]
struct Follow {
    now: f64,
    to: f64,
    /// What is left of the difference after one frame.
    left: f64,
}
impl Follow {
    fn new(now: f64, seconds: f64, rate: f64) -> Follow {
        Follow { now, to: now, left: (-1.0 / (seconds * rate)).exp() }
    }
    fn next(&mut self) -> f64 {
        let now = self.now;
        self.now = self.to + (now - self.to) * self.left;
        now
    }
}

// ---- Where sound comes from, and what it goes through ----

/// The same mono or both sides of stereo, and which.
struct Sides {
    two: bool,
    l: [f64; BLOCK],
    r: [f64; BLOCK],
}
impl Sides {
    fn silent() -> Sides {
        Sides { two: false, l: [0.0; BLOCK], r: [0.0; BLOCK] }
    }
    fn part(&mut self) {
        if !std::mem::replace(&mut self.two, true) {
            self.r = self.l;
        }
    }
    fn add(&mut self, mut other: Sides) {
        if other.two {
            self.part();
        } else if self.two {
            other.part();
        }
        for i in 0..BLOCK {
            self.l[i] += other.l[i];
            self.r[i] += other.r[i];
        }
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Wave {
    Sine,
    Triangle,
    Saw,
}
/// One turn of each wave, with fewer and fewer of its overtones the higher it is played: three tables to an octave.
struct Waves {
    saw: Vec<Vec<f32>>,
    triangle: Vec<Vec<f32>>,
    /// The pitch the first table is for.
    lowest: f64,
}
const TURN: usize = 4096;
impl Waves {
    fn new(rate: f64) -> Waves {
        let lowest = rate / TURN as f64;
        let tables = (3.0 * ((TURN / 2) as f64).log2()) as usize;
        let all = |part: &dyn Fn(f64) -> f64| {
            let mut most = 0.0;
            (0..tables)
                .map(|i| {
                    let keep = ((TURN / 2) as f64 * 2f64.powf(-(i as f64) / 3.0)) as usize;
                    let (mut re, mut im) = (vec![0.0; TURN], vec![0.0; TURN]);
                    for n in 1..keep.min(TURN / 2) {
                        // The sum of sines, as half of it from each end.
                        (im[n], im[TURN - n]) = (-part(n as f64) / 2.0, part(n as f64) / 2.0);
                    }
                    Fft::new(TURN).run(&mut re, &mut im, true);
                    // As loud as the fullest one at its peak.
                    if i == 0 {
                        most = re.iter().fold(0.0f64, |most, v| most.max(v.abs()));
                    }
                    re.iter().map(|v| (v / most) as f32).collect()
                })
                .collect::<Vec<Vec<f32>>>()
        };
        Waves {
            saw: all(&|n| 2.0 / (n * PI) * if n % 2.0 == 1.0 { 1.0 } else { -1.0 }),
            triangle: all(&|n| if n % 2.0 == 1.0 { 8.0 / (n * PI).powi(2) * if n % 4.0 == 1.0 { 1.0 } else { -1.0 } } else { 0.0 }),
            lowest,
        }
    }
    /// The wave at this part of its turn.
    fn at(&self, wave: Wave, pitch: f64, turn: f64) -> f64 {
        let tables = match wave {
            Wave::Sine => return (turn * TAU).sin(),
            Wave::Triangle => &self.triangle,
            Wave::Saw => &self.saw,
        };
        let which = (1.0 + (pitch.abs() / self.lowest).max(0.5).log2() * 3.0).clamp(0.0, (tables.len() - 1) as f64);
        let (i, between) = (which as usize, which.fract());
        let at = turn * TURN as f64;
        let (from, k) = (at as usize % TURN, at.fract());
        let read = |table: &Vec<f32>| f64::from(table[from]) * (1.0 - k) + f64::from(table[(from + 1) % TURN]) * k;
        read(&tables[i]) * (1.0 - between) + read(&tables[(i + 1).min(tables.len() - 1)]) * between
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Pass {
    Low,
    High,
    Band,
}
struct Filter {
    pass: Pass,
    q: f64,
    /// What came in and went out last, for each side.
    past: [[f64; 4]; 2],
}
impl Filter {
    fn new(pass: Pass, q: f64) -> Filter {
        Filter { pass, q, past: [[0.0; 4]; 2] }
    }
    /// The numbers of a biquad for this pitch, as the Web Audio specification has them.
    fn tuned(&self, pitch: f64, rate: f64) -> [f64; 5] {
        let (sin, cos) = (PI * (pitch / (rate / 2.0)).clamp(0.0, 1.0)).sin_cos();
        let narrow = sin / (2.0 * if self.pass == Pass::Band { self.q } else { 10f64.powf(self.q / 20.0) });
        let (b0, b1, b2) = match self.pass {
            Pass::Low => ((1.0 - cos) / 2.0, 1.0 - cos, (1.0 - cos) / 2.0),
            Pass::High => ((1.0 + cos) / 2.0, -1.0 - cos, (1.0 + cos) / 2.0),
            Pass::Band => (narrow, 0.0, -narrow),
        };
        [b0, b1, b2, -2.0 * cos, 1.0 - narrow].map(|v| v / (1.0 + narrow))
    }
    fn run(&mut self, side: usize, x: f64, [b0, b1, b2, a1, a2]: [f64; 5]) -> f64 {
        let [x1, x2, y1, y2] = self.past[side];
        let y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
        self.past[side] = [x, x1, y, y1];
        y
    }
}
/// How much of a sound in the middle goes to the left and to the right.
fn sides(pan: f64) -> (f64, f64) {
    let (r, l) = ((pan + 1.0) / 2.0 * FRAC_PI_2).sin_cos();
    (l, r)
}

enum Stage {
    Gain(Plan),
    Filter(Filter, Plan),
    Pan(f64),
}
enum Node {
    Tone { wave: Wave, pitch: Plan, detune: f64, turn: f64, from: f64, until: f64 },
    /// Noise, from this frame of it on.
    Hiss { at: usize, from: f64, until: f64 },
    Through { of: Vec<Node>, stages: Vec<Stage> },
}
impl Node {
    fn over(&self, t: f64) -> bool {
        match self {
            Node::Tone { until, .. } | Node::Hiss { until, .. } => *until <= t,
            Node::Through { of, .. } => of.is_empty(),
        }
    }
    fn play(&mut self, start: f64, step: f64, waves: &Waves, noise: &[f32]) -> Sides {
        let mut out = Sides::silent();
        let time = |i: usize| start + i as f64 * step;
        match self {
            Node::Tone { wave, pitch, detune, turn, from, until } => {
                for (i, to) in out.l.iter_mut().enumerate() {
                    let t = time(i);
                    if t >= *from && t < *until {
                        let pitch = pitch.at(t) * *detune;
                        *to = waves.at(*wave, pitch, *turn);
                        *turn = (*turn + pitch * step).fract();
                    }
                }
            }
            Node::Hiss { at, from, until } => {
                for (i, to) in out.l.iter_mut().enumerate() {
                    if time(i) >= *from && time(i) < *until {
                        *to = f64::from(noise[*at]);
                        *at = (*at + 1) % noise.len();
                    }
                }
            }
            Node::Through { of, stages } => {
                of.retain(|node| !node.over(start));
                of.iter_mut().for_each(|node| out.add(node.play(start, step, waves, noise)));
                for stage in stages {
                    match stage {
                        Stage::Gain(plan) => {
                            for i in 0..BLOCK {
                                let gain = plan.at(time(i));
                                out.l[i] *= gain;
                                out.r[i] *= gain;
                            }
                        }
                        Stage::Filter(filter, pitch) => {
                            let mut tuned = [0.0; 5];
                            for i in 0..BLOCK {
                                // Pitches glide slowly enough for this to be fine.
                                if i % 16 == 0 {
                                    tuned = filter.tuned(pitch.at(time(i)), 1.0 / step);
                                }
                                out.l[i] = filter.run(0, out.l[i], tuned);
                                if out.two {
                                    out.r[i] = filter.run(1, out.r[i], tuned);
                                }
                            }
                        }
                        Stage::Pan(to) => {
                            let (l, r) = sides(*to);
                            out.two = true;
                            for i in 0..BLOCK {
                                (out.l[i], out.r[i]) = (out.l[i] * l, out.l[i] * r);
                            }
                        }
                    }
                }
            }
        }
        out
    }
}

fn tone(wave: Wave, pitch: f64, from: f64, until: f64) -> Node {
    tuned(wave, pitch, from, until, 0.0)
}
/// A bit off, in hundredths of a semitone.
fn tuned(wave: Wave, pitch: f64, from: f64, until: f64, cents: f64) -> Node {
    gliding(wave, Plan::fixed(pitch), from, until, cents)
}
fn gliding(wave: Wave, pitch: Plan, from: f64, until: f64, cents: f64) -> Node {
    Node::Tone { wave, pitch, detune: 2f64.powf(cents / 1200.0), turn: 0.0, from, until }
}
fn through(of: Vec<Node>, stages: impl IntoIterator<Item = Stage>) -> Node {
    Node::Through { of, stages: stages.into_iter().collect() }
}
fn filter(pass: Pass, pitch: f64, q: f64) -> Stage {
    Stage::Filter(Filter::new(pass, q), Plan::fixed(pitch))
}
/// Up over `attack`, then away over `release`.
fn swell(peak: f64, at: f64, attack: f64, hold: f64, release: f64) -> Stage {
    let away = at + attack + hold + release;
    Stage::Gain(Plan::fixed(0.0).set(0.0, at).line(peak, at + attack).set(peak, at + attack + hold).curve(0.0001, away).line(0.0, away + 0.02))
}

// ---- The room ----

/// A transform of a power of two.
struct Fft {
    turns: Vec<(f64, f64)>,
}
impl Fft {
    fn new(n: usize) -> Fft {
        Fft { turns: (0..n / 2).map(|i| (TAU * i as f64 / n as f64).sin_cos()).map(|(s, c)| (c, s)).collect() }
    }
    /// In place. Backwards leaves out dividing by the size.
    fn run(&self, re: &mut [f64], im: &mut [f64], back: bool) {
        let n = re.len();
        let bits = n.trailing_zeros();
        for i in 0..n {
            let j = i.reverse_bits() >> (usize::BITS - bits);
            if i < j {
                re.swap(i, j);
                im.swap(i, j);
            }
        }
        let mut half = 1;
        while half < n {
            let skip = n / (2 * half);
            for start in (0..n).step_by(2 * half) {
                for k in 0..half {
                    let (c, s) = self.turns[k * skip];
                    let s = if back { s } else { -s };
                    let (a, b) = (start + k, start + k + half);
                    let (x, y) = (re[b] * c - im[b] * s, re[b] * s + im[b] * c);
                    (re[b], im[b]) = (re[a] - x, im[a] - y);
                    re[a] += x;
                    im[a] += y;
                }
            }
            half *= 2;
        }
    }
}

/// One side of the room. The echo of every block is worked out with transforms of pieces of it; its first piece, which
/// would otherwise come late, sample by sample.
struct Room {
    fft: Fft,
    head: Vec<f64>,
    /// The other pieces, transformed.
    pieces: Vec<(Vec<f64>, Vec<f64>)>,
    /// What came in, piece by piece, transformed, the newest at `newest`.
    past: Vec<(Vec<f64>, Vec<f64>)>,
    newest: usize,
    /// The last two pieces that came in.
    input: Vec<f64>,
    filled: usize,
    echo: Vec<f64>,
}
const PIECE: usize = 1024;
impl Room {
    fn new(echo: &[f64]) -> Room {
        let fft = Fft::new(2 * PIECE);
        let empty = || (vec![0.0; 2 * PIECE], vec![0.0; 2 * PIECE]);
        let pieces: Vec<_> = echo[PIECE.min(echo.len())..]
            .chunks(PIECE)
            .map(|piece| {
                let (mut re, mut im) = empty();
                re[..piece.len()].copy_from_slice(piece);
                fft.run(&mut re, &mut im, false);
                (re, im)
            })
            .collect();
        Room {
            head: echo.iter().take(PIECE).copied().collect(),
            past: pieces.iter().map(|_| empty()).collect(),
            pieces,
            newest: 0,
            input: vec![0.0; 2 * PIECE],
            filled: 0,
            echo: vec![0.0; PIECE],
            fft,
        }
    }
    fn run(&mut self, block: &[f64; BLOCK]) -> [f64; BLOCK] {
        let at = PIECE + self.filled;
        self.input[at..at + BLOCK].copy_from_slice(block);
        let mut out: [f64; BLOCK] = std::array::from_fn(|i| self.echo[self.filled + i]);
        for (back, h) in self.head.iter().enumerate() {
            for (out, x) in out.iter_mut().zip(&self.input[at - back..]) {
                *out += x * h;
            }
        }
        self.filled += BLOCK;
        if self.filled == PIECE {
            self.filled = 0;
            self.turn();
        }
        out
    }
    /// A piece is complete: what is left of everything so far during the next one.
    fn turn(&mut self) {
        if self.past.is_empty() {
            return;
        }
        self.newest = (self.newest + self.past.len() - 1) % self.past.len();
        let (re, im) = &mut self.past[self.newest];
        // Overlap-save: the piece and the one before it.
        re.copy_from_slice(&self.input);
        im.fill(0.0);
        self.fft.run(re, im, false);
        let (mut re, mut im) = (vec![0.0; 2 * PIECE], vec![0.0; 2 * PIECE]);
        for (i, (hr, hi)) in self.pieces.iter().enumerate() {
            let (xr, xi) = &self.past[(self.newest + i) % self.past.len()];
            // Half of it: what went in is real, so the other half mirrors this one.
            let bins = re[..=PIECE].iter_mut().zip(&mut im[..=PIECE]);
            for (((re, im), (xr, xi)), (hr, hi)) in bins.zip(xr.iter().zip(xi)).zip(hr.iter().zip(hi)) {
                *re += xr * hr - xi * hi;
                *im += xr * hi + xi * hr;
            }
        }
        for k in 1..PIECE {
            (re[2 * PIECE - k], im[2 * PIECE - k]) = (re[k], -im[k]);
        }
        self.fft.run(&mut re, &mut im, true);
        for (to, v) in self.echo.iter_mut().zip(&re[PIECE..]) {
            *to = v / (2 * PIECE) as f64;
        }
        self.input.copy_within(PIECE.., 0);
    }
}

// ---- The compressor ----

fn db(v: f64) -> f64 {
    20.0 * v.log10()
}
fn undb(v: f64) -> f64 {
    10f64.powf(v / 20.0)
}

/// Keeps the chord from clipping: Chromium's DynamicsCompressorNode, whose curve, warped envelope and gain to make up for
/// it no specification settles.
struct Compressor {
    bend: f64,
    makeup: f64,
    attack_frames: f64,
    /// How long it takes to let go, as a polynomial of how far there is to go.
    release: [f64; 5],
    quick_release_frames: f64,
    /// How loud it is, and what is done about it.
    heard: f64,
    gain: f64,
    worst: f64,
    /// It looks a little ahead.
    ahead: Vec<[f64; 2]>,
    at: usize,
}
impl Compressor {
    const THRESHOLD: f64 = -14.0;
    const KNEE: f64 = 30.0;
    const RATIO: f64 = 6.0;

    fn new(rate: f64) -> Compressor {
        let release = 0.3 * rate;
        let [a, b, c, d] = [0.09, 0.16, 0.42, 0.98].map(|share| share * release);
        let mut new = Compressor {
            bend: 0.0,
            makeup: 1.0,
            attack_frames: 0.004 * rate,
            release: [
                0.999_999_999_999_999_8 * a + 1.843_221_968_432_392_3e-16 * b - 1.937_339_435_167_642_3e-16 * c + 8.824_516_011_816_245e-18 * d,
                -1.578_832_035_284_588_8 * a + 2.330_583_703_207_428_6 * b - 0.914_119_420_484_042_9 * c + 0.162_367_752_561_203_2 * d,
                0.533_414_286_910_642_4 * a - 1.272_736_789_213_631 * b + 0.925_885_604_220_751_2 * c - 0.186_563_101_917_762_26 * d,
                0.087_834_631_382_072_34 * a - 0.169_416_296_792_562_2 * b + 0.085_880_579_515_952_72 * c - 0.004_298_914_105_462_83 * d,
                -0.042_416_883_008_123_074 * a + 0.111_569_382_798_760_2 * b - 0.097_646_763_252_658_72 * c + 0.028_494_263_462_021_576 * d,
            ],
            quick_release_frames: 0.0025 * rate,
            heard: 0.0,
            gain: 1.0,
            worst: -1.0,
            ahead: vec![[0.0; 2]; (0.006 * rate) as usize],
            at: 0,
        };
        // The bend that leaves the knee as steep as the ratio.
        let knee = undb(Self::THRESHOLD + Self::KNEE);
        let (mut least, mut most, mut bend) = (0.1f64, 10000.0f64, 5.0f64);
        for _ in 0..15 {
            let steep = (db(Self::knee(knee * 1.001, bend)) - db(Self::knee(knee, bend))) / (db(knee * 1.001) - db(knee));
            if steep < 1.0 / Self::RATIO {
                most = bend;
            } else {
                least = bend;
            }
            bend = (least * most).sqrt();
        }
        new.bend = bend;
        new.makeup = (1.0 / new.curve(1.0)).powf(0.6);
        new
    }
    fn knee(x: f64, bend: f64) -> f64 {
        let from = undb(Self::THRESHOLD);
        if x < from { x } else { from + (1.0 - (-bend * (x - from)).exp()) / bend }
    }
    fn curve(&self, x: f64) -> f64 {
        let end = Self::THRESHOLD + Self::KNEE;
        if x < undb(end) {
            return Self::knee(x, self.bend);
        }
        undb(db(Self::knee(undb(end), self.bend)) + (db(x) - end) / Self::RATIO)
    }
    fn run(&mut self, l: &mut [f64], r: &mut [f64]) {
        for (l, r) in l.chunks_mut(32).zip(r.chunks_mut(32)) {
            let wanted = self.heard.clamp(0.0, 1.0).asin() / FRAC_PI_2;
            let apart = if wanted == 0.0 { f64::INFINITY } else { db(self.gain / wanted) };
            let rate = if wanted > self.gain {
                self.worst = -1.0;
                let x = 0.25 * (if apart.is_finite() { apart.clamp(-12.0, 0.0) } else { -1.0 } + 12.0);
                let frames = self.release.iter().rev().fold(0.0, |sum, part| sum * x + part);
                undb(5.0 / frames)
            } else {
                self.worst = self.worst.max(if apart.is_finite() { apart } else { 1.0 });
                1.0 - (0.25 / self.worst.max(0.5)).powf(1.0 / self.attack_frames)
            };
            for (l, r) in l.iter_mut().zip(r) {
                let loud = l.abs().max(r.abs());
                let quieter = if loud <= 0.0001 { 1.0 } else { self.curve(loud) / loud };
                let quick = if quieter > self.heard { undb((-db(quieter)).max(2.0) / self.quick_release_frames) - 1.0 } else { 1.0 };
                self.heard = (self.heard + (quieter - self.heard) * quick).min(1.0);
                if rate < 1.0 {
                    self.gain += (wanted - self.gain) * rate;
                } else {
                    self.gain = (self.gain * rate).min(1.0);
                }
                let gain = self.makeup * (FRAC_PI_2 * self.gain).sin();
                let late = std::mem::replace(&mut self.ahead[self.at], [*l, *r]);
                self.at = (self.at + 1) % self.ahead.len();
                (*l, *r) = (late[0] * gain, late[1] * gain);
            }
        }
    }
}

// ---- The score ----

/// The sound as it is played. Cues come in, samples go out.
pub struct Score {
    rate: f64,
    frame: u64,
    chance: Chance,
    waves: Waves,
    noise: Vec<f32>,
    voices: Vec<Node>,
    /// Klein's ploughing: as long as the opening goes on once it started.
    scrape: Filter,
    dragging: Option<Node>,
    drag: Follow,
    pitch: Follow,
    side: Follow,
    rooms: [Room; 2],
    limiter: Compressor,
    master: Follow,
    /// What was made and not yet taken.
    made: Vec<f32>,
    taken: usize,
}

impl Score {
    pub fn new(rate: f64, muted: bool, mut chance: Chance) -> Score {
        let mut white = |_| (chance.next() * 2.0 - 1.0) as f32;
        let noise = (0..rate as usize * 2).map(&mut white).collect();
        let long = (rate * 4.5).round() as usize;
        let mut hall = [vec![], vec![]].map(|_: Vec<f64>| {
            let mut soft = 0.0;
            (0..long)
                .map(|i| {
                    let t = i as f64 / long as f64;
                    // The tail gets duller as it dies, as it does in a room.
                    soft += (chance.next() * 2.0 - 1.0 - soft) * (0.75 - 0.65 * t);
                    soft * (1.0 - t).powf(3.2)
                })
                .collect::<Vec<f64>>()
        });
        // A convolver makes a room as loud as what goes into it, and a little less.
        let power = (hall.iter().flatten().map(|v| v * v).sum::<f64>() / (2 * long) as f64).sqrt();
        let scale = 0.00125 / power.max(0.000125) * 44100.0 / rate;
        hall.iter_mut().flatten().for_each(|v| *v *= scale);
        let master = Follow::new(if muted { 0.0 } else { LOUDNESS }, 0.05, rate);
        Score {
            rate,
            frame: 0,
            chance,
            waves: Waves::new(rate),
            noise,
            voices: vec![],
            scrape: Filter::new(Pass::Band, 0.7),
            dragging: None,
            drag: Follow::new(0.0, 0.06, rate),
            pitch: Follow::new(1500.0, 0.08, rate),
            side: Follow::new(0.0, 0.1, rate),
            rooms: hall.map(|echo| Room::new(&echo)),
            limiter: Compressor::new(rate),
            master,
            made: vec![],
            taken: 0,
        }
    }

    fn hiss(&mut self, from: f64, until: f64) -> Node {
        let at = (self.chance.next() * self.rate).round() as usize % self.noise.len();
        Node::Hiss { at, from, until }
    }
    fn bell(&mut self, pitch: f64, at: f64, level: f64, side: f64) {
        let rings = [(1.0, 1.0, 2.6), (2.76, 0.32, 1.3), (5.4, 0.12, 0.6)];
        let rings = rings.map(|(ratio, share, length)| through(vec![tone(Wave::Sine, pitch * ratio, at, at + length + 0.1)], [swell(level * share, at, 0.006, 0.0, length)]));
        self.voices.push(through(rings.into(), [Stage::Pan(side)]));
    }
    fn thud(&mut self, at: f64, level: f64, high: f64, length: f64) {
        let pitch = Plan::fixed(high).set(high, at).curve(36.0, at + length * 0.45);
        let body = gliding(Wave::Sine, pitch, at, at + length + 0.1, 0.0);
        self.voices.push(through(vec![body], [swell(level, at, 0.004, 0.03, length)]));
        let dust = self.hiss(at, at + 0.5);
        self.voices.push(through(vec![dust], [filter(Pass::Low, 900.0, 0.4), swell(level * 0.5, at, 0.002, 0.01, 0.3)]));
    }

    pub fn cue(&mut self, cue: Cue) {
        let now = self.frame as f64 / self.rate;
        match cue {
            Cue::Rise(until) => self.rise(now, until),
            Cue::Reveal => self.reveal(now + 0.005),
            Cue::Land => {
                let at = now + 0.005;
                self.thud(at, 0.7, 120.0, 0.9);
                let hiss = self.hiss(at, at + 1.0);
                self.voices.push(through(vec![hiss], [filter(Pass::Band, 2400.0, 0.6), swell(0.2, at, 0.004, 0.02, 0.6)]));
            }
            Cue::Plough(speed, side) => {
                if speed > 0.0 && self.dragging.is_none() {
                    self.dragging = Some(self.hiss(now, now + 30.0));
                }
                (self.drag.to, self.pitch.to, self.side.to) = (speed * 0.3, 700.0 + speed * 1500.0, side * 0.6);
            }
            Cue::Settle => {
                let at = now + 0.02;
                for (i, (semitones, wait)) in [(24.0, 0.0), (31.0, 0.14), (36.0, 0.3), (40.0, 0.52)].into_iter().enumerate() {
                    self.bell(note(semitones), at + wait, 0.17, i as f64 * 0.4 - 0.6);
                }
                for (voice, semitones) in [-12.0, 0.0, 7.0, 16.0, 21.0].into_iter().enumerate() {
                    let both = [-6.0, 6.0].map(|cents| tuned(Wave::Triangle, note(semitones), at, at + 7.0, cents));
                    self.voices.push(through(both.into(), [swell(0.1, at, 1.1, 0.8, 4.6), Stage::Pan(voice as f64 * 0.3 - 0.6)]));
                }
            }
            Cue::Mute(quiet) => self.master = Follow { to: if quiet { 0.0 } else { LOUDNESS }, ..Follow::new(self.master.now, 0.05, self.rate) },
            Cue::Stop => self.master = Follow { to: 0.0, ..Follow::new(self.master.now, 0.35, self.rate) },
        }
    }

    fn rise(&mut self, now: f64, until: f64) {
        let start = now + 0.02;
        let end = start + until;
        // The breath in stops just short: a moment of nothing, then the chord.
        let cut = end - 0.16;
        let mut plate = vec![];

        let low = [(-12.0, -7.0), (-12.0, 6.0), (-5.0, 4.0), (-24.0, 0.0)].map(|(semitones, cents)| tuned(Wave::Saw, note(semitones), start, end, cents));
        plate.push(through(
            low.into(),
            [
                Stage::Gain(Plan::fixed(0.0).set(0.0, start).line(1.0, start + 2.2)),
                Stage::Filter(Filter::new(Pass::Low, 1.2), Plan::fixed(90.0).set(90.0, start).curve(1500.0, cut)),
                Stage::Gain(Plan::fixed(0.1)),
            ],
        ));
        plate.push(through(vec![tone(Wave::Sine, note(-24.0), start, end)], [swell(0.15, start, 1.6, (until - 2.2).max(0.0), 0.5)]));

        // One chord for each figure in the powder: glassy, slow, a little out of tune with itself.
        let figures = [[0.0, 7.0, 14.0, 17.0], [-4.0, 3.0, 10.0, 19.0], [-2.0, 5.0, 12.0, 21.0], [-5.0, 7.0, 14.0, 23.0]];
        for (i, chord) in figures.iter().enumerate() {
            let at = start + 0.5 + i as f64 * (until - 0.6) / figures.len() as f64;
            for (voice, semitones) in chord.iter().enumerate() {
                let voice = voice as f64;
                let both = [-5.0, 5.0].map(|cents| tuned(Wave::Sine, note(semitones + 12.0), at, at + 4.0, cents));
                let glass = through(both.into(), [swell(0.095, at + voice * 0.09, 0.7, 0.4, 1.9)]);
                let high = through(vec![tone(Wave::Triangle, note(semitones + 24.0), at, at + 4.0)], [swell(0.026, at + voice * 0.13, 0.9, 0.2, 1.6)]);
                plate.push(through(vec![glass, high], [Stage::Pan((voice - 1.5) * 0.45)]));
            }
        }

        // Grains taking off.
        let breath = Plan::fixed(0.0).set(0.0001, start).curve(0.02, start + until * 0.4).curve(0.6, cut);
        let hiss = self.hiss(start, end);
        plate.push(through(vec![hiss], [Stage::Gain(breath), Stage::Filter(Filter::new(Pass::Band, 1.1), Plan::fixed(260.0).set(260.0, start).curve(6800.0, cut))]));
        let climbing = [0.0, 7.0, 12.0].map(|semitones| {
            let pitch = Plan::fixed(0.0).set(note(semitones), now).curve(note(semitones + 24.0), cut);
            gliding(Wave::Saw, pitch, start + until * 0.5, end, semitones)
        });
        plate.push(through(climbing.into(), [Stage::Gain(Plan::fixed(0.0).set(0.0001, start + until * 0.5).curve(0.07, cut))]));
        self.voices.push(through(plate, [Stage::Gain(Plan::fixed(1.0).set(1.0, cut - 0.03).line(0.0, cut))]));
    }

    fn reveal(&mut self, at: f64) {
        self.thud(at, 1.1, 170.0, 2.6);
        let hiss = self.hiss(at, at + 3.0);
        self.voices.push(through(vec![hiss], [filter(Pass::High, 3200.0, 0.3), swell(0.16, at, 0.004, 0.02, 2.4)]));
        let chord = [-24.0, -12.0, -5.0, 0.0, 4.0, 7.0, 12.0, 14.0, 16.0, 19.0];
        let voices = chord.into_iter().enumerate().map(|(voice, semitones)| {
            let all = [-9.0, 0.0, 8.0].map(|cents| tuned(Wave::Saw, note(semitones), at, at + 6.4, cents));
            let side = if voice % 2 == 0 { -0.55 } else { 0.55 };
            through(all.into(), [swell(if semitones < 0.0 { 0.13 } else { 0.09 }, at, 0.03, 1.1, 5.0), Stage::Pan(side)])
        });
        let open = Plan::fixed(500.0).set(500.0, at).curve(6400.0, at + 0.35).curve(420.0, at + 6.0);
        self.voices.push(through(voices.collect(), [Stage::Filter(Filter::new(Pass::Low, 0.8), open)]));
        // Light falling: high notes scattered further and further apart.
        for i in 0..18 {
            let pick = [24.0, 28.0, 31.0, 36.0, 38.0, 40.0, 43.0][(self.chance.next() * 7.0) as usize];
            let i = f64::from(i);
            let side = self.chance.next() * 1.6 - 0.8;
            self.bell(note(pick), at + 0.12 + (i / 18.0).powf(1.6) * 4.2, 0.06 * (1.0 - i / 24.0), side);
        }
    }

    fn block(&mut self) -> Sides {
        let (start, step) = (self.frame as f64 / self.rate, 1.0 / self.rate);
        let mut out = Sides::silent();
        out.part();
        self.voices.retain(|voice| !voice.over(start));
        for voice in &mut self.voices {
            out.add(voice.play(start, step, &self.waves, &self.noise));
        }
        if let Some(hiss) = &mut self.dragging {
            let hiss = hiss.play(start, step, &self.waves, &self.noise);
            for i in 0..BLOCK {
                let tuned = self.scrape.tuned(self.pitch.next(), self.rate);
                let v = self.scrape.run(0, hiss.l[i], tuned) * self.drag.next();
                let (l, r) = sides(self.side.next());
                out.l[i] += v * l;
                out.r[i] += v * r;
            }
        }
        let [left, right] = &mut self.rooms;
        let (wl, wr) = (left.run(&out.l.map(|v| v * 0.6)), right.run(&out.r.map(|v| v * 0.6)));
        for i in 0..BLOCK {
            out.l[i] = out.l[i] * 0.75 + wl[i] * 0.9;
            out.r[i] = out.r[i] * 0.75 + wr[i] * 0.9;
        }
        self.limiter.run(&mut out.l, &mut out.r);
        for i in 0..BLOCK {
            let loud = self.master.next();
            out.l[i] *= loud;
            out.r[i] *= loud;
        }
        self.frame += BLOCK as u64;
        out
    }

    /// The next samples, left and right in turns.
    pub fn play(&mut self, to: &mut [f32]) {
        for to in to {
            if self.taken == self.made.len() {
                let block = self.block();
                self.made.clear();
                self.made.extend(block.l.iter().zip(&block.r).flat_map(|(l, r)| [*l as f32, *r as f32]));
                self.taken = 0;
            }
            *to = self.made[self.taken];
            self.taken += 1;
        }
    }
}

// ---- Playing it ----

/// The sound of one opening. Silent where there is nothing to play it on.
pub struct Sound {
    tell: Sender<Cue>,
    speaker: Option<Speaker>,
}
impl Sound {
    /// Nothing without an audio device.
    pub fn new(muted: bool) -> Option<Sound> {
        let (tell, told): (_, Receiver<Cue>) = channel();
        let speaker = Speaker::open(move |rate| {
            let mut score = Score::new(rate, muted, Chance(rand()));
            move |to: &mut [f32]| {
                told.try_iter().for_each(|cue| score.cue(cue));
                score.play(to);
            }
        })?;
        Some(Sound { tell, speaker: Some(speaker) })
    }
    pub fn cues(&self) -> Sender<Cue> {
        self.tell.clone()
    }
}
impl Drop for Sound {
    fn drop(&mut self) {
        _ = self.tell.send(Cue::Stop);
        // Until it has faded.
        if let Some(speaker) = self.speaker.take() {
            _ = std::thread::Builder::new().name("pigment sound".into()).spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(2200));
                drop(speaker);
            });
        }
    }
}

/// Somewhere to start from that is different every time.
pub fn rand() -> u32 {
    use std::hash::{BuildHasher, Hasher};
    std::hash::RandomState::new().build_hasher().finish() as u32
}
