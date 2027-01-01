//! The thread: every stroke Klein ploughs, in the order it ploughs them (`marketing/site/pigment/thread.js`, as far as the
//! word: the website's long way down the page isn't part of the welcome). Points are placed by hand with y up; a
//! centripetal spline runs through them. Between two strokes Klein is in the air.

type Point = (f64, f64);

const SLANT: f64 = 0.2;

/// "Klein" in one hand: x-height 1, baseline 0. First the stem of the K.
const STEM: [Point; 8] = [(-0.32, 2.02), (-0.12, 2.3), (0.1, 2.28), (0.12, 1.75), (0.06, 0.95), (0.02, 0.3), (-0.12, 0.0), (-0.42, 0.03)];
/// Its arm and leg, then straight on through l, e, i and n.
// A point of the pen, not pi.
#[allow(clippy::approx_constant)]
const REST: [Point; 45] = [
    (1.42, 2.22), (1.12, 2.05), (0.7, 1.55), (0.3, 1.2), (0.05, 1.16), (0.02, 1.32), (0.24, 1.32), (0.5, 1.04),
    (0.74, 0.62), (0.96, 0.22), (1.26, 0.0), (1.58, 0.12),
    (1.92, 0.5), (2.22, 1.3), (2.28, 2.0), (2.1, 2.3), (1.9, 2.05), (1.86, 1.3), (1.9, 0.5), (2.08, 0.06), (2.42, 0.06),
    (2.82, 0.36), (3.14, 0.72), (3.12, 1.0), (2.86, 1.04), (2.66, 0.74), (2.7, 0.28), (2.98, 0.0), (3.34, 0.1),
    (3.66, 0.5), (3.8, 0.98), (3.76, 0.6), (3.78, 0.2), (3.98, 0.0), (4.24, 0.16),
    (4.48, 0.62), (4.6, 0.98), (4.58, 0.5), (4.56, 0.02), (4.66, 0.5), (4.94, 0.92), (5.24, 0.96), (5.36, 0.62),
    (5.34, 0.24), (5.52, 0.0),
];
const TAIL: Point = (5.86, 0.08);
const DOT: Point = (3.8, 1.62);
const STEP: f64 = 0.07;

fn slant((x, y): Point) -> Point {
    (x + y * SLANT, y)
}

/// Even samples along a centripetal Catmull-Rom spline.
fn spline(points: &[Point], step: f64) -> Vec<Point> {
    let ghost = |a: Point, b: Point| (2.0 * a.0 - b.0, 2.0 * a.1 - b.1);
    let knot = |a: Point, b: Point| (a.0 - b.0).hypot(a.1 - b.1).sqrt().max(1e-4);
    let mix = |a: Point, b: Point, ta: f64, tb: f64, t: f64| {
        let k = (t - ta) / (tb - ta);
        (a.0 + (b.0 - a.0) * k, a.1 + (b.1 - a.1) * k)
    };
    let mut dense = vec![];
    for i in 0..points.len() - 1 {
        let (p1, p2) = (points[i], points[i + 1]);
        let p0 = if i > 0 { points[i - 1] } else { ghost(p1, p2) };
        let p3 = points.get(i + 2).copied().unwrap_or_else(|| ghost(p2, p1));
        let t1 = knot(p0, p1);
        let t2 = t1 + knot(p1, p2);
        let t3 = t2 + knot(p2, p3);
        for n in 0..24 {
            let t = t1 + (t2 - t1) * f64::from(n) / 24.0;
            let (a1, a2, a3) = (mix(p0, p1, 0.0, t1, t), mix(p1, p2, t1, t2, t), mix(p2, p3, t2, t3, t));
            dense.push(mix(mix(a1, a2, 0.0, t2, t), mix(a2, a3, t1, t3, t), t1, t2, t));
        }
    }
    dense.push(points[points.len() - 1]);
    let (mut out, mut carry) = (vec![dense[0]], 0.0);
    for pair in dense.windows(2) {
        let ((ax, ay), (bx, by)) = (pair[0], pair[1]);
        let long = (bx - ax).hypot(by - ay);
        let mut d = step - carry;
        while d <= long {
            out.push((ax + (bx - ax) * d / long, ay + (by - ay) * d / long));
            d += step;
        }
        carry = long - (d - step);
    }
    out
}

enum Stroke {
    Drawn { points: Vec<Point>, from: f64, to: f64 },
    Hop { from_to: (Point, Point), high: f64, from: f64, to: f64 },
}

/// Where Klein is at some point of the tape, and which way it goes.
#[derive(Clone, Copy, Debug)]
pub struct Pose {
    pub x: f64,
    pub y: f64,
    pub dx: f64,
    pub dy: f64,
    pub air: f64,
}

/// Every stroke on one tape, so that a single number says where Klein is.
pub struct Tape {
    strokes: Vec<Stroke>,
    /// From x y to x y, and where on the tape both are.
    pub segments: Vec<[f32; 6]>,
    /// Where the word is done: on the dot of the i.
    pub rest: f64,
}

impl Tape {
    pub fn klein() -> Tape {
        let word = [STEM.map(slant).to_vec(), REST.iter().copied().chain([TAIL]).map(slant).collect::<Vec<_>>()];
        let dot = slant(DOT);
        let mut tape = Tape { strokes: vec![], segments: vec![], rest: 0.0 };
        tape.run(&word[0]);
        tape.hop(word[0][word[0].len() - 1], word[1][0], 0.5);
        tape.run(&word[1]);
        tape.hop(word[1][word[1].len() - 1], dot, 0.75);
        tape
    }

    fn run(&mut self, points: &[Point]) {
        let (points, from) = (spline(points, STEP), self.rest);
        let last = (points.len() - 1) as f64;
        let to = from + last * STEP;
        for (i, pair) in points.windows(2).enumerate() {
            let at = |i: usize| (from + (to - from) * i as f64 / last) as f32;
            self.segments.push([pair[0].0 as f32, pair[0].1 as f32, pair[1].0 as f32, pair[1].1 as f32, at(i), at(i + 1)]);
        }
        self.strokes.push(Stroke::Drawn { points, from, to });
        self.rest = to;
    }

    fn hop(&mut self, a: Point, b: Point, high: f64) {
        let from = self.rest;
        let to = from + (b.0 - a.0).hypot(b.1 - a.1) * 0.55 + 1.1;
        self.strokes.push(Stroke::Hop { from_to: (a, b), high, from, to });
        self.rest = to;
    }

    pub fn pose(&self, t: f64) -> Pose {
        let end = |s: &Stroke| match s {
            Stroke::Drawn { to, .. } | Stroke::Hop { to, .. } => *to,
        };
        let stroke = self.strokes.iter().find(|s| t < end(s)).unwrap_or(&self.strokes[self.strokes.len() - 1]);
        let lerp = |a: f64, b: f64, k: f64| a + (b - a) * k;
        match stroke {
            Stroke::Drawn { points, from, to } => {
                let k = ((t - from) / (to - from)).clamp(0.0, 1.0) * (points.len() - 1) as f64;
                let i = (k as usize).min(points.len() - 2);
                let (a, b, k) = (points[i], points[i + 1], k - i as f64);
                Pose { x: lerp(a.0, b.0, k), y: lerp(a.1, b.1, k), dx: (b.0 - a.0) / STEP, dy: (b.1 - a.1) / STEP, air: 0.0 }
            }
            Stroke::Hop { from_to: (a, b), high, from, to } => {
                let k = ((t - from) / (to - from)).clamp(0.0, 1.0);
                let e = k * k * (3.0 - 2.0 * k);
                Pose { x: lerp(a.0, b.0, e), y: lerp(a.1, b.1, e), dx: 0.0, dy: 0.0, air: 4.0 * k * (1.0 - k) * high }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_word_is_one_way_from_the_k_to_the_dot() {
        let tape = Tape::klein();
        let (start, end) = (tape.pose(0.0), tape.pose(tape.rest));
        assert!((start.x - (-0.32 + 2.02 * SLANT)).abs() < 1e-9 && (start.y - 2.02).abs() < 1e-9);
        assert!((end.x - slant(DOT).0).abs() < 1e-9 && (end.y - DOT.1).abs() < 1e-9 && end.air == 0.0);
        // No jumps (a stroke ends within a step of its last point), and in the air between the strokes.
        let steps = 4000;
        let at = |i: i32| tape.pose(tape.rest * f64::from(i) / f64::from(steps));
        assert!((1..=steps).all(|i| (at(i).x - at(i - 1).x).hypot(at(i).y - at(i - 1).y) < 0.08));
        assert!((0..steps).any(|i| at(i).air > 0.7));
        assert!(tape.segments.is_sorted_by(|a, b| a[4] <= b[4]));
    }
}
