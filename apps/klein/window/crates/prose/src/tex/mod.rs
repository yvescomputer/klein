//! Formulas, as KaTeX sets them: its commands (`parse`), its sizes and places (`build`), its shapes and its fonts.

mod build;
mod data;
mod parse;
mod shapes;

use build::{Draw, Laid, Part, Tint};
use hayai::*;
use klein_look::scale;
use shapes::Step;
use std::{cell::RefCell, collections::HashMap, rc::Rc, sync::LazyLock};

macro_rules! files {
    ($($name:literal $above:literal $below:literal),* $(,)?) => {
        /// The fonts, and how far their lines reach up and down in thousandths.
        static FILES: &[(&str, f64, f64, &[u8])] = &[$(($name, $above, $below, include_bytes!(concat!("../../../../../node_modules/katex/dist/fonts/KaTeX_", $name, ".ttf")))),*];
    };
}
files![
    "AMS-Regular" 1003.0 463.0, "Caligraphic-Regular" 789.0 143.0, "Fraktur-Bold" 741.0 242.0, "Fraktur-Regular" 741.0 257.0,
    "Main-Bold" 951.0 268.0, "Main-BoldItalic" 761.0 250.0, "Main-Italic" 750.0 250.0, "Main-Regular" 903.0 272.0, "Math-BoldItalic" 725.0 216.0, "Math-Italic" 717.0 218.0,
    "SansSerif-Bold" 750.0 250.0, "SansSerif-Italic" 751.0 250.0, "SansSerif-Regular" 750.0 250.0, "Script-Regular" 735.0 314.0,
    "Size1-Regular" 850.0 350.0, "Size2-Regular" 1360.0 862.0, "Size3-Regular" 1450.0 950.0, "Size4-Regular" 1750.0 1250.0, "Typewriter-Regular" 694.0 229.0,
];

/// How far the lines of a font reach, in ems.
fn reach(font: &str) -> (f64, f64) {
    FILES.iter().find(|file| file.0 == font).map_or((0.9, 0.25), |file| (file.1 / 1000.0, file.2 / 1000.0))
}
/// How wide letters are that no font of KaTeX has, in ems.
fn foreign(text: &str) -> f64 {
    let style = style("", 100.0, rgb(0));
    f64::from(with_text(|system| system.rich_paragraph(text, &style, &[], 1.0, f32::INFINITY).selection(0..text.len()).iter().map(|part| part.w).sum::<f32>())) / 100.0
}

fn style(font: &str, size: f32, color: Color) -> TextStyle {
    // All at once: every font that comes later has all text set anew.
    static LOADED: LazyLock<Vec<Font>> = LazyLock::new(|| FILES.iter().enumerate().map(|(at, file)| crate::fonts::formula(file.3, at)).collect());
    let loaded = match FILES.iter().position(|file| file.0 == font) {
        Some(at) => LOADED[at],
        None => hayai::font("serif"),
    };
    let weight = if font.contains("Bold") { 700.0 } else { 400.0 };
    TextStyle { font: loaded, size, weight, line_height: 1.0, color, wrap: false, ellipsis: Ellipsis::None, ..Default::default() }
}

/// A formula laid out, for any size.
pub(crate) struct Formula {
    laid: Laid,
}

/// Which part of a formula: one in a line can go on in the next.
#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) enum Of {
    Whole,
    Part { line: usize, at: usize },
}

type Key = (String, bool, u32);
/// How many formulas are kept.
const KEPT: usize = 400;

impl Formula {
    /// The formula, or nothing if TeX makes no sense of it. `track`: the room after each letter in ems, which the prose
    /// around it hands down.
    pub fn get(tex: &str, display: bool, track: f32) -> Option<Rc<Formula>> {
        thread_local!(static KNOWN: RefCell<HashMap<Key, Option<Rc<Formula>>>> = RefCell::default());
        let key = (tex.to_owned(), display, track.to_bits());
        if let Some(known) = KNOWN.with_borrow(|all| all.get(&key).cloned()) {
            return known;
        }
        let made = parse::parse(tex, display).and_then(|tree| build::lay(&tree, display, f64::from(track))).ok().map(|laid| Rc::new(Formula { laid }));
        KNOWN.with_borrow_mut(|all| {
            if all.len() >= KEPT {
                all.clear();
            }
            all.insert(key, made.clone());
        });
        made
    }

    /// How many parts each of its lines has.
    pub fn lines(&self) -> Vec<usize> {
        self.laid.lines.iter().map(Vec::len).collect()
    }

    /// The parts and where they stand: from the left and down from the foot of the first line, in ems.
    fn places(&self, of: Of, room: f64) -> Vec<(&Part, f64, f64)> {
        let Of::Part { line, at } = of else {
            let wide = self.width(Of::Whole, room);
            let (mut out, mut down) = (Vec::new(), 0.0);
            for (n, line) in self.laid.lines.iter().enumerate() {
                let (up, _) = tall(line);
                if n > 0 {
                    down += up + self.laid.gaps[n];
                }
                let mut x = (wide - line.iter().map(|part| part.w).sum::<f64>()) / 2.0;
                for part in line {
                    out.push((part, x, down));
                    x += part.w;
                }
                down += tall(line).1;
            }
            if let Some(tag) = &self.laid.tag {
                out.push((tag, wide - tag.w, 0.0));
            }
            return out;
        };
        self.laid.lines.get(line).and_then(|line| line.get(at)).map(|part| (part, 0.0, 0.0)).into_iter().collect()
    }
    fn width(&self, of: Of, room: f64) -> f64 {
        match of {
            Of::Part { line, at } => self.ends(line, at).1,
            Of::Whole => {
                let widest = self.laid.lines.iter().map(|line| line.iter().map(|part| part.w).sum::<f64>()).fold(0.0, f64::max);
                if self.laid.tag.is_some() { widest.max(room) } else { widest }
            }
        }
    }

    /// Where a part of a line begins and how wide it is.
    fn ends(&self, line: usize, at: usize) -> (f64, f64) {
        let Some(parts) = self.laid.lines.get(line).filter(|parts| at < parts.len()) else { return (0.0, 0.0) };
        (parts[..at].iter().map(|part| part.w).sum(), parts[at].w)
    }
    /// A part's width in whole pixels of the screen, so that the parts of a line are together as wide as the line; and how
    /// far into it the part begins.
    fn snapped(&self, line: usize, at: usize, size: f32) -> (f32, f32) {
        let scale = scale().get();
        let whole = |v: f64| (v as f32 * size * scale).round() / scale;
        let (from, wide) = self.ends(line, at);
        (whole(from + wide) - whole(from), from as f32 * size - whole(from))
    }

    /// Its width, and how far it reaches up and down from the foot of its letters, at a size in pixels. A numbered one is as
    /// wide as there is room.
    pub fn extent(&self, of: Of, size: f32, room: f32) -> (f32, f32, f32) {
        // A little less, or the line would be too long and make the room wider.
        let wide = self.width(of, f64::from((room - 0.5) / size));
        let (up, down) = match of {
            Of::Part { line, at } => self.laid.lines.get(line).and_then(|line| line.get(at)).map_or((0.0, 0.0), |part| (part.up, part.down)),
            Of::Whole => {
                let all = &self.laid.lines;
                let (up, mut down) = tall(&all[0]);
                for (line, gap) in all.iter().zip(&self.laid.gaps).skip(1) {
                    let (above, below) = tall(line);
                    down += gap + above + below;
                }
                let (tag_up, tag_down) = self.laid.tag.as_ref().map_or((0.0, 0.0), |tag| (tag.up, tag.down));
                (up.max(tag_up), down.max(tag_down))
            }
        };
        let wide = match of {
            Of::Part { line, at } => self.snapped(line, at, size).0,
            Of::Whole => wide as f32 * size,
        };
        (wide, up as f32 * size, down as f32 * size)
    }

    pub fn draw(self: &Rc<Self>, of: Of, size: f32, room: f32, ink: impl Fn() -> Color + 'static) -> El {
        let (w, above, below) = self.extent(of, size, room);
        let begin = match of {
            Of::Part { line, at } => self.snapped(line, at, size).1,
            // In the middle of the room, which the element is only in whole pixels.
            Of::Whole => {
                let scale = scale().get();
                let element = ((room * scale - (w * scale - 0.01).ceil()) / 2.0).floor() / scale;
                ((room - w) / 2.0 - element).clamp(0.0, 1.0)
            }
        };
        let formula = self.clone();
        let el = canvas(move |painter| {
            let (scale, ink) = (scale().get(), ink());
            for (part, x, y) in formula.places(of, f64::from((room - 0.5) / size)) {
                for item in &part.items {
                    draw(painter, item, begin + x as f32 * size, above + y as f32 * size, size, scale, ink);
                }
            }
        }).size(w, above + below);
        #[cfg(test)]
        {
            let formula = self.clone();
            let signs = move || formula.places(of, f64::from((room - 0.5) / size)).into_iter().flat_map(|(part, x, y)| part.items.iter().filter_map(move |item| match &item.draw {
                Draw::Sign { text, font } => {
                    let px = item.size as f32 * size;
                    let stand = (reach(font).0 as f32 * px * 2.0).round() / 2.0;
                    Some((text.clone(), begin + (x + item.x) as f32 * size, above + (y + item.y) as f32 * size - stand, px))
                }
                _ => None,
            })).collect();
            crate::reference::note_signs(el, signs);
        }
        el
    }
}
fn tall(line: &[Part]) -> (f64, f64) {
    line.iter().fold(build::line("Main-Regular"), |(up, down), part| (up.max(part.up), down.max(part.down)))
}

fn draw(painter: &mut Painter, item: &build::Item, x: f32, y: f32, size: f32, scale: f32, ink: Color) {
    let color = |tint: Tint| match tint {
        Tint::Own => Some(ink),
        Tint::Fixed(color) => Some(rgb(color)),
        Tint::Hidden => None,
    };
    let Some(own) = color(item.tint) else { return };
    let em = |v: f64| v as f32 * size;
    let (x, y) = (x + em(item.x), y + em(item.y));
    // Borders are whole pixels wide.
    let edge = |thick: f64| (em(thick) * scale + 0.001).floor().max(1.0) / scale;
    match &item.draw {
        Draw::Sign { text, font } => {
            let style = style(font, em(item.size), own);
            let above = with_text(|system| system.rich_paragraph(text, &style, &[], scale, f32::INFINITY).line_baseline(0));
            painter.text(x, ((y * scale).round() - above) / scale, (0.0, 0.0), text.as_str(), style);
        }
        Draw::Line { w, thick, dashed } => {
            let thick = edge(*thick);
            dashes(em(*w), thick, *dashed, |from, long| painter.rect(x + from, y - thick, long, thick, 0.0, own));
        }
        Draw::Upright { h, thick, dashed } => {
            let (thick, h) = (edge(*thick), em(*h));
            dashes(h, thick, *dashed, |from, long| painter.rect(x - thick / 2.0, y - h + from, thick, long, 0.0, own));
        }
        Draw::Shape(steps) => {
            let at = |p: [f64; 2]| (x + em(p[0]), y + em(p[1]));
            let path = steps.iter().fold(Path::new(), |path, step| match step {
                Step::Move(p) => path.move_to(at(*p).0, at(*p).1),
                Step::Line(p) => path.line_to(at(*p).0, at(*p).1),
                Step::Curve([a, b, c]) => {
                    let (a, b, c) = (at(*a), at(*b), at(*c));
                    path.cubic_to(a.0, a.1, b.0, b.1, c.0, c.1)
                }
                Step::Close => path.close(),
            });
            painter.fill(&path, own);
        }
        Draw::Frame { w, h, thick, border, back } => {
            let border = color(*border).filter(|_| *thick > 0.0).map(|color| (edge(*thick), color));
            let whole = |v: f32| (v * scale).round() / scale;
            let (left, top) = (whole(x), whole(y - em(*h)));
            painter.shape(left, top, whole(x + em(*w)) - left, whole(y) - top, BoxLook { fill: color(*back).unwrap_or(Color::CLEAR).into(), border, ..Default::default() });
        }
        Draw::Slant { to, thick } => painter.line(x, y, x + em(to[0]), y + em(to[1]), em(*thick), own),
    }
}

/// A line in one piece, or in dashes of three times its width.
fn dashes(long: f32, thick: f32, dashed: bool, mut draw: impl FnMut(f32, f32)) {
    if !dashed {
        return draw(0.0, long);
    }
    let dash = 3.0 * thick;
    let count = ((long / dash + 1.0) / 2.0).floor().max(1.0);
    let step = if count > 1.0 { (long - dash) / (count - 1.0) } else { long };
    for at in 0..count as usize {
        draw(at as f32 * step, dash);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The signs of a formula with their colours, from the left.
    fn signs(tex: &str) -> Option<Vec<(String, Tint)>> {
        let formula = Formula::get(tex, false, 0.0)?;
        let mut all: Vec<_> = Vec::new();
        let mut from = 0.0;
        for part in formula.laid.lines.iter().flatten() {
            all.extend(part.items.iter().filter_map(|item| match &item.draw {
                Draw::Sign { text, .. } if !text.trim().is_empty() => Some((from + item.x, text.clone(), item.tint)),
                _ => None,
            }));
            from += part.w;
        }
        all.sort_by(|a, b| a.0.total_cmp(&b.0));
        Some(all.into_iter().map(|(_, text, tint)| (text, tint)).collect())
    }
    fn text(tex: &str) -> Option<String> {
        Some(signs(tex)?.into_iter().map(|sign| sign.0).collect())
    }

    #[test]
    fn macros_are_written_out() {
        assert_eq!(text(r"\def\half#1{#1/2}\half x"), Some("x/2".into()));
        assert_eq!(text(r"\newcommand{\two}[2]{#2#1}\two ab"), Some("ba".into()));
        assert_eq!(text(r"\text{if } x"), Some("ifx".into()));
        assert_eq!(text(r"x'"), Some("x′".into()));
        // Each formula starts anew.
        assert_ne!(text(r"\two ab"), Some("ba".into()));
    }

    #[test]
    fn an_unknown_command_is_red_and_an_error_shows_the_source() {
        let all = signs(r"\unknown x").unwrap();
        assert!(all[..8].iter().all(|sign| matches!(sign.1, Tint::Fixed(0xCC0000))));
        assert!(matches!(all.last(), Some((text, Tint::Own)) if text == "x"));
        for tex in [r"\frac{1}{", "a}", r"\left( x", "x^2^3", r"\begin{matrix} a", r"\begin{nothing} a \end{nothing}", r"\right)", "$", r"\def", r"\sqrt[", r"\kern1q", r"\def\a{\a\a}\a"] {
            assert!(text(tex).is_none(), "{tex}");
        }
    }

    #[test]
    fn nothing_brings_it_down() {
        // As much stack as the window has. Without optimizations each step takes several times as much.
        std::thread::Builder::new().stack_size(8 << 20).spawn(odd_formulas).unwrap().join().unwrap();
    }
    fn odd_formulas() {
        let deep = |open: &str, close: &str| format!("{}x{}", open.repeat(5000), close.repeat(5000));
        for tex in [deep("{", "}"), deep("{", ""), deep(r"\left(", r"\right)"), deep(r"\sqrt{", "}"), deep("x^{", "}"), deep(r"\frac{", "}{1}"), "x_".repeat(5000), "'".repeat(5000), deep(r"\begin{matrix}", r"\end{matrix}")] {
            _ = text(&tex);
        }
        // Pieces of TeX in any order.
        const PIECES: [&str; 44] = [
            "{", "}", "[", "]", "^", "_", "&", r"\\", r"\left", r"\right", "(", ")", "|", ".", r"\frac", r"\sqrt", r"\begin{matrix}", r"\end{matrix}", r"\begin{aligned}", r"\end{aligned}", r"\hline",
            r"\text", r"\sum", r"\limits", r"\int", r"\hat", r"\overbrace", r"\xrightarrow", r"\color{red}", r"\big", r"\middle", r"\tag", r"\def", r"\a", "#1", "x", "1", " ", "ä", "漢", "'", r"\operatorname", r"\kern1em", "~",
        ];
        let mut state = 1_u64;
        for _ in 0..4000 {
            let tex: String = (0..10).map(|_| {
                state = state.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
                PIECES[(state >> 33) as usize % PIECES.len()]
            }).collect();
            for display in [false, true] {
                if let Some(formula) = Formula::get(&tex, display, 0.0) {
                    let (w, up, down) = formula.extent(Of::Whole, 17.0, 700.0);
                    assert!(w.is_finite() && up.is_finite() && down.is_finite(), "{tex}");
                }
            }
        }
    }
}
