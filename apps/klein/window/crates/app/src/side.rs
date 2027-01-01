//! `side-chat.tsx`: questions about a chat, asked of a copy of it. The chat goes on and never sees them; closing ends
//! the copy.

use std::cell::{Cell, RefCell};
use std::rc::Rc;

use hayai::{Signal, on_cleanup, signal};
use klein_model::item_words::side_turns;
use klein_model::items::{NoticeItem, Timeline, UserItem};
use klein_model::js;
use klein_model::side_chat_place::{PLACE_KEY, SidePlace, load_place, save_place};
use klein_model::time::now;
use klein_model::timeline::{apply_event, next_id};
use klein_wire::{AgentEvent, SideEnvelope, TimelineItemNoticeLevel};

use crate::App;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SidePhase {
    Starting,
    /// `native` when the agent copied the whole chat; otherwise it was told the messages only.
    Ready {
        native: bool,
    },
    Failed(String),
    Ended,
}

struct Inner {
    app: App,
    chat_id: String,
    /// The copy asked now. Another one's events and answers no longer count.
    id: RefCell<String>,
    /// Questions asked before the copy was up; they go once it is.
    waiting: RefCell<Vec<String>>,
    /// Questions asked and not answered yet: it runs while there are any.
    outstanding: Cell<usize>,
    phase: Signal<SidePhase>,
    items: Signal<Timeline>,
    running: Signal<bool>,
    later: Signal<Vec<String>>,
}

/// One side chat, for as long as what it was made in is there.
#[derive(Clone)]
pub struct Side(Rc<Inner>);

#[derive(Default)]
pub(crate) struct Sides(RefCell<Vec<Side>>);

impl App {
    /// Opens a side chat on a copy of a chat as it is now.
    pub fn open_side(self, chat_id: &str) -> Side {
        let side = Side(Rc::new(Inner {
            app: self,
            chat_id: chat_id.to_owned(),
            id: RefCell::default(),
            waiting: RefCell::default(),
            outstanding: Cell::new(0),
            phase: signal(SidePhase::Starting),
            items: signal(Timeline::default()),
            running: signal(false),
            later: signal(Vec::new()),
        }));
        self.sides.0.borrow_mut().push(side.clone());
        let gone = side.clone();
        on_cleanup(move || gone.close());
        side.start();
        side
    }

    pub(crate) fn side_event(self, envelope: SideEnvelope) {
        let side = {
            let sides = self.sides.0.borrow();
            sides
                .iter()
                .find(|side| *side.0.id.borrow() == envelope.side_id)
                .cloned()
        };
        if let Some(side) = side {
            side.heard(&envelope.event);
        }
    }

    /// Where the last side chat was left over its chat.
    pub fn side_place(self) -> SidePlace {
        load_place(self.keep.get(PLACE_KEY).as_deref())
    }

    pub fn keep_side_place(self, place: &SidePlace) {
        self.keep.set(PLACE_KEY, &save_place(place));
    }
}

impl Side {
    pub fn phase(&self) -> Signal<SidePhase> {
        self.0.phase
    }

    pub fn items(&self) -> Signal<Timeline> {
        self.0.items
    }

    pub fn running(&self) -> Signal<bool> {
        self.0.running
    }

    /// Questions typed while an answer comes: each goes once the one before it is answered.
    pub fn later(&self) -> Signal<Vec<String>> {
        self.0.later
    }

    fn settle(&self, count: usize) {
        self.0.outstanding.set(count);
        self.0.running.set(count > 0);
        if count > 0 {
            return;
        }
        let later = self.0.later.peek();
        if let Some((next, rest)) = later.split_first() {
            self.0.later.set(rest.to_vec());
            self.put(next);
        }
    }

    fn start(&self) {
        let app = self.0.app;
        let id = crate::new_id();
        *self.0.id.borrow_mut() = id.clone();
        self.0.phase.set(SidePhase::Starting);
        let side = self.clone();
        app.ask(app.klein.open_side(&id, &self.0.chat_id))
            .then(move |opened| {
                if *side.0.id.borrow() != id {
                    return;
                }
                match opened {
                    Ok(opened) => {
                        side.0.phase.set(SidePhase::Ready {
                            native: opened.native,
                        });
                        // One at a time: the agent queues them as its own turns.
                        let waiting = side.0.waiting.take();
                        for question in waiting {
                            side.send(&question);
                        }
                    }
                    Err(message) => {
                        side.0.phase.set(SidePhase::Failed(message));
                        side.settle(0);
                    }
                }
            });
    }

    fn send(&self, question: &str) {
        let app = self.0.app;
        let (side, id) = (self.clone(), self.0.id.borrow().clone());
        app.ask(app.klein.ask_side(&id, question))
            .then(move |sent| {
                if let Err(message) = sent {
                    side.0.items.update(|items| {
                        *items = items.with_last(NoticeItem {
                            id: next_id(),
                            level: TimelineItemNoticeLevel::Error,
                            message,
                            ..NoticeItem::default()
                        });
                    });
                    side.settle(side.0.outstanding.get().saturating_sub(1));
                }
            });
    }

    fn heard(&self, event: &AgentEvent) {
        self.0
            .items
            .update(|items| *items = apply_event(items, event));
        match event {
            // Questions queue as turns: the last one ending settles it.
            AgentEvent::TurnCompleted(_) | AgentEvent::TurnFailed(_) => {
                self.settle(self.0.outstanding.get().saturating_sub(1));
            }
            AgentEvent::SessionError(_) => self.settle(0),
            AgentEvent::SessionEnded(_) => {
                self.0.phase.set(SidePhase::Ended);
                self.settle(0);
            }
            _ => {}
        }
    }

    fn put(&self, question: &str) {
        self.0.items.update(|items| {
            *items = items.with_last(UserItem {
                id: next_id(),
                text: question.to_owned(),
                at: Some(now()),
                ..UserItem::default()
            });
        });
        self.0.outstanding.set(self.0.outstanding.get() + 1);
        self.0.running.set(true);
        match self.0.phase.peek() {
            SidePhase::Ready { .. } => self.send(question),
            SidePhase::Starting => self.0.waiting.borrow_mut().push(question.to_owned()),
            // The copy is gone: a new one takes the question.
            _ => {
                self.0.waiting.borrow_mut().push(question.to_owned());
                self.start();
            }
        }
    }

    pub fn ask(&self, text: &str) {
        let question = js::trim(text);
        if question.is_empty() {
            return;
        }
        let question = self.0.app.censored(question);
        if self.0.outstanding.get() > 0 {
            self.0.later.update(|later| later.push(question));
        } else {
            self.put(&question);
        }
    }

    /// The copy could not be made: what went unanswered goes to a new one.
    pub fn try_again(&self) {
        let unanswered = self.0.items.with(|items| {
            side_turns(items)
                .iter()
                .filter(|turn| turn.answer().is_none())
                .filter_map(|turn| turn.question().map(|question| question.text.clone()))
                .collect::<Vec<_>>()
        });
        let count = unanswered.len();
        *self.0.waiting.borrow_mut() = unanswered;
        self.settle(count);
        self.start();
    }

    pub fn start_over(&self) {
        let app = self.0.app;
        app.tell(app.klein.close_side(&self.0.id.borrow()));
        self.0.waiting.borrow_mut().clear();
        self.0.items.update(|items| *items = Timeline::default());
        self.0.later.set(Vec::new());
        self.settle(0);
        self.start();
    }

    /// Questions still waiting for the copy, or their turn, are dropped unasked.
    pub fn stop(&self) {
        let app = self.0.app;
        self.0.later.set(Vec::new());
        let waiting = self.0.waiting.take().len();
        self.settle(self.0.outstanding.get().saturating_sub(waiting));
        app.tell(app.klein.stop_side(&self.0.id.borrow()));
    }

    fn close(&self) {
        let app = self.0.app;
        let id = self.0.id.take();
        if app.open.get() {
            app.tell(app.klein.close_side(&id));
        }
        let mut sides = app.sides.0.borrow_mut();
        sides.retain(|side| !Rc::ptr_eq(&side.0, &self.0));
    }
}
