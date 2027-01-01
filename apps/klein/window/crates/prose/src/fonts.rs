//! Copies of Klein's fonts for runs inside a line.
//!
//! Hayai gives a run a line box in proportion to its size and centres it by the font's ascent and descent. In Chromium each
//! run has the whole line height of the block, and boxes of several sizes may reach past each other: a line of prose with
//! inline code in it is half a point higher. A copy of the font whose letters stand elsewhere in their box brings the two
//! together. The copies also draw underlines and strokes where Chromium has them. Only what the files say about lines and
//! their name is changed, in memory.

use hayai::{Font, load_font};
use klein_look::Face;
use std::{collections::HashMap, sync::Mutex};

static SANS: [&[u8]; 2] = [include_bytes!("../../../../font/files/Outremer.ttf"), include_bytes!("../../../../font/files/Outremer-Italic.ttf")];
static MONO: [&[u8]; 2] = [include_bytes!("../../../../font/files/OutremerMono.ttf"), include_bytes!("../../../../font/files/OutremerMono-Italic.ttf")];

/// Of the size, for all four files.
const ASCENT: f32 = 1.0;
const DESCENT: f32 = 0.3;

/// Where the line under the letters is, in thousandths of the size: its upper edge below their foot, and how thick it is.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub(crate) struct Under(pub i16, pub i16);
impl Under {
    /// `text-decoration` without anything more, for letters of so many pixels.
    pub fn auto(px: f32) -> Under {
        Under(71, ((px * 0.1).floor().max(1.0) / px * 1000.0).round() as i16)
    }
    /// A distance and thickness in logical pixels.
    pub fn fixed(distance: f32, thickness: f32, size: f32) -> Under {
        let part = |v: f32| (v / size * 1000.0).round() as i16;
        Under(part(distance), part(thickness))
    }
}

/// How far the letters reach up and down, as Chromium counts it: whole pixels of the screen.
pub(crate) fn extent(size: f32, scale: f32) -> (f32, f32) {
    let px = size * scale;
    let (mut above, mut below) = ((ASCENT * px).round(), (DESCENT * px).round());
    if cfg!(target_os = "linux") && scale > 1.0 && below < DESCENT * px - 1e-3 {
        above -= 1.0;
        below += 1.0;
    }
    (above, below)
}

/// How far a run reaches up and down from the letters' foot in a block with lines of `line`, in pixels of the screen.
pub(crate) fn reach(size: f32, line: f32, scale: f32) -> (f32, f32) {
    let (above, below) = extent(size, scale);
    let line = (line * scale * 64.0).floor() / 64.0;
    let top = ((line - above - below) / 2.0).floor() + above;
    (top, line - top)
}

/// The font whose run of this size reaches `above` pixels up, when Hayai gives it a line box of `whole` pixels.
pub(crate) fn font(face: Face, px: f32, whole: f32, above: f32, under: Under) -> Font {
    let low = ((above - whole / 2.0) / px * 1000.0).round().clamp(-3000.0, 3000.0) as i16;
    type Key = (Face, i16, Under);
    static LOADED: Mutex<Option<HashMap<Key, Font>>> = Mutex::new(None);
    let mut loaded = LOADED.lock().unwrap();
    let all = loaded.get_or_insert_default();
    let number = all.len();
    *all.entry((face, low, under)).or_insert_with(|| {
        let files = match face {
            Face::Sans => SANS,
            Face::Mono => MONO,
        };
        files.map(|file| load_font(copy(file, low, under, number)))[0].expect("Klein's own font can be read")
    })
}

fn two(b: &[u8], at: usize) -> usize {
    u16::from_be_bytes([b[at], b[at + 1]]) as usize
}
fn table(b: &[u8], tag: &[u8; 4]) -> usize {
    let entry = (0..two(b, 4)).map(|i| 12 + i * 16).find(|e| b[*e..].starts_with(tag)).expect("the font has all tables");
    two(b, entry + 8) << 16 | two(b, entry + 10)
}

fn copy(file: &[u8], low: i16, under: Under, number: usize) -> Vec<u8> {
    let mut b = file.to_vec();
    // All files have 1000 units to the size.
    let half = (ASCENT + DESCENT) * 500.0;
    stand(&mut b, half + f32::from(low), f32::from(low) - half);
    let mut put = |at: usize, v: f32| b[at..at + 2].copy_from_slice(&(v.round() as i16).to_be_bytes());
    put(table(file, b"post") + 8, -f32::from(under.0));
    put(table(file, b"post") + 10, f32::from(under.1));
    // Chromium strikes text out a third of its ascent above the foot, with a tenth of the size.
    put(table(file, b"OS/2") + 26, 100.0);
    put(table(file, b"OS/2") + 28, ASCENT * 1000.0 / 3.0 + 50.0);
    rename(&mut b, &format!("Prose{number:03}"));
    b
}
/// Sets how far a font reaches up and down.
fn stand(b: &mut [u8], above: f32, below: f32) {
    for at in [table(b, b"hhea") + 4, table(b, b"OS/2") + 68] {
        b[at..at + 2].copy_from_slice(&(above.round() as i16).to_be_bytes());
        b[at + 2..at + 4].copy_from_slice(&(below.round() as i16).to_be_bytes());
    }
}
/// Fonts are told apart by their family: each copy becomes one of its own.
fn rename(b: &mut [u8], name: &str) {
    let names = table(b, b"name");
    let strings = names + two(b, names + 4);
    for record in (0..two(b, names + 2)).map(|i| names + 6 + i * 12).filter(|r| two(b, r + 6) == 1).collect::<Vec<_>>() {
        let at = strings + two(b, record + 10);
        for (i, letter) in name.bytes().enumerate() {
            b[at + i * 2 + 1] = letter;
        }
    }
}

/// A font of KaTeX whose letters stand on the lower edge of a line as high as they are large.
pub(crate) fn formula(file: &[u8], number: usize) -> Font {
    let mut b = file.to_vec();
    stand(&mut b, 1000.0, 0.0);
    rename(&mut b, &format!("Tex{number:03}"));
    load_font(b).expect("the fonts of KaTeX can be read")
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
    fn code_reaches_half_a_point_further_down_than_prose() {
        assert_eq!((reach(14.0, 23.0, 2.0), reach(12.32, 23.0, 2.0)), ((32.0, 14.0), (31.0, 15.0)));
    }
}
