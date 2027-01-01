//! Starting agents, and going from chat to chat.

use std::collections::HashSet;
use std::sync::Arc;

use klein_model::binding::{bind, latest_local_project, unsent_notice};
use klein_model::closed_tabs::take_chat;
use klein_model::held_prompts::{hand_back_held, is_unsent};
use klein_model::items::Timeline;
use klein_model::project_groups::group_of;
use klein_model::shared::ipc::{LOCAL_CONNECTION_ID, NO_PROJECT};
use klein_model::state::{
    AgentChoice, blank_draft, draft_tab, handoff_notice, initial_timeline, insert_tab,
    pick_provider, read_on_activation, replaceable_draft, selection_outside,
};
use klein_model::tab::{Tab, apply_to_tab};
use klein_model::time::now;
use klein_model::timeline::add_computer_prompt;
use klein_wire::*;

use crate::App;
use crate::ask::{Answer, Ask};
use crate::events::{fold_held, joined_prefill};

/// A chat passed on the way to another wakes only if it is still in front after this long.
const WAKE_DELAY_MS: f64 = 400.0;
/// What can wait until a new chat's first turn is on its way.
const DEFER_MS: f64 = 600.0;

#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct StartHow {
    pub defer_discovery: bool,
    /// The caller sends something of its own first, then releases what the chat held.
    pub keep_held: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Wake {
    Now,
    /// For selection the user is passing through, where waking every chat on the way would start an agent each.
    Later,
}

/// Starting again what a tab already has.
pub(crate) fn resume_request(tab: &Tab) -> Option<StartSessionRequest> {
    Some(StartSessionRequest {
        provider: tab.provider.clone()?,
        project_id: tab.project_id.clone(),
        connection_id: tab.connection_id.clone(),
        chat_id: tab.chat_id.clone(),
        ..StartSessionRequest::default()
    })
}

impl App {
    /// Starts a tab's agent. An error only comes back for a handoff, whose old session is still there; otherwise the tab
    /// says what went wrong, and the answer is `None`.
    pub(crate) fn start_session(
        self,
        tab_id: &str,
        request: StartSessionRequest,
        how: StartHow,
    ) -> Ask<Option<StartSessionResult>> {
        let tab_id = tab_id.to_owned();
        self.run_for(async move {
            let handoff = request.handoff.clone();
            // The ended bar goes as Resume is pressed, and a second press can't start another agent for the same chat.
            self.update_tab(&tab_id, |tab| {
                tab.status = TabStatus::Starting;
                if handoff.is_none() {
                    tab.error = None;
                    tab.lost = None;
                    tab.expired = None;
                    tab.ended = false;
                    tab.provider = Some(request.provider.clone());
                }
            });
            match self.started(&tab_id, &request, how).await {
                Ok(result) => Ok(result),
                Err(_) if self.tab_now(&tab_id).is_none() => Ok(None),
                Err(error) if handoff.is_some() => {
                    // It failed before replacing the old session. The composer keeps the draft and shows the failure, so
                    // the user can retry or cancel.
                    self.update_tab(&tab_id, |tab| tab.status = TabStatus::Live);
                    Err(error)
                }
                Err(error) => {
                    // A draft goes back to its picker with the failure shown; a stored chat keeps its tab and offers a
                    // retry, with what it held back in its composer.
                    let elsewhere = !self.is_active(&tab_id);
                    self.amend_tab(&tab_id, |tab| {
                        let status = if tab.chat_id.is_none() {
                            TabStatus::Draft
                        } else {
                            TabStatus::Error
                        };
                        let failed = Tab {
                            status,
                            error: Some(error),
                            // Sent and left: the list says it didn't go out.
                            unread: tab.unread || (elsewhere && tab.queue.iter().any(is_unsent)),
                            ..tab.clone()
                        };
                        hand_back_held(&failed, now())
                    });
                    Ok(None)
                }
            }
        })
    }

    /// Reads a stored chat's history into its tab, unless something is there by now.
    async fn read_history(self, tab_id: &str, chat: &str) -> Answer<Option<Timeline>> {
        let Some(stored) = self.ask(self.klein.chat_history(chat)).await? else {
            return Ok(None);
        };
        let items = initial_timeline(&StartSessionResult {
            transcript: stored.transcript,
            timeline: stored.timeline,
            timeline_rows: stored.timeline_rows,
            timeline_saves: stored.timeline_saves,
            timeline_offset: stored.timeline_offset,
            ..StartSessionResult::default()
        });
        self.update_tab(tab_id, |tab| {
            if tab.items.is_empty() && tab.status != TabStatus::Live {
                tab.items = items.clone();
            }
        });
        Ok(Some(items))
    }

    async fn started(
        self,
        tab_id: &str,
        request: &StartSessionRequest,
        how: StartHow,
    ) -> Answer<Option<StartSessionResult>> {
        // A stored chat shows its history while its agent starts, and keeps it readable if the agent can't. A remote
        // start can return a newer history.
        let empty = self.tab_now(tab_id).is_some_and(|tab| tab.items.is_empty());
        let chat = request
            .chat_id
            .clone()
            .filter(|_| request.handoff.is_none() && empty);
        let reading = chat.clone().map(|chat| {
            let tab_id = tab_id.to_owned();
            self.run_for(async move { self.read_history(&tab_id, &chat).await })
        });
        let timeline = if chat.is_some() {
            StartSessionRequestTimeline::Read
        } else {
            StartSessionRequestTimeline::Rows
        };
        let mut result = self
            .ask(self.klein.start_session(&StartSessionRequest {
                timeline: Some(timeline),
                ..request.clone()
            }))
            .await?;
        let mut history = None;
        let mut reading = reading;
        if result.timeline_read.take() == Some(true) {
            // Without it the chat would show, and then save, only its text.
            if let Some(reading) = reading.take() {
                history = reading.await.ok().flatten();
            }
            if history.is_none() {
                history = self.read_history(tab_id, &result.chat_id).await?;
            }
        } else if let Some(reading) = reading.take() {
            history = reading.now().and_then(Result::ok).flatten();
        }
        // A newly updated window can still be connected to an older workspace process that treats this request as a
        // normal resume.
        if let Some(handoff) = &request.handoff
            && (result.provider != request.provider || result.session_id == handoff.session_id)
        {
            return Err("This version of Klein's background service can't switch agents. Restart Klein and try again.".to_owned());
        }
        let Some(tab) = self.tab_now(tab_id) else {
            // The tab closed while its session started: nothing will ever own it.
            self.claim_buffered(&result.session_id);
            self.tell(self.klein.close_session(&result.session_id));
            self.refresh_chats();
            return Ok(None);
        };
        self.bind_session(&tab, request, &result, history.as_ref());
        if let Some(run) = result
            .setup
            .as_ref()
            .and_then(|setup| setup.run_id.as_ref())
        {
            self.watch_setup(tab_id, run);
        }
        if result.model_discovery_supported {
            if how.defer_discovery {
                self.load_models_soon(tab_id, &result.session_id);
            } else {
                self.load_models(tab_id, &result.session_id);
            }
        }
        let held = self.claim_buffered(&result.session_id);
        if !held.is_empty() {
            let active = self.is_active(tab_id);
            self.amend_tab(tab_id, |tab| fold_held(tab.clone(), &held, active));
        }
        let pinned = self.tab_now(tab_id).is_some_and(|tab| tab.is_pinned());
        if request.chat_id.is_none() && pinned {
            self.pin_started(&result.chat_id);
        } else if how.defer_discovery {
            self.after(DEFER_MS, App::refresh_chats);
        } else {
            self.refresh_chats();
        }
        if !how.keep_held {
            self.release(tab_id);
        }
        Ok(Some(result))
    }

    pub(crate) fn load_models_soon(self, tab_id: &str, session: &str) {
        let (tab_id, session) = (tab_id.to_owned(), session.to_owned());
        self.after(DEFER_MS, move |app| {
            let still = app
                .tab_now(&tab_id)
                .is_some_and(|tab| tab.session_id.as_ref() == Some(&session));
            if still {
                app.load_models(&tab_id, &session);
            }
        });
    }

    /// A chat pinned before it had begun.
    pub(crate) fn pin_started(self, chat: &str) {
        self.ask(self.klein.pin_chat(chat, true)).then(move |done| {
            if done.is_ok() {
                self.refresh_chats();
            }
        });
    }

    fn bind_session(
        self,
        tab: &Tab,
        request: &StartSessionRequest,
        result: &StartSessionResult,
        history: Option<&Timeline>,
    ) {
        // Prompts queued for a session that has since gone never ran; a resumed one starts with none, so say so and hand
        // their text back.
        let unsent: Vec<QueuedPrompt> = tab
            .queue
            .iter()
            .filter(|entry| !is_unsent(entry))
            .cloned()
            .collect();
        // Klein Computer cards still waiting for this chat go back into its rebuilt timeline.
        let waiting: Vec<ComputerPrompt> = self
            .computer_prompts
            .borrow()
            .iter()
            .filter(|prompt| klein_model::timeline::computer_prompt_chat(prompt) == result.chat_id)
            .cloned()
            .collect();
        let active = self.is_active(&tab.id);
        let switched = request.handoff.is_some();
        self.amend_tab(&tab.id, |tab| {
            // Nothing was said while it slept, so what the tab shows and has set still holds.
            let rested = tab
                .asleep
                .as_ref()
                .is_some_and(|asleep| asleep.messages == result.transcript.len() as f64);
            let same = result.local && history.is_some_and(|history| tab.items.same(history));
            let shown = if switched || rested || same {
                Some(tab.items.clone())
            } else {
                // The result left the timeline to the history read above.
                history.filter(|_| result.timeline.is_none()).cloned()
            };
            let mut fresh = bind(tab, result, shown);
            if rested {
                fresh.models = tab.models.clone();
                fresh.effort = tab.effort.clone();
                fresh.fast_mode = tab.fast_mode;
                fresh.usage = tab.usage.clone();
                fresh.limits = tab.limits.clone();
            }
            if let (true, Some(from), Some(handoff)) = (switched, &tab.provider, &tab.handoff) {
                fresh.effort = handoff.effort.clone().filter(|_| result.effort_supported);
                fresh.fast_mode = handoff.fast_mode;
                fresh.model = fresh.model.or_else(|| handoff.model.clone());
                if !result.transcript.is_empty() {
                    fresh.items = fresh
                        .items
                        .with_last(handoff_notice(from, &result.provider));
                }
            }
            for event in result.pending_approvals.iter().flatten() {
                fresh = Arc::unwrap_or_clone(apply_to_tab(&Arc::new(fresh), event, active, None));
            }
            for prompt in &waiting {
                fresh.items = add_computer_prompt(&fresh.items, prompt);
            }
            if !unsent.is_empty() {
                fresh.prefill = Some(joined_prefill(&unsent));
                fresh.items = fresh.items.with_last(unsent_notice(unsent.len()));
            }
            fresh
        });
    }

    // ---- going to a chat ----

    /// No tab may be selected while its group is shut, whichever path selected it.
    pub(crate) fn expand_group(self, project: &str) {
        let group = group_of(project);
        let shut = self.collapsed.peek();
        if shut.contains(&group) {
            let mut next = HashSet::clone(&shut);
            next.remove(&group);
            self.collapsed.set(Arc::new(next));
        }
    }

    /// Selects a tab that is already in the list, and opens whatever it is folded into.
    pub(crate) fn select(self, tab_id: &str) {
        let Some(tab) = self.tab_now(tab_id) else {
            return;
        };
        if let Some(session) = &tab.session_id {
            self.flush_session(session);
        }
        self.active_tab_id.set(Some(tab_id.to_owned()));
        self.publish_active();
        self.expand_group(&tab.project_id);
        if let Some(starter) = &tab.started_by {
            let open = self.open_threads.peek();
            if !open.contains(starter) {
                let mut next = HashSet::clone(&open);
                next.insert(starter.clone());
                self.open_threads.set(Arc::new(next));
            }
        }
        self.mount(tab_id, true);
    }

    /// Opens a chat or page, and wakes its agent if it is cold.
    pub fn activate(self, tab_id: &str) {
        self.go_to(tab_id, Wake::Now);
    }

    pub(crate) fn go_to(self, tab_id: &str, wake: Wake) {
        // A notification can name a tab that has closed since.
        let Some(tab) = self.tab_now(tab_id) else {
            return;
        };
        let previous = self.active_id();
        self.select(tab_id);
        if let Some(read) = self
            .tab_now(tab_id)
            .and_then(|tab| read_on_activation(&tab, previous.as_deref()))
        {
            self.update_tab(tab_id, |tab| *tab = read);
        }
        self.cancel("wake");
        if tab.status != TabStatus::Cold {
            return;
        }
        let id = tab_id.to_owned();
        let resume = move |app: App| {
            let current = app.tab_now(&id).filter(|tab| tab.status == TabStatus::Cold);
            if app.is_active(&id)
                && let Some(request) = current
                    .filter(|tab| tab.chat_id.is_some())
                    .and_then(|tab| resume_request(&tab))
            {
                app.start_session(&id, request, StartHow::default());
            }
        };
        match wake {
            Wake::Now => resume(self),
            Wake::Later => self.later("wake", WAKE_DELAY_MS, resume),
        }
    }

    /// Folding the group of the tab in front would leave a chat with no row, so selection moves to the nearest tab in an
    /// open group first, unless there is nowhere else to go.
    pub fn toggle_collapse(self, group: &str) {
        let mut next = HashSet::clone(&self.collapsed.peek());
        let collapsing = !next.remove(group);
        if collapsing {
            next.insert(group.to_owned());
        }
        self.collapsed.set(Arc::new(next.clone()));
        // Folding a whole section leaves the conversation on screen.
        if !collapsing || group == NO_PROJECT {
            return;
        }
        let Some(active) = self.active_now() else {
            return;
        };
        if group_of(&active.project_id) != group {
            return;
        }
        let listed = klein_model::binding::without_archived(&self.tabs_now(), &self.chats.peek());
        if let Some(outside) = selection_outside(&listed, group, &next) {
            self.go_to(&outside.id, Wake::Later);
        }
    }

    pub fn toggle_subthreads(self, chat: &str) {
        let mut next = HashSet::clone(&self.open_threads.peek());
        if !next.remove(chat) {
            next.insert(chat.to_owned());
        }
        self.open_threads.set(Arc::new(next));
    }

    /// Starts a chat's agent again: after it ended, or failed to start.
    pub fn restart(self, tab_id: &str) {
        let tab = self
            .tab_now(tab_id)
            .filter(|tab| tab.status != TabStatus::Starting);
        if let Some(request) = tab.and_then(|tab| resume_request(&tab)) {
            self.start_session(tab_id, request, StartHow::default());
        }
    }

    // ---- new chats ----

    /// A new chat in this project, or in none.
    pub fn new_tab(self, project: Option<&str>) {
        self.new_tab_with(project, None, None, None);
    }

    pub(crate) fn new_tab_with(
        self,
        project: Option<&str>,
        provider: Option<&ProviderId>,
        prefill: Option<&str>,
        pet_studio: Option<&str>,
    ) {
        let source = self.active_now();
        let projects = self.projects.peek();
        let mut project = project.unwrap_or(NO_PROJECT).to_owned();
        // A chat runs on the machine its folder is on.
        let known = projects.iter().find(|entry| entry.id == project);
        let mut connection = match known {
            Some(known) => known.connection_id.clone(),
            None if project != NO_PROJECT => source.as_ref().map(|tab| tab.connection_id.clone()),
            None => None,
        }
        .unwrap_or_else(|| LOCAL_CONNECTION_ID.to_owned());
        // That server was removed: a draft there could never start, so it opens on this computer instead, the way
        // removing it moved drafts.
        let gone = !self
            .connections
            .peek()
            .iter()
            .any(|entry| entry.id == connection);
        if connection != LOCAL_CONNECTION_ID && gone {
            LOCAL_CONNECTION_ID.clone_into(&mut connection);
            project = latest_local_project(&projects)
                .map_or_else(|| NO_PROJECT.to_owned(), |project| project.id.clone());
        }
        self.ensure_providers(&connection);
        let effort = self.settings.peek().default_effort.clone();
        let prefill = prefill.filter(|text| !text.is_empty()).map(|text| Prefill {
            text: text.to_owned(),
            nonce: now(),
            ..Prefill::default()
        });
        let pet_studio = pet_studio.map(str::to_owned);
        // One blank new-chat page per project is enough: go back to it.
        let tabs = self.tabs_now();
        if let Some(blank) = blank_draft(&tabs, &project, &connection) {
            self.update_tab(&blank.id, |tab| {
                if let Some(provider) =
                    provider.filter(|provider| tab.provider.as_ref() != Some(provider))
                {
                    tab.provider = Some(provider.clone());
                    tab.model = None;
                    tab.effort = effort;
                    tab.fast_mode = None;
                }
                if prefill.is_some() {
                    tab.prefill = prefill;
                }
                // A blank page is reused for whatever comes next: it hatches this pet, or none.
                tab.pet_studio = pet_studio;
            });
            self.select(&blank.id);
            return;
        }
        let mut tab = Tab {
            effort,
            prefill,
            pet_studio,
            ..draft_tab(&project, &connection)
        };
        if let Some(provider) = provider {
            tab.provider = Some(provider.clone());
        }
        self.insert_and_select(tab, source.as_ref().map(|tab| tab.id.as_str()));
    }

    pub(crate) fn insert_and_select(self, tab: Tab, after: Option<&str>) {
        let id = tab.id.clone();
        let next = insert_tab(
            &self.tabs_now(),
            Arc::new(tab),
            after,
            &self.pinned_projects(),
        );
        self.commit_tabs(next);
        self.select(&id);
    }

    // ---- the agent and account of a chat ----

    /// The running agent switches model; a refusal puts the old one back and says why.
    pub(crate) fn set_live_model(self, tab: &Tab, model: &str) {
        let Some(session) = tab.session_id.clone() else {
            return;
        };
        let before = (tab.model.clone(), tab.effort.clone(), tab.fast_mode);
        let (tab_id, model) = (tab.id.clone(), model.to_owned());
        self.update_tab(&tab_id, |tab| {
            tab.model = Some(model.clone());
            (tab.effort, tab.fast_mode) = klein_model::model_list::fit_model_settings(
                tab.effort.as_ref(),
                tab.fast_mode,
                tab.models.as_deref(),
                Some(&model),
            );
        });
        self.ask(self.klein.set_model(&session, &model))
            .then(move |done| {
                let Err(error) = done else { return };
                self.update_tab(&tab_id, |tab| {
                    // A newer selection supersedes this failure.
                    if tab.session_id.as_ref() == Some(&session)
                        && tab.model.as_ref() == Some(&model)
                    {
                        (tab.model, tab.effort, tab.fast_mode) = before;
                        tab.items = tab.items.with_last(crate::words::warning(&error));
                    }
                });
            });
    }

    /// From its next message on, this chat runs on another of the provider's accounts.
    pub fn change_account(self, tab_id: &str, account: &str) {
        let Some(tab) = self.tab_now(tab_id) else {
            return;
        };
        let Some(session) = tab.session_id.clone() else {
            return;
        };
        if tab.account.as_deref() == Some(account) {
            return;
        }
        let (tab_id, account) = (tab_id.to_owned(), account.to_owned());
        self.update_tab(&tab_id, |tab| tab.account = Some(account.clone()));
        self.ask(self.klein.set_account(&session, &account))
            .then(move |done| {
                let Err(error) = done else { return };
                self.update_tab(&tab_id, |current| {
                    if current.session_id.as_ref() == Some(&session)
                        && current.account.as_ref() == Some(&account)
                    {
                        current.account = tab.account.clone();
                        current.items = current.items.with_last(crate::words::warning(&error));
                    }
                });
            });
    }

    /// Another agent for a chat's next message.
    pub fn choose_provider(
        self,
        tab_id: &str,
        provider: &ProviderId,
        choice: Option<&AgentChoice>,
    ) {
        let Some(tab) = self.tab_now(tab_id) else {
            return;
        };
        self.update_tab(tab_id, |tab| {
            if let Some(next) = pick_provider(tab, provider, choice) {
                *tab = next;
            }
        });
        // Back to the chat's own agent, on another of its models.
        let Some(choice) = choice
            .filter(|_| tab.status == TabStatus::Live && tab.provider.as_ref() == Some(provider))
        else {
            return;
        };
        if tab.model.as_ref() != Some(&choice.model) {
            self.set_live_model(&tab, &choice.model);
        }
        if choice.effort.is_some() {
            self.update_tab(tab_id, |tab| tab.effort = choice.effort.clone());
        }
    }

    // ---- stored chats ----

    /// Opens a stored chat: its tab if there is one, otherwise a new one. Opened from an untouched new-chat page, the
    /// chat takes that page's place.
    pub fn open_chat(self, chat: &ChatSummary) {
        self.open_chat_at(chat, None);
    }

    /// As `open_chat`, at a search match.
    pub fn open_chat_at(self, chat: &ChatSummary, found: Option<FoundMessage>) {
        let source = self.active_now();
        let replace = source
            .filter(|tab| replaceable_draft(tab))
            .map(|tab| tab.id.clone());
        let mut list = Vec::clone(&self.tabs_now());
        list.retain(|tab| Some(&tab.id) != replace.as_ref());
        if let Some(existing) = list
            .iter()
            .find(|tab| tab.chat_id.as_ref() == Some(&chat.id))
            .cloned()
        {
            if replace.is_some() {
                self.commit_tabs(list);
            }
            if found.is_some() {
                self.update_tab(&existing.id, |tab| tab.found = found);
            }
            self.activate(&existing.id);
            return;
        }
        // Closed lately: it comes back with its draft and where it was being read.
        let mut closed = None;
        self.commit_closed(|stack| closed = take_chat(stack, &chat.id));
        let tab = Tab {
            chat_id: Some(chat.id.clone()),
            execution: chat.execution.as_ref().map(|execution| TabExecution {
                id: execution.id.clone(),
                cwd: execution.cwd.clone(),
            }),
            provider: Some(chat.provider.clone()),
            title: chat.title.clone(),
            status: TabStatus::Cold,
            pinned: (chat.pinned == Some(true)).then_some(true),
            started_by: chat.started_by.clone(),
            reopened: closed.and_then(|(entry, _)| entry.view),
            found,
            ..draft_tab(&chat.project_id, &chat.connection_id)
        };
        let id = tab.id.clone();
        let request = resume_request(&tab);
        let after = self.active_id().filter(|_| replace.is_none());
        let next = insert_tab(
            &list,
            Arc::new(tab),
            after.as_deref(),
            &self.pinned_projects(),
        );
        self.commit_tabs(next);
        self.select(&id);
        if let Some(request) = request {
            self.start_session(&id, request, StartHow::default());
        }
    }

    /// A chat named in a message, or a card: it opens if Klein still has it. One started a moment ago may have its tab
    /// before it is in the list.
    pub fn open_chat_id(self, chat_id: &str) {
        let tabs = self.tabs_now();
        if let Some(tab) = tabs.iter().find(|tab| tab.chat_id.as_deref() == Some(chat_id)) {
            self.activate(&tab.id);
            return;
        }
        let chats = self.chats.peek();
        if let Some(chat) = chats.iter().find(|chat| chat.id == chat_id) {
            self.open_chat(chat);
        }
    }
}
