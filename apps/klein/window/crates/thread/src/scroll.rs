//! Where the reader is in a chat: at its end and following it, or further up.

use hayai::*;
use std::{cell::{Cell, RefCell}, rc::Rc, time::{Duration, Instant}};

/// As near to the end as counts for being there.
const SLACK: f32 = 8.0;
/// How long something shown holds still while the folds above it ease open.
const ANCHOR: Duration = Duration::from_millis(600);
/// Rows are drawn a frame or two after they are asked for.
const TRIES: u32 = 45;

pub(crate) struct Scroll {
    list: Rc<Cell<Option<El>>>,
    /// At the end, and going along with it.
    pub following: Signal<bool>,
    /// What the composer covers at the bottom.
    pub under: Signal<f32>,
    last: Rc<Cell<(f32, f32)>>,
    /// Holds something in place. Ends when the reader scrolls.
    anchor: Rc<RefCell<Option<Timer>>>,
}

impl Scroll {
    pub fn new() -> Scroll {
        Scroll { list: Rc::default(), following: signal(true), under: signal(0.0), last: Rc::default(), anchor: Rc::default() }
    }
    pub fn list(&self) -> Option<El> {
        self.list.get()
    }
    /// Watches the list the turns are in.
    pub fn watch(&self, list: El) {
        self.list.set(Some(list));
        let (at, size, all) = (list.scrolled(), list.measured(), list.content_size());
        let (following, last) = (self.following, self.last.clone());
        let height = Cell::new(0.0);
        effect(move || {
            let (y, h, whole) = (at.get().1, size.get().1, all.get().1);
            let (before, tall) = last.replace((y, whole));
            let shrank = h < height.replace(h);
            if h <= 0.0 {
                return;
            }
            // stick_to_end follows new rows, but the viewport can also shrink
            // over the same rows. Follow even the last few pixels of a dock animation.
            if shrank && following.peek() && y >= before - 1.0 && whole - h > y {
                list.scroll_to(None, Some(whole - h), false);
            }
            if whole - h - y <= SLACK {
                following.set(true);
            } else if y < before - 1.0 && whole >= tall {
                // Only going up lets go: more below is what following is for.
                following.set(false);
            }
        });
        let held = self.list.clone();
        on_cleanup(move || held.set(None));
    }
    pub fn let_go(&self) {
        self.following.set(false);
    }
    /// The reader moved: nothing is held in place any more.
    pub fn taken_over(&self) {
        if let Some(anchor) = self.anchor.borrow_mut().take() {
            anchor.stop();
        }
    }
    pub fn to_end(&self, animate: bool) {
        self.taken_over();
        self.following.set(true);
        if let Some(list) = self.list() {
            list.scroll_to(None, Some(f32::MAX / 4.0), animate && !reduced_motion());
        }
    }
    /// A page is what can be seen above the composer, less two lines to go on from.
    pub fn press(&self, key: &Key) {
        let Some(list) = self.list() else { return };
        let (at, view) = (list.scroll_position().1, list.measured().peek().1);
        self.taken_over();
        let to = match key {
            Key::Home => 0.0,
            Key::End => return self.to_end(false),
            Key::PageUp => at - (view - 60.0).max(80.0),
            _ => at + (view - 60.0).max(80.0),
        };
        list.scroll_to(None, Some(to.max(0.0)), false);
    }
    /// Scrolls so that what `find` gives is a quarter down, and holds it there for a moment.
    pub fn bring(&self, turn: Option<usize>, find: impl Fn() -> Option<El> + 'static) {
        self.place(turn, bounds(find), |view, row| view.y + view.h / 4.0 - row.y);
    }
    /// The same in the middle.
    pub fn center(&self, turn: Option<usize>, find: impl Fn() -> Option<El> + 'static) {
        self.place(turn, bounds(find), |view, row| view.y + (view.h - row.h) / 2.0 - row.y);
    }
    /// No further than it takes for all of it to be in view.
    pub fn show(&self, turn: Option<usize>, find: impl Fn() -> Option<El> + 'static) {
        self.place(turn, bounds(find), |view, row| {
            let (above, below) = (view.y - row.y, row.y + row.h - (view.y + view.h));
            if above > 0.0 { above } else { -below.max(0.0) }
        });
    }
    /// A place in the window, in the middle unless it can be seen already: below the room `top` takes, above the composer.
    pub fn hold(&self, turn: Option<usize>, top: f32, find: impl Fn() -> Option<Rect> + 'static) {
        let (under, held) = (self.under, Cell::new(None::<f32>));
        self.place(turn, find, move |view, at| {
            let to = held.get().unwrap_or_else(|| {
                let (from, to) = (view.y + top, view.y + view.h - under.peek() - 16.0);
                let y = if at.y < from || at.y + at.h > to { from + (to - from - at.h).max(0.0) / 2.0 } else { at.y };
                held.set(Some(y));
                y
            });
            to - at.y
        });
    }
    /// `off` is how far down the row has to go.
    fn place(&self, turn: Option<usize>, find: impl Fn() -> Option<Rect> + 'static, off: impl Fn(Rect, Rect) -> f32 + 'static) {
        let Some(list) = self.list() else { return };
        self.taken_over();
        self.let_go();
        if find().is_none() && let Some(turn) = turn {
            list.scroll_to_row(turn, 0.0, false);
        }
        let (tries, until) = (Cell::new(0u32), Cell::new(None::<Instant>));
        // Where the view and the row were a frame ago, unless this moved them.
        let before = Cell::new(None::<(f32, f32)>);
        let (anchor, following) = (self.anchor.clone(), self.following);
        let timer = on_frame(move |_| {
            tries.set(tries.get().saturating_add(1));
            let done = match find() {
                Some(row) => {
                    let view = list.bounds();
                    let off = -off(view, row);
                    let at = list.scroll_position().1;
                    // Both moved as one: the reader scrolls.
                    if let Some((was, high)) = before.replace(Some((at, row.y))) && (at - was).abs() > 1.0 && (at - was + row.y - high).abs() < 1.0 {
                        tries.set(u32::MAX);
                    }
                    if tries.get() < u32::MAX && row.h > 0.0 && off.abs() > 0.5 {
                        let to = at + off;
                        before.set(None);
                        list.scroll_to(None, Some(to.max(0.0)), false);
                    }
                    let end = until.get().unwrap_or_else(|| {
                        until.set(Some(Instant::now() + ANCHOR));
                        Instant::now() + ANCHOR
                    });
                    tries.get() == u32::MAX || Instant::now() > end
                }
                None => tries.get() > TRIES,
            };
            if done {
                if let Some(anchor) = anchor.borrow_mut().take() {
                    anchor.stop();
                }
                // Back at the end, it follows again.
                let (view, all) = (list.measured().peek().1, list.content_size().peek().1);
                if all - view - list.scroll_position().1 <= SLACK {
                    following.set(true);
                }
            }
        });
        *self.anchor.borrow_mut() = Some(timer);
    }
}

fn bounds(find: impl Fn() -> Option<El> + 'static) -> impl Fn() -> Option<Rect> + 'static {
    move || find().map(|el| el.bounds())
}
