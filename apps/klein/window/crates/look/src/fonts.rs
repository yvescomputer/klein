//! Outremer and Outremer Mono, and where their lines stand.
//!
//! Chromium rounds a font's ascent and descent to whole pixels of the screen and puts half of what the line has left,
//! rounded down, above them. Hayai centres the exact lengths and rounds the result, which is often a pixel lower, unless a
//! font has a rule of its own.

use hayai::{Font, FontLine, load_font};
use std::sync::LazyLock;

/// Klein's typefaces. Each has an italic.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug, Default)]
pub enum Face {
    #[default]
    Sans,
    Mono,
}

static SANS: [&[u8]; 2] = [include_bytes!("../../../../font/files/Outremer.ttf"), include_bytes!("../../../../font/files/Outremer-Italic.ttf")];
static MONO: [&[u8]; 2] = [include_bytes!("../../../../font/files/OutremerMono.ttf"), include_bytes!("../../../../font/files/OutremerMono-Italic.ttf")];

impl Face {
    /// Upright and italic, for who changes them or draws their letters without Hayai.
    pub fn files(self) -> [&'static [u8]; 2] {
        match self {
            Face::Sans => SANS,
            Face::Mono => MONO,
        }
    }
    /// As it is, with Hayai's own place in the line.
    pub fn font(self) -> Font {
        static LOADED: LazyLock<[Font; 2]> = LazyLock::new(|| [SANS, MONO].map(|files| files.map(load_font)[0].expect("Klein's own font can be read")));
        LOADED[self as usize]
    }
}

/// Of the size, for all four files.
const ASCENT: f32 = 1.0;
const DESCENT: f32 = 0.3;

/// How far the letters reach up and down from their foot at so many pixels, as Chromium counts it: whole pixels of the screen.
pub fn extent(px: f32, scale: f32) -> (f32, f32) {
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
    let (above, below) = extent(size * scale, scale);
    ((sixty_fourths(line * scale) - above - below) / 2.0).floor() + above
}
/// Chromium's lengths are 64ths of a pixel.
pub fn sixty_fourths(px: f32) -> f32 {
    (px * 64.0).floor() / 64.0
}

/// Chromium's place in a line of this many pixels.
fn level(l: FontLine) -> FontLine {
    let (ascent, descent) = extent(l.size, l.scale);
    FontLine { ascent, descent, baseline: ((l.height - ascent - descent) / 2.0).floor() + ascent, ..l }
}
/// The same where the line is a little less high in Chromium: Hayai rounded it up to whole pixels.
fn level_in_less(l: FontLine) -> FontLine {
    let less = level(FontLine { height: l.height - 0.5, ..l });
    FontLine { height: l.height, ..less }
}

/// The font for a text of this size in lines of this height, on a screen with `scale` pixels per logical one.
pub(crate) fn font_for(face: Face, size: f32, line: f32, scale: f32) -> Font {
    static PLACED: LazyLock<[[Font; 2]; 2]> = LazyLock::new(|| [Face::Sans, Face::Mono].map(|f| [f.font().placed(level), f.font().placed(level_in_less)]));
    // In Hayai's order: the line height goes there as a multiple of the size.
    let whole = (size * (line / size) * scale).round();
    PLACED[face as usize][usize::from(whole > sixty_fourths(line * scale) + 1e-3)]
}

#[cfg(test)]
mod tests {
    use super::*;
    use hayai::{TextStyle, testing::TestApp, with_text};

    #[test]
    fn the_files_are_as_this_counts_on() {
        let two = |b: &[u8], at: usize| i16::from_be_bytes([b[at], b[at + 1]]);
        let table = |b: &[u8], tag: &[u8]| {
            let entry = (0..two(b, 4) as usize).map(|i| 12 + i * 16).find(|e| b[*e..].starts_with(tag)).unwrap();
            u32::from_be_bytes(b[entry + 8..entry + 12].try_into().unwrap()) as usize
        };
        for f in SANS.into_iter().chain(MONO) {
            let at = table(f, b"hhea") + 4;
            assert_eq!((two(f, at), two(f, at + 2), two(f, table(f, b"head") + 18)), (1000, -300, 1000));
        }
    }

    #[test]
    fn every_line_stands_where_chromium_has_it() {
        let _app = TestApp::new(100.0, 100.0, hayai::col);
        for scale in [1.0, 1.25, 1.5, 1.75, 2.0, 2.25, 2.5, 3.0] {
            for size in (36..=128).map(|s| s as f32 / 4.0).chain([11.88, 12.32, 11.76]) {
                for line in [14.0, 16.0, 17.55, 18.0, 18.125, 20.0, 21.0, 22.0, 23.0, 24.0, 32.0, 36.0] {
                    let style = TextStyle { font: font_for(Face::Sans, size, line, scale), size, line_height: line / size, ..Default::default() };
                    let got = with_text(|t| t.rich_paragraph("Hxg", &style, &[], scale, f32::INFINITY).line_baseline(0));
                    assert_eq!(got, baseline(size, line, scale), "{size}/{line} at {scale}");
                }
            }
        }
    }
}
