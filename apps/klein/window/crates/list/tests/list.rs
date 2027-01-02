//! The sidebar on its own, against a service that says what a test wants.

#[path = "../../app/tests/common/mod.rs"]
mod common;

use common::*;
use hayai::*;
use klein_app::Keep;
use serde_json::{Value, json};

fn open(workspace: &Value, high: f32) -> World {
    let mut world = World::drawn(service(workspace), Keep::in_memory(), (280.0, high), |app| {
        klein_look::install();
        klein_list::sidebar(app).fill()
    });
    world.app.start();
    world.go(600);
    world
}
fn tab(world: &World, title: &str) -> El {
    let found = world.window.elements().into_iter().find(|found| found.role == Role::Tab && found.name.starts_with(title));
    found.unwrap_or_else(|| panic!("no {title}\n{}", world.window.tree())).el
}
fn listed(world: &World, title: &str) -> bool {
    world.window.elements().iter().any(|found| found.role == Role::Tab && found.name.starts_with(title))
}
fn chats(world: &World) -> Vec<String> {
    world.window.elements().into_iter().filter(|found| found.role == Role::Tab).map(|found| found.name).collect()
}
fn menu_items(world: &World) -> Vec<String> {
    world.window.elements().into_iter().filter(|found| found.role == Role::MenuItem).map(|found| found.name).collect()
}
/// What starts with this, as a name has the keys of a command at its end.
fn starts(world: &World, role: Role, name: &str) -> El {
    let found = world.window.elements().into_iter().find(|found| found.role == role && found.name.starts_with(name));
    found.unwrap_or_else(|| panic!("no {name}\n{}", world.window.tree())).el
}
/// The fake's answers give every chat they start this name.
fn named(mut workspace: Value) -> Value {
    workspace["layout"]["activeTabId"] = json!("t2");
    workspace
}

#[test]
fn is_whole_in_a_small_and_a_large_window() {
    for high in [520.0, 900.0] {
        let world = open(&workspace(), high);
        world.window.assert_accessible();
        world.window.assert_rect(starts(&world, Role::Button, "New chat"), 8.0, 48.0, 264.0, 30.0);
        world.window.assert_rect(starts(&world, Role::Button, "Search chats"), 8.0, 78.0, 264.0, 30.0);
        world.window.assert_rect(starts(&world, Role::Button, "Projects"), 8.0, high - 40.0, 264.0, 30.0);
    }
}

#[test]
fn rows_open_their_chats() {
    let mut world = open(&named(workspace()), 900.0);
    let other = tab(&world, "Retry the fetch");
    assert_eq!(world.window.semantics(other).selected, Some(false));
    world.window.click(other);
    world.go(100);
    assert_eq!(world.app.active_tab_id.peek().as_deref(), Some("t1"));
    world.window.click(tab(&world, "Old idea"));
    world.go(200);
    assert_eq!(world.front().chat_id.as_deref(), Some("c3"), "one that had no tab gets one");
}

#[test]
fn the_keyboard_goes_through_the_rows() {
    let mut world = open(&named(workspace()), 900.0);
    tab(&world, "Retry the fetch").focus();
    world.turn();
    world.window.key(Key::Down);
    world.turn();
    assert_eq!(world.window.focused(), Some(tab(&world, "New chat")), "{}", world.window.tree());
    world.window.key(Key::End);
    world.turn();
    assert_eq!(world.window.focused(), Some(tab(&world, "Old idea")));
    world.window.key(Key::Home);
    world.turn();
    world.window.key(Key::Enter);
    world.go(100);
    assert_eq!(world.app.active_tab_id.peek().as_deref(), Some("t1"));
    // "s" puts it to sleep, and the keyboard stays in the list.
    tab(&world, "Old idea").focus();
    world.turn();
    world.window.type_text("s");
    world.go(400);
    assert!(!listed(&world, "Old idea"));
    assert!(world.window.focused().is_some_and(|el| world.window.semantics(el).role == Role::Tab));
    assert!(world.window.find("Snoozed").is_some());
}

#[test]
fn a_long_pinned_title_fades_under_the_pin() {
    let mut saved = named(workspace());
    saved["chats"][0]["title"] = json!("Retry the fetch when the network comes back online");
    let mut world = open(&saved, 520.0);
    world.window.right_click(tab(&world, "Retry the fetch"));
    world.go(300);
    world.window.click(starts(&world, Role::MenuItem, "Pin chat"));
    world.window.move_to(0.0, 0.0);
    world.go(400);
    let pin = world.window.on_screen(starts(&world, Role::Image, "Pinned"));
    let row = world.window.on_screen(tab(&world, "Retry the fetch"));
    assert_eq!(pin.x + pin.w, row.x + row.w - 12.0);
}

#[test]
fn the_menu_of_a_row_does_what_it_says() {
    let mut world = open(&named(workspace()), 900.0);
    world.window.right_click(tab(&world, "Retry the fetch"));
    world.go(300);
    world.window.assert_accessible();
    let all = menu_items(&world);
    for name in ["Pin chat", "Rename…", "Archive chat"] {
        assert!(all.iter().any(|item| item.starts_with(name)), "{name} in {all:?}");
    }
    assert!(!world.app.modal_open(), "a menu at the pointer leaves the keys of the window alone");
    world.window.key(Key::Escape);
    world.go(300);
    assert!(menu_items(&world).is_empty());

    world.window.right_click(tab(&world, "Retry the fetch"));
    world.go(300);
    world.window.click(starts(&world, Role::MenuItem, "Pin chat"));
    world.go(400);
    assert!(world.app.tab_now("t1").unwrap().is_pinned());
    assert_eq!(chats(&world)[0].split('\u{1}').next().map(|name| name.starts_with("Retry the fetch")), Some(true));

    world.window.right_click(tab(&world, "Retry the fetch"));
    world.go(300);
    world.window.click(starts(&world, Role::MenuItem, "Archive chat"));
    world.go(600);
    assert_eq!(world.service.heard_on("chats:archive").len(), 1);
    assert!(world.window.find("Chat archived").is_some());
    world.window.click(world.window.get_role(Role::Button, "Undo"));
    world.go(300);
    assert!(world.window.find("Chat archived").is_none());
}

#[test]
fn shelves_fold_out_at_the_foot() {
    let mut world = open(&named(workspace()), 900.0);
    let projects = starts(&world, Role::Button, "Projects");
    assert_eq!(world.window.semantics(projects).expanded, Some(false));
    world.window.click(projects);
    world.go(600);
    assert_eq!(world.window.semantics(projects).expanded, Some(true));
    world.window.assert_accessible();
    for name in ["atlas", "notes"] {
        assert!(world.window.find_role(Role::Group, name).is_some(), "{name}\n{}", world.window.tree());
    }
    let up = world.window.on_screen(projects).y;
    assert!(up < 800.0, "the row goes up with what it opened, to {up}");
    world.window.click(projects);
    world.go(600);
    world.window.assert_rect(projects, 8.0, 860.0, 264.0, 30.0);
}

#[test]
fn a_row_is_dragged_to_another_shelf() {
    let mut world = open(&named(workspace()), 900.0);
    let from = world.window.on_screen(tab(&world, "Retry the fetch"));
    world.window.move_to(60.0, from.y + 15.0);
    world.window.press();
    for step in 1..=6 {
        world.window.move_to(60.0, from.y + 15.0 + 20.0 * step as f32);
        world.go(20);
    }
    world.go(200);
    let pinned = world.window.on_screen(world.window.get("Pinned"));
    world.window.move_to(pinned.x + 5.0, pinned.y + 5.0);
    world.go(50);
    world.window.release();
    world.go(600);
    assert!(world.app.tab_now("t1").unwrap().is_pinned(), "{}", world.window.tree());
    assert!(!world.app.list_dragging.peek());
}

#[test]
fn a_drag_ends_with_escape() {
    let mut world = open(&named(workspace()), 900.0);
    let from = world.window.on_screen(tab(&world, "Retry the fetch"));
    world.window.move_to(60.0, from.y + 15.0);
    world.window.press();
    world.window.move_to(60.0, from.y + 60.0);
    world.go(100);
    assert!(world.window.find("Pinned").is_some());
    world.window.key(Key::Escape);
    world.go(300);
    assert!(world.window.find("Pinned").is_none());
    world.window.release();
    world.go(200);
    assert_eq!(world.app.active_tab_id.peek().as_deref(), Some("t2"), "letting go is no click");
}

#[test]
fn filters_say_when_nothing_is_left() {
    let mut world = open(&named(workspace()), 900.0);
    let button = world.window.get_role(Role::Button, "Filter chats");
    world.window.click(button);
    world.go(300);
    world.window.assert_accessible();
    assert!(world.window.find_role(Role::Menu, "Actions").is_some());
    world.window.click(button);
    world.go(300);
    assert!(world.window.find_role(Role::Menu, "Actions").is_none(), "a press on its button closes it");
    // The chat in front stays whatever it is.
    world.app.filter_list(klein_wire::ChatFilter { provider: Some(klein_wire::ProviderId::Codex), idle_projects: true });
    world.go(400);
    assert!(listed(&world, "New chat") && !listed(&world, "Old idea"));
    world.app.close_row("t2");
    world.go(600);
    assert!(world.window.find("No chats match this filter.").is_some(), "{}", world.window.tree());
    world.window.click(world.window.get_role(Role::Button, "Show all chats"));
    world.go(400);
    assert!(listed(&world, "Old idea"));
}

#[test]
fn an_empty_list_says_what_to_do() {
    let mut given = workspace();
    given["projects"] = json!([]);
    given["chats"] = json!([]);
    given["layout"] = json!({ "tabs": [] });
    let world = open(&given, 520.0);
    world.window.assert_accessible();
    assert!(world.window.find("Chats you start stay here until you archive them.").is_some(), "{}", world.window.tree());
    assert!(world.window.find_role(Role::Button, "Open a folder…").is_some());
}

#[test]
fn a_chat_at_work_says_so() {
    let mut world = open(&workspace(), 900.0);
    world.app.activate("t2");
    world.go(100);
    world.event("s-c1", json!({ "type": "turn.started", "turnId": "x" }));
    world.go(400);
    assert!(world.window.find("Working").is_some() || world.window.find("Chats").is_some());
    world.event("s-c1", json!({ "type": "permission.requested", "requestId": "r", "tool": "Bash", "title": "Run tests", "description": "cargo test", "input": {}, "options": [], "turnId": "x" }));
    world.go(400);
    assert!(world.window.find("Needs you").is_some(), "{}", world.window.tree());
    assert!(world.window.find("Approval").is_some());
    world.window.assert_accessible();
}

#[test]
fn a_new_chat_from_the_menu_is_in_the_project_of_the_row() {
    let mut world = open(&named(workspace()), 900.0);
    world.window.right_click(tab(&world, "Retry the fetch"));
    world.go(300);
    world.window.click(starts(&world, Role::MenuItem, "New chat"));
    world.go(300);
    let front = world.front();
    assert_eq!((front.project_id.as_str(), &front.status), ("p1", &klein_wire::TabStatus::Draft));
}

#[test]
fn a_session_of_another_computer_has_no_menu_until_it_is_open_here() {
    let mut workspace = named(workspace());
    workspace["connections"].as_array_mut().unwrap().push(machine("srv", "workshop", "connected"));
    let mut world = open(&workspace, 900.0);
    world.service.answer("servers:workspace", &json!({
        "connectionId": "srv", "projects": [{ "name": "klein", "path": "/srv/klein" }],
        "sessions": [{ "sessionId": "s-live", "provider": "codex", "status": "live", "createdAt": 50, "updatedAt": 300, "cwd": "/srv/klein", "projectName": "klein", "title": "Working thread" }],
    }));
    world.app.switch_workspace("srv");
    world.go(600);
    world.window.right_click(tab(&world, "Working thread"));
    world.go(300);
    assert!(menu_items(&world).is_empty(), "{:?}", menu_items(&world));
}
