//! Opens from a passage's pill in the field: all of the passage, and the comment on it to write, change or clear. Clicking
//! away keeps the comment, as where it was first written; Escape leaves it as it was.

use hayai::*;
use klein_kit::*;
use klein_look::motion::{Appear, FAST, Moves};
use klein_look::surface::menu_surface;
use klein_look::{icons, *};
use std::cell::Cell;
use std::rc::Rc;

use crate::state::*;

/// Opens and closes with `c.passage`.
pub(crate) fn follow(c: Ctx) {
    let now: Signal<Option<Overlay>> = signal(None);
    on_cleanup(move || if let Some(o) = now.peek() { o.close() });
    effect(move || {
        let want = c.passage.get();
        untrack(|| {
            if let Some(o) = now.peek() {
                now.set(None);
                o.close();
            }
            if let Some(open) = want {
                now.set(Some(editor_of(c, open)));
            }
        });
    });
}

fn editor_of(c: Ctx, open: OpenPassage) -> Overlay {
    let note = signal(open.reference.note.clone().unwrap_or_default());
    let pill = open.pill;
    // Whether the comment is settled already: kept, left alone or gone with its passage.
    let settled = Rc::new(Cell::new(false));
    let close = move |back: bool| {
        if c.passage.peek().is_some() {
            c.passage.set(None);
        }
        if back {
            c.field.focus();
        }
    };
    let keep = {
        let (settled, open) = (settled.clone(), open.clone());
        Rc::new(move || if !settled.replace(true) { c.note_passage(&open, &note.peek()) })
    };
    let (gone, away) = (settled.clone(), keep.clone());
    let place = move |r: Room| ((pill.x + pill.w / 2.0 - r.size.0 / 2.0).min(r.window.0 - r.size.0 - 8.0).max(8.0), pill.y - 8.0 - r.size.1);
    Popover::new(At::Point(pill.x, pill.y), place).on_close(move || {
        away();
        close(false);
    }).open(move |window| {
        let save = move || {
            keep();
            close(true);
        };
        let enter = save.clone();
        let field = TextField::new(note).inline().typed(Type::new(size::TEXT_UI, 20.0)).label("Your comment").hint("Add a comment\u{2026}").autofocus().on_submit(move |_| enter()).el().grow();
        let text = scroller(col().pad_each(0.0, 0.0, 6.0, 0.0).child(words(open.reference.text.clone(), Type::new(size::TEXT_META, size::TEXT_META * 1.5).body()).color(|| tokens().muted).selectable()), Bar::PAGE);
        text.el.max_h(108.0);
        let (left, of) = (gone.clone(), open.clone());
        let panel = menu_surface().gap(8.0).pad_each(14.0, 12.0, 8.0, 8.0).child(text.el)
            .child(row().align(Align::Center).gap(2.0).child(field)
                .child(IconButton::new("Remove passage", icons::TRASH2).size(Size::Sm).tip("Remove passage").on_click(move || {
                    gone.set(true);
                    c.remove_passage(&of);
                }).el())
                .child(IconButton::new("Save comment", icons::CHECK).size(Size::Sm).tip("Save comment (Enter)").on_click(save).el()))
            .role(Role::Dialog).label("Comment on a passage").appear_sharp(Appear::Pop, FAST)
            // Its keys are its own, not the prompt's or the app's.
            .on_key(move |k| {
                if k.down && k.key == Key::Escape {
                    left.set(true);
                    close(true);
                    return true;
                }
                false
            });
        effect(move || _ = panel.w((window.get().0 - 16.0).clamp(0.0, 360.0)));
        panel
    })
}
