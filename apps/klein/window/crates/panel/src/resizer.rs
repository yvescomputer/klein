//! The handle on the panel's edge that sets its width.

use std::cell::{Cell, RefCell};
use std::rc::Rc;
use std::time::Duration;

use hayai::*;
use klein_app::App;
use klein_look::motion::{EASE, FAST};
use klein_look::{fade, tokens};
use klein_model::pane_widths::{EASE_MS, PaneBounds, PaneDrag, PaneEdge, keyed_width};

/// True for a little longer than the panel takes to ease to a width that changed in one step.
#[derive(Clone)]
pub struct Easing {
    pub on: Signal<bool>,
    end: Rc<RefCell<Option<Timer>>>,
}
impl Easing {
    pub fn new() -> Easing {
        Easing { on: signal(false), end: Rc::default() }
    }
    fn start(&self) {
        self.on.set(true);
        if let Some(before) = self.end.take() {
            before.stop();
        }
        let on = self.on;
        *self.end.borrow_mut() = Some(after(Duration::from_millis(EASE_MS as u64), move || on.set(false)));
    }
}

fn key_name(key: &Key) -> Option<&'static str> {
    Some(match key {
        Key::Left => "ArrowLeft",
        Key::Right => "ArrowRight",
        Key::Home => "Home",
        Key::End => "End",
        _ => return None,
    })
}

/// Dragging it or its keys give the panel a width; a double click the default. Escape gives up a drag.
pub fn resizer(app: App, easing: Easing) -> El {
    let pane = move || -> PaneBounds { app.panes().layout.panel };
    let stored = move || {
        untrack(|| {
            if app.document_in_front() { app.document_panel_width.peek() } else { app.side_panel_width.peek() }
        })
    };
    let e = col().w(7.0).pin(Some(-3.0), Some(0.0), None, Some(0.0)).z(4).cursor(Cursor::ResizeH);
    let (over, dragging) = (e.hovered(), signal(false));
    let (lit, wait) = (signal(false), Rc::new(RefCell::new(None::<Timer>)));
    // A pointer that only passes over does not light it.
    effect(move || {
        let on = over.get();
        if let Some(before) = wait.take() {
            before.stop();
        }
        if on {
            *wait.borrow_mut() = Some(after(Duration::from_millis(150), move || lit.set(true)));
        } else {
            lit.set(false);
        }
    });
    let key = e.focused_by_key();
    let resting = klein_look::motion::eased(
        move || if lit.get() { fade(tokens().foreground, 0.22) } else { Color::CLEAR },
        FAST,
        EASE,
    );
    let line = col().w(1.0).click_through().pin(Some(3.0), Some(0.0), None, Some(0.0)).bg(move || {
        if key.get() {
            tokens().accent
        } else if dragging.get() {
            fade(tokens().foreground, 0.26)
        } else {
            resting.get()
        }
    });
    let held = Rc::new(Cell::new(None::<PaneDrag>));
    let (steps, back) = (easing.clone(), easing.clone());
    e.child(line)
        .focusable()
        .focus_ring(false)
        .role(Role::Separator)
        .label("Resize panel")
        .number(move || {
            let pane = pane();
            (pane.width.round(), pane.min, pane.min.max(pane.max.round()))
        })
        .on_drag(Axis::X, move |drag| match drag.phase {
            Phase::Start => {
                dragging.set(true);
                held.set(Some(PaneDrag {
                    start_x: f64::from(drag.from.0),
                    edge: PaneEdge::Left,
                    pane: untrack(pane),
                    stored: stored(),
                }));
            }
            Phase::Move => {
                if let Some(held) = held.get() {
                    app.resize_panel(Some(held.moved(f64::from(drag.at.0))));
                }
            }
            Phase::End => dragging.set(false),
            Phase::Cancel => {
                dragging.set(false);
                back.start();
                if let Some(held) = held.take() {
                    app.resize_panel(held.stored);
                }
            }
        })
        .on_double_click({
            let easing = easing.clone();
            move |_| {
                easing.start();
                app.resize_panel(None);
            }
        })
        .on_key(move |event| {
            if !event.down || event.mods.alt || event.mods.ctrl || event.mods.meta {
                return false;
            }
            let pane = untrack(pane);
            let next = key_name(&event.key).and_then(|key| keyed_width(key, event.mods.shift, PaneEdge::Left, &pane));
            let Some(next) = next else { return false };
            if next != pane.width.round() {
                steps.start();
                app.resize_panel(Some(next));
            }
            true
        })
}
