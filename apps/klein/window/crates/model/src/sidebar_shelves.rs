//! `sidebar-shelves.ts`: the shelves the sidebar sorts chats onto, and the chats the user snoozed.

use indexmap::IndexMap;
use klein_wire::ChatSummary;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::HashMap;
use std::sync::Arc;

use crate::attention::{Attention, attention_of};
use crate::items::to_value;
use crate::tab::Tab;
use crate::time::{self, DAY};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Shelf {
    NeedsYou,
    ReadyToReview,
    Pinned,
    Working,
    Active,
    Snoozed,
}

impl Shelf {
    pub fn label(self) -> &'static str {
        match self {
            Self::NeedsYou => "Needs you",
            Self::ReadyToReview => "Ready to review",
            Self::Pinned => "Pinned",
            Self::Working => "Working",
            Self::Active => "Active",
            Self::Snoozed => "Snoozed",
        }
    }
}

/// A snoozed chat, by its chat id, which survives closing, resuming and restoring a window. Never put the transcript,
/// project path, or a running session in sidebar storage.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct SnoozedChat {
    pub at: f64,
    pub until: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub messages: Option<f64>,
    pub running: bool,
    pub unread: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failed: Option<bool>,
}

pub type Snoozed = IndexMap<String, SnoozedChat>;

/// Where the snoozed chats are stored.
pub const SHELF_KEY: &str = "klein.sidebar.deferred.v1";
/// Set once the chats an older Klein had settled were taken.
pub const ARCHIVED_KEY: &str = "klein.sidebar.settled-archived";

fn saved_shelves(stored: Option<&str>) -> Map<String, Value> {
    match stored.and_then(|stored| serde_json::from_str(stored).ok()) {
        Some(Value::Object(saved)) => saved,
        // A window without storage can still use the sidebar.
        _ => Map::new(),
    }
}

/// The snoozed chats from what is stored, without anything that doesn't read as one.
pub fn load_snoozed(stored: Option<&str>) -> Snoozed {
    let saved = saved_shelves(stored).into_iter();
    saved
        .filter_map(|(id, value)| Some((id, serde_json::from_value(value).ok()?)))
        .collect()
}

/// What to store for them; `None` to leave storage alone. Settled chats that wait for `take_settled` stay beside them,
/// and nothing is kept for a window that never snoozed.
pub fn save_snoozed(snoozed: &Snoozed, stored: Option<&str>) -> Option<String> {
    if snoozed.is_empty() && stored.is_none() {
        return None;
    }
    let mut next = saved_shelves(stored);
    next.retain(|_, value| {
        value
            .as_object()
            .is_some_and(|entry| !entry.contains_key("until"))
    });
    for (id, chat) in snoozed {
        next.insert(id.clone(), to_value(chat));
    }
    Some(Value::Object(next).to_string())
}

/// Chats the Klein before this one listed under Settled, the latest last, to archive once, with what to store under
/// `SHELF_KEY` after. It settled them by hand or by itself, which it kept there, and a chat without a tab always was.
/// `first` tells that `ARCHIVED_KEY` wasn't set yet; the caller sets it.
pub fn take_settled(
    chats: &[ChatSummary],
    tabs: &[Arc<Tab>],
    stored: Option<&str>,
    first: bool,
) -> (Vec<String>, Option<String>) {
    // That Klein always kept something here.
    if stored.is_none() {
        return (Vec::new(), None);
    }
    let saved = saved_shelves(stored);
    let entry_of = |chat: &ChatSummary| saved.get(&chat.id).filter(|entry| entry.is_object());
    let number = |entry: Option<&Value>, key: &str| entry?.get(key)?.as_f64();
    let settled = |chat: &&ChatSummary| {
        let tab = tabs
            .iter()
            .rfind(|tab| tab.chat_id.as_ref() == Some(&chat.id));
        if chat.archived == Some(true)
            || chat.pinned == Some(true)
            || tab.is_some_and(|tab| tab.running)
        {
            return false;
        }
        let Some(entry) = entry_of(chat) else {
            return first && tab.is_none();
        };
        // Come back since, for a reply nobody has read.
        let unread = entry.get("unread") == Some(&Value::Bool(true));
        let news = (!unread && tab.is_some_and(|tab| attention_of(tab).is_some()))
            || number(Some(entry), "messages")
                .is_some_and(|messages| chat.message_count > messages);
        entry.get("until").is_none() && !news
    };
    let mut found: Vec<&ChatSummary> = chats.iter().filter(settled).collect();
    let at = |chat: &ChatSummary| number(entry_of(chat), "at").unwrap_or(chat.updated_at);
    found.sort_by(|a, b| at(a).total_cmp(&at(b)));
    let left: Map<String, Value> = load_snoozed(stored)
        .into_iter()
        .map(|(id, chat)| (id, to_value(&chat)))
        .collect();
    (
        found.into_iter().map(|chat| chat.id.clone()).collect(),
        Some(Value::Object(left).to_string()),
    )
}

pub fn snooze_chat(tab: &Tab, chat: Option<&ChatSummary>, until: f64, now: f64) -> SnoozedChat {
    SnoozedChat {
        at: now,
        until,
        messages: chat.map(|chat| chat.message_count),
        running: tab.running,
        unread: tab.unread,
        failed: (attention_of(tab) == Some(Attention::Failed)).then_some(true),
    }
}

/// A snooze never obscures a question, a new turn or a fresh failure. A running agent may finish successfully while
/// snoozed.
pub fn shelf_of(
    tab: &Tab,
    chat: Option<&ChatSummary>,
    entry: Option<&SnoozedChat>,
    now: f64,
) -> Shelf {
    let attention = attention_of(tab);
    let failed = attention == Some(Attention::Failed);
    if attention.is_some_and(Attention::is_waiting) {
        return Shelf::NeedsYou;
    }
    if tab.is_pinned() {
        return if failed {
            Shelf::NeedsYou
        } else {
            Shelf::Pinned
        };
    }
    if let Some(entry) = entry {
        let more = || {
            entry
                .messages
                .zip(chat)
                .is_some_and(|(messages, chat)| chat.message_count > messages)
        };
        let new_turn = !entry.running && (tab.running || more());
        // A failure can replace an unread success before the chat summary catches up.
        if !new_turn && !(failed && entry.failed != Some(true)) && entry.until > now {
            return Shelf::Snoozed;
        }
    }
    match attention {
        _ if tab.running => Shelf::Working,
        Some(Attention::Failed) => Shelf::NeedsYou,
        Some(_) => Shelf::ReadyToReview,
        None => Shelf::Active,
    }
}

/// The shelf a chat and its subthreads go on together; `shelves` has each tab's own. An idle sibling shouldn't pull a
/// running conversation out of Working. A pending request or fresh failure takes priority over background work.
pub fn family_shelf(parent: &Tab, members: &[Arc<Tab>], shelves: &HashMap<String, Shelf>) -> Shelf {
    let own = shelves.get(&parent.id).copied().unwrap_or(Shelf::Active);
    if members.len() == 1 {
        return own;
    }
    let any = |shelf| {
        members
            .iter()
            .any(|tab| shelves.get(&tab.id) == Some(&shelf))
    };
    if any(Shelf::NeedsYou) {
        Shelf::NeedsYou
    } else if members.iter().any(|tab| tab.is_pinned()) {
        Shelf::Pinned
    } else if any(Shelf::Working) {
        Shelf::Working
    } else if own != Shelf::ReadyToReview && (any(Shelf::Active) || any(Shelf::ReadyToReview)) {
        // A subthread's result went to the chat that started it. Only that chat's own is the user's to read.
        Shelf::Active
    } else {
        own
    }
}

/// When a snoozed chat comes back: the time today, else the day, or the date once a weekday could be this one.
pub fn wake_label(until: f64, now: f64) -> String {
    let (wake, today) = (time::local(until), time::local(now));
    if wake.date() == today.date() {
        time::clock(&wake)
    } else if wake.date() == time::days_after(today.date(), 1) {
        "Tomorrow".to_owned()
    } else if until - now < 6.0 * DAY {
        time::weekday(&wake).to_owned()
    } else {
        time::month_day(&wake)
    }
}

/// The same in the note after snoozing, with the time of day also for another day.
pub fn wake_note(until: f64, now: f64) -> String {
    let label = wake_label(until, now);
    let clock = time::clock(&time::local(until));
    if label == clock {
        return format!("Snoozed until {clock}");
    }
    format!(
        "Snoozed until {} at {clock}",
        if label == "Tomorrow" {
            "tomorrow"
        } else {
            &label
        }
    )
}
