//! The invisible text over a page's drawing: where each run lies, which letter is under the pointer, and what is selected or
//! found. Places are in the page's own pixels, those at 100 %.

use std::cell::{OnceCell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;

use hayai::*;
use klein_app::{App, PdfText};
use klein_model::document_links::{DocumentMatch, PageText, repair_text};

/// A run of text on a page.
pub struct Run {
    pub words: String,
    eol: bool,
    /// Its upper left corner before it is turned.
    at: (f32, f32),
    /// How long it is, and how high its letters are.
    size: (f32, f32),
    /// In radians, clockwise.
    turned: f32,
    /// Where each letter begins, as a part of its length.
    carets: OnceCell<Vec<(usize, f32)>>,
}

impl Run {
    /// The box around the letters from one byte to another.
    fn part(&self, from: usize, to: usize) -> Rect {
        let (a, b) = (self.along(from) * self.size.0, self.along(to) * self.size.0);
        let (sin, cos) = self.turned.sin_cos();
        let corners = [(a, 0.0), (b, 0.0), (a, self.size.1), (b, self.size.1)].map(|(x, y)| (self.at.0 + x * cos - y * sin, self.at.1 + x * sin + y * cos));
        let edge = |of: fn(&(f32, f32)) -> f32, pick: fn(f32, f32) -> f32| corners.iter().map(of).reduce(pick).unwrap_or_default();
        let (left, top) = (edge(|c| c.0, f32::min), edge(|c| c.1, f32::min));
        Rect { x: left, y: top, w: edge(|c| c.0, f32::max) - left, h: edge(|c| c.1, f32::max) - top }
    }
    fn whole(&self) -> Rect {
        self.part(0, self.words.len())
    }
    fn along(&self, byte: usize) -> f32 {
        if byte >= self.words.len() {
            return 1.0;
        }
        match self.carets.get() {
            Some(all) => all.iter().rev().find(|(at, _)| *at <= byte).map_or(0.0, |(_, x)| *x),
            // Not drawn yet: letters are about as wide as each other.
            None => byte as f32 / self.words.len().max(1) as f32,
        }
    }
    /// The byte nearest to a place.
    fn near(&self, x: f32, y: f32) -> usize {
        let (sin, cos) = self.turned.sin_cos();
        let along = ((x - self.at.0) * cos + (y - self.at.1) * sin) / self.size.0.max(0.01);
        let bytes = self.words.char_indices().map(|(at, _)| at).chain([self.words.len()]);
        bytes.min_by(|a, b| (self.along(*a) - along).abs().total_cmp(&(self.along(*b) - along).abs())).unwrap_or(0)
    }
}

/// The text of one page.
pub struct Words {
    pub runs: Vec<Run>,
}

impl Words {
    /// As the text layer of pdf.js places it.
    fn new(text: &PdfText) -> Words {
        let m = text.transform;
        let scale = m[0].hypot(m[1]);
        let runs = text.items.iter().map(|item| {
            let t = item.transform;
            let along = (m[0] * t[0] + m[2] * t[1], m[1] * t[0] + m[3] * t[1]);
            let up = (m[0] * t[2] + m[2] * t[3], m[1] * t[2] + m[3] * t[3]);
            let foot = (m[0] * t[4] + m[2] * t[5] + m[4], m[1] * t[4] + m[3] * t[5] + m[5]);
            let style = text.styles.get(&item.font_name);
            let vertical = style.is_some_and(|style| style.vertical);
            let turned = along.1.atan2(along.0) + if vertical { std::f64::consts::FRAC_PI_2 } else { 0.0 };
            let high = up.0.hypot(up.1);
            // How much of a letter stands over the line it is written on, in the fonts pdf.js measures with.
            let above = high * 0.8;
            let long = if vertical { item.height } else { item.width } * scale;
            Run {
                // Mended where the PDF misencodes umlauts, for selecting, quoting and find alike.
                words: repair_text(&item.str),
                eol: item.has_eol,
                at: ((foot.0 + above * turned.sin()) as f32, (foot.1 - above * turned.cos()) as f32),
                size: (long as f32, high as f32),
                turned: turned as f32,
                carets: OnceCell::new(),
            }
        });
        Words { runs: runs.collect() }
    }
    pub fn page_text(&self) -> PageText {
        PageText { items: self.runs.iter().map(|run| run.words.clone()).collect(), eol: self.runs.iter().map(|run| run.eol).collect() }
    }
    /// The run a place is on.
    pub fn on(&self, x: f32, y: f32) -> bool {
        self.runs.iter().any(|run| !run.words.is_empty() && holds(run.whole(), x, y))
    }
    /// The letter a place is nearest to: on its line if there is one, or else at the end of what is above.
    pub fn place(&self, x: f32, y: f32) -> Option<(usize, usize)> {
        let all = || self.runs.iter().enumerate().filter(|(_, run)| !run.words.is_empty());
        let aside = |run: &Run| {
            let at = run.whole();
            (at.x - x).max(x - at.x - at.w).max(0.0)
        };
        let level = all().filter(|(_, run)| (run.whole().y..run.whole().y + run.whole().h).contains(&y));
        if let Some((item, run)) = level.min_by(|a, b| aside(a.1).total_cmp(&aside(b.1))) {
            return Some((item, run.near(x, y)));
        }
        let above = all().filter(|(_, run)| run.whole().y + run.whole().h <= y);
        // The lowest line over it, and the last run in that.
        let over = above.max_by(|a, b| (a.1.whole().y + a.1.whole().h).total_cmp(&(b.1.whole().y + b.1.whole().h)));
        match over {
            Some((item, run)) => Some((item, run.words.len())),
            None => all().next().map(|(item, _)| (item, 0)),
        }
    }
    /// The word around a place, as a double click takes it.
    fn word(&self, item: usize, byte: usize) -> (usize, usize) {
        let words = &self.runs[item].words;
        let byte = byte.min(words.len());
        let part = |c: char| c.is_alphanumeric() || c == '_' || c == '\'';
        let Some(first) = words[byte..].chars().next().filter(|c| part(*c)).or_else(|| words[..byte].chars().next_back()) else { return (byte, byte) };
        let same = |c: char| part(c) == part(first) && c.is_whitespace() == first.is_whitespace();
        let start = words[..byte].char_indices().rev().take_while(|(_, c)| same(*c)).last().map_or(byte, |(at, _)| at);
        let end = words[byte..].char_indices().find(|(_, c)| !same(*c)).map_or(words.len(), |(at, _)| byte + at);
        (start, end)
    }
}

/// A place in the document, in reading order.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
pub struct Place {
    /// From 1.
    pub page: usize,
    pub item: usize,
    pub byte: usize,
}

pub fn holds(at: Rect, x: f32, y: f32) -> bool {
    (at.x..at.x + at.w).contains(&x) && (at.y..at.y + at.h).contains(&y)
}

/// What is taken at once: by clicking once, twice or three times.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Grain {
    Letter,
    Word,
    Run,
}

/// Selected text, from where it began to where the pointer is.
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Selected {
    pub anchor: Place,
    pub head: Place,
    pub grain: Grain,
}

/// The text of the pages that were needed, read once each.
pub struct Texts {
    app: App,
    id: String,
    pages: RefCell<HashMap<usize, Option<Rc<Words>>>>,
    /// Goes up with every page that is there.
    read: Signal<u64>,
}

impl PartialEq for Texts {
    fn eq(&self, other: &Self) -> bool {
        self.id == other.id
    }
}

impl Texts {
    pub fn new(app: App, id: &str) -> Rc<Texts> {
        Rc::new(Texts { app, id: id.to_owned(), pages: RefCell::default(), read: signal(0) })
    }
    /// A page's text once it has been read. Whoever asks in an effect hears when it is.
    pub fn get(&self, page: usize) -> Option<Rc<Words>> {
        self.read.get();
        self.pages.borrow().get(&page).cloned().flatten()
    }
    pub fn now(&self, page: usize) -> Option<Rc<Words>> {
        self.pages.borrow().get(&page).cloned().flatten()
    }
    /// Reads it, unless that has been done.
    pub fn want(self: &Rc<Self>, page: usize, done: impl FnOnce() + 'static) {
        if self.now(page).is_some() {
            return done();
        }
        let own = self.clone();
        self.pages.borrow_mut().entry(page).or_default();
        self.app.pdf_text(&self.id, page).then(move |text| {
            if let Ok(text) = text
                && own.now(page).is_none()
            {
                own.pages.borrow_mut().insert(page, Some(Rc::new(Words::new(&text))));
                own.read.update(|n| *n += 1);
            }
            done();
        });
    }

    /// From its first to its last letter; nothing if that is none.
    pub fn range(&self, of: &Selected) -> Option<(Place, Place)> {
        let (from, to) = (of.anchor.min(of.head), of.anchor.max(of.head));
        let wide = |place: Place, last: bool| {
            let Some(words) = self.now(place.page) else { return place };
            let Some(run) = words.runs.get(place.item) else { return place };
            let (start, end) = match of.grain {
                Grain::Letter => (place.byte, place.byte),
                Grain::Word => words.word(place.item, place.byte),
                Grain::Run => (0, run.words.len()),
            };
            Place { byte: if last { end } else { start }, ..place }
        };
        let (from, to) = (wide(from, false), wide(to, true));
        (from < to).then_some((from, to))
    }
    /// What is between two places, a line of the page on each line.
    pub fn between(&self, from: Place, to: Place) -> String {
        let mut text = String::new();
        for page in from.page..=to.page {
            let Some(words) = self.now(page) else { continue };
            for (item, run) in words.runs.iter().enumerate() {
                let here = |byte| Place { page, item, byte };
                if here(run.words.len()) < from || here(0) > to {
                    continue;
                }
                let start = if here(0) < from { from.byte } else { 0 };
                let end = if here(run.words.len()) > to { to.byte } else { run.words.len() };
                text.push_str(run.words.get(start..end).unwrap_or_default());
                if run.eol && here(run.words.len()) < to {
                    text.push('\n');
                }
            }
        }
        text
    }
    /// The boxes of what is between two places on one page.
    pub fn boxes(&self, page: usize, from: Place, to: Place) -> Vec<Rect> {
        let Some(words) = self.now(page) else { return Vec::new() };
        let part = |(item, run): (usize, &Run)| {
            let here = |byte| Place { page, item, byte };
            if run.words.is_empty() || here(run.words.len()) <= from || here(0) >= to {
                return None;
            }
            let start = if here(0) < from { from.byte } else { 0 };
            let end = if here(run.words.len()) > to { to.byte } else { run.words.len() };
            Some(run.part(start, end))
        };
        words.runs.iter().enumerate().filter_map(part).collect()
    }
    pub fn boxes_of(&self, hit: &DocumentMatch) -> Vec<Rect> {
        let place = |of: klein_model::document_links::TextPlace| Place { page: hit.page, item: of.item, byte: of.offset };
        self.boxes(hit.page, place(hit.start), place(hit.end))
    }
}

/// Draws marks over a page: boxes in the page's own pixels, and their colour.
pub struct Marks {
    words: Option<Rc<Words>>,
    marks: Vec<(Rect, Color)>,
    scale: f32,
}

/// `marks` gives them anew whenever something it read has changed.
pub fn marks(words: impl Fn() -> Option<Rc<Words>> + 'static, scale: impl Fn() -> f32 + 'static, marks: impl Fn() -> Vec<(Rect, Color)> + 'static) -> El {
    let el = widget(Marks { words: None, marks: Vec::new(), scale: 1.0 });
    effect(move || {
        let (words, scale, marks) = (words(), scale(), marks());
        el.with_widget(|own: &mut Marks| {
            let new = own.words.is_none() && words.is_some();
            let same = !new && own.marks == marks && own.scale == scale;
            (own.words, own.marks, own.scale) = (words, marks, scale);
            (if same { Redo::Nothing } else { Redo::Paint }, ())
        });
    });
    el
}

impl Widget for Marks {
    fn measure(&mut self, _: &mut MeasureCx, _: f32) -> (f32, f32) {
        (0.0, 0.0)
    }
    fn paint(&mut self, cx: &mut PaintCx) {
        if let Some(words) = &self.words {
            for run in &words.runs {
                run.carets.get_or_init(|| carets(&run.words, cx));
            }
        }
        let (k, left, top) = (self.scale * cx.scale, cx.rect.x, cx.rect.y);
        for (at, color) in &self.marks {
            cx.draw_box(Rect { x: left + at.x * k, y: top + at.y * k, w: at.w * k, h: at.h * k }, *color, 0.0);
        }
    }
}

/// How far along each letter begins. The fonts aren't the document's, but the letters are as wide beside each other.
fn carets(words: &str, cx: &mut PaintCx) -> Vec<(usize, f32)> {
    let style = klein_look::Type::new(16.0, 20.0).style(rgb(0));
    let set = cx.text(words, &style, &[], f32::INFINITY);
    let at = |byte: usize| set.caret(byte).main.x;
    let whole = at(words.len()).max(0.01);
    words.char_indices().map(|(byte, _)| (byte, (at(byte) / whole).clamp(0.0, 1.0))).collect()
}
