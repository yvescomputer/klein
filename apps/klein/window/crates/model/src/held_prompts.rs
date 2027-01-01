//! `held-prompts.ts`: messages sent to a chat whose agent isn't running yet: it is waking, or its last start failed.
//! They wait in the chat's queue, in sight, and go out in order once the agent is up. If it can't start they go back to
//! the composer.

use klein_wire::{
    Attachment, Prefill, PromptInput, QueuedPrompt, QueuedPromptUnsent, Reference, TabStatus,
};

use crate::closed_tabs::PaneSnapshot;
use crate::composer_context::{add_context_item, attachment_item, reference_item};
use crate::js;
use crate::tab::Tab;

/// A stored chat without an agent: it can be typed in, and what is sent waits for the agent. A handoff has its own way
/// in.
pub fn awaits_agent(tab: &Tab) -> bool {
    match tab.status {
        TabStatus::Cold | TabStatus::Error => true,
        TabStatus::Starting => tab.handoff.is_none(),
        _ => false,
    }
}

pub fn is_unsent(prompt: &QueuedPrompt) -> bool {
    prompt.unsent.is_some()
}

/// Whether a message sent now waits: there is no agent yet, or earlier ones are still on their way to it.
pub fn must_hold(tab: &Tab) -> bool {
    awaits_agent(tab) || tab.queue.iter().any(is_unsent)
}

fn some<T>(list: Vec<T>) -> Option<Vec<T>> {
    (!list.is_empty()).then_some(list)
}

pub fn hold_prompt(tab: &Tab, turn_id: &str, input: PromptInput, steer: bool) -> Tab {
    let mut next = tab.clone();
    next.queue.push(QueuedPrompt {
        turn_id: turn_id.to_owned(),
        text: input.shown.clone().unwrap_or_else(|| input.text.clone()),
        attachments: input.attachments.clone(),
        references: input.references.clone().and_then(some),
        from: input.from.clone(),
        unsent: Some(QueuedPromptUnsent {
            input,
            steer: steer.then_some(true),
            editing: None,
        }),
        joining: None,
        held: None,
    });
    next
}

/// A message on its way back to the composer.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Unsent {
    pub text: String,
    pub attachments: Vec<Attachment>,
    pub references: Vec<Reference>,
}

impl From<&QueuedPrompt> for Unsent {
    fn from(entry: &QueuedPrompt) -> Self {
        let references = entry.references.clone().unwrap_or_default();
        Self {
            text: entry.text.clone(),
            attachments: entry.attachments.clone(),
            references,
        }
    }
}

/// Messages that never went out, back in the composer ahead of anything typed since, without moving the caret.
pub fn hand_back(tab: &Tab, unsent: impl IntoIterator<Item = Unsent>, nonce: f64) -> Tab {
    let mut all: Vec<Unsent> = unsent.into_iter().collect();
    let mut next = tab.clone();
    if all.is_empty() {
        return next;
    }
    let before = next.prefill.take();
    let quiet = before
        .as_ref()
        .is_none_or(|before| before.quiet == Some(true))
        .then_some(true);
    if let Some(Prefill {
        text,
        attachments,
        references,
        ..
    }) = before
    {
        let (attachments, references) = (
            attachments.unwrap_or_default(),
            references.unwrap_or_default(),
        );
        all.insert(
            0,
            Unsent {
                text,
                attachments,
                references,
            },
        );
    }
    let texts: Vec<&str> = all
        .iter()
        .map(|entry| entry.text.as_str())
        .filter(|text| !text.is_empty())
        .collect();
    next.prefill = Some(Prefill {
        text: texts.join("\n\n"),
        attachments: some(
            all.iter()
                .flat_map(|entry| entry.attachments.clone())
                .collect(),
        ),
        references: some(
            all.iter()
                .flat_map(|entry| entry.references.clone())
                .collect(),
        ),
        quiet,
        nonce,
    });
    next
}

/// One being edited in its row stays there; `let_edit_go` has it follow.
pub fn hand_back_held(tab: &Tab, nonce: f64) -> Tab {
    let goes = |entry: &QueuedPrompt| {
        entry
            .unsent
            .as_ref()
            .is_some_and(|unsent| unsent.editing != Some(true))
    };
    let mut kept = tab.clone();
    let (gone, queue) = std::mem::take(&mut kept.queue)
        .into_iter()
        .partition::<Vec<_>, _>(goes);
    kept.queue = queue;
    hand_back(&kept, gone.iter().map(Unsent::from), nonce)
}

/// Keep one from going out while it is edited in its row.
pub fn edit_unsent(tab: &Tab, turn_id: &str) -> Tab {
    amend_unsent(tab, turn_id, |_, unsent| unsent.editing = Some(true))
}

/// Its edit is over, with new words or without: it waits as before, or goes back to the composer if its agent couldn't
/// start meanwhile.
pub fn let_edit_go(tab: &Tab, turn_id: &str, nonce: f64, input: Option<PromptInput>) -> Tab {
    let next = amend_unsent(tab, turn_id, |entry, unsent| {
        unsent.editing = None;
        if let Some(input) = &input {
            entry.text = input.shown.clone().unwrap_or_else(|| input.text.clone());
            entry.references = input.references.clone();
            unsent.input = input.clone();
        }
        entry.references = entry.references.take().and_then(some);
    });
    if next.status == TabStatus::Error {
        hand_back_held(&next, nonce)
    } else {
        next
    }
}

fn amend_unsent(
    tab: &Tab,
    turn_id: &str,
    change: impl Fn(&mut QueuedPrompt, &mut QueuedPromptUnsent),
) -> Tab {
    let mut next = tab.clone();
    for entry in next
        .queue
        .iter_mut()
        .filter(|entry| entry.turn_id == turn_id)
    {
        if let Some(mut unsent) = entry.unsent.take() {
            change(entry, &mut unsent);
            entry.unsent = Some(unsent);
        }
    }
    next
}

/// What to do next with the messages a chat held.
#[derive(Debug, Clone, PartialEq)]
pub enum Release {
    /// Nothing waits, or it can't go now.
    Nothing,
    /// The agent is gone again: the chat with its messages back in the composer.
    Back(Box<Tab>),
    Send(Box<ReleaseSend>),
}

/// A held message to send. Once it is sent, call `release_next` again; when it fails, `release_failed`.
#[derive(Debug, Clone, PartialEq)]
pub struct ReleaseSend {
    /// The chat without the message: it leaves the queue as it goes, so it can't go twice.
    pub tab: Tab,
    pub prompt: QueuedPrompt,
    pub input: PromptInput,
    pub steer: bool,
    /// The chat as it stood, for the send to go by.
    pub started: Tab,
}

/// Send what a chat held, one after the other, now that its agent is up; one taken back meanwhile doesn't go at all.
pub fn release_next(tab: &Tab, first: bool, nonce: f64) -> Release {
    let Some(at) = tab
        .queue
        .iter()
        .position(is_unsent)
        .filter(|_| tab.status == TabStatus::Live)
    else {
        return Release::Nothing;
    };
    let prompt = tab.queue[at].clone();
    let unsent = prompt.unsent.clone().expect("found as an unsent one");
    // It goes on from here once the edit is saved or dropped.
    if unsent.editing == Some(true) {
        return Release::Nothing;
    }
    if tab.ended || tab.session_id.is_none() {
        return Release::Back(Box::new(hand_back_held(tab, nonce)));
    }
    let mut next = tab.clone();
    next.queue.retain(|entry| entry.turn_id != prompt.turn_id);
    // The ones after the first wait behind its turn, whether or not it has been heard of yet.
    let started = Tab {
        running: !first || tab.running,
        ..tab.clone()
    };
    let steer = unsent.steer == Some(true);
    Release::Send(Box::new(ReleaseSend {
        tab: next,
        prompt,
        input: unsent.input,
        steer,
        started,
    }))
}

/// One that fails returns to the composer with those after it.
pub fn release_failed(tab: &Tab, prompt: QueuedPrompt, nonce: f64) -> Tab {
    let mut next = tab.clone();
    next.queue.insert(0, prompt);
    hand_back_held(&next, nonce)
}

/// What a chat's pane holds with the messages that haven't left yet: closed or quit now, they are still its draft.
pub fn with_unsent(snapshot: Option<PaneSnapshot>, tab: &Tab) -> Option<PaneSnapshot> {
    let mut snapshot = snapshot?;
    let mut waiting = tab.clone();
    for unsent in waiting
        .queue
        .iter_mut()
        .filter_map(|entry| entry.unsent.as_mut())
    {
        unsent.editing = None;
    }
    let Some(prefill) = hand_back_held(&waiting, 0.0).prefill else {
        return Some(snapshot);
    };
    let mut references = prefill.references.unwrap_or_default();
    let mut context = Vec::new();
    for reference in &references {
        add_context_item(&mut context, reference_item(reference));
    }
    for attachment in prefill.attachments.unwrap_or_default() {
        add_context_item(&mut context, attachment_item(attachment));
    }
    for item in snapshot.context.take().unwrap_or_default() {
        add_context_item(&mut context, item);
    }
    let parts = [prefill.text, std::mem::take(&mut snapshot.draft)];
    snapshot.draft = parts
        .iter()
        .filter(|text| !js::is_blank(text))
        .map(String::as_str)
        .collect::<Vec<_>>()
        .join("\n\n");
    references.append(&mut snapshot.references);
    snapshot.references = references;
    snapshot.context = Some(context);
    Some(snapshot)
}
