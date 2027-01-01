//! Other computers: their workspaces, their folders, and the servers themselves.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use klein_model::binding::{latest_local_project, without_archived};
use klein_model::project_groups::project_groups;
use klein_model::recent_projects::{new_chat_order, next_in_order, recent_projects};
use klein_model::shared::ipc::{LOCAL_CONNECTION_ID, NO_PROJECT};
use klein_model::shared::project_families::family_member_on;
use klein_model::state::{
    blank_draft, draft_tab, empty_new_chat_page, insert_tab, is_new_chat_page,
};
use klein_model::tab::Tab;
use klein_wire::*;

use crate::App;
use crate::ask::Ask;
use crate::remote_view::{REMOTE_PROJECT_PREFIX, RemoteView, remote_workspace_view};

fn latest<'a>(projects: &'a [Project], connection: Option<&str>) -> Option<&'a Project> {
    let mut found: Option<&Project> = None;
    for project in projects
        .iter()
        .filter(|project| project.connection_id.as_deref() == connection)
    {
        if found.is_none_or(|best| project.last_opened_at > best.last_opened_at) {
            found = Some(project);
        }
    }
    found
}

impl App {
    /// The connection whose workspace is on screen, when it isn't this computer's.
    pub fn remote_scope(self) -> Option<String> {
        let scope = self.workspace_scope.get();
        let known = self
            .connections
            .with(|all| all.iter().any(|entry| entry.id == scope));
        (scope != LOCAL_CONNECTION_ID && known).then_some(scope)
    }

    fn remote_scope_now(self) -> Option<String> {
        hayai::untrack(|| self.remote_scope())
    }

    /// The projects of the computer on screen.
    pub fn scoped_projects(self) -> Arc<Vec<Project>> {
        match self.remote_view.get() {
            Some(view) => view.projects.clone(),
            None => self.projects.get(),
        }
    }

    /// The chats of the computer on screen.
    pub fn scoped_chats(self) -> Arc<Vec<ChatSummary>> {
        match self.remote_view.get() {
            Some(view) => view.chats.clone(),
            None => self.chats.get(),
        }
    }

    pub(crate) fn refresh_remote_view(self) {
        let scope = self.workspace_scope.peek();
        if scope != LOCAL_CONNECTION_ID && self.remote_scope().is_none() && self.booted.peek() {
            // That computer was removed while its workspace was on screen.
            self.workspace_scope.set(LOCAL_CONNECTION_ID.to_owned());
        }
        let view = self.remote_scope().map(|scope| {
            let workspaces = self.remote_workspaces.peek();
            Arc::new(remote_workspace_view(
                &scope,
                workspaces.get(&scope).map(Arc::as_ref),
                &self.projects.peek(),
                &self.chats.peek(),
                &self.sidebar_tabs.peek(),
                &self.remote_chat_map.peek(),
            ))
        });
        self.remote_view.set(view);
    }

    fn view_now(self) -> Option<Arc<RemoteView>> {
        self.remote_view.peek()
    }

    // ---- what a server offers ----

    pub(crate) fn server_followed(self) -> (Option<String>, Option<ConnectionStatus>) {
        let active = self
            .active_tab
            .with(|tab| tab.as_ref().map(|tab| tab.connection_id.clone()));
        let status = self.connections.with(|all| {
            let active = all.iter().find(|entry| Some(&entry.id) == active.as_ref());
            active.map(|entry| entry.status.clone())
        });
        // Coming back to a chat looks again.
        (self.active_tab_id.get(), status)
    }

    /// Folders picked lately on the machine in front, so the start page's list stays current.
    pub(crate) fn refresh_server_folders(self) {
        let Some(connection) = self.active_now().map(|tab| tab.connection_id.clone()) else {
            return;
        };
        let connected = self
            .connections
            .peek()
            .iter()
            .any(|entry| entry.id == connection && entry.status == ConnectionStatus::Connected);
        if connection == LOCAL_CONNECTION_ID || !connected || self.fixture.get() {
            return;
        }
        self.ask(self.klein.list_server_folders(&connection))
            .then(move |folders| {
                if let Ok(folders) = folders {
                    self.server_folders.update(|all| {
                        all.insert(connection, Arc::new(folders));
                    });
                }
            });
    }

    /// The folders in one on the server being browsed; without a path, its home.
    pub fn list_folders(self, path: Option<&str>) -> Ask<FolderListing> {
        self.list_folders_on(&self.browsing.peek().unwrap_or_default(), path)
    }

    /// The folders in one on any server, such as that of a project.
    pub fn list_folders_on(self, connection: &str, path: Option<&str>) -> Ask<FolderListing> {
        self.ask(self.klein.list_folders(connection, path))
    }

    pub fn make_folder(self, parent: &str, name: &str) -> Ask<String> {
        self.make_folder_on(&self.browsing.peek().unwrap_or_default(), parent, name)
    }

    pub fn make_folder_on(self, connection: &str, parent: &str, name: &str) -> Ask<String> {
        self.ask(self.klein.make_folder(connection, parent, name))
    }

    pub fn close_folders(self) {
        self.browsing.set(None);
    }

    /// The folder picked in the browser: a new chat there, or the draft in front moves to it.
    pub fn choose_folder(self, path: &str) -> Ask<()> {
        let Some(connection) = self.browsing.peek() else {
            return Ask::ready(Ok(()));
        };
        let asked = self.ask(self.klein.add_remote_project(&connection, path));
        self.run_for(async move {
            let project = asked.await?;
            self.browsing.set(None);
            if self.workspace_scope.peek() == connection {
                let id = project.id.clone();
                self.put_project(project);
                self.new_tab(Some(&id));
                self.load_remote_workspace(&connection);
            } else {
                self.adopt_project(project, None);
            }
            Ok(())
        })
    }

    // ---- the workspace of another computer ----

    pub(crate) fn remote_connections_followed(self) {
        let scope = self.workspace_scope.get();
        self.connections.with(|all| {
            all.iter()
                .find(|entry| entry.id == scope)
                .map(|entry| entry.status.clone())
        });
    }

    /// Read when it comes on screen, and again each time its computer connects. Not on its way down: reading connects,
    /// so asking at every change of an unreachable one would dial it without pause.
    pub(crate) fn refresh_remote_workspaces(self) {
        let scope = self.workspace_scope.peek();
        if scope == LOCAL_CONNECTION_ID {
            self.remote_read.take();
            return;
        }
        let status = self
            .connections
            .peek()
            .iter()
            .find(|entry| entry.id == scope)
            .map(|entry| entry.status.clone());
        let connected = status == Some(ConnectionStatus::Connected);
        let before = self.remote_read.replace(Some((scope.clone(), status.clone())));
        let entered = before.as_ref().is_none_or(|(shown, _)| *shown != scope);
        if entered || connected && before.is_some_and(|(_, was)| was != status) {
            self.load_remote_workspace(&scope);
        }
    }

    pub(crate) fn load_remote_workspace(self, connection: &str) {
        if self.fixture.get() || connection == LOCAL_CONNECTION_ID {
            return;
        }
        let connection = connection.to_owned();
        self.ask(self.klein.remote_workspace(&connection))
            .then(move |read| match read {
                Ok(read) => {
                    self.server_folders.update(|all| {
                        all.insert(connection.clone(), Arc::new(read.projects.clone()));
                    });
                    self.remote_workspaces.update(|all| {
                        all.insert(connection, Arc::new(read));
                    });
                }
                Err(error) if self.workspace_scope.peek() == connection => {
                    self.report_launch(error)
                }
                Err(_) => {}
            });
    }

    pub(crate) fn remote_workspace_update(self, update: RemoteWorkspaceUpdate) {
        if self.fixture.get() {
            return;
        }
        if let Some(projects) = &update.projects {
            self.server_folders.update(|all| {
                all.insert(update.connection_id.clone(), Arc::new(projects.clone()));
            });
        }
        self.remote_workspaces.update(|all| {
            let before = all.get(&update.connection_id);
            let next = RemoteWorkspaceSnapshot {
                connection_id: update.connection_id.clone(),
                projects: update
                    .projects
                    .or_else(|| before.map(|before| before.projects.clone()))
                    .unwrap_or_default(),
                sessions: update
                    .sessions
                    .or_else(|| before.map(|before| before.sessions.clone()))
                    .unwrap_or_default(),
            };
            all.insert(update.connection_id, Arc::new(next));
        });
    }

    /// Shows another computer's workspace, on the chat last open there.
    pub fn switch_workspace(self, scope: &str) {
        let current = self.workspace_scope.peek();
        if scope == current {
            return;
        }
        let mut last = self.last_tab_by_scope.borrow_mut();
        if let Some(active) = self.active_id() {
            last.insert(current, active);
        }
        let remembered = last.get(scope).cloned();
        drop(last);
        self.workspace_scope.set(scope.to_owned());
        let tabs = without_archived(&self.tabs_now(), &self.chats.peek());
        let on = |tab: &&Arc<Tab>| tab.connection_id == scope;
        if scope == LOCAL_CONNECTION_ID {
            let target = tabs
                .iter()
                .find(|tab| Some(&tab.id) == remembered.as_ref())
                .or_else(|| tabs.iter().find(on))
                .or(tabs.first());
            if let Some(target) = target {
                self.activate(&target.id);
            }
            return;
        }
        self.ensure_providers(scope);
        let target = tabs
            .iter()
            .find(|tab| Some(&tab.id) == remembered.as_ref() && tab.connection_id == scope)
            .or_else(|| tabs.iter().find(on));
        match target {
            Some(target) => self.activate(&target.id),
            None => self.draft_on(scope),
        }
    }

    /// A new chat's page for a computer that has no tab open yet.
    fn draft_on(self, connection: &str) {
        let projects = self.projects.peek();
        let there = projects
            .iter()
            .find(|project| project.connection_id.as_deref() == Some(connection));
        let tab = Tab {
            effort: self.settings.peek().default_effort.clone(),
            ..draft_tab(there.map_or("", |project| &project.id), connection)
        };
        self.insert_and_select(tab, None);
    }

    /// Something of the computer on screen is always in front, and its new chat's page goes to its first project once
    /// that is known.
    pub(crate) fn bind_remote_draft(self) {
        let Some(scope) = self.remote_scope_now() else {
            return;
        };
        let Some(active) = self.active_tab.peek() else {
            let tabs = without_archived(&self.tabs_now(), &self.chats.peek());
            match tabs.iter().find(|tab| tab.connection_id == scope) {
                Some(tab) => self.activate(&tab.id),
                None => self.draft_on(&scope),
            }
            return;
        };
        if active.status != TabStatus::Draft || !active.project_id.is_empty() || self.fixture.get()
        {
            return;
        }
        let first = self
            .view_now()
            .and_then(|view| view.projects.first().map(|project| project.path.clone()));
        let Some(path) = first.filter(|path| !path.is_empty()) else {
            return;
        };
        self.ask(self.klein.add_remote_project(&scope, &path))
            .then(move |project| {
                if let Ok(project) = project {
                    let id = project.id.clone();
                    self.put_project(project);
                    self.pick_project(&id, Some(&active.id));
                }
            });
    }

    fn open_remote_session(self, connection: &str, session: &str) {
        if self.fixture.get() {
            return;
        }
        let key = format!("{connection}:{session}");
        self.ask(self.klein.open_remote_session(connection, session))
            .then(move |opened| match opened {
                Ok(opened) => {
                    self.remote_chat_map.update(|all| {
                        all.insert(key, opened.chat.id.clone());
                    });
                    self.put_project(opened.project);
                    self.put_chat(&opened.chat);
                    self.open_chat(&opened.chat);
                }
                Err(error) => self.report_launch(error),
            });
    }

    fn start_remote_chat(self, connection: &str, path: Option<String>) {
        if self.fixture.get() {
            return;
        }
        let path = path
            .or_else(|| {
                let workspaces = self.remote_workspaces.peek();
                Some(workspaces.get(connection)?.projects.first()?.path.clone())
            })
            .or_else(|| {
                let projects = self.projects.peek();
                let own = projects
                    .iter()
                    .find(|entry| entry.connection_id.as_deref() == Some(connection));
                own.map(|project| project.path.clone())
            });
        let Some(path) = path else {
            self.browsing.set(Some(connection.to_owned()));
            return;
        };
        self.ask(self.klein.add_remote_project(connection, &path))
            .then(move |project| match project {
                Ok(project) => {
                    let id = project.id.clone();
                    self.put_project(project);
                    self.new_tab(Some(&id));
                }
                Err(error) => self.report_launch(error),
            });
    }

    // ---- the list's actions, on whichever computer is on screen ----

    /// Opens a row: a tab, or a session of the computer on screen.
    pub fn scoped_activate(self, tab_id: &str) {
        self.sidebar_open.set(false);
        let session = self
            .view_now()
            .and_then(|view| view.session_by_tab.get(tab_id).cloned());
        match (session, self.remote_scope_now()) {
            (Some(session), Some(scope)) => self.open_remote_session(&scope, &session),
            _ => self.activate(tab_id),
        }
    }

    /// Closes a row that isn't a chat yet. Another computer's session has nothing here to close.
    pub fn scoped_close(self, tab_id: &str) {
        if self
            .view_now()
            .is_none_or(|view| !view.session_by_tab.contains_key(tab_id))
        {
            self.close_page(tab_id);
        }
    }

    pub fn scoped_resume(self, chat: &ChatSummary) {
        self.sidebar_open.set(false);
        let session = self
            .view_now()
            .and_then(|view| view.session_by_chat.get(&chat.id).cloned());
        match (session, self.remote_scope_now()) {
            (Some(session), Some(scope)) => self.open_remote_session(&scope, &session),
            _ => self.open_chat(chat),
        }
    }

    pub fn scoped_pick_project(self, project_id: &str) {
        if let Some(scope) = self
            .remote_scope_now()
            .filter(|_| project_id.starts_with(REMOTE_PROJECT_PREFIX))
        {
            let path = self
                .view_now()
                .and_then(|view| view.path_by_project.get(project_id).cloned());
            if let Some(path) = path {
                self.add_remote_folder(&scope, &path, None)
                    .then(move |added| {
                        if let Err(error) = added {
                            self.report_launch(error);
                        }
                    });
                return;
            }
        }
        self.pick_project(project_id, None);
    }

    /// Opens a folder on the computer on screen.
    pub fn scoped_add_project(self) {
        match self.remote_scope_now() {
            Some(scope) => self.browsing.set(Some(scope)),
            None => self.add_project(),
        }
    }

    /// The projects of the machine in view, the one last used first.
    pub fn recent_project_ids(self) -> Vec<String> {
        let active = self.active_id();
        let recent = match self.view_now() {
            Some(view) => recent_projects(
                &view.projects,
                &view.sidebar_tabs,
                &view.chats,
                active.as_deref(),
            ),
            None => recent_projects(
                &self.projects.peek(),
                &self.tabs_now(),
                &self.chats.peek(),
                active.as_deref(),
            ),
        };
        recent.into_iter().map(|project| project.id).collect()
    }

    /// Where New chat goes: the project last used, then the ones before it, and on this computer no project last.
    pub fn new_chat_targets(self) -> Vec<String> {
        let ids = self.recent_project_ids();
        if self.view_now().is_some() {
            return ids;
        }
        let projects = self.projects.peek();
        let recent: Vec<Project> = ids
            .iter()
            .filter_map(|id| projects.iter().find(|project| project.id == *id).cloned())
            .collect();
        new_chat_order(&recent, &self.connections.peek())
    }

    /// A new chat in this project, or without one named, in the one last used.
    pub fn scoped_new_tab(self, wanted: Option<&str>) {
        self.sidebar_open.set(false);
        let project = wanted
            .map(str::to_owned)
            .or_else(|| self.new_chat_targets().into_iter().next());
        let Some(scope) = self.remote_scope_now() else {
            self.new_tab(project.as_deref());
            return;
        };
        let projects = self.projects.peek();
        let path_of = |id: &String| {
            let there = self
                .view_now()
                .and_then(|view| view.path_by_project.get(id).cloned());
            there.or_else(|| {
                projects
                    .iter()
                    .find(|project| project.id == *id)
                    .map(|project| project.path.clone())
            })
        };
        let path = project.as_ref().and_then(path_of).or_else(|| {
            let active = self.active_tab.peek()?;
            projects
                .iter()
                .find(|project| project.id == active.project_id)
                .map(|project| project.path.clone())
        });
        self.start_remote_chat(&scope, path);
    }

    /// Ctrl+T: a new chat in the project last used. On a new chat's page already, that page moves on to the project used
    /// before the one it shows, with everything on it.
    pub fn new_chat_or_step(self) {
        let scope = self.remote_scope_now();
        // One whose first message failed keeps its project, beside what went wrong.
        let page = self.active_now().filter(|front| {
            is_new_chat_page(front)
                && scope
                    .as_ref()
                    .is_none_or(|scope| front.connection_id == *scope)
        });
        let order = self.new_chat_targets();
        let next = page
            .as_ref()
            .and_then(|front| next_in_order(&order, &front.project_id));
        let (Some(front), Some(next)) = (page, next) else {
            self.scoped_new_tab(None);
            return;
        };
        if *next != front.project_id {
            // An empty page already there would only be left over.
            let projects = self.projects.peek();
            let there = projects.iter().find(|project| project.id == *next);
            let connection = match &scope {
                Some(_) => front.connection_id.clone(),
                None => there
                    .and_then(|project| project.connection_id.clone())
                    .unwrap_or_else(|| LOCAL_CONNECTION_ID.to_owned()),
            };
            let tabs = self.tabs_now();
            let spare =
                blank_draft(&tabs, next, &connection).filter(|spare| empty_new_chat_page(spare));
            if let Some(spare) = spare {
                self.commit_tabs(
                    tabs.iter()
                        .filter(|tab| tab.id != spare.id)
                        .cloned()
                        .collect(),
                );
            }
            self.ensure_providers(&connection);
            self.scoped_pick_project(next);
        }
        // The page may have moved in the window, which drops the focus.
        self.focus_composer.update(|count| *count += 1);
    }

    // ---- the machine a new chat runs on ----

    /// The folder has to be on the machine the chat runs on: kept if it is, else its clone there, else the most recent
    /// one there, else one to browse for.
    pub fn pick_connection(self, connection: &str) {
        let Some(tab) = self
            .active_now()
            .filter(|tab| tab.status == TabStatus::Draft)
        else {
            return;
        };
        let remote = (connection != LOCAL_CONNECTION_ID).then_some(connection);
        let projects = self.projects.peek();
        let current = projects.iter().find(|project| project.id == tab.project_id);
        let here = current.filter(|project| project.connection_id.as_deref() == remote);
        let away = current.filter(|_| here.is_none());
        // The same folder cloned there is the same project.
        let twin = away.and_then(|project| {
            family_member_on(&projects, &project_groups(), &project.id, remote)
        });
        // Not added there yet, maybe only not yet: the server is asked below.
        let seek =
            away.filter(|project| twin.is_none() && project.repo.is_some() && remote.is_some());
        let fallback = here.or(twin).or_else(|| {
            // A chat without a project stays without one here.
            if seek.is_some() || (current.is_none() && remote.is_none()) {
                None
            } else {
                latest(&projects, remote)
            }
        });
        // Where it runs decides what the toolbar can reach: the editor, a terminal, git.
        let mut moved = Tab {
            error: None,
            connection_id: connection.to_owned(),
            local: remote.is_none(),
            ..Tab::clone(&tab)
        };
        let tabs = self.tabs_now();
        match fallback {
            Some(project) if project.id != tab.project_id => {
                project.id.clone_into(&mut moved.project_id);
                let rest: Vec<Arc<Tab>> = tabs
                    .iter()
                    .filter(|entry| entry.id != tab.id)
                    .cloned()
                    .collect();
                self.commit_tabs(insert_tab(
                    &rest,
                    Arc::new(moved),
                    None,
                    &self.pinned_projects(),
                ));
                self.expand_group(&project.id);
            }
            _ => {
                // Only a server needs a folder before the draft can start.
                if fallback.is_none() {
                    moved.project_id = if remote.is_none() {
                        NO_PROJECT.to_owned()
                    } else {
                        String::new()
                    };
                }
                self.put_tab(Arc::new(moved));
            }
        }
        self.ensure_providers(connection);
        if fallback.is_none() && remote.is_some() {
            let seek = seek.map(|project| project.id.clone());
            let recent = latest(&projects, remote).map(|project| project.id.clone());
            let (tab_id, connection) = (tab.id.clone(), connection.to_owned());
            self.run(async move {
                let still = || {
                    self.tab_now(&tab_id).is_some_and(|now| {
                        now.status == TabStatus::Draft
                            && now.connection_id == connection
                            && now.project_id.is_empty()
                    })
                };
                let found = self
                    .folder_there(seek, recent, &tab_id, &connection, &still)
                    .await;
                if found.is_err() && still() {
                    self.browsing.set(Some(connection.clone()));
                }
            });
        }
    }

    /// The folder's clone if the server has one, else the most recent folder there, else its first offered one, else
    /// browse: unless the draft has moved on while the server answered.
    async fn folder_there(
        self,
        seek: Option<String>,
        recent: Option<String>,
        tab_id: &str,
        connection: &str,
        still: &impl Fn() -> bool,
    ) -> Result<(), String> {
        let found = match seek {
            Some(id) => self
                .ask(self.klein.project_counterpart(&id, connection))
                .await
                .ok()
                .flatten(),
            None => None,
        };
        if !still() {
            return Ok(());
        }
        if let Some(found) = found {
            self.adopt_project(found, Some(tab_id));
        } else if let Some(recent) = recent {
            self.pick_project(&recent, Some(tab_id));
        } else {
            let folders = self.ask(self.klein.list_server_folders(connection)).await?;
            if !still() {
                return Ok(());
            }
            match folders.first() {
                None => self.browsing.set(Some(connection.to_owned())),
                Some(first) => {
                    self.add_remote_folder(connection, &first.path, Some(tab_id))
                        .await?
                }
            }
        }
        Ok(())
    }

    // ---- servers ----

    fn put_connection(self, info: ConnectionInfo) {
        let mut all = Vec::clone(&self.connections.peek());
        match all.iter_mut().find(|entry| entry.id == info.id) {
            Some(entry) => *entry = info,
            None => all.push(info),
        }
        self.connections.set(Arc::new(all));
    }

    pub fn add_server(self, request: &AddServerRequest) -> Ask<()> {
        let asked = self.ask(self.klein.add_server(request));
        self.run_for(async move {
            self.put_connection(asked.await?);
            Ok(())
        })
    }

    pub fn pair_with_code(self, code: &str, label: Option<&str>) -> Ask<()> {
        let asked = self.ask(self.klein.pair_with_code(code, label));
        self.run_for(async move {
            self.put_connection(asked.await?);
            Ok(())
        })
    }

    pub fn update_server(self, request: &UpdateServerRequest) -> Ask<()> {
        let asked = self.ask(self.klein.update_server(request));
        self.run_for(async move {
            let info = asked.await?;
            if self
                .connections
                .peek()
                .iter()
                .any(|entry| entry.id == info.id)
            {
                self.put_connection(info);
            }
            Ok(())
        })
    }

    pub fn chats_on(self, connection: &str) -> usize {
        self.chats.with(|chats| {
            chats
                .iter()
                .filter(|chat| chat.connection_id == connection)
                .count()
        })
    }

    /// Drafts move to this computer, onto its latest folder when it has one. Chats that ran on the server keep it: they
    /// can't continue anywhere else, and carry on if it's added back.
    pub fn remove_server(self, id: &str) {
        self.tell(self.klein.remove_server(id));
        let left = self
            .connections
            .peek()
            .iter()
            .filter(|entry| entry.id != id)
            .cloned()
            .collect();
        self.connections.set(Arc::new(left));
        self.detected.borrow_mut().remove(id);
        let projects: Vec<Project> = self
            .projects
            .peek()
            .iter()
            .filter(|entry| entry.connection_id.as_deref() != Some(id))
            .cloned()
            .collect();
        let here = latest_local_project(&projects).map_or(NO_PROJECT, |project| &project.id);
        let before = self.tabs_now();
        let mut next = Vec::clone(&before);
        for tab in before
            .iter()
            .filter(|tab| tab.connection_id == id && tab.status == TabStatus::Draft)
        {
            let moved = Arc::new(Tab {
                error: None,
                connection_id: LOCAL_CONNECTION_ID.to_owned(),
                local: true,
                project_id: here.to_owned(),
                ..Tab::clone(tab)
            });
            if moved.project_id == tab.project_id {
                let at = next.iter().position(|entry| entry.id == tab.id);
                if let Some(at) = at {
                    next[at] = moved;
                }
            } else {
                next.retain(|entry| entry.id != tab.id);
                next = insert_tab(&next, moved, None, &self.pinned_projects());
            }
        }
        if next
            .iter()
            .zip(before.iter())
            .any(|(a, b)| !Arc::ptr_eq(a, b))
        {
            self.commit_tabs(next);
        }
    }

    /// The outcome shows in the server's status line; a failure needs no more than that.
    pub fn reconnect_server(self, id: &str) {
        let change = move |id: &str, on: bool| {
            self.reconnecting.update(|all: &mut HashSet<String>| {
                if on {
                    all.insert(id.to_owned());
                } else {
                    all.remove(id);
                }
            });
        };
        change(id, true);
        let asked = self.ask(self.klein.reconnect_server(id));
        let id = id.to_owned();
        asked.then(move |_| change(&id, false));
    }

    /// A label for each connection, as the lists name them.
    pub fn connection_names(self) -> HashMap<String, String> {
        self.connections.with(|all| {
            all.iter()
                .map(|entry| (entry.id.clone(), entry.label.clone()))
                .collect()
        })
    }
}
