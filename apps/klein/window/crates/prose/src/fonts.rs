//! Klein's fonts for runs inside a line.
//!
//! Hayai gives a run a line box in proportion to its size. In Chromium each run has the whole line height of the block, and
//! boxes of several sizes may reach past each other: a line of prose with inline code in it is half a point higher. A rule
//! that puts the letters elsewhere in their box brings the two together.
//!
//! Hayai draws the lines under and through letters where the font says and has no other way to set them, so underlined and
//! struck out text takes copies of the files with those four numbers changed, in memory. Chromium does not ask the font.

use hayai::{Font, FontLine, load_font};
use klein_look::{Face, extent, sixty_fourths};
use std::{collections::HashMap, sync::Mutex};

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

/// How far a run reaches up and down from the letters' foot in a block with lines of `line`, in pixels of the screen.
pub(crate) fn reach(size: f32, line: f32, scale: f32) -> (f32, f32) {
    let (above, below) = extent(size * scale, scale);
    let line = sixty_fourths(line * scale);
    let top = ((line - above - below) / 2.0).floor() + above;
    (top, line - top)
}

/// The letters' foot so many pixels under the middle of their box.
fn stands<const LOW: i32>(l: FontLine) -> FontLine {
    let (ascent, descent) = extent(l.size, l.scale);
    FontLine { ascent, descent, baseline: (l.height / 2.0).floor() + LOW as f32, ..l }
}
/// A rule cannot carry a number, so there is one for each there can be: letters stand a third of their size under the
/// middle, and raised or lowered ones a third more or less.
macro_rules! rules {
    ($($a:literal)*) => { [$(rules!(@ $a 0 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15)),*] };
    (@ $a:literal $($b:literal)*) => { [$(stands::<{ $a * 16 + $b + LOWEST }>),*] };
}
const LOWEST: i32 = -64;
static RULES: [[fn(FontLine) -> FontLine; 16]; 12] = rules!(0 1 2 3 4 5 6 7 8 9 10 11);

/// The font whose run reaches `above` pixels up, when Hayai gives it a line box of `whole` pixels. `under`: for text with a
/// line under or through it.
pub(crate) fn font(face: Face, whole: f32, above: f32, under: Option<Under>) -> Font {
    let low = ((above.round() - (whole / 2.0).floor()) as i32 - LOWEST).clamp(0, RULES.len() as i32 * 16 - 1) as usize;
    type Key = (Face, Option<Under>);
    static LOADED: Mutex<Option<HashMap<Key, Font>>> = Mutex::new(None);
    let mut loaded = LOADED.lock().unwrap();
    let all = loaded.get_or_insert_default();
    let number = all.len();
    let own = *all.entry((face, under)).or_insert_with(|| match under {
        Some(under) => face.files().map(|file| load_font(lined(file, under, number)))[0].expect("Klein's own font can be read"),
        None => face.font(),
    });
    own.placed(RULES[low / 16][low % 16])
}

fn two(b: &[u8], at: usize) -> usize {
    u16::from_be_bytes([b[at], b[at + 1]]) as usize
}
fn table(b: &[u8], tag: &[u8; 4]) -> usize {
    let entry = (0..two(b, 4)).map(|i| 12 + i * 16).find(|e| b[*e..].starts_with(tag)).expect("the font has all tables");
    two(b, entry + 8) << 16 | two(b, entry + 10)
}

fn lined(file: &[u8], under: Under, number: usize) -> Vec<u8> {
    let mut b = file.to_vec();
    // All files have 1000 units to the size.
    let mut put = |at: usize, v: f32| b[at..at + 2].copy_from_slice(&(v.round() as i16).to_be_bytes());
    put(table(file, b"post") + 8, -f32::from(under.0));
    put(table(file, b"post") + 10, f32::from(under.1));
    // Chromium strikes text out a third of its ascent above the foot, with a tenth of the size.
    put(table(file, b"OS/2") + 26, 100.0);
    put(table(file, b"OS/2") + 28, 1000.0 / 3.0 + 50.0);
    rename(&mut b, &format!("Prose{number:03}"));
    b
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

/// A font of KaTeX whose letters stand on the lower edge of a line as high as they are large. Each is a family of its own:
/// the slanted ones do not say that they are, so in one family they could not be told from the upright.
pub(crate) fn formula(file: &[u8], number: usize) -> Font {
    let mut b = file.to_vec();
    rename(&mut b, &format!("Tex{number:03}"));
    load_font(b).expect("the fonts of KaTeX can be read").placed(|l| l.with(1.0, 0.0))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn code_reaches_half_a_point_further_down_than_prose() {
        assert_eq!((reach(14.0, 23.0, 2.0), reach(12.32, 23.0, 2.0)), ((32.0, 14.0), (31.0, 15.0)));
    }

    #[test]
    fn letters_stand_as_far_down_as_asked() {
        use hayai::{TextStyle, testing::TestApp, with_text};
        let _app = TestApp::new(100.0, 100.0, hayai::col);
        for (size, line) in [(14.0, 23.0), (12.32, 20.24), (26.0, 39.0)] {
            let whole: f32 = (line * 2.0f32).round();
            for above in [whole - 30.0, whole - 11.0, whole + 9.0] {
                for under in [None, Some(Under::auto(size * 2.0))] {
                    let style = TextStyle { font: font(Face::Mono, whole, above, under), size, line_height: line / size, ..Default::default() };
                    assert_eq!(with_text(|t| t.rich_paragraph("Hxg", &style, &[], 2.0, f32::INFINITY).line_baseline(0)), above, "{size} {above} {under:?}");
                }
            }
        }
    }
}
