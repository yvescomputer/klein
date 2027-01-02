//! The whole window against a service that says what a test wants.

#[path = "../../app/tests/common/mod.rs"]
mod common;

use std::sync::Arc;

use common::*;
use hayai::*;
use klein_app::Keep;
use klein_model::panel_surfaces::SingletonKind;
use klein_wire::WindowCommand;
use serde_json::{Value, json};

const CONTROL: Key = Key::Other(29);

fn open_as(workspace: &Value, size: (f32, f32)) -> World {
    open_with(service(workspace), Keep::in_memory(), size)
}
fn open_with(service: klein_wire::FakeBridge, keep: Keep, size: (f32, f32)) -> World {
    let mut world = World::drawn(service, keep, size, klein_window::root);
    world.app.start();
    world.go(600);
    world
}
fn open(size: (f32, f32)) -> World {
    open_as(&workspace(), size)
}
const WIDE: (f32, f32) = (1440.0, 900.0);
const SMALL: (f32, f32) = (720.0, 520.0);

fn hold(world: &mut World, key: Key, down: bool) {
    let ctrl = down && key == CONTROL;
    world.window.input(Input::Mods(Mods { ctrl, ..Mods::default() }));
    world.window.input(Input::Key(KeyEvent { key, text: None, mods: Mods { ctrl: !down, ..Mods::default() }, down, repeat: false }));
}
fn there(world: &World, role: Role, name: &str) -> bool {
    world.window.find_role(role, name).is_some()
}
fn front(world: &World) -> String {
    world.app.active_tab_id.peek().unwrap_or_default()
}

#[test]
fn stands_where_it_does_in_electron() {
    let world = open(WIDE);
    let window = &world.window;
    window.assert_accessible();
    window.assert_rect(window.get_role(Role::Button, "Sidebar"), 14.0, 10.0, 28.0, 28.0);
    window.assert_rect(window.get_role(Role::Separator, "Resize sidebar"), 276.0, 0.0, 7.0, 900.0);
    window.assert_rect(window.get_role(Role::Group, "Workspace actions"), 280.0, 0.0, 1160.0, 48.0);
    window.assert_rect(window.get_role(Role::Group, "New chat"), 280.0, 48.0, 1160.0, 852.0);
    window.assert_rect(window.get_role(Role::Toggle, "Show side panel"), 1398.0, 10.0, 28.0, 28.0);
}

#[test]
fn the_list_goes_and_comes_back() {
    let mut world = open(WIDE);
    let toggle = world.window.get_role(Role::Button, "Sidebar");
    assert_eq!(world.window.semantics(toggle).expanded, Some(true));
    world.window.click(toggle);
    world.go(400);
    assert_eq!(world.window.semantics(toggle).expanded, Some(false));
    assert!(!there(&world, Role::Group, "Chats"));
    assert!(!there(&world, Role::Separator, "Resize sidebar"));
    world.window.assert_rect(world.window.get_role(Role::Group, "Workspace actions"), 0.0, 0.0, 1440.0, 48.0);
    world.window.keys("ctrl+b");
    world.go(400);
    assert!(there(&world, Role::Group, "Chats"));
}

/// The title bar has buttons above the page, and the welcome is above them.
#[test]
fn nothing_of_the_window_is_reached_through_the_welcome() {
    let mut world = open(WIDE);
    world.app.show_welcome(klein_app::Onboarding::Welcome);
    world.go(600);
    world.window.click_at(28.0, 24.0);
    world.window.click_at(1412.0, 24.0);
    world.go(400);
    let panes = world.app.panes();
    assert!(panes.chats_shown, "the list went away behind the welcome");
    assert_eq!(world.app.panel_place(), klein_app::PanelPlace::Shut);
}

#[test]
fn the_list_is_as_wide_as_it_was_dragged() {
    let mut world = open(WIDE);
    let width = |world: &World| world.window.on_screen(world.window.get_role(Role::Group, "Chats")).w;
    world.window.drag((279.0, 400.0), (329.0, 400.0));
    world.go(400);
    assert_eq!(width(&world), 330.0);
    // Escape, before it is let go, gives the width back.
    world.window.move_to(329.0, 400.0);
    world.window.press();
    world.window.move_to(360.0, 400.0);
    assert_eq!(width(&world), 361.0);
    world.window.key(Key::Escape);
    world.window.release();
    world.go(400);
    assert_eq!(width(&world), 330.0);

    let edge = world.window.get_role(Role::Separator, "Resize sidebar");
    edge.focus();
    world.turn();
    world.window.key(Key::Left);
    world.go(400);
    assert!(width(&world) < 330.0);
    world.window.key(Key::Home);
    world.go(400);
    let least = width(&world);
    world.window.key(Key::End);
    world.go(400);
    assert!(width(&world) > least);
    world.window.move_to(width(&world) - 1.0, 400.0);
    for _ in 0..2 {
        world.window.press();
        world.window.release();
    }
    world.go(400);
    assert_eq!(width(&world), 280.0, "a double click gives it its own width back");
}

#[test]
fn the_smallest_window_holds_all_of_it() {
    let world = open(SMALL);
    world.window.assert_accessible();
    world.window.assert_rect(world.window.get_role(Role::Group, "Chats"), 0.0, 0.0, 280.0, 520.0);
    world.window.assert_rect(world.window.get_role(Role::Group, "Workspace actions"), 280.0, 0.0, 440.0, 48.0);
}

#[test]
fn a_narrow_window_lays_the_list_over_the_chat() {
    // As the smallest window is once everything in it is drawn larger.
    let mut world = open((500.0, 520.0));
    world.window.assert_accessible();
    assert!(!there(&world, Role::Group, "Chats"));
    let toggle = world.window.get_role(Role::Button, "Sidebar");
    world.window.click(toggle);
    world.go(400);
    world.window.assert_accessible();
    let list = world.window.get_role(Role::Group, "Chats");
    world.window.assert_rect(list, 0.0, 0.0, 300.0, 520.0);
    // The chat keeps its room under it, and the keyboard is in the list.
    world.window.assert_rect(world.window.get_role(Role::Group, "Workspace actions"), 0.0, 0.0, 500.0, 48.0);
    assert_eq!(world.window.focused(), Some(world.window.get_role(Role::Button, "New chat Ctrl+T")));
    world.window.key(Key::Escape);
    world.go(400);
    assert!(!there(&world, Role::Group, "Chats"));
    assert_eq!(world.window.focused(), Some(toggle));

    world.window.click(toggle);
    world.go(400);
    world.window.click_at(450.0, 300.0);
    world.go(400);
    assert!(!there(&world, Role::Group, "Chats"), "a press beside it puts it away");

    world.window.click(toggle);
    world.go(400);
    world.window.click(world.window.get_role(Role::Tab, "Sort the list"));
    world.go(400);
    assert_eq!(front(&world), "t2");
    assert!(!there(&world, Role::Group, "Chats"), "it goes once a chat was chosen");
}

#[test]
fn goes_through_the_chats_by_key() {
    let mut world = open(WIDE);
    assert_eq!(front(&world), "t1");
    world.window.keys("ctrl+pagedown");
    world.turn();
    assert_eq!(front(&world), "t2");
    world.window.keys("ctrl+pageup");
    world.turn();
    assert_eq!(front(&world), "t1");
    world.window.keys("ctrl+2");
    world.turn();
    assert_eq!(front(&world), "t2");
    hold(&mut world, CONTROL, true);
    world.window.keys("ctrl+tab");
    hold(&mut world, CONTROL, false);
    world.go(100);
    assert_eq!(front(&world), "t1", "Ctrl+Tab goes to the one before");
    world.window.keys("ctrl+t");
    world.go(100);
    assert!(!["t1", "t2"].contains(&&*front(&world)));
    world.window.assert_accessible();
}

#[test]
fn numbers_the_rows_while_ctrl_is_held() {
    let mut world = open(WIDE);
    // The foot says "2" for the two projects.
    let digits = |world: &World| ["1", "2"].map(|digit| world.window.tree().matches(&format!("text \"{digit}\"")).count());
    assert_eq!(digits(&world), [0, 1]);
    hold(&mut world, CONTROL, true);
    world.go(1000);
    assert_eq!(digits(&world), [1, 2]);
    hold(&mut world, CONTROL, false);
    world.go(200);
    assert_eq!(digits(&world), [0, 1]);
    // A press of the pointer means that Ctrl is not held by itself.
    hold(&mut world, CONTROL, true);
    world.go(1000);
    world.window.click_at(900.0, 600.0);
    world.go(200);
    assert_eq!(digits(&world), [0, 1]);
    hold(&mut world, CONTROL, false);
    // And so does the wheel.
    hold(&mut world, CONTROL, true);
    world.go(1000);
    assert_eq!(digits(&world), [1, 2]);
    world.window.wheel(0.0, 40.0);
    world.go(200);
    assert_eq!(digits(&world), [0, 1]);
}

#[test]
fn the_title_stands_it_when_the_window_changes_its_size() {
    let mut world = open(WIDE);
    let project = world.app.active_project().expect("a project").name;
    let bar = |world: &World| {
        let bar = world.window.get_role(Role::Group, "Workspace actions").bounds();
        world.window.tree().matches(&format!("text {project:?}")).count() * usize::from(bar.h == 48.0)
    };
    let wide = bar(&world);
    for _ in 0..2 {
        world.window.resize(430.0, 520.0, 1.0);
        world.go(400);
        assert!(bar(&world) < wide, "{}", world.window.tree());
        world.window.resize(WIDE.0, WIDE.1, 1.0);
        world.go(400);
        assert_eq!(bar(&world), wide);
    }
}

#[test]
fn zoom_is_kept() {
    let keep = std::env::temp_dir().join(format!("klein-zoom-{}.json", std::process::id()));
    let mut world = open_with(service(&workspace()), Keep::in_file(&keep), WIDE);
    world.window.keys("ctrl+=");
    world.window.keys("ctrl+=");
    world.go(100);
    assert!((zoom().peek() - 1.2).abs() < 1e-4, "{}", zoom().peek());
    assert_eq!(world.app.window_width.peek(), 1200.0);
    drop(world);
    let mut world = open_with(service(&workspace()), Keep::in_file(&keep), WIDE);
    assert!((zoom().peek() - 1.2).abs() < 1e-4, "as large as it was last time");
    world.window.keys("ctrl+0");
    world.go(100);
    assert_eq!(zoom().peek(), 1.0);
    drop(world);
    std::fs::remove_file(keep).unwrap();
}

#[test]
fn the_context_comes_to_the_edge_and_stays_when_pinned() {
    let mut world = open(WIDE);
    let shown = |world: &World| there(world, Role::Group, "Chat context");
    assert!(!shown(&world));
    world.window.move_to(1436.0, 400.0);
    world.go(400);
    assert!(shown(&world), "the pointer at the window's edge brings it");
    world.window.move_to(800.0, 400.0);
    world.go(1000);
    assert!(!shown(&world));

    world.window.click(world.window.get_role(Role::Button, "Pin context"));
    world.window.move_to(800.0, 400.0);
    world.go(1000);
    assert!(shown(&world));
    assert!(world.app.context_docked.peek());
    world.window.assert_accessible();
    world.window.click(world.window.get_role(Role::Button, "Terminal"));
    world.go(300);
    assert!(!shown(&world), "no margin is left beside a panel");
    assert!(!world.app.context_docked.peek());
}

#[test]
fn the_context_is_a_card_in_a_small_window() {
    let mut world = open(SMALL);
    let button = world.window.get_role(Role::Button, "Context");
    world.window.click(button);
    world.go(400);
    world.window.assert_accessible();
    let card = world.window.get_role(Role::Group, "Chat context");
    assert_eq!(world.window.on_screen(card).w, 272.0);
    world.window.key(Key::Escape);
    world.window.move_to(200.0, 300.0);
    world.go(1000);
    assert!(!there(&world, Role::Group, "Chat context"));
}

#[test]
fn the_pinned_context_has_the_checklist() {
    let mut given = workspace();
    given["layout"]["tabs"][0]["pinned"] = json!(false);
    let bridge = service(&given);
    bridge.answer("checklist:toggle-item", &Value::Null).answer("checklists:list", &json!([]));
    let keep = Keep::in_memory();
    keep.set("klein:context-pinned", "1");
    let mut world = open_with(bridge, keep, WIDE);
    let step = |n: usize, status: &str| json!({ "id": format!("s{n}"), "text": format!("Step {n}"), "status": status, "updatedAt": 1 });
    let steps: Vec<_> = (1..=9).map(|n| step(n, if n < 4 { "completed" } else if n == 4 { "in_progress" } else { "pending" })).collect();
    world.app.checklists.set(
        [("c1".to_owned(), Arc::new(serde_json::from_value(json!({
            "chatId": "c1", "title": "Ship it", "items": steps, "origin": "user", "autoTrack": true, "version": 3, "createdAt": 1, "updatedAt": 1,
        })).unwrap()))].into_iter().collect(),
    );
    world.go(400);
    world.window.assert_accessible();
    assert!(there(&world, Role::Group, "Live checklist"));
    let named = |text: &str| world.window.find(text).is_some();
    assert!(!named("Step 1") && named("Step 3") && named("Step 9"), "{}", world.window.tree());
    world.window.click(world.window.get_role(Role::Button, "Mark \"Step 4\" complete"));
    world.turn();
    assert_eq!(world.service.heard_on("checklist:toggle-item").len(), 1);
    world.window.click(world.window.get("All 9 steps"));
    world.go(300);
    assert!(world.window.find("Step 1").is_some());
    let fold = world.window.get("Ship it");
    world.window.click(fold);
    world.go(600);
    assert!(world.window.find("Step 4").is_none());
}

#[test]
fn says_what_the_window_is_and_does_as_told() {
    let mut world = World::drawn(service(&workspace()), Keep::in_memory(), WIDE, |app| {
        let root = klein_window::root(app);
        klein_window::host(app, root, false);
        root
    });
    world.app.start();
    world.go(200);
    let last = |world: &World| world.service.heard_on("window:state").last().cloned().unwrap()[0].clone();
    let said = last(&world);
    assert_eq!((&said["width"], &said["height"], &said["visible"], &said["maximized"]), (&json!(1440), &json!(900), &json!(true), &json!(false)));
    world.window.input(Input::State(WindowState { active: true, maximized: true, ..WindowState::default() }));
    world.turn();
    let said = last(&world);
    assert_eq!((&said["focused"], &said["maximized"]), (&json!(true), &json!(true)));
    assert!(world.app.focused.peek());

    let dark = WindowCommand::Appearance { background: "#000000".into(), dark: true };
    world.emit("klein:window-command", &serde_json::to_value(dark).unwrap());
    world.turn();
    assert!(klein_look::choice().dark);
    world.window.input(Input::CloseRequest);
    world.turn();
    assert_eq!(world.service.heard_on("window:close").len(), 1, "the service decides whether it closes");
}

#[test]
fn a_workspace_that_will_not_load_can_be_tried_again() {
    let bridge = service(&workspace());
    bridge.answer_with("app:bootstrap", |_| Err(klein_wire::WireError::Service("The workspace file is damaged.".into())));
    let mut world = open_with(bridge.clone(), Keep::in_memory(), SMALL);
    world.window.assert_accessible();
    assert!(world.window.find("The workspace file is damaged.").is_some(), "{}", world.window.tree());
    bridge.answer("app:bootstrap", &workspace());
    world.window.click(world.window.get_role(Role::Button, "Try again"));
    world.go(400);
    assert!(there(&world, Role::Group, "Workspace actions"));
}

#[test]
fn the_switcher_shows_where_chats_run() {
    let mut given = workspace();
    given["connections"] = json!([machine("local", "studio", "connected"), machine("r1", "workshop", "connected")]);
    let mut world = open_as(&given, WIDE);
    let button = world.window.elements().into_iter().find(|found| found.name.starts_with("Switch computer")).expect("the switcher").el;
    world.window.click(button);
    world.go(300);
    assert!(there(&world, Role::Menu, "Computers"), "{}", world.window.tree());
    world.window.assert_accessible();
    world.window.click(button);
    world.go(300);
    assert!(!there(&world, Role::Menu, "Computers"), "a press on its button closes it");
}

#[test]
fn the_panel_button_opens_and_shuts_it() {
    let mut world = open(WIDE);
    world.window.click(world.window.get_role(Role::Toggle, "Show side panel"));
    world.turn();
    assert!(there(&world, Role::Toggle, "Hide side panel"));
    world.window.click(world.window.get_role(Role::Toggle, "Hide side panel"));
    world.turn();
    assert!(there(&world, Role::Toggle, "Show side panel"));
    world.app.open_review(SingletonKind::Run);
    world.turn();
    assert!(there(&world, Role::Toggle, "Hide side panel"));
}

/// The same key again and again, as a keyboard sends it while it is held.
fn repeat(world: &mut World, key: Key, mods: Mods) {
    for repeat in [false, true, true, true] {
        world.window.input(Input::Mods(mods));
        world.window.input(Input::Key(KeyEvent { key: key.clone(), text: None, mods, down: true, repeat }));
        world.turn();
    }
    world.window.input(Input::Key(KeyEvent { key, text: None, mods, down: false, repeat: false }));
    world.window.input(Input::Mods(Mods::default()));
    world.go(100);
}
fn write(world: &mut World, text: &str) {
    let field = world.window.get_role(Role::TextInput, "Message");
    world.window.click(field);
    world.window.type_text(text);
    world.turn();
}

#[test]
fn a_held_shortcut_counts_once() {
    let mut world = open(WIDE);
    let (ctrl, both) = (Mods { ctrl: true, ..Mods::default() }, Mods { ctrl: true, shift: true, ..Mods::default() });
    let asked = world.app.dictate_nudge.peek();
    repeat(&mut world, Key::Char('h'), both);
    assert_eq!(world.app.dictate_nudge.peek(), asked + 1);
    repeat(&mut world, Key::Char('w'), ctrl);
    assert_eq!(world.service.heard_on("chats:archive").len(), 1, "one chat put away, not all");
    let before = world.app.tabs.peek().len();
    repeat(&mut world, Key::Char('t'), ctrl);
    assert_eq!(world.app.tabs.peek().len(), before + 1, "one chat made, not four");
}

#[test]
fn the_composer_leaves_the_windows_keys_to_it() {
    let mut world = open(WIDE);
    write(&mut world, "Half a sentence");
    world.window.keys("ctrl+pagedown");
    world.turn();
    assert_eq!(front(&world), "t2");
    world.window.keys("ctrl+pageup");
    world.turn();
    assert_eq!(world.app.draft_text("t1"), "Half a sentence");
    // Ctrl+A is the field's own, and still the window hears that Ctrl is not held by itself.
    write(&mut world, ".");
    let digits = |world: &World| world.window.tree().matches("text \"1\"").count();
    hold(&mut world, CONTROL, true);
    world.go(1000);
    assert_eq!(digits(&world), 1);
    world.window.key_with(Key::Char('a'), Mods { ctrl: true, ..Mods::default() });
    world.go(200);
    assert_eq!(digits(&world), 0);
}

#[test]
fn a_closed_chat_comes_back_with_what_was_being_written() {
    let mut world = open(WIDE);
    write(&mut world, "Not sent yet");
    world.app.refer_to("t1", "Done.");
    world.go(100);
    let before = world.app.tab_now("t1").unwrap().draft_context.clone();
    assert!(before.as_ref().is_some_and(|context| context.len() == 1), "the passage is in the draft");
    world.app.close_tab("t1");
    world.go(300);
    assert!(world.app.tab_now("t1").is_none());
    world.window.keys("ctrl+shift+t");
    world.go(600);
    let back = front(&world);
    assert_eq!(world.app.draft_text(&back), "Not sent yet");
    let context = world.app.tab_now(&back).unwrap().draft_context.clone().unwrap_or_default();
    assert!(context.len() == 1 && format!("{context:?}").contains("Done."), "{context:?}");
    let field = world.window.get_role(Role::TextInput, "Message");
    assert!(field.editing().buffer().text().to_string().contains("Not sent yet"), "{}", world.window.tree());
}

#[test]
fn find_opens_over_the_pinned_context() {
    let keep = Keep::in_memory();
    keep.set("klein:context-pinned", "1");
    let mut world = open_with(service(&workspace()), keep, WIDE);
    let context = world.window.get_role(Role::Group, "Chat context");
    let card = world.window.on_screen(context);
    world.window.keys("ctrl+f");
    world.go(400);
    let field = world.window.get_role(Role::TextInput, "Find in chat");
    world.window.type_text("Done");
    world.go(300);
    let close = world.window.get_role(Role::Button, "Close find");
    let at = world.window.on_screen(close);
    assert!(at.x > card.x && at.x + at.w < card.x + card.w && at.y > card.y, "it lies where the card is: {card:?} {at:?}");
    assert!(field.is_focused());
    world.window.assert_accessible();
    // The press reaches the bar and not the card under it.
    world.window.click(close);
    world.go(400);
    assert!(!there(&world, Role::TextInput, "Find in chat"));
    // And it goes with its chat.
    world.window.keys("ctrl+f");
    world.go(400);
    world.window.keys("ctrl+pagedown");
    world.go(400);
    assert!(!there(&world, Role::TextInput, "Find in chat"));
}

#[test]
fn the_context_of_a_worktree_shows_its_merge() {
    let mut given = workspace();
    let worktree = json!({ "path": "/home/you/wt/retry", "branch": "klein/retry", "base": "main" });
    given["chats"][0]["worktree"] = worktree.clone();
    let bridge = service(&given);
    bridge.answer_with("session:start", move |args| {
        let mut started = started(&args.values[0]);
        if args.values[0]["chatId"] == "c1" {
            started["worktree"] = worktree.clone();
        }
        Ok(klein_wire::Payload::of(&started))
    });
    bridge.answer("git:status", &json!({ "isRepo": true, "branch": "klein/retry", "ahead": 0, "behind": 0, "files": [] })).answer("git:merge-preview", &json!({
        "branch": "klein/retry", "base": "main", "ahead": 1, "behind": 0, "omitted": 0, "state": "clean", "dirty": false, "conflictCount": 0, "conflicts": [],
        "commits": [{ "hash": "a1b2c3d4e5", "subject": "Wait longer", "author": "Ada", "at": 1_699_999_000, "lane": "branch" }],
    }));
    let keep = Keep::in_memory();
    keep.set("klein:context-pinned", "1");
    let world = open_with(bridge, keep, WIDE);
    let tree = world.window.tree();
    assert!(tree.contains("Wait longer"), "{tree}");
    assert!(!there(&world, Role::Button, "Merge into main"), "merging is for the panel");
    world.window.assert_accessible();
}

#[test]
fn a_task_in_the_background_docks_on_the_composer_or_in_the_margin() {
    const TASK: &str = "Research which directory sites list developer tools, how each one takes a new listing, what it asks for, how long a listing takes to appear there and who among them still answers letters";
    let bridge = service(&workspace());
    bridge.answer_with("chats:history", |_| Ok(klein_wire::Payload::of(&json!({ "transcript": [], "timeline": [
        { "kind": "user", "id": "u", "text": "Look around", "turnId": "a" },
        { "kind": "assistant", "id": "m", "text": "On it.", "streaming": false, "turnId": "a" },
    ] }))));
    let mut world = open_with(bridge, Keep::in_memory(), WIDE);
    world.events("s-c1", [
        json!({ "type": "turn.started", "turnId": "b" }),
        json!({ "type": "subagent.started", "turnId": "b", "subagent": { "id": "g", "native": true, "background": true, "name": "general-purpose", "label": "general-purpose", "task": TASK } }),
        ended("b"),
    ]);
    world.go(600);
    assert!(there(&world, Role::Group, "Background activity"), "{}", world.window.tree());
    world.window.assert_accessible();
    // The line cuts the task short, so a press shows all of it under the line.
    let lines = |world: &World| world.window.elements().iter().filter(|el| el.text.as_deref() == Some(TASK) && world.window.on_screen(el.el).h > 30.0).count();
    assert_eq!(lines(&world), 0);
    world.window.click(world.window.get_role(Role::Button, "Running"));
    world.go(600);
    let row = world.window.elements().into_iter().find(|el| el.role == Role::Button && el.name.starts_with("general-purpose Research") && world.window.semantics(el.el).expanded == Some(false)).expect("its row").el;
    world.window.click(row);
    world.go(600);
    assert_eq!(lines(&world), 1, "{}", world.window.tree());
    // Pinned, the margin has it, and the composer does without.
    world.window.click(world.window.get_role(Role::Button, "Pin context"));
    world.go(600);
    assert!(world.app.context_docked.peek());
    assert!(!there(&world, Role::Button, "Running"), "{}", world.window.tree());
    let margin = world.window.get_role(Role::Group, "Background activity");
    assert_eq!(world.window.on_screen(margin).w, 208.0);
}

#[test]
fn a_checklist_opening_keeps_the_last_message_clear_of_the_composer() {
    let bridge = service(&workspace());
    bridge.answer_with("chats:history", |_| {
        let rows: Vec<_> = (1..=10).flat_map(|i| [
            json!({"kind":"user", "id":format!("q{i}"), "text":format!("Check batch {i}."), "turnId":format!("t{i}")}),
            json!({"kind":"assistant", "id":format!("a{i}"), "text":format!("Batch {i} passed."), "streaming":false, "turnId":format!("t{i}")}),
        ]).collect();
        Ok(klein_wire::Payload::of(&json!({ "transcript": [], "timeline": rows })))
    });
    let mut world = open_with(bridge, Keep::in_memory(), (1060.0, 680.0));
    let list = world.window.get_role(Role::Group, "Messages");
    let distance = || list.content_size().peek().1 - list.measured().peek().1 - list.scroll_position().1;
    assert!(distance().abs() < 1.0);
    let steps: Vec<_> = ["Run checks", "Review results", "Publish report"].iter().enumerate().map(|(i, text)| {
        json!({"id":format!("s{i}"), "text":text, "status":"pending", "updatedAt":1})
    }).collect();
    world.emit("klein:checklist", &json!({ "chatId":"c1", "checklist":{
        "chatId":"c1", "title":"Release", "items":steps, "source":"agent", "version":1, "agentSyncedVersion":1, "updatedAt":1,
    }}));
    world.go(400);
    assert!(there(&world, Role::Group, "Live checklist"));
    assert!(distance().abs() < 1.0, "{} pixels from the end", distance());

    let head = world.window.elements().into_iter().find(|e| e.role == Role::Button && e.name.starts_with("Release, ")).unwrap();
    world.window.click(head.el);
    world.go(600);
    assert!(world.window.find("Publish report").is_some());
    assert!(distance().abs() < 1.0, "{} pixels from the end", distance());
}
