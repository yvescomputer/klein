//! What can be done with a chat or a project, and the list's own menus.

use std::collections::HashMap;

use hayai::*;
use klein_app::App;
use klein_kit::{At, Entry, Menu, MenuItem, Swatch};
use klein_model::chat_sort::open_providers;
use klein_model::shared::ipc::{LOCAL_CONNECTION_ID, NO_PROJECT};
use klein_model::shelves::Destination;
use klein_model::tab_sidebar::agent_menu;
use klein_wire::{ChatFilter, ConnectionInfoKind, MenuCommand, Project, ProjectColor};

use crate::base::*;
use crate::row::snooze_label;

/// Opens the menus the app asks for and closes them when it has no more use for them. One of each is open at most.
pub fn watch(ui: Ui) {
    let app = ui.app;
    follow(move || app.tab_menu.get(), move |menu| {
        let entries = match &menu.saved_chat_id {
            Some(chat) => saved_chat(ui, &menu.tab_id, chat),
            None => open_tab(ui, &menu.tab_id),
        };
        let menu = menu.clone();
        entries.map(|entries| {
            Menu::new(At::Point(menu.x as f32, menu.y as f32), entries).keyboard(menu.keyboard).on_close(move || {
                // Opening another closes this one, which must not take the new one with it.
                if app.tab_menu.peek().as_ref() == Some(&menu) {
                    app.tab_menu.set(None);
                }
            })
        })
    });
    follow(move || app.project_menu.get(), move |menu| {
        let menu = menu.clone();
        project(ui, &menu.project_id).map(|(entries, colors)| {
            Menu::new(At::Point(menu.x as f32, menu.y as f32), entries).swatches(colors).keyboard(true).on_close(move || {
                if app.project_menu.peek().as_ref() == Some(&menu) {
                    app.project_menu.set(None);
                }
            })
        })
    });
}

fn follow<T: Clone + PartialEq + 'static>(asked: impl Fn() -> Option<T> + 'static, build: impl Fn(&T) -> Option<Menu> + 'static) {
    let asked = memo(asked);
    let open = std::rc::Rc::new(std::cell::Cell::new(None::<Overlay>));
    let now = open.clone();
    effect(move || {
        let asked = asked.get();
        untrack(|| {
            if let Some(old) = now.take() {
                old.close();
            }
            if let Some(menu) = asked.and_then(|asked| build(&asked)) {
                now.set(Some(menu.open()));
            }
        });
    });
    on_cleanup(move || if let Some(old) = open.take() { old.close() });
}

fn item(label: impl Into<String>, act: impl Fn() + 'static) -> MenuItem {
    MenuItem::new(label, act)
}

/// Snooze, or the way back from it, and Archive. Nothing for a page that isn't a chat yet.
fn shelving(ui: Ui, id: &str) -> Vec<Entry> {
    let app = ui.app;
    let list = app.list.peek();
    let Some(tab) = list.all.iter().find(|tab| tab.id == id).filter(|tab| tab.chat_id.is_some()) else { return vec![] };
    let mut all = vec![];
    let go = |to: Destination| {
        let id = id.to_owned();
        move || app.move_row(&id, to)
    };
    if !list.shelves.nested(tab) {
        all.push(if list.shelves.shelf_by_id.get(id) == Some(&klein_model::sidebar_shelves::Shelf::Snoozed) {
            item("Wake", go(Destination::Active)).into()
        } else {
            item(snooze_label(ui), go(Destination::Snoozed)).disabled(!app.can_move_row(id, Destination::Snoozed)).into()
        });
    }
    let own = id.to_owned();
    let archive = item("Archive chat", move || _ = app.archive_row(&own)).disabled(!app.can_move_row(id, Destination::Archived));
    all.push(if is_active(app, id) { archive.hint(app.keys(&MenuCommand::CloseTab)) } else { archive }.into());
    all
}

fn is_active(app: App, id: &str) -> bool {
    app.active_tab_id.peek().as_deref() == Some(id)
}

/// There is another computer a chat could go on at.
fn elsewhere(app: App) -> bool {
    app.connections.with_peek(|all| all.iter().any(|entry| entry.kind == ConnectionInfoKind::Remote))
}

fn saved_chat(ui: Ui, row: &str, chat: &str) -> Option<Vec<Entry>> {
    let app = ui.app;
    let chat = app.chats.peek().iter().find(|entry| entry.id == chat)?.clone();
    let (id, row) = (chat.id.clone(), row.to_owned());
    let mut all: Vec<Entry> = vec![{
        let chat = chat.clone();
        item("Open chat", move || app.scoped_resume(&chat)).into()
    }];
    if chat.project_id != NO_PROJECT && elsewhere(app) {
        let id = id.clone();
        all.push(item("Move to another computer…", move || app.show_move_chat(&id)).into());
    }
    let pinned = chat.pinned == Some(true);
    let own = id.clone();
    all.push(item(if pinned { "Unpin chat" } else { "Pin chat" }, move || app.pin_chat(&own, !pinned)).into());
    let (own, at) = (id.clone(), row.clone());
    all.push(item("Mark as unread", move || app.mark_chat_unread(&at, Some(&own))).into());
    all.push(item("Rename…", move || app.ask_chat_name(&id)).into());
    let shelving = shelving(ui, &row);
    if !shelving.is_empty() {
        all.push(Entry::Separator);
        all.extend(shelving);
    }
    Some(all)
}

fn open_tab(ui: Ui, id: &str) -> Option<Vec<Entry>> {
    let app = ui.app;
    // None for a session of another computer that isn't open here: there is no chat to do any of this to.
    let tab = app.tab_now(id)?;
    let active = is_active(app, id);
    let hinted = |item: MenuItem, command: MenuCommand| if active { item.hint(app.keys(&command)) } else { item };
    let own = || id.to_owned();
    let project = tab.project_id.clone();
    let mut all: Vec<Entry> = vec![item("New chat", move || app.new_tab(Some(&project))).into()];
    if let Some(chat) = tab.chat_id.clone().filter(|_| tab.project_id != NO_PROJECT && elsewhere(app)) {
        all.push(item("Move to another computer…", move || app.show_move_chat(&chat)).into());
    }
    let at = own();
    all.push(hinted(item(if tab.is_pinned() { "Unpin chat" } else { "Pin chat" }, move || app.toggle_pin_tab(&at)), MenuCommand::PinChat).into());
    if let Some(chat) = tab.chat_id.clone() {
        let at = own();
        all.push(item("Mark as unread", move || app.mark_chat_unread(&at, None)).disabled(tab.unread || tab.running).into());
        let watched = app.watched.with_peek(|watched| watched.has(&chat));
        let asks = app.settings.with_peek(|settings| settings.notifications && !settings.notify_finished);
        if asks && (tab.running || watched) {
            let chat = chat.clone();
            all.push(item("Tell me when it’s done", move || app.notify_when_done(&chat, !watched)).checked(watched).into());
        }
        if tab.started_by.is_some() {
            let at = own();
            all.push(item("Move to top level", move || app.promote_tab(&at)).into());
        }
        if app.has_subthreads(id) {
            let open = app.open_threads.with_peek(|open| open.contains(&chat));
            let chat = chat.clone();
            all.push(item(if open { "Collapse subthreads" } else { "Expand subthreads" }, move || app.toggle_subthreads(&chat)).into());
        }
        all.push(item("Rename…", move || app.ask_chat_name(&chat)).into());
    } else {
        if tab.started_by.is_some() {
            let at = own();
            all.push(item("Move to top level", move || app.promote_tab(&at)).into());
        }
        all.push(item("Rename…", || ()).disabled(true).into());
    }
    all.push(Entry::Separator);
    let shelving = shelving(ui, id);
    if shelving.is_empty() {
        let at = own();
        all.push(hinted(item("Discard draft", move || app.close_page(&at)), MenuCommand::CloseTab).into());
    }
    all.extend(shelving);
    Some(all)
}

const COLORS: [ProjectColor; 7] = [
    ProjectColor::Blue, ProjectColor::Violet, ProjectColor::Teal, ProjectColor::Green, ProjectColor::Amber, ProjectColor::Rose, ProjectColor::Slate,
];

fn project(ui: Ui, id: &str) -> Option<(Vec<Entry>, Vec<Swatch>)> {
    let app = ui.app;
    let project: Project = app.projects.with_peek(|all| all.iter().find(|project| project.id == id).cloned())?;
    let own = || id.to_owned();
    let pinned = project.pinned == Some(true);
    let folded = app.collapsed.with_peek(|folded| folded.contains(id));
    let step = |label: &str, up: bool| {
        let at = own();
        item(label, move || app.step_project(&at, up)).disabled(app.project_beside(id, up).is_none())
    };
    let (new, pin, set, rename, fold, archive, remove) = (own(), own(), own(), own(), own(), own(), own());
    let entries = vec![
        item("New chat here", move || app.new_tab(Some(&new))).into(),
        item(if pinned { "Unpin project" } else { "Pin project" }, move || app.toggle_pin_project(&pin)).into(),
        item("Project settings…", move || app.open_project_settings(&set)).into(),
        item("Rename project…", move || app.ask_project_name(&rename)).into(),
        item(if folded { "Expand group" } else { "Collapse group" }, move || app.toggle_collapse(&fold)).into(),
        step("Move up", true).into(),
        step("Move down", false).into(),
        Entry::Separator,
        item("Archive these chats", move || app.archive_project_chats(&archive)).into(),
        Entry::Separator,
        item("Remove project", move || app.remove_project(&remove)).into(),
    ];
    let swatches = COLORS.into_iter().map(|color| {
        let (at, chosen) = (own(), color.clone());
        Swatch { name: color.as_str().to_owned(), color: project_color(&color), selected: color == project.color, act: std::rc::Rc::new(move || app.recolor_project(&at, &chosen)) }
    });
    Some((entries, swatches.collect()))
}

// ---- the list's own ----

/// The projects that head a group, with their paths where two have one name.
pub fn heads(app: App) -> Vec<(Project, bool)> {
    let projects = app.scoped_projects();
    let heads: Vec<Project> = projects.iter().filter(|project| klein_model::project_groups::group_of(&project.id) == project.id).cloned().collect();
    let mut names: HashMap<String, usize> = HashMap::new();
    for head in &heads {
        *names.entry(head.name.clone()).or_default() += 1;
    }
    heads.into_iter().map(|head| (head.clone(), names[&head.name] > 1)).collect()
}

fn named(project: &Project, twice: bool, act: impl Fn() + 'static) -> MenuItem {
    let item = item(project.name.clone(), act);
    if twice { item.hint(project.path.clone()) } else { item }
}

/// Where a new chat goes, from a right click on New chat.
pub fn new_chat_in(app: App) -> Vec<Entry> {
    let mut all = vec![Entry::Heading("New chat in".into())];
    if app.workspace_scope.peek() == LOCAL_CONNECTION_ID {
        all.push(item("No project", move || app.scoped_new_tab(Some(NO_PROJECT))).into());
    }
    for (project, twice) in heads(app) {
        let id = project.id.clone();
        all.push(named(&project, twice, move || app.scoped_new_tab(Some(&id))).into());
    }
    all.push(Entry::Separator);
    all.push(item("Open folder…", move || app.scoped_add_project()).into());
    all
}

/// What the list shows. `scope` opens the choice of one project. Empty while there is nothing to choose.
pub fn filters(app: App, projects_open: bool, scope: impl Fn() + 'static) -> Vec<Entry> {
    let filter = app.chat_filter.get();
    let providers = app.list.with(|list| open_providers(&list.all));
    let mut all: Vec<Entry> = vec![];
    let agents = agent_menu(&filter, &providers);
    if !agents.is_empty() {
        all.push(Entry::Heading("Agent".into()));
        all.extend(agents.into_iter().map(|agent| Entry::from(item(agent.label, move || app.filter_list(agent.filter.clone())).checked(agent.checked))));
    }
    let heads = heads(app);
    if heads.len() > 1 {
        let chosen = app.list_scope.get();
        let name = heads.iter().find(|head| Some(&head.0.id) == chosen.as_ref()).map(|head| head.0.name.clone());
        all.push(Entry::Heading("Project".into()));
        all.push(item("Every project", move || app.scope_list(None)).checked(name.is_none()).into());
        let one = item("Only one…", scope).checked(name.is_some());
        all.push(match name { Some(name) => one.hint(name), None => one }.into());
    }
    if projects_open {
        if !all.is_empty() {
            all.push(Entry::Separator);
        }
        let idle = !filter.idle_projects;
        all.push(item("Projects without chats", move || app.filter_list(ChatFilter { idle_projects: idle, ..filter.clone() })).checked(!idle).into());
    }
    all
}

pub fn only_from(app: App) -> Vec<Entry> {
    let chosen = app.list_scope.peek();
    let mut all = vec![
        Entry::Heading("Only from".into()),
        item("All projects", move || app.scope_list(None)).checked(chosen.is_none()).into(),
    ];
    for (project, twice) in heads(app) {
        let id = project.id.clone();
        let on = chosen.as_ref() == Some(&id);
        all.push(named(&project, twice, move || app.scope_list(Some(&id))).checked(on).into());
    }
    all
}
