//! What every control is made of: its state, its ink, its ring, and the line under a link.

use hayai::*;
use klein_look::{Type, motion, scale, size, tokens};
use std::rc::Rc;

/// The colour of what stands on a control. Hayai hands no colour down, so content is built with it.
pub type Ink = Signal<Color>;
/// What a control does.
pub type Act = Rc<dyn Fn()>;
/// Builds an element when there is a place for it.
pub type Build = Rc<dyn Fn() -> El>;

/// A property as a signal: what was given as a value, a closure or a signal.
pub fn live<T: PartialEq + Clone + 'static, M>(v: impl Prop<T, M>, first: T) -> Signal<T> {
    let s = signal(first);
    v.bind(move |v| s.set(v));
    s
}

/// What a control goes through, as `:hover`, `:active`, `:focus-visible` and `:disabled`.
#[derive(Clone, Copy)]
pub struct Feel {
    over: Signal<bool>,
    down: Signal<bool>,
    key: Signal<bool>,
    off: Signal<bool>,
}
impl Feel {
    /// Watches `el`. It draws its own ring, so Hayai's goes.
    pub fn of(el: El, off: Signal<bool>) -> Feel {
        el.focus_ring(false);
        effect(move || _ = el.cursor(if off.get() { Cursor::Arrow } else { Cursor::Hand }));
        Feel { over: el.hovered(), down: el.pressed(), key: el.focused_by_key(), off }
    }
    pub fn off(self) -> bool {
        self.off.get()
    }
    pub fn hover(self) -> bool {
        self.over.get() && !self.off.get()
    }
    pub fn press(self) -> bool {
        self.down.get() && !self.off.get()
    }
    /// It has the keyboard, and came by it with the keyboard.
    pub fn key(self) -> bool {
        self.key.get()
    }
}

/// A colour that takes `--dur-fast` to change.
pub fn fading(c: impl Fn() -> Color + 'static) -> Ink {
    motion::eased(c, motion::FAST, motion::EASE)
}

/// The ring around what has the keyboard, `offset` outside of it. Unlike look's `outline` the pointer goes through it.
pub fn ring(el: El, radius: f32, offset: f32, on: impl Fn() -> bool + 'static) -> El {
    edge(el, radius, offset, size::FOCUS_RING, move || if on() { tokens().focus_ring } else { Color::CLEAR })
}
/// Any other edge around `el`.
pub fn edge(el: El, radius: f32, offset: f32, width: f32, c: impl Fn() -> Color + 'static) -> El {
    let out = -(offset + width);
    el.child(col().click_through().pin(Some(out), Some(out), Some(out), Some(out)).radius((radius - out).max(0.0)).border(width, c))
}

/// `text-decoration: underline` with `text-underline-offset`, while `on`.
pub fn underlined<M>(s: impl Prop<String, M>, t: Type, ink: Ink, offset: f32, on: impl Fn() -> bool + 'static) -> El {
    let line = col().click_through().bg(move || if on() { ink.get() } else { Color::CLEAR });
    effect(move || {
        // Chromium makes it a tenth of the size of the text, in whole pixels.
        let k = scale().get();
        let high = (t.size / 10.0 * k).round().max(1.0) / k;
        line.h(high).pin(Some(0.0), Some(((t.reach(k).0 + offset) * k).round() / k), Some(0.0), None);
    });
    row().children([klein_look::words(s, t).color(ink).one_line(), line])
}

/// Only for screen readers: takes no room and shows nothing.
pub fn said<M>(s: impl Prop<String, M>) -> El {
    col().pin(Some(0.0), Some(0.0), None, None).size(1.0, 1.0).clip().click_through().role(Role::Status).live(Say::Polite).child(text(s).color(Color::CLEAR).one_line())
}

/// With no modifier that makes it a shortcut.
pub fn plain(k: &KeyEvent) -> bool {
    !k.mods.ctrl && !k.mods.alt && !k.mods.meta
}

thread_local!(static OPENS: std::cell::RefCell<Option<std::rc::Rc<dyn Fn(&str)>>> = const { std::cell::RefCell::new(None) });

/// Who opens web pages, in place of the desktop's own way.
pub fn open_links_with(f: impl Fn(&str) + 'static) {
    OPENS.set(Some(std::rc::Rc::new(f)));
}
/// Opens a web page in the browser.
pub fn open_link(url: &str) {
    match OPENS.with_borrow(Clone::clone) {
        Some(f) => f(url),
        None => request(Request::OpenUrl(url.to_owned())),
    }
}
