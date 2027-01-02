//! The Files tab, files in tabs of their own, and the Terminal's commands.

mod common;

use common::*;
use hayai::{Key, Mods, Role};
use klein_model::panel_surfaces::{PanelAction, SingletonKind::*};
use serde_json::json;

fn open() -> World {
    let mut world = World::panel(repository());
    world.show(Files);
    world
}

#[test]
fn walks_the_tree_with_the_keyboard() {
    let mut world = open();
    assert_eq!(world.named(Role::TreeItem), ["src", "README.md"]);
    world.press(Role::TreeItem, "src");
    assert_eq!(world.named(Role::TreeItem), ["src", "lib", "fetch.ts", "new.ts", "README.md"]);
    world.window.assert_accessible();
    world.key(Key::Down);
    world.key(Key::Right);
    assert!(world.named(Role::TreeItem).contains(&"deep.ts".to_owned()));
    world.key(Key::Left);
    world.key(Key::Left);
    world.key(Key::Left);
    assert_eq!(world.named(Role::TreeItem), ["src", "README.md"]);
    world.key(Key::End);
    world.key(Key::Enter);
    world.go(400);
    assert_eq!(world.surfaces(), ["files", "file:README.md"]);
}

#[test]
fn a_file_looked_at_gives_its_tab_to_the_next_until_it_is_kept() {
    let mut world = open();
    world.press(Role::TreeItem, "src");
    world.press(Role::TreeItem, "fetch.ts");
    assert_eq!(world.surfaces(), ["files", "file:src/fetch.ts"]);
    world.act(PanelAction::Activate("files".to_owned()));
    world.press(Role::TreeItem, "src");
    world.press(Role::TreeItem, "new.ts");
    assert_eq!(world.surfaces(), ["files", "file:src/new.ts"]);
    let row = world.el(Role::Tab, "new.ts");
    world.window.click(row);
    world.window.click(row);
    world.go(300);
    world.act(PanelAction::Activate("files".to_owned()));
    world.press(Role::TreeItem, "src");
    world.press(Role::TreeItem, "fetch.ts");
    assert_eq!(world.surfaces(), ["files", "file:src/fetch.ts", "file:src/new.ts"]);
}

#[test]
fn filters_by_typing() {
    let mut world = open();
    let field = world.el(Role::ComboBox, "Filter files");
    world.window.click(field);
    world.types("ts");
    let found = world.named(Role::ListItem);
    assert_eq!(found.len(), 3, "{found:?}");
    world.window.assert_accessible();
    world.key(Key::Down);
    world.window.key_with(Key::Enter, Mods { ctrl: true, ..Mods::default() });
    world.go(400);
    assert_eq!(world.surfaces().len(), 2);
    world.act(PanelAction::Activate("files".to_owned()));
    let field = world.el(Role::ComboBox, "Filter files");
    world.window.click(field);
    world.types("zzz");
    assert!(world.says("No file matches"));
    world.key(Key::Escape);
    assert!(!world.named(Role::TreeItem).is_empty());
    // With nothing typed Escape is the panel's.
    world.key(Key::Escape);
    world.go(400);
    assert!(world.window.find_role(Role::Group, "Side panel").is_none());
}

#[test]
fn shows_a_file_as_source_or_as_a_page() {
    let mut world = open();
    world.act(PanelAction::OpenFile { path: "src/fetch.ts".to_owned(), keep: true });
    let code = world.window.elements().into_iter().find(|found| found.text.as_deref().is_some_and(|text| text.contains("const b = 2;"))).unwrap();
    assert!(code.bounds.w > 60.0 && code.bounds.x < 900.0, "{code:?}");
    assert!(world.says("1\n2"));
    world.window.assert_accessible();
    world.act(PanelAction::OpenFile { path: "README.md".to_owned(), keep: true });
    assert!(world.says("Atlas") && !world.says("# Atlas"));
    world.press(Role::Radio, "Source");
    assert!(world.says("# Atlas"));
    world.window.assert_accessible();
}

#[test]
fn says_why_a_file_or_folder_cannot_be_shown() {
    let service = repository();
    service.fail_once("files:all", "No such folder.");
    let mut world = World::panel(service);
    world.show(Files);
    assert!(world.says("No such folder."));
    assert_eq!(world.named(Role::Group).iter().filter(|name| *name == "Files").count(), 1, "what the words are about");
    world.press(Role::Button, "Refresh");
    assert_eq!(world.named(Role::TreeItem).len(), 2);
    world.service.answer("files:read", &json!({ "path": "a.bin", "size": 2048, "binary": true, "truncated": false, "text": "" }));
    world.act(PanelAction::OpenFile { path: "a.bin".to_owned(), keep: true });
    assert!(world.says("a.bin isn't text"));
    world.press(Role::Button, "Open it in your editor");
    assert!(world.last("open:editor").contains("a.bin"));
    world.service.fail_once("files:read", "It was deleted.");
    world.act(PanelAction::OpenFile { path: "gone.ts".to_owned(), keep: true });
    assert!(world.says("It was deleted."));
}

#[test]
fn a_command_prints_ends_and_is_cleared() {
    let service = repository();
    service.answer("run:start", &"r1");
    let mut world = World::panel(service);
    world.app.run_in_panel("make check");
    world.go(400);
    assert!(world.says("$ make check"));
    world.emit("klein:run", &json!({ "runId": "r1", "chunk": "one\n\u{1b}[31mtwo\u{1b}[0m\n" }));
    world.go(50);
    assert!(world.says("two") && !world.says("[31m"));
    world.window.assert_accessible();
    // It would be lost with the panel.
    world.key(Key::Escape);
    world.go(300);
    world.press(Role::Button, "Stop");
    assert!(world.last("run:kill").contains("r1"));
    world.el(Role::Button, "Force stop");
    world.emit("klein:run", &json!({ "runId": "r1", "exitCode": 2 }));
    world.go(50);
    assert!(world.says("[exited with 2]"));
    world.press(Role::Button, "Clear output");
    assert!(!world.says("$ make check"));
}
