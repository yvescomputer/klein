//! Folders: opening, picking and removing them, their order in the list, and the setup their worktrees run.

use std::collections::HashSet;
use std::sync::Arc;

use klein_model::attention::awaiting_approval;
use klein_model::chat_sort::{move_project, project_order};
use klein_model::closed_tabs::take_chat;
use klein_model::items::Timeline;
use klein_model::shared::ipc::{LOCAL_CONNECTION_ID, NO_PROJECT};
use klein_model::shared::put_away::chats_of_project;
use klein_model::state::{
    OpenedFolder, Tabs, cold_tab, insert_tab, is_busy, is_held, new_tab_id, open_folder_chats,
    place_hosted_chat, sort_chats, sort_projects,
};
use klein_model::tab::Tab;
use klein_model::time::now;
use klein_model::timeline::{SetupStarted, answered_secrets, started_setup};
use klein_wire::*;

use crate::App;
use crate::app::{Confirm, LaunchTone, SettingsNotice};
use crate::ask::{Answer, Ask};
use crate::closing::CloseRecord;
use crate::sessions::{StartHow, resume_request};
use crate::words::{sentences, warning};

/// What becomes of a tab whose chat moves to a project: it starts afresh there, with its conversation.
fn moved_tab(tab: &Tab, project: &str, promoted: bool, at: f64) -> Tab {
    Tab {
        scratch_dir: None,
        session_id: None,
        lost: None,
        expired: None,
        error: None,
        handoff: None,
        asleep: None,
        worktree: None,
        usage: None,
        limits: None,
        model_discovery_error: None,
        completed_turn_id: None,
        started_by: tab.started_by.clone().filter(|_| !promoted),
        project_id: project.to_owned(),
        connection_id: LOCAL_CONNECTION_ID.to_owned(),
        local: true,
        status: TabStatus::Cold,
        running: false,
        ended: false,
        opened_at: Some(at),
        models: Some(Vec::new()),
        queue: Vec::new(),
        ..tab.clone()
    }
}

impl App {
    /// Puts a project among the others, as it is now.
    pub(crate) fn put_project(self, project: Project) {
        let id = project.id.clone();
        let mut all = vec![project];
        all.extend(
            self.projects
                .peek()
                .iter()
                .filter(|entry| entry.id != id)
                .cloned(),
        );
        self.projects.set(Arc::new(sort_projects(&all)));
    }

    fn change_project(self, id: &str, change: impl FnOnce(&mut Project)) {
        let mut all = Vec::clone(&self.projects.peek());
        if let Some(project) = all.iter_mut().find(|project| project.id == id) {
            change(project);
            self.projects.set(Arc::new(all));
        }
    }

    // ---- where a chat runs ----

    /// The folder a new chat starts in: of the page in front, or of the draft the pick was made for.
    pub fn pick_project(self, project_id: &str, tab_id: Option<&str>) {
        let Some(id) = tab_id.map(str::to_owned).or_else(|| self.active_id()) else {
            return;
        };
        let tabs = self.tabs_now();
        let Some(target) = tabs
            .iter()
            .find(|tab| tab.id == id && tab.status == TabStatus::Draft)
        else {
            return;
        };
        let rest: Tabs = tabs.iter().filter(|tab| tab.id != id).cloned().collect();
        let projects = self.projects.peek();
        let own = projects.iter().find(|project| project.id == project_id);
        let connection_id = own
            .and_then(|project| project.connection_id.clone())
            .unwrap_or_else(|| LOCAL_CONNECTION_ID.to_owned());
        let next = Tab {
            error: None,
            execution_hint: None,
            project_id: project_id.to_owned(),
            local: connection_id == LOCAL_CONNECTION_ID,
            connection_id,
            ..Tab::clone(target)
        };
        // Put in again, so the tab is next to its new project's group.
        self.commit_tabs(insert_tab(
            &rest,
            Arc::new(next),
            None,
            &self.pinned_projects(),
        ));
        self.expand_group(project_id);
    }

    /// Moves a chat without a project into a folder on this computer. A draft simply picks it; a chat ends its old
    /// session and goes on in the folder with its conversation.
    pub fn move_to_project(self, tab_id: Option<&str>, chat_id: Option<&str>, project_id: &str) {
        let projects = self.projects.peek();
        let local =
            |project: &&Project| project.id == project_id && project.connection_id.is_none();
        if !projects.iter().any(|project| local(&project)) {
            return;
        }
        let Some(chat_id) = chat_id.map(str::to_owned) else {
            let tab = tab_id.and_then(|id| self.tab_now(id));
            if let Some(tab) =
                tab.filter(|tab| tab.project_id == NO_PROJECT && tab.status == TabStatus::Draft)
            {
                self.pick_project(project_id, Some(&tab.id));
            }
            return;
        };
        if self.moving_chats.borrow().contains(&chat_id) {
            return;
        }
        let tabs = self.tabs_now();
        let own = |tab: &&Arc<Tab>| {
            tab.project_id == NO_PROJECT
                && (tab.chat_id.as_ref() == Some(&chat_id)
                    || tab.started_by.as_ref() == Some(&chat_id))
        };
        let related: Tabs = tabs.iter().filter(own).cloned().collect();
        if let Some(busy) = related
            .iter()
            .find(|tab| tab.running || tab.status == TabStatus::Starting)
        {
            self.report_launch(if busy.chat_id.as_ref() == Some(&chat_id) {
                "Wait for this chat to finish its work before moving it to a project."
            } else {
                "Wait for this chat's subthreads to finish their work before moving it to a project."
            });
            return;
        }
        let was_live = self.active_now().is_some_and(|tab| {
            tab.chat_id.is_some()
                && tab.status == TabStatus::Live
                && related.iter().any(|own| own.id == tab.id)
        });
        self.moving_chats.borrow_mut().insert(chat_id.clone());
        let project = project_id.to_owned();
        self.run(async move {
            for tab in &related {
                self.save_timeline(tab);
            }
            drop(self.saves_done().await);
            match self
                .ask(self.klein.move_chat_to_project(&chat_id, &project))
                .await
            {
                Ok(moved) => self.chat_moved(&chat_id, &project, was_live, &moved),
                Err(error) => self.report_launch(error),
            }
            self.moving_chats.borrow_mut().remove(&chat_id);
        });
    }

    fn chat_moved(self, chat_id: &str, project: &str, was_live: bool, moved: &MoveChatResult) {
        if moved.moved_chat_ids.is_empty() {
            return;
        }
        let mut chats = Vec::clone(&self.chats.peek());
        for chat in chats
            .iter_mut()
            .filter(|chat| moved.moved_chat_ids.contains(&chat.id))
        {
            chat.branch = None;
            chat.worktree = None;
            project.clone_into(&mut chat.project_id);
            if moved.promoted && chat.id == chat_id && chat.started_by.is_some() {
                chat.spawned_from = chat.started_by.take();
            }
        }
        let chats = sort_chats(&chats);
        self.chats.set(Arc::new(chats.clone()));
        let (pinned, at, active) = (self.pinned_projects(), now(), self.active_id());
        let mut tabs = Vec::clone(&self.tabs_now());
        let mut closed = Vec::clone(&self.closed.peek());
        let mut wake = None;
        let mut taken = false;
        for id in &moved.moved_chat_ids {
            if let Some(at_index) = tabs.iter().position(|tab| tab.chat_id.as_ref() == Some(id)) {
                let existing = tabs.remove(at_index);
                let next = Arc::new(moved_tab(
                    &existing,
                    project,
                    moved.promoted && id == chat_id,
                    at,
                ));
                if was_live && Some(&next.id) == active.as_ref() {
                    wake = Some(next.clone());
                }
                tabs = insert_tab(&tabs, next, None, &pinned);
                continue;
            }
            let Some(chat) = chats
                .iter()
                .find(|chat| chat.id == *id && chat.archived != Some(true))
            else {
                continue;
            };
            let found = take_chat(&mut closed, id);
            taken |= found.is_some();
            let view = found.and_then(|(entry, _)| entry.view);
            let mut cold = cold_tab(
                &PersistedTab {
                    id: new_tab_id(),
                    project_id: project.to_owned(),
                    connection_id: LOCAL_CONNECTION_ID.to_owned(),
                    opened_at: Some(at),
                    ..PersistedTab::default()
                },
                Some(chat),
            );
            if view.is_some() {
                cold.reopened = view;
            }
            tabs = insert_tab(&tabs, Arc::new(cold), None, &pinned);
        }
        // A batch that keeps other tabs is still there, so how many there are doesn't say.
        if taken {
            self.commit_closed(|stack| *stack = closed);
        }
        self.commit_tabs(tabs);
        self.expand_group(project);
        if let Some(request) = wake.as_ref().and_then(|tab| resume_request(tab))
            && let Some(tab) = wake
        {
            self.start_session(&tab.id, request, StartHow::default());
        }
        if !moved.notes.is_empty() {
            self.say(moved.notes.join(" "), Some(LaunchTone::Info));
        }
    }

    // ---- opening folders ----

    /// A folder just opened: a draft takes it, and anything else gets a new chat there, so opening a folder always ends
    /// somewhere visible.
    pub(crate) fn adopt_project(self, project: Project, tab_id: Option<&str>) {
        let id = project.id.clone();
        // Before the new chat, so that finds the folder and its machine.
        self.put_project(project);
        let tab = tab_id.map(str::to_owned).or_else(|| self.active_id());
        let draft = tab
            .and_then(|id| self.tab_now(&id))
            .filter(|tab| tab.status == TabStatus::Draft);
        match draft {
            Some(draft) => self.pick_project(&id, Some(&draft.id)),
            None => self.new_tab(Some(&id)),
        }
    }

    /// Folders on this computer come from the system's picker; a draft on a server browses that server.
    pub fn add_project(self) {
        let on_server = self.active_now().filter(|tab| {
            tab.status == TabStatus::Draft && tab.connection_id != LOCAL_CONNECTION_ID
        });
        if let Some(tab) = on_server {
            self.browsing.set(Some(tab.connection_id.clone()));
            return;
        }
        self.ask(self.klein.add_project()).then(move |project| {
            if let Ok(Some(project)) = project {
                self.adopt_project(project, None);
            }
        });
    }

    /// The same for the welcome, which shows the folder's name.
    pub fn add_first_project(self) -> Ask<Option<String>> {
        let asked = self.ask(self.klein.add_project());
        self.run_for(async move {
            let Some(project) = asked.await? else {
                return Ok(None);
            };
            let name = project.name.clone();
            self.adopt_project(project, None);
            Ok(Some(name))
        })
    }

    /// A folder the server offered: a project there from now on, and picked.
    pub(crate) fn add_remote_folder(
        self,
        connection: &str,
        path: &str,
        tab_id: Option<&str>,
    ) -> Ask<()> {
        let asked = self.ask(self.klein.add_remote_project(connection, path));
        let tab_id = tab_id.map(str::to_owned).or_else(|| self.active_id());
        self.run_for(async move {
            let project = asked.await?;
            self.adopt_project(project, tab_id.as_deref());
            Ok(())
        })
    }

    pub fn add_server_folder(self, tab_id: &str, path: &str) {
        let Some(tab) = self.tab_now(tab_id) else {
            return;
        };
        let tab_id = tab_id.to_owned();
        self.add_remote_folder(&tab.connection_id, path, Some(&tab_id))
            .then(move |added| {
                if let Err(error) = added {
                    self.report(&tab_id, &error);
                }
            });
    }

    /// `klein <folder>…` while Klein runs: each folder's project in a chat, as at launch. The last ends up in front.
    pub(crate) fn opened_projects(self, opened: Vec<Project>) {
        let ids: HashSet<&str> = opened.iter().map(|project| project.id.as_str()).collect();
        let mut all = opened.clone();
        all.extend(
            self.projects
                .peek()
                .iter()
                .filter(|entry| !ids.contains(entry.id.as_str()))
                .cloned(),
        );
        self.projects.set(Arc::new(sort_projects(&all)));
        let folders: Vec<OpenedFolder> = opened
            .iter()
            .map(|project| OpenedFolder {
                project_id: project.id.clone(),
                connection_id: project
                    .connection_id
                    .clone()
                    .unwrap_or_else(|| LOCAL_CONNECTION_ID.to_owned()),
            })
            .collect();
        let effort = self.settings.peek().default_effort.clone();
        // A new chat starts on the default effort, so its picker shows what its first turn sends.
        let (tabs, front) = open_folder_chats(
            &self.tabs_now(),
            self.active_id().as_deref(),
            &folders,
            effort.as_ref(),
            &self.pinned_projects(),
        );
        self.commit_tabs(tabs);
        for folder in &folders {
            self.expand_group(&folder.project_id);
            self.ensure_providers(&folder.connection_id);
        }
        if let Some(front) = front {
            self.activate(&front);
        }
    }

    /// A klein:// link: its chat, maybe new and maybe in a project new to this window, opened in front.
    pub(crate) fn open_linked_chat(self, link: LinkedChat) {
        if self.fixture.get() {
            return;
        }
        let LinkedChat {
            background_session_id,
            chat,
            project,
        } = link;
        if project.id != NO_PROJECT
            && !self
                .projects
                .peek()
                .iter()
                .any(|entry| entry.id == project.id)
        {
            self.put_project(project);
        }
        self.put_chat(&chat);
        self.expand_group(&chat.project_id);
        self.ensure_providers(&chat.connection_id);
        let Some(session) = background_session_id else {
            self.open_chat(&chat);
            return;
        };
        let placed = place_hosted_chat(&self.tabs_now(), &chat, &self.pinned_projects());
        let is_new = placed.is_some();
        let tabs = placed.unwrap_or_else(|| Vec::clone(&self.tabs_now()));
        let Some(at) = tabs
            .iter()
            .position(|tab| tab.chat_id.as_ref() == Some(&chat.id))
        else {
            return;
        };
        if tabs[at].status == TabStatus::Starting || tabs[at].session_id.as_ref() == Some(&session)
        {
            return;
        }
        let tab_id = tabs[at].id.clone();
        if is_new {
            let mut tabs = tabs;
            let mut view = None;
            if self.closed.peek().iter().any(|batch| {
                batch
                    .tabs
                    .iter()
                    .any(|entry| entry.chat_id.as_ref() == Some(&chat.id))
            }) {
                self.commit_closed(|stack| {
                    view = take_chat(stack, &chat.id).and_then(|(entry, _)| entry.view)
                });
            }
            if view.is_some() {
                Arc::make_mut(&mut tabs[at]).reopened = view;
            }
            self.commit_tabs(tabs);
        }
        // Starting a chat the service already runs answers with that session.
        self.start_session(
            &tab_id,
            StartSessionRequest {
                chat_id: Some(chat.id.clone()),
                provider: chat.provider.clone(),
                project_id: chat.project_id.clone(),
                connection_id: chat.connection_id.clone(),
                ..StartSessionRequest::default()
            },
            StartHow::default(),
        );
    }

    /// Lists a chat as it is now.
    pub(crate) fn put_chat(self, chat: &ChatSummary) {
        self.put_chat_first(chat);
        self.chats
            .update(|all| *all = Arc::new(sort_chats(all.as_slice())));
    }

    /// At the top of the saved chats, whatever their order.
    pub(crate) fn put_chat_first(self, chat: &ChatSummary) {
        let mut all = vec![chat.clone()];
        all.extend(
            self.chats
                .peek()
                .iter()
                .filter(|entry| entry.id != chat.id)
                .cloned(),
        );
        self.chats.set(Arc::new(all));
    }

    // ---- a project's own ----

    pub fn ask_project_name(self, project_id: &str) {
        let projects = self.projects.peek();
        if let Some(project) = projects.iter().find(|project| project.id == project_id) {
            self.rename.set(Some(crate::app::Rename::Project {
                project_id: project.id.clone(),
                initial: project.name.clone(),
            }));
        }
    }

    pub(crate) fn rename_project(self, project_id: &str, name: &str) {
        self.tell(self.klein.rename_project(project_id, name));
        self.change_project(project_id, |project| name.clone_into(&mut project.name));
    }

    pub fn recolor_project(self, project_id: &str, color: &ProjectColor) {
        self.tell(self.klein.recolor_project(project_id, color));
        self.change_project(project_id, |project| project.color = color.clone());
    }

    /// Out of the lists, its chats archived. Asks only when that stops an agent.
    pub fn remove_project(self, project_id: &str) {
        let projects = self.projects.peek();
        let Some(project) = projects
            .iter()
            .find(|project| project.id == project_id)
            .cloned()
        else {
            return;
        };
        let chats = self.chats.peek();
        let going: HashSet<String> = chats_of_project(&chats, project_id)
            .iter()
            .map(|chat| chat.id.clone())
            .collect();
        let own = |tab: &&Arc<Tab>| {
            tab.project_id == project.id
                || tab
                    .chat_id
                    .as_ref()
                    .is_some_and(|chat| going.contains(chat))
        };
        let tabs: Tabs = self.tabs_now().iter().filter(own).cloned().collect();
        let is_listed = |chat: &&ChatSummary| {
            going.contains(&chat.id)
                && chat.archived != Some(true)
                && chat
                    .started_by
                    .as_ref()
                    .is_none_or(|by| !going.contains(by))
        };
        let listed = chats.iter().filter(is_listed).count();
        let waiting = tabs.iter().filter(|tab| awaiting_approval(tab)).count();
        let working = tabs
            .iter()
            .filter(|tab| is_busy(tab) && !is_held(tab) && !awaiting_approval(tab))
            .count();
        let ids: HashSet<String> = tabs.iter().map(|tab| tab.id.clone()).collect();
        let name = project.name.clone();
        let go = move |app: App| app.project_goes(&project, &going, &ids, listed);
        if working + waiting == 0 {
            go(self);
            return;
        }
        let some = |count: usize, what: &str| match count {
            0 => String::new(),
            1 => format!("One of its chats is {what}."),
            _ => format!("{count} of its chats are {what}."),
        };
        let body = sentences(&[
            some(working, "still working"),
            some(waiting, "waiting for your answer"),
            format!(
                "Removing the project stops {}.",
                if working + waiting == 1 { "it" } else { "them" }
            ),
            format!(
                "{} to Archived chats, and the folder on disk isn’t touched.",
                if listed == 1 {
                    "Its chat moves"
                } else {
                    "Its chats move"
                }
            ),
        ]);
        self.question(Confirm {
            confirm_label: "Stop and remove".to_owned(),
            cancel_default: true,
            ..Confirm::asking(format!("Remove {name}?"), body, go)
        });
    }

    fn project_goes(
        self,
        project: &Project,
        going: &HashSet<String>,
        tabs: &HashSet<String>,
        listed: usize,
    ) {
        self.save_drafts();
        let removed_at = now();
        let mut chats = Vec::clone(&self.chats.peek());
        for chat in chats
            .iter_mut()
            .filter(|chat| going.contains(&chat.id) && chat.archived != Some(true))
        {
            chat.archived = Some(true);
            chat.archived_at = Some(removed_at);
        }
        self.chats.set(Arc::new(chats));
        // Before the tabs go, so a replacement draft can't land on it.
        let left = self
            .projects
            .peek()
            .iter()
            .filter(|entry| entry.id != project.id)
            .cloned()
            .collect();
        self.removals
            .borrow_mut()
            .insert(project.id.clone(), Vec::new());
        self.projects.set(Arc::new(left));
        let removed = RemovedProject {
            project: project.clone(),
            removed_at,
        };
        let mut all: Vec<RemovedProject> = self
            .removed_projects
            .peek()
            .iter()
            .filter(|entry| entry.project.id != project.id)
            .cloned()
            .collect();
        all.push(removed.clone());
        self.removed_projects.set(Arc::new(all));
        let id = project.id.clone();
        self.ask(self.klein.remove_project(&id)).then(move |done| {
            if let Err(error) = done {
                self.report_launch(error);
            }
            let waiting = self.removals.borrow_mut().remove(&id);
            for waits in waiting.into_iter().flatten() {
                waits.tell(Ok(()));
            }
            self.refresh_chats();
        });
        self.remove_tabs(tabs, &CloseRecord::Removed(Box::new(project.clone())));
        let chats: Vec<String> = going.iter().cloned().collect();
        let label = if listed > 0 {
            "Removed, chats archived"
        } else {
            "Project removed"
        };
        self.offer_undo(label, &chats, move |app| app.bring_back_project(&removed));
    }

    // ---- their order ----

    /// Every project in the user's order, those not placed yet after the ones that are.
    pub fn project_order(self) -> Vec<String> {
        if let Some(view) = self.remote_view.get() {
            return view.project_order.clone();
        }
        self.own_project_order()
    }

    pub(crate) fn own_project_order(self) -> Vec<String> {
        self.project_ids_version.get();
        let saved = self.saved_project_order.get();
        let projects = self.projects.get();
        project_order(
            saved.as_deref().map_or(&[], |order| order),
            &projects,
            &self.tabs_now(),
        )
    }

    pub fn reorder_projects(self, order: Vec<String>) {
        self.saved_project_order.set(Some(Arc::new(order)));
    }

    /// The project a step up or down goes past; `None` at the end of its part of the list.
    pub fn project_beside(self, project_id: &str, up: bool) -> Option<String> {
        let listed: Vec<String> = self
            .project_groups()
            .into_iter()
            .map(|group| group.key)
            .collect();
        let at = listed.iter().position(|id| id == project_id)?;
        let beside = if up {
            listed.get(at.checked_sub(1)?)
        } else {
            listed.get(at + 1)
        }?;
        let pinned = self.pinned_projects();
        (pinned.contains(beside) == pinned.contains(project_id)).then(|| beside.clone())
    }

    /// Past the project beside it, from its menu.
    pub fn step_project(self, project_id: &str, up: bool) {
        hayai::untrack(|| {
            if let Some(beside) = self.project_beside(project_id, up) {
                self.reorder_projects(move_project(
                    &self.project_order(),
                    project_id,
                    &beside,
                    !up,
                ));
            }
        });
    }

    /// Dropped before or after another project.
    pub fn drop_project(self, project_id: &str, target: &str, after: bool) {
        hayai::untrack(|| {
            self.reorder_projects(move_project(
                &self.project_order(),
                project_id,
                target,
                after,
            ))
        });
    }

    // ---- settings and setup ----

    pub fn open_project_settings(self, project_id: &str) {
        self.settings_notice.set(None);
        self.project_settings.set(Some(project_id.to_owned()));
    }

    /// A chat's setup notice asked for the project settings: they open, tied to that notice.
    pub fn open_project_settings_for(self, project_id: &str, tab_id: &str, notice_id: &str) {
        self.project_settings.set(Some(project_id.to_owned()));
        self.settings_notice.set(Some(SettingsNotice {
            tab_id: tab_id.to_owned(),
            notice_id: notice_id.to_owned(),
        }));
    }

    pub fn close_project_settings(self) {
        self.project_settings.set(None);
        self.settings_notice.set(None);
    }

    pub fn update_project(self, project_id: &str, changes: &ProjectChanges) -> Ask<Project> {
        let asked = self.ask(self.klein.update_project(project_id, changes));
        self.run_for(async move {
            let updated = asked.await?;
            self.change_project(&updated.id, |project| *project = updated.clone());
            Ok(updated)
        })
    }

    /// The project settings a setup notice opened were saved: the chat's worktree runs the setup as it now stands, and
    /// the notice follows it. Nothing to run leaves it be.
    pub fn project_settings_saved(self) {
        let Some(SettingsNotice { tab_id, notice_id }) = self.settings_notice.peek() else {
            return;
        };
        let Some(chat) = self.tab_now(&tab_id).and_then(|tab| tab.chat_id.clone()) else {
            return;
        };
        self.ask(self.klein.run_worktree_setup(&chat))
            .then(move |started| match started {
                Ok(started) if started.command.is_none() => {}
                Ok(started) => {
                    let run = started.run_id.clone();
                    let started = SetupStarted {
                        command: started.command,
                        run_id: started.run_id,
                        error: started.error,
                    };
                    self.update_tab(&tab_id, |tab| {
                        tab.items = started_setup(&tab.items, &notice_id, &started)
                    });
                    if let Some(run) = run {
                        self.watch_setup(&tab_id, &run);
                    }
                }
                Err(error) => self.update_tab(&tab_id, |tab| {
                    tab.items = tab.items.with_last(warning(&error))
                }),
            });
    }

    /// Whether the files of a project that look like secrets may go to the computer its worktree is on.
    pub fn answer_secrets(self, workspace_id: &str, computer: &str, send: bool) {
        let workspace = workspace_id.to_owned();
        let asked = move |tab: &Tab| {
            tab.items.iter().any(|item| {
                let setup = item.notice().and_then(|item| item.setup.as_ref());
                setup.is_some_and(|setup| setup.report.workspace_id.as_ref() == Some(&workspace))
            })
        };
        let project = self
            .tabs_now()
            .iter()
            .find(|tab| asked(tab))
            .map(|tab| tab.project_id.clone());
        let computer = computer.to_owned();
        let params = MachineSecretsParams {
            id: workspace_id.to_owned(),
            send,
        };
        self.ask(self.klein.machines_secrets(&params)).then(
            move |done: Answer<MachineSecretsResult>| {
                let (answer, error) = match done {
                    Ok(done) => {
                        let said = if send {
                            WorktreeSetupReportWithheldAnswer::Sent
                        } else {
                            WorktreeSetupReportWithheldAnswer::Kept
                        };
                        (Some(said), done.error)
                    }
                    Err(error) => (None, Some(error)),
                };
                self.map_tabs(|tab| {
                    // Answered for the project, so its other chats stop asking too. What went wrong concerns this one.
                    let concerned = if answer.is_none() {
                        asked(tab)
                    } else {
                        Some(&tab.project_id) == project.as_ref()
                    };
                    if !concerned {
                        return None;
                    }
                    let items: Timeline = answered_secrets(
                        &tab.items,
                        Some(&computer),
                        answer.clone(),
                        error.as_deref(),
                    );
                    (!items.same(&tab.items)).then(|| Tab {
                        items,
                        ..Tab::clone(tab)
                    })
                });
            },
        );
    }
}
