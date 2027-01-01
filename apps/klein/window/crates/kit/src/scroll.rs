//! What scrolls: Klein's scrollbars beside it, and edges that fade.

use hayai::*;
use klein_look::{fade, tokens};
use std::{cell::Cell, rc::Rc};

/// How wide the strip of a scrollbar is, and the thumb in it.
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Bar {
    pub strip: f32,
    /// Free around the thumb.
    pub edge: f32,
}
impl Bar {
    /// `--scrollbar-size`: 10, with a thumb of 4.
    pub const PAGE: Bar = Bar { strip: 10.0, edge: 3.0 };
    /// In menus: 6.
    pub const MENU: Bar = Bar { strip: 6.0, edge: 1.0 };
    /// In the composer's menus: 4.
    pub const LIST: Bar = Bar { strip: 4.0, edge: 0.0 };
}

/// Something that scrolls.
#[derive(Clone, Copy)]
pub struct Scroller {
    /// To put into the layout. Give it a size, or a largest one.
    pub el: El,
    /// What scrolls in it, for `scroll_to` and the like.
    pub view: El,
}

/// Scrolls `content` up and down. The bar lies over its right edge: leave `strip` free there.
pub fn scroller(content: El, bar: Bar) -> Scroller {
    let view = col().scroll().scrollbars(Bars::Never).focus_ring(false).shrink(1.0).min_h(0.0).child(content);
    let el = col().children([view, scrollbar(view, bar)]);
    Scroller { el, view }
}

/// The bar for something that scrolls already. Goes in beside it, and keeps to the right edge of both.
pub fn scrollbar(view: El, bar: Bar) -> El {
    /// Chromium never makes one of its styled thumbs shorter.
    const LEAST: f32 = 20.0;
    let (at, size, all) = (view.scrolled(), view.measured(), view.content_size());
    // How long the thumb is, and where.
    let place = memo(move || {
        let (h, whole) = (size.get().1, all.get().1);
        if whole <= h + 0.5 || h <= 0.0 {
            return None;
        }
        let long = (h * h / whole).max(LEAST).min(h);
        Some((long, (at.get().1 / (whole - h)).clamp(0.0, 1.0) * (h - long)))
    });
    let (thumb, held) = (col(), signal(None::<f32>));
    let over = thumb.hovered();
    let (high, edge) = (bar.strip - 2.0 * bar.edge, bar.edge);
    let paint = col().click_through().pin(Some(edge), Some(edge), Some(edge), Some(edge)).radius(high / 2.0)
        .bg(move || fade(tokens().foreground, if over.get() || held.get().is_some() { 0.24 } else { 0.12 }));
    effect(move || {
        let (long, y) = place.get().unwrap_or_default();
        thumb.h(long).pin(Some(0.0), Some(y), Some(0.0), None);
    });
    let grip = Rc::new(Cell::new(0.0));
    let to = move |y: f32| {
        let (h, whole) = (size.peek().1, all.peek().1);
        let Some((long, _)) = place.peek() else { return };
        view.scroll_to(None, Some((y / (h - long).max(1.0)).clamp(0.0, 1.0) * (whole - h)), false);
    };
    thumb.child(paint);
    col().pin(None, Some(0.0), Some(0.0), None).w(bar.strip).h(move || if place.get().is_some() { size.get().1 } else { 0.0 }).clip().cursor(Cursor::Arrow).keep_focus()
        .semantics(|s| s.hidden = true).child(thumb)
        .on_event(move |e| match e {
            Event::Down(p) if p.button == PointerButton::Left => {
                let Some((long, y)) = place.peek() else { return false };
                if p.y >= y && p.y < y + long {
                    grip.set(p.y - y);
                    held.set(Some(p.y));
                } else {
                    // Beside the thumb it goes a page that way.
                    let (h, now) = (size.peek().1, at.peek().1);
                    view.scroll_to(None, Some((now + if p.y < y { -0.875 * h } else { 0.875 * h }).clamp(0.0, all.peek().1 - h)), false);
                }
                true
            }
            Event::Move(p) if held.peek().is_some() => {
                to(p.y - grip.get());
                true
            }
            Event::Up(_) | Event::Cancel => {
                held.set(None);
                true
            }
            _ => false,
        })
}

/// Lets what scrolls in `view` fade out at the top and the bottom, as far as there is more that way.
pub fn fading_edges(view: El, top: f32, bottom: f32) -> El {
    let (at, size, all) = (view.scrolled(), view.measured(), view.content_size());
    effect(move || {
        let (y, h, whole) = (at.get().1, size.get().1, all.get().1);
        view.fade_edges(y.clamp(0.0, top), 0.0, (whole - h - y).clamp(0.0, bottom), 0.0);
    });
    view
}
