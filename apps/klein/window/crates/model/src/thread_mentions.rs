//! `thread-mentions.ts`: the chats the composer's `@` can refer to.

use std::cmp::Ordering;

use crate::js::{self, is_letter_or_number};

/// A chat the composer's `@` can refer to.
#[derive(Debug, Clone, PartialEq, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadOption {
    pub id: String,
    pub title: String,
    /// Its project's name, to tell chats with the same title apart.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project: Option<String>,
    pub updated_at: f64,
}

/// Shown for a bare `@`, over the files: the latest few.
const RECENT: usize = 3;
const MATCHES: usize = 5;

/// Whether a word of `text` other than its first starts with `needle`.
fn word_starts(text: &str, needle: &str) -> bool {
    let after = |(at, char): (usize, char)| {
        !is_letter_or_number(char) && text[at + char.len_utf8()..].starts_with(needle)
    };
    text.char_indices().any(after)
}

/// The chats an `@query` offers, best first: titles that start with it, then ones with a word that does, newer before
/// older. Only a word's start counts, so a few letters don't bury the files under chats that merely contain them. A path
/// (`@src/`) is the files' alone, and the chat typing is never offered.
pub fn match_threads(
    threads: &[ThreadOption],
    query: &str,
    own: Option<&str>,
) -> Vec<ThreadOption> {
    if query.contains('/') {
        return Vec::new();
    }
    let needle = js::trim(query).to_lowercase();
    let rank = |thread: &ThreadOption| {
        let title = thread.title.to_lowercase();
        if title.starts_with(&needle) {
            Some(0)
        } else {
            word_starts(&title, &needle).then_some(1)
        }
    };
    let others = threads
        .iter()
        .filter(|thread| Some(thread.id.as_str()) != own && !js::is_blank(&thread.title));
    let mut ranked: Vec<(i32, &ThreadOption)> = others
        .filter_map(|thread| Some((if needle.is_empty() { 0 } else { rank(thread)? }, thread)))
        .collect();
    ranked.sort_by(|(a_rank, a), (b_rank, b)| {
        a_rank.cmp(b_rank).then(
            b.updated_at
                .partial_cmp(&a.updated_at)
                .unwrap_or(Ordering::Equal),
        )
    });
    let most = if needle.is_empty() { RECENT } else { MATCHES };
    ranked
        .into_iter()
        .take(most)
        .map(|(_, thread)| thread.clone())
        .collect()
}

/// Long enough to tell chats apart in the middle of a sentence, in UTF-16 units.
const MAX_LABEL: usize = 36;

/// What a chat is called in the text: its title, cut at a word when it's long. `taken` holds the labels already there, so
/// a second chat of that name gets a number.
pub fn thread_label(title: &str, taken: &[String]) -> String {
    let line = js::one_line(title);
    let cut = if js::length(&line) <= MAX_LABEL {
        line
    } else {
        let head = js::head(&line, MAX_LABEL);
        format!(
            "{}\u{2026}",
            head.rsplit_once(' ').map_or(head, |(words, _)| words)
        )
    };
    let used: Vec<String> = taken.iter().map(|label| label.to_lowercase()).collect();
    let mut label = cut.clone();
    let mut count = 2;
    while used.contains(&label.to_lowercase()) {
        label = format!("{cut} ({count})");
        count += 1;
    }
    label
}
