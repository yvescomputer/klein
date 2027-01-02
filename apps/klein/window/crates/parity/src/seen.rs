//! What a window shows, in one form for both sides: read from Electron's layout or from Hayai's tree.

use hayai::{Rect, testing::Picture};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Kind {
    /// Words on screen.
    Text,
    /// Something to press, type in or choose.
    Control,
    /// Something with a name that only holds others: a region, a dialog, a list.
    Group,
    Icon,
    /// A box with a fill, a border or a shadow.
    Box,
}

/// How Electron's stylesheet sets it. Hayai's tree does not tell, so there it is None and the pictures decide.
#[derive(Clone, Debug)]
pub struct Css {
    /// Red, green and blue from 0 to 255, alpha from 0 to 1 with the opacity of everything around it.
    pub color: [f32; 4],
    pub size: f32,
    pub weight: f32,
    pub line: f32,
}

#[derive(Clone, Debug)]
pub struct Item {
    pub kind: Kind,
    /// The ARIA role, or what comes closest.
    pub role: String,
    pub name: String,
    /// Words that the other side may have in its name and this one not, or the other way round: code and links in the middle of a
    /// text, and what is hidden in a control.
    pub holes: Vec<String>,
    /// In logical pixels of the window.
    pub rect: Rect,
    /// The part of it that nothing cuts off.
    pub seen: Rect,
    /// Where its letters are, cut the same way.
    pub ink: Rect,
    /// Places in `ink` where something else is.
    pub others: Vec<Rect>,
    /// What to call it in a report, next to its name: the class in Electron.
    pub class: String,
    /// It is there, but cannot be seen.
    pub hidden: bool,
    /// Something lies over it, so that the picture does not show it.
    pub covered: bool,
    /// A text field, whose cursor may be in the picture or not.
    pub field: bool,
    /// It never looks the same twice.
    pub moving: bool,
    pub css: Option<Css>,
    /// A control that a `<label>` may name. The layouts of Electron don't say which one does, so `name` is only what is in it.
    pub labelled: bool,
}

/// A window at one moment.
pub struct Shot {
    pub size: (f32, f32),
    pub items: Vec<Item>,
    pub picture: Picture,
}

impl Shot {
    /// Physical pixels per logical one.
    pub fn scale(&self) -> f32 {
        self.picture.w as f32 / self.size.0
    }
}

pub fn cut(a: Rect, b: Rect) -> Rect {
    let (x, y) = (a.x.max(b.x), a.y.max(b.y));
    Rect { x, y, w: ((a.x + a.w).min(b.x + b.w) - x).max(0.0), h: ((a.y + a.h).min(b.y + b.h) - y).max(0.0) }
}
pub fn around(a: Rect, b: Rect) -> Rect {
    let (x, y) = (a.x.min(b.x), a.y.min(b.y));
    Rect { x, y, w: (a.x + a.w).max(b.x + b.w) - x, h: (a.y + a.h).max(b.y + b.h) - y }
}
pub fn area(r: Rect) -> f32 {
    r.w * r.h
}
pub fn middle(r: Rect) -> (f32, f32) {
    (r.x + r.w / 2.0, r.y + r.h / 2.0)
}
pub fn grown(r: Rect, by: f32) -> Rect {
    Rect { x: r.x - by, y: r.y - by, w: r.w + 2.0 * by, h: r.h + 2.0 * by }
}
pub fn apart(a: Rect, b: Rect) -> f32 {
    let (a, b) = (middle(a), middle(b));
    (a.0 - b.0).hypot(a.1 - b.1)
}
/// How much of both the part they share is, 0 to 1.
pub fn overlap(a: Rect, b: Rect) -> f32 {
    let both = area(cut(a, b));
    both / (area(a) + area(b) - both).max(0.01)
}

/// Words to compare by. Where spaces and line breaks go is up to the layout.
pub fn key(s: &str) -> String {
    s.chars().filter(|c| !c.is_whitespace() && !matches!(c, '\u{200b}' | '\u{feff}' | '\u{ad}')).collect()
}
/// The same with every number as one sign, because running times go on between two pictures.
pub fn without_numbers(s: &str) -> String {
    let mut out = String::new();
    for c in s.chars() {
        if !c.is_ascii_digit() {
            out.push(c);
        } else if !out.ends_with('#') {
            out.push('#');
        }
    }
    out
}
