//! Rows that leave at an edge of the list go out of focus there: under the names at the top, and at the foot until the
//! last row is in view.

use hayai::*;
use klein_look::surface::Frost;
use klein_look::{fade, tokens};

use crate::base::INSET;

/// A strip is so many steps of ever less blur, as Hayai cannot fade a blur out.
const STEPS: u32 = 4;

fn strip(high: f32, sharp: f32, blur: f32, ground: f32, top: bool, seen: Signal<f32>) -> El {
    let e = col().h(high).clip().click_through();
    for step in 0..STEPS {
        let part = col().h(sharp + (high - sharp) * step as f32 / (STEPS - 1) as f32).material(Frost::blur(blur / STEPS as f32).material(Color::CLEAR));
        e.child(if top { part.pin(Some(0.0), Some(0.0), Some(0.0), None) } else { part.pin(Some(0.0), None, Some(0.0), Some(0.0)) });
    }
    // The ground over it quiets what is blurred.
    let (middle, full, soft) = if top { (0.0, 0.4, high - sharp) } else { (1.0, 0.2, high - sharp) };
    let wash = col().fill().fade_edges(if top { 0.0 } else { soft }, 0.0, if top { soft } else { 0.0 }, 0.0).child(col().fill().bg(move || {
        let (a, b) = (fade(tokens().background, ground), fade(tokens().background, 0.0));
        Fill::radial((0.3, middle), (0.8, 1.0), &[(0.0, a), (full, a), (1.0, b)])
    }));
    e.child(wash.pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))).opacity(seen).visible(move || seen.get() > 0.0)
}

/// The strip at the top, for a group: it stands over the group's rows and under its name, once there is something above.
/// A name only comes before what is in its own group, so each has one.
pub fn under_name(view: El, group: El) -> El {
    let (own, all) = (group.placed(), view.placed());
    let seen = memo(move || ((all.get().y - own.get().y) / 24.0).clamp(0.0, 1.0));
    col().h(0.0).sticky(0.0).z(2).click_through().child(strip(58.0, 40.0, 10.0, 0.64, true, seen).pin(Some(-INSET), Some(0.0), Some(-INSET), None))
}

/// The one at the foot, over the whole list.
pub fn at_foot(view: El) -> El {
    let (at, all, own) = (view.scrolled(), view.content_size(), view.measured());
    let seen = memo(move || ((all.get().1 - own.get().1 - at.get().1) / 24.0).clamp(0.0, 1.0));
    strip(40.0, 8.0, 6.0, 0.60, false, seen).pin(Some(0.0), None, Some(0.0), Some(0.0))
}
