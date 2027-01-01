//! Small pieces several of this crate's surfaces are made of.

use hayai::*;
use klein_kit::{Feel, ring};
use klein_look::motion::{EASE, EASE_CSS, FAST, SLOW, eased};
use klein_look::{Type, icons, size, tokens, words};
use std::{cell::Cell, rc::Rc};

/// The ground of the window: a lamp far out of focus above the page, its reflection below.
pub(crate) fn ground(over: El) -> El {
    let size = window_size(this_window());
    let lamp = move |center: (f32, f32), radius: fn(f32, f32) -> (f32, f32), below: bool| {
        let fill = memo(move || {
            let (w, h) = size.get();
            let t = tokens();
            let light = if below { t.lamp_below } else { t.lamp };
            let (x, y) = radius(w, h);
            let (w, h) = (w.max(1.0), h.max(1.0));
            let down = if below { 1.28 } else { center.1 };
            Fill::radial(
                (center.0, down),
                (x / w, y / h),
                &[(0.0, light), (1.0, light.a(0.0))],
            )
        });
        col()
            .click_through()
            .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
            .bg(fill)
    };
    over.bg(|| tokens().background).children([
        lamp((0.12, 1.28), |w, h| (0.7 * w, 0.7 * h), true),
        lamp((0.68, -0.34), |w, h| (0.8 * w, 0.9 * h), false),
    ])
}

/// `onb-rise`: comes up 6 px out of nothing, `delay` seconds from now.
pub(crate) fn rise(el: El, delay: f32) -> El {
    if reduced_motion() {
        return el;
    }
    let low = Motion {
        y: 6.0,
        opacity: 0.0,
        ..Motion::NONE
    };
    el.play(EASE.from(low, SLOW).delay(delay))
}

/// `onb-in` of what comes after the opening.
pub(crate) fn arrive(el: El) -> El {
    if reduced_motion() {
        return el;
    }
    el.play(
        EASE_CSS
            .from(Motion::NONE.opacity(0.0), 0.4)
            .delay(0.6),
    )
}

/// `role="status"`: said when it changes.
pub(crate) fn status(el: El) -> El {
    el.role(Role::Status).live(Say::Polite)
}

/// `role="alert"`.
pub(crate) fn alert(el: El) -> El {
    el.role(Role::Alert).live(Say::Now)
}

pub(crate) fn hidden(el: El) -> El {
    el.semantics(|says| says.hidden = true)
}

/// A line across, as a border draws it.
pub(crate) fn line() -> El {
    col().h(1.0).shrink(0.0).bg(|| tokens().hairline)
}

/// Where the keyboard is when what had it is gone: on the dialog itself, as React leaves it on the body. Hayai would move
/// it to whatever is nearest.
#[derive(Clone, Copy)]
pub(crate) struct Body(pub El);

impl Body {
    /// `el` may go away, or be `off`, while it has the keyboard.
    pub fn mind(self, el: El, off: Option<Signal<bool>>) -> El {
        let body = self.0;
        let had = Rc::new(Cell::new(false));
        let has = had.clone();
        el.on_focus(move |on| has.set(on));
        on_cleanup(move || {
            if had.get() {
                body.focus();
            }
        });
        if let Some(off) = off {
            effect(move || {
                if off.get() && el.is_focused() {
                    body.focus();
                }
            });
        }
        el
    }
}

/// A section that folds, as `Disclosure` in the welcome: quiet words with an arrow right after them.
pub(crate) fn fold(title: &str, body: impl Fn() -> El + 'static) -> El {
    let open = signal(false);
    let head = row()
        .align(Align::Center)
        .gap(4.0)
        .min_h(32.0)
        .pad(8.0, 4.0)
        .radius(size::CONTROL_RADIUS);
    let feel = Feel::of(head, signal(false));
    let ink = memo(move || {
        if feel.hover() || feel.key() {
            tokens().foreground
        } else {
            tokens().muted
        }
    });
    let turn = eased(move || if open.get() { 90.0 } else { 0.0 }, FAST, EASE);
    head.role(Role::Button)
        .expanded(open)
        .on_click(move || open.update(|open| *open = !*open))
        .children([
            words(title, Type::new(size::TEXT_UI, 20.0).weight(450.0)).color(ink),
            klein_look::icon(icons::CHEVRON_RIGHT, 16.0)
                .color(ink)
                .shrink(0.0)
                .rotate(turn),
        ]);
    ring(head, size::CONTROL_RADIUS, -2.0, move || feel.key());
    col()
        .max_w(552.0)
        .children([
            // It reaches 8 past the column at the left, so that the ring has room around the words.
            row().h(32.0).child(head.pin(Some(-8.0), Some(0.0), None, None)),
            col().child_if(open, move || {
                col().gap(8.0).pad_each(0.0, 4.0, 0.0, 14.0).child(body())
            }),
        ])
}

/// Reads without following.
pub(crate) fn peek<T: 'static, R>(signal: Signal<T>, read: impl FnOnce(&T) -> R) -> R {
    untrack(|| signal.with(read))
}

/// A signal nothing owns, for what every window and element shares.
pub(crate) fn forever<T: 'static>(value: T) -> Signal<T> {
    let (made, owner) = scope(|| signal(value));
    std::mem::forget(owner);
    made
}
