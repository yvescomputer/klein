//! Where what floats goes: beside what it belongs to, turned over when there is no room, and never out of the window.

use hayai::*;
use std::{cell::RefCell, rc::Rc};

/// What something floating has to go by. All in logical pixels of the window.
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Room {
    /// What it belongs to. Without size for a point.
    pub anchor: Rect,
    /// How big it is itself.
    pub size: (f32, f32),
    pub window: (f32, f32),
}
impl Room {
    fn clamp(self, x: f32, y: f32) -> (f32, f32) {
        let ((w, h), (ww, wh)) = (self.size, self.window);
        // In this order the left and upper edges win when it is too big for the window.
        (x.min(ww - w - 8.0).max(8.0), y.min(wh - h - 8.0).max(8.0))
    }
    /// A menu where one clicked.
    pub fn at_point(self) -> (f32, f32) {
        self.clamp(self.anchor.x, self.anchor.y)
    }
    /// A menu under a button, their right edges in line, or over it when only there is enough room.
    pub fn under_end(self) -> (f32, f32) {
        let (a, (w, h)) = (self.anchor, self.size);
        let mut y = a.y + a.h + 4.0;
        if y + h > self.window.1 - 8.0 && a.y > h + 12.0 {
            y = a.y - h - 4.0;
        }
        self.clamp(a.x + a.w - w, y)
    }
    /// The list of a select box: under it and as far left, or over it.
    pub fn under_start(self) -> (f32, f32) {
        let (a, (w, h)) = (self.anchor, self.size);
        let below = a.y + a.h + 4.0;
        let y = if below + h > self.window.1 - 8.0 { (a.y - 4.0 - h).max(8.0) } else { below };
        (a.x.min(self.window.0 - w - 8.0).max(8.0), y)
    }
}

/// What something floating belongs to.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum At {
    Point(f32, f32),
    El(El),
}

/// How a popover behaves.
#[derive(Clone)]
#[must_use]
pub struct Popover {
    at: At,
    place: Rc<dyn Fn(Room) -> (f32, f32)>,
    focus: bool,
    keeps: Rc<dyn Fn() -> bool>,
    on_close: Rc<dyn Fn()>,
}
impl Popover {
    /// `place` says where its left and top go; see `Room`.
    pub fn new(at: At, place: impl Fn(Room) -> (f32, f32) + 'static) -> Popover {
        Popover { at, place: Rc::new(place), focus: true, keeps: Rc::new(|| false), on_close: Rc::new(|| ()) }
    }
    /// The keyboard stays where it is.
    pub fn no_focus(self) -> Popover {
        Popover { focus: false, ..self }
    }
    /// While this is true, neither Escape nor a press outside closes it.
    pub fn keeps(self, f: impl Fn() -> bool + 'static) -> Popover {
        Popover { keeps: Rc::new(f), ..self }
    }
    pub fn on_close(self, f: impl Fn() + 'static) -> Popover {
        Popover { on_close: Rc::new(f), ..self }
    }
    /// Opens it with the panel `build` makes. A press outside closes it and does what it always does, as do Escape and another
    /// window. It is gone at once, as in Klein.
    pub fn open(self, build: impl FnOnce(Signal<(f32, f32)>) -> El) -> Overlay {
        let Popover { at, place, focus, keeps, on_close } = self;
        // Hayai's own placing shifts where Klein turns over, so this one lies over the whole window and the panel finds its
        // place in it. Both are known before anything is drawn.
        let o = overlay(Anchor::Window).within(Align::Stretch, Align::Stretch).margin(0.0).sparse().click_through().motion(None);
        let o = if focus { o } else { o.no_focus() };
        let state = window_state(this_window());
        let shown = o.may_close(move || !keeps()).on_close(move || on_close()).open(move || {
            let root = col().fill();
            let window = root.measured();
            let anchor = match at {
                At::Point(x, y) => signal(Rect { x, y, w: 0.0, h: 0.0 }),
                At::El(e) => e.placed(),
            };
            let panel = build(window).pin(Some(0.0), Some(0.0), None, None);
            let size = panel.measured();
            effect(move || {
                let (size, window) = (size.get(), window.get());
                if size.1 > 0.0 && window.1 > 0.0 {
                    let (x, y) = place(Room { anchor: anchor.get(), size, window });
                    panel.pin(Some(x), Some(y), None, None);
                }
            });
            root.child(panel)
        });
        // Klein closes its menus when another window gets the keyboard.
        if state.peek().active {
            let watch = Rc::new(RefCell::new(None::<Scope>));
            let own = watch.clone();
            let s = untrack(|| scope(|| effect(move || {
                if !state.get().active && shown.is_open() {
                    shown.close();
                }
                if !shown.is_open() {
                    let own = own.clone();
                    after(std::time::Duration::ZERO, move || drop(own.take()));
                }
            })).1);
            *watch.borrow_mut() = Some(s);
        }
        shown
    }
}

/// Something that is open now and then. Closes it when the scope it is made in ends.
#[derive(Clone, Copy)]
pub(crate) struct Opened {
    now: Signal<Option<Overlay>>,
}
impl Opened {
    pub fn new() -> Opened {
        let now = signal(None::<Overlay>);
        on_cleanup(move || if let Some(o) = now.peek() { o.close() });
        Opened { now }
    }
    pub fn is(self) -> bool {
        self.now.get().is_some()
    }
    pub fn peek(self) -> bool {
        self.now.peek().is_some()
    }
    pub fn set(self, o: Overlay) {
        self.now.set(Some(o));
    }
    /// For its `on_close`.
    pub fn gone(self) {
        self.now.set(None);
    }
    pub fn close(self) {
        if let Some(o) = self.now.peek() {
            o.close();
        }
    }
}

/// Follows a pointer that really moves: rows that scroll under a resting one get nothing.
pub(crate) fn on_real_move(el: El, last: Rc<std::cell::Cell<Option<(f32, f32)>>>, f: impl Fn() + 'static) -> El {
    el.on_event(move |e| {
        if let Event::Move(p) = e {
            let now = (p.wx, p.wy);
            if last.replace(Some(now)).is_some_and(|was| was != now) {
                f();
            }
        }
        false
    })
}
