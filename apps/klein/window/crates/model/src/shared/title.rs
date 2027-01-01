//! `shared/title.ts`.

use klein_wire::{Attachment, Reference};

use super::references::reference_text;
use crate::js;

/// Titles are cut to this many characters.
const MAX_TITLE: usize = 64;

/// One line of at most 64 characters; the cut never splits an emoji in half.
pub fn title_from(text: &str) -> String {
    let line = js::one_line(text);
    match line.char_indices().nth(MAX_TITLE) {
        Some((at, _)) => format!("{}\u{2026}", &line[..at]),
        None => line,
    }
}

/// A chat's title from its first prompt: what was typed, else the first file attached, else the reply it quoted. The
/// service uses the same, so a tab and the chats list never disagree.
pub fn prompt_title(text: &str, attachments: &[Attachment], references: &[Reference]) -> String {
    [
        title_from(text),
        attachments
            .first()
            .map(|file| title_from(&file.name))
            .unwrap_or_default(),
        references
            .first()
            .map(|reference| title_from(&reference_text(reference)))
            .unwrap_or_default(),
    ]
    .into_iter()
    .find(|title| !title.is_empty())
    .unwrap_or_else(|| "Attachment".to_owned())
}
