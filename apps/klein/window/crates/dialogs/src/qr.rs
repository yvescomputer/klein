//! QR codes: bytes at the lowest level of correction, with the same choices as `uqr`, so that a phone is shown the very same code.

/// By version, from 1: how many bytes of correction a block has, and how many blocks there are.
const CORRECTION: [u8; 40] = [7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30];
const BLOCKS: [u8; 40] = [1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25];

/// Dark modules, without the free edge around them.
#[derive(Clone, PartialEq, Debug)]
pub struct Code {
    pub size: usize,
    dark: Vec<bool>,
    /// Belongs to the patterns that are in every code, and is never masked.
    fixed: Vec<bool>,
}

/// None for more than a code can hold, which is about 2,900 bytes.
pub fn encode(s: &str) -> Option<Code> {
    let bytes = s.as_bytes();
    let version = (1..=40).find(|v| 4 + count_bits(*v) + bytes.len() * 8 <= data_bytes(*v) * 8)?;
    let room = data_bytes(version);
    let mut bits = vec![];
    let mut put = |value: usize, n: usize| bits.extend((0..n).rev().map(|i| value >> i & 1 == 1));
    put(4, 4);
    put(bytes.len(), count_bits(version));
    bytes.iter().for_each(|b| put(*b as usize, 8));
    bits.extend(std::iter::repeat_n(false, (room * 8 - bits.len()).min(4)));
    bits.resize(bits.len().next_multiple_of(8), false);
    let mut data: Vec<u8> = bits.chunks(8).map(|b| b.iter().fold(0, |n, b| n << 1 | u8::from(*b))).collect();
    let fill = room - data.len();
    data.extend([0xEC, 0x11].iter().cycle().take(fill));

    let size = version * 4 + 17;
    let mut c = Code { size, dark: vec![false; size * size], fixed: vec![false; size * size] };
    c.patterns(version);
    c.place(&corrected(&data, version));
    let mut best = (usize::MAX, 0);
    for m in 0..8 {
        c.mask(m);
        c.format(m);
        best = best.min((c.penalty(), m));
        c.mask(m);
    }
    c.mask(best.1);
    c.format(best.1);
    Some(c)
}

fn count_bits(version: usize) -> usize {
    if version < 10 { 8 } else { 16 }
}
/// Modules that are left for data and correction.
fn raw_modules(version: usize) -> usize {
    let mut n = (16 * version + 128) * version + 64;
    if version >= 2 {
        let align = version / 7 + 2;
        n -= (25 * align - 10) * align - 55;
        if version >= 7 {
            n -= 36;
        }
    }
    n
}
fn data_bytes(version: usize) -> usize {
    raw_modules(version) / 8 - CORRECTION[version - 1] as usize * BLOCKS[version - 1] as usize
}

fn times(x: u8, y: u8) -> u8 {
    (0..8).rev().fold(0, |z: u8, i| (z << 1) ^ ((z >> 7) * 0x1D) ^ ((y >> i & 1) * x))
}

/// The data in its blocks, each with its correction, one byte of each in turn.
fn corrected(data: &[u8], version: usize) -> Vec<u8> {
    let (blocks, extra, all) = (BLOCKS[version - 1] as usize, CORRECTION[version - 1] as usize, raw_modules(version) / 8);
    let (short, len) = (blocks - all % blocks, all / blocks - extra);
    let mut divisor = vec![0u8; extra];
    divisor[extra - 1] = 1;
    let mut root = 1;
    for _ in 0..extra {
        for j in 0..extra {
            divisor[j] = times(divisor[j], root) ^ divisor.get(j + 1).copied().unwrap_or(0);
        }
        root = times(root, 2);
    }
    let mut from = 0;
    let parts: Vec<(&[u8], Vec<u8>)> = (0..blocks).map(|i| {
        let part = &data[from..from + len + usize::from(i >= short)];
        from += part.len();
        let mut rest = vec![0u8; extra];
        for b in part {
            let factor = b ^ rest[0];
            rest.rotate_left(1);
            rest[extra - 1] = 0;
            rest.iter_mut().zip(&divisor).for_each(|(r, d)| *r ^= times(*d, factor));
        }
        (part, rest)
    }).collect();
    let data = (0..=len).flat_map(|i| parts.iter().filter_map(move |p| p.0.get(i)));
    data.chain((0..extra).flat_map(|i| parts.iter().map(move |p| &p.1[i]))).copied().collect()
}

impl Code {
    pub fn dark(&self, x: usize, y: usize) -> bool {
        self.dark[y * self.size + x]
    }
    fn fix(&mut self, x: usize, y: usize, dark: bool) {
        let i = y * self.size + x;
        (self.dark[i], self.fixed[i]) = (dark, true);
    }

    fn patterns(&mut self, version: usize) {
        let n = self.size;
        for i in 0..n {
            self.fix(6, i, i % 2 == 0);
            self.fix(i, 6, i % 2 == 0);
        }
        for (cx, cy) in [(3, 3), (n - 4, 3), (3, n - 4)] {
            for y in cy.saturating_sub(4)..(cy + 5).min(n) {
                for x in cx.saturating_sub(4)..(cx + 5).min(n) {
                    let away = x.abs_diff(cx).max(y.abs_diff(cy));
                    self.fix(x, y, away != 2 && away != 4);
                }
            }
        }
        if version > 1 {
            let many = version / 7 + 2;
            let step = if version == 32 { 26 } else { (version * 4 + 4).div_ceil(many * 2 - 2) * 2 };
            let at: Vec<usize> = std::iter::once(6).chain((0..many - 1).rev().map(|i| n - 7 - i * step)).collect();
            for (i, cx) in at.iter().enumerate() {
                for (j, cy) in at.iter().enumerate() {
                    if matches!((i, j), (0, 0)) || (i, j) == (0, many - 1) || (i, j) == (many - 1, 0) {
                        continue;
                    }
                    for y in cy - 2..=cy + 2 {
                        for x in cx - 2..=cx + 2 {
                            self.fix(x, y, x.abs_diff(*cx).max(y.abs_diff(*cy)) != 1);
                        }
                    }
                }
            }
        }
        self.format(0);
        if version >= 7 {
            let rest = (0..12).fold(version, |r, _| (r << 1) ^ ((r >> 11) * 0x1F25));
            let bits = version << 12 | rest;
            for i in 0..18 {
                let (a, b) = (n - 11 + i % 3, i / 3);
                self.fix(a, b, bits >> i & 1 == 1);
                self.fix(b, a, bits >> i & 1 == 1);
            }
        }
    }

    /// The level of correction and the mask, twice.
    fn format(&mut self, mask: usize) {
        let data = 1 << 3 | mask;
        let rest = (0..10).fold(data, |r, _| (r << 1) ^ ((r >> 9) * 0x537));
        let bits = (data << 10 | rest) ^ 0x5412;
        let (bit, n) = (|i: usize| bits >> i & 1 == 1, self.size);
        (0..6).for_each(|i| self.fix(8, i, bit(i)));
        self.fix(8, 7, bit(6));
        self.fix(8, 8, bit(7));
        self.fix(7, 8, bit(8));
        (9..15).for_each(|i| self.fix(14 - i, 8, bit(i)));
        (0..8).for_each(|i| self.fix(n - 1 - i, 8, bit(i)));
        (8..15).for_each(|i| self.fix(8, n - 15 + i, bit(i)));
        self.fix(8, n - 8, true);
    }

    /// Up and down in columns of two, from the right.
    fn place(&mut self, data: &[u8]) {
        let (n, mut i) = (self.size, 0);
        for right in (1..n).rev().step_by(2).map(|r| if r <= 6 { r - 1 } else { r }) {
            for v in 0..n {
                for x in [right, right - 1] {
                    let y = if (right + 1) & 2 == 0 { n - 1 - v } else { v };
                    if !self.fixed[y * n + x] && i < data.len() * 8 {
                        self.dark[y * n + x] = data[i / 8] >> (7 - i % 8) & 1 == 1;
                        i += 1;
                    }
                }
            }
        }
    }

    fn mask(&mut self, m: usize) {
        for y in 0..self.size {
            for x in 0..self.size {
                let on = match m {
                    0 => (x + y) % 2,
                    1 => y % 2,
                    2 => x % 3,
                    3 => (x + y) % 3,
                    4 => (x / 3 + y / 2) % 2,
                    5 => x * y % 2 + x * y % 3,
                    6 => (x * y % 2 + x * y % 3) % 2,
                    _ => ((x + y) % 2 + x * y % 3) % 2,
                } == 0;
                let i = y * self.size + x;
                self.dark[i] ^= on && !self.fixed[i];
            }
        }
    }

    /// How hard it is to read: long runs, squares, what looks like a corner, and too much of one colour.
    fn penalty(&self) -> usize {
        let n = self.size;
        let mut sum = 0;
        for flip in [false, true] {
            for a in 0..n {
                let (mut dark, mut run, mut before) = (false, 0, [0usize; 7]);
                let add = |run: usize, before: &mut [usize; 7]| {
                    before.rotate_right(1);
                    before[0] = run + if before[1] == 0 { n } else { 0 };
                };
                for b in 0..n {
                    let now = if flip { self.dark(a, b) } else { self.dark(b, a) };
                    if now == dark {
                        run += 1;
                        sum += match run {
                            5 => 3,
                            6.. => 1,
                            _ => 0,
                        };
                    } else {
                        add(run, &mut before);
                        if !dark {
                            sum += corners(&before) * 40;
                        }
                        (dark, run) = (now, 1);
                    }
                }
                if dark {
                    add(run, &mut before);
                    run = 0;
                }
                add(run + n, &mut before);
                sum += corners(&before) * 40;
            }
        }
        for y in 0..n - 1 {
            for x in 0..n - 1 {
                let c = self.dark(x, y);
                if c == self.dark(x + 1, y) && c == self.dark(x, y + 1) && c == self.dark(x + 1, y + 1) {
                    sum += 3;
                }
            }
        }
        let (dark, all) = (self.dark.iter().filter(|d| **d).count(), n * n);
        sum + ((dark * 20).abs_diff(all * 10).div_ceil(all)).saturating_sub(1) * 10
    }
}

fn corners(b: &[usize; 7]) -> usize {
    let n = b[1];
    let core = n > 0 && b[2] == n && b[3] == n * 3 && b[4] == n && b[5] == n;
    usize::from(core && b[0] >= n * 4 && b[6] >= n) + usize::from(core && b[6] >= n * 4 && b[0] >= n)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sum(c: &Code) -> u64 {
        c.dark.iter().fold(0xcbf2_9ce4_8422_2325, |h, d| (h ^ u64::from(*d)).wrapping_mul(0x100_0000_01b3))
    }

    /// What `uqr` makes of the same words: size, and all modules summed up.
    #[test]
    fn the_same_codes_as_in_the_web_page() {
        for (words, size, want) in include!("qr_codes.in") {
            let c = encode(&words).unwrap();
            assert_eq!((c.size, sum(&c)), (size, want), "{words}");
        }
    }

    #[test]
    fn too_much_for_a_code() {
        assert!(encode(&"a".repeat(2953)).is_some());
        assert!(encode(&"a".repeat(2954)).is_none());
    }
}
