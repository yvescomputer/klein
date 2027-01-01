//! The side panel of a chat: its tabs, what each of them shows, and the launcher.

mod checklist;
mod file_view;
mod files;
mod launcher;
mod merge;
mod parts;
mod remote;
mod resizer;
mod review;
mod run;
mod shell;
mod side_chat;

use std::rc::Rc;

use hayai::*;
use klein_app::{App, run_folder};
use klein_kit::MenuItem;
use klein_look::icons;
use klein_model::panel_surfaces::{PanelAction, SingletonKind, Surface, SurfaceKind};
use klein_wire::PanelBrowserAction;

pub use merge::{MergeActions, merge_card};
pub use review::{RowActions, file_row};
pub use remote::link_changes;
pub use side_chat::{SideHooks, side_chat};

use launcher::{Choice, Launcher};
use parts::*;

fn local(app: App) -> bool {
    app.active_tab.with(|tab| tab.as_ref().is_some_and(|tab| tab.local))
}
/// Whether there is a folder to work in, here or on another computer.
fn reachable(app: App) -> bool {
    target(app).is_some() || app.elsewhere().is_some()
}
fn target(app: App) -> Option<klein_wire::DirTarget> {
    app.active_target().filter(|_| !app.no_folder())
}
/// The worktree the chat works in when it isn't one of the project's own repository.
fn copy_of(app: App) -> Option<String> {
    app.active_tab.with(|tab| tab.as_ref().and_then(|tab| tab.execution.as_ref().map(|execution| execution.id.clone())))
}
fn has_checklist(app: App) -> bool {
    app.active_tab.with(Option::is_some)
}
/// The chat has had a run of many agents.
fn has_workflow(app: App) -> bool {
    app.panel_status().workflow.is_some()
}
fn has_computer(app: App) -> bool {
    app.active_computer().is_some()
}
fn has_document(app: App) -> bool {
    local(app) || app.document().is_some()
}
fn available(app: App, surface: &Surface) -> bool {
    match surface {
        Surface::One(SingletonKind::Checklist) => has_checklist(app),
        Surface::One(SingletonKind::Workflow) => has_workflow(app),
        Surface::One(SingletonKind::Computer) => has_computer(app),
        Surface::One(SingletonKind::Document) => has_document(app),
        Surface::File { .. } => target(app).is_some(),
        _ => true,
    }
}
fn unreachable(app: App) -> &'static str {
    if app.no_folder() { "Pick a folder for this chat first." } else { "This works once the chat has started on the other computer." }
}
fn unreviewable(app: App) -> String {
    match app.elsewhere() {
        None => unreachable(app).to_owned(),
        Some(at) => format!("This chat works right in its folder on {}. Ask the agent, or run git in Terminal, to see its changes.", at.label),
    }
}

fn choices(app: App) -> Vec<Choice> {
    let show = |kind: SingletonKind| Rc::new(move || app.panel_action(&PanelAction::Show(kind), None));
    let open = |kind: SingletonKind| app.active_panel.with(|panel| panel.surfaces.iter().any(|surface| surface.kind() == SurfaceKind::One(kind)));
    let choice = |kind: SingletonKind, label, what_for, icon, letter, available| Choice {
        key: kind.as_str(), label, what_for, icon, letter, available, open: open(kind), act: show(kind),
    };
    use SingletonKind::*;
    let reach = reachable(app);
    vec![
        choice(Review, "Changes", "Review, commit and ship", icons::GIT_COMPARE_ARROWS, "C", target(app).is_some() || copy_of(app).is_some()),
        choice(Run, "Terminal", "Run a shell in this folder", icons::TERMINAL, "T", reach),
        choice(Files, "Files", "Browse and read the folder", icons::FOLDER_TREE, "F", reach),
        Choice {
            key: "browser",
            label: "Browser",
            what_for: "A web page beside the chat",
            icon: icons::GLOBE2,
            letter: "B",
            available: true,
            open: false,
            act: Rc::new(move || app.panel_action(&PanelAction::OpenBrowser { url: None, reuse: false }, None)),
        },
        choice(Checklist, "Checklist", "The chat's steps", icons::LIST_CHECKS, "L", has_checklist(app)),
        choice(Workflow, app.panel_status().workflow.map_or("Workflow", |run| run.0), "The agents of a run, and what each does", icons::WORKFLOW, "W", has_workflow(app)),
        choice(Document, "Document", "PDFs and HTML beside the chat", icons::BOOK_OPEN, "D", has_document(app)),
        choice(Computer, "Computer", "Watch the agent's desktop", icons::MONITOR, "M", has_computer(app)),
    ]
}

/// What tells contents apart: a tab of another folder, or of a chat on another computer, is built anew.
fn key_of(app: App, surface: &Surface) -> String {
    let id = surface.id();
    let tab = app.active_tab.get();
    let tab_id = tab.as_ref().map(|tab| tab.id.clone()).unwrap_or_default();
    let folder = target(app).zip(tab.as_ref()).map(|(target, tab)| run_folder(&target, tab));
    let place = || match (&folder, app.elsewhere()) {
        (Some(folder), _) => folder.clone(),
        (None, Some(at)) => format!("{}:{}", at.connection_id, at.chat_id),
        (None, None) => unreachable(app).to_owned(),
    };
    match surface {
        Surface::One(SingletonKind::Review) => match copy_of(app) {
            Some(copy) => format!("{id}:copy:{copy}"),
            None => format!("{id}:{}", place()),
        },
        // A chat has a shell of its own.
        Surface::One(SingletonKind::Run) => format!("{id}:{tab_id}:{}", place()),
        Surface::One(SingletonKind::Files) | Surface::File { .. } => format!("{id}:{}", place()),
        Surface::One(_) => format!("{id}:{tab_id}"),
        Surface::Browser { .. } => id.to_owned(),
    }
}

fn content(app: App, surface: &Surface) -> El {
    untrack(|| {
        let (target, elsewhere) = (target(app), app.elsewhere());
        let tab = app.active_tab.peek();
        let tab_id = tab.as_ref().map(|tab| tab.id.clone()).unwrap_or_default();
        let needs = || empty(unreachable(app));
        match surface {
            Surface::One(SingletonKind::Review) => match (copy_of(app), target) {
                (Some(copy), _) => remote::worktree_changes(app, copy),
                (None, Some(target)) => review::review(app, target, tab.and_then(|tab| tab.worktree.clone())),
                (None, None) => empty(unreviewable(app)),
            },
            Surface::One(SingletonKind::Run) => match (target, elsewhere) {
                (Some(target), _) => run::run(app, target, tab_id),
                (None, Some(_)) => klein_panes::surface(app, "run"),
                (None, None) => needs(),
            },
            Surface::One(SingletonKind::Files) => match (target, elsewhere) {
                (Some(target), _) => files::files(app, target),
                (None, Some(at)) => remote::remote_files(app, at.chat_id),
                (None, None) => needs(),
            },
            Surface::File { id, path, .. } => match target {
                Some(target) => file_view::file_view(app, target, id.clone(), path.clone()),
                None => needs(),
            },
            Surface::One(SingletonKind::Checklist) => checklist::checklist(app),
            Surface::One(SingletonKind::Workflow) => klein_thread::workflow_panel(app, &tab_id),
            Surface::One(SingletonKind::Document | SingletonKind::Computer) | Surface::Browser { .. } => klein_panes::surface(app, surface.id()),
        }
    })
}

fn menu_of(app: App, surface: &Surface) -> Vec<MenuItem> {
    match surface {
        Surface::Browser { id, url, .. } => {
            let (id, url) = (id.clone(), url.clone());
            vec![
                MenuItem::new("Open in your browser", move || _ = app.panel_browser_act(&id, &PanelBrowserAction::External, None)),
                MenuItem::new("Duplicate", move || app.panel_action(&PanelAction::OpenBrowser { url: Some(url.clone()), reuse: false }, None)),
            ]
        }
        Surface::File { path, .. } => {
            let path = path.clone();
            vec![MenuItem::new("Open in editor", move || app.open_active_file(Some(&path)))]
        }
        Surface::One(_) => vec![],
    }
}

/// Whether a field has the keyboard and something is written in it.
fn in_written_field() -> bool {
    focused_field().is_some_and(|field| !field.editing().buffer().text().is_empty())
}

/// The panel, as the last column of the window: it takes its room there, or lies over what is beside it.
pub fn side_panel(app: App) -> El {
    let launcher = Launcher {
        choices: Rc::new(move || choices(app)),
        target: Rc::new(move || target(app)),
        browse: Rc::new(move |address| app.panel_action(&PanelAction::OpenBrowser { url: Some(address.to_owned()), reuse: false }, None)),
        open_file: Rc::new(move |path| app.panel_action(&PanelAction::OpenFile { path: path.to_owned(), keep: true }, None)),
        run: Rc::new(move |command| app.run_in_panel(command)),
    };
    shell::shell(app, shell::Parts {
        launcher,
        available: Rc::new(move |surface| available(app, surface)),
        key: Rc::new(move |surface| key_of(app, surface)),
        render: Rc::new(move |surface, _front| content(app, surface)),
        menu: Rc::new(move |surface| menu_of(app, surface)),
    })
}
