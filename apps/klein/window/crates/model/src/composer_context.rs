//! `composer-context.tsx`: what goes with a prompt: quoted replies, passages, files, chats and mentions, held apart from
//! its text until it is sent.

use klein_wire::{
    Attachment, AttachmentContextItem, ComposerContextItem, MentionContextItem,
    MessageReferenceContextItem, PassageReference, PromptInput, Reference, ThreadReference,
    ThreadReferenceContextItem,
};
use std::collections::HashSet;
use std::sync::atomic::{AtomicU64, Ordering};

use crate::composer_attachments::same_attachment;
use crate::find::markdown_search_text;
use crate::js;
use crate::panel_surfaces::base36;
use crate::shared::mentions::mentions_in;
use crate::shared::references::{
    inline_label, passage_of, reference_note, reference_text, to_reference, with_quotes,
};
use crate::time::now;

fn next_context_id() -> String {
    static COUNT: AtomicU64 = AtomicU64::new(0);
    format!(
        "context-{}-{}",
        base36(now() as u64),
        base36(COUNT.fetch_add(1, Ordering::Relaxed))
    )
}

pub fn attachment_item(attachment: Attachment) -> ComposerContextItem {
    AttachmentContextItem {
        id: next_context_id(),
        attachment,
    }
    .into()
}

/// A reference as the composer holds it, under an id of its own.
pub fn reference_item(reference: &Reference) -> ComposerContextItem {
    let id = next_context_id();
    match reference {
        Reference::Mention(mention) => MentionContextItem {
            id,
            reference: mention.clone(),
        }
        .into(),
        Reference::ThreadReference(chat) => {
            let ThreadReference {
                thread,
                title,
                label,
            } = chat.clone();
            ThreadReferenceContextItem {
                id,
                thread,
                title,
                label,
            }
            .into()
        }
        _ => MessageReferenceContextItem {
            id,
            text: reference_text(reference),
            note: reference_note(reference).map(str::to_owned),
            label: passage_of(reference).map(|passage| passage.label.clone()),
        }
        .into(),
    }
}

fn is_duplicate(existing: &ComposerContextItem, candidate: &ComposerContextItem) -> bool {
    use ComposerContextItem as Item;
    match (existing, candidate) {
        (Item::MessageReference(a), Item::MessageReference(b)) => {
            (&a.text, &a.note, &a.label) == (&b.text, &b.note, &b.label)
        }
        (Item::Attachment(a), Item::Attachment(b)) => same_attachment(&a.attachment, &b.attachment),
        (Item::ThreadReference(a), Item::ThreadReference(b)) => {
            (&a.thread, &a.label) == (&b.thread, &b.label)
        }
        // The same label picked again replaces the earlier one.
        _ => false,
    }
}

/// Adds one more item, unless it's empty or already there. Tells whether anything changed.
pub fn add_context_item(
    items: &mut Vec<ComposerContextItem>,
    mut candidate: ComposerContextItem,
) -> bool {
    if let ComposerContextItem::MessageReference(quote) = &mut candidate {
        quote.text = js::trim(&quote.text).to_owned();
        quote.note = quote
            .note
            .as_deref()
            .map(js::trim)
            .filter(|note| !note.is_empty())
            .map(str::to_owned);
        if quote.text.is_empty() {
            return false;
        }
        // Undo can bring back a passage whose comment has changed since, so each label keeps its own.
        if quote.label.is_some() {
            items.retain(|item| !matches!(item, ComposerContextItem::MessageReference(own) if own.label == quote.label));
            items.push(candidate);
            return true;
        }
    }
    if let ComposerContextItem::Mention(_) = &candidate {
        let label = inline_label_of(&candidate).map(|label| label.to_lowercase());
        items.retain(|item| inline_label_of(item).map(|own| own.to_lowercase()) != label);
        items.push(candidate);
        return true;
    }
    if items.iter().any(|item| is_duplicate(item, &candidate)) {
        return false;
    }
    items.push(candidate);
    true
}

/// The reference an item stands for: none for an attachment.
pub fn item_reference(item: &ComposerContextItem) -> Option<Reference> {
    Some(match item {
        ComposerContextItem::MessageReference(quote) => match &quote.label {
            None => to_reference(&quote.text, quote.note.as_deref()),
            Some(label) => PassageReference {
                text: quote.text.clone(),
                note: quote.note.clone(),
                label: label.clone(),
            }
            .into(),
        },
        ComposerContextItem::ThreadReference(chat) => ThreadReference {
            thread: chat.thread.clone(),
            title: chat.title.clone(),
            label: chat.label.clone(),
        }
        .into(),
        ComposerContextItem::Mention(mention) => mention.reference.clone().into(),
        _ => return None,
    })
}

/// How the prompt's text has the item, when the text is where it shows.
fn inline_label_of(item: &ComposerContextItem) -> Option<String> {
    inline_label(&item_reference(item)?).map(str::to_owned)
}

/// The items that count for this text: a mention or passage only while its label is still there. A deleted one stays with
/// the composer, so undo brings it back whole, but it isn't shown, counted or sent.
pub fn items_in_text(items: &[ComposerContextItem], text: &str) -> Vec<ComposerContextItem> {
    let inline: Vec<Reference> = items
        .iter()
        .filter_map(item_reference)
        .filter(|reference| inline_label(reference).is_some())
        .collect();
    if inline.is_empty() {
        return items.to_vec();
    }
    let labels: HashSet<&str> = mentions_in(text, &inline)
        .into_iter()
        .filter_map(|at| inline_label(&inline[at]))
        .collect();
    let counts = |item: &&ComposerContextItem| {
        inline_label_of(item).is_none_or(|label| labels.contains(label.as_str()))
    };
    items.iter().filter(counts).cloned().collect()
}

/// The references among the items, in order.
pub fn item_references(items: &[ComposerContextItem]) -> Vec<Reference> {
    items.iter().filter_map(item_reference).collect()
}

/// Writes passages and quoted replies out in the text and keeps attachments structured. `typed` is what the user wrote,
/// when `input` is that expanded (a custom command); it and the references are what the conversation shows. `mentions`
/// were typed out rather than picked, so no item holds them.
pub fn build_composer_payload(
    items: &[ComposerContextItem],
    input: &str,
    typed: Option<&str>,
    mentions: &[Reference],
) -> PromptInput {
    let mut references = item_references(items);
    references.extend_from_slice(mentions);
    // The same as the main process works out, so it can tell a command's expansion from quoting.
    let text = with_quotes(js::trim(input), &references);
    let attachments = items.iter().filter_map(|item| match item {
        ComposerContextItem::Attachment(item) => Some(item.attachment.clone()),
        _ => None,
    });
    let shown = js::trim(typed.unwrap_or(input));
    PromptInput {
        attachments: attachments.collect(),
        shown: (shown != text).then(|| shown.to_owned()),
        references: (!references.is_empty()).then_some(references),
        text,
        ..PromptInput::default()
    }
}

/// A whole reply the prompt answers, as its one line.
pub fn reply_line(text: &str) -> String {
    let line = js::one_line(&markdown_search_text(text));
    if line.is_empty() {
        text.to_owned()
    } else {
        line
    }
}
