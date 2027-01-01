//! Tooltips. Klein's are those of the browser (`title`), so they look and behave like Chromium's: text beside the pointer
//! after it has rested for half a second.

use hayai::*;
use klein_look::{Type, tokens, words};
use std::{cell::{Cell, RefCell}, rc::Rc, time::Duration};

/// How long the pointer has to rest.
const REST: Duration = Duration::from_millis(500);
/// And how long the tooltip then stays.
const STAYS: Duration = Duration::from_secs(10);
/// From the tip of the pointer.
const AWAY: (f32, f32) = (10.0, 15.0);

pub trait Tip {
    /// `title`: shown beside the resting pointer, and never for the keyboard. Nothing while it is empty.
    fn title<M>(self, s: impl Prop<String, M>) -> Self;
}
impl Tip for El {
    fn title<M>(self, s: impl Prop<String, M>) -> El {
        let s = crate::base::live(s, String::new());
        let (at, wait, open) = (Rc::new(Cell::new((0.0, 0.0))), Rc::new(RefCell::new(None::<Timer>)), Rc::new(Cell::new(None::<Overlay>)));
        let gone = {
            let (wait, open) = (wait.clone(), open.clone());
            move || {
                if let Some(t) = wait.take() {
                    t.stop();
                }
                if let Some(o) = open.take() {
                    o.close();
                }
            }
        };
        let end = gone.clone();
        on_cleanup(end);
        let rest = {
            let (at, wait, open) = (at.clone(), wait.clone(), open.clone());
            move || {
                if open.get().is_some_and(|o| o.is_open()) {
                    return;
                }
                if let Some(t) = wait.take() {
                    t.stop();
                }
                let (at, open) = (at.clone(), open.clone());
                *wait.borrow_mut() = Some(after(REST, move || {
                    if s.peek().is_empty() {
                        return;
                    }
                    let (x, y) = at.get();
                    let o = bubble(x, y, s);
                    open.set(Some(o));
                    after(STAYS, move || o.close());
                }));
            }
        };
        let left = gone.clone();
        self.on_hover(move |over| if !over { left() });
        self.on_event(move |e| {
            match e {
                Event::Move(p) => {
                    at.set((p.wx, p.wy));
                    rest();
                }
                Event::Down(_) => gone(),
                _ => {}
            }
            false
        })
    }
}

fn bubble(x: f32, y: f32, s: Signal<String>) -> Overlay {
    let at = Rect { x: x + AWAY.0, y, w: 0.0, h: 0.0 };
    overlay(at).side(Side::Below).align(Align::Start).gap(AWAY.1).margin(0.0).passive().motion(Motion::FADE.spring(Spring { response: 0.1, damping: 1.0 })).open(move || {
        let paper = || if tokens().dark { rgb(0x202124) } else { rgb(0xFFFFFF) };
        let edge = || if tokens().dark { rgb(0xFFFFFF).a(0.10) } else { rgb(0).a(0.14) };
        col().role(Role::Tooltip).pad(8.0, 4.0).max_w(800.0).radius(2.0).bg(paper).border(1.0, edge)
            .child(words(s, Type::new(12.0, 16.0)).color(|| if tokens().dark { rgb(0xE8EAED) } else { rgb(0x202124) }))
    })
}
