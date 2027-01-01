mod common;
use common::*;
use hayai::Key;
use klein_wire::{Payload, WireError};
use serde_json::{Value, json};

fn orphan(name: &str, more: Value) -> Value {
    let mut o = json!({ "path": format!("/home/you/.klein/worktrees/{name}"), "projectId": "p1", "dirty": false, "unmerged": 0 });
    for (k, v) in more.as_object().unwrap() {
        o[k] = v.clone();
    }
    o
}
fn opened(all: Value) -> World {
    let mut w = World::new();
    w.service.answer("worktrees:orphans", &all).answer("worktrees:remove-orphan", &Value::Null);
    w.app.worktrees_open.set(true);
    w.go(700);
    w
}
fn removed(w: &World) -> Vec<String> {
    w.service.heard_on("worktrees:remove-orphan").iter().map(|a| serde_json::to_string(a).unwrap()).collect()
}

#[test]
fn nothing_to_clean_up() {
    let w = opened(json!([]));
    assert!(w.sees("No unused worktrees."));
}

#[test]
fn from_the_search() {
    let mut w = World::new();
    w.service.answer("worktrees:orphans", &json!([]));
    w.app.open_palette();
    w.go(700);
    w.type_text("Clean up worktrees");
    w.go(700);
    w.key(Key::Enter);
    w.go(700);
    assert!(w.sees("No unused worktrees."));
}

#[test]
fn a_clean_one_goes_at_once_and_the_keyboard_stays() {
    let mut w = opened(json!([orphan("one", json!({})), orphan("two", json!({}))]));
    w.check("worktrees");
    w.service.answer("worktrees:orphans", &json!([orphan("two", json!({}))]));
    w.click("Remove one");
    w.go(100);
    assert!(removed(&w)[0].contains("worktrees/one") && removed(&w)[0].contains("false"), "{:?}", removed(&w));
    assert!(!w.sees("Remove one"));
    assert_eq!(w.focused(), "Remove two");
    w.service.answer("worktrees:orphans", &json!([]));
    w.key(Key::Enter);
    w.go(100);
    assert!(w.sees("No unused worktrees."));
    assert_eq!(w.focused(), "Done");
    w.key(Key::Enter);
    w.go(700);
    assert_eq!(w.dialogs(), 0);
}

#[test]
fn one_with_work_asks_first() {
    let mut w = opened(json!([orphan("one", json!({ "dirty": true, "unmerged": 2 }))]));
    w.check("worktrees-work");
    assert!(w.sees("uncommitted changes") && w.sees("2 unmerged commits"));
    w.click("Remove one");
    w.go(500);
    w.check("worktrees-ask");
    assert!(w.sees("Remove one?") && removed(&w).is_empty());
    w.key(Key::Escape);
    w.go(500);
    assert!(!w.sees("Remove one?") && removed(&w).is_empty());
    w.click("Remove one");
    w.go(500);
    w.click("Remove anyway");
    w.go(500);
    assert!(removed(&w)[0].contains("true"));
}

#[test]
fn several_without_work_at_once_and_what_failed() {
    let mut w = opened(json!([orphan("one", json!({})), orphan("two", json!({})), orphan("three", json!({ "dirty": true }))]));
    w.service.answer_with("worktrees:remove-orphan", |a| if serde_json::to_string(&a.values).unwrap().contains("/two") { Err(WireError::Service("It is locked".into())) } else { Ok(Payload::of(&Value::Null)) });
    w.service.answer("worktrees:orphans", &json!([orphan("two", json!({})), orphan("three", json!({ "dirty": true }))]));
    w.click("Remove 2 without work");
    w.go(200);
    w.check("worktrees-failed");
    assert_eq!(removed(&w).len(), 2);
    assert!(w.sees("two: It is locked") && w.sees("Remove three") && !w.sees("Remove one"), "{}", w.window.tree());
}

#[test]
fn they_cannot_be_listed() {
    let mut w = World::new();
    w.service.answer_with("worktrees:orphans", |_| Err(WireError::Service("No git here".into())));
    w.app.worktrees_open.set(true);
    w.window.resize(720.0, 520.0, 1.0);
    w.go(700);
    w.check("worktrees-narrow");
    assert!(w.sees("No git here"));
}
