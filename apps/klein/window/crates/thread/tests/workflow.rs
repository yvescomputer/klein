//! Runs of many agents, in the thread and beside it, and the files of a chat on another computer. As
//! `workflows.test.tsx` and `remote-file-links.test.tsx`.

#[path = "../../app/tests/common/mod.rs"]
mod common;

use common::*;
use hayai::{testing::TestApp, *};
use klein_app::{App, Keep};
use klein_model::workflows::WorkflowPick;
use klein_wire::Payload;
use serde_json::{Value, json};
use std::{cell::Cell, rc::Rc};

fn page(app: App) -> El {
    klein_look::install();
    app.composer_room.set(128.0);
    row().fill().children([
        col().grow().dynamic(move || app.active_tab_id.get().map(|tab| klein_thread::transcript(app, &tab).fill()).into_iter().collect()),
        col().w(460.0).role(Role::Group).label("Beside").dynamic(move || app.active_tab_id.get().map(|tab| klein_thread::workflow_panel(app, &tab)).into_iter().collect()),
    ])
}

/// The demo with a run of this agent, in the thread and beside it.
fn demo(run: &'static str) -> (TestApp, App) {
    let picked = Rc::new(Cell::new(None::<App>));
    let slot = picked.clone();
    let mut window = TestApp::new(1440.0, 900.0, move || {
        let app = App::demo_with(None, Some(run));
        slot.set(Some(app));
        page(app)
    });
    window.advance_ms(600);
    (window, picked.get().unwrap())
}

/// The agents listed in the thread, or beside it.
fn listed(window: &TestApp, beside: bool) -> Vec<(String, El)> {
    let edge = window.get_role(Role::Group, "Beside").bounds().x;
    let rows = window.elements().into_iter().filter(|el| el.role == Role::Button && el.bounds.h == 28.0 && (el.bounds.x >= edge - 1.0) == beside);
    rows.filter(|el| el.name.starts_with('@')).map(|el| (el.name.split(' ').next().unwrap().to_owned(), el.el)).collect()
}
fn names(window: &TestApp, beside: bool) -> Vec<String> {
    listed(window, beside).into_iter().map(|row| row.0).collect()
}
fn picked(window: &TestApp) -> Vec<String> {
    listed(window, true).into_iter().filter(|row| window.semantics(row.1).checked == Some(true)).map(|row| row.0).collect()
}

#[test]
fn a_run_shows_who_is_at_work_everyone_once_opened_and_each_in_the_side_panel() {
    let (mut window, app) = demo("antigravity");
    assert_eq!(names(&window, false), ["@renderer", "@api-tests", "@verifier"]);
    assert!(window.elements().iter().filter(|el| el.role == Role::Image && el.name == "1 done, 3 running, 1 waiting").count() == 2, "{}", window.tree());
    window.assert_accessible();
    window.click(listed(&window, false)[0].1);
    assert_eq!(app.workflow_pick.peek(), Some(WorkflowPick { run: "fixture-run".to_owned(), agent: Some("fixture-run:1".to_owned()) }));
    let head = window.get_role(Role::Button, "Port the notebook exporter");
    assert_eq!(window.semantics(head).expanded, Some(false));
    window.click(head);
    window.advance_ms(600);
    assert_eq!(window.semantics(head).expanded, Some(true));
    assert_eq!(names(&window, false), ["@parser", "@renderer", "@api-tests", "@docs", "@verifier"]);
    window.click(window.get_role(Role::Button, "Open in the side panel"));
    assert_eq!(app.workflow_pick.peek(), Some(WorkflowPick { run: "fixture-run".to_owned(), agent: None }));
}

#[test]
fn beside_the_chat_are_the_task_and_steps_of_the_picked_agent_and_the_board_without_the_briefs() {
    let (mut window, app) = demo("antigravity");
    assert_eq!(picked(&window), ["@renderer"]);
    assert!(window.find("Own src/export/render.ts.").is_some());
    assert!(window.find("pnpm vitest run render").is_some(), "its steps are listed open\n{}", window.tree());
    let board = window.get_role(Role::Group, "Board").bounds();
    let authors: Vec<_> = window.elements().into_iter().filter(|el| el.bounds.y > board.y && el.bounds.x >= board.x - 1.0).filter_map(|el| el.text.filter(|text| text.starts_with('@'))).collect();
    assert_eq!(authors, ["@parser", "@renderer", "@verifier"]);
    window.click(listed(&window, true)[0].1);
    window.advance_ms(300);
    assert_eq!(app.workflow_pick.peek().unwrap().agent.as_deref(), Some("fixture-run:0"));
    assert_eq!(picked(&window), ["@parser"]);
    window.assert_accessible();
    // An agent that is gone is no reason to show nothing.
    app.pick_workflow("fixture-run", Some("gone"));
    window.advance_ms(300);
    assert_eq!(picked(&window).len(), 1);
    // A chat without a run says so.
    let other = app.tabs.peek().iter().find(|tab| tab.id != app.active_tab_id.peek().unwrap()).unwrap().id.clone();
    app.activate(&other);
    window.advance_ms(300);
    assert!(window.find("No workflow in this chat yet.").is_some());
}

#[test]
fn the_picked_agent_is_brought_into_view_in_a_low_window() {
    let picked = Rc::new(Cell::new(None::<App>));
    let slot = picked.clone();
    let mut window = TestApp::new(1000.0, 360.0, move || {
        let app = App::demo_with(None, Some("claude"));
        slot.set(Some(app));
        page(app)
    });
    window.advance_ms(600);
    let edge = window.get_role(Role::Group, "Beside").bounds().x;
    let row = window.elements().into_iter().find(|el| el.role == Role::Button && el.bounds.x >= edge - 1.0 && el.name.starts_with("Offline queue")).unwrap();
    window.click(row.el);
    window.advance_ms(300);
    let detail = window.get_role(Role::Group, "Offline queue").bounds();
    assert!(detail.y + 16.0 >= 0.0 && detail.y + detail.h <= 361.0, "{detail:?}");
}

const WIDE: (f32, f32) = (1440.0, 900.0);

fn open(workspace: &Value, rows: Value) -> World {
    let service = service(workspace);
    service.answer_with("chats:history", move |_| Ok(Payload::of(&json!({ "transcript": [], "timeline": rows }))));
    let mut world = World::drawn(service, Keep::in_memory(), WIDE, page);
    world.app.start();
    world.go(400);
    world
}
fn agent(id: &str) -> Value {
    json!({ "id": id, "name": id, "native": true })
}

#[test]
fn the_panel_stays_on_the_agent_being_read_when_that_one_ends() {
    let mut world = open(&workspace(), json!([{ "kind": "user", "id": "u", "text": "Go", "turnId": "t" }]));
    world.app.send("t1", says("Go on"), klein_app::SendHow::default());
    world.turn();
    world.events("s-c1", [
        json!({ "type": "turn.started", "turnId": "t" }),
        json!({ "type": "subagent.started", "subagent": { "id": "run", "native": true, "background": true, "kind": "workflow", "name": "Audit", "workflow": { "type": "swarm" } } }),
        json!({ "type": "subagent.started", "subagentId": "run", "subagent": agent("a") }),
        json!({ "type": "subagent.started", "subagentId": "run", "subagent": agent("b") }),
    ]);
    world.go(300);
    assert!(world.window.find_role(Role::Group, "a").is_some() && world.window.find("Nothing to show yet.").is_some(), "{}", world.window.tree());
    world.event("s-c1", json!({ "type": "subagent.completed", "subagentId": "run", "subagent": agent("a"), "outcome": "error", "summary": "No network." }));
    world.go(300);
    let detail = world.window.elements().into_iter().find(|el| el.role == Role::Group && el.name == "a").expect("still a").bounds;
    let text = world.window.elements().into_iter().find(|el| el.text.as_deref() == Some("No network.") && el.bounds.x >= detail.x - 1.0).expect("what came of it");
    assert!(text.bounds.y > detail.y);

    // Another run joins it: the latest shows, and one can be picked.
    world.event("s-c1", json!({ "type": "subagent.started", "subagent": { "id": "two", "native": true, "background": true, "kind": "workflow", "workflow": { "type": "workflow" } } }));
    world.go(300);
    let choice = world.window.get_role(Role::ComboBox, "Run");
    assert_eq!(world.window.semantics(choice).value.as_deref(), Some("2. Workflow"));
    world.window.click(choice);
    world.go(300);
    let first = world.window.get_role(Role::ListItem, "1. Audit");
    world.window.click(first);
    world.go(300);
    assert_eq!(world.app.workflow_pick.peek().unwrap().run, "run");
    assert_eq!(world.window.semantics(world.window.get_role(Role::ComboBox, "Run")).value.as_deref(), Some("1. Audit"));
    world.window.assert_accessible();
}

#[test]
fn a_file_link_of_a_chat_on_another_computer_opens_and_offers_only_what_works_from_here() {
    let mut start = workspace();
    start["connections"] = json!([machine("local", "studio", "connected"), machine("box", "Workshop", "connected")]);
    start["chats"][0]["connectionId"] = json!("box");
    start["layout"]["tabs"][0]["connectionId"] = json!("box");
    let mut world = open(&start, json!([
        { "kind": "user", "id": "u", "text": "Where?", "turnId": "t" },
        { "kind": "assistant", "id": "r", "text": "[the notes](docs/notes.md)", "streaming": false },
    ]));
    let link = world.window.get("the notes").bounds();
    let (x, y) = (link.x + 20.0, link.y + 10.0);
    world.window.click_at(x, y);
    world.go(100);
    assert_eq!(world.app.remote_file.peek().map(|file| (file.chat_id, file.path)), Some(("c1".to_owned(), "docs/notes.md".to_owned())));
    world.window.move_to(x, y);
    for down in [true, false] {
        world.window.input(Input::Button { button: PointerButton::Right, down });
    }
    world.go(300);
    let offered: Vec<_> = world.window.elements().into_iter().filter(|el| el.role == Role::MenuItem).map(|el| el.name).collect();
    assert_eq!(offered, ["Open", "Copy path"]);
}
