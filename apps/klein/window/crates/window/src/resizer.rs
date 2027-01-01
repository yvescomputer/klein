//! The handle on the list's edge that sets its width. Invisible until the pointer is on it.

use std::cell::Cell;
use std::rc::Rc;

use hayai::*;
use klein_app::App;
use klein_look::motion::{EASE, FAST, eased};
use klein_look::{fade, size, tokens};
use klein_model::pane_widths::{PaneBounds, PaneDrag, PaneEdge, keyed_width};

const MORE: f64 = size::LIST_MORE as f64;

/// Dragging it or its arrow keys give the list a width, a double click the default. Escape gives up a drag. `ease` is
/// told when a width changes in one step.
pub fn resizer(app: App, ease: impl Fn() + Clone + 'static) -> El {
    // In the widths on screen, which are a little more than those saved.
    let pane = move || {
        let PaneBounds { width, min, max } = app.panes().layout.sidebar;
        PaneBounds { width: width + MORE, min: min + MORE, max: max + MORE }
    };
    let e = col().w(7.0).cursor(Cursor::ResizeH).title_zone(Zone::Content);
    let (over, dragging, keyed) = (e.hovered(), signal(false), e.focused_by_key());
    let resting = eased(move || if over.get() { fade(tokens().foreground, 0.22) } else { Color::CLEAR }, FAST, EASE);
    let line = col().w(move || if keyed.get() { 2.0 } else { 1.0 }).click_through().bg(move || {
        if keyed.get() {
            tokens().accent
        } else if dragging.get() {
            fade(tokens().foreground, 0.26)
        } else {
            resting.get()
        }
    });
    let held = Rc::new(Cell::new(None::<PaneDrag>));
    let (back, reset, step) = (ease.clone(), ease.clone(), ease);
    e.child(line.pin(Some(3.0), Some(0.0), None, Some(0.0)))
        .focusable()
        .focus_ring(false)
        .role(Role::Separator)
        .label("Resize sidebar")
        .number(move || {
            let pane = pane();
            (pane.width.round(), pane.min, pane.min.max(pane.max.round()))
        })
        .on_drag(Axis::X, move |drag| match drag.phase {
            Phase::Start => {
                dragging.set(true);
                held.set(Some(PaneDrag {
                    start_x: f64::from(drag.from.0),
                    edge: PaneEdge::Right,
                    pane: untrack(pane),
                    stored: app.sidebar_width.peek(),
                }));
            }
            Phase::Move => {
                if let Some(held) = held.get() {
                    app.resize_sidebar(Some(held.moved(f64::from(drag.at.0)) - MORE));
                }
            }
            Phase::End => dragging.set(false),
            Phase::Cancel => {
                dragging.set(false);
                back();
                if let Some(held) = held.take() {
                    app.resize_sidebar(held.stored);
                }
            }
        })
        .on_double_click(move |_| {
            reset();
            app.resize_sidebar(None);
        })
        .on_key(move |key| {
            if !key.down || key.mods.alt || key.mods.ctrl || key.mods.meta {
                return false;
            }
            let pane = untrack(pane);
            let Some(next) = keyed_width(&klein_list::web_key(key), key.mods.shift, PaneEdge::Right, &pane) else { return false };
            if next != pane.width.round() {
                step();
                app.resize_sidebar(Some(next - MORE));
            }
            true
        })
}
