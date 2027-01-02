//! What the tabs of the panel have in common.

use std::cell::Cell;
use std::rc::Rc;

use hayai::*;
use klein_app::App;
use klein_kit::{Bar, Feel, IconButton, Size, Tip, beside_bars, fading, live, scrollbar, scrollbar_x};
use klein_look::icons::Icon;
use klein_look::{Type, motion, size, tokens, words};

/// `--panel-x`: the room at the left and right of a tab's content.
pub const EDGE: f32 = 20.0;

/// Where rows of this crate stand. All their padding is made from `--panel-x`, which only the side panel has: anywhere else
/// the whole `padding` counts for nothing.
#[derive(Clone, Copy, PartialEq)]
pub enum Site {
    Panel,
    Dialog,
}
impl Site {
    pub fn pad(self, e: El, left: f32, top: f32, right: f32, bottom: f32) -> El {
        if self == Site::Panel { e.pad_each(left, top, right, bottom) } else { e }
    }
}
/// Small text that is not in a button: 12.5 in lines of 20.
pub const SMALL: Type = Type::new(size::TEXT_META, 20.0).body();
/// Text in buttons and rows.
pub const ROW: Type = Type::new(size::TEXT_UI, 20.0);

pub fn muted() -> Color {
    tokens().muted
}
pub fn foreground() -> Color {
    tokens().foreground
}
pub fn secondary() -> Color {
    tokens().secondary
}

/// A button without any look of its own, and how it feels. `ring` is how far outside of it the ring of the keyboard is;
/// Klein's rows have it inside.
pub fn bare(radius: f32, ring: f32, act: impl Fn() + 'static) -> (El, Feel) {
    let e = row();
    let feel = Feel::of(e, signal(false));
    let out = -(ring + size::FOCUS_RING);
    let line = col()
        .click_through()
        .pin(Some(out), Some(out), Some(out), Some(out))
        .radius((radius - out).max(0.0))
        .border(size::FOCUS_RING, move || {
            if feel.key() {
                tokens().focus_ring
            } else {
                Color::CLEAR
            }
        });
    e.radius(radius).on_click(act).role(Role::Button).child(line);
    (e, feel)
}

/// An icon that only changes its ink, without the wash of other icon buttons.
pub fn bare_icon<M>(
    name: impl Prop<String, M>,
    tip: &'static str,
    icon: Icon,
    act: impl Fn() + 'static,
) -> El {
    let (e, feel) = bare(0.0, -2.0, act);
    let ink = fading(move || if feel.hover() || feel.key() { foreground() } else { muted() });
    e.center()
        .label(live(name, String::new()))
        .title(tip)
        .child(klein_look::icon(icon, 12.0).color(ink))
}

/// An icon button whose icon is not 16 wide.
pub fn icon_button<M>(name: impl Prop<String, M>, icon: Icon, wide: f32) -> IconButton {
    IconButton::painted(name, move |ink| klein_look::icon(icon, wide).color(ink))
}
pub fn small_icon<M>(name: impl Prop<String, M>, icon: Icon, wide: f32) -> IconButton {
    icon_button(name, icon, wide).size(Size::Sm)
}

/// `.side-empty`: says why there is nothing to show. 46 characters wide at most, as wide as a nought each.
pub fn empty_words<M>(text: impl Prop<String, M>) -> El {
    words(text, Type::UI).color(muted)
}
pub fn empty_box(content: El) -> El {
    col().align(Align::Start).pad(EDGE, 12.0).max_w(386.26).child(content)
}
pub fn empty<M>(text: impl Prop<String, M>) -> El {
    empty_box(empty_words(text))
}

/// Follows a pointer that really moves: rows that scroll under a resting one get nothing.
pub fn on_real_move(el: El, last: Rc<Cell<Option<(f32, f32)>>>, f: impl Fn() + 'static) -> El {
    el.on_event(move |event| {
        if let Event::Move(at) = event {
            let now = (at.wx, at.wy);
            if last.replace(Some(now)) != Some(now) {
                f();
            }
        }
        false
    })
}

/// Whether the button asked this to happen with Alt held, for what has to know in its click.
pub fn with_alt(el: El) -> Rc<Cell<bool>> {
    let held = Rc::new(Cell::new(false));
    let seen = held.clone();
    el.on_event(move |event| {
        match event {
            Event::Down(at) | Event::Up(at) => seen.set(at.mods.alt),
            Event::Key(key) => seen.set(key.mods.alt),
            _ => {}
        }
        false
    });
    held
}

/// Counts a dialog or menu that is over the window for as long as it is open, so that Escape and shortcuts know of it.
/// What it gives back is for its `on_close`.
pub fn counted(app: App) -> impl Fn() + Clone + 'static {
    app.modals.update(|count| *count += 1);
    let done = Rc::new(Cell::new(false));
    move || {
        if !done.replace(true) {
            app.modals.update(|count| *count = count.saturating_sub(1));
        }
    }
}

/// "Ctrl+" or the sign of a Mac, for hints.
pub fn mod_key(app: App) -> &'static str {
    if app.platform.with(|platform| platform == "darwin") {
        "\u{2318}"
    } else {
        "Ctrl+"
    }
}

/// A closing that has a colour while the pointer is on it, as for links in small text.
pub fn eased_color(color: impl Fn() -> Color + 'static) -> Signal<Color> {
    motion::eased(color, motion::FAST, motion::EASE)
}

/// "1,234".
pub fn grouped(count: usize) -> String {
    let digits = count.to_string();
    let mut out = String::new();
    for (at, digit) in digits.chars().enumerate() {
        if at > 0 && (digits.len() - at).is_multiple_of(3) {
            out.push(',');
        }
        out.push(digit);
    }
    out
}

/// Looks into a signal without following it.
pub trait Peek<T> {
    fn with_peek<R>(self, look: impl FnOnce(&T) -> R) -> R;
}
impl<T: 'static> Peek<T> for Signal<T> {
    fn with_peek<R>(self, look: impl FnOnce(&T) -> R) -> R {
        untrack(|| self.with(look))
    }
}

/// Whether what asked is still there, for answers that come later: its signals go with it.
pub fn here() -> Rc<Cell<bool>> {
    let here = Rc::new(Cell::new(true));
    let gone = here.clone();
    on_cleanup(move || gone.set(false));
    here
}

/// What a button says while it works, in place of its icon.
pub fn busy_icon(busy: Signal<bool>, icon: Icon, ink: Signal<Color>) -> El {
    row().size(12.0, 12.0).center().swap(busy, move |busy| {
        if busy { klein_kit::spinner(12.0).color(ink) } else { klein_look::icon(icon, 12.0).color(ink) }
    })
}

/// A button without a ground of its own, for the actions inside a box that is written in: 28 high.
pub fn box_button<M>(
    label: impl Prop<String, M>,
    lead: impl FnOnce(Signal<Color>) -> El,
    off: Signal<bool>,
    expanded: Option<Signal<bool>>,
    act: impl Fn() + 'static,
) -> El {
    let (e, feel) = bare(size::RADIUS_SM, 1.0, move || if !off.peek() { act() });
    let lit = move || !off.get() && (feel.hover() || expanded.is_some_and(|open| open.get()));
    let ink = fading(move || if lit() { foreground() } else { secondary() });
    e.center()
        .gap(6.0)
        .pad(10.0, 6.0)
        .min_h(size::CONTROL_COMPACT)
        .shrink(0.0)
        .disabled(off)
        .bg(fading(move || if lit() { tokens().selected } else { Color::CLEAR }))
        .opacity(motion::eased(move || if off.get() { size::DISABLED_OPACITY } else { 1.0 }, motion::FAST, motion::EASE))
        .children([lead(ink).shrink(0.0), words(live(label, String::new()), Type::new(size::TEXT_META, 16.0).weight(450.0)).color(ink)]);
    if let Some(open) = expanded {
        e.expanded(open);
    }
    e
}

/// Words that are a button: muted, and brighter under the pointer.
pub fn quiet_button<M>(label: impl Prop<String, M>, hot: fn() -> Color, off: Signal<bool>, act: impl Fn() + 'static) -> El {
    let (e, feel) = bare(size::RADIUS_SM, 1.0, move || if !off.peek() { act() });
    let ink = fading(move || if feel.hover() && !off.get() { hot() } else { muted() });
    e.center()
        .min_h(24.0)
        .shrink(0.0)
        .disabled(off)
        .opacity(motion::eased(move || if off.get() { size::DISABLED_OPACITY } else { 1.0 }, motion::FAST, motion::EASE))
        .child(words(live(label, String::new()), Type::new(size::TEXT_META, 16.0).weight(450.0)).color(ink))
}

/// What went wrong, or how it went, across the tab.
pub fn said_row(text: &str, role: Role, ink: fn() -> Color, more: Option<El>) -> El {
    said_in(Site::Panel, text, role, ink, more)
}
pub fn said_in(place: Site, text: &str, role: Role, ink: fn() -> Color, more: Option<El>) -> El {
    let e = place.pad(row(), EDGE, 4.0, 14.0, 4.0).gap(8.0).role(role).label(text.to_owned()).live(if role == Role::Alert { Say::Now } else { Say::Polite });
    e.child(row().grow().min_w(0.0).selectable().role(Role::Paragraph).child(words(text.to_owned(), Type::META).color(ink))).children(more);
    col().shrink(0.0).pad(0.0, 4.0).child(e)
}
/// An error that can be put away.
pub fn error_row(text: &str, dismiss: impl Fn() + 'static) -> El {
    error_in(Site::Panel, text, dismiss)
}
pub fn error_in(place: Site, text: &str, dismiss: impl Fn() + 'static) -> El {
    let close = icon_button("Dismiss", klein_look::icons::X, 12.0).size(Size::Xs).on_click(dismiss).el();
    said_in(place, text, Role::Alert, || tokens().rose, Some(close))
}

/// The hint of a field that has no style for it: browsers have one grey for that, whatever the theme.
pub fn plain_hint(field: El) -> El {
    effect(move || {
        tokens();
        field.hint_color(rgb(0x757575));
    });
    field
}

/// Lines that are not broken, in a box of their own that scrolls both ways when it is higher than `most`.
pub fn sideways(most: f32, lines: impl FnOnce(El) -> El) -> El {
    let view = col().max_h(most).scroll().scroll_x().scrollbars(Bars::Never).focus_ring(false);
    view.child(lines(view).min_w(Len::Part(1.0)));
    col().radius(size::RADIUS_MD).clip().bg(|| tokens().card).children([beside_bars(view, Bar::PAGE), scrollbar(view, Bar::PAGE), scrollbar_x(view, Bar::PAGE)])
}
