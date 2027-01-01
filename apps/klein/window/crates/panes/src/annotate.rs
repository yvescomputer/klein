//! Select part of a reply and "Reply" offers itself over it; taking it opens a pill for an optional comment, and the two go to
//! the message together. Clicking away keeps the passage, as "Reply" already said so; Escape doesn't.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;
use std::time::Duration;

use hayai::*;
use klein_kit::{Kind, SendButton, TextField, item_button};
use klein_look::motion::{EASE, FAST};
use klein_look::surface::popover_surface;
use klein_look::{Type, icon, icons, size, tokens, words};

use crate::within::Within;

/// Between the passage and what is offered over it.
const GAP: f32 = 8.0;
/// A passage this near the top of the thread has no room for anything over it.
const ROOM: f32 = 56.0;
/// Half the height a selection has on its line.
const HALF: f32 = 9.0;
/// The ends of a selection less than this apart are on one line.
const LINE: f32 = 12.0;

/// Takes the passage, what was said about it, and whether the keyboard goes to the message: not when the chat is out of sight.
type Add = Rc<dyn Fn(&str, Option<&str>, bool)>;

#[derive(Clone, PartialEq)]
struct Passage {
    /// The reply it is in, and the place there, so that it moves with the text.
    reply: String,
    at: Rect,
    text: String,
    below: bool,
}

struct State {
    active: Signal<bool>,
    add: Add,
    /// The replies on screen. A long thread takes down those that are far away.
    replies: Signal<HashMap<String, (El, Signal<bool>)>>,
    /// Where the selection began, in the reply the pointer was over.
    from: RefCell<Option<(String, f32, f32)>>,
    /// `from` is of the press that is on its way to the thread.
    fresh: Cell<bool>,
    offer: Signal<Option<Passage>>,
    composing: Signal<Option<Passage>>,
    note: Signal<String>,
    there: Cell<bool>,
}

/// Comments on passages of the replies in one chat.
#[derive(Clone)]
pub struct Annotator(Rc<State>);

impl Annotator {
    /// `add` is given the passage, the comment on it, and whether to go to the message's field.
    pub fn new(active: Signal<bool>, add: impl Fn(&str, Option<&str>, bool) + 'static) -> Annotator {
        let own = Annotator(Rc::new(State {
            active,
            add: Rc::new(add),
            replies: signal(HashMap::new()),
            from: RefCell::default(),
            fresh: Cell::new(false),
            offer: signal(None),
            composing: signal(None),
            note: signal(String::new()),
            there: Cell::new(true),
        }));
        let (left, gone) = (own.clone(), own.clone());
        effect(move || if !active.get() {
            untrack(|| {
                left.commit();
                left.0.offer.set(None);
            });
        });
        on_cleanup(move || gone.0.there.set(false));
        own
    }

    /// `el` is a reply whose text can be commented on once it is `finished`. It stands in what `over` was given.
    pub fn reply(&self, id: &str, el: El, finished: Signal<bool>) -> El {
        let (own, id) = (self.clone(), id.to_owned());
        own.0.replies.update(|all| _ = all.insert(id.clone(), (el, finished)));
        let (gone, name) = (self.clone(), id.clone());
        on_cleanup(move || if gone.0.there.get() && untrack(|| gone.0.replies.with(|all| all.get(&name).is_some_and(|(shown, _)| *shown == el))) {
            gone.0.replies.update(|all| _ = all.remove(&name));
        });
        el.on_event(move |event| {
            if let Event::Down(p) = event && p.button == PointerButton::Left && !p.mods.shift {
                let (x, y) = el.local(p.wx, p.wy);
                *own.0.from.borrow_mut() = Some((id.clone(), x, y));
                own.0.fresh.set(true);
            }
            false
        })
    }

    /// The thread with what is offered over it. Makes its text `.selectable()`, so that a press is seen here first.
    pub fn over(&self, thread: El) -> El {
        let all = col().child(thread.grow().min_h(0.0));
        let (own, left) = (self.clone(), self.clone());
        let later = move |to| {
            let own = own.clone();
            // The selection is final only after the pointer's own handling.
            after(Duration::ZERO, move || own.settle(all, to));
        };
        let own = self.clone();
        thread.on_event(move |event| {
            match event {
                Event::Down(p) if p.button == PointerButton::Left => {
                    own.0.offer.set(None);
                    if !own.0.fresh.replace(false) && !p.mods.shift {
                        *own.0.from.borrow_mut() = None;
                    }
                }
                Event::Up(p) if p.button == PointerButton::Left => later(Some((p.wx, p.wy))),
                Event::Key(key) if key.mods.shift => later(None),
                _ => {}
            }
            false
        });
        // What takes the keyboard from the text takes its selection too.
        thread.selectable().on_focus(move |on| if !on {
            let own = left.clone();
            after(Duration::ZERO, move || if own.0.there.get() && selected_text().is_none() {
                own.0.offer.set(None);
            });
        });
        // Asked for here, as an element keeps the one signal for as long as who asked first is there.
        let room = all.measured();
        let (offers, pills) = (self.clone(), self.clone());
        let (offer, composing) = (self.0.offer, self.0.composing);
        all.child_if(move || offer.with(Option::is_some) && composing.with(Option::is_none), move || offers.button(all))
            .child_if(move || composing.with(Option::is_some), move || pills.pill(all, room))
    }

    /// Offers the selection, when it is a passage of one finished reply.
    fn settle(&self, thread: El, to: Option<(f32, f32)>) {
        let own = &self.0;
        if !own.there.get() {
            return;
        }
        own.offer.set(untrack(|| self.passage(thread, to)));
    }
    fn passage(&self, thread: El, to: Option<(f32, f32)>) -> Option<Passage> {
        let own = &self.0;
        if !own.active.get() {
            return None;
        }
        let text = selected_text().map(|text| text.trim().to_owned()).filter(|text| !text.is_empty())?;
        let (reply, x, y) = own.from.borrow().clone()?;
        let (el, finished) = own.replies.with(|all| all.get(&reply).copied())?;
        let held = el.bounds();
        if !finished.get() {
            return None;
        }
        let at = match to {
            Some(to) => {
                let to = el.local(to.0, to.1);
                // Ends in another reply, or in none.
                if to.1 < -LINE || to.1 > held.h + LINE {
                    return None;
                }
                // Hayai doesn't say where a selection is drawn: its ends are where the pointer was.
                let (top, bottom) = (y.min(to.1), y.max(to.1));
                let (left, right) = if bottom - top < LINE { (x.min(to.0), x.max(to.0)) } else { (0.0, held.w) };
                let middle = (top + bottom) / 2.0;
                let (top, bottom) = if bottom - top < LINE { (middle, middle) } else { (top, bottom) };
                Rect { x: left, y: top - HALF, w: right - left, h: bottom - top + 2.0 * HALF }
            }
            // With the keyboard it grows from where it was.
            None => own.offer.with(|offer| offer.as_ref().filter(|offer| offer.reply == reply).map(|offer| offer.at)).unwrap_or(Rect { x, y: y - HALF, w: 0.0, h: 2.0 * HALF }),
        };
        Some(Passage { below: held.y + at.y - thread.bounds().y < ROOM, reply, at, text })
    }

    fn take(&self) {
        let Some(offer) = self.0.offer.peek() else { return };
        self.0.note.set(String::new());
        self.0.composing.set(Some(offer));
        self.0.offer.set(None);
        clear_selection();
    }
    fn commit(&self) {
        let Some(passage) = self.0.composing.peek() else { return };
        self.0.composing.set(None);
        let note = self.0.note.peek();
        let note = note.trim();
        (self.0.add)(&passage.text, (!note.is_empty()).then_some(note), self.0.active.peek());
    }

    /// Centres `el` over the passage and keeps it there while the text moves; out of sight when that is.
    fn place(&self, thread: El, el: El, what: Signal<Option<Passage>>, half: impl Fn(f32) -> f32 + 'static) -> El {
        let (replies, room, over) = (self.0.replies, el.measured(), thread.placed());
        let home = memo(move || what.with(|what| what.as_ref().and_then(|what| replies.with(|all| all.get(&what.reply).map(|(el, _)| *el)))));
        // Out of sight, but not hidden: that would take the keyboard from it, and with it the comment.
        let away = move || _ = el.pin(Some(-10_000.0), Some(0.0), None, None);
        let half = Rc::new(half);
        effect(move || {
            let Some(home) = home.get() else { return away() };
            let (held, half) = (home.placed(), half.clone());
            effect(move || {
                let Some(passage) = what.get() else { return };
                let (held, over, (wide, high)) = (held.get(), over.get(), room.get());
                let edge = held.y - over.y + if passage.below { passage.at.y + passage.at.h } else { passage.at.y };
                if edge < 0.0 || edge > over.h {
                    return away();
                }
                // The column's own edges, which stand out from its text.
                let gutter = if over.w <= 720.0 { 12.0 } else { size::COLUMN_GUTTER };
                let (left, whole) = (held.x - over.x - gutter, held.w + 2.0 * gutter);
                let half = half(whole);
                let middle = (passage.at.x + gutter + passage.at.w / 2.0).min(whole - half - 4.0).max(half + 4.0);
                el.pin(Some(left + middle - wide / 2.0), Some(if passage.below { edge + GAP } else { edge - GAP - high }), None, None);
            });
        });
        el
    }

    fn button(&self, thread: El) -> El {
        let own = self.clone();
        let say = |_| vec![
            icon(icons::REPLY, 14.0).color(|| tokens().muted),
            words("Reply", Type::new(size::TEXT_META, 20.0)).color(|| tokens().foreground),
        ];
        let press = item_button(Kind::Inline, false, move || own.take(), say).radius(15.0).h(30.0).align(Align::Center).gap(6.0).pad_each(10.0, 0.0, 12.0, 0.0);
        // The selection stays while it is pressed.
        let all = popover_surface(15.0).child(press.keep_focus()).unselectable();
        self.place(thread, arrive(all), self.0.offer, |_| 44.0)
    }

    fn pill(&self, thread: El, room: Signal<(f32, f32)>) -> El {
        let note = self.0.note;
        let inside = signal(false);
        let within = Within::new(inside);
        let (sent, entered, left, away) = (self.clone(), self.clone(), self.clone(), self.clone());
        let field = TextField::new(note).inline().typed(Type::new(size::TEXT_UI, 20.0)).label("Comment on this passage").hint("Add a comment\u{2026}").autofocus();
        let field = within.part(field.on_submit(move |_| entered.commit()).el().grow().min_w(0.0));
        let send = within.part(SendButton::new().name("Add to message").tip("Add to message (Enter)").on_click(move || sent.commit()).el());
        let (been, there) = (Cell::new(false), Rc::new(Cell::new(true)));
        let gone = there.clone();
        on_cleanup(move || gone.set(false));
        effect(move || {
            let on = inside.get();
            if on {
                been.set(true);
            } else if been.get() {
                let (own, there) = (away.clone(), there.clone());
                // Another window in front takes the keyboard from the window, not from the field.
                after(Duration::ZERO, move || if there.get() && !field.is_focused() && !send.is_focused() {
                    own.commit();
                });
            }
        });
        let all = popover_surface(20.0).h(40.0).child(row().fill().align(Align::Center).gap(6.0).pad_each(16.0, 0.0, 6.0, 0.0).children([field, send]));
        effect(move || _ = all.w((room.get().0 - 8.0).clamp(0.0, 360.0)));
        // Its keys are its own, not the thread's or the app's.
        all.on_key(move |key| {
            if key.down && key.key == Key::Escape {
                left.0.composing.set(None);
            }
            true
        });
        self.place(thread, arrive(all), self.0.composing, |wide| (wide / 2.0 - 4.0).clamp(0.0, 180.0))
    }
}

/// `annotate-in`.
fn arrive(el: El) -> El {
    if reduced_motion() { el } else { el.play(EASE.from(Motion::NONE.opacity(0.0).scale(0.96), FAST)) }
}
