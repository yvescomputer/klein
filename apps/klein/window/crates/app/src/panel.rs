//! What is where in the window: its columns, the side panel of each chat, and what the panel of the chat in front shows.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use hayai::{Request, request, untrack};
use klein_model::binding::computer_for;
use klein_model::document_links::{remote_path, without_page};
use klein_model::pane_widths::{
    CHAT_MIN, PaneLayout, PaneRoom, SIDEBAR_MIN, document_panel_default, pane_layout,
};
use klein_model::panel_surfaces::{
    Front, PanelAction, SAVE_DELAY_MS, STORAGE_KEY, SingletonKind, SurfaceKind,
};
use klein_model::shared::checklists::checklist_progress;
use klein_model::shared::ipc::NO_PROJECT;
use klein_model::state::{on_start_page, worktree_blocker};
use klein_model::tab::Tab;
use klein_model::tab_sidebar::branch_key;
use klein_model::workflows::{WorkflowPick, list_workflows, shown_run, workflow_word};
use klein_wire::*;

use crate::App;
use crate::app::{GitRead, Nudge, RemoteFile, RunSeed};
use crate::ask::Ask;
use crate::words::target_key;

/// Too narrow for the chats list, a chat and the side panel at once: while the panel is open, the list steps aside.
const NARROW: f64 = 1100.0;
/// Too narrow for the panel beside the chat: it lies over it as a sheet.
const SHEET: f64 = 900.0;

/// How the side panel is shown.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PanelPlace {
    Shut,
    Beside,
    /// Over the chat, in a narrow window.
    Sheet,
    /// It covers the chat.
    Maximized,
}

/// The widths as laid out.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Panes {
    pub place: PanelPlace,
    pub chats_shown: bool,
    /// The list lies over the chat.
    pub chats_over: bool,
    pub layout: PaneLayout,
    /// The Document tab is in front: the panel has a width of its own there.
    pub document: bool,
}

/// What the tabs of the side panel say about what is in them.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct PanelStatus {
    pub changes: Option<usize>,
    pub running: bool,
    pub done: usize,
    pub total: usize,
    pub computer_live: bool,
    /// The run of agents its tab shows: what sort it is, and whether it goes on.
    pub workflow: Option<(&'static str, bool)>,
}

/// A chat on another computer: its folder is reached through that computer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Elsewhere {
    pub connection_id: String,
    pub chat_id: String,
    pub label: String,
}

impl App {
    // ---- the columns ----

    /// The window fits a list or a chat, not both. Follows the width only when that changes.
    pub fn compact(self) -> bool {
        self.window_width.get() < SIDEBAR_MIN + CHAT_MIN
    }

    pub fn panel_place(self) -> PanelPlace {
        let panel = self.active_panel.get();
        if panel.front().is_none() {
            PanelPlace::Shut
        } else if panel.maximized {
            PanelPlace::Maximized
        } else if self.window_width.get() <= SHEET {
            PanelPlace::Sheet
        } else {
            PanelPlace::Beside
        }
    }

    /// The list stepped aside for the side panel.
    fn crowded(self) -> bool {
        self.window_width.get() <= NARROW && self.panel_place() == PanelPlace::Beside
    }

    pub fn chats_shown(self) -> bool {
        if self.compact() {
            self.sidebar_open.get()
        } else {
            !self.chats_hidden.get() && !self.crowded()
        }
    }

    pub(crate) fn list_hidden(self) -> bool {
        !self.chats_shown()
    }

    pub(crate) fn list_hidden_now(self) -> bool {
        untrack(|| self.list_hidden())
    }

    /// The Document tab is in front, with something to show in it.
    pub fn document_in_front(self) -> bool {
        let front = self.active_panel.with(|panel| panel.front());
        front == Some(Front::Tab(SurfaceKind::One(SingletonKind::Document)))
            && (self
                .active_tab
                .with(|tab| tab.as_ref().is_some_and(|tab| tab.local))
                || self.document().is_some())
    }

    pub fn panes(self) -> Panes {
        let document = self.document_in_front();
        let window_width = self.window_width.get();
        // On the Document tab the panel has a width of its own, half the window until dragged.
        let side_panel_width = if document {
            let dragged = self.document_panel_width.get();
            Some(dragged.unwrap_or_else(|| document_panel_default(window_width)))
        } else {
            self.side_panel_width.get()
        };
        let place = self.panel_place();
        let (chats_shown, compact) = (self.chats_shown(), self.compact());
        Panes {
            place,
            chats_shown,
            chats_over: compact && chats_shown,
            layout: pane_layout(&PaneRoom {
                window_width,
                sidebar_width: self.sidebar_width.get(),
                side_panel_width,
                sidebar_shown: chats_shown && !compact,
                panel_open: place == PanelPlace::Beside,
            }),
            document,
        }
    }

    /// The edge of the list was dragged; `None` puts it back.
    pub fn resize_sidebar(self, width: Option<f64>) {
        self.sidebar_width.set(width);
    }

    /// The edge of the side panel was dragged, on the Document tab or on the others.
    pub fn resize_panel(self, width: Option<f64>) {
        if untrack(|| self.document_in_front()) {
            self.document_panel_width.set(width);
        } else {
            self.side_panel_width.set(width);
        }
    }

    /// Ctrl+B shows and hides the chats list.
    pub fn toggle_sidebar(self) {
        untrack(|| {
            if self.compact() {
                self.sidebar_open.set(!self.sidebar_open.peek());
            // Stepped aside for the side panel: bringing it back closes the panel.
            } else if self.crowded() {
                self.close_panel();
                self.chats_hidden.set(false);
            } else {
                self.chats_hidden.set(!self.chats_hidden.peek());
            }
        });
    }

    // ---- the side panel ----

    /// A change to the panel of the chat in front, or of another.
    pub fn panel_action(self, action: &PanelAction, tab_id: Option<&str>) {
        let active = self.active_id();
        let changed = self
            .panels
            .borrow_mut()
            .apply(tab_id.or(active.as_deref()), action);
        if changed {
            self.panels_changed();
        }
    }

    fn panels_changed(self) {
        self.panel_version.update(|version| *version += 1);
        self.publish_panel();
        self.later("panels", SAVE_DELAY_MS, App::save_panels);
    }

    pub(crate) fn save_panels(self) {
        self.cancel("panels");
        let text = self.panels.borrow().to_json();
        self.keep.set(STORAGE_KEY, &text);
    }

    pub(crate) fn publish_panel(self) {
        let active = self.active_id();
        let panel = self.panels.borrow().get(active.as_deref());
        self.active_panel.set(panel);
    }

    pub(crate) fn prune_panels(self, live: &[String]) {
        let changed = self.panels.borrow_mut().prune(live);
        if changed {
            self.panels_changed();
        }
    }

    /// What is in front in the panel of the chat in front. `active_panel` follows a change of chat only afterwards.
    pub(crate) fn panel_front(self) -> Option<Front> {
        let active = self.active_id();
        self.panels.borrow().get(active.as_deref()).front()
    }

    /// Shows the panel on a tab of that kind, adding it if it isn't open.
    pub fn show_panel(self, kind: SingletonKind) {
        if self.panel_front() != Some(Front::Tab(SurfaceKind::One(kind))) {
            self.panel_action(&PanelAction::Show(kind), None);
        }
    }

    pub fn close_panel(self) {
        self.panel_action(&PanelAction::SetOpen(false), None);
    }

    /// The button in the bar: the panel as it was left, or shut.
    pub fn toggle_panel(self) {
        let open = self.panel_front().is_none();
        self.panel_action(&PanelAction::SetOpen(open), None);
    }

    fn toggle_surface(self, kind: SingletonKind) {
        if self.panel_front() == Some(Front::Tab(SurfaceKind::One(kind))) {
            self.close_panel();
        } else {
            self.show_panel(kind);
        }
    }

    /// Shows a tab of the panel, and has what it shows read again.
    pub fn open_review(self, kind: SingletonKind) {
        self.show_panel(kind);
        self.refresh_side();
    }

    /// What the side panel and the branch chip show is read again.
    pub fn refresh_side(self) {
        self.side_refresh.update(|count| *count += 1);
    }

    /// Goes up when the changes in the folder on screen are to be read again.
    pub fn side_version(self) -> u64 {
        self.side_refresh.get()
    }

    pub(crate) fn panel_command(self, command: &MenuCommand) {
        match command {
            MenuCommand::Review => {
                self.toggle_surface(SingletonKind::Review);
                self.refresh_side();
            }
            MenuCommand::Run => self.toggle_surface(SingletonKind::Run),
            MenuCommand::Checklist => self.toggle_surface(SingletonKind::Checklist),
            _ => {}
        }
    }

    /// Runs a command in the Run panel of the chat in front.
    pub fn run_in_panel(self, command: &str) {
        self.seed_run(command);
        self.show_panel(SingletonKind::Run);
    }

    pub(crate) fn seed_run(self, command: &str) {
        self.run_seed.set(Some(RunSeed {
            command: command.to_owned(),
            tab_id: self.active_id().unwrap_or_default(),
            nonce: klein_model::time::now(),
        }));
    }

    /// The Run panel took the command.
    pub fn run_seed_used(self) {
        self.run_seed.set(None);
    }

    pub fn panel_status(self) -> PanelStatus {
        let checklist = self.active_checklist();
        let progress = checklist_progress(checklist.as_deref());
        PanelStatus {
            // Files, not status lines: an untracked file over a staged deletion is listed twice.
            changes: self.git_info().map(|status| {
                let paths: HashSet<&str> =
                    status.files.iter().map(|file| file.path.as_str()).collect();
                paths.len()
            }),
            running: self.run_active.get(),
            done: progress.done,
            total: progress.total,
            computer_live: self.active_computer().is_some(),
            workflow: self.workflow_shown(),
        }
    }

    // ---- runs of agents ----

    /// Shows a run, and one of its agents, in the side panel.
    pub fn open_workflow(self, run: &str, agent: Option<&str>) {
        self.pick_workflow(run, agent);
        self.show_panel(SingletonKind::Workflow);
    }

    pub fn pick_workflow(self, run: &str, agent: Option<&str>) {
        self.workflow_pick.set(Some(WorkflowPick {
            run: run.to_owned(),
            agent: agent.map(str::to_owned),
        }));
    }

    fn workflow_shown(self) -> Option<(&'static str, bool)> {
        let items = self.tab_signals(&self.active_tab_id.get()?)?.items;
        let runs = items.with(|items| list_workflows(items));
        let run = self
            .workflow_pick
            .with(|pick| shown_run(&runs, pick.as_ref()))?
            .subagent()?;
        let word = workflow_word(run.workflow.as_ref()?);
        Some((word, run.status == RunStatus::Running))
    }

    // ---- the folder on screen ----

    /// Where git, files and terminals of the chat in front are, when this computer has them.
    pub fn active_target(self) -> Option<DirTarget> {
        let tab = self.active_tab.get()?;
        self.projects.with(|_| ());
        self.target_of(&tab)
    }

    pub(crate) fn active_target_now(self) -> Option<DirTarget> {
        untrack(|| self.active_target())
    }

    pub fn active_project(self) -> Option<Project> {
        let id = self
            .active_tab
            .with(|tab| tab.as_ref().map(|tab| tab.project_id.clone()))?;
        self.scoped_projects()
            .iter()
            .find(|project| project.id == id)
            .cloned()
    }

    /// A local chat with no folder picked yet, or whose project was since removed.
    pub fn no_folder(self) -> bool {
        let without = self.active_tab.with(|tab| {
            tab.as_ref().is_some_and(|tab| {
                tab.local && tab.scratch_dir.as_ref().is_none_or(String::is_empty)
            })
        });
        without && self.active_project().is_none()
    }

    fn folder_part(tab: &Tab) -> Option<String> {
        let worktree = || tab.worktree.as_ref().map(|worktree| worktree.path.clone());
        let execution = tab
            .execution
            .as_ref()
            .map(|execution| execution.cwd.clone());
        execution
            .or_else(worktree)
            .or_else(|| tab.scratch_dir.clone())
    }

    /// The folder the chat in front works in: its worktree when it has one.
    pub fn active_folder(self) -> Option<String> {
        let own = self
            .active_tab
            .with(|tab| tab.as_ref().and_then(|tab| Self::folder_part(tab)));
        own.or_else(|| self.active_project().map(|project| project.path))
    }

    /// What the side panel calls the folder it shows.
    pub fn target_label(self) -> String {
        let tab = self.active_tab.get();
        let project = self.active_project().map(|project| project.name);
        let Some(tab) = tab else {
            return project.unwrap_or_default();
        };
        // Changes heads its page with the branch; naming it here too only truncated it.
        if tab.execution.is_some() || tab.worktree.is_some() {
            return format!("{} · worktree", project.as_deref().unwrap_or("Project"));
        }
        project.unwrap_or_else(|| {
            let none = if tab.project_id == NO_PROJECT {
                "No project"
            } else if tab.local {
                "No folder"
            } else {
                ""
            };
            none.to_owned()
        })
    }

    pub fn elsewhere(self) -> Option<Elsewhere> {
        let tab = self.active_tab.get().filter(|tab| !tab.local)?;
        let label = self.connection_label(&tab.connection_id);
        Some(Elsewhere {
            chat_id: tab.chat_id.clone()?,
            label: label.unwrap_or_else(|| "the other computer".to_owned()),
            connection_id: tab.connection_id.clone(),
        })
    }

    pub fn connection_label(self, connection: &str) -> Option<String> {
        self.connections.with(|all| {
            let found = all.iter().find(|entry| entry.id == connection);
            found.map(|entry| entry.label.clone())
        })
    }

    // ---- git ----

    /// The folder the branch chip describes: chats sharing it keep the chip steady.
    pub(crate) fn git_key(self) -> Option<(String, DirTarget)> {
        let target = self.active_target()?;
        let folder = self
            .active_tab
            .with(|tab| tab.as_ref().and_then(|tab| Self::folder_part(tab)));
        Some((
            format!("{}:{}", target.project_id, folder.unwrap_or_default()),
            target,
        ))
    }

    /// What is changed in the folder on screen; never a status read for another.
    pub fn git_info(self) -> Option<GitStatus> {
        let (key, _) = self.git_key()?;
        self.git.with(|git| {
            git.as_ref()
                .filter(|git| git.key == key)
                .map(|git| git.status.clone())
        })
    }

    /// Why the chat in front can't have a worktree of its own.
    pub fn worktree_blocked(self) -> Option<&'static str> {
        worktree_blocker(self.git_info().as_ref())
    }

    pub(crate) fn read_git(self, wanted: Option<(String, DirTarget)>) {
        let turn = self.git_asked.get() + 1;
        self.git_asked.set(turn);
        let Some((key, target)) = wanted else {
            self.git.set(None);
            return;
        };
        if self.fixture.get() {
            // Its one status is every folder's.
            let status = self.fixture_git.borrow().clone();
            self.git.set(status.map(|status| GitRead { key, status }));
            return;
        }
        self.ask(self.klein.git_status(&target))
            .then(move |status| {
                if self.git_asked.get() == turn {
                    self.git
                        .set(status.ok().map(|status| GitRead { key, status }));
                }
            });
    }

    /// The side panel read the folder on screen itself.
    pub fn git_was_read(self, status: Option<GitStatus>) {
        let key = untrack(|| self.git_key());
        self.git.set(
            key.zip(status)
                .map(|((key, _), status)| GitRead { key, status }),
        );
    }

    /// Something in the folder on screen changed by what the user did in the panel: its badge is asked for again.
    pub fn git_changed(self) {
        if let Some(tab) = untrack(|| self.active_tab.peek()) {
            self.ask_branch(&branch_key(&tab));
        }
        self.refresh_branches();
    }

    // ---- files ----

    /// Opens a file of a chat's folder, or the folder itself: a link where `link` says, otherwise in the editor.
    pub fn open_file(self, tab_id: &str, path: Option<&str>, link: Option<&FileLinkAction>) {
        let Some(tab) = self.tab_now(tab_id) else {
            return;
        };
        if let (false, Some(chat), Some(path)) = (tab.local, &tab.chat_id, path) {
            self.open_remote_file(&tab, chat, path, link);
            return;
        }
        let Some(target) = untrack(|| self.target_of(&tab)) else {
            return;
        };
        let Some(path) = path else {
            self.or_report(self.klein.open_in_editor(&target, None));
            return;
        };
        // Local HTML and PDF links open beside the chat. What asks for the editor or the system's app passes the pane by.
        if link == Some(&FileLinkAction::Open) && self.open_document_link(path, &target) {
            return;
        }
        let path = without_page(path);
        self.or_report(match link {
            Some(link) => self.klein.open_file_link(&target, &path, Some(link)),
            None => self.klein.open_in_editor(&target, Some(&path)),
        });
    }

    /// A file of a chat on another computer: that computer gives it to the side panel. Its path can be copied.
    fn open_remote_file(self, tab: &Tab, chat: &str, path: &str, link: Option<&FileLinkAction>) {
        let execution = tab.execution.as_ref().map(|execution| execution.cwd.clone());
        let worktree = tab.worktree.as_ref().map(|worktree| worktree.path.clone());
        let project = || {
            let all = self.projects.peek();
            let found = all.iter().find(|project| project.id == tab.project_id);
            found.map(|project| project.path.clone())
        };
        let folder = execution.or(worktree).or_else(project);
        let file = remote_path(path, folder.as_deref());
        if link == Some(&FileLinkAction::Copy) {
            let whole = file.starts_with('/')
                || file.as_bytes().first().is_some_and(u8::is_ascii_alphabetic) && file.get(1..3) == Some(":/");
            request(Request::CopyText(match folder {
                Some(folder) if !whole => format!("{folder}/{file}"),
                _ => file,
            }));
            return;
        }
        self.remote_file.set(Some(RemoteFile { chat_id: chat.to_owned(), path: file }));
        self.show_panel(SingletonKind::Files);
    }

    /// A file of the chat in front, in the editor.
    pub fn open_active_file(self, path: Option<&str>) {
        if let Some(id) = self.active_id() {
            self.open_file(&id, path, None);
        }
    }

    /// A document in the app the system has for it, or its folder.
    pub fn open_document_externally(self, path: &str, action: &FileLinkAction) {
        if let Some(target) = self.active_target_now() {
            self.or_report(self.klein.open_file_link(&target, path, Some(action)));
        }
    }

    /// "Open in Zed", by the editor set or found.
    pub fn open_in_editor_label(self) -> String {
        let set = self
            .settings
            .with(|settings| editor_name(&settings.editor_command));
        let found = || {
            self.default_editor
                .with(|editor| editor.as_deref().and_then(editor_name))
        };
        format!(
            "Open in {}",
            set.or_else(found).as_deref().unwrap_or("editor")
        )
    }

    pub fn open_external_terminal(self) {
        if let Some(target) = self.active_target_now() {
            self.or_report(self.klein.open_terminal(&target));
        }
    }

    // ---- commands that run ----

    /// Whether a command from the Run panel still runs in the folder on screen, for the bar while the panel is shut.
    pub(crate) fn check_run(self, target: Option<DirTarget>) {
        let key = target.as_ref().map(target_key);
        let same = self.run_shown.borrow().as_ref().map(|(at, _)| at) == key.as_ref();
        if !same {
            self.run_active.set(false);
            *self.run_shown.borrow_mut() = key.clone().map(|key| (key, None));
        }
        let Some(target) = target.filter(|_| !self.fixture.get()) else {
            return;
        };
        self.ask(self.klein.current_run(&target))
            .then(move |state| {
                let Ok(state) = state else { return };
                let mut shown = self.run_shown.borrow_mut();
                let Some((at, run)) = shown.as_mut() else {
                    return;
                };
                if Some(&*at) != key.as_ref() {
                    return;
                }
                *run = state
                    .filter(|state| state.end.is_none())
                    .map(|state| state.run_id);
                let active = run.is_some();
                drop(shown);
                self.run_active.set(active);
            });
    }

    pub(crate) fn runs_heard(self, output: &RunOutput) {
        let ended = output.exit_code.is_some()
            && self
                .run_shown
                .borrow()
                .as_ref()
                .is_some_and(|(_, run)| run.as_ref() == Some(&output.run_id));
        if ended {
            self.run_active.set(false);
        }
        let to = self.run_listeners.borrow().clone();
        for listen in to {
            listen(output);
        }
    }

    pub(crate) fn check_running_projects(self) {
        if self.fixture.get() {
            return;
        }
        self.ask(self.klein.live_run_projects()).then(move |ids| {
            if let Ok(ids) = ids {
                self.running_projects
                    .set(Arc::new(ids.into_iter().collect()));
            }
        });
    }

    /// Hears what the commands of the Run panel print, for as long as the scope it is called in is there.
    pub fn on_run_output(self, heard: impl Fn(&RunOutput) + 'static) {
        let heard: std::rc::Rc<dyn Fn(&RunOutput)> = std::rc::Rc::new(heard);
        self.run_listeners.borrow_mut().push(heard.clone());
        hayai::on_cleanup(move || {
            self.run_listeners
                .borrow_mut()
                .retain(|other| !std::rc::Rc::ptr_eq(other, &heard));
        });
    }

    /// Starts a command in a folder from the Run panel.
    pub fn run_command(self, target: &DirTarget, command: &str) -> Ask<String> {
        let ask = self.ask(self.klein.run_command(target, command));
        self.run_for(async move {
            let run = ask.await?;
            self.runs_started.update(|count| *count += 1);
            self.check_running_projects();
            Ok(run)
        })
    }

    // ---- Klein Computer ----

    pub fn active_computer(self) -> Option<ChatComputerState> {
        let chat = self
            .active_tab
            .with(|tab| tab.as_ref().and_then(|tab| tab.chat_id.clone()));
        self.computer
            .with(|state| computer_for(state, chat.as_deref()).cloned())
    }

    /// The chats whose agent is using the computer: their rows carry a small screen.
    pub fn computer_chats(self) -> HashSet<String> {
        let uses = |chat: &&ChatComputerState| {
            let paired = chat
                .paired_targets
                .as_ref()
                .is_some_and(|all| !all.is_empty());
            chat.desktop.is_some() || paired || chat.busy || chat.waiting
        };
        self.computer.with(|state| {
            state
                .chats
                .iter()
                .filter(uses)
                .map(|chat| chat.chat_id.clone())
                .collect()
        })
    }

    /// The chat in front, and whether its desktop is on screen: only in the open pane, and not while Klein is hidden.
    /// `None` until the workspace is there.
    pub(crate) fn computer_followed(self) -> Option<(Option<String>, bool)> {
        let chat = self
            .active_tab
            .with(|tab| tab.as_ref().and_then(|tab| tab.chat_id.clone()));
        let desktop = self
            .active_computer()
            .is_some_and(|computer| computer.desktop.is_some());
        let front = self.active_panel.with(|panel| panel.front());
        let open = front == Some(Front::Tab(SurfaceKind::One(SingletonKind::Computer)));
        let seen = self.visible.get();
        self.booted.get().then_some((chat, desktop && open && seen))
    }

    /// The live view's frames, for the desktop that is on screen.
    pub(crate) fn watch_computer(self, chat: Option<String>, shown: bool) {
        let watch = chat.as_ref().filter(|_| shown).map(|chat| ComputerWatch {
            chat_id: chat.clone(),
            mode: ComputerWatchMode::Live,
            width: ((self.window_width.peek() * 0.42).min(460.0) * self.window_scale.peek())
                .round(),
        });
        self.klein.watch_computer(watch.as_ref(), chat.as_deref());
    }

    pub(crate) fn computer_event(self, event: ComputerEvent) {
        let to = self.computer_listeners.borrow().clone();
        for listen in to {
            listen(&event);
        }
        match event {
            ComputerEvent::State(event) => self.computer.set(Arc::new(event.state)),
            ComputerEvent::Settings(event) => {
                let next = Settings {
                    computer: event.computer,
                    ..Settings::clone(&self.settings.peek())
                };
                self.settings.set(Arc::new(next));
            }
            ComputerEvent::Show(event) => {
                let Some(tab) = self.tab_of_chat(&event.chat_id) else {
                    return;
                };
                self.activate(&tab.id);
                // `klein --computer-show`, from the bar or a notification: the desktop itself.
                let shown = self.computer.with(|state| {
                    state
                        .chats
                        .iter()
                        .any(|chat| chat.chat_id == event.chat_id && chat.desktop.is_some())
                });
                if shown {
                    self.show_panel(SingletonKind::Computer);
                }
            }
            ComputerEvent::Prompt(event) => self.computer_prompt(event.prompt),
            ComputerEvent::PromptClosed(event) => {
                self.computer_prompts
                    .borrow_mut()
                    .retain(|prompt| klein_model::timeline::computer_prompt_id(prompt) != event.id);
                let answer = TimelineItemPermissionAnswer::from(event.answer.as_str());
                self.map_tabs(|tab| {
                    let asks = tab.items.iter().any(|item| {
                        item.permission()
                            .is_some_and(|item| item.request.id == event.id)
                    });
                    asks.then(|| Tab {
                        items: klein_model::timeline::close_computer_prompt(
                            &tab.items,
                            &event.id,
                            answer.clone(),
                        ),
                        ..Tab::clone(tab)
                    })
                });
            }
            ComputerEvent::Stalled(event) => {
                self.computer_stalled.update(|stalled| match event.reason {
                    Some(reason) => {
                        stalled.insert(event.chat_id, reason);
                    }
                    None => {
                        stalled.remove(&event.chat_id);
                    }
                })
            }
            ComputerEvent::Accent(event) => self.computer_accent.set(event.color),
            // Computer use never opens the side panel on its own; the rest is for the pages that listen themselves.
            _ => {}
        }
    }

    /// Hears what Klein Computer does, for its log and its settings, while the scope it is called in is there.
    pub fn on_computer(self, heard: impl Fn(&ComputerEvent) + 'static) {
        let heard: std::rc::Rc<dyn Fn(&ComputerEvent)> = std::rc::Rc::new(heard);
        self.computer_listeners.borrow_mut().push(heard.clone());
        hayai::on_cleanup(move || {
            self.computer_listeners
                .borrow_mut()
                .retain(|other| !std::rc::Rc::ptr_eq(other, &heard));
        });
    }

    /// A card that asks before the agent goes on. The service notifies about it when its chat isn't in front.
    fn computer_prompt(self, prompt: ComputerPrompt) {
        use klein_model::timeline::{
            add_computer_prompt, computer_prompt_chat, computer_prompt_id,
        };
        {
            let mut prompts = self.computer_prompts.borrow_mut();
            let id = computer_prompt_id(&prompt);
            match prompts
                .iter_mut()
                .find(|known| computer_prompt_id(known) == id)
            {
                Some(known) => *known = prompt.clone(),
                None => prompts.push(prompt.clone()),
            }
        }
        if let Some(tab) = self.tab_of_chat(computer_prompt_chat(&prompt)) {
            self.update_tab(&tab.id, |tab| {
                tab.items = add_computer_prompt(&tab.items, &prompt)
            });
            return;
        }
        // A chat with no tab: one opens in the background, so the call is not left waiting unseen.
        let tabs = klein_model::state::place_computer_prompts(
            &self.tabs_now(),
            &[prompt],
            &self.chats.peek(),
            self.active_id().as_deref(),
            &self.pinned_projects(),
        );
        self.commit_tabs(tabs);
    }

    pub fn respond_computer(self, tab_id: &str, prompt_id: &str, answer: &PromptAnswer) {
        let said = TimelineItemPermissionAnswer::from(answer.as_str());
        self.update_tab(tab_id, |tab| {
            tab.items = klein_model::timeline::close_computer_prompt(&tab.items, prompt_id, said);
        });
        self.tell(self.klein.respond_computer(prompt_id, answer));
    }

    /// The user takes the agent's desktop over, in the panel.
    pub fn take_over_computer(self, tab_id: &str) {
        let Some(chat) = self.tab_now(tab_id).and_then(|tab| tab.chat_id.clone()) else {
            return;
        };
        self.show_panel(SingletonKind::Computer);
        self.tell(self.klein.take_over_computer(&chat));
    }

    /// From a handoff card: the desktop on the user's screen, on the workspace they are on.
    pub fn pop_out_from_card(self, tab_id: &str) {
        if let Some(chat) = self.tab_now(tab_id).and_then(|tab| tab.chat_id.clone()) {
            self.tell(self.klein.pop_out_computer(&chat, None, Some(true)));
        }
    }

    // ---- what the composer and its chat are asked for ----

    pub(crate) fn nudge(self, text: &str) -> Option<Nudge> {
        Some(Nudge {
            tab_id: self.active_id()?,
            text: text.to_owned(),
            nonce: self.next_nonce(),
        })
    }

    /// Opens the model menu of the composer in front.
    pub fn choose_model(self) {
        self.model_nudge.set(self.nudge(""));
    }

    /// Asks a side question about a chat; an empty one only opens the side chat.
    pub fn request_side(self, tab_id: &str, question: &str) {
        self.side_nudge.set(Some(Nudge {
            tab_id: tab_id.to_owned(),
            text: question.to_owned(),
            nonce: self.next_nonce(),
        }));
    }

    // ---- the checklist ----

    /// What the checklist of the chat in front goes by: its chat, or the draft it starts from.
    pub fn checklist_key(self) -> Option<String> {
        self.active_tab.with(|tab| {
            let tab = tab.as_ref()?;
            Some(
                tab.chat_id
                    .clone()
                    .unwrap_or_else(|| format!("draft:{}", tab.id)),
            )
        })
    }

    pub fn active_checklist(self) -> Option<Arc<ChatChecklist>> {
        let key = self.checklist_key()?;
        self.checklists
            .with(|lists: &HashMap<String, Arc<ChatChecklist>>| lists.get(&key).cloned())
    }

    /// The agent a checklist of this tab would go to.
    pub fn checklist_provider(self, tab: &Tab) -> Option<ProviderId> {
        if on_start_page(tab) {
            self.draft_provider(tab)
        } else {
            tab.handoff
                .as_ref()
                .map(|handoff| handoff.provider.clone())
                .or_else(|| tab.provider.clone())
        }
    }
}

/// What to call the editor a command starts: "Cursor" for `/usr/bin/cursor --wait`.
pub fn editor_name(command: &str) -> Option<String> {
    let command = command.trim_start();
    let quoted = ['"', '\''].into_iter().find_map(|quote| {
        // The closing mark may be either, as long as the first isn't left open.
        let inside = command.strip_prefix(quote)?;
        let end = inside.find(['"', '\''])?;
        (end > 0).then(|| &inside[..end])
    });
    let program = quoted.or_else(|| command.split_whitespace().next())?;
    let file = program.rsplit(['/', '\\']).next()?;
    let lower = file.to_lowercase();
    let cut = [".exe", ".cmd", ".bat"]
        .iter()
        .find(|end| lower.ends_with(**end));
    let program = cut.map_or(file, |end| &file[..file.len() - end.len()]);
    if program.is_empty() {
        return None;
    }
    let name = match program.to_lowercase().as_str() {
        "cursor" => "Cursor",
        "code" => "VS Code",
        "code-insiders" => "VS Code Insiders",
        "codium" => "VSCodium",
        "zed" | "zeditor" => "Zed",
        "windsurf" => "Windsurf",
        "subl" => "Sublime Text",
        "nvim" => "Neovim",
        "vim" | "vi" => "Vim",
        "hx" | "helix" => "Helix",
        "emacs" | "emacsclient" => "Emacs",
        "micro" => "Micro",
        "nano" => "nano",
        "kate" => "Kate",
        "idea" => "IntelliJ IDEA",
        "webstorm" => "WebStorm",
        "pycharm" => "PyCharm",
        _ => program,
    };
    Some(name.to_owned())
}
