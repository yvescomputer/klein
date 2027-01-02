//! What arrives by itself, in the order the service sent it.

use std::collections::HashMap;
use std::sync::Arc;

use klein_model::attention::{interrupts, notification_excerpt};
use klein_model::binding::{
    add_site_question, bind, expire_site_question, unsent_notice, with_setup_notice,
};
use klein_model::items::{NoticeItem, Timeline, TimelineItem};
use klein_model::shared::worktree_setup::asks_about_secrets;
use klein_model::state::{
    can_sleep, handoff_notice, initial_timeline, pin_tab, rename_thread_card, sleep_tab,
};
use klein_model::tab::{Tab, TabEvent, apply_session_events, restore_tab};
use klein_model::time::now;
use klein_model::timeline::{DETACHED, add_changes, next_id, settle_setup, settle_turn};
use klein_wire::*;

use crate::App;
use crate::pets::PetState;

/// An opening thread can replay its host's entire active turn before it is bound.
const MAX_BUFFERED: usize = 5_000;
/// Events no tab claims within this long belong to a session nobody will bind.
const BUFFER_TTL_MS: f64 = 30_000.0;
/// A reply shorter than this isn't worth summarizing.
pub const SUMMARY_MIN_CHARS: usize = 600;
/// Only the newest few matter: a setup is watched moments after it starts.
const MAX_ENDED_RUNS: usize = 32;

impl App {
    pub(crate) fn listen(self) {
        self.hear(Klein::on_settings_changed, |app, settings| {
            app.settings_changed(&settings)
        });
        self.hear(Klein::on_run_output, App::run_output);
        self.hear(Klein::on_run_started, |app, _| {
            app.runs_started.update(|count| *count += 1);
            app.check_running_projects();
        });
        self.hear(Klein::on_event, |app, event| app.take_events(vec![event]));
        self.hear(Klein::on_events, App::take_events);
        self.hear(Klein::on_turn_changes, App::turn_changes);
        self.hear(Klein::on_connection, App::connection_changed);
        self.hear(
            Klein::on_workspace_changed,
            |app, change: WorkspaceChange| {
                if app.fixture.get() {
                    return;
                }
                app.projects.set(Arc::new(change.projects));
                if let Some(removed) = change.removed_projects {
                    app.removed_projects.set(Arc::new(removed));
                }
                app.chats.set(Arc::new(change.chats));
            },
        );
        self.hear(Klein::on_mobile_status, |app, status| {
            app.mobile_status.set(status)
        });
        self.hear(Klein::on_update_ready, |app, update| {
            app.update.set(Some(update))
        });
        self.hear(Klein::on_update_status, |app, status: UpdateStatus| {
            if status.state == UpdateStatusState::Error {
                app.update.set(None);
            }
            app.update_status.set(Some(status));
        });
        self.hear(Klein::on_store_error, |app, error| {
            app.store_error.set(error)
        });
        // The text model's name for a new chat, once it is saved.
        self.hear(Klein::on_chat_title, |app, named: OnChatTitleEvent| {
            app.change_chat(&named.chat_id, |chat| chat.title.clone_from(&named.title));
            app.map_tabs(|tab| {
                let own = tab.chat_id.as_ref() == Some(&named.chat_id);
                // A card for that thread, in the chat that started it, takes the new name too.
                let items = rename_thread_card(&tab.items, &named.chat_id, &named.title);
                (own || !items.same(&tab.items)).then(|| Tab {
                    title: if own {
                        named.title.clone()
                    } else {
                        tab.title.clone()
                    },
                    items,
                    ..Tab::clone(tab)
                })
            });
        });
        self.hear(Klein::on_session_lost, App::session_lost);
        self.hear(Klein::on_session_restored, App::session_restored);
        self.hear(
            Klein::agent_setup_subscribe,
            |app, state: AgentSetupState| {
                if state.status == AgentSetupStateStatus::Done {
                    app.refresh_providers(klein_model::shared::ipc::LOCAL_CONNECTION_ID);
                }
                app.agent_setup.set(Some(state));
            },
        );
        self.hear(Klein::on_agent_idle, App::agent_idle);
        self.hear(Klein::accounts_subscribe, App::accounts_changed);
        self.hear(Klein::on_chat_changed, App::chat_changed);
        self.hear(Klein::on_themes, |app, themes| {
            app.themes.set(Arc::new(themes))
        });
        self.hear(Klein::on_pets, |app, pets| app.pets.set(Arc::new(pets)));
        self.hear(Klein::on_focus_tab, App::focus_from_notification);
        self.hear(Klein::on_open_projects, App::opened_projects);
        self.hear(Klein::on_open_chat, App::open_linked_chat);
        self.hear(Klein::on_thread_request, App::thread_request);
        self.hear(Klein::on_thread_report, App::thread_report);
        self.hear(Klein::on_computer, App::computer_event);
        self.hear(Klein::on_remote_workspace, App::remote_workspace_update);
        self.hear(Klein::on_menu_command, App::menu_command);
        self.hear(Klein::on_usage_update, App::usage_update);
        self.hear(Klein::on_side_event, App::side_event);
        self.hear(Klein::sites_on_event, App::site_event);
        self.hear(Klein::machines_subscribe, |app, snapshot| {
            app.machines.set(Arc::new(snapshot));
        });
        self.hear(
            Klein::checklists_on_change,
            |app, change: ChecklistChangeEvent| {
                app.checklists.update(|lists| match change.checklist {
                    Some(list) => {
                        lists.insert(change.chat_id, Arc::new(list));
                    }
                    None => {
                        lists.remove(&change.chat_id);
                    }
                });
            },
        );
        self.hear(Klein::on_snapshot, App::answer_snapshot);
        self.hear(Klein::on_flush, App::answer_flush);
        self.hear(Klein::remote_on_event, |app, event: RemoteEvent| {
            if let RemoteEvent::State(event) = event {
                app.remote.set(Some(event.state));
            }
        });
    }

    // ---- the stream ----

    fn take_events(self, batch: Vec<EventEnvelope>) {
        let tabs = self.tabs_now();
        let sessions: HashMap<&str, &str> = tabs
            .iter()
            .filter_map(|tab| Some((tab.session_id.as_deref()?, tab.id.as_str())))
            .collect();
        let active = self.active_id();
        let pushed = self.stream.borrow_mut().push(
            batch,
            |session| sessions.get(session).copied(),
            active.as_deref(),
            now(),
        );
        // Their start hasn't been answered yet; they wait for its tab.
        for envelope in pushed.unknown {
            self.buffer(envelope);
        }
        self.fold(&pushed.fold);
        // The service titles and sorts a chat again as its turns land; the list is only worth reading once the turn is
        // over, however it ended.
        if pushed.refresh {
            self.refresh_chats();
            self.side_refresh.update(|count| *count += 1);
        }
        for (session, event) in &pushed.notify {
            self.notify_for(session, event);
        }
        self.stream_due();
    }

    fn stream_due(self) {
        let due = self.stream.borrow().due();
        self.at("stream", due, |app| {
            let events = app.stream.borrow_mut().tick(now());
            app.fold(&events);
            app.stream_due();
        });
    }

    fn fold(self, events: &[EventEnvelope]) {
        if events.is_empty() {
            return;
        }
        let active = self.active_id();
        if let Some(next) = apply_session_events(&self.tabs_now(), events, active.as_deref()) {
            self.commit_tabs(next);
        }
    }

    pub(crate) fn flush_session(self, session: &str) {
        let events = self.stream.borrow_mut().flush_session(session, now());
        self.fold(&events);
        self.stream_due();
    }

    pub(crate) fn flush_sessions(self) {
        let events = self.stream.borrow_mut().flush_all(now());
        self.fold(&events);
        self.stream_due();
    }

    fn buffer(self, envelope: EventEnvelope) {
        let session = envelope.session_id.clone();
        let mut buffered = self.buffered.borrow_mut();
        if let Some(held) = buffered.get_mut(&session) {
            held.push(envelope);
            if held.len() > MAX_BUFFERED {
                held.remove(0);
            }
            return;
        }
        buffered.insert(session.clone(), vec![envelope]);
        drop(buffered);
        self.expire_buffer(session);
    }

    fn expire_buffer(self, session: String) {
        self.after(BUFFER_TTL_MS, move |app| {
            // A slow start may still claim them.
            let starting = app
                .tabs_now()
                .iter()
                .any(|tab| tab.status == TabStatus::Starting);
            if starting {
                app.expire_buffer(session);
            } else {
                app.buffered.borrow_mut().remove(&session);
            }
        });
    }

    /// The events that came for a session before its tab had it.
    pub(crate) fn claim_buffered(self, session: &str) -> Vec<EventEnvelope> {
        self.buffered
            .borrow_mut()
            .remove(session)
            .unwrap_or_default()
    }

    // ---- notifications ----

    fn notify_with_pet(self, tab: &Tab, state: PetState, request: NotifyRequest) {
        let watched = tab
            .chat_id
            .as_ref()
            .is_some_and(|chat| self.watched.peek().has(chat));
        let finished = self.settings.peek().notify_finished;
        if request
            .kind
            .as_ref()
            .is_some_and(|kind| !interrupts(kind, finished, watched))
        {
            return;
        }
        let icon = self.pet_for(tab).map(|pet| self.pet_icon(&pet, state));
        self.run(async move {
            let icon = match icon {
                Some(icon) => icon.await.ok().flatten(),
                None => None,
            };
            _ = self
                .ask(self.klein.notify(&NotifyRequest { icon, ..request }))
                .await;
        });
    }

    /// Settings, Summarize long replies: the TL;DR button, pressed as the reply lands.
    fn summarize_long(self, tab: &Tab, text: &str) {
        let long = klein_model::js::length(text) >= SUMMARY_MIN_CHARS;
        // A subthread's reply is for the chat that started it.
        if !self.settings.peek().auto_summaries || !long || tab.started_by.is_some() {
            return;
        }
        let (tab_id, text) = (tab.id.clone(), text.to_owned());
        // When it fails the button is still there, and says why.
        self.ask(self.klein.summarize_reply(&text))
            .then(move |summary| {
                let Ok(summary) = summary else { return };
                self.update_tab(&tab_id, |tab| {
                    let at = tab.items.iter().rposition(|item| {
                        item.assistant()
                            .is_some_and(|item| item.text == text && item.summary.is_none())
                    });
                    if let Some((at, item)) =
                        at.and_then(|at| Some((at, tab.items[at].assistant()?.clone())))
                    {
                        tab.items = tab.items.with(
                            at,
                            TimelineItemAssistant {
                                summary: Some(summary),
                                ..item
                            },
                        );
                    }
                });
            });
    }

    /// Says so when a chat the user isn't looking at finishes or needs an answer: its tab isn't the one in front, or
    /// the window is in the background.
    fn notify_for(self, session: &str, event: &AgentEvent) {
        let Some(tab) = self.tab_of_session(session).filter(|_| !self.fixture.get()) else {
            return;
        };
        if let AgentEvent::TurnCompleted(done) = event
            && done.result.stop_reason != StopReason::Interrupted
        {
            self.summarize_long(&tab, &done.result.text);
        }
        let canceled = |error: &ErrorInfo| error.code.as_deref() == Some("QUEUE_CANCELED");
        let ended = match event {
            AgentEvent::TurnCompleted(_) => true,
            AgentEvent::TurnFailed(failed) => !canceled(&failed.error),
            _ => false,
        };
        // Asked for once: whichever way this turn ended, the next one is quiet again.
        if let Some(chat) = tab.chat_id.clone().filter(|_| ended)
            && self.watched.peek().has(&chat)
        {
            self.after(0.0, move |app| app.watch_chat(&chat, false));
        }
        if self.is_active(&tab.id) && self.focused.peek() {
            return;
        }
        let say = |state: PetState, body: String, kind: NotifyKind| {
            self.notify_with_pet(
                &tab,
                state,
                NotifyRequest {
                    tab_id: tab.id.clone(),
                    title: tab.title.clone(),
                    body,
                    kind: Some(kind),
                    ..NotifyRequest::default()
                },
            );
        };
        let ask = |body: String, kind: NotifyKind, request: &str| {
            self.notify_with_pet(
                &tab,
                PetState::Waiting,
                NotifyRequest {
                    tab_id: tab.id.clone(),
                    title: tab.title.clone(),
                    body,
                    kind: Some(kind),
                    urgency: Some(NotifyRequestUrgency::Critical),
                    approval: Some(PendingApproval {
                        owner: session.to_owned(),
                        request_id: request.to_owned(),
                    }),
                    ..NotifyRequest::default()
                },
            );
        };
        match event {
            AgentEvent::TurnCompleted(done) => match done.result.stop_reason {
                StopReason::Interrupted => {
                    say(PetState::Idle, "Stopped.".to_owned(), NotifyKind::Stopped);
                }
                StopReason::Limit => {
                    say(
                        PetState::Idle,
                        "Stopped: hit a limit.".to_owned(),
                        NotifyKind::Failed,
                    );
                }
                _ => {
                    let pending = tab.items.meta().pending_permission.clone();
                    let by_prompt = pending
                        .and_then(|item| item.permission()?.reply_via_prompt)
                        .unwrap_or(false);
                    if !by_prompt {
                        let body = notification_excerpt(&done.result.text);
                        let body = if body.is_empty() {
                            "Finished.".to_owned()
                        } else {
                            body
                        };
                        say(PetState::Jumping, body, NotifyKind::Done);
                    }
                }
            },
            AgentEvent::TurnFailed(failed) => {
                if !canceled(&failed.error) && failed.error.code.as_deref() != Some(DETACHED) {
                    say(
                        PetState::Failed,
                        format!("Stopped: {}", failed.error.message),
                        NotifyKind::Failed,
                    );
                }
            }
            AgentEvent::MessageCompleted(message) => {
                if let Some(question) = message.async_question.as_ref().filter(|_| tab.local) {
                    let first = question.questions.as_ref().and_then(|all| all.first());
                    let text = first.map_or(message.text.as_str(), |question| &question.question);
                    ask(
                        notification_excerpt(text),
                        NotifyKind::Question,
                        &question.id,
                    );
                }
            }
            AgentEvent::PermissionRequested(asked) => {
                let request = &asked.request;
                let question = request.kind == PermissionKind::Question
                    || request.requires_user_interaction == Some(true);
                if question {
                    let body = format!("Has a question: {}", request.title);
                    ask(body, NotifyKind::Question, &request.id);
                } else {
                    let body = format!("Needs your approval: {}", request.title);
                    ask(body, NotifyKind::Approval, &request.id);
                }
            }
            _ => {}
        }
    }

    // ---- sessions that come and go ----

    fn turn_changes(self, changes: TurnChanges) {
        self.flush_session(&changes.session_id);
        self.map_tabs(|tab| {
            (tab.session_id.as_ref() == Some(&changes.session_id)).then(|| Tab {
                items: add_changes(&tab.items, &changes),
                ..Tab::clone(tab)
            })
        });
        self.side_refresh.update(|count| *count += 1);
    }

    fn connection_changed(self, info: ConnectionInfo) {
        let before = self.connections.peek();
        let was = before
            .iter()
            .find(|entry| entry.id == info.id)
            .map(|entry| entry.status.clone());
        let next = before
            .iter()
            .map(|entry| {
                if entry.id == info.id {
                    info.clone()
                } else {
                    entry.clone()
                }
            })
            .collect();
        self.connections.set(Arc::new(next));
        // A server that comes back may have had agents installed meanwhile, and one that was down when first asked
        // reported none at all.
        if info.status == ConnectionStatus::Connected
            && was != Some(ConnectionStatus::Connected)
            && self.providers.with(|all| all.contains_key(&info.id))
        {
            self.refresh_providers(&info.id);
        }
    }

    fn session_lost(self, lost: SessionLost) {
        self.flush_session(&lost.session_id);
        // Nothing more arrives for what was streaming; don't leave it animating, or let the next reply grow inside it.
        self.map_tabs(|tab| {
            (tab.session_id.as_ref() == Some(&lost.session_id)).then(|| Tab {
                running: false,
                ended: true,
                lost: Some(TabLost {
                    reason: lost.reason.clone(),
                    reattaching: lost.reattaching,
                    removed: lost.removed.filter(|removed| *removed),
                }),
                // Gone for good: the turn it was running will never report its end.
                items: if lost.reattaching {
                    tab.items.clone()
                } else {
                    settle_turn(&tab.items, now())
                },
                ..Tab::clone(tab)
            })
        });
    }

    fn session_restored(self, restored: SessionRestored) {
        self.flush_session(&restored.session_id);
        self.map_tabs(|tab| {
            if tab.session_id.as_ref() != Some(&restored.session_id) {
                return None;
            }
            // Prompts the server never got won't run, so they go back to the composer.
            let (mut next, dropped) = restore_tab(tab, &restored, now());
            if restored.missed_output == Some(true) {
                next.items = next.items.with_last(NoticeItem {
                    id: next_id(),
                    level: TimelineItemNoticeLevel::Warning,
                    message:
                        "Reconnected. Output from while the connection was down may be missing here."
                            .to_owned(),
                    ..NoticeItem::default()
                });
            }
            if !dropped.is_empty() {
                next.prefill = Some(joined_prefill(&dropped));
                next.items = next.items.with_last(unsent_notice(dropped.len()));
            }
            Some(next)
        });
    }

    /// An agent that has been idle, with its chat off screen, ends to free its memory. The tab lets go first and the
    /// service checks once more, so a prompt from either side finds the old agent or a new one, never one on its way
    /// out.
    fn agent_idle(self, idle: AgentIdle) {
        let session = idle.session_id;
        self.flush_session(&session);
        let tab = self.tab_of_session(&session).filter(|tab| {
            (!self.is_active(&tab.id) || idle.renew == Some(true))
                && can_sleep(tab, idle.unseen_since)
        });
        let Some(tab) = tab else {
            self.tell(self.klein.release_session(&session, false));
            return;
        };
        self.save_timeline(&tab);
        self.map_tabs(|entry| {
            (entry.session_id.as_ref() == Some(&session)).then(|| sleep_tab(entry, idle.messages))
        });
        self.ask(self.klein.release_session(&session, true))
            .then(move |ended| {
                let ended = ended.unwrap_or(false);
                let wake = ended && self.is_active(&tab.id);
                if let Some(chat) = tab.chat_id.as_ref().filter(|_| ended) {
                    self.forget_archived(chat);
                }
                // On other accounts now, and in front of the user: it starts again at once.
                if ended && !wake {
                    return;
                }
                // It was needed after all, and still runs: take it back up.
                match self.tab_now(&tab.id) {
                    None => self.tell(self.klein.close_session(&session)),
                    Some(kept) if kept.status == TabStatus::Cold && kept.chat_id.is_some() => {
                        self.restart(&kept.id);
                    }
                    Some(_) => {}
                }
            });
    }

    fn accounts_changed(self, update: AccountsUpdate) {
        if let Some(moved) = &update.moved {
            // Another account is preferred now: chats without one of their own go along.
            for tab in self.tabs_now().iter() {
                if tab
                    .session_id
                    .as_ref()
                    .is_some_and(|id| moved.session_ids.contains(id))
                {
                    self.update_tab(&tab.id, |tab| tab.account = Some(moved.account.clone()));
                }
            }
        }
        self.accounts_update(&update);
    }

    /// Changes from a phone have already taken effect in the service. Keeps the open tabs in step.
    fn chat_changed(self, change: ChatChange) {
        if self.fixture.get() {
            return;
        }
        let chat_id = change.chat_id;
        let own = |tab: &Tab| tab.chat_id.as_ref() == Some(&chat_id);
        let showing: Vec<Arc<Tab>> = self
            .tabs_now()
            .iter()
            .filter(|tab| own(tab))
            .cloned()
            .collect();
        if let Some(setup) = change.setup {
            self.map_tabs(|tab| {
                // One question at a time: the first that is answered covers them all.
                let asked = tab.items.iter().any(|item| {
                    let report = item
                        .notice()
                        .and_then(|item| Some(&item.setup.as_ref()?.report));
                    report.is_some_and(|report| {
                        report.computer == setup.computer && asks_about_secrets(report)
                    })
                });
                (own(tab) && !asked).then(|| Tab {
                    items: with_setup_notice(&tab.items, &setup),
                    ..Tab::clone(tab)
                })
            });
            return;
        }
        // Its session may be replaced below; nothing folds under the old id after that.
        for session in showing.iter().filter_map(|tab| tab.session_id.as_ref()) {
            self.flush_session(session);
        }
        if let Some(ChatChangeRelocation { result, label }) = change.relocation {
            let moved = NoticeItem {
                id: next_id(),
                level: TimelineItemNoticeLevel::Info,
                message: format!("Continuing on {label} in a worktree."),
                ..NoticeItem::default()
            };
            self.map_tabs(|tab| {
                own(tab).then(|| {
                    let items = if tab.items.is_empty() {
                        initial_timeline(&result)
                    } else {
                        tab.items.clone()
                    };
                    bind(tab, &result, Some(items.with_last(moved.clone())))
                })
            });
            for tab in &showing {
                if result.model_discovery_supported {
                    self.load_models(&tab.id, &result.session_id);
                }
                if let Some(run) = result
                    .setup
                    .as_ref()
                    .and_then(|setup| setup.run_id.as_ref())
                {
                    self.watch_setup(&tab.id, run);
                }
                self.release(&tab.id);
            }
            return;
        }
        if let Some(ChatChangeHandoff {
            previous_session_id,
            result,
        }) = change.handoff
        {
            self.map_tabs(|tab| {
                let provider = tab.provider.as_ref()?;
                if !own(tab) || tab.session_id.as_ref() != Some(&previous_session_id) {
                    return None;
                }
                let items = if tab.items.is_empty() {
                    tab.items.clone()
                } else {
                    tab.items
                        .with_last(handoff_notice(provider, &result.provider))
                };
                Some(bind(tab, &result, Some(items)))
            });
            for tab in &showing {
                if tab.session_id.as_ref() == Some(&previous_session_id)
                    && result.model_discovery_supported
                {
                    self.load_models(&tab.id, &result.session_id);
                }
            }
            return;
        }
        if let Some(archived) = change.archived {
            self.mark_archived(&chat_id, archived);
            if !archived {
                self.list_chat(&chat_id, true);
            // Archived on a phone while it was open here: go on to another chat.
            } else if let Some(front) = showing.iter().find(|tab| self.is_active(&tab.id)) {
                self.new_tab(Some(&front.project_id));
            }
            return;
        }
        let Some(pinned) = change.pinned else { return };
        for tab in &showing {
            if tab.is_pinned() != pinned
                && let Some(next) = pin_tab(&self.tabs_now(), &tab.id, pinned)
            {
                self.commit_tabs(next);
            }
        }
    }

    // ---- worktree setups ----

    fn settle_setup_run(self, run_id: &str, end: &RunEnd) {
        let tab_id = self.setup_runs.borrow_mut().remove(run_id);
        if let Some(tab_id) = tab_id {
            self.update_tab(&tab_id, |tab| {
                tab.items = settle_setup(&tab.items, run_id, end)
            });
        }
    }

    /// A new worktree chat's setup command: its notice settles once the command ends.
    pub(crate) fn watch_setup(self, tab_id: &str, run_id: &str) {
        self.setup_runs
            .borrow_mut()
            .insert(run_id.to_owned(), tab_id.to_owned());
        let end = {
            let mut ended = self.ended_runs.borrow_mut();
            let at = ended.iter().position(|(id, _)| id == run_id);
            at.map(|at| ended.remove(at).1)
        };
        if let Some(end) = end {
            self.settle_setup_run(run_id, &end);
        }
    }

    fn run_output(self, output: RunOutput) {
        let Some(exit_code) = output.exit_code else {
            return self.runs_heard(&output);
        };
        self.runs_heard(&output);
        self.check_running_projects();
        let end = RunEnd {
            exit_code,
            signal: output.signal.clone(),
            stopped: output.stopped,
            failed: output.failed,
        };
        let watched = self.setup_runs.borrow().contains_key(&output.run_id);
        if watched {
            return self.settle_setup_run(&output.run_id, &end);
        }
        let mut ended = self.ended_runs.borrow_mut();
        ended.push((output.run_id, end));
        if ended.len() > MAX_ENDED_RUNS {
            ended.remove(0);
        }
    }

    // ---- sites ----

    fn site_event(self, event: SitesEvent) {
        match event {
            SitesEvent::List(list) => {
                self.sites.set(Some(Arc::new(list.sites)));
                self.sites_unavailable.set(false);
            }
            SitesEvent::Question(asked) => {
                let question = asked.question;
                match self.tab_of_chat(&question.chat_id) {
                    Some(tab) => self.update_tab(&tab.id, |tab| {
                        tab.items = add_site_question(&tab.items, &question);
                    }),
                    // No tab shows this chat: nobody can answer, so the call ends now rather than in twenty minutes.
                    None => self.tell(self.klein.sites_answer(&question.id, None)),
                }
            }
            SitesEvent::Unknown(_) => {}
            SitesEvent::QuestionClosed(closed) => {
                for tab in self.tabs_now().iter() {
                    let asks = tab.items.iter().any(|item| {
                        item.permission()
                            .is_some_and(|item| item.request.id == closed.id)
                    });
                    if asks {
                        self.update_tab(&tab.id, |tab| {
                            tab.items = expire_site_question(&tab.items, &closed.id);
                        });
                    }
                }
            }
        }
    }
}

/// Prompts that never ran, back in the composer.
pub(crate) fn joined_prefill(prompts: &[QueuedPrompt]) -> Prefill {
    let texts: Vec<&str> = prompts.iter().map(|entry| entry.text.as_str()).collect();
    Prefill {
        text: texts.join("\n\n"),
        nonce: now(),
        ..Prefill::default()
    }
}

/// Folds events that waited for their tab.
pub(crate) fn fold_held(tab: Tab, held: &[EventEnvelope], active: bool) -> Tab {
    let batch: Vec<TabEvent> = held
        .iter()
        .map(|envelope| (&envelope.event, envelope.input.as_ref()))
        .collect();
    let next = klein_model::tab::apply_events_to_tab(&Arc::new(tab), &batch, active);
    Arc::unwrap_or_clone(next)
}

/// Changes one row of a timeline.
pub(crate) fn change_item(
    items: &Timeline,
    which: impl Fn(&TimelineItem) -> bool,
    change: impl Fn(&TimelineItem) -> Option<TimelineItem>,
) -> Timeline {
    items.map(|item| if which(item) { change(item) } else { None })
}
