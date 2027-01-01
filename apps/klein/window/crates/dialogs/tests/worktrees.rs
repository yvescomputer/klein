mod common;
use common::*;
use serde_json::json;

#[test]
fn nothing_to_clean_up() {
    let mut w = World::new();
    w.service.answer("worktrees:orphans", &json!([]));
    w.app.worktrees_open.set(true);
    w.go(700);
    println!("{}", w.window.tree());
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
    println!("{}", w.window.tree());
    w.key(hayai::Key::Enter);
    w.go(700);
    println!("{}", w.window.tree());
    assert!(w.sees("No unused worktrees."));
}
