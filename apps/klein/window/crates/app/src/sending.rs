//! Messages on their way to an agent.

use std::sync::Arc;

use klein_model::binding::bind;
use klein_model::held_prompts::{Release, hold_prompt, must_hold, release_failed, release_next};
use klein_model::items::UserItem;
use klein_model::model_list::fit_model_settings;
use klein_model::shared::ipc::provider_label;
use klein_model::shared::title::prompt_title;
use klein_model::state::{draft_attachments_id, handoff_blocker};
use klein_model::tab::{Tab, bind_first_prompt, enqueue};
use klein_model::time::now;
use klein_model::timeline::next_id;
use klein_wire::*;

use crate::App;
use crate::ask::{Answer, Ask};
use crate::events::fold_held;
use crate::sessions::StartHow;
use crate::words::{error, warning};

const DEFER_MS: f64 = 600.0;
const UNTITLED: &str = "New chat";

#[derive(Debug, Clone, Copy, Default)]
pub struct SendHow {
    /// Into the running turn, even where that stops it for the message.
    pub steer: bool,
    /// Into the running turn, but only where that doesn't stop it.
    pub join: bool,
}

/// How a send for another chat's agent went.
#[derive(Debug, Clone, Default)]
pub(crate) struct Steered {
    pub steered: Option<bool>,
    pub error: Option<String>,
}

fn some<T: Clone>(entries: &[T]) -> Option<Vec<T>> {
    (!entries.is_empty()).then(|| entries.to_vec())
}

fn shown_text(input: &PromptInput) -> String {
    input.shown.clone().unwrap_or_else(|| input.text.clone())
}

fn prefill(text: String) -> Option<Prefill> {
    Some(Prefill {
        text,
        nonce: now(),
        ..Prefill::default()
    })
}

impl App {
    fn is_connected(self, connection: &str) -> bool {
        let connections = self.connections.peek();
        let entry = connections.iter().find(|entry| entry.id == connection);
        entry.is_some_and(|entry| entry.status == ConnectionStatus::Connected)
    }

    /// Its turn.steered event moves a queued prompt into the running turn; a turn that started first keeps it. With
    /// `join` the turn is never stopped for it: it stays queued where the agent can't take it there.
    pub(crate) fn steer_into(self, tab_id: &str, session: &str, turn: &str, join: bool) {
        let (tab_id, turn) = (tab_id.to_owned(), turn.to_owned());
        self.ask(self.klein.steer_queued(session, &turn, Some(join)))
            .then(move |taken| match taken {
                Ok(taken) if taken && join => self.update_tab(&tab_id, |tab| {
                    if tab.running
                        && let Some(entry) =
                            tab.queue.iter_mut().find(|entry| entry.turn_id == turn)
                    {
                        entry.joining = Some(true);
                    }
                }),
                Ok(_) => {}
                Err(error) => self.report(&tab_id, &error),
            });
    }

    /// Sends one prompt to a tab's session. `started` is the tab to go by, when it isn't the one in the list.
    pub(crate) async fn send_prompt(
        self,
        tab_id: &str,
        input: PromptInput,
        started: Option<Tab>,
        how: SendHow,
        await_steer: bool,
    ) -> Answer<Steered> {
        let Some(tab) = started.map(Arc::new).or_else(|| self.tab_now(tab_id)) else {
            return Ok(Steered::default());
        };
        let Some(session) = tab.session_id.clone() else {
            return Ok(Steered::default());
        };
        let id = crate::new_id();
        // The conversation shows what was typed; quoted replies sit over it.
        let shown = shown_text(&input);
        let references = input.references.clone().unwrap_or_default();
        let title = prompt_title(&shown, &input.attachments, &references);
        let titled = tab.title == UNTITLED;
        // While a turn runs the prompt waits in the queue; it joins the conversation when its own turn starts. One held
        // for an edit keeps the ones behind it waiting too, with nothing running.
        let queued = tab.running || !tab.queue.is_empty();
        let item_id = next_id();
        // Offline, the prompt is held and sent when the server is back; say so.
        let waiting = !tab.local && !self.is_connected(&tab.connection_id);
        self.update_tab(tab_id, |tab| {
            if queued {
                let prompt = QueuedPrompt {
                    turn_id: id.clone(),
                    text: shown.clone(),
                    attachments: input.attachments.clone(),
                    references: some(&references),
                    from: input.from.clone(),
                    ..QueuedPrompt::default()
                };
                tab.queue = enqueue(&tab.queue, prompt);
                return;
            }
            tab.items = tab.items.with_last(UserItem {
                id: item_id.clone(),
                text: shown.clone(),
                at: Some(now()),
                turn_id: Some(id.clone()),
                attachments: some(&input.attachments),
                references: some(&references),
                from: input.from.clone(),
                waiting: waiting.then_some(true),
                ..UserItem::default()
            });
            tab.running = true;
            if tab.title == UNTITLED {
                tab.title.clone_from(&title);
            }
        });
        let sent = self
            .ask(self.klein.prompt(
                &session,
                &PromptInput {
                    turn_id: Some(id.clone()),
                    // Auto goes as null, so a level set earlier in the session is undone.
                    effort: Some(tab.effort.clone()),
                    fast_mode: tab.fast_mode.or(input.fast_mode),
                    ..input
                },
            ))
            .await;
        if let Err(failure) = sent {
            self.update_tab(tab_id, |tab| {
                if queued {
                    tab.queue.retain(|entry| entry.turn_id != id);
                    return;
                }
                tab.running = false;
                let items = tab
                    .items
                    .iter()
                    .filter(|item| item.id() != item_id)
                    .cloned()
                    .collect();
                tab.items = klein_model::items::Timeline::new(items);
                if titled && tab.title == title {
                    UNTITLED.clone_into(&mut tab.title);
                }
            });
            return Err(failure);
        }
        // Straight into the running turn, as the queued row's Steer button does. Enter's `join` leaves the message
        // queued where that would stop the turn; if the turn ended first, it runs next either way.
        if (how.steer || how.join) && (queued || (await_steer && tab.local)) {
            if await_steer {
                return Ok(
                    match self.ask(self.klein.steer_queued(&session, &id, None)).await {
                        Ok(steered) => Steered {
                            steered: Some(steered),
                            error: None,
                        },
                        Err(failure) => {
                            self.report(tab_id, &failure);
                            Steered {
                                steered: Some(false),
                                error: Some(failure),
                            }
                        }
                    },
                );
            }
            self.steer_into(tab_id, &session, &id, how.join);
        }
        Ok(Steered {
            steered: await_steer.then_some(false),
            error: None,
        })
    }

    /// Sends a message in a chat. An error is for the composer, which keeps the message.
    pub fn send(self, tab_id: &str, input: PromptInput, how: SendHow) -> Ask<()> {
        let tab_id = tab_id.to_owned();
        self.run_for(async move { self.sent(&tab_id, input, None, how).await })
    }

    async fn sent(
        self,
        tab_id: &str,
        input: PromptInput,
        started: Option<Tab>,
        how: SendHow,
    ) -> Answer<()> {
        if let Some(tab) = self.tab_now(tab_id).filter(|_| started.is_none()) {
            if must_hold(&tab) {
                let id = crate::new_id();
                self.amend_tab(tab_id, |tab| hold_prompt(tab, &id, input, how.steer));
                // Asleep, or its last start failed: sending wakes it.
                if tab.status != TabStatus::Live {
                    self.restart(tab_id);
                }
                return Ok(());
            }
            if let Some(handoff) = &tab.handoff {
                let blocked = handoff_blocker(&tab);
                let (Some(chat), Some(session), None) = (&tab.chat_id, &tab.session_id, blocked)
                else {
                    return Err(blocked
                        .unwrap_or("This chat is no longer running.")
                        .to_owned());
                };
                // Preserve recent partial replies and file changes even before the next periodic timeline save. The
                // workspace processes these requests in order.
                self.save_timeline(&tab);
                let request = StartSessionRequest {
                    chat_id: Some(chat.clone()),
                    connection_id: tab.connection_id.clone(),
                    project_id: tab.project_id.clone(),
                    provider: handoff.provider.clone(),
                    // The agent can enter a more restrictive mode on its own, e.g. plan mode.
                    mode: Some(tab.mode.clone()),
                    model: handoff.model.clone(),
                    handoff: Some(StartSessionRequestHandoff {
                        session_id: session.clone(),
                        has_attachments: !input.attachments.is_empty(),
                    }),
                    ..StartSessionRequest::default()
                };
                if self
                    .start_session(tab_id, request, StartHow::default())
                    .await?
                    .is_none()
                {
                    return Ok(());
                }
            }
        }
        self.send_prompt(tab_id, input, started, how, false).await?;
        Ok(())
    }

    /// Sends what a chat held while its agent started, one after the other.
    pub(crate) fn release(self, tab_id: &str) {
        if !self.releasing.borrow_mut().insert(tab_id.to_owned()) {
            return;
        }
        let tab_id = tab_id.to_owned();
        self.run(async move {
            let mut first = true;
            loop {
                // Words still on their way into the chat have to be in what goes back into the list below.
                self.update_tab(&tab_id, |_| ());
                let Some(tab) = self.tab_now(&tab_id) else {
                    break;
                };
                let send = match release_next(&tab, first, now()) {
                    Release::Nothing => break,
                    Release::Back(tab) => {
                        self.amend_tab(&tab_id, |_| *tab);
                        break;
                    }
                    Release::Send(send) => *send,
                };
                first = false;
                self.amend_tab(&tab_id, |_| send.tab);
                let how = SendHow {
                    steer: send.steer,
                    join: false,
                };
                let sent = self
                    .send_prompt(&tab_id, send.input, Some(send.started), how, false)
                    .await;
                if let Err(failure) = sent {
                    self.amend_tab(&tab_id, |tab| release_failed(tab, send.prompt, now()));
                    self.add_notice(&tab_id, &failure, TimelineItemNoticeLevel::Error);
                    if !self.is_active(&tab_id) {
                        self.update_tab(&tab_id, |tab| tab.unread = true);
                    }
                    break;
                }
            }
            self.releasing.borrow_mut().remove(&tab_id);
        });
    }

    // ---- a new chat's first message ----

    /// Starts a draft's session and sends its first message with it. `false` when it stays a draft.
    pub fn send_from_draft(self, tab_id: &str, input: PromptInput) -> Ask<bool> {
        let tab_id = tab_id.to_owned();
        self.run_for(async move { Ok(self.sent_first(&tab_id, input).await) })
    }

    async fn sent_first(self, tab_id: &str, input: PromptInput) -> bool {
        let Some(tab) = self.tab_now(tab_id) else {
            return false;
        };
        let Some(provider) = self.draft_provider(&tab) else {
            return false;
        };
        let (start, model) = self.draft_request(&tab, &provider);
        let models = self
            .models_for(&tab.connection_id, &provider)
            .map(|found| found.models.clone());
        let list_id = format!("draft:{tab_id}");
        let has_list = self.checklists.peek().contains_key(&list_id);
        self.update_tab(tab_id, |tab| {
            tab.error = None;
            tab.lost = None;
            tab.expired = None;
            tab.status = TabStatus::Starting;
            tab.ended = false;
            tab.provider = Some(provider.clone());
        });
        let id = crate::new_id();
        let shown = shown_text(&input);
        let before = fit_model_settings(
            tab.effort.as_ref(),
            tab.fast_mode,
            models.as_deref(),
            model.as_deref(),
        );
        let asked = StartAndPromptRequest {
            start: start.clone(),
            input: PromptInput {
                turn_id: Some(id.clone()),
                effort: Some(before.0),
                fast_mode: before.1.or(input.fast_mode),
                ..input.clone()
            },
            draft_id: (!input.attachments.is_empty()).then(|| draft_attachments_id(tab_id)),
            draft_checklist_id: has_list.then(|| list_id.clone()),
        };
        let combined = match self.ask(self.klein.start_and_prompt(&asked)).await {
            Ok(combined) => combined,
            Err(failure)
                if failure.contains("No handler registered for 'session:start-and-prompt'")
                    || failure.contains("This action needs a newer Klein background service.") =>
            {
                return self
                    .sent_first_by_steps(&tab, input, start, model, models, has_list)
                    .await;
            }
            Err(failure) => {
                self.update_tab(tab_id, |tab| {
                    tab.status = TabStatus::Draft;
                    tab.error = Some(failure);
                    tab.prefill = prefill(shown);
                });
                return false;
            }
        };
        let StartAndPromptResult {
            result,
            adopted,
            prompt_error,
        } = combined;
        let held = self.claim_buffered(&result.session_id);
        if self.tab_now(tab_id).is_none() {
            self.tell(self.klein.close_session(&result.session_id));
            self.refresh_chats();
            return true;
        }
        self.draft_texts.borrow_mut().remove(tab_id);
        let choices = self.first_choices(&tab, models.as_deref(), model.as_deref(), &result);
        let waiting = !result.local && !self.is_connected(&result.connection_id);
        let references = input.references.clone().unwrap_or_default();
        let title = prompt_title(&shown, &input.attachments, &references);
        let prompt = UserItem {
            id: next_id(),
            text: shown.clone(),
            at: Some(now()),
            turn_id: Some(id),
            attachments: some(&adopted.unwrap_or(input.attachments)),
            references: some(&references),
            from: input.from,
            waiting: waiting.then_some(true),
            ..UserItem::default()
        };
        let stuck = model.is_some() && model != result.model && !result.model_change_supported;
        let active = self.is_active(tab_id);
        self.amend_tab(tab_id, |tab| {
            let mut next = bind(tab, &result, None);
            (next.effort, next.fast_mode) = choices;
            if models.is_some() {
                next.models = models;
            }
            let mut notices = Vec::new();
            if stuck {
                notices.push(warning(&cant_switch(&provider)).into());
            }
            if let Some(failure) = &prompt_error {
                notices.push(error(failure).into());
                next.running = false;
                for item in notices {
                    next.items = next.items.with_last(item);
                }
                next.prefill = prefill(shown);
            } else {
                (next.items, next.queue) = bind_first_prompt(&next, &prompt, &notices);
                next.running = true;
                if next.title == UNTITLED {
                    next.title = title;
                }
            }
            if held.is_empty() {
                next
            } else {
                fold_held(next, &held, active)
            }
        });
        if let Some(run) = result
            .setup
            .as_ref()
            .and_then(|setup| setup.run_id.as_ref())
        {
            self.watch_setup(tab_id, run);
        }
        if result.model_discovery_supported {
            self.load_models_soon(tab_id, &result.session_id);
        }
        if self.tab_now(tab_id).is_some_and(|tab| tab.is_pinned()) {
            self.pin_started(&result.chat_id);
        } else {
            self.after(DEFER_MS, App::refresh_chats);
        }
        true
    }

    /// The level and speed a new chat goes on with, now that its model is known.
    fn first_choices(
        self,
        tab: &Tab,
        models: Option<&[ModelInfo]>,
        model: Option<&str>,
        result: &StartSessionResult,
    ) -> (Option<ReasoningEffort>, Option<bool>) {
        let model = model.or(result.model.as_deref());
        let (effort, fast) = fit_model_settings(tab.effort.as_ref(), tab.fast_mode, models, model);
        (effort.filter(|_| result.effort_supported), fast)
    }

    /// For a service without `session:start-and-prompt`.
    async fn sent_first_by_steps(
        self,
        tab: &Tab,
        input: PromptInput,
        request: StartSessionRequest,
        model: Option<String>,
        models: Option<Vec<ModelInfo>>,
        has_list: bool,
    ) -> bool {
        let tab_id = tab.id.as_str();
        let provider = request.provider.clone();
        let how = StartHow {
            defer_discovery: true,
            keep_held: false,
        };
        let shown = shown_text(&input);
        let Ok(Some(result)) = self.start_session(tab_id, request, how).await else {
            self.update_tab(tab_id, |tab| tab.prefill = prefill(shown));
            return false;
        };
        if has_list {
            _ = self
                .ask(
                    self.klein
                        .checklists_adopt(&format!("draft:{tab_id}"), &result.chat_id),
                )
                .await;
        }
        self.draft_texts.borrow_mut().remove(tab_id);
        if let Some(wanted) = model.clone().filter(|_| model != result.model) {
            if result.model_change_supported {
                self.update_tab(tab_id, |tab| tab.model = Some(wanted.clone()));
                let (id, before) = (tab_id.to_owned(), result.model.clone());
                self.ask(self.klein.set_model(&result.session_id, &wanted))
                    .then(move |done| {
                        if let Err(failure) = done {
                            self.update_tab(&id, |tab| {
                                tab.model = before;
                                tab.items = tab.items.with_last(warning(&failure));
                            });
                        }
                    });
            } else {
                self.update_tab(tab_id, |tab| {
                    tab.items = tab.items.with_last(warning(&cant_switch(&provider)));
                });
            }
        }
        let choices = self.first_choices(tab, models.as_deref(), model.as_deref(), &result);
        self.update_tab(tab_id, |tab| (tab.effort, tab.fast_mode) = choices.clone());
        let mut started = bind(tab, &result, None);
        (started.effort, started.fast_mode) = choices;
        let files = input.attachments.clone();
        let mut adopted = Vec::new();
        let sent = async {
            if !files.is_empty() {
                let owner = draft_attachments_id(tab_id);
                adopted = match self
                    .ask(
                        self.klein
                            .adopt_attachments(&owner, &result.session_id, &files),
                    )
                    .await
                {
                    Ok(adopted) => adopted,
                    Err(failure) => {
                        for file in &files {
                            self.discard(&owner, file);
                        }
                        return Err(failure);
                    }
                };
            }
            let input = PromptInput {
                attachments: adopted.clone(),
                ..input
            };
            self.sent(tab_id, input, Some(started), SendHow::default())
                .await
        }
        .await;
        if let Err(failure) = sent {
            for file in &adopted {
                self.discard(&result.chat_id, file);
            }
            self.update_tab(tab_id, |tab| {
                tab.items = tab.items.with_last(error(&failure));
                tab.prefill = prefill(shown);
            });
        }
        true
    }

    // ---- the turn that runs ----

    pub fn interrupt(self, tab_id: &str) {
        let Some(session) = self.tab_now(tab_id).and_then(|tab| tab.session_id.clone()) else {
            return;
        };
        let tab_id = tab_id.to_owned();
        self.ask(self.klein.interrupt(&session)).then(move |done| {
            // Stop often lands just as the turn ends, and then there's nothing left to stop.
            if let Err(failure) = done
                && self.tab_now(&tab_id).is_some_and(|tab| tab.running)
            {
                self.add_notice(&tab_id, &failure, TimelineItemNoticeLevel::Error);
            }
        });
    }

    /// Runs the last message again, or with an account goes on with it there.
    pub fn retry_last(self, tab_id: &str, account: Option<&str>) {
        let Some(tab) = self.tab_now(tab_id).filter(|tab| !tab.running) else {
            return;
        };
        let Some(session) = &tab.session_id else {
            return;
        };
        let id = crate::new_id();
        self.update_tab(tab_id, |tab| {
            let at = tab.items.iter().rposition(|item| item.user().is_some());
            if let Some((at, item)) = at.and_then(|at| Some((at, tab.items[at].user()?.clone()))) {
                tab.items = tab.items.with(
                    at,
                    UserItem {
                        turn_ended_at: None,
                        turn_outcome: None,
                        at: Some(now()),
                        // The retry snapshots files the first attempt already edited, so restoring to before the prompt
                        // keeps going back to its first turn.
                        restore_turn_id: item
                            .restore_turn_id
                            .clone()
                            .or_else(|| item.turn_id.clone()),
                        turn_id: Some(id.clone()),
                        ..item
                    },
                );
            }
            tab.running = true;
            if let Some(account) = account {
                tab.account = Some(account.to_owned());
            }
        });
        let effort = Some(tab.effort.as_ref());
        let reply = match account {
            Some(account) => self
                .klein
                .continue_with(session, account, &id, effort, tab.fast_mode),
            None => self.klein.retry(session, &id, effort, tab.fast_mode),
        };
        let tab_id = tab_id.to_owned();
        self.ask(reply).then(move |done| {
            if let Err(failure) = done {
                self.update_tab(&tab_id, |tab| {
                    tab.running = false;
                    tab.items = tab.items.with_last(error(&failure));
                });
            }
        });
    }
}

fn cant_switch(provider: &ProviderId) -> String {
    format!(
        "{} can't switch models, so this chat runs on its default model.",
        provider_label(provider)
    )
}
