//! Lays a formula out as KaTeX and its style sheet do. All lengths are in ems of the size they are at; y points down
//! from the foot of the letters.

use super::{
    data::{DATA, Mode, symbol},
    parse::{Array, Column, Kind, Node, Separation, Size, Tag, Wrong},
    shapes::{Shape, mapped, rect, shape},
};
use std::rc::Rc;

type Res<T> = Result<T, Wrong>;

/// The color of a part, where it is not that of the text.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Tint {
    Own,
    Fixed(u32),
    Hidden,
}

#[derive(Clone, Debug)]
pub enum Draw {
    Sign { text: String, font: &'static str },
    /// A line of a thickness, of which at least a pixel is seen. Its lower edge is at y.
    Line { w: f64, thick: f64, dashed: bool },
    /// The same from top to bottom, from y up.
    Upright { h: f64, thick: f64, dashed: bool },
    Shape(Shape),
    /// A box up from y.
    Frame { w: f64, h: f64, thick: f64, border: Tint, back: Tint },
    Slant { to: [f64; 2], thick: f64 },
}
#[derive(Clone, Debug)]
pub struct Item {
    pub x: f64,
    pub y: f64,
    /// Ems of the whole formula.
    pub size: f64,
    pub tint: Tint,
    pub draw: Draw,
}

/// A part as wide as what it stands over or under.
#[derive(Clone, Debug)]
enum Wide {
    Line { thick: f64, dashed: bool },
    Root { name: String, view: f64, high: f64 },
    Accent { name: String, view: [f64; 2], high: f64 },
    Arrow { label: String },
    Frame { h: f64, thick: f64, border: Tint, back: Tint },
    Angle { h: f64, thick: f64 },
    Cancel { h: f64, up: bool, down: bool },
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Break {
    Allow,
    Forbid,
    Line(f64),
}

/// A single sign, as long as nothing is around it.
#[derive(Clone, Debug)]
struct Sign {
    italic: f64,
    skew: f64,
    /// What tells signs apart that are not set as one.
    classes: String,
    size: f64,
    tint: Tint,
    combines: bool,
}

#[derive(Clone, Debug, Default)]
pub struct Part {
    class: &'static str,
    /// Set in the small sizes, where less space is left.
    tight: bool,
    pub h: f64,
    pub d: f64,
    pub w: f64,
    /// How far the line box reaches up and down.
    pub up: f64,
    pub down: f64,
    pub items: Vec<Item>,
    sign: Option<Sign>,
    /// The skew of the only sign in it.
    skew: f64,
    wide: Option<Wide>,
    /// Parts that stand side by side with what is next to them.
    loose: Option<Vec<Part>>,
    pub ends: Option<Break>,
    middle: Option<(String, Opts)>,
    pub tag: bool,
}

const MULTIPLIERS: [f64; 11] = [0.5, 0.6, 0.7, 0.8, 0.9, 1.0, 1.2, 1.44, 1.728, 2.074, 2.488];
const AT_STYLE: [[usize; 2]; 11] = [[1, 1], [1, 1], [1, 1], [2, 1], [2, 1], [3, 1], [4, 2], [6, 3], [7, 6], [8, 7], [10, 9]];
/// The room between classes in mu, in the order of `CLASSES`.
const CLASSES: [&str; 8] = ["ord", "op", "bin", "rel", "open", "close", "punct", "inner"];
const SPACES: [[u8; 8]; 8] = [
    [0, 3, 4, 5, 0, 0, 0, 3], [3, 3, 0, 5, 0, 0, 0, 3], [4, 4, 0, 0, 4, 0, 0, 4], [5, 5, 0, 0, 5, 0, 0, 5],
    [0; 8], [0, 3, 4, 5, 0, 0, 0, 3], [3, 3, 0, 5, 3, 3, 3, 3], [3, 3, 4, 5, 3, 0, 3, 3],
];
const TIGHT: [[u8; 8]; 8] = [[0, 3, 0, 0, 0, 0, 0, 0], [3, 3, 0, 0, 0, 0, 0, 0], [0; 8], [0; 8], [0; 8], [0, 3, 0, 0, 0, 0, 0, 0], [0; 8], [0, 3, 0, 0, 0, 0, 0, 0]];

const AXIS: f64 = 0.25;
const X_HEIGHT: f64 = 0.431;
const LINE_HEIGHT: f64 = 1.2;

/// The sizes TeX takes from its fonts, for letters of full, script and smaller size.
struct Metrics {
    quad: f64, num: [f64; 3], denom: [f64; 2], sup: [f64; 3], sub: [f64; 2], sup_drop: f64, sub_drop: f64, delim: [f64; 2], rule: f64, op: [f64; 5],
}
const METRICS: [Metrics; 3] = [
    Metrics { quad: 1.0, num: [0.677, 0.394, 0.444], denom: [0.686, 0.345], sup: [0.413, 0.363, 0.289], sub: [0.150, 0.247], sup_drop: 0.386, sub_drop: 0.05, delim: [2.39, 1.01], rule: 0.04, op: [0.111, 0.166, 0.2, 0.6, 0.1] },
    Metrics { quad: 1.171, num: [0.732, 0.384, 0.471], denom: [0.752, 0.344], sup: [0.503, 0.431, 0.286], sub: [0.143, 0.286], sup_drop: 0.353, sub_drop: 0.071, delim: [1.7, 1.157], rule: 0.049, op: [0.111, 0.166, 0.2, 0.611, 0.143] },
    Metrics { quad: 1.472, num: [0.925, 0.387, 0.504], denom: [1.025, 0.532], sup: [0.504, 0.404, 0.294], sub: [0.2, 0.4], sup_drop: 0.494, sub_drop: 0.1, delim: [1.98, 1.42], rule: 0.049, op: [0.111, 0.166, 0.2, 0.611, 0.143] },
];

#[derive(Clone, Debug)]
struct Opts {
    /// 0 display, 1 text, 2 script, 3 smaller.
    level: usize,
    cramped: bool,
    size: usize,
    text_size: usize,
    tint: Tint,
    hidden: bool,
    font: String,
    family: &'static str,
    weight: &'static str,
    slant: &'static str,
    /// Where short rows stand in what is around them.
    align: f64,
    /// Room after each letter, in ems of the whole formula: what the prose around gives its own.
    track: f64,
}

impl Opts {
    fn scale(&self) -> f64 {
        MULTIPLIERS[self.size - 1]
    }
    fn metrics(&self) -> &'static Metrics {
        &METRICS[match self.size { 5.. => 0, 3.. => 1, _ => 2 }]
    }
    fn tight(&self) -> bool {
        self.level >= 2
    }
    fn tint(&self) -> Tint {
        if self.hidden { Tint::Hidden } else { self.tint }
    }
    fn at(size: usize, level: usize) -> usize {
        if level < 2 { size } else { AT_STYLE[size - 1][level - 2] }
    }
    fn style(&self, level: usize, cramped: bool) -> Opts {
        if (level, cramped) == (self.level, self.cramped) {
            return self.clone();
        }
        Opts { level, cramped, size: Opts::at(self.text_size, level), ..self.clone() }
    }
    fn cramp(&self) -> Opts {
        self.style(self.level, true)
    }
    fn sup(&self) -> Opts {
        self.style(if self.level < 2 { 2 } else { 3 }, self.cramped)
    }
    fn sub(&self) -> Opts {
        self.style(if self.level < 2 { 2 } else { 3 }, true)
    }
    fn over(&self) -> Opts {
        self.style((self.level + 1).min(3), self.cramped)
    }
    fn under(&self) -> Opts {
        self.style((self.level + 1).min(3), true)
    }
    fn sized(&self, size: usize) -> Opts {
        if self.size == size && self.text_size == size {
            return self.clone();
        }
        Opts { level: self.level.min(1), size, text_size: size, ..self.clone() }
    }
    fn base_style(&self, level: usize) -> Opts {
        Opts { level, cramped: false, size: Opts::at(6, level), ..self.clone() }
    }
    fn base_size(&self) -> Opts {
        Opts { level: self.level.min(1), size: match self.level { 2 => 3, 3 => 1, _ => 6 }, ..self.clone() }
    }
    fn font(&self, font: &str) -> Opts {
        Opts { font: font.into(), ..self.clone() }
    }
    fn aligned(&self, align: f64) -> Opts {
        Opts { align, ..self.clone() }
    }
    fn length(&self, size: Size) -> f64 {
        let points = match size.unit {
            "pt" => 1.0,
            "mm" => 7227.0 / 2540.0,
            "cm" => 7227.0 / 254.0,
            "in" => 72.27,
            "bp" | "px" => 803.0 / 800.0,
            "pc" => 12.0,
            "dd" => 1238.0 / 1157.0,
            "cc" => 14856.0 / 1157.0,
            "nd" => 685.0 / 642.0,
            "nc" => 1370.0 / 107.0,
            "sp" => 1.0 / 65536.0,
            "mu" => return size.number * self.metrics().quad / 18.0,
            unit => {
                let own = if self.tight() { self.style(self.level.min(1), self.cramped) } else { self.clone() };
                return size.number * if unit == "ex" { X_HEIGHT } else { own.metrics().quad } * own.scale() / self.scale();
            }
        };
        size.number * points / 10.0 / self.scale()
    }
}
fn tint_of(color: &str) -> Tint {
    let hex = |text: &str| u32::from_str_radix(text, 16).unwrap_or(0);
    match color.strip_prefix('#') {
        Some(short) if short.len() < 6 => Tint::Fixed(short.chars().take(3).fold(0, |all, c| all << 8 | c.to_digit(16).unwrap_or(0) * 17)),
        Some(long) => Tint::Fixed(hex(&long[..6])),
        None if color.eq_ignore_ascii_case("transparent") => Tint::Hidden,
        None => DATA.colors.get(&color.to_ascii_lowercase()).map_or(Tint::Own, |color| Tint::Fixed(*color)),
    }
}

// ---- Parts ----

impl Part {
    fn moved(mut self, x: f64, y: f64) -> Part {
        for item in &mut self.items {
            item.x += x;
            item.y += y;
        }
        self
    }
    /// At another size.
    fn scaled(mut self, by: f64) -> Part {
        if by == 1.0 {
            return self;
        }
        for item in &mut self.items {
            item.x *= by;
            item.y *= by;
            item.size *= by;
            match &mut item.draw {
                Draw::Sign { .. } => {}
                Draw::Line { w, thick, .. } => (*w, *thick) = (*w * by, *thick * by),
                Draw::Upright { h, thick, .. } => (*h, *thick) = (*h * by, *thick * by),
                Draw::Shape(shape) => *shape = mapped(shape, |p| p.map(|v| v * by)),
                Draw::Frame { w, h, thick, .. } => (*w, *h, *thick) = (*w * by, *h * by, *thick * by),
                Draw::Slant { to, thick } => (*to, *thick) = (to.map(|v| v * by), *thick * by),
            }
        }
        for v in [&mut self.h, &mut self.d, &mut self.w, &mut self.up, &mut self.down, &mut self.skew] {
            *v *= by;
        }
        if let Some(sign) = &mut self.sign {
            sign.italic *= by;
            sign.size *= by;
            sign.classes.push('~');
        }
        if let Some(loose) = self.loose.take() {
            self.loose = Some(loose.into_iter().map(|part| part.scaled(by)).collect());
        }
        self
    }
    fn as_class(mut self, class: &'static str) -> Part {
        self.class = class;
        self
    }
    /// The parts of one that stands loose, set as one.
    fn whole(self) -> Part {
        match self.loose {
            Some(parts) => row("", parts, None),
            None => self,
        }
    }
    fn high(mut self, h: f64, d: f64) -> Part {
        (self.h, self.d) = (h, d);
        self
    }
    fn gap(w: f64) -> Part {
        Part { class: "space", w, ..Part::default() }
    }
    fn item(&mut self, x: f64, y: f64, tint: Tint, draw: Draw) {
        self.items.push(Item { x, y, size: 1.0, tint, draw });
    }

    /// Takes the width it is given.
    fn filled(mut self, w: f64) -> Part {
        let Some(wide) = self.wide.take() else { return self };
        let tint = self.items.pop().map_or(Tint::Own, |item| item.tint);
        self.w = w;
        // What reaches over the sides is cut off: only level lines do.
        let cut = |from: f64, to: f64, x: f64| x.clamp(from, to);
        match wide {
            Wide::Line { thick, dashed } => self.item(0.0, 0.0, tint, Draw::Line { w, thick, dashed }),
            Wide::Root { name, view, high } => {
                let k = high / view;
                let steps = mapped(&shape(&name, view), |[x, y]| [cut(0.0, w, x * k), y * k - high]);
                self.item(0.0, 0.0, tint, Draw::Shape(steps));
            }
            Wide::Accent { name, view, high } => {
                let steps = mapped(&shape(&name, 0.0), |[x, y]| [x * w / view[0], y * high / view[1] - high]);
                self.item(0.0, 0.0, tint, Draw::Shape(steps));
            }
            Wide::Arrow { label } => {
                let image = &DATA.images[&label];
                let high = image.height / 1000.0;
                let places: &[(f64, f64, f64)] = match image.parts.len() {
                    1 if image.right => &[(0.0, 1.0, 1.0)],
                    1 => &[(0.0, 1.0, 0.0)],
                    2 => &[(0.0, 0.502, 0.0), (0.498, 1.0, 1.0)],
                    _ => &[(0.0, 0.251, 0.0), (0.25, 0.75, 0.5), (0.749, 1.0, 1.0)],
                };
                for (name, (from, to, side)) in image.parts.iter().zip(places) {
                    let (from, to) = (from * w, to * w);
                    // All shapes are four hundred ems long, of which the part at the left, the middle or the right is seen.
                    let steps = mapped(&shape(name, 0.0), |[x, y]| [cut(from, to, from + x / 1000.0 - (400.0 - (to - from)) * side), y / 1000.0 - high]);
                    self.item(0.0, 0.0, tint, Draw::Shape(steps));
                }
            }
            Wide::Frame { h, thick, border, back } => self.item(0.0, 0.0, tint, Draw::Frame { w, h, thick, border, back }),
            Wide::Angle { h, thick } => {
                self.item(0.0, -h + thick, tint, Draw::Line { w, thick, dashed: false });
                self.item(w - thick / 2.0, 0.0, tint, Draw::Upright { h, thick, dashed: false });
            }
            Wide::Cancel { h, up, down } => {
                if down {
                    self.item(0.0, -h, tint, Draw::Slant { to: [w, h], thick: 0.046 });
                }
                if up {
                    self.item(0.0, 0.0, tint, Draw::Slant { to: [w, -h], thick: 0.046 });
                }
            }
        }
        self
    }
}

fn wide(wide: Wide, least: f64, h: f64, opts: &Opts) -> Part {
    let mut part = Part { w: least, h, up: h, ..Part::default() };
    // Keeps the colour until the width is known.
    part.item(0.0, 0.0, opts.tint(), Draw::Line { w: 0.0, thick: 0.0, dashed: false });
    part.wide = Some(wide);
    part
}
fn level(opts: &Opts, thick: f64) -> Part {
    wide(Wide::Line { thick, dashed: false }, 0.0, thick, opts)
}

/// Parts side by side.
fn row(class: &'static str, parts: Vec<Part>, opts: Option<&Opts>) -> Part {
    let mut all = Part { class, tight: opts.is_some_and(Opts::tight), ..Part::default() };
    if let [only] = &parts[..] {
        all.skew = only.skew;
    }
    for part in parts {
        let part = part.whole();
        (all.h, all.d) = (all.h.max(part.h), all.d.max(part.d));
        (all.up, all.down) = (all.up.max(part.up), all.down.max(part.down));
        let x = all.w;
        all.w += part.w;
        all.items.extend(part.moved(x, 0.0).items);
    }
    all
}
fn loose(parts: Vec<Part>) -> Part {
    let (h, d) = parts.iter().fold((0.0f64, 0.0f64), |(h, d), part| (h.max(part.h), d.max(part.d)));
    Part { h, d, loose: Some(parts), ..Part::default() }
}

/// What stands in a column, from the bottom up.
enum Stacked {
    Part { part: Part, left: f64, right: f64, start: bool },
    Gap(f64),
}
fn at(part: Part) -> Stacked {
    Stacked::Part { part, left: 0.0, right: 0.0, start: false }
}
fn starting(part: Part) -> Stacked {
    Stacked::Part { part, left: 0.0, right: 0.0, start: true }
}
/// Where the column stands.
enum Foot {
    /// Its upper end.
    Top(f64),
    Bottom(f64),
    Shift(f64),
    First,
}
fn stack(foot: Foot, parts: Vec<Stacked>, align: f64) -> Part {
    let parts: Vec<Stacked> = parts.into_iter().map(|part| match part {
        Stacked::Part { part, left, right, start } => Stacked::Part { part: part.whole(), left, right, start },
        gap => gap,
    }).collect();
    let low = match (&foot, parts.first()) {
        (Foot::Top(top), _) => top - parts.iter().map(|part| match part { Stacked::Gap(gap) => *gap, Stacked::Part { part, .. } => part.h + part.d }).sum::<f64>(),
        (Foot::Bottom(bottom), _) => -bottom,
        (Foot::Shift(shift), Some(Stacked::Part { part, .. })) => -part.d - shift,
        (Foot::First, Some(Stacked::Part { part, .. })) => -part.d,
        _ => 0.0,
    };
    let w = parts.iter().map(|part| match part { Stacked::Part { part, left, right, .. } => left + part.w + right, Stacked::Gap(_) => 0.0 }).fold(0.0, f64::max);
    let (mut all, mut now, mut least, mut most) = (Part { w, ..Part::default() }, low, low, low);
    for part in parts {
        match part {
            Stacked::Gap(gap) => now += gap,
            Stacked::Part { part, left, right, start } => {
                let part = part.filled(w - left - right);
                let (h, d) = (part.h, part.d);
                let x = left + (w - left - right - part.w) * if start { 0.0 } else { align };
                all.items.extend(part.moved(x, -(now + d)).items);
                now += h + d;
            }
        }
        (least, most) = (least.min(now), most.max(now));
    }
    (all.h, all.d, all.up, all.down) = (most, -least, most, -least);
    all
}
/// The same with the foot of each part at a place of its own, down from that of the whole.
fn placed(parts: Vec<(Stacked, f64)>, align: f64) -> Part {
    let (mut out, mut now, mut first) = (Vec::new(), 0.0, None);
    let mut high = 0.0;
    for (part, shift) in parts {
        let part = match part {
            Stacked::Part { part, left, right, start } => Stacked::Part { part: part.whole(), left, right, start },
            gap => gap,
        };
        let Stacked::Part { part: own, .. } = &part else { continue };
        let (h, d) = (own.h, own.d);
        if first.is_none() {
            (first, now) = (Some(shift + d), -shift - d);
        } else {
            let by = -shift - now - d;
            out.push(Stacked::Gap(by - high));
            now += by;
        }
        high = h + d;
        out.push(part);
    }
    stack(Foot::Bottom(first.unwrap_or(0.0)), out, align)
}

// ---- Signs ----

/// The letters as KaTeX measures them: depth, height, italic, skew, width.
fn measured(text: &str, font: &str, mode: Mode) -> Option<[f64; 5]> {
    let all = DATA.metrics.get(font)?;
    let first = text.chars().next()?;
    // What is beyond the plane is looked up by its first half, which no font has.
    let code = (first as u32).min(0x10000);
    all.get(&code.to_string()).copied()
        .or_else(|| DATA.alike.get(first.encode_utf8(&mut [0; 4]) as &str).and_then(|like| all.get(&(like.chars().next()? as u32).to_string()).copied()))
        .or_else(|| all.get("77").copied().filter(|_| mode == Mode::Text && DATA.scripts.iter().any(|(from, to)| (*from..=*to).contains(&code))))
}
fn drawn(text: &str, mode: Mode) -> &str {
    symbol(mode, text).and_then(|sign| sign.replace.as_deref()).unwrap_or(text)
}
/// How far the line of a font reaches up and down. Chromium counts the letters and the room around them in whole pixels of the
/// screen: those of the prose on a screen of twice the size are near enough for all.
pub(super) fn line(font: &str) -> (f64, f64) {
    const PX: f64 = 14.0 * 1.21 * 2.0;
    let (above, below) = super::reach(font);
    let (mut up, mut down) = ((above * PX).round(), (below * PX).round());
    if cfg!(target_os = "linux") && down < below * PX - 1e-3 {
        (up, down) = (up - 1.0, down + 1.0);
    }
    let high = (LINE_HEIGHT * PX * 64.0).floor() / 64.0;
    let top = ((high - up - down) / 2.0).floor() + up;
    (top / PX, (high - top) / PX)
}
/// `at`: the options of the size it is drawn at, where that is another.
fn sign(text: &str, font: &'static str, mode: Mode, opts: &Opts, at: &Opts, classes: &str) -> Part {
    let text = drawn(text, mode);
    let found = measured(text, font, mode);
    let known = text.chars().all(|c| DATA.metrics.get(font).is_some_and(|all| all.contains_key(&(c as u32).to_string())));
    let [d, h, mut italic, skew, w] = found.unwrap_or_default();
    if mode == Mode::Text || opts.font == "mathit" {
        italic = 0.0;
    }
    let (font, w) = if known { (font, w) } else { ("", super::foreign(text)) };
    let track = at.track / at.scale() * text.chars().count() as f64;
    let (up, down) = line(font);
    let mut part = Part { tight: opts.tight(), h, d, w: w + italic + track, up, down, skew, ..Part::default() };
    let classes = format!("{font} {classes}{}", if opts.tight() { " tight" } else { "" });
    let plain = font == "Math-Italic" && italic != 0.0;
    part.sign = Some(Sign { italic, skew, classes, size: opts.scale(), tint: opts.tint(), combines: !plain });
    part.item(0.0, 0.0, opts.tint(), Draw::Sign { text: text.to_owned(), font });
    part
}
fn main_sign(text: &str, mode: Mode, opts: &Opts, class: &'static str) -> Part {
    let bold = opts.font == "boldsymbol" && measured(drawn(text, mode), "Main-Bold", mode).is_some();
    let font = if bold {
        "Main-Bold"
    } else if text == "\\" || symbol(mode, text).is_none_or(|sign| !sign.ams) {
        "Main-Regular"
    } else {
        "AMS-Regular"
    };
    let classes = format!("{class} {}", match font { "Main-Bold" => "mathbf", "AMS-Regular" => "amsrm", _ => "" });
    let mut part = sign(text, font, mode, opts, opts, &classes).as_class(class);
    // A sign of a single class is not joined with the next.
    if font == "Main-Regular" && matches!(class, "bin" | "ord") && !opts.tight() && let Some(sign) = &mut part.sign {
        sign.combines = false;
    }
    part
}
fn wide_letter(c: char) -> Option<&'static str> {
    let code = c as u32;
    let latin = ["Main-Bold", "Math-Italic", "Math-BoldItalic", "Script-Regular", "", "Fraktur-Regular", "AMS-Regular", "Fraktur-Bold", "SansSerif-Regular", "SansSerif-Bold", "SansSerif-Italic", "", "Typewriter-Regular"];
    match code {
        0x1D400..0x1D6A4 => latin.get(((code - 0x1D400) / 52) as usize).copied(),
        0x1D7CE..=0x1D7FF => ["Main-Bold", "", "SansSerif-Regular", "SansSerif-Bold", "Typewriter-Regular"].get(((code - 0x1D7CE) / 10) as usize).copied(),
        _ => None,
    }.filter(|font| !font.is_empty())
}
fn text_font(family: &str, opts: &Opts) -> &'static str {
    let bold = opts.weight == "textbf";
    let slant = opts.slant == "textit";
    match (family, bold, slant) {
        ("amsrm", ..) => "AMS-Regular",
        ("textsf", true, _) => "SansSerif-Bold",
        ("textsf", _, true) => "SansSerif-Italic",
        ("textsf", ..) => "SansSerif-Regular",
        ("texttt", ..) => "Typewriter-Regular",
        (_, true, true) => "Main-BoldItalic",
        (_, true, _) => "Main-Bold",
        (_, _, true) => "Main-Italic",
        _ => "Main-Regular",
    }
}
fn ord(text: &str, mode: Mode, math: bool, opts: &Opts) -> Part {
    let has = |font: &str| measured(drawn(text, mode), font, mode).is_some();
    let by_font = mode == Mode::Math || !opts.font.is_empty();
    let set = |font: &'static str, classes: &str| sign(text, font, mode, opts, opts, &format!("ord {classes}")).as_class("ord");
    if let Some(font) = text.chars().next().and_then(wide_letter) {
        return set(font, "wide");
    }
    let wanted = if by_font { opts.font.as_str() } else { opts.family };
    if !wanted.is_empty() {
        let font = if wanted == "boldsymbol" {
            if math && has("Math-BoldItalic") { "Math-BoldItalic" } else { "Main-Bold" }
        } else if by_font {
            match wanted {
                "mathbf" => "Main-Bold",
                "textit" | "mathit" => "Main-Italic",
                "mathnormal" => "Math-Italic",
                "mathsfit" => "SansSerif-Italic",
                "mathbb" => "AMS-Regular",
                "mathcal" => "Caligraphic-Regular",
                "mathfrak" => "Fraktur-Regular",
                "mathscr" => "Script-Regular",
                "mathsf" => "SansSerif-Regular",
                "mathtt" => "Typewriter-Regular",
                _ => "Main-Regular",
            }
        } else {
            text_font(opts.family, opts)
        };
        if has(font) {
            return set(font, wanted);
        }
        if font.starts_with("Typewriter") && matches!(text, "--" | "---" | "``" | "''") {
            return loose(text.chars().map(|c| sign(c.encode_utf8(&mut [0; 4]), font, mode, opts, opts, &format!("ord {wanted}")).as_class("ord")).collect());
        }
    }
    if math {
        return set("Math-Italic", "mathnormal");
    }
    let ams = symbol(mode, text).is_some_and(|sign| sign.ams);
    set(text_font(if ams { "amsrm" } else { "textrm" }, opts), "text")
}

/// Signs of a kind next to each other are one text, where the slant of a letter no longer moves the next.
fn joined(parts: Vec<Part>) -> Vec<Part> {
    let mut out: Vec<Part> = Vec::new();
    for part in parts {
        if let (Some(Part { sign: Some(a), .. }), Some(b)) = (out.last(), &part.sign)
            && a.classes == b.classes && a.skew == b.skew && a.size == b.size && a.tint == b.tint && a.combines && b.combines
        {
            let slant = a.italic;
            let last = out.last_mut().unwrap();
            let x = last.w - slant;
            (last.h, last.d) = (last.h.max(part.h), last.d.max(part.d));
            last.w = x + part.w;
            last.sign.as_mut().unwrap().italic = b.italic;
            last.items.extend(part.moved(x, 0.0).items);
        } else {
            out.push(part);
        }
    }
    out
}

// ---- Groups ----

/// What a list stands in.
#[derive(Clone, Copy, PartialEq)]
enum Real {
    No,
    Group,
    Root,
}

fn list(nodes: &[Node], opts: &Opts, real: Real, around: [&'static str; 2]) -> Res<Vec<Part>> {
    let mut parts = Vec::new();
    for node in nodes {
        let part = build(node, opts)?;
        match part.loose {
            Some(own) => parts.extend(own),
            None => parts.push(part),
        }
    }
    let mut parts = joined(parts);
    if real == Real::No {
        return Ok(parts);
    }
    let glue = match nodes {
        [Node { kind: Kind::Sizing { size, .. }, .. }] => opts.sized(*size),
        [Node { kind: Kind::Style { style, .. }, .. }] => opts.style(*style as usize, false),
        _ => opts.clone(),
    };
    // First which signs stand between two others, then the room between them.
    let mut before: Option<usize> = None;
    let mut previous = if around[0].is_empty() { "leftmost" } else { around[0] };
    for at in 0..=parts.len() {
        let (class, space, line) = match parts.get(at) {
            Some(part) => (part.class, part.class == "space", matches!(part.ends, Some(Break::Line(_)))),
            None => (if around[1].is_empty() { "rightmost" } else { around[1] }, false, false),
        };
        if space {
            if line && real == Real::Root {
                (before, previous) = (None, "leftmost");
            }
            continue;
        }
        let mut class = class;
        if previous == "bin" && matches!(class, "rightmost" | "rel" | "close" | "punct") {
            if let Some(before) = before {
                parts[before].class = "ord";
            }
        } else if class == "bin" && matches!(previous, "leftmost" | "bin" | "open" | "rel" | "op" | "punct") {
            class = "ord";
            if let Some(part) = parts.get_mut(at) {
                part.class = "ord";
            }
        }
        (before, previous) = (Some(at), class);
    }
    let index = |class: &str| CLASSES.iter().position(|own| *own == class);
    let (mut out, mut previous) = (Vec::<Part>::new(), index(around[0]));
    let end = Part { class: around[1], ..Part::default() };
    for part in parts.into_iter().chain([end]) {
        if part.class == "space" {
            if real == Real::Root && matches!(part.ends, Some(Break::Line(_))) {
                previous = None;
            }
            out.push(part);
            continue;
        }
        let own = index(part.class);
        if let (Some(a), Some(b)) = (previous, own) {
            let mu = if part.tight { TIGHT } else { SPACES }[a][b];
            if mu > 0 {
                out.push(Part::gap(f64::from(mu) * glue.metrics().quad / 18.0));
            }
        }
        out.push(part);
        previous = own;
    }
    out.pop();
    Ok(out)
}
const ALONE: [&str; 2] = ["", ""];

fn group(nodes: &[Node], opts: &Opts) -> Res<Vec<Part>> {
    list(nodes, opts, Real::Group, ALONE)
}

/// Builds what stands at another size, for the size around it.
fn within(node: &Node, opts: &Opts, base: &Opts) -> Res<Part> {
    let part = build(node, opts)?;
    if opts.size == base.size {
        return Ok(part);
    }
    Ok(row("", vec![part], Some(opts)).scaled(opts.scale() / base.scale()))
}
fn resized(nodes: &[Node], opts: &Opts, base: &Opts) -> Res<Part> {
    let by = opts.scale() / base.scale();
    Ok(loose(list(nodes, opts, Real::No, ALONE)?.into_iter().map(|part| part.scaled(by)).collect()))
}

fn build(node: &Node, opts: &Opts) -> Res<Part> {
    let mode = node.mode;
    Ok(match &node.kind {
        Kind::Math(text) => ord(text, mode, true, opts),
        Kind::Text(text) => ord(text, mode, false, opts),
        Kind::Atom { family, text } => main_sign(text, mode, opts, family),
        Kind::Space(text) => match text.as_str() {
            "\\nobreak" => Part { ends: Some(Break::Forbid), ..Part::gap(0.0) },
            "\\allowbreak" => Part { ends: Some(Break::Allow), ..Part::gap(0.0) },
            _ if mode == Mode::Text => ord(text, mode, false, opts),
            _ => {
                let mut part = row("space", vec![main_sign(text, mode, opts, "")], Some(opts));
                part.ends = matches!(text.as_str(), "~" | "\\nobreakspace").then_some(Break::Forbid);
                part
            }
        },
        Kind::Group { body, open: true } => loose(list(body, opts, Real::No, ALONE)?),
        Kind::Group { body, .. } => row("ord", group(body, opts)?, Some(opts)),
        Kind::SupSub { base, sup, sub } => scripts(base.as_deref(), sup.as_deref(), sub.as_deref(), opts)?,
        Kind::Op { .. } => op(node, None, opts)?,
        Kind::Named { .. } => named(node, None, opts)?,
        Kind::Frac { .. } => fraction(node, opts)?,
        Kind::Root { body, index } => root(body, index.as_deref(), opts)?,
        Kind::Accent { .. } => accent(node, None, opts)?,
        Kind::Under { label, base } => {
            let inner = build(base, opts)?.whole();
            let own = stretched(label, base, opts);
            let gap = if label == "\\utilde" { 0.12 } else { 0.0 };
            row("ord", vec![stack(Foot::Top(inner.h), vec![starting(own), Stacked::Gap(gap), at(inner)], opts.align)], Some(opts))
        }
        Kind::Arrow { label, body, below } => {
            let pad = |node: &Node, own: Opts| -> Res<Part> {
                let mut part = within(node, &own.aligned(0.5), opts)?.whole();
                // The padding is half an em of the size the words are at.
                let side = if own.size == opts.size { 0.5 } else { 0.5 * own.scale() / opts.scale() };
                part = part.moved(side, 0.0);
                part.w += 2.0 * side;
                Ok(part)
            };
            let over = pad(body, opts.sup())?;
            let under = below.as_ref().map(|node| pad(node, opts.sub())).transpose()?;
            let arrow = stretched(label, body, opts);
            let high = arrow.h;
            let mut up = -AXIS - 0.5 * high - 0.111;
            if over.d > 0.25 || label == "\\xleftequilibrium" {
                up -= over.d;
            }
            // KaTeX lists them from above; the order makes no difference to where they are.
            let mut parts = vec![(at(over), up), (starting(arrow), -AXIS + 0.5 * high)];
            if let Some(under) = under {
                let down = -AXIS + under.h + 0.5 * high + 0.111;
                parts.push((at(under), down));
            }
            row("rel", vec![placed(parts, 0.5)], Some(opts))
        }
        Kind::Brace { .. } => brace(node, None, opts)?,
        Kind::Fenced { body, left, right, color } => {
            let mut inner = list(body, opts, Real::Group, ["open", "close"])?;
            let (mut h, mut d) = inner.iter().filter(|part| part.middle.is_none()).fold((0.0f64, 0.0f64), |(h, d), part| (h.max(part.h), d.max(part.d)));
            (h, d) = (h * opts.scale(), d * opts.scale());
            let fence = |delim: &str, opts: &Opts, class| if delim == "." { Ok(nothing(opts, class)) } else { between(delim, h, d, opts, class) };
            for part in &mut inner {
                if let Some((delim, own)) = part.middle.take() {
                    *part = between(&delim, h, d, &own, "")?;
                }
            }
            inner.insert(0, fence(left, opts, "open")?);
            let end = match color {
                Some(color) => fence(right, &Opts { tint: tint_of(color), ..opts.clone() }, "close")?,
                None => fence(right, opts, "close")?,
            };
            inner.push(end);
            row("inner", inner, Some(opts))
        }
        Kind::Middle(delim) if delim == "." => nothing(opts, ""),
        Kind::Middle(delim) => {
            let mut part = of_size(delim, 1, opts, "")?;
            part.middle = Some((delim.clone(), opts.clone()));
            part
        }
        Kind::Delim { delim, class, .. } if delim == "." => Part { class, ..Part::default() },
        Kind::Delim { delim, size, class } => of_size(delim, *size, opts, class)?,
        Kind::Class { class, body } => row(class, group(body, opts)?, Some(opts)),
        Kind::Bold { class, body } => {
            // A shadow of the letters makes them look bold.
            let mut part = row(class, group(body, opts)?, Some(opts));
            let more = part.items.iter().cloned().map(|item| Item { x: item.x + 0.02, y: item.y + 0.01, ..item }).collect::<Vec<_>>();
            part.items.extend(more);
            part
        }
        Kind::Style { style, reset, body } => {
            let mut own = opts.style(*style as usize, false);
            if *reset {
                own.font = String::new();
            }
            resized(body, &own, opts)?
        }
        Kind::Sizing { size, body } => resized(body, &opts.sized(*size), opts)?,
        Kind::Words { font, body } => {
            let mut own = opts.clone();
            match font.as_str() {
                "textrm" | "textnormal" => (own.family, own.font) = ("textrm", String::new()),
                "textsf" => (own.family, own.font) = ("textsf", String::new()),
                "texttt" => (own.family, own.font) = ("texttt", String::new()),
                "textbf" => (own.weight, own.font) = ("textbf", String::new()),
                "textmd" => (own.weight, own.font) = ("textmd", String::new()),
                "textit" => (own.slant, own.font) = ("textit", String::new()),
                "textup" => (own.slant, own.font) = ("textup", String::new()),
                "emph" => (own.slant, own.font) = (if opts.slant == "textit" { "textup" } else { "textit" }, String::new()),
                _ => {}
            }
            row("ord", group(body, &own)?, Some(&own))
        }
        Kind::Font { font, body } => build(body, &opts.font(font))?,
        Kind::Color { color, body } => loose(list(body, &Opts { tint: tint_of(color), ..opts.clone() }, Real::No, ALONE)?),
        Kind::Overline(body) => {
            let rule = opts.metrics().rule;
            let inner = build(body, &opts.cramp())?;
            row("ord", vec![stack(Foot::First, vec![at(inner), Stacked::Gap(3.0 * rule), at(level(opts, rule)), Stacked::Gap(rule)], opts.align)], Some(opts))
        }
        Kind::Underline(body) => {
            let rule = opts.metrics().rule;
            let inner = build(body, opts)?;
            row("ord", vec![stack(Foot::Top(inner.h), vec![Stacked::Gap(rule), at(level(opts, rule)), Stacked::Gap(3.0 * rule), at(inner)], opts.align)], Some(opts))
        }
        Kind::Phantom(body) => loose(list(body, &Opts { hidden: true, ..opts.clone() }, Real::No, ALONE)?),
        Kind::UprightPhantom(body) => {
            let mut part = row("ord", vec![build(body, &Opts { hidden: true, ..opts.clone() })?], Some(opts));
            part.w = 0.0;
            part
        }
        Kind::Rule { shift, width, height } => {
            let (w, h, up) = (opts.length(*width), opts.length(*height), shift.map_or(0.0, |shift| opts.length(shift)));
            let mut part = Part { class: "ord", tight: opts.tight(), w, h: h + up, d: -up, up: h + up, down: -up, ..Part::default() };
            if w > 0.0 && h > 0.0 {
                part.item(0.0, -up, opts.tint(), Draw::Frame { w, h, thick: 0.0, border: Tint::Hidden, back: opts.tint() });
            }
            part
        }
        Kind::Kern(size) => Part::gap(opts.length(*size)),
        Kind::Lap { side, body } => {
            let inner = build(body, opts)?.whole();
            let x = match *side { "left" => -inner.w, "right" => 0.0, _ => -inner.w / 2.0 };
            let mut part = row("ord", vec![inner], Some(opts)).moved(x, 0.0);
            part.w = 0.0;
            part
        }
        Kind::Smash { body, height, depth } => {
            let mut part = row("", vec![build(body, opts)?], None);
            if *height {
                (part.h, part.up) = (0.0, 0.0);
            }
            if *depth {
                (part.d, part.down) = (0.0, 0.0);
            }
            if *height || *depth { row("ord", vec![part], Some(opts)) } else { part }
        }
        Kind::Raise { by, body } => stack(Foot::Shift(-opts.length(*by)), vec![at(build(body, opts)?)], opts.align),
        Kind::Choice(all) => loose(list(&all[opts.level], opts, Real::No, ALONE)?),
        Kind::Centred(body) => {
            let inner = build(body, opts)?;
            let by = 0.5 * ((inner.h - AXIS) - (inner.d + AXIS));
            stack(Foot::Shift(by), vec![at(inner)], opts.align)
        }
        Kind::Enclose { label, back, border, body } => enclosed(label, back.as_deref(), border.as_deref(), body, opts)?,
        Kind::Verb { body, star } => {
            let own = opts.style(opts.level.min(1), opts.cramped);
            let signs = body.chars().map(|c| match c {
                ' ' if *star => "\u{2423}".to_owned(),
                ' ' => "\u{a0}".to_owned(),
                '~' => "\\textasciitilde".to_owned(),
                c => c.to_string(),
            }).map(|text| sign(&text, "Typewriter-Regular", mode, &own, &own, "texttt")).collect();
            row("ord", joined(signs), Some(&own)).scaled(own.scale() / opts.scale())
        }
        Kind::Either(body) => loose(list(body, opts, Real::No, ALONE)?),
        Kind::Box(body) => loose(list(body, &opts.font(""), Real::No, ALONE)?),
        Kind::Newline(size) => Part { ends: Some(Break::Line(size.map_or(0.0, |size| opts.length(size)))), ..Part::gap(0.0) },
        Kind::Array(array) => table(array, opts)?,
        Kind::Token(_) | Kind::Infix { .. } | Kind::Right { .. } | Kind::Tagged { .. } | Kind::Nothing | Kind::Size { .. } | Kind::Name(_) | Kind::Raw(_) => return Err(Wrong("out of place".into())),
    })
}

/// The room of a delimiter that is not there.
fn nothing(opts: &Opts, class: &'static str) -> Part {
    Part { class, w: 0.12 / opts.scale(), ..Part::default() }
}

fn scripts(base: Option<&Node>, sup: Option<&Node>, sub: Option<&Node>, opts: &Opts) -> Res<Part> {
    match base.map(|base| (base, &base.kind)) {
        Some((node, Kind::Op { limits: true, always, .. })) if opts.level == 0 || *always => return op(node, Some((sup, sub)), opts),
        Some((node, Kind::Named { always: true, limits, .. })) if opts.level == 0 || *limits => return named(node, Some((sup, sub)), opts),
        Some((node, Kind::Accent { base, .. })) if base.single() => return accent(node, Some((sup, sub)), opts),
        Some((node, Kind::Brace { over, .. })) if sub.is_none() == *over => return brace(node, Some((sup, sub)), opts),
        _ => {}
    }
    let built = base.map_or(Ok(Part::default()), |base| build(base, opts))?;
    let oval = matches!(base, Some(Node { kind: Kind::Op { name: Some(name), .. }, .. }) if matches!(name.as_str(), "\\oiint" | "\\oiiint"));
    let both = beside(&built, base.is_some_and(Node::single), oval, sup, sub, opts)?;
    let last = built.loose.as_ref().map_or(Some(&built), |parts| parts.last()).map_or("", |part| part.class);
    let class = if CLASSES.contains(&last) { last } else { "ord" };
    Ok(row(class, vec![built, both], Some(opts)))
}
/// What is raised and lowered at the right of a part.
fn beside(base: &Part, single: bool, oval: bool, sup: Option<&Node>, sub: Option<&Node>, opts: &Opts) -> Res<Part> {
    let metrics = opts.metrics();
    let left = opts.aligned(0.0);
    let (mut up, mut down) = (0.0, 0.0);
    let over = sup.map(|sup| {
        let own = left.sup();
        if !single {
            up = base.h - own.metrics().sup_drop * own.scale() / opts.scale();
        }
        within(sup, &own, opts).map(Part::whole)
    }).transpose()?;
    let under = sub.map(|sub| {
        let own = left.sub();
        if !single {
            down = base.d + own.metrics().sub_drop * own.scale() / opts.scale();
        }
        within(sub, &own, opts).map(Part::whole)
    }).transpose()?;
    let least = metrics.sup[if opts.level == 0 && !opts.cramped { 0 } else if opts.cramped { 2 } else { 1 }];
    let right = 0.05 / opts.scale();
    // A lowered sign goes under the slant of the letter.
    let back = match &base.sign {
        Some(sign) => -sign.italic,
        None if oval => -base.skew,
        None => 0.0,
    };
    let low = |part| Stacked::Part { part, left: back, right, start: false };
    let high = |part| Stacked::Part { part, left: 0.0, right, start: false };
    Ok(match (over, under) {
        (Some(over), Some(under)) => {
            up = f64::max(up, least).max(over.d + 0.25 * X_HEIGHT);
            down = f64::max(down, metrics.sub[1]);
            let room = 4.0 * metrics.rule;
            if (up - over.d) - (under.h - down) < room {
                down = room - (up - over.d) + under.h;
                let more = 0.8 * X_HEIGHT - (up - over.d);
                if more > 0.0 {
                    (up, down) = (up + more, down - more);
                }
            }
            placed(vec![(low(under), down), (high(over), -up)], 0.0)
        }
        (None, Some(under)) => {
            down = f64::max(down, metrics.sub[0]).max(under.h - 0.8 * X_HEIGHT);
            stack(Foot::Shift(down), vec![low(under)], 0.0)
        }
        (Some(over), None) => {
            up = f64::max(up, least).max(over.d + 0.25 * X_HEIGHT);
            stack(Foot::Shift(-up), vec![high(over)], 0.0)
        }
        (None, None) => Part::default(),
    })
}

type Scripts<'a> = Option<(Option<&'a Node>, Option<&'a Node>)>;

fn op(node: &Node, around: Scripts, opts: &Opts) -> Res<Part> {
    let Kind::Op { name, body, symbol, flat, .. } = &node.kind else { unreachable!() };
    let inner = if around.is_some() { opts.aligned(0.5) } else { opts.clone() };
    let mut slant = 0.0;
    let large = opts.level == 0 && *symbol && name.as_deref() != Some("\\smallint");
    let mut base = match (name, body) {
        (Some(name), _) if *symbol => {
            let oval = matches!(name.as_str(), "\\oiint" | "\\oiiint");
            let shown = match name.as_str() { "\\oiint" => "\\iint", "\\oiiint" => "\\iiint", name => name };
            let base = sign(shown, if large { "Size2-Regular" } else { "Size1-Regular" }, Mode::Math, opts, opts, "op").as_class("op");
            slant = base.sign.as_ref().map_or(0.0, |sign| sign.italic);
            if oval {
                let (w, h) = match (name.as_str(), large) { ("\\oiint", false) => (0.957, 0.499), ("\\oiint", true) => (1.472, 0.659), (_, false) => (1.304, 0.499), (_, true) => (1.98, 0.659) };
                let steps = mapped(&shape(&format!("{}Size{}", &name[1..], if large { 2 } else { 1 }), 0.0), |[x, y]| [x / 1000.0, y / 1000.0 - h]);
                let mut ring = Part { w, h, ..Part::default() };
                ring.item(0.0, 0.0, opts.tint(), Draw::Shape(steps));
                let mut both = placed(vec![(at(base), 0.0), (at(ring), if large { 0.08 } else { 0.0 })], opts.align).as_class("op");
                both.skew = slant;
                both
            } else {
                base
            }
        }
        (_, Some(body)) => {
            let mut parts = group(body, &inner)?;
            if parts.len() == 1 && parts[0].sign.is_some() {
                parts.remove(0).as_class("op")
            } else {
                row("op", parts, Some(opts))
            }
        }
        (name, None) => {
            let letters = name.as_deref().unwrap_or("\\").chars().skip(1).map(|c| main_sign(c.encode_utf8(&mut [0; 4]), node.mode, opts, "")).collect();
            row("op", letters, Some(opts))
        }
    };
    let oval = matches!(name.as_deref(), Some("\\oiint" | "\\oiiint"));
    let mut shift = 0.0;
    if (base.sign.is_some() || oval) && !flat {
        shift = (base.h - base.d) / 2.0 - AXIS;
        slant = base.sign.as_ref().map_or(slant, |sign| sign.italic);
    } else {
        slant = 0.0;
    }
    match around {
        Some((sup, sub)) => limits(base, sup, sub, opts, slant, shift),
        None => {
            base = base.moved(0.0, shift);
            Ok(base)
        }
    }
}
fn named(node: &Node, around: Scripts, opts: &Opts) -> Res<Part> {
    let Kind::Named { body, .. } = &node.kind else { unreachable!() };
    let plain: Vec<Node> = body.iter().map(|node| match &node.kind {
        Kind::Math(text) | Kind::Text(text) | Kind::Space(text) | Kind::Token(text) | Kind::Atom { text, .. } => Node { mode: node.mode, kind: Kind::Text(text.clone()) },
        _ => node.clone(),
    }).collect();
    let own = opts.font("mathrm");
    let mut parts = group(&plain, &own)?;
    for part in parts.iter_mut().filter(|part| part.sign.is_some()) {
        for item in &mut part.items {
            if let Draw::Sign { text, .. } = &mut item.draw {
                *text = text.replace('\u{2212}', "-").replace('\u{2217}', "*");
            }
        }
    }
    let base = row("op", parts, Some(opts));
    match around {
        Some((sup, sub)) => limits(base, sup, sub, opts, 0.0, 0.0),
        None => Ok(base),
    }
}
/// What stands over and under an operator.
fn limits(base: Part, sup: Option<&Node>, sub: Option<&Node>, opts: &Opts, slant: f64, shift: f64) -> Res<Part> {
    let metrics = opts.metrics();
    let base = row("", vec![base], None);
    let (middle, single) = (opts.aligned(0.5), sub.is_some_and(Node::single));
    let over = sup.map(|sup| within(sup, &middle.sup(), opts).map(Part::whole)).transpose()?;
    let under = sub.map(|sub| within(sub, &middle.sub(), opts).map(Part::whole)).transpose()?;
    let side = |part, left| Stacked::Part { part, left, right: 0.0, start: false };
    let above = |over: Part| {
        let gap = f64::max(metrics.op[0], metrics.op[2] - over.d);
        [Stacked::Gap(gap), side(over, slant), Stacked::Gap(metrics.op[4])]
    };
    let below = |under: Part| {
        let gap = f64::max(metrics.op[1], metrics.op[3] - under.h);
        ([Stacked::Gap(metrics.op[4]), side(under, -slant), Stacked::Gap(gap)], gap)
    };
    let lowered = under.is_some();
    let all = match (over, under) {
        (Some(over), Some(under)) => {
            let high = under.h + under.d;
            let (parts, gap) = below(under);
            let bottom = metrics.op[4] + high + gap + base.d + shift;
            stack(Foot::Bottom(bottom), parts.into_iter().chain([at(base)]).chain(above(over)).collect(), 0.5)
        }
        (None, Some(under)) => {
            let top = base.h - shift;
            stack(Foot::Top(top), below(under).0.into_iter().chain([at(base)]).collect(), 0.5)
        }
        (Some(over), None) => {
            let bottom = base.d + shift;
            stack(Foot::Bottom(bottom), [at(base)].into_iter().chain(above(over)).collect(), 0.5)
        }
        (None, None) => return Ok(base),
    };
    let mut parts = vec![all];
    if lowered && slant != 0.0 && !single {
        parts.insert(0, Part::gap(slant));
    }
    Ok(row("op", parts, Some(opts)))
}

fn fraction(node: &Node, opts: &Opts) -> Res<Part> {
    let Kind::Frac { over, under, continued, bar, thick, left, right } = &node.kind else { unreachable!() };
    let (metrics, middle) = (opts.metrics(), opts.aligned(0.5));
    let mut over = within(over, &middle.over(), opts)?.whole();
    if *continued {
        (over.h, over.d) = (over.h.max(0.85), over.d.max(0.35));
    }
    let under = within(under, &middle.under(), opts)?.whole();
    let rule = if *bar { thick.map_or(metrics.rule, |thick| opts.length(thick)) } else { 0.0 };
    let rule = if *bar && rule == 0.0 { metrics.rule } else { rule };
    let room = if *bar { rule } else { metrics.rule };
    let (mut up, clear, mut down) = match (opts.level == 0, rule > 0.0) {
        (true, true) => (metrics.num[0], 3.0 * room, metrics.denom[0]),
        (true, false) => (metrics.num[0], 7.0 * room, metrics.denom[0]),
        (false, true) => (metrics.num[1], room, metrics.denom[1]),
        (false, false) => (metrics.num[2], 3.0 * room, metrics.denom[1]),
    };
    let parts = if *bar {
        let (top, foot) = (AXIS + 0.5 * rule, AXIS - 0.5 * rule);
        up += (clear - ((up - over.d) - top)).max(0.0);
        down += (clear - (foot - (under.h - down))).max(0.0);
        vec![(at(under), down), (at(level(opts, rule)), -foot), (at(over), -up)]
    } else {
        let now = (up - over.d) - (under.h - down);
        if now < clear {
            (up, down) = (up + 0.5 * (clear - now), down + 0.5 * (clear - now));
        }
        vec![(at(under), down), (at(over), -up)]
    };
    let inner = placed(parts, 0.5);
    let size = match opts.level {
        0 => metrics.delim[0],
        3 => opts.style(2, false).metrics().delim[1],
        _ => metrics.delim[1],
    };
    let side = |delim: &Option<String>, class| match delim {
        Some(delim) => custom(delim, size, true, opts, class),
        None => Ok(nothing(opts, class)),
    };
    let (left, right) = (side(left, "open")?, if *continued { Part::default() } else { side(right, "close")? });
    Ok(row("ord", vec![left, inner, right], Some(opts)))
}

fn root(body: &Node, index: Option<&Node>, opts: &Opts) -> Res<Part> {
    let mut inner = build(body, &opts.cramp())?.whole();
    if inner.h == 0.0 {
        inner.h = X_HEIGHT;
    }
    let theta = opts.metrics().rule;
    let mut clear = theta + if opts.level == 0 { X_HEIGHT } else { theta } / 4.0;
    let least = inner.h + inner.d + clear + theta;
    const RULE: f64 = 0.04;
    // The sign.
    let own = opts.base_size();
    let (name, view, high, tall, least_wide, ahead) = match sequence("\\surd", least * own.scale(), &LARGE, &own)? {
        Delim::Small(_) => {
            let scale = if least < 1.0 { 1.0 } else if least < 1.4 { 0.7 } else { own.scale() };
            ("sqrtMain".to_owned(), 1080.0, 1.08 / scale, 1.0 / scale, 0.853, 0.833 / scale)
        }
        Delim::Large(size) => {
            let (max, scale) = (LIMITS[size], own.scale());
            (format!("sqrtSize{size}"), 1080.0 * max, (max + 0.08) / scale, max / scale, 1.02, 1.0 / scale)
        }
        Delim::Stacked => ("sqrtTall".to_owned(), (1000.0 * least).floor() + 80.0, least + 0.08, least, 0.742, 1.056),
    };
    let image = wide(Wide::Root { name, view, high }, least_wide, tall, opts);
    let depth = tall - RULE;
    if depth > inner.h + inner.d + clear {
        clear = (clear + depth - inner.h - inner.d) / 2.0;
    }
    let shift = tall - inner.h - clear - RULE;
    let back = -(inner.h + shift);
    let mut inner = row("", vec![Part::gap(ahead), inner], None);
    inner.up = 0.0;
    let all = stack(Foot::First, vec![starting(inner), Stacked::Gap(back), at(image), Stacked::Gap(RULE)], opts.align);
    let mut parts = vec![all];
    if let Some(index) = index {
        let small = within(index, &opts.style(3, false), opts)?;
        let up = 0.6 * (parts[0].h - parts[0].d);
        let mut small = stack(Foot::Shift(-up), vec![at(small)], opts.align).moved(5.0 / 18.0, 0.0);
        small.w += 5.0 / 18.0 - 10.0 / 18.0;
        parts.insert(0, small);
    }
    Ok(row("ord", parts, Some(opts)))
}

fn accent(node: &Node, around: Scripts, opts: &Opts) -> Res<Part> {
    let Kind::Accent { label, stretchy, shifty, base } = &node.kind else { unreachable!() };
    let body = build(base, &opts.aligned(0.5).cramp())?;
    let skew = if *shifty && base.single() { body.skew } else { 0.0 };
    let body = body.whole();
    let made = if *stretchy {
        let own = stretched(label, base, opts);
        let left = if skew > 0.0 { 2.0 * skew } else { 0.0 };
        stack(Foot::First, vec![at(body), Stacked::Part { part: own, left, right: 0.0, start: true }], 0.5)
    } else {
        let below = label == "\\c";
        let mut clear = if below { body.h + body.d } else { body.h.min(X_HEIGHT) };
        let (mut own, width) = if label == "\\vec" {
            let mut own = Part { w: 0.471, h: 0.714, up: 0.714, ..Part::default() };
            own.item(0.0, 0.0, opts.tint(), Draw::Shape(mapped(&shape("vec", 0.0), |[x, y]| [x / 1000.0, y / 1000.0 - 0.714])));
            (own, 0.471)
        } else {
            let part = ord(label, node.mode, false, opts);
            let italic = part.sign.as_ref().map_or(0.0, |sign| sign.italic);
            let width = part.w - italic - opts.track / opts.scale();
            (Part { w: part.w - italic, ..part }, width)
        };
        if below {
            clear += own.d;
        }
        if label == "\\textcircled" {
            clear = body.h;
            own = own.moved(skew, 0.2);
        } else {
            own = own.moved(skew - width / 2.0, 0.0);
            own.w = 0.0;
        }
        stack(Foot::First, vec![at(body), Stacked::Gap(-clear), at(own)], 0.5)
    };
    let own = row("ord", vec![made], Some(opts));
    let Some((sup, sub)) = around else { return Ok(own) };
    // The scripts stand where they would without the accent.
    let plain = build(base, opts)?;
    let both = beside(&plain, base.single(), false, sup, sub, opts)?;
    Ok(row("ord", vec![own, both], Some(opts)))
}

fn stretched(label: &str, base: &Node, opts: &Opts) -> Part {
    let label = &label[1..];
    let hat = matches!(label, "widehat" | "widecheck");
    if !hat && !matches!(label, "widetilde" | "utilde") {
        let image = &DATA.images[label];
        return wide(Wide::Arrow { label: label.into() }, image.width, image.height / 1000.0, opts);
    }
    let count = match &base.kind { Kind::Group { body, .. } => body.len(), _ => 1 };
    let step = match count { 0 | 1 => 0, 2 | 3 => 1, 4 | 5 => 2, _ => 3 };
    let (view, high) = if hat {
        [([1062.0, 239.0], 0.24), ([2364.0, 300.0], 0.3), ([2364.0, 360.0], 0.3), ([2364.0, 420.0], 0.42)][step]
    } else {
        [([600.0, 260.0], 0.26), ([1033.0, 286.0], 0.286), ([2339.0, 306.0], 0.3), ([2340.0, 312.0], 0.34)][step]
    };
    let name = format!("{}{}", if hat { label } else { "tilde" }, step + 1);
    wide(Wide::Accent { name, view, high }, 0.0, high, opts)
}

fn brace(node: &Node, around: Scripts, opts: &Opts) -> Res<Part> {
    let Kind::Brace { label, over, base } = &node.kind else { unreachable!() };
    let (middle, class) = (opts.aligned(0.5), "inner");
    let body = build(base, &middle.base_style(0))?.whole();
    let own = stretched(label, base, opts);
    let high = own.h;
    let mut all = if *over {
        stack(Foot::First, vec![at(body), Stacked::Gap(0.1), starting(own)], 0.5)
    } else {
        stack(Foot::Bottom(body.d + 0.1 + high), vec![starting(own), Stacked::Gap(0.1), at(body)], 0.5)
    };
    if let Some((sup, sub)) = around {
        let note = match (sup, sub) {
            (Some(sup), _) => within(sup, &middle.sup(), opts)?,
            (_, Some(sub)) => within(sub, &middle.sub(), opts)?,
            _ => Part::default(),
        }.whole();
        let own = row(class, vec![all], Some(opts));
        all = if *over {
            stack(Foot::First, vec![at(own), Stacked::Gap(0.2), at(note)], 0.5)
        } else {
            stack(Foot::Bottom(own.d + 0.2 + note.h + note.d), vec![at(note), Stacked::Gap(0.2), at(own)], 0.5)
        };
    }
    Ok(row(class, vec![all], Some(opts)))
}

fn enclosed(label: &str, back: Option<&str>, border: Option<&str>, body: &Node, opts: &Opts) -> Res<Part> {
    let (single, rule) = (body.single(), opts.metrics().rule);
    let mut inner = row("", vec![build(body, opts)?], Some(opts));
    let (h, d) = (inner.h, inner.d);
    let cancel = label.ends_with("cancel");
    let pad = match label { "sout" => 0.0, "angl" => 0.03889, _ if cancel => if single { 0.0 } else { 0.2 }, _ => 0.3 };
    inner = inner.moved(pad, 0.0);
    inner.w += 2.0 * pad;
    let (own, down) = match label {
        "sout" => (wide(Wide::Line { thick: 0.08, dashed: false }, 0.0, rule / opts.scale(), opts), -0.5 * X_HEIGHT),
        "angl" => {
            let foot = (0.25 - d).max(0.0);
            let high = h + d + 4.0 * rule + foot;
            (wide(Wide::Angle { h: high, thick: rule }, 0.0, high, opts), d + foot)
        }
        _ if cancel => {
            let more = if single { 0.2 } else { 0.0 };
            let high = h + d + 2.0 * more;
            (wide(Wide::Cancel { h: high, up: label != "bcancel", down: label != "cancel" }, 0.0, high, opts), d + more)
        }
        _ => {
            let more = 0.3 + if label == "colorbox" { 0.0 } else { 0.04 };
            let high = h + d + 2.0 * more;
            let thick = if label == "colorbox" { 0.0 } else { 0.04 };
            let edge = border.map_or(opts.tint(), tint_of);
            (wide(Wide::Frame { h: high, thick, border: edge, back: back.map_or(Tint::Hidden, tint_of) }, 0.0, high, opts), d + more)
        }
    };
    let mut all = if back.is_some() {
        placed(vec![(at(own), down), (at(inner), 0.0)], opts.align)
    } else {
        placed(vec![(at(inner), 0.0), (at(own), down)], opts.align)
    };
    if cancel {
        all = all.high(h, d);
    }
    let mut out = row("ord", vec![all], Some(opts));
    if cancel && !single {
        out = out.moved(-0.2, 0.0);
        out.w -= 0.4;
    }
    Ok(out)
}

// ---- Delimiters ----

#[derive(Clone, Copy, Debug)]
enum Delim {
    /// A letter of the style with this number.
    Small(usize),
    Large(usize),
    Stacked,
}
const LARGE: [Delim; 8] = [Delim::Small(3), Delim::Small(2), Delim::Small(1), Delim::Large(1), Delim::Large(2), Delim::Large(3), Delim::Large(4), Delim::Stacked];
const ALWAYS: [Delim; 4] = [Delim::Small(3), Delim::Small(2), Delim::Small(1), Delim::Stacked];
const LIMITS: [f64; 5] = [0.0, 1.2, 1.8, 2.4, 3.0];
const SIZES: [&str; 5] = ["Main-Regular", "Size1-Regular", "Size2-Regular", "Size3-Regular", "Size4-Regular"];

fn high(delim: &str, font: &str) -> Res<f64> {
    measured(drawn(delim, Mode::Math), font, Mode::Math).map(|[d, h, ..]| d + h).ok_or_else(|| Wrong(format!("no {delim} in {font}")))
}
/// The first of them that is high enough.
fn sequence(delim: &str, height: f64, of: &[Delim], opts: &Opts) -> Res<Delim> {
    for kind in &of[(3 - opts.level).min(2)..] {
        let own = match kind {
            Delim::Small(level) => high(delim, SIZES[0])? * opts.base_style(*level).scale(),
            Delim::Large(size) => high(delim, SIZES[*size])?,
            Delim::Stacked => break,
        };
        if own > height {
            return Ok(*kind);
        }
    }
    Ok(of[of.len() - 1])
}
fn plain(delim: &str) -> &str {
    match delim {
        "<" | "\\lt" | "\u{27e8}" => "\\langle",
        ">" | "\\gt" | "\u{27e9}" => "\\rangle",
        other => other,
    }
}
const NEVER_STACKED: [&str; 4] = ["\\langle", "\\rangle", "/", "\\backslash"];
const LARGE_STACKED: [&str; 21] = [
    "(", "\\lparen", ")", "\\rparen", "[", "\\lbrack", "]", "\\rbrack", "\\{", "\\lbrace", "\\}", "\\rbrace", "\\lfloor", "\\rfloor", "\u{230a}", "\u{230b}", "\\lceil", "\\rceil", "\u{2308}", "\u{2309}", "\\surd",
];

/// At a style of the plain size, in the middle of the line if wanted.
fn small(delim: &str, size: usize, level: usize, middle: bool, opts: &Opts, class: &'static str) -> Part {
    let own = opts.base_style(level);
    let part = sign(delim, SIZES[size], Mode::Math, opts, &own, "");
    let mut part = row(class, vec![part], Some(opts)).scaled(own.scale() / opts.scale());
    if middle {
        let shift = (1.0 - opts.scale() / own.scale()) * AXIS;
        part = part.moved(0.0, shift * own.scale() / opts.scale());
        part.h -= shift;
        part.d += shift;
    }
    part
}
fn of_size(delim: &str, size: usize, opts: &Opts, class: &'static str) -> Res<Part> {
    let delim = plain(delim);
    if NEVER_STACKED.contains(&delim) || LARGE_STACKED.contains(&delim) {
        return Ok(small(delim, size, 1, false, opts, class));
    }
    stacked(delim, LIMITS[size], false, opts, class)
}
fn custom(delim: &str, height: f64, middle: bool, opts: &Opts, class: &'static str) -> Res<Part> {
    let delim = plain(delim);
    let kinds = if NEVER_STACKED.contains(&delim) { &LARGE[..7] } else if LARGE_STACKED.contains(&delim) { &LARGE[..] } else { &ALWAYS[..] };
    match sequence(delim, height, kinds, opts)? {
        Delim::Small(level) => Ok(small(delim, 0, level, middle, opts, class)),
        Delim::Large(size) => Ok(small(delim, size, 1, middle, opts, class)),
        Delim::Stacked => stacked(delim, height, middle, opts, class),
    }
}
/// As high as what it stands beside.
fn between(delim: &str, h: f64, d: f64, opts: &Opts, class: &'static str) -> Res<Part> {
    let axis = AXIS * opts.scale();
    let most = (h - axis).max(d + axis);
    custom(delim, (most / 500.0 * 901.0).max(2.0 * most - 0.5), true, opts, class)
}

/// Made of an upper and a lower end and as much between them as it takes.
fn stacked(delim: &str, height: f64, middle: bool, opts: &Opts, class: &'static str) -> Res<Part> {
    const SMALL: &str = "Size1-Regular";
    const BIG: &str = "Size4-Regular";
    // The ends, what is repeated, what is in the middle, the font, and the shape that has it all in one.
    let (top, repeat, foot, centre, font, whole) = match delim {
        "\\uparrow" => (delim, "\u{23d0}", "\u{23d0}", None, SMALL, None),
        "\\Uparrow" => (delim, "\u{2016}", "\u{2016}", None, SMALL, None),
        "\\downarrow" => ("\u{23d0}", "\u{23d0}", delim, None, SMALL, None),
        "\\Downarrow" => ("\u{2016}", "\u{2016}", delim, None, SMALL, None),
        "\\updownarrow" => ("\\uparrow", "\u{23d0}", "\\downarrow", None, SMALL, None),
        "\\Updownarrow" => ("\\Uparrow", "\u{2016}", "\\Downarrow", None, SMALL, None),
        "|" | "\\lvert" | "\\rvert" | "\\vert" => (delim, "\u{2223}", delim, None, SMALL, Some(("vert", 0.333))),
        "\\|" | "\\lVert" | "\\rVert" | "\\Vert" => (delim, "\u{2225}", delim, None, SMALL, Some(("doublevert", 0.556))),
        "[" | "\\lbrack" => ("\u{23a1}", "\u{23a2}", "\u{23a3}", None, BIG, Some(("lbrack", 0.667))),
        "]" | "\\rbrack" => ("\u{23a4}", "\u{23a5}", "\u{23a6}", None, BIG, Some(("rbrack", 0.667))),
        "\\lfloor" | "\u{230a}" => ("\u{23a2}", "\u{23a2}", "\u{23a3}", None, BIG, Some(("lfloor", 0.667))),
        "\\lceil" | "\u{2308}" => ("\u{23a1}", "\u{23a2}", "\u{23a2}", None, BIG, Some(("lceil", 0.667))),
        "\\rfloor" | "\u{230b}" => ("\u{23a5}", "\u{23a5}", "\u{23a6}", None, BIG, Some(("rfloor", 0.667))),
        "\\rceil" | "\u{2309}" => ("\u{23a4}", "\u{23a5}", "\u{23a5}", None, BIG, Some(("rceil", 0.667))),
        "(" | "\\lparen" => ("\u{239b}", "\u{239c}", "\u{239d}", None, BIG, Some(("lparen", 0.875))),
        ")" | "\\rparen" => ("\u{239e}", "\u{239f}", "\u{23a0}", None, BIG, Some(("rparen", 0.875))),
        "\\{" | "\\lbrace" => ("\u{23a7}", "\u{23aa}", "\u{23a9}", Some("\u{23a8}"), BIG, None),
        "\\}" | "\\rbrace" => ("\u{23ab}", "\u{23aa}", "\u{23ad}", Some("\u{23ac}"), BIG, None),
        "\\lgroup" | "\u{27ee}" => ("\u{23a7}", "\u{23aa}", "\u{23a9}", None, BIG, None),
        "\\rgroup" | "\u{27ef}" => ("\u{23ab}", "\u{23aa}", "\u{23ad}", None, BIG, None),
        "\\lmoustache" | "\u{23b0}" => ("\u{23a7}", "\u{23aa}", "\u{23ad}", None, BIG, None),
        "\\rmoustache" | "\u{23b1}" => ("\u{23ab}", "\u{23aa}", "\u{23a9}", None, BIG, None),
        _ => return Err(Wrong(format!("{delim} does not grow"))),
    };
    let (over, step, under) = (high(top, font)?, high(repeat, font)?, high(foot, font)?);
    let (in_middle, times) = match centre {
        Some(centre) => (high(centre, font)?, 2.0),
        None => (0.0, 1.0),
    };
    let least = over + under + in_middle;
    let count = ((height - least) / (times * step)).ceil().max(0.0);
    let real = least + count * times * step;
    let axis = if middle { AXIS * opts.scale() } else { AXIS };
    let own = opts.base_style(1);
    let parts = if let Some((name, w)) = whole {
        let total = (real * 1000.0).round();
        let steps = mapped(&shape(&format!("tall-{name}"), ((real - over - under) * 1000.0).round()), |[x, y]| [x / 1000.0, (y - total) / 1000.0]);
        let mut part = Part { w, h: total / 1000.0, ..Part::default() };
        part.item(0.0, 0.0, opts.tint(), Draw::Shape(steps));
        vec![at(part)]
    } else {
        const LAP: f64 = 0.008;
        let end = |text| at(sign(text, font, Mode::Math, &own, &own, ""));
        let inner = (real - least) / times + 2.0 * LAP;
        let between = || {
            let code = repeat.chars().next().map_or(0, |c| c as u32).to_string();
            let w = DATA.metrics["Size4-Regular"].get(&code).or_else(|| DATA.metrics["Size1-Regular"].get(&code)).map_or(0.0, |own| own[4]);
            let mut part = Part { w, h: inner, ..Part::default() };
            let bars: &[(f64, f64)] = match repeat { "\u{23aa}" => &[(0.384, 0.12)], "\u{2016}" => &[(0.257, 0.043), (0.478, 0.043)], _ => &[(0.312, 0.043)] };
            for (x, w) in bars {
                part.item(0.0, 0.0, opts.tint(), Draw::Shape(Rc::new(rect(*x, -inner, *w, inner))));
            }
            at(part)
        };
        let mut parts = vec![end(foot), Stacked::Gap(-LAP), between(), Stacked::Gap(-LAP)];
        if let Some(centre) = centre {
            parts.extend([end(centre), Stacked::Gap(-LAP), between(), Stacked::Gap(-LAP)]);
        }
        parts.push(end(top));
        parts
    };
    let all = stack(Foot::Bottom(real / 2.0 - axis), parts, opts.align);
    Ok(row(class, vec![row("", vec![all], Some(&own))], Some(opts)).scaled(own.scale() / opts.scale()))
}

// ---- Tables ----

fn table(array: &Array, opts: &Opts) -> Res<Part> {
    const PT: f64 = 0.1;
    const RULE: f64 = 0.04;
    let between = if array.separation == Separation::Small { 0.2778 * opts.style(2, false).scale() / opts.scale() } else { 5.0 * PT };
    let skip = array.stretch * 12.0 * PT;
    let (strut_up, strut_down) = (0.7 * skip, 0.3 * skip);
    let count = array.rows.iter().map(Vec::len).max().unwrap_or(0);
    let align = |at: usize| array.columns.iter().filter_map(|column| match column { Column::Align { to, .. } => Some(*to), _ => None }).nth(at).unwrap_or(0.5);
    let (mut total, mut lines, mut rows) = (0.0, Vec::new(), Vec::new());
    let ruled = |total: &mut f64, lines: &mut Vec<(f64, bool)>, at: usize| for (n, dashed) in array.lines.get(at).into_iter().flatten().enumerate() {
        if n > 0 {
            *total += 0.25;
        }
        lines.push((*total, *dashed));
    };
    ruled(&mut total, &mut lines, 0);
    for (r, row) in array.rows.iter().enumerate() {
        let (mut h, mut d) = (strut_up, strut_down);
        let cells = row.iter().enumerate().map(|(c, cell)| build(cell, &opts.aligned(align(c))).map(Part::whole)).collect::<Res<Vec<_>>>()?;
        for cell in &cells {
            (h, d) = (h.max(cell.h), d.max(cell.d));
        }
        let mut gap = 0.0;
        if let Some(size) = array.gaps.get(r).copied().flatten() {
            gap = opts.length(size);
            if gap > 0.0 {
                d = d.max(gap + strut_down);
                gap = 0.0;
            }
        }
        if array.jot && r + 1 < array.rows.len() {
            d += 3.0 * PT;
        }
        total += h;
        rows.push((cells, h, d, total));
        total += d + gap;
        ruled(&mut total, &mut lines, r + 1);
    }
    let offset = total / 2.0 + AXIS;
    let mut tags = Vec::new();
    if array.tags.iter().any(|tag| !matches!(tag, Tag::None)) {
        let mut number = 0;
        for ((_, h, d, pos), tag) in rows.iter().zip(&array.tags) {
            let part = match tag {
                Tag::None => Part::default(),
                Tag::Number => {
                    number += 1;
                    row("", format!("({number})").chars().map(|c| sign(c.encode_utf8(&mut [0; 4]), "Main-Regular", Mode::Text, opts, opts, "")).collect(), Some(opts))
                }
                Tag::Own(nodes) => row("", group(nodes, &opts.aligned(0.0))?, Some(opts)),
            };
            tags.push((at(part.high(*h, *d)), pos - offset));
        }
    }
    let (mut parts, mut column, mut c) = (Vec::new(), 0, 0);
    while c < count || column < array.columns.len() {
        let mut first = true;
        while let Some(Column::Line { dashed }) = array.columns.get(column) {
            if !first {
                parts.push(Part::gap(0.2).as_class(""));
            }
            let mut line = Part { h: total - (total - offset), d: total - offset, ..Part::default() };
            (line.up, line.down) = (line.h, line.d);
            line.item(0.0, total - offset, opts.tint(), Draw::Upright { h: total, thick: RULE, dashed: *dashed });
            parts.push(line);
            column += 1;
            first = false;
        }
        if c >= count {
            column += 1;
            c += 1;
            continue;
        }
        let (to, before, after) = match array.columns.get(column) {
            Some(Column::Align { to, before, after }) => (*to, before.unwrap_or(between), after.unwrap_or(between)),
            _ => (0.5, between, between),
        };
        if c > 0 || array.outside {
            parts.push(Part { w: before, ..Part::default() });
        }
        let cells = rows.iter_mut().filter_map(|(cells, h, d, pos)| {
            let cell = cells.get_mut(c)?;
            Some((at(std::mem::take(cell).high(*h, *d)), *pos - offset))
        }).collect();
        parts.push(placed(cells, to));
        if c + 1 < count || array.outside {
            parts.push(Part { w: after, ..Part::default() });
        }
        c += 1;
        column += 1;
    }
    let mut body = row("", parts, None);
    if !lines.is_empty() {
        let mut all = vec![(starting(body), 0.0)];
        for (pos, dashed) in lines.into_iter().rev() {
            all.push((at(wide(Wide::Line { thick: RULE, dashed }, 0.0, RULE, opts)), pos - offset));
        }
        body = placed(all, opts.align);
    }
    if tags.is_empty() {
        return Ok(row("ord", vec![body], Some(opts)));
    }
    let mut tag = row("", vec![placed(tags, 0.0)], Some(opts));
    tag.tag = true;
    Ok(loose(vec![body, tag]))
}

// ---- The whole ----

/// A formula: lines of parts that stay in one piece, and what stands at its right edge.
#[derive(Debug, Default)]
pub struct Laid {
    pub lines: Vec<Vec<Part>>,
    /// The room over each line.
    pub gaps: Vec<f64>,
    pub tag: Option<Part>,
}

/// A part with the line it stands in around it.
fn based(parts: Vec<Part>) -> Part {
    let mut part = row("", parts, None);
    let (up, down) = line("Main-Regular");
    (part.up, part.down) = (part.up.max(part.h).max(up), part.down.max(part.d).max(down));
    part
}

pub fn lay(tree: &[Node], display: bool, track: f64) -> Res<Laid> {
    let opts = Opts {
        level: usize::from(!display), cramped: false, size: 6, text_size: 6, tint: Tint::Own, hidden: false, font: String::new(), family: "", weight: "", slant: "", align: if display { 0.5 } else { 0.0 }, track,
    };
    let (tree, tag) = match tree {
        [Node { kind: Kind::Tagged { body, tag }, .. }] => (&body[..], Some(tag)),
        _ => (tree, None),
    };
    let mut parts = list(tree, &opts, Real::Root, ALONE)?;
    let mut laid = Laid { lines: vec![Vec::new()], gaps: vec![0.0], tag: None };
    if let Some(tag) = tag {
        laid.tag = Some(based(group(tag, &opts)?));
    } else if parts.len() == 2 && parts[1].tag {
        laid.tag = parts.pop().map(|part| based(vec![part]));
    }
    let (mut now, mut parts) = (Vec::new(), parts.into_iter().peekable());
    while let Some(part) = parts.next() {
        if let Some(Break::Line(gap)) = part.ends {
            if !now.is_empty() {
                laid.lines.last_mut().unwrap().push(based(std::mem::take(&mut now)));
            }
            laid.lines.push(Vec::new());
            laid.gaps.push(gap);
            continue;
        }
        let ends = matches!(part.class, "bin" | "rel") || part.ends == Some(Break::Allow);
        now.push(part);
        if !ends {
            continue;
        }
        let mut stays = false;
        while let Some(space) = parts.next_if(|part| part.class == "space" && !matches!(part.ends, Some(Break::Line(_)))) {
            stays |= space.ends == Some(Break::Forbid);
            now.push(space);
        }
        if !stays {
            laid.lines.last_mut().unwrap().push(based(std::mem::take(&mut now)));
        }
    }
    if !now.is_empty() {
        laid.lines.last_mut().unwrap().push(based(now));
    }
    Ok(laid)
}
