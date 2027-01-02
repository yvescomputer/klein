//! `prompt-history.ts`: earlier prompts, as Up and Down walk them.

use klein_wire::EarlierPrompt;
use std::collections::HashSet;

use crate::items::Timeline;
use crate::js;

/// What the user sent in a chat, oldest first, with a prompt sent twice in a row kept once.
pub fn prompt_history(items: &Timeline) -> &[String] {
    &items.meta().prompt_history
}

/// The chat's own prompts, and before them those from the project's other chats (newest first) that it doesn't have.
pub fn with_earlier(history: &[String], earlier: &[EarlierPrompt]) -> Vec<String> {
    let own: HashSet<&str> = history.iter().map(|text| js::trim(text)).collect();
    let others = earlier
        .iter()
        .rev()
        .map(|prompt| &prompt.text)
        .filter(|text| !own.contains(js::trim(text)));
    others.chain(history).cloned().collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Recall {
    Older,
    Newer,
}

/// One step through earlier prompts, as Up and Down walk a shell's history. `at` counts back from the newest prompt (0)
/// and is `None` while nothing is recalled; stepping down past the newest gives back the empty composer recall started
/// from. `None` when there is nowhere further to go.
pub fn recall_step(
    history: &[String],
    at: Option<usize>,
    direction: Recall,
) -> Option<(Option<usize>, String)> {
    let text = |back: usize| history.iter().rev().nth(back).cloned();
    match (direction, at) {
        (Recall::Older, _) => {
            let next = at.map_or(0, |at| at + 1);
            Some((Some(next), text(next)?))
        }
        (Recall::Newer, None) => None,
        (Recall::Newer, Some(0)) => Some((None, String::new())),
        (Recall::Newer, Some(at)) => Some((Some(at - 1), text(at - 1)?)),
    }
}
