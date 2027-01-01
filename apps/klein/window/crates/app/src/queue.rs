//! Answers to an agent's questions, a chat's modes and models, and the messages waiting for its turn.

use klein_model::binding::{answer_site_question, is_site_question};
use klein_model::held_prompts::{edit_unsent, is_unsent, let_edit_go};
use klein_model::model_list::fit_model_settings;
use klein_model::tab::Tab;
use klein_model::time::now;
use klein_model::timeline::{PermissionUpdate, codex_question_reply, resolve_permission};
use klein_wire::*;

use crate::App;
use crate::ask::{Answer, Ask};
use crate::events::change_item;
use crate::sending::SendHow;
use crate::sessions::{StartHow, resume_request};
use crate::words::warning;

impl App {
    /// Answers a card. It settles once the agent has the answer; a lost answer reopens it with the reason.
    pub fn respond_permission(
        self,
        tab_id: &str,
        request_id: &str,
        allow: bool,
        scope: TimelineItemPermissionScope,
        answers: Option<Map<Vec<String>>>,
    ) -> Ask<()> {
        let (tab_id, request_id) = (tab_id.to_owned(), request_id.to_owned());
        self.run_for(async move {
            self.respond(&tab_id, &request_id, allow, scope, answers)
                .await;
            Ok(())
        })
    }

    async fn respond(
        self,
        tab_id: &str,
        request_id: &str,
        allow: bool,
        scope: TimelineItemPermissionScope,
        answers: Option<Map<Vec<String>>>,
    ) {
        // The answer goes into the chat as it is now, with the words still on their way into it.
        self.update_tab(tab_id, |_| ());
        let Some(tab) = self.tab_now(tab_id) else {
            return;
        };
        // Klein's own question (where to publish a site) is answered to Klein, not the agent.
        if is_site_question(&tab.items, request_id) {
            if let Some(items) =
                answer_site_question(&tab.items, request_id, allow, answers.clone())
            {
                self.update_tab(tab_id, |tab| tab.items = items);
                let answers = answers.unwrap_or_default();
                self.tell(
                    self.klein
                        .sites_answer(request_id, allow.then_some(&answers)),
                );
            }
            return;
        }
        let Some(session) = tab.session_id.clone() else {
            return;
        };
        // A card already settled (its turn ended, or it was answered) takes no second answer.
        let pending = tab
            .items
            .iter()
            .rev()
            .filter_map(|item| item.permission())
            .find(|card| card.request.id == request_id && card.resolved.is_none());
        let Some(pending) = pending
            .filter(|card| card.responding != Some(true))
            .cloned()
        else {
            return;
        };
        self.update_tab(tab_id, |tab| {
            let update = PermissionUpdate {
                responding: Some(true),
                ..PermissionUpdate::default()
            };
            tab.items = resolve_permission(&tab.items, request_id, &update, false);
        });
        let project = scope == TimelineItemPermissionScope::Project;
        let done: Answer<()> = async {
            if pending.reply_via_prompt == Some(true) {
                if allow {
                    let reply = codex_question_reply(&pending.request, answers.as_ref())?;
                    let input = PromptInput {
                        text: reply.text,
                        shown: Some(reply.shown),
                        ..PromptInput::default()
                    };
                    let how = SendHow {
                        join: true,
                        ..SendHow::default()
                    };
                    self.send_prompt(tab_id, input, None, how, false).await?;
                }
                return Ok(());
            }
            if project {
                return self
                    .ask(self.klein.allow_in_project(&session, request_id))
                    .await;
            }
            let response = PermissionResponse {
                behavior: if allow {
                    PermissionResponseBehavior::Allow
                } else {
                    PermissionResponseBehavior::Deny
                },
                scope: Some(PermissionResponseScope::from(scope.as_str())),
                answers: answers.clone(),
                ..PermissionResponse::default()
            };
            self.ask(
                self.klein
                    .respond_permission(&session, request_id, &response),
            )
            .await
        }
        .await;
        let of_request = |item: &klein_model::items::TimelineItem| {
            item.permission()
                .is_some_and(|card| card.request.id == request_id)
        };
        self.update_tab(tab_id, |tab| {
            if let Err(error) = &done {
                let items = change_item(&tab.items, of_request, |item| {
                    let card = item
                        .permission()
                        .filter(|card| card.responding == Some(true))?;
                    Some(
                        TimelineItemPermission {
                            responding: Some(false),
                            ..card.clone()
                        }
                        .into(),
                    )
                });
                tab.items = items.with_last(warning(error));
                return;
            }
            let resolved = if allow {
                TimelineItemPermissionResolved::Allow
            } else {
                TimelineItemPermissionResolved::Deny
            };
            let update = PermissionUpdate {
                resolved: Some(resolved),
                scope: allow.then(|| scope.clone()),
                answers,
                ..PermissionUpdate::default()
            };
            // Nothing changes when permission.resolved already settled it.
            tab.items = resolve_permission(&tab.items, request_id, &update, true);
            if project {
                // The agent only heard "once"; the card says what was chosen.
                tab.items = change_item(&tab.items, of_request, |item| {
                    let allowed = Some(TimelineItemPermissionResolved::Allow);
                    let card = item.permission().filter(|card| card.resolved == allowed)?;
                    Some(
                        TimelineItemPermission {
                            scope: Some(scope.clone()),
                            ..card.clone()
                        }
                        .into(),
                    )
                });
            }
        });
    }

    // ---- what a chat runs on ----

    pub fn change_mode(self, tab_id: &str, mode: &PermissionMode) {
        let Some(tab) = self.tab_now(tab_id) else {
            return;
        };
        if tab.status == TabStatus::Draft {
            // It may not have started for want of this very choice.
            self.update_tab(tab_id, |tab| {
                tab.error = None;
                tab.draft_mode = Some(mode.clone());
            });
            return;
        }
        // It couldn't start, maybe for want of a permission its machine allows: it tries again with this one.
        if tab.status == TabStatus::Error
            && tab.chat_id.is_some()
            && let Some(request) = resume_request(&tab)
        {
            self.update_tab(tab_id, |tab| tab.mode = mode.clone());
            let request = StartSessionRequest {
                mode: Some(mode.clone()),
                ..request
            };
            self.start_session(tab_id, request, StartHow::default());
            return;
        }
        let Some(session) = tab.session_id.clone() else {
            return;
        };
        self.update_tab(tab_id, |tab| tab.mode = mode.clone());
        let (tab_id, before) = (tab_id.to_owned(), tab.mode.clone());
        self.ask(self.klein.set_permission_mode(&session, mode))
            .then(move |done| {
                let Err(error) = done else { return };
                self.update_tab(&tab_id, |tab| {
                    if tab.session_id.as_ref() == Some(&session) {
                        tab.mode = before;
                        tab.items = tab.items.with_last(warning(&error));
                    }
                });
            });
    }

    pub fn change_model(self, tab_id: &str, model: &str) {
        let Some(tab) = self.tab_now(tab_id) else {
            return;
        };
        if tab.session_id.is_none() || tab.status != TabStatus::Live {
            return;
        }
        if tab.handoff.is_none() {
            self.set_live_model(&tab, model);
            return;
        }
        self.update_tab(tab_id, |tab| {
            if let Some(handoff) = &mut tab.handoff {
                handoff.model = Some(model.to_owned());
                (handoff.effort, handoff.fast_mode) = fit_model_settings(
                    handoff.effort.as_ref(),
                    handoff.fast_mode,
                    handoff.models.as_deref(),
                    Some(model),
                );
            }
        });
    }

    /// `None` leaves it to the agent.
    pub fn change_effort(self, tab_id: &str, effort: Option<&ReasoningEffort>) {
        self.update_tab(tab_id, |tab| {
            if tab.status == TabStatus::Starting {
                return;
            }
            match &mut tab.handoff {
                Some(handoff) => handoff.effort = effort.cloned(),
                None => tab.effort = effort.cloned(),
            }
        });
    }

    pub fn change_fast_mode(self, tab_id: &str, fast: bool) {
        self.update_tab(tab_id, |tab| {
            if tab.status == TabStatus::Starting {
                return;
            }
            // Pin the draft to Codex even when it was selected implicitly.
            if tab.status == TabStatus::Draft {
                tab.provider = Some(ProviderId::Codex);
                tab.fast_mode = Some(fast);
                return;
            }
            match &mut tab.handoff {
                Some(handoff) if handoff.provider == ProviderId::Codex => {
                    handoff.fast_mode = Some(fast)
                }
                None if tab.provider == Some(ProviderId::Codex) => tab.fast_mode = Some(fast),
                _ => {}
            }
        });
    }

    /// On a new chat's page: the model it starts with. The choice is for the agent shown, which stays even if a recheck
    /// would now pick another.
    pub fn pick_draft_model(self, tab_id: &str, model: &str) {
        self.pin_draft(tab_id, |app, tab, provider| {
            let found = provider.and_then(|provider| app.models_for(&tab.connection_id, provider));
            tab.model = Some(model.to_owned());
            (tab.effort, tab.fast_mode) = fit_model_settings(
                tab.effort.as_ref(),
                tab.fast_mode,
                found.as_ref().map(|found| found.models.as_slice()),
                Some(model),
            );
        });
    }

    pub fn pick_draft_effort(self, tab_id: &str, effort: Option<&ReasoningEffort>) {
        self.pin_draft(tab_id, |_, tab, _| tab.effort = effort.cloned());
    }

    /// `None` for whichever account has room.
    pub fn pick_draft_account(self, tab_id: &str, account: Option<&str>) {
        self.pin_draft(tab_id, |_, tab, _| tab.account = account.map(str::to_owned));
    }

    fn pin_draft(self, tab_id: &str, change: impl FnOnce(App, &mut Tab, Option<&ProviderId>)) {
        let Some(tab) = self.tab_now(tab_id) else {
            return;
        };
        hayai::untrack(|| {
            let provider = self.draft_provider(&tab);
            self.update_tab(tab_id, |tab| {
                if let Some(provider) = &provider {
                    tab.provider = Some(provider.clone());
                }
                change(self, tab, provider.as_ref());
            });
        });
    }

    /// On a new chat's page: another agent. An explicit switch replaces the default one, with what was last chosen for it.
    pub fn pick_draft_provider(
        self,
        tab_id: &str,
        provider: &ProviderId,
        model: Option<&str>,
        effort: Option<Option<&ReasoningEffort>>,
    ) {
        let usual = self.settings.peek().default_effort.clone();
        self.update_tab(tab_id, |tab| {
            tab.account = None;
            tab.error = None;
            tab.provider = Some(provider.clone());
            tab.model = model.map(str::to_owned);
            tab.effort = effort.map_or(usual, |effort| effort.cloned());
            tab.fast_mode = None;
        });
    }

    /// On a new chat's page: whether it gets a worktree of its own.
    pub fn choose_worktree(self, tab_id: &str, isolate: bool) {
        self.update_tab(tab_id, |tab| tab.isolate = Some(isolate));
    }

    /// Where a new chat's commands run: another computer, or what it needs.
    pub fn choose_execution(self, tab_id: &str, hint: Option<ExecutionHint>) {
        self.update_tab(tab_id, |tab| {
            tab.error = None;
            tab.execution_hint = hint;
        });
    }

    // ---- the composer's text ----

    /// What is typed in a tab, kept here so that leaving, closing or quitting doesn't lose it.
    pub fn draft_text(self, tab_id: &str) -> String {
        self.draft_texts
            .borrow()
            .get(tab_id)
            .cloned()
            .unwrap_or_default()
    }

    pub fn keep_draft_text(self, tab_id: &str, text: &str) {
        let typed = !klein_model::js::is_blank(text);
        // An empty one counts as well: what was saved for it goes.
        self.draft_texts
            .borrow_mut()
            .insert(tab_id.to_owned(), text.to_owned());
        // Only a new chat's page is kept for what is typed on it; a chat has its own reasons to stay.
        if self
            .tab_now(tab_id)
            .is_some_and(|tab| tab.chat_id.is_none() && (tab.typed == Some(true)) != typed)
        {
            self.update_tab(tab_id, |tab| tab.typed = typed.then_some(true));
        }
    }

    /// The files and mentions in a tab's composer.
    pub fn keep_draft_context(self, tab_id: &str, context: Vec<ComposerContextItem>) {
        self.update_tab(tab_id, |tab| {
            tab.draft_context = (!context.is_empty()).then_some(context)
        });
    }

    /// Something more for a new chat's first message; what is there already stays as it is.
    pub fn add_draft_context(self, tab_id: &str, item: ComposerContextItem) {
        self.update_tab(tab_id, |tab| {
            klein_model::composer_context::add_context_item(
                tab.draft_context.get_or_insert_default(),
                item,
            );
        });
    }

    pub fn remove_draft_context(self, tab_id: &str, id: &str) {
        self.update_tab(tab_id, |tab| {
            if let Some(items) = &mut tab.draft_context {
                items.retain(|item| item.id().is_none_or(|own| own != id));
            }
        });
    }

    /// Puts words in the composer of the chat in front.
    pub fn prefill(self, text: &str) {
        let Some(tab_id) = self
            .active_id()
            .filter(|_| !klein_model::js::is_blank(text))
        else {
            return;
        };
        self.prefill_tab(&tab_id, text);
    }

    pub fn prefill_tab(self, tab_id: &str, text: &str) {
        self.update_tab(tab_id, |tab| {
            tab.prefill = Some(Prefill {
                text: text.to_owned(),
                nonce: now(),
                ..Prefill::default()
            });
        });
    }

    /// A prefill is the composer's once it is there.
    pub fn clear_prefill(self, tab_id: &str) {
        self.update_tab(tab_id, |tab| tab.prefill = None);
    }

    /// The match a chat was opened at has been shown, or isn't there to show.
    pub fn clear_found(self, tab_id: &str) {
        self.update_tab(tab_id, |tab| tab.found = None);
    }

    /// What its pane held when it was closed is back in it.
    pub fn clear_reopened(self, tab_id: &str) {
        self.update_tab(tab_id, |tab| tab.reopened = None);
    }

    // ---- the queue ----

    fn is_held_here(tab: &Tab, turn: &str) -> bool {
        tab.queue
            .iter()
            .any(|entry| entry.turn_id == turn && is_unsent(entry))
    }

    pub fn cancel_queued(self, tab_id: &str, turn: &str) {
        let Some(tab) = self.tab_now(tab_id) else {
            return;
        };
        if let Some(held) = tab
            .queue
            .iter()
            .find(|entry| entry.turn_id == turn && is_unsent(entry))
        {
            self.update_tab(tab_id, |tab| {
                tab.queue.retain(|entry| entry.turn_id != turn)
            });
            for file in &held.attachments {
                self.discard(tab.chat_id.as_deref().unwrap_or_default(), file);
            }
            return;
        }
        // Its QUEUE_CANCELED event takes it off the queue; a turn that started first stays, to join the conversation.
        if let Some(session) = &tab.session_id {
            self.tell(self.klein.cancel_queued(session, turn));
        }
    }

    /// Its turn.steered event moves it from the queue into the running turn; a turn that started first keeps it. One a
    /// Stop left waiting starts a turn of its own.
    pub fn steer_queued(self, tab_id: &str, turn: &str) {
        let Some(tab) = self.tab_now(tab_id) else {
            return;
        };
        if let Some(session) = &tab.session_id {
            self.steer_into(tab_id, session, turn, tab.joins_turns == Some(true));
        }
    }

    /// Takes a queued prompt off the queue and back into the composer, files and quotes too, where it can't be edited in
    /// its row.
    pub fn take_back_queued(self, tab_id: &str, turn: &str) {
        let Some(tab) = self.tab_now(tab_id) else {
            return;
        };
        let Some(session) = tab.session_id.clone() else {
            return;
        };
        let Some(entry) = tab
            .queue
            .iter()
            .find(|entry| entry.turn_id == turn)
            .cloned()
        else {
            return;
        };
        let tab_id = tab_id.to_owned();
        // The row stays until the cancel's own event takes it off the queue: if the turn starts first, it's what puts the
        // prompt in the conversation.
        self.ask(self.klein.edit_queued(&session, turn))
            .then(move |back| {
                let back = match back {
                    Ok(Some(back)) => back,
                    Ok(None) => return,
                    Err(error) => return self.report(&tab_id, &error),
                };
                if let Some(problem) = &back.problem {
                    let files = match entry.attachments.len() {
                        1 => "Its file".to_owned(),
                        count => format!("Its {count} files"),
                    };
                    self.report(
                        &tab_id,
                        &format!("{files} couldn't come back to the composer: {problem}"),
                    );
                }
                self.update_tab(&tab_id, |tab| {
                    tab.prefill = Some(Prefill {
                        text: entry.text,
                        attachments: (!back.attachments.is_empty()).then_some(back.attachments),
                        references: entry.references,
                        nonce: now(),
                        ..Prefill::default()
                    });
                });
            });
    }

    /// Edits a queued prompt in its row: holds it there until it's saved or let go. A server too old for that hands it
    /// back to the message box instead.
    pub fn hold_queued(self, tab_id: &str, turn: &str, held: bool) -> Ask<bool> {
        let Some(tab) = self.tab_now(tab_id) else {
            return Ask::ready(Ok(false));
        };
        if Self::is_held_here(&tab, turn) {
            self.amend_tab(tab_id, |tab| {
                if held {
                    edit_unsent(tab, turn)
                } else {
                    let_edit_go(tab, turn, now(), None)
                }
            });
            if !held {
                self.release(tab_id);
            }
            return Ask::ready(Ok(true));
        }
        let Some(session) = tab.session_id.clone() else {
            return Ask::ready(Ok(false));
        };
        let (tab_id, turn) = (tab_id.to_owned(), turn.to_owned());
        let asked = self.ask(self.klein.hold_queued(&session, &turn, held));
        self.run_for(async move {
            let done = asked.await;
            if done.is_err() && held {
                self.take_back_queued(&tab_id, &turn);
            }
            Ok(done.unwrap_or(false))
        })
    }

    /// Saves new words for a queued prompt. `false` when it left the queue first.
    pub fn edit_queued(self, tab_id: &str, turn: &str, input: PromptInput) -> Ask<bool> {
        let tab = self.tab_now(tab_id);
        if tab
            .as_ref()
            .is_some_and(|tab| Self::is_held_here(tab, turn))
        {
            self.amend_tab(tab_id, |tab| let_edit_go(tab, turn, now(), Some(input)));
            self.release(tab_id);
            return Ask::ready(Ok(true));
        }
        let Some(session) = tab.and_then(|tab| tab.session_id.clone()) else {
            return Ask::ready(Err("This chat isn't running.".to_owned()));
        };
        let (tab_id, turn) = (tab_id.to_owned(), turn.to_owned());
        let asked = self.ask(self.klein.replace_queued(&session, &turn, &input));
        self.run_for(async move {
            let saved = asked.await?;
            if saved {
                self.update_tab(&tab_id, |tab| {
                    if let Some(entry) = tab.queue.iter_mut().find(|entry| entry.turn_id == turn) {
                        entry.text = input.shown.unwrap_or(input.text);
                        entry.references = input.references;
                    }
                });
            }
            Ok(saved)
        })
    }

    /// Its turn started, or it was taken off the queue, before its new words were saved.
    pub fn queued_edit_missed(self, tab_id: &str, text: &str, references: &[Reference]) {
        self.report(
            tab_id,
            "The queued message you were editing left the queue before you saved it. Your edited text is in the message box.",
        );
        self.update_tab(tab_id, |tab| {
            tab.prefill = Some(Prefill {
                text: text.to_owned(),
                references: (!references.is_empty()).then(|| references.to_vec()),
                nonce: now(),
                ..Prefill::default()
            });
        });
    }

    /// A reply's summary, or `None` to take it away.
    pub fn set_reply_summary(self, tab_id: &str, item_id: &str, summary: Option<ReplySummary>) {
        self.update_tab(tab_id, |tab| {
            tab.items = change_item(
                &tab.items,
                |item| item.id() == item_id,
                |item| {
                    Some(
                        TimelineItemAssistant {
                            summary: summary.clone(),
                            ..item.assistant()?.clone()
                        }
                        .into(),
                    )
                },
            );
        });
    }
}
