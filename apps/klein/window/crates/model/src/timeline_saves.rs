//! `timeline-saves.ts`: saves the open chats' timelines, so reopening one shows its tool calls and diffs: only the rows
//! that changed since the last save, or since they were read. A running turn is saved when it ends. Agents that work on
//! after it change the chat all the time, so those changes alone are saved less often.
//!
//! It sends nothing itself: every call gives the saves to send, and `answered` takes what came of each.

use indexmap::IndexMap;
use klein_wire::{RowChangeItem, TabStatus, TimelineChange};
use std::collections::HashMap;
use std::sync::Arc;

use crate::items::{Item, Timeline, TimelineItem};
use crate::saved_rows::{KnownRows, loaded_rows, loaded_since, rows_change};
use crate::shared::timeline_rows::{STALE_TIMELINE, compact_timeline};
use crate::tab::Tab;

/// A change is saved this long after it, together with whatever else changes meanwhile.
const SETTLE_MS: f64 = 700.0;
/// Agents at work after their turn are saved at least this far apart.
const AGENTS_MS: f64 = 10_000.0;

/// Whether nothing but the activity inside agents' cards differs. A row of the chat itself, an agent starting or ending,
/// or an approval is more than that.
pub fn only_agent_progress(before: &[Item], after: &[Item]) -> bool {
    before.len() == after.len() && progress(before, after, false)
}

fn progress(before: &[Item], after: &[Item], nested: bool) -> bool {
    after.iter().enumerate().all(|(at, is)| {
        let was = before.get(at);
        if was.is_some_and(|was| Arc::ptr_eq(was, is)) {
            return true;
        }
        match (was.and_then(|was| was.subagent()), is.subagent()) {
            (Some(was), Some(is)) => {
                was.status == is.status
                    && was.summary == is.summary
                    && progress(&was.items, &is.items, true)
            }
            _ => nested && !matches!(&**is, TimelineItem::Permission(_)),
        }
    })
}

/// A save to send.
#[derive(Debug, Clone)]
pub enum SaveRequest {
    /// What changed; the answer is the row each sent row is in now.
    Change {
        chat_id: String,
        change: TimelineChange,
    },
    /// All of it, for a service from before rows; its answer has no rows.
    Whole { chat_id: String, items: Timeline },
}

impl SaveRequest {
    pub fn chat_id(&self) -> &str {
        match self {
            Self::Change { chat_id, .. } | Self::Whole { chat_id, .. } => chat_id,
        }
    }
}

#[derive(Debug)]
enum Sent {
    /// What changed since `known`, after its first `start` rows.
    Change {
        known: KnownRows,
        start: usize,
    },
    /// All of the rows, over whatever else saved the chat meanwhile.
    Taken {
        saves: Option<f64>,
    },
    Whole,
}

/// A chat's save under way, and the timeline to save after it.
#[derive(Debug)]
struct Writing {
    /// The timeline being saved, as the tab had it and as it is sent.
    original: Timeline,
    items: Timeline,
    sent: Sent,
    next: Option<Timeline>,
}

#[derive(Debug, Default)]
pub struct TimelineSaves {
    /// The last timeline saved per open chat, and when, so unchanged ones aren't rewritten.
    saved: HashMap<String, (Option<Timeline>, f64)>,
    /// Each open chat's rows, once it was saved.
    rows: HashMap<String, KnownRows>,
    writing: HashMap<String, Writing>,
    whole_only: bool,
    /// Chats with agent activity not saved yet, as last seen.
    held: IndexMap<String, Arc<Tab>>,
    due: Option<f64>,
}

impl TimelineSaves {
    /// Save a chat now, unless this is what was saved last. One save at a time per chat, as each builds on the rows of
    /// the one before; of those waiting only the last counts.
    pub fn save(&mut self, tab: &Tab, now: f64) -> Option<SaveRequest> {
        let chat = tab
            .chat_id
            .as_ref()
            .filter(|_| tab.status == TabStatus::Live)?;
        self.held.shift_remove(chat);
        if self
            .saved
            .get(chat)
            .and_then(|(items, _)| items.as_ref())
            .is_some_and(|items| items.same(&tab.items))
        {
            return None;
        }
        self.saved
            .insert(chat.clone(), (Some(tab.items.clone()), now));
        match self.writing.get_mut(chat) {
            Some(writing) => {
                writing.next = Some(tab.items.clone());
                None
            }
            None => self.write(chat, tab.items.clone()),
        }
    }

    /// A save of this chat is still under way, or waits for the one that is.
    pub fn is_saving(&self, chat_id: &str) -> bool {
        self.writing.contains_key(chat_id)
    }

    fn write(&mut self, chat: &str, original: Timeline) -> Option<SaveRequest> {
        let items = compact_timeline(&original);
        let chat_id = chat.to_owned();
        let (sent, request) = if self.whole_only {
            (
                Sent::Whole,
                SaveRequest::Whole {
                    chat_id,
                    items: items.clone(),
                },
            )
        } else {
            let known = self
                .rows
                .get(chat)
                .filter(|known| !loaded_since(known, &items))
                .cloned();
            let known = known.unwrap_or_else(|| loaded_rows(&items));
            self.rows.insert(chat_id.clone(), known.clone());
            let Some((change, start)) = rows_change(&known, &items) else {
                self.keep_rows(chat, &items, known.rows, known.saves);
                self.finish(chat);
                return None;
            };
            (
                Sent::Change { known, start },
                SaveRequest::Change { chat_id, change },
            )
        };
        self.writing.insert(
            chat.to_owned(),
            Writing {
                original,
                items,
                sent,
                next: None,
            },
        );
        Some(request)
    }

    fn keep_rows(
        &mut self,
        chat: &str,
        items: &Timeline,
        rows: Vec<Option<f64>>,
        saves: Option<f64>,
    ) {
        // A service on its way out answers without having saved.
        let known = if rows.len() == items.len() {
            KnownRows {
                saves,
                items: items.clone(),
                solid: items.len(),
                rows,
                complete: true,
            }
        } else {
            KnownRows {
                saves,
                ..KnownRows::default()
            }
        };
        self.rows.insert(chat.to_owned(), known);
    }

    /// Closing a tab can forget it while its final save is still returning rows.
    fn finish(&mut self, chat: &str) {
        if !self.saved.contains_key(chat) {
            self.rows.remove(chat);
        }
    }

    /// What came of the save under way for a chat: its rows, or the error's words. Gives the next save to send.
    pub fn answered(
        &mut self,
        chat: &str,
        answer: Result<Vec<f64>, String>,
    ) -> Option<SaveRequest> {
        let mut writing = self.writing.remove(chat)?;
        match (&writing.sent, answer) {
            (Sent::Whole, Ok(_)) => {}
            (Sent::Change { known, start }, Ok(rows)) => {
                let all = known.rows[..*start]
                    .iter()
                    .copied()
                    .chain(rows.into_iter().map(Some))
                    .collect();
                let saves = known.saves.map(|saves| saves + 1.0);
                self.keep_rows(chat, &writing.items, all, saves);
            }
            (Sent::Taken { saves }, Ok(rows)) => {
                let saves = *saves;
                self.keep_rows(
                    chat,
                    &writing.items,
                    rows.into_iter().map(Some).collect(),
                    saves,
                );
            }
            // An older service has no handler for the request.
            (Sent::Change { .. }, Err(error)) if error.contains("No handler registered") => {
                self.whole_only = true;
                writing.sent = Sent::Whole;
                let items = writing.items.clone();
                self.writing.insert(chat.to_owned(), writing);
                return Some(SaveRequest::Whole {
                    chat_id: chat.to_owned(),
                    items,
                });
            }
            // Something else saved the chat meanwhile. The store takes all of this one unless it lacks a message.
            (Sent::Change { known, .. }, Err(error)) if error.contains(STALE_TIMELINE) => {
                let take = known.saves.map(|_| (random() >> 16) as f64);
                let rows = writing
                    .items
                    .iter()
                    .map(|item| {
                        RowChangeItem {
                            item: item.to_value(),
                        }
                        .into()
                    })
                    .collect();
                writing.sent = Sent::Taken { saves: take };
                self.writing.insert(chat.to_owned(), writing);
                let change = TimelineChange {
                    take,
                    rows,
                    ..TimelineChange::default()
                };
                return Some(SaveRequest::Change {
                    chat_id: chat.to_owned(),
                    change,
                });
            }
            // A failed save left the previous rows in place. Retry from those.
            (_, Err(_)) => {
                if let Some(saved) = self.saved.get_mut(chat)
                    && saved
                        .0
                        .as_ref()
                        .is_some_and(|items| items.same(&writing.original))
                {
                    *saved = (None, 0.0);
                }
            }
        }
        match writing.next {
            Some(next) => self.write(chat, next),
            None => {
                self.finish(chat);
                None
            }
        }
    }

    /// The chat closed or is gone: what was saved of it no longer counts.
    pub fn forget(&mut self, chat: &str) {
        self.saved.remove(chat);
        self.rows.remove(chat);
        self.held.shift_remove(chat);
    }

    /// The tabs changed. Settled chats are saved a moment later while anything changes, rather than once everything goes
    /// quiet: a turn streaming in one tab mustn't hold off another tab's save.
    pub fn changed(&mut self, tabs: &[Arc<Tab>], now: f64) -> Vec<SaveRequest> {
        let mut out = Vec::new();
        let held: Vec<(String, Arc<Tab>)> = self
            .held
            .iter()
            .map(|(id, tab)| (id.clone(), Arc::clone(tab)))
            .collect();
        for (chat, held) in held {
            match tabs.iter().find(|tab| tab.chat_id.as_ref() == Some(&chat)) {
                // Closing it saved it.
                None => {
                    self.held.shift_remove(&chat);
                }
                // Its session was let go, and the next one reads the chat back from disk.
                Some(tab) if tab.status != TabStatus::Live => {
                    self.held.shift_remove(&chat);
                    out.extend(self.save(&held, now));
                }
                // A new turn isn't saved until it ends, so what came before it is saved now.
                Some(tab) if tab.running => out.extend(self.save(tab, now)),
                Some(_) => {}
            }
        }
        self.arm(now + SETTLE_MS);
        out
    }

    /// Save the agent activity still waiting: the window may not come back.
    pub fn save_held(&mut self, tabs: &[Arc<Tab>], now: f64) -> Vec<SaveRequest> {
        let held: Vec<String> = self.held.keys().cloned().collect();
        let tab = |chat: &String| tabs.iter().find(|tab| tab.chat_id.as_ref() == Some(chat));
        held.iter()
            .filter_map(tab)
            .filter_map(|tab| self.save(tab, now))
            .collect()
    }

    fn arm(&mut self, at: f64) {
        self.due = Some(self.due.map_or(at, |due| due.min(at)));
    }

    /// When to call `tick`.
    pub fn due(&self) -> Option<f64> {
        self.due
    }

    pub fn tick(&mut self, tabs: &[Arc<Tab>], now: f64) -> Vec<SaveRequest> {
        if self.due.is_none_or(|due| due > now) {
            return Vec::new();
        }
        self.due = None;
        let mut out = Vec::new();
        for tab in tabs.iter().filter(|tab| !tab.running) {
            match self.agents_until(tab).filter(|until| *until > now) {
                // Agents that go quiet still get their last activity saved.
                Some(until) => {
                    self.held
                        .extend(tab.chat_id.clone().map(|chat| (chat, Arc::clone(tab))));
                    self.arm(until);
                }
                None => out.extend(self.save(tab, now)),
            }
        }
        out
    }

    /// Until when this chat's changes can wait, when they are only its agents'.
    fn agents_until(&self, tab: &Tab) -> Option<f64> {
        let chat = tab
            .chat_id
            .as_ref()
            .filter(|_| tab.status == TabStatus::Live && !tab.ended)?;
        let (last, at) = self.saved.get(chat)?;
        let last = last.as_ref().filter(|last| !last.same(&tab.items))?;
        only_agent_progress(last, &tab.items).then_some(at + AGENTS_MS)
    }
}

fn random() -> u64 {
    use std::hash::{BuildHasher, Hasher};
    std::collections::hash_map::RandomState::new()
        .build_hasher()
        .finish()
}
