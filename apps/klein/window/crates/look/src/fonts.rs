//! Outremer and Outremer Mono, and where their lines stand.
//!
//! Chromium rounds a font's ascent and descent to whole pixels of the screen and puts half of what the line has left,
//! rounded down, above them. Hayai centres the exact lengths and rounds the result, which is often a pixel lower. What a text looks up is the font's own ascent less its descent, so the same font is loaded with that difference
//! changed a little, and every size and line takes the one that brings it to Chromium's place. Only the copies in memory
//! differ, and only in those two numbers and their name.

use hayai::{Font, load_font};
use std::{collections::HashMap, sync::Mutex};

/// Klein's typefaces. Each has an italic.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug, Default)]
pub enum Face {
    #[default]
    Sans,
    Mono,
}

static SANS: [&[u8]; 2] = [include_bytes!("../../../../font/files/Outremer.ttf"), include_bytes!("../../../../font/files/Outremer-Italic.ttf")];
static MONO: [&[u8]; 2] = [include_bytes!("../../../../font/files/OutremerMono.ttf"), include_bytes!("../../../../font/files/OutremerMono-Italic.ttf")];

/// Outremer Mono as a file, for who draws its letters without Hayai.
pub fn mono_file() -> &'static [u8] {
    MONO[0]
}

/// Of the size, for all four files.
const ASCENT: f32 = 1.0;
const DESCENT: f32 = 0.3;
/// Half of ascent less descent, in thousandths of the size: how far below the middle of its line a text stands.
const OWN: i32 = 350;

/// How far the letters reach up and down, as Chromium counts it: whole pixels of the screen.
fn reach(px: f32, scale: f32) -> (f32, f32) {
    let (mut above, mut below) = ((ASCENT * px).round(), (DESCENT * px).round());
    // On Linux it gives a descent it would round down another pixel, and takes that from the ascent, where letters stand
    // between pixels from left to right: which is on all screens with more than one pixel per point.
    if cfg!(target_os = "linux") && scale > 1.0 && below < DESCENT * px - 1e-3 {
        above -= 1.0;
        below += 1.0;
    }
    (above, below)
}

/// Where Chromium puts the letters' foot, in pixels of the screen from the top of a line.
pub(crate) fn baseline(size: f32, line: f32, scale: f32) -> f32 {
    let (above, below) = reach(size * scale, scale);
    // Its lengths are 64ths of a pixel.
    let line = (line * scale * 64.0).floor() / 64.0;
    ((line - above - below) / 2.0).floor() + above
}

/// Where Hayai puts it with a font whose letters stand `low` thousandths below the middle.
fn placed(size: f32, line: f32, scale: f32, low: i32) -> f32 {
    // In its order: the line height goes there as a multiple of the size.
    let whole = (size * (line / size) * scale).round();
    (whole / 2.0 + low as f32 / 1000.0 * size * scale).round()
}

/// Which copy of the font has its feet where Chromium has them.
fn lowness(size: f32, line: f32, scale: f32) -> i32 {
    let want = baseline(size, line, scale);
    let fits = |low: &i32| placed(size, line, scale, *low) == want;
    // As few copies as possible: the font's own, then coarse steps away from it, then finer ones.
    let around = |step: i32| (0..40).flat_map(move |i| [OWN - i * step, OWN + i * step]);
    around(10).chain(around(5)).chain(around(1)).find(fits).unwrap_or(OWN)
}

/// The font for a text of this size in lines of this height, on a screen with `scale` pixels per logical one.
pub(crate) fn font_for(face: Face, size: f32, line: f32, scale: f32) -> Font {
    copy(face, lowness(size, line, scale))
}

fn copy(face: Face, low: i32) -> Font {
    static LOADED: Mutex<Option<HashMap<(Face, i32), Font>>> = Mutex::new(None);
    let mut loaded = LOADED.lock().unwrap();
    *loaded.get_or_insert_default().entry((face, low)).or_insert_with(|| {
        let files = match face {
            Face::Sans => SANS,
            Face::Mono => MONO,
        };
        let fonts = files.map(|f| if low == OWN { load_font(f) } else { load_font(lowered(f, low)) });
        fonts[0].expect("Klein's own font can be read")
    })
}

fn two(b: &[u8], at: usize) -> usize {
    u16::from_be_bytes([b[at], b[at + 1]]) as usize
}
fn table(b: &[u8], tag: &[u8; 4]) -> usize {
    let entry = (0..two(b, 4)).map(|i| 12 + i * 16).find(|e| b[*e..].starts_with(tag)).expect("the font has all tables");
    two(b, entry + 8) << 16 | two(b, entry + 10)
}

/// The font with other lengths above and below the line, and a family name of its own.
fn lowered(file: &[u8], low: i32) -> Vec<u8> {
    let mut b = file.to_vec();
    let (sum, em) = ((ASCENT + DESCENT) * 1000.0, two(file, table(file, b"head") + 18) as f32);
    let unit = |thousandths: f32| (thousandths / 1000.0 * em).round() as i16;
    let (above, below) = (unit(sum / 2.0 + low as f32), unit(low as f32 - sum / 2.0));
    for at in [table(file, b"hhea") + 4, table(file, b"OS/2") + 68] {
        b[at..at + 2].copy_from_slice(&above.to_be_bytes());
        b[at + 2..at + 4].copy_from_slice(&below.to_be_bytes());
    }
    // Fonts are told apart by their family, so the last three letters of "Outremer" become the number.
    let names = table(file, b"name");
    let strings = names + two(file, names + 4);
    for record in (0..two(file, names + 2)).map(|i| names + 6 + i * 12).filter(|r| two(file, r + 6) == 1) {
        let at = strings + two(file, record + 10) + 5 * 2;
        for (i, digit) in format!("{low:03}").bytes().enumerate() {
            b[at + i * 2 + 1] = digit;
        }
    }
    b
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_files_are_as_this_counts_on() {
        for f in SANS.into_iter().chain(MONO) {
            let at = table(f, b"hhea") + 4;
            assert_eq!((two(f, at), two(f, at + 2) as u16 as i16, two(f, table(f, b"head") + 18)), (1000, -300, 1000));
        }
    }

    #[test]
    fn every_line_can_be_brought_to_chromiums_place() {
        let mut copies = std::collections::BTreeSet::new();
        for scale in [1.0, 1.25, 1.5, 1.75, 2.0, 2.25, 2.5, 3.0] {
            for size in (36..=128).map(|s| s as f32 / 4.0).chain([11.88, 12.32, 11.76]) {
                for line in [14.0, 16.0, 17.55, 18.0, 18.125, 20.0, 21.0, 22.0, 23.0, 24.0, 32.0, 36.0] {
                    let low = lowness(size, line, scale);
                    copies.insert(low);
                    assert_eq!(placed(size, line, scale, low), baseline(size, line, scale), "{size}/{line} at {scale}");
                }
            }
        }
        assert!(copies.len() < 30, "{copies:?}");
    }
}
