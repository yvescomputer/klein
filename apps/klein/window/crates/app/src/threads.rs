//! What an agent's thread tools ask of the window: a new chat started beside the chat that asked, or a message sent to
//! another chat, the way the user would. Neither takes the user's focus; the tab is marked unread instead.

use std::sync::Arc;

use klein_model::shared::ipc::{LOCAL_CONNECTION_ID, NO_PROJECT};
use klein_model::state::{apply_thread_card, draft_tab, insert_started_chat, insert_tab};
use klein_model::tab::Tab;
use klein_wire::*;

use crate::App;
use crate::ask::Answer;
use crate::sending::SendHow;
use crate::sessions::{StartHow, resume_request};

/// An agent that takes longer to start than this isn't waited for.
const START_WAIT_MS: f64 = 90_000.0;
const START_LOOK_MS: f64 = 100.0;

fn prompt(text: &str, shown: &str, origin: &MessageOrigin) -> PromptInput {
    PromptInput {
        text: text.to_owned(),
        shown: Some(shown.to_owned()),
        from: Some(origin.clone()),
        ..PromptInput::default()
    }
}

impl App {
    /// A thread that reports back moved on: its card in the chat that started it follows.
    pub(crate) fn thread_report(self, report: ThreadReport) {
        if let Some(tab) = self.tab_of_chat(&report.parent_chat_id) {
            self.update_tab(&tab.id, |tab| {
                tab.items = apply_thread_card(&tab.items, &report)
            });
        }
    }

    pub(crate) fn thread_request(self, asked: OnThreadRequestEvent) {
        self.run(async move {
            let reply = match &asked.request {
                ThreadRequest::Start(request) => self.start_thread(request).await,
                ThreadRequest::Send(request) => self.send_to_thread(request).await,
                #[allow(unreachable_patterns)]
                _ => Err("This version of Klein can't do that.".to_owned()),
            };
            let reply = match reply {
                Ok(reply) => ThreadReply::ChatId(reply),
                Err(error) => ThreadReply::Error(ThreadReplyError { error }),
            };
            self.tell(self.klein.thread_reply(&asked.id, &reply));
        });
    }

    async fn start_thread(self, request: &ThreadRequestStart) -> Answer<ThreadReplyChatId> {
        let projects = self.projects.peek();
        let project = projects.iter().find(|entry| entry.id == request.project_id);
        if project.is_none() && request.project_id != NO_PROJECT {
            return Err("That project is no longer in Klein.".to_owned());
        }
        let connection = project
            .and_then(|project| project.connection_id.clone())
            .unwrap_or_else(|| LOCAL_CONNECTION_ID.to_owned());
        self.ensure_providers(&connection);
        let asker = Some(request.started_by.clone());
        let draft = Arc::new(Tab {
            provider: Some(request.provider.clone()),
            draft_mode: Some(request.mode.clone()),
            isolate: Some(request.worktree),
            execution_hint: request.execution.clone(),
            // A subthread opens under the chat that asked; a thread of its own is a top-level chat.
            spawned_from: asker.clone().filter(|_| request.independent),
            started_by: asker.filter(|_| !request.independent),
            // The agent's pick, else what the user's new chats get.
            model: request.model.clone(),
            effort: request
                .effort
                .clone()
                .or_else(|| self.settings.peek().default_effort.clone()),
            unread: true,
            ..draft_tab(&request.project_id, &connection)
        });
        let id = draft.id.clone();
        let (tabs, pinned) = (self.tabs_now(), self.pinned_projects());
        // A subthread goes under the chat that started it, after the threads it started before.
        self.commit_tabs(if request.independent {
            insert_tab(&tabs, draft, None, &pinned)
        } else {
            insert_started_chat(&tabs, draft, &pinned)
        });
        let input = prompt(&request.text, &request.shown, &request.origin);
        let sent = self.send_from_draft(&id, input).await.unwrap_or(false);
        let started = self.tab_now(&id);
        if let Some(chat_id) = started
            .as_ref()
            .and_then(|tab| tab.chat_id.clone())
            .filter(|_| sent)
        {
            return Ok(ThreadReplyChatId {
                chat_id,
                ..ThreadReplyChatId::default()
            });
        }
        // A draft nobody typed in, left with an error: the agent hears why, and it goes.
        if started.as_ref().is_some_and(|tab| tab.chat_id.is_none()) {
            self.commit_tabs(
                self.tabs_now()
                    .iter()
                    .filter(|tab| tab.id != id)
                    .cloned()
                    .collect(),
            );
        }
        Err(started
            .and_then(|tab| tab.error.clone())
            .unwrap_or_else(|| "The new thread's agent didn't start.".to_owned()))
    }

    async fn send_to_thread(self, request: &ThreadRequestSend) -> Answer<ThreadReplyChatId> {
        let beside = self.tab_of_chat(&request.from).map(|tab| tab.id.clone());
        let tab_id = match self.tab_of_chat(&request.chat_id) {
            Some(tab) => tab.id.clone(),
            None => {
                self.open_thread(&request.chat_id, beside.as_deref())
                    .await?
            }
        };
        // Another start of it is under way (the user woke it a moment ago): its outcome decides.
        let mut waited = 0.0;
        while self
            .tab_now(&tab_id)
            .is_some_and(|tab| tab.status == TabStatus::Starting)
        {
            if waited > START_WAIT_MS {
                return Err("That thread's agent is taking too long to start.".to_owned());
            }
            _ = self.sleep(START_LOOK_MS).await;
            waited += START_LOOK_MS;
        }
        let Some(current) = self.tab_now(&tab_id) else {
            return Err("That thread was closed.".to_owned());
        };
        let Some(resume) = resume_request(&current) else {
            return Err("That thread has no agent to send to.".to_owned());
        };
        if current.session_id.is_none() || current.status != TabStatus::Live || current.ended {
            let started = self
                .start_session(&tab_id, resume, StartHow::default())
                .await;
            if !matches!(started, Ok(Some(_))) {
                let error = self.tab_now(&tab_id).and_then(|tab| tab.error.clone());
                return Err(error.unwrap_or_else(|| "That thread's agent didn't start.".to_owned()));
            }
        }
        let steer = request.steer == Some(true);
        let how = SendHow { steer, join: false };
        let input = prompt(&request.text, &request.shown, &request.origin);
        let outcome = self.send_prompt(&tab_id, input, None, how, steer).await?;
        if !self.is_active(&tab_id) {
            self.update_tab(&tab_id, |tab| tab.unread = true);
        }
        Ok(ThreadReplyChatId {
            chat_id: request.chat_id.clone(),
            steered: outcome.steered,
            steer_error: outcome.error,
        })
    }

    /// A chat that isn't open opens beside the one that asked, as a chat from history would.
    async fn open_thread(self, chat_id: &str, beside: Option<&str>) -> Answer<String> {
        let chat = match self.chat_now(chat_id) {
            Some(chat) => chat,
            None => {
                let all = self.ask(self.klein.list_chats()).await?;
                let found = all.into_iter().find(|chat| chat.id == chat_id);
                found.ok_or_else(|| "That thread is gone.".to_owned())?
            }
        };
        let tab = Tab {
            chat_id: Some(chat.id.clone()),
            provider: Some(chat.provider.clone()),
            title: chat.title.clone(),
            status: TabStatus::Cold,
            pinned: chat.pinned.filter(|pinned| *pinned),
            ..draft_tab(&chat.project_id, &chat.connection_id)
        };
        let id = tab.id.clone();
        self.commit_tabs(insert_tab(
            &self.tabs_now(),
            Arc::new(tab),
            beside,
            &self.pinned_projects(),
        ));
        self.ensure_providers(&chat.connection_id);
        Ok(id)
    }
}
