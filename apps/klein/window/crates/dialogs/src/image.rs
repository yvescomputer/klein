//! An image at full size, over everything. A click anywhere or Escape puts it away.

use crate::common::counted;
use hayai::*;
use klein_app::App;
use klein_kit::{Feel, ring};
use klein_look::{Type, fade, icons, motion, size, words};
use std::rc::Rc;

/// The words and the cross under it, on black in every theme.
const INK: u32 = 0xC9C9CD;

/// Shows `picture`, which is called `name`.
pub fn view_image(app: App, name: &str, picture: Picture) -> Overlay {
    viewer(app, name, signal(Some(picture)))
}

/// The same for an image that is still on its way: it shows once `picture` has one.
pub fn view_image_later(app: App, name: &str, picture: impl Fn() -> Option<Picture> + 'static) -> Overlay {
    viewer(app, name, memo(picture))
}

fn viewer(app: App, name: &str, shown: Signal<Option<Picture>>) -> Overlay {
    let name = name.to_string();
    let closed = counted(app);
    let me = Rc::new(std::cell::Cell::new(None::<Overlay>));
    let close = me.clone();
    let close = move || if let Some(o) = close.get() { o.close() };
    let o = overlay(Anchor::Window).within(Align::Stretch, Align::Stretch).margin(0.0).modal(Color::CLEAR).motion(None).on_close(closed).open(move || {
        let window = window_size(this_window());
        let pic = col().shrink(1.0).min_h(0.0).center();
        pic.child_if(memo(move || shown.with(Option::is_some)), {
            let name = name.clone();
            move || {
                let p = shown.peek().unwrap();
                let e = image(p.clone()).fit(Fit::Contain).placeholder(Color::CLEAR).radius(size::RADIUS_MD).role(Role::Image).label(name.clone());
                // As big as it is, and smaller where there is no room. One from a file knows its size once it was read.
                let size = signal(p.size());
                effect(move || {
                    let (w, h) = window.get();
                    if let Some((pw, ph)) = size.get() {
                        let k = ((w - 48.0) / pw as f32).min((h - 96.0) / ph as f32).clamp(0.0, 1.0);
                        e.size(pw as f32 * k, ph as f32 * k);
                    }
                });
                e.on_load(move |r| if let Ok(s) = r { size.set(Some(*s)) });
                e
            }
        });
        let cross = row().center().size(24.0, 24.0).radius(size::RADIUS_SM).shrink(0.0);
        let feel = Feel::of(cross, signal(false));
        cross.bg(motion::eased(move || if feel.hover() { rgb(0xFFFFFF).a(0.12) } else { Color::CLEAR }, motion::FAST, motion::EASE));
        cross.child(klein_look::icon(icons::X, 14.0).color(motion::eased(move || if feel.hover() { rgb(0xFFFFFF) } else { rgb(INK) }, motion::FAST, motion::EASE)));
        cross.role(Role::Button).label("Close image").autofocus().on_click(close.clone());
        ring(cross, size::RADIUS_SM, 1.0, move || feel.key());
        let caption = row().align(Align::Center).gap(6.0).shrink(0.0).children([words(name.clone(), Type::new(size::TEXT_META, 20.0)).color(|| rgb(INK)).one_line().shrink(1.0).min_w(0.0), cross]);
        let there = signal(false);
        let seen = motion::eased(move || if there.get() { 1.0 } else { 0.0 }, motion::FAST, motion::EASE_CSS);
        there.set(true);
        let all = col().fill().center().gap(12.0).pad(24.0, 24.0).bg(|| fade(rgb(0), 0.78)).opacity(seen).children([pic, caption]);
        all.role(Role::Dialog).label(name.clone()).semantics(|s| s.modal = true);
        all.skip_tab().focus_ring(false).on_click(close.clone())
    });
    me.set(Some(o));
    o
}
