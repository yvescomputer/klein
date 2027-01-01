//! What the pigment is made of before anything moves: grit, and the agents' marks turned from artwork into relief, where a
//! signed distance gives the pigment its slope and the artwork its colour (`noise` in `bed.js`, `logos.js`, `marks.js`).

use zeno::{Fill, Mask};

/// The grit tiles seamlessly.
pub const GRIT: usize = 512;
pub const SIZE: usize = 256;
/// Share of the slot the artwork fills.
const GLYPH: f64 = 0.76;
const FAR: f64 = 1e20;

/// Red is soft undulation, green crumbs, blue fine slopes, and alpha white noise.
pub fn grit() -> Vec<u8> {
    let n = GRIT;
    let mut seed = 1960u64;
    let mut random = move || {
        seed = (seed * 1_664_525 + 1_013_904_223) & 0xFFFF_FFFF;
        seed as f64 / 4_294_967_296.0
    };
    let mut soft = vec![0f32; n * n];
    let mut total = 0.0;
    for (cells, amp) in [(4, 1.0), (8, 0.55), (16, 0.3), (32, 0.17), (64, 0.09)] {
        let g: Vec<f32> = (0..cells * cells).map(|_| random() as f32).collect();
        let g = |at: usize| f64::from(g[at]);
        let s = cells as f64 / n as f64;
        total += amp;
        for y in 0..n {
            let gy = y as f64 * s;
            let y0 = gy as usize;
            let fy = gy - y0 as f64;
            let wy = fy * fy * (3.0 - 2.0 * fy);
            let (r0, r1) = (y0 * cells, ((y0 + 1) % cells) * cells);
            for x in 0..n {
                let gx = x as f64 * s;
                let x0 = gx as usize;
                let fx = gx - x0 as f64;
                let wx = fx * fx * (3.0 - 2.0 * fx);
                let x1 = (x0 + 1) % cells;
                let a = g(r0 + x0) + (g(r0 + x1) - g(r0 + x0)) * wx;
                let b = g(r1 + x0) + (g(r1 + x1) - g(r1 + x0)) * wx;
                let to = &mut soft[y * n + x];
                *to = (f64::from(*to) + amp * (a + (b - a) * wy)) as f32;
            }
        }
    }
    let mut crumbs = vec![0f32; n * n];
    for _ in 0..5200 {
        let (cx, cy) = (random() * n as f64, random() * n as f64);
        let r = 1.3 + 6.5 * random().powi(5);
        let squash = 0.75 + random() * 0.5;
        let e = (r * 1.4).ceil() as i32;
        for y in -e..=e {
            for x in -e..=e {
                let (px, py) = ((cx + f64::from(x)).floor(), (cy + f64::from(y)).floor());
                let q = (((px + 0.5 - cx) * squash).powi(2) + ((py + 0.5 - cy) / squash).powi(2)) / (r * r);
                if q >= 1.0 {
                    continue;
                }
                let wrap = |v: f64| (v as i32).rem_euclid(n as i32) as usize;
                let to = &mut crumbs[wrap(py) * n + wrap(px)];
                *to = to.max(((1.0 - q).sqrt() * (0.25 + r / 6.0).min(1.0)) as f32);
            }
        }
    }
    let white: Vec<f32> = (0..n * n).map(|_| random() as f32).collect();
    let white = |at: usize| f64::from(white[at]);
    let mut out = vec![0u8; n * n * 4];
    for y in 0..n {
        for x in 0..n {
            let (i, r, d, u) = (y * n + x, y * n, ((y + 1) % n) * n, ((y + n - 1) % n) * n);
            let (xr, xl) = ((x + 1) % n, (x + n - 1) % n);
            let fine = white(i) * 4.0
                + (white(r + xr) + white(r + xl) + white(d + x) + white(u + x)) * 2.0
                + white(d + xr) + white(d + xl) + white(u + xr) + white(u + xl);
            let all = [((f64::from(soft[i]) / total - 0.5) * 1.7 + 0.5).clamp(0.0, 1.0), f64::from(crumbs[i]), fine / 16.0, white(i)];
            for (to, v) in out[i * 4..].iter_mut().zip(all) {
                *to = (v * 255.0) as u8;
            }
        }
    }
    out
}

/// Halves a picture that wraps, as `generateMipmap`.
pub fn halved(from: &[u8], n: usize) -> Vec<u8> {
    let mut out = Vec::with_capacity(from.len() / 4);
    for y in 0..n / 2 {
        for x in 0..n / 2 {
            for c in 0..4 {
                let at = |x: usize, y: usize| u32::from(from[(y * n + x) * 4 + c]);
                let (x, y) = (x * 2, y * 2);
                out.push(((at(x, y) + at(x + 1, y) + at(x, y + 1) + at(x + 1, y + 1) + 2) / 4) as u8);
            }
        }
    }
    out
}

/// A mark on a grid of 24.
struct Mark {
    fill: u32,
    path: &'static str,
}
/// Claude, Codex, OpenCode, Cursor, Pi and Antigravity. Each belongs to its owner; the artwork is LobeHub's (MIT), with
/// every flag of an arc written apart, as zeno needs it.
pub const MARKS: usize = 6;
const CODEX: usize = 1;
const ANTIGRAVITY: usize = 5;
const ALL: [Mark; MARKS] = [
    Mark { fill: 0xd97757, path: "M20.998 10.949H24v3.102h-3v3.028h-1.487V20H18v-2.921h-1.487V20H15v-2.921H9V20H7.488v-2.921H6V20H4.487v-2.921H3V14.05H0V10.95h3V5h17.998v5.949zM6 10.949h1.488V8.102H6v2.847zm10.51 0H18V8.102h-1.49v2.847z" },
    Mark { fill: 0xb1a7ff, path: "M8.086 .457a6.105 6.105 0 0 1 3.046 -.415c1.333 .153 2.521 .72 3.564 1.7a.117 .117 0 0 0 .107 .029c1.408 -.346 2.762 -.224 4.061 .366l.063 .03l.154 .076c1.357 .703 2.33 1.77 2.918 3.198c.278 .679 .418 1.388 .421 2.126a5.655 5.655 0 0 1 -.18 1.631a.167 .167 0 0 0 .04 .155a5.982 5.982 0 0 1 1.578 2.891c.385 1.901 -.01 3.615 -1.183 5.14l-.182 .22a6.063 6.063 0 0 1 -2.934 1.851a.162 .162 0 0 0 -.108 .102c-.255 .736 -.511 1.364 -.987 1.992c-1.199 1.582 -2.962 2.462 -4.948 2.451c-1.583 -.008 -2.986 -.587 -4.21 -1.736a.145 .145 0 0 0 -.14 -.032c-.518 .167 -1.04 .191 -1.604 .185a5.924 5.924 0 0 1 -2.595 -.622a6.058 6.058 0 0 1 -2.146 -1.781c-.203 -.269 -.404 -.522 -.551 -.821a7.74 7.74 0 0 1 -.495 -1.283a6.11 6.11 0 0 1 -.017 -3.064a.166 .166 0 0 0 .008 -.074a.115 .115 0 0 0 -.037 -.064a5.958 5.958 0 0 1 -1.38 -2.202a5.196 5.196 0 0 1 -.333 -1.589a6.915 6.915 0 0 1 .188 -2.132c.45 -1.484 1.309 -2.648 2.577 -3.493c.282 -.188 .55 -.334 .802 -.438c.286 -.12 .573 -.22 .861 -.304a.129 .129 0 0 0 .087 -.087A6.016 6.016 0 0 1 5.635 2.31C6.315 1.464 7.132 .846 8.086 .457zm-.804 7.85a.848 .848 0 0 0 -1.473 .842l1.694 2.965l-1.688 2.848a.849 .849 0 0 0 1.46 .864l1.94 -3.272a.849 .849 0 0 0 .007 -.854l-1.94 -3.393zm5.446 6.24a.849 .849 0 0 0 0 1.695h4.848a.849 .849 0 0 0 0 -1.696h-4.848z" },
    Mark { fill: 0xe8e6e3, path: "M16 6H8v12h8V6zm4 16H4V2h16v20z" },
    Mark { fill: 0x0d0c0a, path: "M22.106 5.68L12.5 .135a.998 .998 0 0 0 -.998 0L1.893 5.68a.84 .84 0 0 0 -.419 .726v11.186c0 .3 .16 .577 .42 .727l9.607 5.547a.999 .999 0 0 0 .998 0l9.608 -5.547a.84 .84 0 0 0 .42 -.727V6.407a.84 .84 0 0 0 -.42 -.726zm-.603 1.176L12.228 22.92c-.063 .108 -.228 .064 -.228 -.061V12.34a.59 .59 0 0 0 -.295 -.51l-9.11 -5.26c-.107 -.062 -.063 -.228 .062 -.228h18.55c.264 0 .428 .286 .296 .514z" },
    Mark { fill: 0xffffff, path: "M1 1h16.5v11H12v5.5H6.5V23H1V1zm5.5 5.5V12H12V6.5H6.5zM17.5 12H23v11h-5.5V12z" },
    Mark { fill: 0x3186ff, path: "M21.751 22.607c1.34 1.005 3.35 .335 1.508 -1.508C17.73 15.74 18.904 1 12.037 1C5.17 1 6.342 15.74 .815 21.1c-2.01 2.009 .167 2.511 1.507 1.506c5.192 -3.517 4.857 -9.714 9.715 -9.714c4.857 0 4.522 6.197 9.714 9.715z" },
];
/// Where Antigravity's colours are: x, y, how far they reach.
const SPOTS: [(f64, f64, f64, u32); 8] = [
    (1.0, 10.0, 12.0, 0x00b95c), (6.0, 1.0, 9.0, 0xffe432), (12.0, 0.0, 7.0, 0xffb13d), (19.0, 5.0, 9.0, 0xfc413d),
    (21.0, 13.0, 6.0, 0xb06cd0), (12.0, 17.0, 9.0, 0x3186ff), (3.0, 21.0, 8.0, 0x3186ff), (22.0, 22.0, 8.0, 0x3186ff),
];

fn parts(c: u32) -> [f64; 3] {
    [16, 8, 0].map(|by| f64::from(c >> by & 255))
}

/// A mark's distance to its edge as a share of half the slot, positive inside, and the colours of the slot.
pub fn pressed(which: usize) -> (Vec<half::f16>, Vec<u8>) {
    let mark = &ALL[which];
    let scale = SIZE as f64 * GLYPH / 24.0;
    let start = SIZE as f64 * (1.0 - GLYPH) / 2.0;
    let place = zeno::Transform::new(scale as f32, 0.0, 0.0, scale as f32, start as f32, start as f32);
    let mut alpha = vec![0; SIZE * SIZE];
    Mask::new(mark.path).style(Fill::EvenOdd).transform(Some(place)).size(SIZE as u32, SIZE as u32).render_into(&mut alpha, None);

    let fill = parts(mark.fill);
    let mut tint = Vec::with_capacity(SIZE * SIZE * 4);
    for y in 0..SIZE {
        for x in 0..SIZE {
            let on_grid = |v: usize| (v as f64 + 0.5 - start) / scale;
            let (x, y) = (on_grid(x), on_grid(y));
            let mut c = fill;
            if which == CODEX {
                let [a, b, d] = [0xc3bbff, 0xa79cff, 0x7a9dff].map(parts);
                let k = ((y - 2.0) / 22.0).clamp(0.0, 1.0) * 2.0;
                let (from, to, k) = if k < 1.0 { (a, b, k) } else { (b, d, k - 1.0) };
                c = [0, 1, 2].map(|i| from[i] + (to[i] - from[i]) * k);
            }
            if which == ANTIGRAVITY {
                for (sx, sy, reach, colour) in SPOTS {
                    let k = (x - sx).hypot(y - sy) / reach;
                    let over = if k < 0.45 { 1.0 - k / 0.45 * 0.2 } else { 0.8 * (1.0 - (k - 0.45) / 0.55).max(0.0) };
                    let colour = parts(colour);
                    c = [0, 1, 2].map(|i| (c[i] + (colour[i] - c[i]) * over).round());
                }
            }
            tint.extend(c.map(|v| v.round() as u8));
            tint.push(255);
        }
    }
    (distances(&alpha), tint)
}

fn distances(alpha: &[u8]) -> Vec<half::f16> {
    let edge = |outside: bool| {
        let mut grid: Vec<f64> = alpha
            .iter()
            .map(|a| {
                let a = if outside { f64::from(*a) / 255.0 } else { 1.0 - f64::from(*a) / 255.0 };
                if a >= 1.0 { 0.0 } else if a <= 0.0 { FAR } else { (0.5 - a).max(0.0).powi(2) }
            })
            .collect();
        transform(&mut grid);
        grid
    };
    let (out, inside) = (edge(true), edge(false));
    out.iter().zip(inside).map(|(out, inside)| half::f16::from_f64((inside.sqrt() - out.sqrt()) / (SIZE as f64 / 2.0))).collect()
}

/// The squared distance to the nearest place, of every cell (Felzenszwalb and Huttenlocher).
fn transform(grid: &mut [f64]) {
    let n = SIZE;
    let line = |f: &[f64]| {
        let (mut v, mut z, mut d) = (vec![0usize; n], vec![0f64; n + 1], vec![0f64; n]);
        (z[0], z[1]) = (-FAR, FAR);
        let mut k = 0;
        for q in 1..n {
            loop {
                let r = v[k];
                let s = (f[q] - f[r] + (q * q) as f64 - (r * r) as f64) / (q - r) as f64 / 2.0;
                // The first one has nothing before it to fall back on.
                if s <= z[k] && k > 0 {
                    k -= 1;
                    continue;
                }
                let next = if s <= z[k] { 0 } else { k + 1 };
                (v[next], z[next], z[next + 1]) = (q, s, FAR);
                k = next;
                break;
            }
        }
        k = 0;
        for (q, d) in d.iter_mut().enumerate() {
            while z[k + 1] < q as f64 {
                k += 1;
            }
            let by = q as f64 - v[k] as f64;
            *d = f[v[k]] + by * by;
        }
        d
    };
    for x in 0..n {
        let f: Vec<f64> = (0..n).map(|y| grid[y * n + x]).collect();
        for (y, d) in line(&f).into_iter().enumerate() {
            grid[y * n + x] = d;
        }
    }
    for y in 0..n {
        let d = line(&grid[y * n..][..n]);
        grid[y * n..][..n].copy_from_slice(&d);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_mark_is_a_slope_up_to_its_middle() {
        // OpenCode's frame: 16 wide and 20 high with a hole in it.
        let (sdf, tint) = pressed(2);
        let at = |x: f64, y: f64| {
            let to = |v: f64| (SIZE as f64 * ((1.0 - GLYPH) / 2.0 + v * GLYPH / 24.0)) as usize;
            sdf[to(y) * SIZE + to(x)].to_f64()
        };
        assert!(at(12.0, 12.0) < -0.1 && at(0.5, 12.0) < -0.1);
        assert!(at(6.0, 12.0) > 0.08 && at(6.0, 12.0) < 0.14, "{}", at(6.0, 12.0));
        assert_eq!(tint[..4], [0xe8, 0xe6, 0xe3, 255]);
        // Every mark fills a good part of its slot.
        for which in 0..MARKS {
            let inside = pressed(which).0.iter().filter(|v| v.to_f32() > 0.0).count() as f32 / (SIZE * SIZE) as f32;
            assert!((0.1..0.5).contains(&inside), "{which}: {inside}");
        }
    }

    #[test]
    fn grit_is_the_same_every_time() {
        let all = grit();
        assert_eq!(all.len(), GRIT * GRIT * 4);
        let mean = |c: usize| all.iter().skip(c).step_by(4).map(|v| f64::from(*v)).sum::<f64>() / (GRIT * GRIT) as f64;
        assert!((mean(3) - 127.0).abs() < 1.0 && (mean(2) - 127.0).abs() < 1.0);
        assert_eq!(halved(&all, GRIT).len(), all.len() / 4);
    }
}
