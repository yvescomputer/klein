//! `shared/references.ts`: what a prompt points at.
//!
//! A whole reply it answers is its text alone; a passage of one sits in the prompt's text, as does a mention; another
//! Klein thread goes by its id.

use klein_wire::{
    Mention, MentionFile, MentionMachine, MentionModel, PassageReference, ProviderId, Reference,
    ReferenceTextNote, ThreadReference,
};
use serde_json::Value;

use super::passages::{find_passages, quote_passage, replace_passages};
use crate::js;

pub fn mention_label(mention: &Mention) -> &str {
    match mention {
        Mention::Model(MentionModel { label, .. })
        | Mention::Machine(MentionMachine { label, .. })
        | Mention::File(MentionFile { label, .. }) => label,
        Mention::Unknown(value) => value
            .get("label")
            .and_then(Value::as_str)
            .unwrap_or_default(),
    }
}

/// The label of a reference that shows where that is in the prompt's text; `None` for one that shows above it.
pub fn inline_label(reference: &Reference) -> Option<&str> {
    match reference {
        Reference::Mention(mention) => Some(mention_label(mention)),
        Reference::PassageReference(passage) => Some(&passage.label),
        Reference::ThreadReference(thread) => thread.label.as_deref(),
        _ => None,
    }
}

pub fn is_inline_reference(reference: &Reference) -> bool {
    inline_label(reference).is_some()
}

/// A quote's text, a thread's title, or a mention as it was typed.
pub fn reference_text(reference: &Reference) -> String {
    match reference {
        Reference::Text(text) => text.clone(),
        Reference::TextNote(quote) => quote.text.clone(),
        Reference::PassageReference(passage) => passage.text.clone(),
        Reference::ThreadReference(thread) => thread.title.clone(),
        Reference::Mention(mention) => format!("@{}", mention_label(mention)),
        Reference::Unknown(value) => value
            .get("text")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned(),
    }
}

pub fn reference_note(reference: &Reference) -> Option<&str> {
    match reference {
        Reference::TextNote(quote) => Some(&quote.note),
        Reference::PassageReference(passage) => passage.note.as_deref(),
        _ => None,
    }
}

/// Plain text, unless there's a note to keep with it.
pub fn to_reference(text: &str, note: Option<&str>) -> Reference {
    match note.map(js::trim).filter(|note| !note.is_empty()) {
        Some(note) => ReferenceTextNote {
            text: text.to_owned(),
            note: note.to_owned(),
        }
        .into(),
        None => Reference::Text(text.to_owned()),
    }
}

/// Whether a saved or pasted value is a reference Klein can show.
pub fn is_reference(value: &Value) -> bool {
    if value.is_string() {
        return true;
    }
    let Some(object) = value.as_object() else {
        return false;
    };
    let text = |key: &str| object.get(key).is_some_and(Value::is_string);
    let text_or_none = |key: &str| object.get(key).is_none_or(Value::is_string);
    // One line, and not a page of it: it is read back out of the text, and to the agent.
    let label = || {
        object
            .get("label")
            .and_then(Value::as_str)
            .is_some_and(|label| {
                !label.is_empty() && js::length(label) <= 4096 && !label.contains('\n')
            })
    };
    let filled = |key: &str| {
        object
            .get(key)
            .and_then(Value::as_str)
            .is_some_and(|text| !text.is_empty())
    };
    if let Some(mention) = object.get("mention") {
        return label()
            && match mention.as_str() {
                Some("model") => {
                    let agent = object.get("agent").and_then(Value::as_str);
                    agent.is_some_and(|agent| {
                        !matches!(ProviderId::from(agent), ProviderId::Unknown(_))
                    }) && text("name")
                        && text_or_none("model")
                }
                Some("machine") => filled("machine"),
                Some("file") => text("path"),
                _ => false,
            };
    }
    if object.contains_key("thread") {
        return filled("thread") && text("title") && (!object.contains_key("label") || label());
    }
    if object.contains_key("label") {
        return text("text") && label() && text_or_none("note");
    }
    text("text") && text("note")
}

/// One quote as the agent reads it: `> ` lines, then the note under them.
pub fn quote_reference(text: &str, note: Option<&str>) -> String {
    let quoted: Vec<String> = text.split('\n').map(|line| format!("> {line}")).collect();
    let quoted = quoted.join("\n");
    match note {
        Some(note) => format!("{quoted}\nComment: {note}"),
        None => quoted,
    }
}

/// A prompt as the agent gets it: the replies it answers, then what was typed, with each passage in full where it was
/// put. One the text has no place for (a command that took its words apart) goes ahead of it instead of being lost.
/// Threads and mentions are the service's to explain.
pub fn with_quotes(text: &str, references: &[Reference]) -> String {
    let placed: Vec<usize> = find_passages(text, references)
        .iter()
        .map(|range| range.reference)
        .collect();
    let mut parts: Vec<String> = references
        .iter()
        .enumerate()
        .filter_map(|(at, reference)| match reference {
            Reference::Text(quote) => Some(quote_reference(quote, None)),
            Reference::TextNote(quote) => Some(quote_reference(&quote.text, Some(&quote.note))),
            Reference::PassageReference(passage) if !placed.contains(&at) => {
                Some(quote_passage(passage))
            }
            _ => None,
        })
        .collect();
    parts.push(replace_passages(text, references, quote_passage));
    parts.retain(|part| !part.is_empty());
    parts.join("\n\n")
}

pub fn thread_reference(thread: &str, title: &str, label: Option<&str>) -> Reference {
    ThreadReference {
        thread: thread.to_owned(),
        title: title.to_owned(),
        label: label.map(str::to_owned),
    }
    .into()
}

pub fn passage_of(reference: &Reference) -> Option<&PassageReference> {
    match reference {
        Reference::PassageReference(passage) => Some(passage),
        _ => None,
    }
}
