//! Putting files back, and branching a chat.

use std::collections::HashSet;
use std::rc::Rc;
use std::sync::Arc;

use klein_model::binding::{is_prompt_of, notice, without_undo};
use klein_model::held_prompts::hand_back;
use klein_model::item_words::retry_confirmation;
use klein_model::items::{NoticeItem, Timeline};
use klein_model::shared::passages::references_after_edit;
use klein_model::shared::references::with_quotes;
use klein_model::shared::timeline_rows::compact_timeline;
use klein_model::state::{draft_tab, sort_chats};
use klein_model::tab::Tab;
use klein_model::time::now;
use klein_wire::*;

use crate::App;
use crate::app::Confirm;
use crate::ask::{Answer, Ask};
use crate::closing::CloseRecord;
use crate::events::change_item;
use crate::sending::SendHow;
use crate::sessions::{StartHow, resume_request};
use crate::words::{error, sentences};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ForkAt {
    /// Just ahead of the prompt, for editing it.
    Before,
    /// With the whole turn the prompt started.
    After,
}

fn info(message: &str) -> NoticeItem {
    notice(message, TimelineItemNoticeLevel::Info)
}

/// Whether the user said more after this prompt.
fn goes_on(tab: &Tab, turn: &str) -> bool {
    let at = tab.items.iter().position(|item| is_prompt_of(item, turn));
    tab.items
        .iter()
        .skip(at.map_or(0, |at| at + 1))
        .any(|item| item.user().is_some())
}

impl App {
    fn set_restoring(self, tab_id: &str, what: Option<&str>) {
        self.update_tab(tab_id, |tab| tab.restoring = what.map(str::to_owned));
    }

    /// Every changes card from that prompt on is reverted, and the notice offers to undo it until the next message: only
    /// the newest restore can be undone.
    fn mark_restored(self, tab_id: &str, turn: &str) {
        self.update_tab(tab_id, |tab| {
            let from = tab.items.iter().position(|item| is_prompt_of(item, turn));
            let mut reverted = Vec::new();
            let mut items = Vec::with_capacity(tab.items.len());
            for (index, item) in tab.items.iter().enumerate() {
                let card = item.changes().filter(|card| {
                    card.reverted != Some(true) && from.is_none_or(|from| index > from)
                });
                items.push(match card {
                    Some(card) => {
                        reverted.push(card.turn_id.clone());
                        Arc::new(
                            TimelineItemChanges {
                                reverted: Some(true),
                                ..card.clone()
                            }
                            .into(),
                        )
                    }
                    None => item.clone(),
                });
            }
            tab.items = without_undo(&Timeline::new(items)).with_last(NoticeItem {
                undo_turns: Some(reverted),
                ..info("Files restored to how they were before that message.")
            });
        });
        self.side_refresh.update(|count| *count += 1);
    }

    /// Puts the files back as they were before a turn, after saying which ones and what that overwrites. Only files the
    /// chat's turns changed from that one on go back.
    pub fn restore_turn(self, tab_id: &str, turn: &str) {
        let Some(tab) = self.tab_now(tab_id).filter(|tab| tab.restoring.is_none()) else {
            return;
        };
        let Some(chat) = tab.chat_id.clone() else {
            return;
        };
        let later = goes_on(&tab, turn);
        self.set_restoring(tab_id, Some(turn));
        let (tab_id, turn) = (tab_id.to_owned(), turn.to_owned());
        self.ask(self.klein.plan_restore(&chat, &turn))
            .then(move |plan| {
                match plan {
                    Ok(plan) if plan.files.is_empty() => self.question(Confirm::notice(
                        "Nothing to restore",
                        if later {
                            "This message and the ones after it didn't leave any file changed."
                        } else {
                            "This message didn't leave any file changed."
                        },
                    )),
                    Ok(plan) => self.confirm_restore(&tab_id, &chat, &turn, later, &plan),
                    Err(failure) => {
                        self.add_notice(&tab_id, &failure, TimelineItemNoticeLevel::Error)
                    }
                }
                self.set_restoring(&tab_id, None);
            });
    }

    fn confirm_restore(
        self,
        tab_id: &str,
        chat: &str,
        turn: &str,
        later: bool,
        plan: &RestorePlan,
    ) {
        let edited: HashSet<&String> = plan.edited.iter().collect();
        let count = match plan.files.len() {
            1 => "This file goes".to_owned(),
            count => format!("These {count} files go"),
        };
        let body = sentences(&[
            if later {
                format!(
                    "{count} back to how they were before this message, undoing what it and every later message did to them."
                )
            } else {
                format!("{count} back to how they were before this message ran.")
            },
            match edited.len() {
                0 => String::new(),
                1 => "One was edited since, outside this chat; those edits go too.".to_owned(),
                count => {
                    format!("{count} were edited since, outside this chat; those edits go too.")
                }
            },
            if plan.others_working {
                "Another chat is working in this folder right now; its changes to these files are undone too.".to_owned()
            } else {
                String::new()
            },
            "Other files and the conversation stay as they are.".to_owned(),
        ]);
        let list = plan
            .files
            .iter()
            .map(|path| {
                if edited.contains(path) {
                    format!("{path}  (edited since)")
                } else {
                    path.clone()
                }
            })
            .collect();
        let (tab_id, chat, turn) = (tab_id.to_owned(), chat.to_owned(), turn.to_owned());
        self.question(Confirm {
            list,
            confirm_label: "Restore files".to_owned(),
            danger: true,
            ..Confirm::asking("Restore files?", body, move |app| {
                app.set_restoring(&tab_id, Some(&turn));
                let (tab_id, turn) = (tab_id.clone(), turn.clone());
                app.ask(app.klein.restore_checkpoint(&chat, &turn))
                    .then(move |done| {
                        match done {
                            Ok(()) => app.mark_restored(&tab_id, &turn),
                            Err(failure) => {
                                app.add_notice(&tab_id, &failure, TimelineItemNoticeLevel::Error)
                            }
                        }
                        app.set_restoring(&tab_id, None);
                    });
            })
        });
    }

    /// Puts back what the chat's last restore overwrote, and un-reverts its changes cards.
    pub fn undo_restore(self, tab_id: &str, notice_id: &str) {
        let Some(tab) = self.tab_now(tab_id).filter(|tab| tab.restoring.is_none()) else {
            return;
        };
        let Some(chat) = tab.chat_id.clone() else {
            return;
        };
        let (tab_id, notice_id) = (tab_id.to_owned(), notice_id.to_owned());
        // Undoing puts the restored files back wholesale; say so when some were edited since.
        self.set_restoring(&tab_id, Some("undo"));
        self.ask(self.klein.plan_undo_restore(&chat)).then(move |edited| {
            self.set_restoring(&tab_id, None);
            let edited = match edited {
                Ok(edited) => edited,
                Err(failure) => {
                    return self.add_notice(&tab_id, &failure, TimelineItemNoticeLevel::Error);
                }
            };
            if edited.is_empty() {
                return self.run_undo(&tab_id, &chat, &notice_id);
            }
            let body = match edited.len() {
                1 => "This file was edited after the restore. Undoing it puts the file back as it was before the restore, and that edit goes.".to_owned(),
                count => format!("These {count} files were edited after the restore. Undoing it puts them back as they were before the restore, and those edits go."),
            };
            self.question(Confirm {
                list: edited,
                confirm_label: "Undo restore".to_owned(),
                danger: true,
                ..Confirm::asking("Undo the restore?", body, move |app| {
                    app.run_undo(&tab_id, &chat, &notice_id);
                })
            });
        });
    }

    fn run_undo(self, tab_id: &str, chat: &str, notice_id: &str) {
        self.set_restoring(tab_id, Some("undo"));
        let (tab_id, notice_id) = (tab_id.to_owned(), notice_id.to_owned());
        self.ask(self.klein.undo_restore(chat)).then(move |done| {
            match done {
                Ok(()) => {
                    self.update_tab(&tab_id, |tab| {
                        let own = tab.items.iter().find(|item| item.id() == notice_id);
                        let turns: HashSet<String> = own
                            .and_then(|item| item.notice()?.undo_turns.clone())
                            .unwrap_or_default()
                            .into_iter()
                            .collect();
                        let items = change_item(
                            &tab.items,
                            |_| true,
                            |item| {
                                if let Some(card) =
                                    item.changes().filter(|card| turns.contains(&card.turn_id))
                                {
                                    return Some(
                                        TimelineItemChanges {
                                            reverted: Some(false),
                                            ..card.clone()
                                        }
                                        .into(),
                                    );
                                }
                                let own = item.notice().filter(|own| {
                                    own.id == notice_id && own.undo_turns.is_some()
                                })?;
                                Some(
                                    NoticeItem {
                                        undo_turns: None,
                                        ..own.clone()
                                    }
                                    .into(),
                                )
                            },
                        );
                        let said =
                            info("Restore undone; the files are back as they were before it.");
                        tab.items = items.with_last(said);
                    });
                    self.side_refresh.update(|count| *count += 1);
                }
                Err(failure) => self.add_notice(&tab_id, &failure, TimelineItemNoticeLevel::Error),
            }
            self.set_restoring(&tab_id, None);
        });
    }

    // ---- branching ----

    /// Branches a chat. Providers can't rewind their own history, so the new chat starts a fresh session carrying the
    /// conversation so far as context.
    pub(crate) async fn fork(
        self,
        tab_id: &str,
        prompt: Option<&str>,
        at: ForkAt,
        prefill: Option<Prefill>,
    ) -> Option<ChatSummary> {
        let tab = self.tab_now(tab_id)?;
        let chat = tab.chat_id.clone()?;
        let mut cut = tab.items.len();
        if let Some(prompt) = prompt {
            let own = tab.items.iter().position(|item| item.id() == prompt)?;
            tab.items[own].user()?;
            cut = match at {
                ForkAt::Before => own,
                ForkAt::After => tab
                    .items
                    .iter()
                    .skip(own + 1)
                    .position(|item| item.user().is_some())
                    .map_or(cut, |next| own + 1 + next),
            };
        }
        // The source chat's restore can only be undone from the source chat.
        let kept = without_undo(&Timeline::new(
            tab.items.iter().take(cut).cloned().collect(),
        ));
        let last_turn = kept
            .iter()
            .rev()
            .find_map(|item| item.user()?.turn_id.clone());
        let request = ForkRequest {
            chat_id: chat,
            through_turn_id: last_turn,
            timeline: compact_timeline(&kept).to_values(),
            ..ForkRequest::default()
        };
        match self.ask(self.klein.fork_chat(&request)).await {
            Ok(summary) => {
                let source = (at == ForkAt::Before).then_some(tab_id);
                self.open_forked(&summary, prefill, source);
                Some(summary)
            }
            Err(failure) => {
                self.add_notice(tab_id, &failure, TimelineItemNoticeLevel::Error);
                None
            }
        }
    }

    /// Branches a chat after the turn a prompt started, or after all of it.
    pub fn fork_chat(self, tab_id: &str, prompt: Option<&str>) {
        self.fork_with(tab_id, prompt, None);
    }

    pub(crate) fn fork_with(self, tab_id: &str, prompt: Option<&str>, text: Option<&str>) {
        let (tab_id, prompt) = (tab_id.to_owned(), prompt.map(str::to_owned));
        let prefill = text.map(|text| Prefill {
            text: text.to_owned(),
            ..Prefill::default()
        });
        self.run(async move {
            self.fork(&tab_id, prompt.as_deref(), ForkAt::After, prefill)
                .await;
        });
    }

    fn open_forked(self, summary: &ChatSummary, prefill: Option<Prefill>, edited: Option<&str>) {
        let mut chats = vec![summary.clone()];
        chats.extend(
            self.chats
                .peek()
                .iter()
                .filter(|chat| chat.id != summary.id)
                .cloned(),
        );
        self.chats.set(Arc::new(sort_chats(&chats)));
        // An edit goes straight to the new session once its files are copied. An explicit /fork leaves its optional
        // prompt in the composer.
        let waiting = prefill
            .clone()
            .filter(|_| edited.is_none())
            .map(|prefill| Prefill {
                attachments: None,
                nonce: now(),
                ..prefill
            });
        let tab = Tab {
            chat_id: Some(summary.id.clone()),
            provider: Some(summary.provider.clone()),
            title: summary.title.clone(),
            status: TabStatus::Cold,
            worktree: summary.worktree.clone(),
            execution: summary.execution.as_ref().map(|execution| TabExecution {
                id: execution.id.clone(),
                cwd: execution.cwd.clone(),
            }),
            prefill: waiting,
            ..draft_tab(&summary.project_id, &summary.connection_id)
        };
        let id = tab.id.clone();
        let Some(request) = resume_request(&tab) else {
            return;
        };
        self.insert_and_select(tab, self.active_id().as_deref());
        if let Some(source) = edited {
            self.remove_tabs(&HashSet::from([source.to_owned()]), &CloseRecord::Closed);
        }
        let how = StartHow {
            keep_held: edited.is_some(),
            ..StartHow::default()
        };
        let starting = self.start_session(&id, request, how);
        let Some(prefill) = prefill.filter(|_| edited.is_some()) else {
            return;
        };
        self.run(async move {
            let started = starting.await.ok().flatten();
            let mut copied = Vec::new();
            // Ahead of anything sent to the new chat while it started.
            if let Err(failure) = self.send_edit(&id, started, &prefill, &mut copied).await {
                let edit = Prefill {
                    attachments: Some(copied),
                    nonce: now(),
                    ..prefill
                };
                self.amend_tab(&id, |tab| {
                    let failed = Tab {
                        items: tab.items.with_last(error(&failure)),
                        prefill: Some(edit.clone()),
                        ..tab.clone()
                    };
                    let before =
                        tab.prefill
                            .iter()
                            .map(|prefill| klein_model::held_prompts::Unsent {
                                text: prefill.text.clone(),
                                attachments: prefill.attachments.clone().unwrap_or_default(),
                                references: prefill.references.clone().unwrap_or_default(),
                            });
                    hand_back(&failed, before, edit.nonce)
                });
            }
            self.release(&id);
        });
    }

    async fn send_edit(
        self,
        tab_id: &str,
        started: Option<StartSessionResult>,
        prefill: &Prefill,
        copied: &mut Vec<Attachment>,
    ) -> Answer<()> {
        let result = started.ok_or("Resume the chat to send your edit.")?;
        let files = prefill.attachments.clone().unwrap_or_default();
        if !files.is_empty() {
            if !result.attachments_supported {
                return Err("This chat can't take attachments.".to_owned());
            }
            *copied = self
                .ask(self.klein.copy_attachments(&result.session_id, &files))
                .await?;
            if copied.len() != files.len() {
                return Err("Some attachments couldn't be copied.".to_owned());
            }
        }
        let references = prefill.references.clone().unwrap_or_default();
        let input = PromptInput {
            text: with_quotes(&prefill.text, &references),
            shown: Some(prefill.text.clone()),
            references: Some(references),
            attachments: copied.clone(),
            ..PromptInput::default()
        };
        self.send_prompt(tab_id, input, None, SendHow::default(), false)
            .await?;
        Ok(())
    }

    /// Sends a message again with other words, in a chat branched just before it.
    pub fn edit_message(self, tab_id: &str, item_id: &str, text: &str) -> Ask<()> {
        let (tab_id, item_id, text) = (tab_id.to_owned(), item_id.to_owned(), text.to_owned());
        self.run_for(async move {
            let Some(tab) = self.tab_now(&tab_id).filter(|tab| tab.restoring.is_none()) else {
                return Ok(());
            };
            let item = tab.items.iter().find(|item| item.id() == item_id);
            let Some(item) = item.and_then(|item| item.user()) else {
                return Ok(());
            };
            let prefill = Prefill {
                attachments: item.attachments.clone(),
                references: item
                    .references
                    .as_ref()
                    .map(|all| references_after_edit(&text, all)),
                text,
                ..Prefill::default()
            };
            self.fork(&tab_id, Some(&item_id), ForkAt::Before, Some(prefill))
                .await;
            Ok(())
        })
    }

    /// Runs a message again, once the user says so.
    pub fn retry(self, tab_id: &str, item_id: Option<&str>) {
        let Some(tab) = self.tab_now(tab_id) else {
            return;
        };
        if tab.session_id.is_none() || tab.restoring.is_some() {
            return;
        }
        let Some(ask) = retry_confirmation(&tab, item_id) else {
            return;
        };
        let (tab_id, resend) = (tab_id.to_owned(), ask.resend);
        self.question(Confirm {
            confirm_label: ask.confirm_label.to_owned(),
            run: Rc::new(move |app| match &resend {
                Some((item, text)) => {
                    app.edit_message(&tab_id, item, text);
                }
                None => app.retry_last(&tab_id, None),
            }),
            acknowledge: false,
            cancel_default: true,
            ..Confirm::notice(ask.title, ask.body)
        });
    }
}
