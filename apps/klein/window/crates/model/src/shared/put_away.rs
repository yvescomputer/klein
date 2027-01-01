//! `shared/put-away.ts`: the two ways to put a chat away. Snoozed, it comes back by itself; archived, it stays away
//! until it is opened again or its agent has something to show.

use klein_wire::ChatSummary;
use std::collections::HashSet;

/// What Settings offers for a snooze.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SnoozeChoice {
    pub value: &'static str,
    pub label: &'static str,
    pub ms: f64,
}

const MINUTE: f64 = 60_000.0;

pub const SNOOZE_CHOICES: [SnoozeChoice; 6] = [
    SnoozeChoice {
        value: "30m",
        label: "30 minutes",
        ms: 30.0 * MINUTE,
    },
    SnoozeChoice {
        value: "1h",
        label: "1 hour",
        ms: 60.0 * MINUTE,
    },
    SnoozeChoice {
        value: "3h",
        label: "3 hours",
        ms: 3.0 * 60.0 * MINUTE,
    },
    SnoozeChoice {
        value: "8h",
        label: "8 hours",
        ms: 8.0 * 60.0 * MINUTE,
    },
    SnoozeChoice {
        value: "1d",
        label: "1 day",
        ms: 24.0 * 60.0 * MINUTE,
    },
    SnoozeChoice {
        value: "1w",
        label: "1 week",
        ms: 7.0 * 24.0 * 60.0 * MINUTE,
    },
];

/// The choice a setting names; `None` for a word Klein doesn't know.
pub fn snooze_choice(value: &str) -> Option<&'static SnoozeChoice> {
    SNOOZE_CHOICES.iter().find(|choice| choice.value == value)
}

/// The archived chat this one is away with: the one it works for, else itself.
pub fn archived_under<'a>(chats: &'a [ChatSummary], chat: &'a ChatSummary) -> &'a ChatSummary {
    let starter = |by: &String| {
        chats
            .iter()
            .find(|entry| entry.id == *by && entry.archived == Some(true))
    };
    chat.started_by.as_ref().and_then(starter).unwrap_or(chat)
}

/// A chat and the ones it started: they are put away, brought back and deleted together.
pub fn with_subthreads_of<'a>(chats: &'a [ChatSummary], id: &str) -> Vec<&'a ChatSummary> {
    chats
        .iter()
        .filter(|chat| chat.id == id || chat.started_by.as_deref() == Some(id))
        .collect()
}

/// Every chat that goes when a project is removed: its own, and what those started elsewhere.
pub fn chats_of_project<'a>(chats: &'a [ChatSummary], project_id: &str) -> Vec<&'a ChatSummary> {
    let own: HashSet<&str> = chats
        .iter()
        .filter(|chat| chat.project_id == project_id)
        .map(|chat| &*chat.id)
        .collect();
    let goes = |chat: &&ChatSummary| {
        own.contains(chat.id.as_str())
            || chat
                .started_by
                .as_deref()
                .is_some_and(|by| own.contains(by))
    };
    chats.iter().filter(goes).collect()
}
