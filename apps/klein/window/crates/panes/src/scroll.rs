//! What klein-kit has no scrollbar for: sideways.

use std::cell::Cell;

use hayai::*;
use klein_look::{fade, size, tokens};

/// The bar along the lower edge of `view`, while what is in it is wider. Goes in beside it.
pub fn scrollbar_across(view: El) -> El {
    let (at, room, all) = (view.scrolled(), view.measured(), view.content_size());
    let place = memo(move || {
        let (wide, whole) = (room.get().0, all.get().0);
        if whole <= wide + 0.5 || wide <= 0.0 {
            return None;
        }
        let long = (wide * wide / whole).max(20.0).min(wide);
        Some((long, (at.get().0 / (whole - wide)).clamp(0.0, 1.0) * (wide - long)))
    });
    let (thumb, held) = (col(), signal(None::<f32>));
    let over = thumb.hovered();
    let ink = move || fade(tokens().foreground, if over.get() || held.get().is_some() { 0.24 } else { 0.12 });
    thumb.child(col().click_through().pin(Some(3.0), Some(3.0), Some(3.0), Some(3.0)).radius(2.0).bg(ink));
    effect(move || {
        let (long, x) = place.get().unwrap_or_default();
        thumb.w(long).pin(Some(x), Some(0.0), None, Some(0.0));
    });
    let grip = Cell::new(0.0);
    let bar = col().pin(Some(0.0), None, None, Some(0.0)).h(size::SCROLLBAR).w(move || if place.get().is_some() { room.get().0 } else { 0.0 });
    bar.clip().cursor(Cursor::Arrow).keep_focus().semantics(|s| s.hidden = true).child(thumb).on_event(move |event| {
        let (wide, whole) = (room.peek().0, all.peek().0);
        match event {
            Event::Down(down) if down.button == PointerButton::Left => {
                let Some((long, x)) = place.peek() else { return false };
                if (x..x + long).contains(&down.x) {
                    grip.set(down.x - x);
                    held.set(Some(down.x));
                } else {
                    let step = if down.x < x { -0.875 * wide } else { 0.875 * wide };
                    view.scroll_to(Some((at.peek().0 + step).clamp(0.0, whole - wide)), None, false);
                }
                true
            }
            Event::Move(now) if held.peek().is_some() => {
                let Some((long, _)) = place.peek() else { return true };
                let part = ((now.x - grip.get()) / (wide - long).max(1.0)).clamp(0.0, 1.0);
                view.scroll_to(Some(part * (whole - wide)), None, false);
                true
            }
            Event::Up(_) | Event::Cancel => {
                held.set(None);
                true
            }
            _ => false,
        }
    })
}
