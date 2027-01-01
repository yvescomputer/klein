//! The search over the window, and the one in a chat.
mod common;
use common::*;
use hayai::*;
use klein_dialogs::find::{FindBar, Shown, Transcript};
use klein_model::find::{FindOrigin, FindPlace, FindSegment};
use serde_json::json;
use std::{cell::{Cell, RefCell}, rc::Rc, sync::Arc};

fn opened() -> World {
    let mut w = World::new();
    w.app.open_palette();
    w.go(600);
    w
}
/// The rows, and which one the keys are at.
fn rows(w: &World) -> Vec<(String, bool)> {
    w.window.elements().into_iter().filter(|f| f.role == Role::ListItem).map(|f| (f.name, w.window.semantics(f.el).selected == Some(true))).collect()
}
fn at(w: &World) -> usize {
    rows(w).iter().position(|r| r.1).unwrap()
}

#[test]
fn the_arrows_go_through_what_it_found() {
    let mut w = opened();
    w.check("palette");
    assert_eq!(w.focused(), "Search chats, projects and commands");
    assert!(rows(&w).len() > 3, "{}", w.window.tree());
    assert_eq!(at(&w), 0);
    w.key(Key::Up);
    assert_eq!(at(&w), 0, "it stops at the first");
    w.key(Key::Down);
    w.key(Key::Down);
    assert_eq!(at(&w), 2);
    w.type_text("a");
    assert_eq!(at(&w), 0, "another query starts from the top");
}

#[test]
fn enter_opens_a_chat() {
    let mut w = opened();
    w.type_text("old idea");
    w.key(Key::Enter);
    w.go(600);
    assert_eq!(w.dialogs(), 0);
    assert!(!w.app.palette_open.peek());
    assert_eq!(w.app.active_tab.get().and_then(|t| t.chat_id.clone()).as_deref(), Some("c3"));
}

#[test]
fn a_click_runs_a_command() {
    let mut w = opened();
    w.service.answer("worktrees:orphans", &json!([]));
    w.type_text("Clean up worktrees");
    let (e, _) = w.window.elements().into_iter().find(|f| f.role == Role::ListItem).map(|f| (f.el, f.name)).unwrap();
    w.window.click(e);
    w.go(700);
    assert!(w.sees("No unused worktrees."));
}

#[test]
fn it_searches_the_messages_too() {
    let mut w = opened();
    w.service.hold("chats:search");
    w.type_text("re");
    w.go(300);
    assert!(w.service.heard_on("chats:search").is_empty(), "two letters are too few");
    w.type_text("lay");
    w.go(100);
    assert!(w.service.heard_on("chats:search").is_empty(), "not while typing goes on");
    w.go(100);
    assert_eq!(w.heard("chats:search").unwrap()[0]["query"], "relay");
    assert!(w.sees("Searching chats\u{2026}"), "{}", w.window.tree());
    w.allow("chats:search", &json!([{ "chatId": "c3", "role": "user", "snippet": "the relay is slow" }]));
    w.go(40);
    w.check("palette-messages");
    assert!(w.sees("Found in chats") && rows(&w).iter().any(|r| r.0.contains("Old idea")));
}

#[test]
fn nothing_found_and_a_failed_search() {
    let mut w = opened();
    w.service.hold("chats:search");
    w.type_text("zzzz");
    w.go(200);
    w.refuse("chats:search", "broken");
    w.go(40);
    assert!(w.sees("Nothing matches.") && !w.sees("Searching chats\u{2026}"));
    w.key(Key::Escape);
    w.go(600);
    assert_eq!(w.dialogs(), 0);
}

#[test]
fn a_press_beside_it_and_a_narrow_window() {
    let mut w = opened();
    w.window.resize(720.0, 520.0, 1.0);
    w.go(40);
    w.check("palette-narrow");
    w.window.click_at(8.0, 510.0);
    w.go(600);
    assert_eq!(w.dialogs(), 0);
}

struct Chat {
    w: World,
    find: FindBar,
    shown: Rc<RefCell<Vec<Shown>>>,
    closed: Rc<Cell<u32>>,
    text: Signal<Vec<&'static str>>,
}
fn chat() -> Chat {
    let (find, kept) = (Rc::new(Cell::new(None)), Rc::new(Cell::new(None)));
    let (shown, closed): (Rc<RefCell<Vec<Shown>>>, Rc<Cell<u32>>) = Default::default();
    let (f, k, s, c) = (find.clone(), kept.clone(), shown.clone(), closed.clone());
    let w = World::beside(move |app| {
        let text = signal(vec!["The fetch failed", "Retry the fetch, then fetch again"]);
        k.set(Some(text));
        let bar = FindBar::new(app, Transcript {
            active: signal(true), aside: signal(false),
            segments: Box::new(move || text.get().iter().enumerate().map(|(i, t)| Arc::new(FindSegment::new(format!("m{i}"), *t, &[], true))).collect()),
            ready: signal(true), start: Box::new(|| FindOrigin::Place(FindPlace { segment: "m0".into(), start: 0 })), picked: Box::new(|| None), show: Box::new(move |s2| s.borrow_mut().push(s2.clone())),
            settle: Box::new(|| ()), taken_over: Box::new(|| ()), closed: Box::new(move || c.set(c.get() + 1)),
        });
        f.set(Some(bar));
        col().fill().child(bar.el())
    });
    Chat { w, find: find.get().unwrap(), shown, closed, text: kept.get().unwrap() }
}

#[test]
fn it_steps_through_the_matches() {
    let mut c = chat();
    c.find.open();
    c.w.go(300);
    assert_eq!(c.w.focused(), "Find in chat");
    c.w.type_text("fetch");
    c.w.go(300);
    c.w.check("find");
    assert!(c.w.sees("1 of 3"), "{}", c.w.window.tree());
    c.w.key(Key::Enter);
    assert!(c.w.sees("2 of 3"));
    c.w.click("Next match");
    assert!(c.w.sees("3 of 3"));
    assert_eq!(c.w.focused(), "Find in chat", "the keyboard stays in the field");
    c.w.key(Key::Enter);
    assert!(c.w.sees("1 of 3"), "around the end");
    c.w.window.key_with(Key::Enter, Mods { shift: true, ..Mods::default() });
    c.w.go(40);
    assert!(c.w.sees("3 of 3"));
    assert!(c.shown.borrow().len() >= 5);
    c.w.key(Key::Escape);
    c.w.go(300);
    assert!(!c.find.is_open() && c.closed.get() == 1 && !c.w.sees("Next match"));
}

#[test]
fn new_output_does_not_move_it() {
    let mut c = chat();
    c.find.open();
    c.w.go(200);
    c.w.type_text("fetch");
    c.w.go(300);
    c.w.key(Key::Enter);
    let before = c.find.current();
    c.text.update(|t| t.push("One more fetch"));
    c.w.go(400);
    assert!(c.w.sees("2 of 4"), "{}", c.w.window.tree());
    assert_eq!(c.find.current(), before);
}

#[test]
fn nothing_to_step_to() {
    let mut c = chat();
    c.find.open();
    c.w.go(200);
    c.w.type_text("zebra");
    c.w.go(400);
    c.w.check("find-none");
    let next = c.w.window.get("Next match");
    assert!(c.w.window.semantics(next).disabled, "{}", c.w.window.tree());
}
