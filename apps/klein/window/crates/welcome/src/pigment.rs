//! `pigment.tsx`: the pigment behind the first run. The whole window in the opening, a panel beside the steps after it.
//! Without a graphics card it is the same blue with Klein's mark on it, so nothing here may be needed to get through
//! setup.

use hayai::*;
use klein_look::motion::{Curve, eased};
use klein_look::{marks, size};
use klein_wire::ProviderId;

use crate::onboarding::panel;
use crate::parts::hidden;

/// How much of it there is to see.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Scene {
    Loading,
    Alive,
    /// Nothing here can draw it.
    Still,
}

pub(crate) struct Pigment {
    pub el: El,
    pub state: Signal<Scene>,
}

/// `--onb-gap`
const GAP: f32 = 10.0;
/// `--onb-shrink`
const SHRINK: f32 = 0.85;
const INTO_PLACE: Curve = Curve(0.65, 0.0, 0.2, 1.0);

pub(crate) fn pigment(
    step: impl Fn() -> &'static str + 'static,
    _ready: impl Fn() -> Vec<ProviderId> + 'static,
    _muted: Signal<bool>,
) -> Pigment {
    let state = signal(Scene::Still);
    let full = memo(move || step() == "Opening");
    let window = window_size(this_window());
    let gone = memo(move || !full.get() && window.get().0 < 900.0);
    // 0 in the whole window, 1 beside the steps.
    let aside = eased(
        move || if full.get() { 0.0 } else { 1.0 },
        SHRINK,
        INTO_PLACE,
    );
    let away = eased(
        move || if gone.get() { 1.0 } else { 0.0 },
        SHRINK,
        INTO_PLACE,
    );
    let el = col().clip();
    effect(move || {
        let ((wide, high), k) = (window.get(), aside.get());
        let to = match panel(wide) {
            0.0 => wide - 2.0 * GAP,
            panel => panel - GAP,
        };
        let edge = GAP * k;
        el.pin(Some(edge), Some(edge), None, None)
            .size(
                (wide + (to - wide) * k).max(0.0),
                (high - 2.0 * edge).max(0.0),
            )
            .radius(size::RADIUS_XL * k);
    });
    el.opacity(move || 1.0 - away.get())
        .visible(memo(move || away.get() < 1.0));
    el.bg(move || {
        if state.get() == Scene::Still {
            still_blue()
        } else {
            Fill::from(rgb(0))
        }
    });
    let mark = memo(move || state.get() == Scene::Still);
    el.child(
        col()
            .center()
            .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
            .child_if(mark, || marks::klein_mark(96.0)),
    );
    Pigment {
        el: hidden(el),
        state,
    }
}

/// `radial-gradient(120% 90% at 30% 15%, #0a3ad0, #001c78)`. CSS mixes as the colours are written, Hayai as they look: two
/// more colours on the way keep them together.
fn still_blue() -> Fill {
    let at = |k: f32| {
        let part = |from: f32, to: f32| (from + (to - from) * k).round() as u32;
        rgb(part(10.0, 0.0) << 16 | part(58.0, 28.0) << 8 | part(208.0, 120.0))
    };
    let third = 1.0 / 3.0;
    Fill::radial(
        (0.3, 0.15),
        (1.2, 0.9),
        &[
            (0.0, at(0.0)),
            (third, at(third)),
            (2.0 * third, at(2.0 * third)),
            (1.0, at(1.0)),
        ],
    )
}
