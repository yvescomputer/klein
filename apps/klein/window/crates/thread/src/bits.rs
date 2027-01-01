//! What the rows of a transcript are made of.

use hayai::*;
pub(crate) use klein_kit::Tip;
use klein_kit::{Feel, shimmer};
use klein_look::{Type, icons, icons::Icon, motion::{BASE, EASE, FAST, SLOW, EASE_CSS, eased}, size, surface::Surfaces, tokens, words};
use std::{cell::Cell, rc::Rc, time::Duration};

use crate::cx::Cx;

/// Words in a line that can be pressed: buttons don't take on the letter spacing around them.
pub(crate) const LINE: Type = Type::UI.tracking(0.0);
pub(crate) const LINE_META: Type = Type::META.tracking(0.0);

pub(crate) fn muted() -> Color {
    tokens().muted
}
pub(crate) fn foreground() -> Color {
    tokens().foreground
}

/// `margin: 0 -8px`: lets what is in it reach past the column on both sides.
pub(crate) fn outset(el: El) -> El {
    col().pad(-8.0, 0.0).child(el)
}

/// A line of the thread that can be pressed: an icon, words, and what they open. Nothing to open leaves it a line.
pub(crate) fn line(wash: bool, off: impl Fn() -> bool + 'static, act: impl Fn() + 'static, content: impl FnOnce(Feel, Signal<Color>) -> Vec<El>) -> El {
    let e = row().align(Align::Center).gap(10.0).pad(8.0, 4.0).min_h(28.0).min_w(0.0).radius(size::RADIUS_SM);
    let off = memo(off);
    let feel = Feel::of(e, off);
    if wash {
        e.bg(move || if feel.hover() { tokens().hover } else { Color::CLEAR });
    }
    let ink = memo(move || if feel.hover() { foreground() } else { muted() });
    e.on_click(move || {
        act();
        opened().update(|n| *n += 1);
    }).disabled(off).role(Role::Button).unselectable();
    e.children(content(feel, ink)).outline(size::RADIUS_SM, -size::FOCUS_RING, move || feel.key())
}

/// Builds a row of the list so that what it owns goes a moment after it. Hayai takes a list down while it holds its tree, and
/// what cleans up after a row, such as its tooltips, wants the tree, too.
pub(crate) fn outlived(build: impl FnOnce() -> El) -> El {
    type Gone = Rc<std::cell::RefCell<Vec<Scope>>>;
    thread_local!(static GONE: (Gone, Signal<u64>) = untrack(|| {
        let gone = Gone::default();
        let all = gone.clone();
        let (count, keep) = scope(|| {
            let count = signal(0);
            effect(move || {
                count.get();
                let all = std::mem::take(&mut *all.borrow_mut());
                drop(all);
            });
            count
        });
        std::mem::forget(keep);
        (gone, count)
    }));
    let (el, own) = scope(build);
    on_cleanup(move || _ = GONE.try_with(|(gone, count)| {
        gone.borrow_mut().push(own);
        count.update(|count| *count += 1);
    }));
    el
}

/// Counts the lines pressed, so that a turn notices one of its own.
pub(crate) fn opened() -> Signal<u64> {
    thread_local!(static OPENED: Signal<u64> = untrack(|| {
        let (opened, keep) = scope(|| signal(0));
        // For as long as the app is there, whoever asks first.
        std::mem::forget(keep);
        opened
    }));
    OPENED.with(|opened| *opened)
}

/// Builds what is in `el` again for every other value, as `swap` does for what can be hashed.
pub(crate) fn anew<T: Clone + PartialEq + 'static>(el: El, value: Signal<T>, build: impl Fn(T) -> El + 'static) -> El {
    el.dynamic(move || {
        let now = value.get();
        vec![untrack(|| build(now))]
    })
}

/// The arrow after the words of a line: seen under the pointer, with the keyboard, and, where `stays`, while open.
pub(crate) fn caret(feel: Feel, open: Signal<bool>, down: bool, stays: bool) -> El {
    let turned = eased(move || match (down, open.get()) {
        (true, false) => -90.0,
        (false, true) => 90.0,
        _ => 0.0,
    }, BASE, EASE);
    let seen = move || if feel.hover() || feel.key() || stays && open.get() { 1.0 } else { 0.0 };
    arrow(down, turned).opacity(seen)
}
pub(crate) fn arrow(down: bool, turned: Signal<f32>) -> El {
    klein_look::icon(if down { icons::CHEVRON_DOWN } else { icons::CHEVRON_RIGHT }, 12.0).color(muted).rotate(move || turned.get()).shrink(0.0)
}

pub(crate) fn glyph(i: Icon) -> El {
    klein_look::icon(i, 14.0).color(muted).shrink(0.0)
}

/// Words that shimmer while something is at work on what they say.
pub(crate) fn alive(moving: impl Fn() -> bool + 'static, s: impl Fn() -> String + 'static, ty: Type, ink: Signal<Color>) -> El {
    let (moving, s) = (memo(moving), memo(s));
    row().min_w(0.0).swap(moving, move |on| if on { shimmer(s, ty) } else { words(s, ty).color(ink).one_line() })
}

/// Words that are cut off where the line ends.
pub(crate) fn cut(s: impl Fn() -> String + 'static, ty: Type, ink: impl Fn() -> Color + 'static) -> El {
    words(s, ty).color(ink).one_line().min_w(0.0).shrink(1.0)
}

/// Words that find in chat can mark; `one` where they stand on one line.
pub(crate) fn sought(s: impl Fn() -> String + 'static, ty: Type, one: bool, ink: impl Fn() -> Color + 'static) -> El {
    let s = memo(s);
    let drawn = words(s, ty).color(ink);
    let drawn = if one { drawn.one_line() } else { drawn };
    klein_prose::found::findable(drawn, move || klein_prose::found::Set { text: s.get(), base: TextStyle { wrap: !one, ..ty.style(Color::CLEAR) }, spans: vec![] })
}

/// What folds open under a line. It starts as it is, and eases from there on; gone a little after it has shut, unless it
/// is to be kept.
pub(crate) fn fold(open: impl Fn() -> bool + 'static, keep: impl Fn() -> bool + 'static, grows: bool, build: impl Fn() -> El + 'static) -> El {
    const GONE: Duration = Duration::from_millis(280);
    let open = memo(open);
    let (on, mounted) = (signal(open.peek() && !grows), signal(open.peek()));
    let (turn, keep) = (Rc::new(Cell::new(0u32)), Rc::new(keep));
    effect(move || {
        let want = open.get();
        on.set(want);
        turn.set(turn.get() + 1);
        if want {
            mounted.set(true);
        } else if !untrack(&*keep) {
            let (turn, mine) = (turn.clone(), turn.get());
            after(GONE, move || if turn.get() == mine { mounted.set(false) });
        }
    });
    let part = eased(move || if on.get() { 1.0 } else { 0.0 }, SLOW, EASE);
    let seen = eased(move || if on.get() { 1.0 } else { 0.0 }, BASE, EASE_CSS);
    let inner = col().opacity(seen).child_if(mounted, build);
    let tall = inner.measured();
    // Open and at rest it is as tall as what is in it, found in the same layout, so that following the end never lags.
    let high = move || if part.get() >= 1.0 { Len::Auto } else { Len::Px(tall.get().1 * part.get()) };
    // Lines in it reach past the column, and are not to be cut off there.
    let clip = col().pad(10.0, 0.0).clip().shrink(0.0).h(high).child(inner.shrink(0.0));
    effect(move || {
        let out = !open.get();
        clip.semantics(|s| s.hidden = out);
    });
    col().pad(-10.0, 0.0).shrink(0.0).child(clip)
}

/// Text that folds to its first lines once it runs long, with the way to the rest. `id` is its fold.
pub(crate) fn folded(cx: &Cx, id: &str, lines: f32, line: f32, surface: impl FnOnce(El, El) -> El, content: El) -> El {
    let open = cx.open.get(&klein_model::reveal::fold(id), false);
    let limit = lines * line;
    let tall = content.measured();
    let long = memo(move || tall.get().1 > limit + 1.0);
    let body = col().min_w(0.0).clip().child(content.shrink(0.0));
    let (me, name) = (cx.clone(), id.to_owned());
    effect(move || {
        let shut = !open.get();
        body.max_h(if shut { Len::Px(limit) } else { Len::Auto });
        me.folds_at(&name, (shut && long.get()).then_some(limit));
        let fade = if shut && long.get() { 3.0 * line } else { 0.0 };
        body.fade_edges(0.0, 0.0, fade, 0.0);
    });
    let toggle = row().child_if(move || long.get() || open.get(), move || {
        let button = klein_kit::Button::new(move || if open.get() { "Show less" } else { "Show more" }.to_owned())
            .variant(klein_kit::Variant::Link).size(klein_kit::Size::Sm).expanded(open).on_click(move || open.update(|open| *open = !*open)).el();
        col().pad_each(0.0, 4.0, 0.0, 0.0).child(button)
    });
    surface(body, toggle)
}

/// A tooltip that says all of what may be cut off.
pub(crate) fn whole(el: El, s: impl Fn() -> String + 'static) -> El {
    el.title(s)
}

/// A colour that comes and goes as a control is pointed at.
pub(crate) fn soft(c: impl Fn() -> Color + 'static) -> Signal<Color> {
    eased(c, FAST, EASE)
}
