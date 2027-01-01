mod common;
use common::*;
use hayai::{Key, Role};
use klein_wire::{Payload, WireError};
use serde_json::{Value, json};

fn listing(path: &str, parent: Value, names: &[&str]) -> Value {
    let entries: Vec<Value> = names.iter().map(|n| json!({ "name": n, "path": format!("{}/{n}", path.trim_end_matches('/')), "repo": *n == "atlas" })).collect();
    json!({ "path": path, "parent": parent, "restricted": false, "home": "/home/ada", "entries": entries })
}
fn opened() -> World {
    let mut all = workspace();
    all["connections"] = json!([machine("local", "studio", "connected"), machine("m1", "tower", "connected")]);
    let mut w = World::of(&all);
    w.service.answer_with("folders:list", |a| {
        let all = serde_json::to_string(&a.values).unwrap();
        if all.contains("/home/ada/src") {
            Ok(Payload::of(&listing("/home/ada/src", json!("/home/ada"), &["atlas", "beta"])))
        } else if all.contains("/nowhere") {
            Err(WireError::Service("There is no such folder".into()))
        } else {
            Ok(Payload::of(&listing("/home/ada", json!("/home"), &["docs", "src", ".config"])))
        }
    });
    w.app.browsing.set(Some("m1".into()));
    w.go(700);
    w
}
fn rows(w: &World) -> Vec<String> {
    w.window.elements().into_iter().filter(|f| f.role == Role::ListItem).map(|f| f.name).collect()
}

#[test]
fn the_keys_walk_through_the_folders() {
    let mut w = opened();
    w.check("folders");
    assert!(w.sees("Choose a folder on tower"));
    assert_eq!(rows(&w).len(), 2, "hidden ones are not shown: {:?}", rows(&w));
    assert_eq!(w.focused(), "Folders");
    w.key(Key::Down);
    w.key(Key::Down);
    assert!(w.sees("Open \u{201c}src\u{201d}"));
    w.key(Key::Enter);
    w.go(200);
    assert!(rows(&w).iter().any(|r| r.contains("atlas")), "{:?}", rows(&w));
    assert!(w.sees("Open \u{201c}src\u{201d}"), "the folder itself, with nothing chosen in it");
    w.key(Key::Left);
    w.go(200);
    assert!(rows(&w).iter().any(|r| r.contains("docs")));
    assert!(w.sees("Open \u{201c}src\u{201d}"), "where it came from is chosen");
    w.click("Back");
    w.go(200);
    assert!(rows(&w).iter().any(|r| r.contains("atlas")));
}

#[test]
fn typing_filters_and_escape_goes_back_a_step_at_a_time() {
    let mut w = opened();
    w.type_text("sr");
    assert_eq!(rows(&w).len(), 1, "{:?}", rows(&w));
    w.type_text("x");
    assert!(w.sees("No folders match."));
    w.key(Key::Escape);
    assert_eq!(rows(&w).len(), 2);
    w.click("Show hidden folders");
    assert_eq!(rows(&w).len(), 3);
    w.click("New folder");
    assert_eq!(w.focused(), "New folder name");
    w.key(Key::Escape);
    assert!(!w.sees("New folder name") && w.dialogs() == 1);
    w.key(Key::Escape);
    w.go(600);
    assert_eq!(w.dialogs(), 0);
    assert!(w.app.browsing.peek().is_none());
}

#[test]
fn a_new_folder() {
    let mut w = opened();
    w.click("New folder");
    w.type_text("fresh");
    w.check("folders-new");
    w.service.answer("folders:make", &json!("/home/ada/fresh")).answer("folders:list", &listing("/home/ada", json!("/home"), &["docs", "fresh", "src"]));
    w.key(Key::Enter);
    w.go(200);
    assert!(serde_json::to_string(&w.heard("folders:make").unwrap()).unwrap().contains("fresh"));
    assert!(w.sees("Open \u{201c}fresh\u{201d}"), "{}", w.window.tree());
}

#[test]
fn a_typed_path() {
    let mut w = opened();
    w.click("Type a path");
    assert_eq!(w.focused(), "Folder path");
    w.ctrl(Key::Char('a'));
    w.type_text("~/src");
    w.key(Key::Enter);
    w.go(200);
    assert!(rows(&w).iter().any(|r| r.contains("atlas")), "{}", w.window.tree());
    w.click("Type a path");
    w.ctrl(Key::Char('a'));
    w.type_text("/nowhere");
    w.key(Key::Enter);
    w.go(200);
    w.check("folders-error");
    assert!(w.sees("There is no such folder") && rows(&w).iter().any(|r| r.contains("atlas")), "what was there stays");
}

#[test]
fn it_is_taken_or_not() {
    let mut w = opened();
    w.service.answer_with("projects:add-remote", |_| Err(WireError::Service("Not allowed there".into())));
    w.key(Key::Down);
    w.ctrl(Key::Enter);
    w.go(200);
    assert!(w.sees("Not allowed there"));
    assert!(serde_json::to_string(&w.heard("projects:add-remote").unwrap()).unwrap().contains("/home/ada/docs"));
}

#[test]
fn nothing_can_be_read_at_first() {
    let mut w = World::new();
    w.service.hold("folders:list");
    w.app.browsing.set(Some("local".into()));
    w.go(700);
    w.refuse("folders:list", "It went away");
    w.go(100);
    w.window.resize(720.0, 520.0, 1.0);
    w.go(40);
    w.check("folders-failed");
    assert!(w.sees("Couldn't load the folders on studio.") && w.sees("It went away"));
    w.click("Try again");
    w.allow("folders:list", &json!({ "restricted": true, "entries": [] }));
    w.go(200);
    assert!(w.sees("This server offers no projects."), "{}", w.window.tree());
}
