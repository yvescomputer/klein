//! What the window shares with the service around the chats: shells, the microphone, leaving, and other computers' lists.

mod common;

use std::cell::{Cell, RefCell};
use std::rc::Rc;
use std::sync::Arc;

use common::*;
use klein_app::{DictationPhase, Microphone, Recording, RemoteView, SendHow, Shell, ShellEnd};
use klein_model::panel_surfaces::{PanelAction, SingletonKind};
use klein_model::state::draft_tab;
use klein_model::tab::Tab;
use klein_wire::{ChatSummary, FakeBridge, Payload, Project, RemoteWorkspaceSnapshot};
use serde_json::{Value, json};

/// Answers the calls of `machines:call`, and holds its reads.
fn shells(service: &FakeBridge) {
    service.hold("machines:call");
}

fn shell_calls(world: &World, method: &str) -> Vec<Value> {
    let heard = world.service.heard_on("machines:call");
    heard
        .into_iter()
        .filter(|args| args[0] == method)
        .map(|mut args| args.remove(1))
        .collect()
}

type Printed = Rc<RefCell<Vec<String>>>;

fn open_shell(world: &mut World) -> (Shell, Printed, Rc<RefCell<Vec<Box<dyn FnOnce()>>>>) {
    let (printed, behind) = (Printed::default(), Rc::new(RefCell::new(Vec::new())));
    world
        .app
        .panel_action(&PanelAction::Show(SingletonKind::Run), None);
    world.turn();
    // Whatever asked before the shell did is answered with nothing.
    while world.allow("machines:call", &Value::Null) {}
    let (to, waits) = (printed.clone(), behind.clone());
    let write = Rc::new(move |text: &str, shown: Box<dyn FnOnce()>| {
        to.borrow_mut().push(text.to_owned());
        waits.borrow_mut().push(shown);
    });
    let shell = world.app.open_shell("t1", 80, 24, write).unwrap();
    world.allow(
        "machines:call",
        &json!({ "id": "sh", "shell": "zsh", "cwd": "/home/you/atlas" }),
    );
    world.turn();
    (shell, printed, behind)
}

fn world_with_shells() -> World {
    let service = service(&workspace());
    shells(&service);
    World::with(service, klein_app::Keep::in_memory())
}

#[test]
fn a_shell_prints_takes_what_is_typed_and_ends() {
    let mut world = world_with_shells();
    let (shell, printed, behind) = open_shell(&mut world);
    assert_eq!(shell.opened().unwrap().shell, "zsh");
    assert_eq!(shell_calls(&world, "terminal.read").len(), 1);
    world.allow("machines:call", &json!({ "data": "$ " }));
    world.turn();
    assert_eq!(*printed.borrow(), ["$ "]);
    // A screen that is behind holds the next read up.
    assert_eq!(shell_calls(&world, "terminal.read").len(), 1);
    let shown = behind.borrow_mut().pop().unwrap();
    shown();
    world.turn();
    assert_eq!(shell_calls(&world, "terminal.read").len(), 2);

    // The read stays out while keys go; the ones typed meanwhile go together.
    for key in ["l", "s", "\r"] {
        shell.input(key);
    }
    world.turn();
    assert_eq!(
        shell_calls(&world, "terminal.write"),
        [json!({ "id": "sh", "data": "l" })]
    );
    world.allow("machines:call", &json!({ "data": "bye", "exitCode": 0 }));
    world.allow("machines:call", &Value::Null);
    world.turn();
    let shown = behind.borrow_mut().pop().unwrap();
    shown();
    world.turn();
    assert_eq!(shell.end(), Some(ShellEnd::Exited(0.0)));
}

#[test]
fn a_shell_goes_with_its_tab_in_the_panel() {
    let mut world = world_with_shells();
    let (shell, ..) = open_shell(&mut world);
    assert!(world.app.shell("t1").is_some_and(|own| own == shell));
    // Out of sight it goes on.
    world.app.activate("t2");
    world.turn();
    assert!(world.app.shell("t1").is_some());
    let id = world.app.panel(Some("t1")).active.clone().unwrap();
    world
        .app
        .panel_action(&PanelAction::CloseSurface(id), Some("t1"));
    world.turn();
    assert!(world.app.shell("t1").is_none());
    assert_eq!(
        shell_calls(&world, "terminal.close"),
        [json!({ "id": "sh" })]
    );
}

struct Voice(Vec<f32>);

impl Recording for Voice {
    fn finish(self: Box<Self>) -> Result<Vec<f32>, String> {
        Ok(self.0)
    }

    fn level(&self) -> f32 {
        0.5
    }
}

struct Desk;

impl Microphone for Desk {
    fn open(&self, opened: Box<dyn FnOnce(Result<Box<dyn Recording>, String>)>) {
        opened(Ok(Box::new(Voice(vec![0.25; 1_600]))));
    }
}

#[test]
fn what_is_said_goes_into_the_draft() {
    let mut world = World::new();
    world
        .service
        .answer("dictation:prepare", &Value::Null)
        .answer("dictation:transcribe", " Fix the header ");
    let said = Rc::new(RefCell::new(String::new()));
    let insert = |to: &Rc<RefCell<String>>| {
        let to = to.clone();
        move |_, text: String| *to.borrow_mut() = text
    };
    // There is none until the window brings one.
    world.app.start_dictation("t1", insert(&said));
    world.turn();
    assert!(
        world
            .app
            .dictation
            .peek()
            .error
            .unwrap()
            .starts_with("Couldn't access the microphone.")
    );

    world.app.set_microphone(Rc::new(Desk));
    world.app.start_dictation("t1", insert(&said));
    world.turn();
    assert_eq!(world.app.dictation.peek().phase, DictationPhase::Recording);
    assert_eq!(world.app.dictation_level(), 0.5);
    world.app.finish_dictation();
    assert_eq!(
        world.app.dictation.peek().phase,
        DictationPhase::Transcribing
    );
    world.turn();
    assert_eq!(*said.borrow(), "Fix the header");
    assert_eq!(world.app.dictation.peek().phase, DictationPhase::Idle);

    // Thrown away, a late result reaches nobody.
    said.borrow_mut().clear();
    world.app.start_dictation("t1", insert(&said));
    world.turn();
    world.service.hold("dictation:transcribe");
    world.app.finish_dictation();
    world.app.cancel_dictation();
    world.allow("dictation:transcribe", &json!("Too late"));
    world.turn();
    assert!(said.borrow().is_empty());
}

#[test]
fn everything_is_saved_before_the_window_goes() {
    let mut world = World::new();
    world.app.send("t1", says("Go"), SendHow::default());
    world.turn();
    world.service.hold("settings:patch");
    world.app.set_setting("editorCommand", "code");
    world.app.activate("t2");
    let done = Rc::new(Cell::new(false));
    let to = done.clone();
    world.app.flush().then(move |_| to.set(true));
    world.turn();
    assert!(!done.get());
    assert_eq!(
        world.service.heard_on("settings:patch")[0][0],
        json!({ "editorCommand": "code" })
    );
    assert_eq!(
        world.service.heard_on("layout:save").last().unwrap()[0]["activeTabId"],
        "t2"
    );
    world.allow("settings:patch", &workspace()["settings"]);
    world.turn();
    assert!(done.get());
}

#[test]
fn the_next_window_gets_the_tabs_as_they_are() {
    let mut world = World::new();
    world.event("s-c1", json!({ "type": "turn.started", "turnId": "t" }));
    world.events(
        "s-c1",
        ["One", " two", " three"]
            .map(|text| json!({ "type": "message.delta", "turnId": "t", "text": text })),
    );
    world
        .service
        .emit_payload("klein:snapshot", Payload::of("ask"));
    world.turn();
    let heard = world.service.heard();
    let answer = heard
        .iter()
        .find(|call| call.channel == "app:snapshot")
        .unwrap();
    let handed = answer.args.values[1].as_array().unwrap().clone();
    assert_eq!(handed.len(), 2);
    assert!(handed[0].to_string().contains("One two three"));

    // Which opens on them without reading any history again.
    let mut start = workspace();
    start["warmTabs"] = json!(handed);
    drop(world);
    let world = World::of(&start);
    assert_eq!(world.rows("t1").last().unwrap(), "assistant: One two three");
    assert!(world.tab("t1").running);
}

fn read<T: serde::de::DeserializeOwned>(value: Value) -> T {
    serde_json::from_value(value).unwrap()
}

fn sample() -> RemoteWorkspaceSnapshot {
    let session = |id: &str, title: &str, at: f64, more: Value| {
        let mut all = json!({
            "sessionId": id, "provider": "claude", "status": "ended", "resumable": true, "createdAt": 50, "updatedAt": at,
            "cwd": "/home/you/dev/klein", "projectName": "klein", "title": title,
        });
        all.as_object_mut()
            .unwrap()
            .extend(more.as_object().unwrap().clone());
        all
    };
    read(json!({
        "connectionId": "srv", "projects": [{ "name": "klein", "path": "/home/you/dev/klein" }, { "name": "empty-repo", "path": "/home/you/dev/empty-repo" }],
        "sessions": [
            session("s-live", "Working thread", 300.0, json!({ "provider": "codex", "status": "live", "busy": true, "pendingPermissions": 1 })),
            session("s-saved", "Saved thread", 200.0, json!({ "pinned": true })),
            session("s-archived", "Archived thread", 90.0, json!({ "archived": true })),
        ],
    }))
}

fn view(
    projects: &[Project],
    chats: &[ChatSummary],
    tabs: &[Arc<Tab>],
    map: &[(&str, &str)],
) -> RemoteView {
    let map = map
        .iter()
        .map(|(from, to)| ((*from).to_owned(), (*to).to_owned()))
        .collect();
    klein_app::remote_workspace_view("srv", Some(&sample()), projects, chats, tabs, &map)
}

fn on_server(chat_id: &str, project_id: &str, title: &str) -> Value {
    let mut all = chat(chat_id, project_id, title, 0.0);
    all["connectionId"] = json!("srv");
    all["updatedAt"] = json!(250);
    all
}

#[test]
fn a_computers_folders_and_sessions_are_projects_chats_and_tabs() {
    let local: Project = read(project("mine", "mine"));
    let view = view(
        &[local],
        &[read(chat("c", "mine", "Local chat", 0.0))],
        &[Arc::new(draft_tab("mine", "local"))],
        &[],
    );
    let names: Vec<&str> = view
        .projects
        .iter()
        .map(|project| project.name.as_str())
        .collect();
    assert_eq!(names, ["klein", "empty-repo"]);
    assert!(
        view.projects
            .iter()
            .all(|project| project.id.starts_with("remote-proj:"))
    );
    let titles: Vec<&str> = view.chats.iter().map(|chat| chat.title.as_str()).collect();
    assert_eq!(
        titles,
        ["Saved thread", "Working thread", "Archived thread"]
    );
    let rows: Vec<&str> = view
        .sidebar_tabs
        .iter()
        .map(|tab| tab.title.as_str())
        .collect();
    assert_eq!(rows, ["Working thread", "Saved thread"]);
    let live = &view.sidebar_tabs[0];
    assert!(live.running);
    assert_eq!(live.items.len(), 1);
    assert_eq!(view.session_by_tab[&live.id], "s-live");
    assert_eq!(
        view.session_by_chat[live.chat_id.as_ref().unwrap()],
        "s-live"
    );
}

#[test]
fn a_session_saved_here_before_is_known_again() {
    let mut kept = on_server("adopted", "p", "Earlier title");
    kept["hostedSessionId"] = json!("s-live");
    let view = view(&[], &[read(kept)], &[], &[]);
    assert_eq!(view.chats.len(), 3);
    assert_eq!(view.session_by_chat["adopted"], "s-live");
    assert_eq!(view.sidebar_tabs[0].chat_id.as_deref(), Some("adopted"));
}

#[test]
fn an_open_session_has_one_row_and_its_own_project() {
    let mut own = project("proj-1", "klein");
    own["path"] = json!("/home/you/dev/klein");
    own["connectionId"] = json!("srv");
    let open = Arc::new(Tab {
        id: "open".to_owned(),
        chat_id: Some("chat-1".to_owned()),
        session_id: Some("s-live".to_owned()),
        status: klein_wire::TabStatus::Live,
        title: "Working thread".to_owned(),
        ..draft_tab("proj-1", "srv")
    });
    let view = view(
        &[read(own)],
        &[read(on_server("chat-1", "proj-1", "Working thread"))],
        &[open],
        &[("srv:s-live", "chat-1")],
    );
    assert!(
        view.projects
            .iter()
            .any(|project| project.id == "proj-1" && project.path == "/home/you/dev/klein")
    );
    assert_eq!(
        view.sidebar_tabs
            .iter()
            .filter(|tab| tab.title == "Working thread")
            .count(),
        1
    );
    assert_eq!(view.sidebar_tabs[0].id, "open");
    assert!(!view.session_by_tab.contains_key("open"));
}
