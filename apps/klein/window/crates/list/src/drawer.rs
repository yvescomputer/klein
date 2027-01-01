//! What a row at the list's foot opens into. The row rises and its chats unfold under it, while the list above gives up
//! the room and stays where it was.

use hayai::*;
use klein_look::motion::{DRAWER, EASE, eased};

use crate::base::*;
use crate::strips::at_foot;

/// `open`: whether it is. `list` is the scroller above, `inside` builds what its own scroller holds, each time it opens.
pub fn drawer_body(ui: Ui, open: impl Fn() -> bool + 'static, list: El, inside: impl Fn(El) -> El + 'static) -> El {
    let open = memo(open);
    // How much of it there is: none, or all. What is in it has its final height from the start, so its rows are laid out
    // once and come up with the row that opened them.
    let part = eased(move || if open.get() { 1.0f32 } else { 0.0 }, DRAWER, EASE);
    let there = memo(move || open.get() || part.get() > 0.0);
    col().shrink(0.0).child_if(there, move || {
        let outer = col().clip().shrink(0.0);
        let view = col().scroll().pad_each(INSET, 0.0, INSET, 16.0).opacity(part);
        (view.placed(), view.scrolled(), view.measured(), view.content_size());
        let content = inside(view);
        view.child(content.shrink(0.0));
        ui.views.update(|views| _ = views.insert(Part::Drawer, view));
        let (seen, above, all) = (outer.measured(), list.measured(), content.measured());
        let taken = list.content_size();
        // As tall as its rows, up to half the room, or to what the list above leaves free.
        let high = memo(move || {
            let room = above.get().1 + seen.get().1;
            (all.get().1 + 16.0).min((room / 2.0).max(room - taken.get().1)).max(0.0).floor()
        });
        effect(move || _ = view.h(high.get()));
        effect(move || _ = outer.h((high.get() * part.get()).round()));
        // Nothing in it can be used while it closes.
        outer.child(view).disabled(move || !open.get()).child(at_foot(view));
        // The chat on screen is brought to the middle of it.
        soon(move || if let Some(active) = ui.app.active_tab_id.peek() && let Some(row) = ui.el(Part::Drawer, &active) {
            let (row, from) = (row.bounds(), view.bounds());
            if row.h > 0.0 {
                let at = view.scrolled().peek().1 + row.y - from.y;
                view.scroll_to(None, Some((at - high.peek() / 2.0).max(0.0)), false);
            }
        });
        outer
    })
}
