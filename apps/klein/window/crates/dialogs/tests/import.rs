mod common;
use common::*;
use hayai::Key;
use klein_wire::WireError;
use serde_json::{Value, json};

const NOW: f64 = 1_700_000_000_000.0;
fn found(id: &str, provider: &str, title: &str, more: Value) -> Value {
    let mut c = json!({ "provider": provider, "nativeSessionId": id, "title": title, "cwd": "/home/you/atlas", "createdAt": NOW - 1e7, "updatedAt": NOW - 1e6 });
    for (k, v) in more.as_object().unwrap() {
        c[k] = v.clone();
    }
    c
}
fn list() -> Value {
    json!({ "chats": [
        found("a", "claude", "Fix the parser", json!({ "branch": "main" })),
        found("b", "codex", "Write the docs", json!({ "cwd": "/home/you/notes" })),
        found("c", "claude", "Here already", json!({ "chatId": "c1" })),
        found("d", "claude", "Lost", json!({ "missingFolder": true })),
    ], "errors": [] })
}
fn opened(list: &Value, folder: Option<&str>) -> World {
    let mut w = World::new();
    w.service.answer("chats:importable", list);
    w.app.importing.set(Some(folder.map(String::from)));
    w.go(700);
    w
}
fn taken(id: &str, chat_id: &str) -> Value {
    let mut c = chat(chat_id, "p1", "Fix the parser", 0.0);
    c["messageCount"] = json!(3);
    json!({ "provider": "claude", "nativeSessionId": id, "chat": c })
}

#[test]
fn choosing_and_narrowing() {
    let mut w = opened(&list(), None);
    w.check("import");
    assert_eq!(w.focused(), "Search chats to import");
    assert!(w.sees("All 2") && w.sees("1 is in Klein already.") && !w.sees("Here already") && !w.sees("Lost"), "{}", w.window.tree());
    w.click("Select all 2");
    assert!(w.sees("Import 2 chats"));
    w.click("Select none");
    w.click("Codex 1");
    assert!(w.sees("Write the docs") && !w.sees("Fix the parser"));
    w.click("All 2");
    w.click("Show");
    assert!(w.sees("Here already") && w.sees("Open Here already"));
    let field = w.window.get("Search chats to import");
    w.window.click(field);
    w.type_text("zzz");
    assert!(w.sees("No chats match."));
}

#[test]
fn a_single_one_opens() {
    let mut w = opened(&list(), None);
    w.click("Fix the parser");
    w.service.answer("chats:import", &json!({ "chats": [taken("a", "c9")], "failed": [] }));
    w.click("Import");
    w.go(700);
    assert_eq!(w.dialogs(), 0, "{}", w.window.tree());
    assert!(serde_json::to_string(&w.heard("chats:import").unwrap()).unwrap().contains("\"a\""));
}

#[test]
fn it_cannot_be_closed_while_it_imports() {
    let mut w = opened(&list(), None);
    w.service.hold("chats:import");
    w.click("Select all 2");
    w.click("Import 2 chats");
    w.go(300);
    w.check("import-busy");
    assert!(w.sees("Importing 1 of 2\u{2026}"));
    w.key(Key::Escape);
    w.go(700);
    assert_eq!(w.dialogs(), 1);
    w.allow("chats:import", &json!({ "chats": [taken("a", "c9")], "failed": [{ "provider": "codex", "nativeSessionId": "b", "message": "It is damaged" }] }));
    w.go(100);
    w.check("import-done");
    assert!(w.sees("Imported 1 chat to the project sidebar.") && w.sees("Write the docs: It is damaged") && w.sees("Done"), "{}", w.window.tree());
    w.key(Key::Escape);
    w.go(700);
    assert_eq!(w.dialogs(), 0);
}

#[test]
fn of_one_project_first() {
    let mut w = opened(&list(), Some("/home/you/notes"));
    assert!(w.sees("Write the docs") && !w.sees("Fix the parser"));
    w.window.resize(720.0, 520.0, 1.0);
    w.go(40);
    w.check("import-narrow");
    w.click("Show all folders");
    assert!(w.sees("Fix the parser"));
}

#[test]
fn none_or_not_readable() {
    let w = opened(&json!({ "chats": [], "errors": [] }), None);
    assert!(w.sees("No Claude Code or Codex chats on this computer."));
    drop(w);
    let mut w = World::new();
    w.service.answer_with("chats:importable", |_| Err(WireError::Service("No permission".into())));
    w.app.importing.set(Some(None));
    w.go(700);
    assert!(w.sees("No permission"));
}
