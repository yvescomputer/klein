//! Messages set aside over a composer. A tab outlives its composer, both on its first send and while a session
//! reconnects, so they are kept here.

use klein_wire::{ComposerContextItem, SavedDraftStash};

use crate::App;
use crate::ask::Ask;
use crate::convert::{context_of, saved_context};

impl App {
    pub fn stash(self, tab_id: &str) -> Vec<SavedDraftStash> {
        self.stashes
            .borrow()
            .get(tab_id)
            .cloned()
            .unwrap_or_default()
    }

    pub fn set_stash(self, tab_id: &str, messages: Vec<SavedDraftStash>) {
        if messages.is_empty() {
            self.stashes.borrow_mut().remove(tab_id);
        } else {
            self.stashes
                .borrow_mut()
                .insert(tab_id.to_owned(), messages);
        }
    }

    /// A message thrown away takes its files with it.
    pub fn discard_stash(self, message: &SavedDraftStash) {
        for item in context_of(&message.context) {
            if let ComposerContextItem::Attachment(item) = item {
                self.discard(&message.owner, &item.attachment);
            }
        }
    }

    /// A stashed message's context, its files moved to the chat it is put back in. They still belong to the draft they
    /// were set aside on after another message started the chat.
    pub fn adopt_stash(
        self,
        message: &SavedDraftStash,
        session: &str,
    ) -> Ask<Vec<ComposerContextItem>> {
        let mut context = context_of(&message.context);
        let files: Vec<_> = context
            .iter()
            .filter_map(|item| match item {
                ComposerContextItem::Attachment(item) => Some(item.attachment.clone()),
                _ => None,
            })
            .collect();
        let asked = self.ask(
            self.klein
                .adopt_attachments(&message.owner, session, &files),
        );
        self.run_for(async move {
            let mut adopted = asked.await?.into_iter();
            for item in &mut context {
                if let ComposerContextItem::Attachment(item) = item
                    && let Some(file) = adopted.next()
                {
                    item.attachment = file;
                }
            }
            Ok(context)
        })
    }

    /// The tab is gone, and its stash with it, unless another tab took it over.
    pub(crate) fn drop_stash(self, tab_id: &str) {
        let Some(gone) = self.stashes.borrow_mut().remove(tab_id) else {
            return;
        };
        for message in gone {
            let kept = self
                .stashes
                .borrow()
                .values()
                .flatten()
                .any(|entry| entry.id == message.id);
            if !kept {
                self.discard_stash(&message);
            }
        }
    }

    /// A composer's own context in the shape a stash keeps.
    pub fn stash_context(items: &[ComposerContextItem]) -> Vec<klein_wire::SavedDraftItem> {
        saved_context(items)
    }

    /// The other way round: what a stashed message holds, as a composer has it.
    pub fn stashed_context(message: &SavedDraftStash) -> Vec<ComposerContextItem> {
        context_of(&message.context)
    }
}
