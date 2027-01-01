//! The panel itself: opening and closing it, its tabs, stacking, filling the window, its width and the launcher.

mod common;

use common::*;
use hayai::{Key, Mods, Role};
use klein_model::panel_surfaces::{PanelAction, SingletonKind::*};
use klein_app::PanelPlace;

fn open() -> World {
    let mut world = World::panel(repository());
    for kind in [Review, Files, Checklist] {
        world.show(kind);
    }
    world
}

#[test]
fn opens_on_the_launcher_and_finds_what_is_typed() {
    let mut world = World::panel(repository());
    assert_eq!(world.app.panel_place(), PanelPlace::Shut);
    assert!(world.window.find("Side panel").is_none());
    world.act(PanelAction::SetOpen(true));
    let rows = world.named(Role::ListItem);
    assert!(rows.iter().any(|row| row == "Changes C") && rows.iter().any(|row| row == "Files F"), "{rows:?}");
    world.window.assert_accessible();

    // The field has the keyboard; Escape empties it before it closes anything.
    world.types("term");
    assert_eq!(world.named(Role::ListItem)[0], "Terminal");
    world.key(Key::Escape);
    assert!(world.app.panel_place() != PanelPlace::Shut);
    assert!(world.named(Role::ListItem).len() > 3);
    world.types("deep");
    world.go(600);
    assert!(world.named(Role::ListItem).iter().any(|row| row.contains("deep.ts")), "{:?}", world.named(Role::ListItem));
    world.key(Key::Enter);
    world.go(400);
    assert_eq!(world.surfaces(), ["file:src/lib/deep.ts"]);
}

#[test]
fn says_when_nothing_matches_and_runs_a_command() {
    let mut world = World::panel(repository());
    world.service.answer("run:start", &"r1");
    world.act(PanelAction::SetOpen(true));
    world.types("> make check");
    world.key(Key::Enter);
    world.go(400);
    assert!(world.surfaces().contains(&"run".to_owned()), "{:?}", world.surfaces());
    assert!(world.last("run:start").contains("make check"), "{}", world.last("run:start"));
    assert!(world.says("$ make check"));
}

#[test]
fn goes_through_its_tabs_with_keys_and_closes_them() {
    let mut world = open();
    assert_eq!(world.surfaces(), ["review", "files", "checklist"]);
    assert_eq!(world.named(Role::Tab), ["Changes", "Files", "Checklist"]);
    world.window.assert_accessible();
    world.press(Role::Tab, "Checklist");
    world.key(Key::Left);
    assert_eq!(world.app.active_panel.peek().active.as_deref(), Some("files"));
    world.key(Key::Home);
    assert_eq!(world.app.active_panel.peek().active.as_deref(), Some("review"));
    world.key(Key::End);
    assert_eq!(world.app.active_panel.peek().active.as_deref(), Some("checklist"));
    // From anywhere in the panel.
    world.window.key_with(Key::Right, Mods { alt: true, ctrl: true, ..Mods::default() });
    world.go(100);
    assert_eq!(world.app.active_panel.peek().active.as_deref(), Some("review"));
    world.key(Key::Delete);
    assert_eq!(world.surfaces(), ["files", "checklist"]);
    assert_eq!(world.window.focused(), Some(world.el(Role::Tab, "Files")));
    world.press(Role::Button, "Close Files");
    assert_eq!(world.surfaces(), ["checklist"]);
}

#[test]
fn a_menu_stacks_moves_and_closes_tabs() {
    let mut world = open();
    let tab = world.el(Role::Tab, "Changes");
    world.window.right_click(tab);
    world.go(300);
    let items = world.named(Role::MenuItem);
    assert!(items[0].starts_with("Stack under Checklist"), "{items:?}");
    assert!(items.iter().any(|item| item == "Move tab right") && !items.iter().any(|item| item == "Move tab left"), "{items:?}");
    assert!(world.app.modals.peek() > 0);
    world.press(Role::MenuItem, &items[0]);
    assert_eq!(world.app.modals.peek(), 0);
    assert_eq!(world.app.active_panel.peek().stacked.as_deref(), Some("review"));
    world.el(Role::Separator, "Resize stacked tabs");
    world.press(Role::Button, "Unstack");
    assert_eq!(world.app.active_panel.peek().stacked, None);

    let tab = world.el(Role::Tab, "Changes");
    world.window.right_click(tab);
    world.go(300);
    world.press(Role::MenuItem, "Move tab right");
    assert_eq!(world.surfaces(), ["files", "review", "checklist"]);
    let tab = world.el(Role::Tab, "Files");
    world.window.right_click(tab);
    world.go(300);
    world.press(Role::MenuItem, "Close others");
    assert_eq!(world.surfaces(), ["files"]);
}

#[test]
fn a_tab_is_dragged_to_another_place() {
    let mut world = open();
    let (from, to) = (world.window.on_screen(world.el(Role::Tab, "Changes")), world.window.on_screen(world.el(Role::Tab, "Checklist")));
    world.window.drag((from.x + 20.0, from.y + 14.0), (to.x + to.w - 4.0, to.y + 14.0));
    world.go(300);
    assert_eq!(world.surfaces(), ["files", "checklist", "review"]);
    // Let go away from the strip, it stays.
    let from = world.window.on_screen(world.el(Role::Tab, "Files"));
    world.window.drag((from.x + 20.0, from.y + 14.0), (from.x + 200.0, 400.0));
    world.go(300);
    assert_eq!(world.surfaces(), ["files", "checklist", "review"]);
}

#[test]
fn fills_the_window_and_gives_it_back_on_escape() {
    let mut world = open();
    world.press(Role::Toggle, "Fill the window");
    assert_eq!(world.app.panel_place(), PanelPlace::Maximized);
    world.key(Key::Escape);
    assert_eq!(world.app.panel_place(), PanelPlace::Beside);
    world.key(Key::Escape);
    world.go(400);
    assert_eq!(world.app.panel_place(), PanelPlace::Shut);
    // Its tabs are there when it opens again.
    world.app.toggle_panel();
    world.go(400);
    assert_eq!(world.named(Role::Tab).len(), 3);
}

#[test]
fn its_edge_is_dragged_keyed_and_reset() {
    let mut world = open();
    let wide = |world: &World| world.app.panes().layout.panel.width;
    let before = wide(&world);
    let grip = world.window.on_screen(world.el(Role::Separator, "Resize panel"));
    world.window.drag((grip.x + 3.0, 400.0), (grip.x - 47.0, 400.0));
    world.go(400);
    assert_eq!(wide(&world), before + 50.0);
    let grip = world.el(Role::Separator, "Resize panel");
    world.window.on_screen(grip);
    grip.focus();
    let edge = world.window.on_screen(grip).x;
    world.key(Key::Left);
    world.go(20);
    assert!(wide(&world) > before + 50.0);
    assert!((edge - world.window.on_screen(grip).x - (wide(&world) - before - 50.0) as f32).abs() < 1.0, "at once");
    world.go(400);
    let place = world.window.on_screen(grip);
    for _ in 0..2 {
        world.window.click_at(place.x + 3.0, 300.0);
    }
    world.go(400);
    assert_eq!(wide(&world), before);
}

#[test]
fn lies_over_the_chat_in_a_narrow_window() {
    let mut world = open();
    world.window.resize(720.0, 520.0, 1.0);
    world.go(600);
    assert_eq!(world.app.panel_place(), PanelPlace::Sheet);
    let panel = world.el(Role::Group, "Side panel");
    let place = world.window.on_screen(panel);
    assert!(place.x >= 0.0 && place.x + place.w <= 720.5 && place.w <= 720.0 * 0.92 + 0.5, "{place:?}");
    assert_eq!(world.window.on_screen(world.el(Role::Group, "Chat")).w, 720.0);
    world.window.assert_accessible();
    for kind in [Review, Files, Checklist, Run] {
        world.show(kind);
        world.window.assert_accessible();
    }
    // Beside it is the scrim.
    world.window.click_at(10.0, 300.0);
    world.go(400);
    assert_eq!(world.app.panel_place(), PanelPlace::Shut);
}

#[test]
fn the_tab_of_a_run_is_called_after_it_and_is_there_only_with_one() {
    let mut world = World::panel(repository());
    world.act(PanelAction::SetOpen(true));
    assert!(!world.named(Role::ListItem).iter().any(|row| row.starts_with("Workflow")));
    world.event("s-c1", serde_json::json!({ "type": "subagent.started", "subagent": { "id": "run", "native": true, "background": true, "kind": "workflow", "name": "Audit", "workflow": { "type": "swarm" } } }));
    world.go(300);
    assert!(world.named(Role::ListItem).iter().any(|row| row == "Swarm W"), "{:?}", world.named(Role::ListItem));
    // Typed alone, its letter puts it first.
    world.types("w");
    assert_eq!(world.named(Role::ListItem)[0], "Swarm");
    world.key(Key::Enter);
    world.go(300);
    assert_eq!(world.surfaces(), ["workflow"]);
    assert!(world.named(Role::Tab).iter().any(|tab| tab.starts_with("Swarm")), "{:?}", world.named(Role::Tab));
    assert!(world.window.find_role(Role::Image, "running").is_some() && world.says("Audit"));
    world.window.assert_accessible();
}
