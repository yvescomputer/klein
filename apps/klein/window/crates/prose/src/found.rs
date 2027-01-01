//! Marks what is looked for in text that is drawn, as `::highlight()` does for a page.
//!
//! [`look_for`] says what to mark, everywhere at once. [`found_in`] gives the matches drawn inside an element, in the order
//! they are read, and [`point_at`] picks the one on show.

use hayai::*;
use klein_look::{fade, scale, tokens};
use std::{cell::RefCell, ops::Range, rc::Rc};

/// A text as it is set.
pub struct Set {
    pub text: String,
    pub base: TextStyle,
    pub spans: Vec<SpanRun>,
}

type Read = Rc<dyn Fn() -> Set>;

#[derive(Clone, Copy)]
struct Marks {
    needle: Signal<Rc<str>>,
    /// The element of a text, and which match of its own.
    current: Signal<Option<(El, usize)>>,
    /// The one on show is to be scrolled to in what is around it.
    bring: Signal<bool>,
}
fn marks() -> Marks {
    thread_local!(static MARKS: Marks = untrack(|| {
        let (marks, keep) = scope(|| Marks { needle: signal("".into()), current: signal(None), bring: signal(false) });
        // For as long as the app is there, whoever asks first.
        std::mem::forget(keep);
        marks
    }));
    MARKS.with(|marks| *marks)
}
thread_local!(static TEXTS: RefCell<Vec<(El, Read)>> = RefCell::default());

/// Marks every match of `query` in the text that is drawn, now and later. Nothing with an empty one.
pub fn look_for(query: &str) {
    let needle: Rc<str> = query.to_lowercase().into();
    let marks = marks();
    if marks.needle.peek() == needle {
        return;
    }
    marks.current.set(None);
    marks.needle.set(needle);
}
/// Marks this one apart from the others. `bring` scrolls what is around it, such as a long output, so that it can be seen.
pub fn point_at(found: Option<&Found>, bring: bool) {
    let now = found.map(|found| (found.text, found.nth));
    marks().bring.set(bring);
    if marks().current.peek() != now {
        marks().current.set(now);
    }
}

/// One match that is drawn.
#[derive(Clone)]
pub struct Found {
    text: El,
    nth: usize,
    range: Range<usize>,
    read: Read,
}
impl Found {
    /// Where its first line is in the window.
    pub fn bounds(&self) -> Option<Rect> {
        let at = self.text.bounds();
        let first = places(&(self.read)(), &self.range, at.w).into_iter().next()?;
        Some(Rect { x: at.x + first.x, y: at.y + first.y, ..first })
    }
}

/// The matches in the text drawn inside `place`.
pub fn found_in(place: El) -> Vec<Found> {
    let (needle, around) = (marks().needle.peek(), place.bounds());
    let mut all: Vec<(Rect, El, Read)> = TEXTS.with_borrow(|texts| texts.iter().map(|(el, read)| (el.bounds(), *el, read.clone())).collect());
    all.retain(|(at, ..)| {
        at.h > 0.0 && at.y >= around.y - 1.0 && at.y + at.h <= around.y + around.h + 1.0 && at.x >= around.x - 1.0 && at.x < around.x + around.w
    });
    all.sort_by(|a, b| (a.0.y, a.0.x).partial_cmp(&(b.0.y, b.0.x)).unwrap_or(std::cmp::Ordering::Equal));
    let each = all.into_iter().flat_map(|(_, text, read)| {
        let own = matches(&untrack(|| read()).text, &needle);
        own.into_iter().enumerate().map(move |(nth, range)| Found { text, nth, range, read: read.clone() })
    });
    each.collect()
}

/// Case folded. Where folding changes a letter's length, its place is counted letter by letter.
fn matches(text: &str, needle: &str) -> Vec<Range<usize>> {
    if needle.is_empty() {
        return vec![];
    }
    let (mut folded, mut from) = (String::with_capacity(text.len()), Vec::new());
    for (at, letter) in text.char_indices() {
        for low in letter.to_lowercase() {
            folded.push(low);
            from.resize(folded.len(), at);
        }
    }
    from.push(text.len());
    folded.match_indices(needle).map(|(at, _)| from[at]..from[at + needle.len()]).collect()
}

fn places(set: &Set, range: &Range<usize>, width: f32) -> Vec<Rect> {
    let scale = scale().peek();
    let laid = with_text(|system| system.rich_paragraph(&set.text, &set.base, &set.spans, scale, width * scale).in_width(width * scale));
    laid.selection(range.clone()).into_iter().map(|at| Rect { x: at.x / scale, y: at.y / scale, w: at.w / scale, h: at.h / scale }).collect()
}

/// Lets what is looked for be found in `words`, which are set as `read` says and have no room of their own around them.
pub fn findable(words: El, read: impl Fn() -> Set + 'static) -> El {
    let read: Read = Rc::new(read);
    let place = col().min_w(0.0);
    TEXTS.with_borrow_mut(|texts| texts.push((place, read.clone())));
    // The thread may be on its way out, and its texts gone.
    on_cleanup(move || _ = TEXTS.try_with(|texts| texts.borrow_mut().retain(|one| one.0 != place)));
    let marks = marks();
    let own = {
        let read = read.clone();
        memo(move || {
            let needle = marks.needle.get();
            if needle.is_empty() { vec![] } else { matches(&read().text, &needle) }
        })
    };
    let has = memo(move || own.with(|own| !own.is_empty()));
    let now = memo(move || marks.current.get().filter(|now| now.0 == place).map(|now| now.1));
    let (behind, over) = (read.clone(), read);
    place.child_if(has, move || {
        let read = behind.clone();
        canvas(move |painter| {
            let (set, tint) = (read(), fade(tokens().amber, 0.3));
            for range in own.get() {
                for at in places(&set, &range, painter.w()) {
                    painter.rect(at.x, at.y, at.w, at.h, 0.0, tint);
                }
            }
        }).fill().click_through()
    });
    place.child(words).child_if(move || now.get().is_some(), move || {
        let read = over.clone();
        let spot = now.peek().and_then(|nth| own.with(|own| own.get(nth).cloned())).filter(|_| marks.bring.peek()).and_then(|range| places(&read(), &range, place.bounds().w).into_iter().next());
        let here = spot.map(|at| {
            let here = col().click_through().pin(Some(at.x), Some(at.y), None, None).size(at.w, at.h);
            let soon = after(std::time::Duration::ZERO, move || _ = here.reveal());
            on_cleanup(move || soon.stop());
            here
        });
        // The letters once more, in the colour of the ground: those under it have their own.
        let letters = canvas(move |painter| {
            let Some(range) = now.get().and_then(|nth| own.with(|own| own.get(nth).cloned())) else { return };
            let (set, tokens) = (read(), tokens());
            let wide = painter.w();
            for at in places(&set, &range, wide) {
                painter.rect(at.x, at.y, at.w, at.h, 0.0, tokens.amber);
            }
            let scale = scale().get();
            let laid = with_text(|system| system.rich_paragraph(&set.text, &set.base, &set.spans, scale, wide * scale).in_width(wide * scale));
            let mut from = range.start;
            while from < range.end {
                // As much as is on one line and in one style.
                let style = set.spans.iter().find(|span| span.range.contains(&from));
                let line = laid.selection(from..from + 1).first().map(|at| at.y);
                let letters = set.text[from..range.end].char_indices().map(|(at, letter)| (from + at, from + at + letter.len_utf8()));
                let end = letters.take_while(|(at, _)| {
                    style.is_none_or(|style| style.range.contains(at)) && laid.selection(*at..at + 1).first().map(|at| at.y) == line
                }).last().map_or(range.end, |(_, end)| end);
                if let Some(at) = laid.selection(from..end).first() {
                    let look = style.map(|span| span.style).unwrap_or_default();
                    let base = set.base;
                    let style = TextStyle {
                        font: look.font.unwrap_or(base.font), size: look.size.unwrap_or(base.size), weight: look.weight.unwrap_or(base.weight), italic: look.italic.unwrap_or(base.italic),
                        tracking: look.tracking.unwrap_or(base.tracking), color: tokens.background, wrap: false, max_lines: 0, ..base
                    };
                    painter.text(at.x / scale, (at.y + at.h / 2.0) / scale, (0.0, 0.5), &set.text[from..end], style);
                }
                from = end.max(from + 1);
            }
        }).fill().click_through();
        col().fill().click_through().child(letters).children(here)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_whatever_the_case_and_however_long_a_letter_gets() {
        assert_eq!(matches("Retry, retry", "retry"), [0..5, 7..12]);
        // The small form of this letter is a byte longer.
        assert_eq!(matches("İx Ab", "ab"), [4..6]);
        assert!(matches("anything", "").is_empty());
    }
}
