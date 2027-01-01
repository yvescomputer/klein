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
    bar_along(view, bar, false, || 0.0)
}
/// The same where what scrolls goes on for `below` under something at the foot that `view` itself ends at.
pub fn scrollbar_over(view: El, bar: Bar, below: impl Fn() -> f32 + Copy + 'static) -> El {
    bar_along(view, bar, false, below)
}

/// The same for what scrolls sideways. It keeps to the lower edge.
pub fn scrollbar_x(view: El, bar: Bar) -> El {
    bar_along(view, bar, true, || 0.0)
}

/// Leaves the room for the bars of `view` that they have in Chromium, while there is something to scroll.
pub fn beside_bars(view: El, bar: Bar) -> El {
    let (size, all) = (view.measured(), view.content_size());
    let over = memo(move || {
        let (size, all) = (size.get(), all.get());
        (all.0 > size.0 + 0.5, all.1 > size.1 + 0.5)
    });
    effect(move || {
        let (across, down) = over.get();
        view.pad_each(0.0, 0.0, if down { bar.strip } else { 0.0 }, if across { bar.strip } else { 0.0 });
    });
    view
}

fn bar_along(view: El, bar: Bar, across: bool, below: impl Fn() -> f32 + Copy + 'static) -> El {
    /// Chromium never makes one of its styled thumbs shorter.
    const LEAST: f32 = 20.0;
    let way = move |(x, y): (f32, f32)| if across { x } else { y };
    let go = move |to: f32| if across { view.scroll_to(Some(to), None, false) } else { view.scroll_to(None, Some(to), false) };
    let (at, size, all) = (view.scrolled(), view.measured(), view.content_size());
    // How long the thumb is, and where.
    let place = memo(move || {
        let below = below();
        let (h, whole) = (way(size.get()), way(all.get()) + below);
        if h <= 0.0 {
            return None;
        }
        let h = h + below;
        if whole <= h + 0.5 {
            return None;
        }
        let long = (h * h / whole).max(LEAST).min(h);
        Some((long, (way(at.get()) / (whole - h)).clamp(0.0, 1.0) * (h - long)))
    });
    let (thumb, held) = (col(), signal(None::<f32>));
    let over = thumb.hovered();
    let (high, edge) = (bar.strip - 2.0 * bar.edge, bar.edge);
    let paint = col().click_through().pin(Some(edge), Some(edge), Some(edge), Some(edge)).radius(high / 2.0)
        .bg(move || fade(tokens().foreground, if over.get() || held.get().is_some() { 0.24 } else { 0.12 }));
    effect(move || {
        let (long, y) = place.get().unwrap_or_default();
        if across {
            thumb.w(long).pin(Some(y), Some(0.0), None, Some(0.0));
        } else {
            thumb.h(long).pin(Some(0.0), Some(y), Some(0.0), None);
        }
    });
    let grip = Rc::new(Cell::new(0.0));
    let to = move |y: f32| {
        let (h, whole) = (way(size.peek()), way(all.peek()));
        let Some((long, _)) = place.peek() else { return };
        go((y / (h + untrack(below) - long).max(1.0)).clamp(0.0, 1.0) * (whole - h));
    };
    thumb.child(paint);
    let strip = col();
    let long = move || if place.get().is_some() { way(size.get()) + below() } else { 0.0 };
    if across {
        strip.pin(Some(0.0), None, None, Some(0.0)).h(bar.strip).w(long);
    } else {
        strip.pin(None, Some(0.0), Some(0.0), None).w(bar.strip).h(long);
    }
    strip.clip().cursor(Cursor::Arrow).keep_focus()
        .semantics(|s| s.hidden = true).child(thumb)
        .on_event(move |e| match e {
            Event::Down(p) if p.button == PointerButton::Left => {
                let (Some((long, y)), here) = (place.peek(), way((p.x, p.y))) else { return false };
                if here >= y && here < y + long {
                    grip.set(here - y);
                    held.set(Some(here));
                } else {
                    // Beside the thumb it goes a page that way.
                    let (h, now) = (way(size.peek()), way(at.peek()));
                    go((now + if here < y { -0.875 * h } else { 0.875 * h }).clamp(0.0, way(all.peek()) - h));
                }
                true
            }
            Event::Move(p) if held.peek().is_some() => {
                to(way((p.x, p.y)) - grip.get());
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
