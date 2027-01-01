mod common;
use common::*;
use hayai::{Key, Role};
use klein_wire::{Payload, WireError};
use serde_json::{Value, json};

fn plain() -> Value {
    json!({ "effective": { "copy": [".env*"], "command": "pnpm install" } })
}
fn opened(setup: &Value) -> World {
    let mut w = World::new();
    w.service.answer("projects:setup", setup).answer("worktrees:orphans", &json!([])).answer("projects:save-setup", setup)
        .answer("projects:update", &project("p1", "atlas")).answer("projects:pick-folder", &json!("/home/you/shared")).answer("machines:call", &Value::Null);
    w.app.open_project_settings("p1");
    w.go(700);
    w
}
fn said(w: &World, channel: &str) -> String {
    serde_json::to_string(&w.heard(channel)).unwrap()
}

#[test]
fn nothing_changed_just_closes() {
    let mut w = opened(&plain());
    w.check("project");
    assert!(w.sees("Folders") && w.sees("New worktrees"));
    w.click("Save");
    w.go(700);
    assert_eq!(w.dialogs(), 0);
    assert!(w.heard("projects:update").is_none() && w.heard("projects:save-setup").is_none());
}

#[test]
fn a_name_a_color_and_a_symbol() {
    let mut w = opened(&plain());
    let name = w.window.get("Project name");
    w.window.click(name);
    w.ctrl(Key::Char('a'));
    w.type_text("Atlas two");
    w.click("Change icon");
    w.go(300);
    w.check("project-icons");
    w.click("violet");
    w.click("rocket");
    w.click("Save");
    w.go(700);
    let all = said(&w, "projects:update");
    assert!(all.contains("Atlas two") && all.contains("violet") && all.contains("rocket"), "{all}");
    assert_eq!(w.dialogs(), 0);
}

#[test]
fn changes_are_not_lost_by_a_slip() {
    let mut w = opened(&plain());
    let command = w.window.elements().into_iter().find(|f| f.role == Role::TextInput && f.name.contains("Setup command")).map(|f| f.el).unwrap_or_else(|| panic!("{}", w.window.tree()));
    w.window.click(command);
    w.type_text(" --frozen");
    w.window.click_at(5.0, 5.0);
    w.go(500);
    w.check("project-discard");
    assert!(w.sees("Discard changes?"), "{}", w.window.tree());
    w.key(Key::Escape);
    w.go(500);
    assert!(!w.sees("Discard changes?") && w.dialogs() == 1);
    w.click("Close");
    w.go(500);
    w.click("Discard");
    w.go(700);
    assert_eq!(w.dialogs(), 0);
    assert!(w.app.project_settings.peek().is_none());
}

#[test]
fn what_cannot_be_saved_is_said() {
    let mut w = opened(&plain());
    w.service.answer_with("projects:update", |_| Err(WireError::Service("The disk is full".into())));
    let name = w.window.get("Project name");
    w.window.click(name);
    w.type_text("!");
    w.click("Save");
    w.go(100);
    assert!(w.sees("The disk is full") && w.dialogs() == 1);
    w.service.answer_with("projects:update", |_| Ok(Payload::of(&project("p1", "atlas!"))));
    w.click("Save");
    w.go(700);
    assert_eq!(w.dialogs(), 0);
}

#[test]
fn the_setup_of_the_repository() {
    let mut w = opened(&json!({ "repo": { "copy": [".env"], "command": "make setup" }, "effective": { "copy": [".env"], "command": "make setup" }, "repoAllowed": false }));
    w.check("project-repo");
    assert!(w.sees("Repository") && w.sees("Requires approval here and after each change."), "{}", w.window.tree());
    let allow = w.window.get_role(Role::Switch, "Run the repository's command");
    _ = allow.reveal();
    w.go(500);
    w.window.click(allow);
    w.go(40);
    assert_eq!(w.window.semantics(allow).checked, Some(true), "{}", w.window.tree());
    assert!(w.sees("Requires approval here and after each change. Saving also runs it in this chat's worktree.") || w.sees("Requires approval here and after each change."));
    w.click("Save");
    w.go(700);
    assert!(said(&w, "projects:save-setup").contains("make setup"), "{}", w.window.tree());
}

#[test]
fn a_setup_that_cannot_be_read() {
    let mut w = World::new();
    w.service.answer_with("projects:setup", |_| Err(WireError::Service("Not there".into()))).answer("worktrees:orphans", &json!([])).answer("machines:call", &Value::Null);
    w.app.open_project_settings("p1");
    w.window.resize(720.0, 520.0, 1.0);
    w.go(700);
    w.check("project-narrow");
    assert!(w.sees("Not there"));
}
