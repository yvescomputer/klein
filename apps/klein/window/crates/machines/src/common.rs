//! What the pages here share: how their texts are set, and what went wrong.

use hayai::*;
use klein_app::App;
use klein_kit::*;
use klein_look::{Type, Typed, size, tokens, words};
use klein_model::time;
use std::{cell::{Cell, RefCell}, collections::HashSet, rc::Rc, time::Duration};

/// Between the parts of a page, which are not in a section together.
pub const PAGE_GAP: f32 = 20.0;
/// Small text whose lines are as high as those of the rest.
pub const SMALL: Type = Type::new(size::TEXT_META, 20.0).body();

pub type Out = fn() -> Color;
pub fn muted() -> Color {
    tokens().muted
}
pub fn secondary() -> Color {
    tokens().secondary
}
pub fn foreground() -> Color {
    tokens().foreground
}

/// The name of a part of a page.
pub fn section_title<M>(s: impl Prop<String, M>) -> El {
    words(s, Type::new(size::TEXT_TITLE, 20.0).weight(size::MEDIUM).tracking(-0.005)).color(foreground).role(Role::Heading)
}
/// What a part is about: at most 66 noughts wide, with 8 more below it than usual.
pub fn blurb(s: &str) -> El {
    col().pad_each(0.0, 0.0, 0.0, 8.0 + PAGE_GAP).child(words(s.to_owned(), Type::UI).color(muted).max_w(554.2))
}
/// A quieter one.
pub fn note<M>(s: impl Prop<String, M>, below: f32) -> El {
    col().pad_each(0.0, 0.0, 0.0, below).child(words(s, SMALL).color(muted).max_w(513.15))
}
/// What went wrong. It can be copied.
pub fn failure<M>(s: impl Prop<String, M>, line: f32) -> El {
    words(s, SMALL.line(line)).color(|| tokens().rose).selectable().focus_ring(false).role(Role::Alert)
}
/// The same in the size of the page.
pub fn big_failure<M>(s: impl Prop<String, M>) -> El {
    words(s, Type::UI).color(|| tokens().danger).role(Role::Alert)
}

/// An address or a key among small text, a little smaller than that.
pub const SMALL_CODE: Type = Type::new(11.5, 18.0).body().mono();

/// Words with some of them set otherwise: **bold** and `code`.
pub fn marked(s: &str, t: Type, ink: Out, bold: Type, code: Type) -> El {
    let parts: Vec<(char, String)> = split_marks(s);
    let line = t.line;
    // On the same foot as the words around them, in lines no higher than theirs.
    let set = move |t: Type| SpanStyle { font: Some(t.line(line).font(klein_look::scale().get())), ..t.span() };
    rich(move || {
        parts.iter().fold(Rich::new(), |r, (kind, s)| match kind {
            '*' => r.span(s, SpanStyle { color: Some(ink()), ..set(bold) }),
            '`' => r.span(s, SpanStyle { color: Some(foreground()), ..set(code) }),
            _ => r.text(s),
        })
    }).typed(t).color(ink)
}
fn split_marks(s: &str) -> Vec<(char, String)> {
    let (mut all, mut now, mut kind) = (vec![], String::new(), '\0');
    for c in s.chars() {
        if c == kind || kind == '\0' && matches!(c, '*' | '`') {
            all.push((kind, std::mem::take(&mut now)));
            kind = if kind == c { '\0' } else { c };
        } else {
            now.push(c);
        }
    }
    all.push((kind, now));
    all.retain(|p| !p.1.is_empty());
    all
}

/// "12 min ago"
pub fn relative(at: f64) -> String {
    let minutes = klein_model::js::round((time::now() - at) / time::MINUTE);
    let hours = klein_model::js::round(minutes / 60.0);
    let days = klein_model::js::round(hours / 24.0);
    if minutes < 1.0 {
        "just now".into()
    } else if minutes < 60.0 {
        format!("{minutes} min ago")
    } else if hours < 24.0 {
        format!("{hours} h ago")
    } else if days < 30.0 {
        format!("{days} d ago")
    } else {
        time::date(&time::local(at))
    }
}

/// Counts a dialog that opens now among those of the window, so that shortcuts stay out of what is behind it. What comes
/// back counts it out again, once.
pub fn modal(app: App) -> impl Fn() + Clone + 'static {
    untrack(|| app.modals.update(|n| *n += 1));
    let there = Rc::new(Cell::new(true));
    move || {
        if there.replace(false) {
            app.modals.update(|n| *n = n.saturating_sub(1));
        }
    }
}
/// Asks, and counts the question among the dialogs.
pub fn confirm(app: App, question: ConfirmDialog, closed: impl Fn() + 'static) {
    let done = modal(app);
    _ = question.on_close(move || {
        done();
        closed();
    }).open();
}

/// Once what is asked for now is there. Timers come before what changed is built, and a click from a screen reader comes
/// before the timers, so it is the second frame.
pub fn soon(f: impl FnOnce() + 'static) {
    _ = after(Duration::ZERO, move || _ = after(Duration::from_millis(1), f));
}

/// A line above, as between rows.
pub fn ruled(e: El, ink: fn() -> Color) -> El {
    e.child(col().click_through().pin(Some(0.0), Some(0.0), Some(0.0), None).h(1.0).bg(ink))
}
pub fn hairline() -> Color {
    tokens().hairline
}

/// The windows narrower than this lay out otherwise.
pub fn narrower(than: f32) -> Signal<bool> {
    let all = window_size(this_window());
    memo(move || all.get().0 <= than)
}

/// Escape, without anything that makes it a shortcut.
pub fn is_escape(k: &KeyEvent) -> bool {
    k.key == Key::Escape && !k.mods.ctrl && !k.mods.alt && !k.mods.meta && !k.mods.shift
}

thread_local! {
    static ALIVE: RefCell<(u64, HashSet<u64>)> = RefCell::default();
}
/// Whether what is built now is still there. An answer can come after that, and there is nothing left to show it in.
#[derive(Clone, Copy)]
pub struct Alive(u64);
impl Alive {
    pub fn new() -> Alive {
        let id = ALIVE.with_borrow_mut(|(last, all)| {
            *last += 1;
            all.insert(*last);
            *last
        });
        // A window can outlive this by a little when its thread ends.
        on_cleanup(move || _ = ALIVE.try_with(|a| a.borrow_mut().1.remove(&id)));
        Alive(id)
    }
    pub fn get(self) -> bool {
        ALIVE.with_borrow(|a| a.1.contains(&self.0))
    }
}

/// A label that hands a press on to what it names. That one is there for the keyboard and for screen readers.
pub fn pressed(label: El, act: impl Fn() + 'static) -> El {
    let (size, held) = (label.measured(), std::cell::Cell::new(false));
    label.on_event(move |e| match e {
        Event::Down(p) if p.button == PointerButton::Left => {
            held.set(true);
            true
        }
        Event::Up(p) => {
            let (w, h) = size.peek();
            if held.replace(false) && p.x >= 0.0 && p.y >= 0.0 && p.x <= w && p.y <= h {
                act();
            }
            true
        }
        Event::Cancel => {
            held.set(false);
            true
        }
        _ => false,
    })
}
