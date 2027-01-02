//! Measuring in pictures: where letters are and how strong, where a box ends, and how much differs to the eye.

use crate::seen::*;
use hayai::{Rect, testing::Picture};
use std::collections::HashMap;

pub type Rgb = [f32; 3];

/// Smaller differences in a channel do not count as visible.
const VISIBLE: u8 = 16;

fn at(p: &Picture, x: usize, y: usize) -> [u8; 3] {
    let i = (y * p.w as usize + x) * 4;
    [p.rgba[i], p.rgba[i + 1], p.rgba[i + 2]]
}
pub fn far(a: Rgb, b: Rgb) -> f32 {
    (0..3).map(|i| (a[i] - b[i]).abs()).fold(0.0, f32::max)
}
pub fn hex(c: Rgb) -> String {
    format!("#{:02x}{:02x}{:02x}", c[0].round() as u8, c[1].round() as u8, c[2].round() as u8)
}
/// Pixels a rectangle touches: x0 y0 x1 y1.
fn pixels(p: &Picture, r: Rect, k: f32) -> [usize; 4] {
    let (w, h) = (p.w as f32, p.h as f32);
    [(r.x * k).floor().clamp(0.0, w) as usize, (r.y * k).floor().clamp(0.0, h) as usize, ((r.x + r.w) * k).ceil().clamp(0.0, w) as usize, ((r.y + r.h) * k).ceil().clamp(0.0, h) as usize]
}

/// What stands out from one colour behind it: letters or an icon.
#[derive(Clone, Copy, Debug)]
pub struct Ink {
    /// The colour behind, which most of the place has.
    pub behind: Rgb,
    pub color: Rgb,
    /// How many pixels full of colour it comes to.
    pub mass: f32,
    /// Its centre of gravity, and how far it spreads around it, in logical pixels.
    pub at: (f32, f32),
    pub spread: (f32, f32),
    /// Where it begins and ends from left to right.
    pub ends: (f32, f32),
}

pub fn ink(p: &Picture, k: f32, place: Rect, others: &[Rect]) -> Option<Ink> {
    let [x0, y0, x1, y1] = pixels(p, place, k);
    let skip: Vec<[usize; 4]> = others.iter().map(|o| pixels(p, *o, k)).collect();
    let free = |x: usize, y: usize| !skip.iter().any(|s| x >= s[0] && x < s[2] && y >= s[1] && y < s[3]);
    let all = || (y0..y1).flat_map(move |y| (x0..x1).map(move |x| (x, y))).filter(|&(x, y)| free(x, y));
    let mut count: HashMap<[u8; 3], u32> = HashMap::new();
    for (x, y) in all() {
        *count.entry(at(p, x, y)).or_default() += 1;
    }
    let behind = count.iter().max_by_key(|(c, n)| (**n, **c))?.0.map(f32::from);
    let most = count.keys().map(|c| far(c.map(f32::from), behind)).fold(0.0, f32::max);
    if most < 14.0 {
        return None;
    }
    let (mut color, mut n) = ([0.0; 3], 0.0);
    for (c, many) in &count {
        let c = c.map(f32::from);
        if far(c, behind) >= most * 0.85 {
            (0..3).for_each(|i| color[i] += c[i] * *many as f32);
            n += *many as f32;
        }
    }
    let color = color.map(|c| c / n);
    let way: Rgb = std::array::from_fn(|i| color[i] - behind[i]);
    let long: f32 = way.iter().map(|w| w * w).sum();
    let (mut mass, mut sx, mut sy, mut sxx, mut syy) = (0.0f64, 0.0f64, 0.0f64, 0.0f64, 0.0f64);
    let (mut first, mut last) = (usize::MAX, 0);
    for (x, y) in all() {
        let c = at(p, x, y).map(f32::from);
        let much = (0..3).map(|i| (c[i] - behind[i]) * way[i]).sum::<f32>() / long;
        if much < 0.06 {
            continue;
        }
        if much > 0.35 {
            (first, last) = (first.min(x), last.max(x + 1));
        }
        let (m, x, y) = (much.min(1.2) as f64, x as f64 + 0.5, y as f64 + 0.5);
        mass += m;
        (sx, sy, sxx, syy) = (sx + m * x, sy + m * y, sxx + m * x * x, syy + m * y * y);
    }
    if mass < 3.0 || first > last {
        return None;
    }
    let (cx, cy, k) = (sx / mass, sy / mass, k as f64);
    let spread = |s: f64, c: f64| ((s / mass - c * c).max(0.0).sqrt() / k) as f32;
    Some(Ink {
        behind, color, mass: mass as f32, at: ((cx / k) as f32, (cy / k) as f32), spread: (spread(sxx, cx), spread(syy, cy)),
        ends: (first as f32 / k as f32, last as f32 / k as f32),
    })
}

/// How unlike two drawings are after one is put onto the other: 0 is the same, 1 and more has little in common.
pub fn unlike(a: &Picture, ka: f32, ia: &Ink, b: &Picture, kb: f32, ib: &Ink, reach: f32) -> f32 {
    let cover = |p: &Picture, k: f32, i: &Ink, dx: f32, dy: f32| {
        let (x, y) = ((i.at.0 + dx) * k, (i.at.1 + dy) * k);
        if x < 0.0 || y < 0.0 || x >= p.w as f32 || y >= p.h as f32 {
            return 0.0;
        }
        let c = at(p, x as usize, y as usize).map(f32::from);
        let way: Rgb = std::array::from_fn(|n| i.color[n] - i.behind[n]);
        ((0..3).map(|n| (c[n] - i.behind[n]) * way[n]).sum::<f32>() / way.iter().map(|w| w * w).sum::<f32>()).clamp(0.0, 1.0)
    };
    let n = (reach * ka) as i32;
    let (mut off, mut sum) = (0.0, 0.0);
    for y in -n..=n {
        for x in -n..=n {
            let (dx, dy) = (x as f32 / ka, y as f32 / ka);
            let (p, q) = (cover(a, ka, ia, dx, dy), cover(b, kb, ib, dx, dy));
            (off, sum) = (off + (p - q).abs(), sum + (p + q) / 2.0);
        }
    }
    off / f32::max(sum, 1.0)
}

// ---- Edges of boxes ----

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Side {
    Left,
    Top,
    Right,
    Bottom,
}

/// How an edge of a box differs.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Edge {
    Same,
    /// It is this far away, in logical pixels.
    Moved(f32),
    /// Colours just outside, on the edge and inside: as they should be and as they are.
    Unlike([Rgb; 3], [Rgb; 3]),
}

/// How far from an edge is looked, in logical pixels: in the reference, and in the picture that may have it elsewhere.
const NEAR: f32 = 5.0;
const AWAY: f32 = 13.0;

/// Colours from outside to inside, across one edge. In the middle of several places, so a letter next to it does not matter.
/// Beyond the rim of the picture there is nothing, or what is at the rim.
fn across(p: &Picture, k: f32, r: Rect, side: Side, reach: f32, beyond: bool) -> Option<Vec<Rgb>> {
    let n = (reach * k).round() as i32;
    let upright = matches!(side, Side::Left | Side::Right);
    let (edge, from, long) = match side {
        Side::Left => (r.x, r.y, r.h),
        Side::Right => (r.x + r.w, r.y, r.h),
        Side::Top => (r.y, r.x, r.w),
        Side::Bottom => (r.y + r.h, r.x, r.w),
    };
    let edge = (edge * k).round() as i32;
    let inward = if matches!(side, Side::Left | Side::Top) { 1 } else { -1 };
    let mut line = vec![];
    for step in -n..n {
        let along = edge + if inward == 1 { step } else { -step - 1 };
        let along = if beyond { along.clamp(0, if upright { p.w } else { p.h } as i32 - 1) } else { along };
        let mut found: Vec<[u8; 3]> = vec![];
        for place in [0.25, 0.35, 0.45, 0.55, 0.65, 0.75, 0.85] {
            let other = ((from + long * place) * k) as i32;
            let (x, y) = if upright { (along, other) } else { (other, along) };
            if x >= 0 && y >= 0 && x < p.w as i32 && y < p.h as i32 {
                found.push(at(p, x as usize, y as usize));
            }
        }
        if found.len() < 4 {
            return None;
        }
        line.push(std::array::from_fn(|c| {
            let mut v: Vec<u8> = found.iter().map(|f| f[c]).collect();
            v.sort_unstable();
            v[v.len() / 2] as f32
        }));
    }
    Some(line)
}

/// None: there is no edge to see in the first picture.
pub fn edge(a: &Picture, ka: f32, b: &Picture, kb: f32, r: Rect, side: Side) -> Option<Edge> {
    if ka != kb {
        return None;
    }
    let want = across(a, ka, r, side, NEAR, false)?;
    let n = want.len() / 2;
    if n < 2 { return None; }
    // At 1× the reference extends just five pixels in either direction.
    // Use the same inner and outer samples in the wider search strip.
    let outside = 4.min(n);
    let inside = 5.min(n - 1);
    let three = |l: &[Rgb], at: usize| {
        let (out, inside) = (l[at - outside], l[at + inside]);
        let line = (at - 1..=at + 1).map(|i| l[i]).max_by(|x, y| far(*x, out).min(far(*x, inside)).total_cmp(&far(*y, out).min(far(*y, inside)))).unwrap();
        [out, line, inside]
    };
    let w = three(&want, n);
    if far(w[0], w[2]).max(far(w[1], w[0])) < 4.0 {
        return None;
    }
    let got = across(b, kb, r, side, AWAY, true)?;
    // Each strip rounds its physical width independently at fractional scale.
    let room = (got.len() / 2 - n) as i32;
    let cost = |s: i32| want.iter().enumerate().map(|(i, c)| far(*c, got[(i as i32 + room + s) as usize])).sum::<f32>() / want.len() as f32;
    let here = cost(0);
    if here < 2.0 {
        return Some(Edge::Same);
    }
    let best = (-room..=room).map(|s| (cost(s), s)).min_by(|x, y| x.0.total_cmp(&y.0).then(x.1.abs().cmp(&y.1.abs())))?;
    if best.1 != 0 && best.0 < 2.5 && best.0 < here * 0.4 {
        let outwards = if matches!(side, Side::Left | Side::Top) { 1.0 } else { -1.0 };
        return Some(Edge::Moved(best.1 as f32 * outwards / ka));
    }
    let g = three(&got, got.len() / 2);
    if (0..3).all(|i| far(w[i], g[i]) < 5.0) { Some(Edge::Same) } else { Some(Edge::Unlike(w, g)) }
}

// ---- All of it ----

/// How much of two pictures differs. Shares of the pixels looked at, 0 to 1.
#[derive(Clone, Default, Debug)]
pub struct Apart {
    /// Differ at the same place.
    pub raw: f64,
    /// Differ also from what is right next to it. Letters are smoothed differently on both sides, and this leaves that out.
    pub visible: f64,
    /// Where most of it is, and how much differs there.
    pub spots: Vec<(Rect, f64)>,
}

/// One for each pixel of the region: 0 alike, 1 only at an edge, 2 visible. 3: not looked at.
pub struct Map {
    pub x: usize,
    pub y: usize,
    pub w: usize,
    pub h: usize,
    pub cells: Vec<u8>,
}

pub fn map(a: &Picture, b: &Picture, k: f32, region: Rect, skip: &[Rect]) -> Map {
    let [x0, y0, x1, y1] = pixels(a, region, k);
    let (w, h) = (x1 - x0, y1 - y0);
    let mut cells = vec![0u8; w * h];
    for s in skip {
        let [sx0, sy0, sx1, sy1] = pixels(a, *s, k);
        for y in sy0.max(y0)..sy1.min(y1) {
            for x in sx0.max(x0)..sx1.min(x1) {
                cells[(y - y0) * w + x - x0] = 3;
            }
        }
    }
    let (pw, ph) = (a.w as usize, a.h as usize);
    // Whether the pixel of one picture lies between the colours around that place in the other.
    let fits = |c: [u8; 3], p: &Picture, x: usize, y: usize| {
        let (mut low, mut high) = ([255u8; 3], [0u8; 3]);
        for y in y.saturating_sub(1)..=(y + 1).min(ph - 1) {
            for x in x.saturating_sub(1)..=(x + 1).min(pw - 1) {
                let q = at(p, x, y);
                for i in 0..3 {
                    (low[i], high[i]) = (low[i].min(q[i]), high[i].max(q[i]));
                }
            }
        }
        (0..3).all(|i| c[i] >= low[i].saturating_sub(VISIBLE) && c[i] <= high[i].saturating_add(VISIBLE))
    };
    for y in y0..y1 {
        let from = (y * pw + x0) * 4;
        // Most rows are the same from end to end.
        if a.rgba[from..from + w * 4] == b.rgba[from..from + w * 4] {
            continue;
        }
        for x in x0..x1 {
            let cell = &mut cells[(y - y0) * w + x - x0];
            if *cell == 3 {
                continue;
            }
            let (p, q) = (at(a, x, y), at(b, x, y));
            if p != q && (0..3).any(|i| p[i].abs_diff(q[i]) > VISIBLE) {
                *cell = if fits(p, b, x, y) && fits(q, a, x, y) { 1 } else { 2 };
            }
        }
    }
    Map { x: x0, y: y0, w, h, cells }
}

impl Map {
    pub fn apart(&self, k: f32) -> Apart {
        let looked = self.cells.iter().filter(|c| **c != 3).count().max(1) as f64;
        let many = |f: fn(u8) -> bool| self.cells.iter().filter(|c| f(**c)).count() as f64 / looked;
        Apart { raw: many(|c| c == 1 || c == 2), visible: many(|c| c == 2), spots: self.spots(k) }
    }

    /// Tiles in which much differs, those next to each other taken together.
    fn spots(&self, k: f32) -> Vec<(Rect, f64)> {
        let side = (16.0 * k) as usize;
        let (across, down) = (self.w.div_ceil(side), self.h.div_ceil(side));
        let mut tiles = vec![0u32; across * down];
        for (i, _) in self.cells.iter().enumerate().filter(|(_, c)| **c == 2) {
            tiles[i / self.w / side * across + i % self.w / side] += 1;
        }
        let busy = |t: u32| t as f32 > (side * side) as f32 * 0.04;
        let mut out = vec![];
        for start in 0..tiles.len() {
            if !busy(tiles[start]) {
                continue;
            }
            let (mut todo, mut sum, mut b) = (vec![start], 0, [usize::MAX, usize::MAX, 0, 0]);
            while let Some(t) = todo.pop() {
                if !busy(tiles[t]) {
                    continue;
                }
                sum += std::mem::take(&mut tiles[t]);
                let (x, y) = (t % across, t / across);
                b = [b[0].min(x), b[1].min(y), b[2].max(x + 1), b[3].max(y + 1)];
                todo.extend([(x > 0).then(|| t - 1), (x + 1 < across).then_some(t + 1), (y > 0).then(|| t - across), (y + 1 < down).then_some(t + across)].into_iter().flatten());
            }
            let of = |v: usize, from: usize, most: usize| (from + (v * side).min(most)) as f32 / k;
            let (x, y) = (of(b[0], self.x, self.w), of(b[1], self.y, self.h));
            let r = Rect { x, y, w: of(b[2], self.x, self.w) - x, h: of(b[3], self.y, self.h) - y };
            out.push((r, sum as f64, sum as f64 / (area(r) * k * k).max(1.0) as f64));
        }
        out.sort_by(|a, b| b.1.total_cmp(&a.1));
        out.into_iter().map(|(r, _, share)| (r, share)).take(6).collect()
    }

    /// The differences as a picture: dark where both are alike, red where one can see that they are not.
    fn picture(&self, a: &Picture) -> Picture {
        let rgba = self.cells.iter().enumerate().flat_map(|(i, c)| {
            let p = at(a, self.x + i % self.w, self.y + i / self.w);
            let grey = ((p[0] as u32 + p[1] as u32 + p[2] as u32) / 6) as u8;
            match c {
                2 => [255, 40, 60, 255],
                1 => [150, 120, 30, 255],
                3 => [20, 40, 90, 255],
                _ => [grey, grey, grey, 255],
            }
        });
        Picture { w: self.w as u32, h: self.h as u32, rgba: rgba.collect() }
    }
}

/// Electron's, Hayai's and the differences, side by side. `zoom` 0.5 is half as big.
pub fn sheet(a: &Picture, b: &Picture, m: &Map, zoom: f32) -> Picture {
    let crop = |p: &Picture| p.crop(m.x as u32, m.y as u32, m.w as u32, m.h as u32);
    let three = [crop(a), crop(b), m.picture(a)].map(|p| scaled(p, zoom));
    const GAP: u32 = 12;
    let (w, h) = (three[0].w, three[0].h);
    let mut out = Picture { w: w * 3 + GAP * 2, h, rgba: [255, 0, 255, 255].repeat(((w * 3 + GAP * 2) * h) as usize) };
    for (i, p) in three.iter().enumerate() {
        for y in 0..h as usize {
            let (from, to) = (y * w as usize * 4, (y * out.w as usize + i * (w + GAP) as usize) * 4);
            out.rgba[to..to + w as usize * 4].copy_from_slice(&p.rgba[from..from + w as usize * 4]);
        }
    }
    out
}

/// Whole steps only: half as big takes the average of four, twice as big repeats.
fn scaled(p: Picture, zoom: f32) -> Picture {
    if zoom == 1.0 {
        return p;
    }
    let (w, h) = (((p.w as f32 * zoom) as u32).max(1), ((p.h as f32 * zoom) as u32).max(1));
    let n = (1.0 / zoom).round().max(1.0) as u32;
    let mut rgba = Vec::with_capacity((w * h * 4) as usize);
    for y in 0..h {
        for x in 0..w {
            let (fx, fy) = ((x as f32 / zoom) as u32, (y as f32 / zoom) as u32);
            let mut sum = [0u32; 4];
            for dy in 0..n {
                for dx in 0..n {
                    let q = p.pixel((fx + dx).min(p.w - 1), (fy + dy).min(p.h - 1));
                    (0..4).for_each(|i| sum[i] += q[i] as u32);
                }
            }
            rgba.extend(sum.map(|s| (s / (n * n)) as u8));
        }
    }
    Picture { w, h, rgba }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_edges_at_desktop_scales() {
        let picture = |edge| {
            let rgba = (0..64 * 64).flat_map(|i| if i % 64 < edge { [0, 0, 0, 255] } else { [255; 4] }).collect();
            Picture { w: 64, h: 64, rgba }
        };
        for scale in [1.0_f32, 1.125, 1.25, 1.5, 2.0] {
            let x = (16.0 * scale).round() as i32;
            let r = Rect { x: 16.0, y: 4.0, w: 12.0, h: 20.0 };
            let reference = picture(x);
            assert!(matches!(edge(&reference, scale, &reference, scale, r, Side::Left), Some(Edge::Same)));
            let shifted = picture(x + 2);
            assert!(matches!(edge(&reference, scale, &shifted, scale, r, Side::Left),
                Some(Edge::Moved(dx)) if dx == 2.0 / scale));
        }
    }
}
