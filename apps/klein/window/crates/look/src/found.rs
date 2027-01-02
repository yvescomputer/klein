//! What a search on a page finds: every text that is set with `words` while the page is built, and later by its effects. The
//! page marks what matches in place, as Chromium's `::highlight()` does, and steps from one match to the next.

use crate::{fade, tokens};
use hayai::{kit::{Look, theme, with_look}, *};
use std::{cell::{Cell, RefCell}, ops::Range, rc::{Rc, Weak}};

/// What a search makes of something that holds text, such as a row.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum Mark {
    #[default]
    None,
    /// There is a match in it.
    Match,
    /// The match at hand is in it.
    Current,
}

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Body,
    Title,
    /// What a fold says about what is in it.
    Hint(u32),
    /// A field, with what is typed in it or its hint.
    Field,
}
struct Words {
    id: u32,
    el: El,
    text: Signal<String>,
    /// The fold it is in, or 0.
    fold: u32,
    kind: Kind,
}
struct Item {
    id: u32,
    el: El,
    mark: Signal<Mark>,
}
struct Fold {
    id: u32,
    parent: u32,
    open: Signal<bool>,
    head: Option<El>,
}
#[derive(Default)]
struct All {
    words: Vec<Words>,
    items: Vec<Item>,
    folds: Vec<Fold>,
}
struct Inner {
    needle: Signal<String>,
    /// The text that has the match at hand, and which of its matches that is.
    current: Signal<Option<(u32, usize)>>,
    changed: Signal<u32>,
    next: Cell<u32>,
    all: RefCell<All>,
}

thread_local!(static PAGE: RefCell<Weak<Inner>> = const { RefCell::new(Weak::new()) });
/// Hayai hands the look of a part of the window down to everything built in it, also by effects that run later. Klein has
/// no use for that look, so the page says in it that this is the page, and which fold: a number no look has here.
const MARK: f32 = -1.0;

/// A page that can be searched. There is one at a time.
#[derive(Clone)]
pub struct Page(Rc<Inner>);

/// A match on the page, in the order of the page.
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Found {
    words: u32,
    nth: usize,
    item: Option<u32>,
    /// What it is in.
    pub el: El,
    /// How well it fits: 4 for the title itself, 3 for how it or a word of it begins, 2 for a part of it, 1 for other text.
    pub tier: u8,
}

/// 4 for an exact title, 3 for a title or a word of it that begins so, 2 for a part of a title, 1 for a part of other text.
pub fn tier(text: &str, needle: &str, title: bool) -> u8 {
    let lower = text.to_lowercase();
    if needle.is_empty() || !lower.contains(needle) {
        return 0;
    }
    if !title {
        return 1;
    }
    if lower == needle {
        return 4;
    }
    let mut at = 0;
    while let Some(i) = lower[at..].find(needle).map(|i| i + at) {
        if !lower[..i].chars().next_back().is_some_and(char::is_alphanumeric) {
            return 3;
        }
        at = i + lower[i..].chars().next().map_or(1, char::len_utf8);
    }
    2
}

/// Where `needle`, which is in lower case, is in `text`.
fn places(text: &str, needle: &str) -> Vec<Range<usize>> {
    if needle.is_empty() {
        return vec![];
    }
    // Lower case may take another number of bytes.
    let (mut lower, mut from) = (String::new(), vec![]);
    for (i, c) in text.char_indices() {
        for l in c.to_lowercase() {
            lower.push(l);
            from.resize(lower.len(), (i, i + c.len_utf8()));
        }
    }
    lower.match_indices(needle).map(|(i, m)| from[i].0..from[i + m.len() - 1].1).collect()
}

impl Page {
    pub fn new(needle: Signal<String>) -> Page {
        let page = Page(Rc::new(Inner { needle, current: signal(None), changed: signal(0), next: Cell::new(1), all: RefCell::default() }));
        PAGE.with(|p| *p.borrow_mut() = Rc::downgrade(&page.0));
        page
    }
    /// Builds what is searched.
    pub fn build(&self, build: impl FnOnce() -> El) -> El {
        crate::tokens::hayai_looks();
        with_look(Look::Hayai.dark(false).change(|t| t.disabled = MARK), build)
    }
    /// Counts up when there is other text on the page.
    pub fn changed(&self) -> Signal<u32> {
        self.0.changed
    }
    /// All matches from the top of the page to its end, also in what is folded.
    pub fn matches(&self) -> Vec<Found> {
        let needle = self.0.needle.peek();
        let all = self.0.all.borrow();
        let fold = |id: u32| all.folds.iter().find(|f| f.id == id);
        // The outermost closed fold something is in.
        let shut = |mut id: u32| {
            let mut out = None;
            while let Some(f) = fold(id) {
                if !f.open.peek() {
                    out = Some(f);
                }
                id = f.parent;
            }
            out
        };
        let mut found = vec![];
        for (order, w) in all.words.iter().enumerate() {
            let text = w.text.peek();
            let hits = places(&text, &needle).len();
            if hits == 0 {
                continue;
            }
            let head = shut(w.fold).map(|f| f.head.map_or(Rect::default(), El::bounds));
            let at = head.unwrap_or_else(|| w.el.bounds());
            let (x, y) = (at.x + at.w / 2.0, at.y + at.h / 2.0);
            let item = all.items.iter().filter(|_| head.is_none()).map(|i| (i, i.el.bounds())).filter(|(_, b)| b.w > 0.0 && x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h)
                .min_by(|a, b| (a.1.w * a.1.h).total_cmp(&(b.1.w * b.1.h)));
            let top = item.map_or(at, |i| i.1);
            let tier = match w.kind {
                Kind::Title => tier(&text, &needle, true),
                Kind::Field => 2,
                _ => 1,
            };
            // Folded words come after what opens them.
            let place = (top.y.round() as i32, head.is_some(), top.x.round() as i32, order);
            let hits = if w.kind == Kind::Field { 1 } else { hits };
            found.extend((0..hits).map(|nth| (place, w, Found { words: w.id, nth, item: item.map(|i| i.0.id), el: w.el, tier })));
        }
        found.sort_by_key(|f| (f.0, f.2.nth));
        let within = |mut id: u32, outer: u32| {
            while id != outer {
                match fold(id) {
                    Some(f) => id = f.parent,
                    None => return false,
                }
            }
            true
        };
        // A row that has it in its words is not found again for its field, nor a fold for its hint when what is in it is found.
        let keep = |w: &Words, f: &Found| match w.kind {
            Kind::Field => f.item.is_none() || !found.iter().any(|o| o.1.id != w.id && o.2.item == f.item && o.1.kind != Kind::Field),
            Kind::Hint(id) => !found.iter().any(|o| within(o.1.fold, id)),
            _ => true,
        };
        found.iter().filter(|(_, w, f)| keep(w, f)).map(|f| f.2).collect()
    }
    /// Marks these, with the match at hand. Opens what that is folded in; true when it had to, and it is then placed anew.
    pub fn show(&self, all: &[Found], at: Option<usize>) -> bool {
        let now = at.and_then(|i| all.get(i));
        self.0.current.set(now.map(|f| (f.words, f.nth)));
        let (marks, closed) = {
            let a = self.0.all.borrow();
            let marks: Vec<_> = a.items.iter().map(|i| {
                let m = if now.is_some_and(|f| f.item == Some(i.id)) { Mark::Current } else if all.iter().any(|f| f.item == Some(i.id)) { Mark::Match } else { Mark::None };
                (i.mark, m)
            }).collect();
            let mut id = now.and_then(|f| a.words.iter().find(|w| w.id == f.words)).map_or(0, |w| w.fold);
            let mut closed = vec![];
            while let Some(f) = a.folds.iter().find(|f| f.id == id) {
                if !f.open.peek() {
                    closed.push(f.open);
                }
                id = f.parent;
            }
            (marks, closed)
        };
        for (s, m) in marks {
            s.set(m);
        }
        closed.iter().for_each(|o| o.set(true));
        !closed.is_empty()
    }

    fn id(&self) -> u32 {
        self.0.next.replace(self.0.next.get() + 1)
    }
    fn touch(&self) {
        let c = self.0.changed;
        untrack(|| c.update(|n| *n = n.wrapping_add(1)));
    }
    fn add(&self, el: El, text: Signal<String>, fold: u32, kind: Kind) -> u32 {
        let id = self.id();
        self.0.all.borrow_mut().words.push(Words { id, el, text, fold, kind });
        self.forget(move |a| a.words.retain(|w| w.id != id));
        let page = self.clone();
        effect(move || {
            text.with(|_| ());
            page.touch();
        });
        id
    }
    fn forget(&self, f: impl FnOnce(&mut All) + 'static) {
        let page = Rc::downgrade(&self.0);
        on_cleanup(move || if let Some(p) = page.upgrade() { f(&mut p.all.borrow_mut()) });
    }
}

/// The page being built, and the fold.
fn here() -> Option<(Page, u32)> {
    let page = PAGE.with(|p| p.borrow().upgrade())?;
    let mark = untrack(|| theme().disabled);
    (mark <= MARK).then_some((Page(page), (MARK - mark) as u32))
}

/// A part of a text with a look of its own, and what a press on it does.
#[derive(Clone, Default)]
pub struct Piece {
    pub text: String,
    pub style: SpanStyle,
    pub act: Option<Rc<dyn Fn()>>,
}
impl Piece {
    pub fn plain(text: impl Into<String>) -> Piece {
        Piece { text: text.into(), ..Default::default() }
    }
    pub fn styled(text: impl Into<String>, style: SpanStyle) -> Piece {
        Piece { text: text.into(), style, act: None }
    }
    pub fn link(text: impl Into<String>, style: SpanStyle, act: impl Fn() + 'static) -> Piece {
        Piece { text: text.into(), style, act: Some(Rc::new(act)) }
    }
}

/// A text in pieces, for the search to find as one.
pub fn pieces(f: impl Fn() -> Vec<Piece> + 'static) -> El {
    let f = Rc::new(f);
    let whole = memo({
        let f = f.clone();
        move || f().into_iter().map(|p| p.text).collect::<String>()
    });
    match here() {
        Some((page, fold)) => searched(&page, fold, whole, f),
        None => rich(move || f().into_iter().fold(Rich::new(), |r, p| joined(r, &p, &[], None, 0))),
    }
}
fn joined(r: Rich, p: &Piece, hits: &[Range<usize>], now: Option<usize>, from: usize) -> Rich {
    let end = from + p.text.len();
    let put = |mut r: Rich| {
        let mut at = from;
        for (i, h) in hits.iter().enumerate().filter(|(_, h)| h.start < end && h.end > from) {
            let (a, b) = (h.start.max(from), h.end.min(end));
            r = r.span(&p.text[at - from..a - from], p.style);
            let t = tokens();
            let style = if now == Some(i) { SpanStyle { background: Some(t.amber), color: Some(t.background), ..p.style } } else { SpanStyle { background: Some(fade(t.amber, 0.3)), ..p.style } };
            r = r.span(&p.text[a - from..b - from], style);
            at = b;
        }
        r.span(&p.text[at - from..], p.style)
    };
    match p.act.clone() {
        Some(act) => r.linked(move || act(), put),
        None => put(r),
    }
}
fn searched(page: &Page, fold: u32, whole: Signal<String>, f: Rc<dyn Fn() -> Vec<Piece>>) -> El {
    let (needle, current, me) = (page.0.needle, page.0.current, signal(0u32));
    let now = memo(move || current.get().filter(|c| c.0 == me.get()).map(|c| c.1));
    let el = rich(move || {
        let hits = whole.with(|w| needle.with(|n| places(w, n)));
        let now = now.get();
        let mut at = 0;
        f().into_iter().fold(Rich::new(), |r, p| {
            let r = joined(r, &p, &hits, now, at);
            at += p.text.len();
            r
        })
    });
    me.set(page.add(el, whole, fold, Kind::Body));
    el
}

/// What `words` shows: a text, and on a page that can be searched one with its matches marked.
pub(crate) fn found<M>(s: impl Prop<String, M>) -> El {
    let Some((page, fold)) = here() else { return text(s) };
    let all = signal(String::new());
    s.bind(move |s| all.set(s));
    searched(&page, fold, all, Rc::new(move || vec![Piece::plain(all.get())]))
}

fn kind(el: El, kind: Kind) {
    if let Some((page, _)) = here() {
        page.0.all.borrow_mut().words.iter_mut().filter(|w| w.el == el).for_each(|w| w.kind = kind);
    }
}
/// These words, which `words` made, name something: a match in them counts for more.
pub fn title(words: El) -> El {
    kind(words, Kind::Title);
    words
}
/// A field is found by what is typed in it and by its hint.
pub fn field(el: El, text: Signal<String>, hint: Signal<String>) {
    if let Some((page, fold)) = here() {
        let both = memo(move || format!("{} {}", text.get(), hint.get()));
        page.add(el, both, fold, Kind::Field);
    }
}
/// Something with a ground of its own around its words, such as a row. None when nothing is searched here.
pub fn item(el: El) -> Option<Signal<Mark>> {
    let (page, _) = here()?;
    let (id, mark) = (page.id(), signal(Mark::None));
    page.0.all.borrow_mut().items.push(Item { id, el, mark });
    page.forget(move |a| a.items.retain(|i| i.id != id));
    Some(mark)
}
/// What `inside` builds is out of sight until `open`. The search opens it when it has to, finds it where `head` is until
/// then, and leaves the words of `hint` out when it finds something inside.
pub fn fold(open: Signal<bool>, inside: impl FnOnce() -> El, head: impl FnOnce() -> (El, Option<El>)) -> (El, El) {
    let Some((page, parent)) = here() else {
        let inside = inside();
        return (head().0, inside);
    };
    let id = page.id();
    page.0.all.borrow_mut().folds.push(Fold { id, parent, open, head: None });
    page.forget(move |a| a.folds.retain(|f| f.id != id));
    let (head, hint) = head();
    if let Some(h) = hint {
        kind(h, Kind::Hint(id));
    }
    page.0.all.borrow_mut().folds.iter_mut().filter(|f| f.id == id).for_each(|f| f.head = Some(head));
    let inside = with_look(Look::Hayai.dark(false).change(move |t| t.disabled = MARK - id as f32), inside);
    (head, inside)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_whatever_the_case() {
        assert_eq!(places("Theme, THEME", "theme"), [0..5, 7..12]);
        // The dotted capital is two characters in lower case.
        assert_eq!(places("\u{130}stanbul", "stan"), [2..6]);
        assert!(places("Theme", "").is_empty());
    }

    #[test]
    fn a_title_counts_for_more() {
        assert_eq!(tier("Theme", "theme", true), 4);
        assert_eq!(tier("Theme picker", "theme", true), 3);
        assert_eq!(tier("Colour theme", "theme", true), 3);
        assert_eq!(tier("Mathemes", "theme", true), 2);
        assert_eq!(tier("Theme", "theme", false), 1);
        assert_eq!(tier("Mode", "theme", true), 0);
    }
}
