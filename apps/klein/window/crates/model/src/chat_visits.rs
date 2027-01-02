//! `chat-visits.ts` and `chat-watch.ts`: when each chat was last on screen, and what its last turn left behind. A chat's
//! history loads only when it's opened, so what the sidebar needs to know about a cold one is noted here while it's
//! still loaded.

use indexmap::{IndexMap, IndexSet};
use klein_wire::TabUnreadEnd;
use serde_json::{Map, Value};
use std::sync::Arc;

use crate::attention::last_turn_end;
use crate::items::to_value;
use crate::last_result::{LastResult, last_result};
use crate::tab::Tab;
use crate::time::{DAY, HOUR};
use crate::timeline::TurnEnd;
use crate::turn_result::Tests;

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct ChatVisit {
    pub seen: f64,
    /// How its last turn ended. `None`: not known yet.
    pub end: Option<TurnEnd>,
    /// What that turn left behind: counts only, never its words. `None`: nothing, or not known.
    pub result: Option<LastResult>,
}

/// What to change about a visit; `Some(None)` takes something away.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct VisitChange {
    pub seen: Option<f64>,
    pub end: Option<TurnEnd>,
    pub result: Option<Option<LastResult>>,
}

/// Where the visits are stored, as JSON.
pub const VISITS_KEY: &str = "klein.chats.visits.v1";
const MAX_VISITS: usize = 1_000;
/// Away this long, a chat says where it was left.
pub const RETURN_AFTER: f64 = DAY;
/// Away this long is enough when the chat went on meanwhile.
pub const NEWS_AFTER: f64 = HOUR;

const ENDS: [(TurnEnd, &str); 3] = [
    (TurnEnd::Done, "done"),
    (TurnEnd::Failed, "failed"),
    (TurnEnd::Stopped, "stopped"),
];

fn saved_result(value: Option<&Value>) -> Option<LastResult> {
    let value = value?;
    let files = value
        .get("files")?
        .as_f64()
        .filter(|files| files.fract() == 0.0 && *files >= 0.0)?;
    let tests = [Tests::Passed, Tests::Failed, Tests::Run, Tests::Edited]
        .into_iter()
        .find(|tests| value.get("tests").and_then(Value::as_str) == Some(tests.as_str()));
    Some(LastResult {
        files: files as usize,
        tests,
    })
}

/// Every chat's last visit.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct ChatVisits {
    visits: IndexMap<String, ChatVisit>,
}

impl ChatVisits {
    pub fn load(stored: Option<&str>) -> Self {
        let saved: Map<String, Value> = stored
            .and_then(|text| serde_json::from_str(text).ok())
            .unwrap_or_default();
        let read = |(id, value): (String, Value)| {
            let word = value.get("end").and_then(Value::as_str);
            let end = ENDS
                .iter()
                .find(|(_, known)| Some(*known) == word)
                .map(|(end, _)| *end);
            let visit = ChatVisit {
                seen: value.get("seen")?.as_f64()?,
                end,
                result: saved_result(value.get("result")),
            };
            Some((id, visit))
        };
        Self {
            visits: saved.into_iter().filter_map(read).collect(),
        }
    }

    pub fn to_json(&self) -> String {
        let write = |visit: &ChatVisit| {
            let mut out = Map::new();
            out.insert("seen".to_owned(), to_value(&visit.seen));
            if let Some(end) = visit.end {
                let word = ENDS
                    .iter()
                    .find(|(known, _)| *known == end)
                    .map(|(_, word)| *word);
                out.insert("end".to_owned(), word.into());
            }
            if let Some(result) = visit.result {
                let mut left = Map::new();
                left.insert("files".to_owned(), result.files.into());
                if let Some(tests) = result.tests {
                    left.insert("tests".to_owned(), tests.as_str().into());
                }
                out.insert("result".to_owned(), Value::Object(left));
            }
            Value::Object(out)
        };
        let visits: Map<String, Value> = self
            .visits
            .iter()
            .map(|(id, visit)| (id.clone(), write(visit)))
            .collect();
        Value::Object(visits).to_string()
    }

    pub fn get(&self, chat_id: &str) -> Option<&ChatVisit> {
        self.visits.get(chat_id)
    }

    /// Tells whether anything changed, and so has to be stored.
    pub fn note(
        &mut self,
        changes: impl IntoIterator<Item = (String, VisitChange)>,
        now: f64,
    ) -> bool {
        let mut changed = false;
        for (id, change) in changes {
            let before = self.visits.get(&id).copied();
            let base = before.unwrap_or(ChatVisit {
                seen: now,
                ..ChatVisit::default()
            });
            let after = ChatVisit {
                seen: change.seen.unwrap_or(base.seen),
                end: change.end.or(base.end),
                result: change.result.unwrap_or(base.result),
            };
            if before != Some(after) {
                self.visits.insert(id, after);
                changed = true;
            }
        }
        if self.visits.len() > MAX_VISITS {
            self.visits.sort_by(|_, a, _, b| b.seen.total_cmp(&a.seen));
            self.visits.truncate(MAX_VISITS);
        }
        changed
    }

    /// What the open chats say about themselves while their history is loaded.
    pub fn note_tabs(&mut self, tabs: &[Arc<Tab>], now: f64) -> bool {
        let of = |tab: &Arc<Tab>| {
            let chat = tab.chat_id.clone().filter(|_| !tab.running)?;
            if tab.items.is_empty() {
                return (!self.visits.contains_key(&chat)).then(|| (chat, VisitChange::default()));
            }
            let result = last_result(&tab.items);
            let left = (result.files > 0 || result.tests.is_some()).then_some(result);
            Some((
                chat,
                VisitChange {
                    seen: None,
                    end: Some(last_turn_end(tab)),
                    result: Some(left),
                },
            ))
        };
        let changes: Vec<(String, VisitChange)> = tabs.iter().filter_map(of).collect();
        self.note(changes, now)
    }

    /// A cold tab can be marked without starting its agent or displaying its history. `None` when there is nothing to
    /// mark.
    pub fn mark_unread(&self, tab: &Tab) -> Option<Tab> {
        let chat = tab
            .chat_id
            .as_ref()
            .filter(|chat| !chat.is_empty() && !tab.unread && !tab.running)?;
        let end = self
            .get(chat)
            .filter(|_| tab.items.is_empty())
            .and_then(|visit| visit.end);
        let unread_end = match end {
            Some(TurnEnd::Failed) => Some(TabUnreadEnd::Failed),
            Some(TurnEnd::Stopped) => Some(TabUnreadEnd::Stopped),
            _ => tab.unread_end.clone(),
        };
        Some(Tab {
            unread: true,
            unread_end,
            ..tab.clone()
        })
    }
}

/// Coming back to a chat: when it was last on screen, and whether that alone is long enough to say so.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Return {
    pub chat_id: String,
    pub since: f64,
    pub long: bool,
}

/// Keeps the time the chat in front was last seen, and says when it is opened again after an hour or more, with how long
/// ago that was. Every call tells whether the visits changed.
#[derive(Debug, Clone, Default)]
pub struct Returns {
    chat_id: Option<String>,
    looking: bool,
    back: Option<Return>,
}

impl Returns {
    /// The return to tell about in this chat.
    pub fn back(&self, chat_id: &str) -> Option<&Return> {
        self.back.as_ref().filter(|back| back.chat_id == chat_id)
    }

    /// Another chat, or none, is in front.
    pub fn show(
        &mut self,
        chat_id: Option<&str>,
        focused: bool,
        visits: &mut ChatVisits,
        now: f64,
    ) -> bool {
        if self.chat_id.as_deref() == chat_id {
            return false;
        }
        let left = self.leave(visits, now);
        self.back = None;
        self.chat_id = chat_id.map(str::to_owned);
        (focused && self.arrive(visits, now)) || left
    }

    /// The window has the keyboard.
    pub fn arrive(&mut self, visits: &mut ChatVisits, now: f64) -> bool {
        let Some(chat_id) = self.chat_id.clone() else {
            return false;
        };
        self.looking = true;
        if let Some(since) = visits
            .get(&chat_id)
            .map(|visit| visit.seen)
            .filter(|since| now - since >= NEWS_AFTER)
        {
            self.back = Some(Return {
                chat_id: chat_id.clone(),
                since,
                long: now - since >= RETURN_AFTER,
            });
        }
        visits.note(
            [(
                chat_id,
                VisitChange {
                    seen: Some(now),
                    ..VisitChange::default()
                },
            )],
            now,
        )
    }

    /// The window lost the keyboard.
    pub fn leave(&mut self, visits: &mut ChatVisits, now: f64) -> bool {
        let changed = self.seen(visits, now);
        self.looking = false;
        changed
    }

    /// The chat in front is being looked at until now.
    pub fn seen(&self, visits: &mut ChatVisits, now: f64) -> bool {
        let Some(chat) = self.chat_id.clone().filter(|_| self.looking) else {
            return false;
        };
        let change = VisitChange {
            seen: Some(now),
            ..VisitChange::default()
        };
        visits.note([(chat, change)], now)
    }
}

/// Where the chats whose next finish should be told are stored, as JSON. Asked for one at a time from their menu.
pub const WATCH_KEY: &str = "klein.chats.watched.v1";

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct WatchedChats {
    watched: IndexSet<String>,
}

impl WatchedChats {
    pub fn load(stored: Option<&str>) -> Self {
        let saved: Vec<Value> = stored
            .and_then(|text| serde_json::from_str(text).ok())
            .unwrap_or_default();
        Self {
            watched: saved
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect(),
        }
    }

    pub fn to_json(&self) -> String {
        Value::from_iter(self.watched.iter().map(String::as_str)).to_string()
    }

    pub fn has(&self, chat_id: &str) -> bool {
        self.watched.contains(chat_id)
    }

    /// Tells whether anything changed.
    pub fn watch(&mut self, chat_id: &str, on: bool) -> bool {
        if on {
            self.watched.insert(chat_id.to_owned())
        } else {
            self.watched.shift_remove(chat_id)
        }
    }
}
