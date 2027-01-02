//! The page strip down the pane's left side.

use std::cell::RefCell;
use std::rc::Rc;

use hayai::*;
use klein_kit::{Bar, Kind, item_button, scroller};
use klein_look::{Type, fade, size, tokens, words};

use super::view::{View, draw_page};

const WIDE: f32 = 76.0;
const GAP: f32 = 10.0;
/// The gap to the number, and the number.
const UNDER: f32 = 4.0 + 20.0;

pub(super) fn thumbs(view: &Rc<View>) -> El {
    let (doc, page) = (view.doc, view.page);
    col().shrink(0.0).w(98.0).dynamic({
        let view = view.clone();
        move || {
            // Another version of the file has other pages.
            let doc = doc.get();
            untrack(|| {
                let mut tops = Vec::with_capacity(doc.sizes.len());
                let mut y = 16.0;
                for size in &doc.sizes {
                    tops.push(y);
                    y += WIDE * (size.height / size.width.max(1.0)) as f32 + UNDER + GAP;
                }
                let tiles: Rc<RefCell<Vec<El>>> = Rc::default();
                let list = col().gap(GAP).pad_each(0.0, 16.0, size::SCROLLBAR, 16.0).align(Align::Center);
                let strip = scroller(list, Bar::PAGE);
                strip.view.grow();
                let (at, room) = (strip.view.scrolled(), strip.view.measured());
                let all = doc.sizes.iter().enumerate().map(|(index, size)| {
                    let number = index + 1;
                    let high = WIDE * (size.height / size.width.max(1.0)) as f32;
                    let top = tops[index];
                    let near = memo(move || {
                        let (y, tall) = (at.get().1, room.get().1);
                        tall > 0.0 && top + high > y - 200.0 && top < y + tall + 200.0
                    });
                    let seen = signal(false);
                    effect(move || if near.get() { seen.set(true) });
                    tile(&view, number, high, seen, &tiles)
                });
                let all: Vec<El> = all.collect();
                tiles.borrow_mut().clone_from(&all);
                list.children(all);
                // The page being read stays in sight in the strip.
                effect(move || {
                    let (now, tall) = (page.get(), room.get().1);
                    if tall <= 0.0 || now > tops.len() {
                        return;
                    }
                    let y = at.peek().1;
                    let (top, end) = (tops[now - 1], tops.get(now).map_or(tops[now - 1] + 200.0, |next| next - GAP));
                    if top < y {
                        strip.view.scroll_to(None, Some(top), false);
                    } else if end > y + tall {
                        strip.view.scroll_to(None, Some(end - tall), false);
                    }
                });
                vec![strip.el.fill().role(Role::Group).label("Pages").arrow_keys(Arrows::Column)]
            })
        }
    })
}

fn tile(view: &Rc<View>, number: usize, high: f32, seen: Signal<bool>, tiles: &Rc<RefCell<Vec<El>>>) -> El {
    let (own, doc, page) = (view.clone(), view.doc.peek(), view.page);
    let current = memo(move || page.get() == number);
    let go = view.clone();
    let el = item_button(Kind::Tile, false, move || go.go_to(number), move |feel| {
        let paper = col().w(WIDE).h(high).radius(2.0).bg(rgb(0xFFFFFF));
        paper.shadows(move || {
            let t = tokens();
            let (color, spread) = match (current.get(), feel.hover()) {
                (true, _) => (t.foreground, 2.0),
                (_, true) => (fade(t.foreground, 0.28), 1.0),
                _ => (fade(t.foreground, 0.12), 1.0),
            };
            vec![Shadow { color, x: 0.0, y: 0.0, blur: 0.0, spread }]
        });
        let drawing = move || {
            let drawn = draw_page(own.app, doc.clone(), number, { let wide = doc.sizes[number - 1].width; move || f64::from(WIDE) / wide });
            canvas(move |to| {
                if let Some(shown) = drawn.get() {
                    to.picture(&shown, 0.0, 0.0, to.w(), to.h(), 2.0);
                }
            })
            .fill()
        };
        let label = words(number.to_string(), Type::new(size::TEXT_MICRO, 20.0).tabular());
        let label = label.color(move || if current.get() { tokens().foreground } else { tokens().muted });
        vec![col().align(Align::Center).gap(4.0).children([paper.child(col().fill().child_if(seen, drawing)), label])]
    });
    let (own, all) = (view.clone(), tiles.clone());
    el.shrink(0.0).radius(2.0).label(format!("Page {number}")).on_key(move |key| {
        let to = match key.key {
            Key::Down => number + 1,
            Key::Up => number.saturating_sub(1),
            Key::Home => 1,
            Key::End => all.borrow().len(),
            _ => return false,
        };
        if !key.down {
            return true;
        }
        let next = to.checked_sub(1).and_then(|at| all.borrow().get(at).copied());
        if let Some(next) = next {
            next.focus();
            own.go_to(to);
        }
        true
    });
    el.selected(current);
    view.within.part(el)
}
