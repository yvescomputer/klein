//! `shared/mentions.ts` and `shared/composer-tokens.ts`: `@mentions` and quoted passages that sit in a prompt's own
//! text, and the token being typed under the caret.

use klein_wire::{CustomCommand, CustomCommandKind, FileMatch, Reference};

use super::passages::find_passages;
use super::references::{inline_label, passage_of};
use crate::js::{self, re};

/// Where a reference is in the text, in bytes, and which of the references it is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MentionRange {
    pub start: usize,
    pub end: usize,
    pub reference: usize,
}

/// Where each reference is in the text, in order. An "@name" inside a quoted passage is the passage's.
pub fn find_mentions(text: &str, references: &[Reference]) -> Vec<MentionRange> {
    let passages = find_passages(text, references);
    let mut found: Vec<MentionRange> = find_labels(text, references)
        .into_iter()
        .filter(|mention| {
            !passages
                .iter()
                .any(|range| mention.start >= range.start && mention.start < range.end)
        })
        .collect();
    found.extend(passages.into_iter().map(|range| MentionRange {
        start: range.start,
        end: range.end,
        reference: range.reference,
    }));
    found.sort_by_key(|range| range.start);
    found
}

/// Where each reference's `@label` is in the text. Longer labels win ("@Opus 5.5" over "@Opus"), earlier references win
/// over later ones of the same label, and one only counts as a word of its own, so "@Astral" or a path that goes on
/// past a label isn't one. Case is the user's.
fn find_labels(text: &str, references: &[Reference]) -> Vec<MentionRange> {
    if !text.contains('@') {
        return Vec::new();
    }
    let mut labels: Vec<(String, usize)> = Vec::new();
    for (at, reference) in references.iter().enumerate() {
        let label = inline_label(reference).filter(|_| passage_of(reference).is_none());
        let Some(key) = label.map(str::to_lowercase).filter(|key| !key.is_empty()) else {
            continue;
        };
        if !labels.iter().any(|(known, _)| *known == key) {
            labels.push((key, at));
        }
    }
    labels.sort_by_key(|(label, _)| std::cmp::Reverse(js::length(label)));
    let mut found = Vec::new();
    let mut at = 0;
    while let Some(next) = text[at..].find('@') {
        at += next;
        let before = text[..at].chars().next_back();
        let starts =
            before.is_none_or(|char| js::is_space(char) || "([{\"'\u{201c}\u{2018}".contains(char));
        let after = at + 1;
        let hit = labels
            .iter()
            .filter(|_| starts)
            .find_map(|(label, reference)| {
                let end = after + starts_with_lower(&text[after..], label)?;
                label_ends(&text[end..]).then_some((end, *reference))
            });
        at = match hit {
            Some((end, reference)) => {
                found.push(MentionRange {
                    start: at,
                    end,
                    reference,
                });
                end
            }
            None => after,
        };
    }
    found
}

/// How many bytes of `text` read as `lower` once lowercased.
fn starts_with_lower(text: &str, lower: &str) -> Option<usize> {
    let mut left = lower;
    for (at, char) in text.char_indices() {
        if left.is_empty() {
            return Some(at);
        }
        for low in char.to_lowercase() {
            left = left.strip_prefix(low)?;
        }
    }
    left.is_empty().then_some(text.len())
}

/// A label ends where a word does: "@Astra." and "@Astra's" are it, "@Astra-x" and "@a.ts" for "@a" aren't.
fn label_ends(rest: &str) -> bool {
    !re!(r"^(?:[\p{L}\p{N}_/\\]|[.:-][\p{L}\p{N}_])").is_match(rest)
}

/// Which references have their label still in the text, once each, in the order they come up.
pub fn mentions_in(text: &str, references: &[Reference]) -> Vec<usize> {
    let mut seen = Vec::new();
    for range in find_mentions(text, references) {
        if !seen.contains(&range.reference) {
            seen.push(range.reference);
        }
    }
    seen
}

/// The custom command `/name` means: one with exactly that name, else a namespaced one.
pub fn find_custom_command<'a>(
    commands: &'a [CustomCommand],
    name: &str,
) -> Option<&'a CustomCommand> {
    commands
        .iter()
        .find(|command| command.name == name)
        .or_else(|| {
            let (source, rest) = name
                .split_once(':')
                .filter(|(source, _)| matches!(*source, "project" | "user"))?;
            commands
                .iter()
                .find(|command| command.source.as_str() == source && command.name == rest)
        })
}

/// The `@mention` a picked path becomes. A path with spaces is quoted, and a folder's quote is left open so the menu
/// can go on into it.
pub fn mention_for(found: &FileMatch) -> String {
    let path = &found.path;
    match (path.contains(js::is_space), found.directory) {
        (false, true) => format!("@{path}"),
        (false, false) => format!("@{path} "),
        (true, true) => format!("@\"{path}"),
        (true, false) => format!("@\"{path}\" "),
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActiveToken {
    /// A leading `/command`, rather than an `@mention`.
    pub command: bool,
    pub query: String,
    /// Where its `/` or `@` is, in bytes.
    pub start: usize,
}

/// The `@mention` or leading `/command` being typed, if the caret is in one.
pub fn active_token(value: &str, caret: usize) -> Option<ActiveToken> {
    let before = &value[..js::floor(value, caret)];
    if let Some(name) = before
        .strip_prefix('/')
        .filter(|name| !name.contains(js::is_space))
    {
        return Some(ActiveToken {
            command: true,
            query: name.to_owned(),
            start: 0,
        });
    }
    // A quoted mention (`@"My Folder/`) runs on through spaces until its quote closes or the line ends.
    let quoted = re!(r#"(?:^|\s)@"([^"\n]*)$"#)
        .captures(before)
        .map(|found| (found[1].to_owned(), 2));
    let (query, marks) = quoted.or_else(|| {
        re!(r"(?:^|\s)@([^\s@]*)$")
            .captures(before)
            .map(|found| (found[1].to_owned(), 1))
    })?;
    Some(ActiveToken {
        command: false,
        start: before.len() - query.len() - marks,
        query,
    })
}

/// Turn `/name args` into the prompt to send, for a custom command the agent can't run natively: its body with
/// `$ARGUMENTS`, `$1`... filled in, or the arguments appended when the body has no placeholder.
pub fn expand_command(command: &CustomCommand, args: &str) -> String {
    let body = js::trim(&command.body);
    if command.kind == CustomCommandKind::Skill {
        let asked = if args.is_empty() {
            String::new()
        } else {
            format!("\n\n{args}")
        };
        return format!(
            "Use the \"{}\" skill for this.{asked}\n\n<skill>\n{body}\n</skill>",
            command.name
        );
    }
    let positional: Vec<&str> = args
        .split(js::is_space)
        .filter(|word| !word.is_empty())
        .collect();
    // The arguments go in first, and a `$1` in them is filled in like one in the body.
    let filled = body.replace("$ARGUMENTS", args);
    let placed = re!(r"\$(\d)");
    let used = body.contains("$ARGUMENTS") || placed.is_match(&filled);
    let filled = placed.replace_all(&filled, |found: &regex::Captures| {
        let digit: usize = found[1].parse().unwrap_or_default();
        digit
            .checked_sub(1)
            .and_then(|at| positional.get(at))
            .copied()
            .unwrap_or_default()
            .to_owned()
    });
    if used || args.is_empty() {
        filled.into_owned()
    } else {
        format!("{filled}\n\n{args}")
    }
}
