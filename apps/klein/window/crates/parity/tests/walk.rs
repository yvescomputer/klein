//! The walk presses, types and opens what Electron's did. The window here is a few controls that write down what happens to them.

use hayai::{testing::Picture, *};
use klein_parity::{Reference, Stage, walk};
use serde_json::{Value, json};
use std::{cell::RefCell, path::PathBuf, rc::Rc};

fn node(tag: &str, at: [i32; 4], more: Value) -> Value {
    let mut n = json!({"tag": tag, "box": at, "style": {"display": "block"}});
    n.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
    n
}

/// A reference with just what the walk reads.
fn reference(name: &str, states: &[&str], tree: Value, skipped: &str) -> Reference {
    let dir = PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join(name);
    for s in states {
        let layout = json!({"size": [400, 400], "clock": {"loaded": 1e12, "now": 1e12 + 5000.0}, "tree": tree});
        Picture { w: 800, h: 800, rgba: vec![0; 800 * 800 * 4] }.save(dir.join(format!("dark/chat/{s}.png"))).unwrap();
        std::fs::write(dir.join(format!("dark/chat/{s}.json")), layout.to_string()).unwrap();
    }
    std::fs::write(dir.join("dark/chat/tour-chat.json"), json!({"problems": [format!("{skipped}: not found")]}).to_string()).unwrap();
    Reference::open(&dir, "dark").unwrap()
}

#[test]
fn it_does_what_the_tour_did() {
    let tree = node("body", [0, 0, 400, 400], json!({"kids": [
        node("nav", [0, 0, 100, 400], json!({"id": "chats-sidebar", "aria-label": "Chats"})),
        node("main", [100, 0, 300, 400], json!({"id": "workspace", "kids": [
            node("button", [100, 40, 300, 20], json!({"text": "Worked for 12s", "aria-expanded": "true"})),
            node("button", [100, 80, 300, 20], json!({"text": "Reasoning", "aria-expanded": "false"})),
            // The second of two with this name.
            node("button", [100, 160, 300, 20], json!({"aria-label": "Model: Claude Code"})),
        ]})),
    ]}));
    let reference = reference("walk", &["window", "navigation", "chat-menu", "sort-and-filter", "transcript", "context", "permission", "model", "commands", "clear", "mentions", "typed", "search"], tree, "permission");
    let log: Rc<RefCell<Vec<String>>> = Rc::default();
    let l = log.clone();
    let build = move |stage: &Stage| {
        let note = { let l = l.clone(); move |s: &str| l.borrow_mut().push(s.to_string()) };
        let (open, bar, words) = (signal(false), signal(false), signal(String::new()));
        let n = note.clone();
        stage.on_command(move |c| {
            n(&format!("command {c}"));
            if c == "toggle-history" { bar.set(true) }
        });
        let press = |name: &str, y: f32| {
            let (n, name2) = (note.clone(), name.to_string());
            row().pin(Some(100.0), Some(y), None, None).size(300.0, 20.0).role(Role::Button).label(name.to_string()).on_click(move || n(&format!("{name2} at {y}")))
        };
        let n = note.clone();
        let chat = row().size(90.0, 30.0).role(Role::Tab).label("First chat").on_event(move |e| {
            if let Event::Down(p) = e && p.button == PointerButton::Right { n(&format!("menu at {},{}", p.wx, p.wy)); return true; }
            false
        });
        let filter = { let n = note.clone(); row().size(20.0, 20.0).role(Role::Button).label("Filter chats").on_click(move || n("filter")) };
        let n = note.clone();
        let worked = press("Worked for 14s", 40.0).expanded(open).on_click(move || { n("expand"); open.set(true) });
        let field = input(words).label("Message").pin(Some(100.0), Some(300.0), None, None).size(300.0, 30.0);
        let n = note.clone();
        effect(move || { let w = words.get(); if !w.is_empty() { n(&format!("says {w}")) } });
        col().fill().children([
            col().size(100.0, 400.0).role(Role::Group).label("Chats").visible(bar).children([chat, filter]),
            worked, press("Reasoning", 80.0).expanded(false), press("Pin context", 100.0), press("Permissions", 120.0), press("Model: other", 140.0), press("Model: Claude Code", 160.0), field,
        ])
    };
    let (shot, problems) = walk(&reference, "chat", "search", true, &build).unwrap();
    assert!(problems.is_empty(), "{problems:?}");
    let log = log.take();
    let at = |s: &str| log.iter().position(|l| l == s).unwrap_or_else(|| panic!("no {s} in {log:#?}"));
    let order = ["command toggle-history", "menu at 20,8", "filter", "expand", "Pin context at 100", "Model: Claude Code at 160", "says /", "says @", "says Check this", "command search"].map(at);
    assert!(order.is_sorted(), "{log:#?}");
    // What the tour did not find is not pressed here either, and menus stay closed.
    assert!(!log.iter().any(|l| l.starts_with("Permissions") || l.starts_with("Reasoning") || l.starts_with("Model: other")), "{log:#?}");
    assert_eq!(shot.size, (400.0, 400.0));
}

#[test]
fn it_says_what_it_could_not_do() {
    let reference = reference("lost", &["window", "navigation", "sort-and-filter"], node("body", [0, 0, 400, 400], json!({})), "nothing");
    let (_, problems) = walk(&reference, "chat", "sort-and-filter", true, &|_| col().fill()).unwrap();
    assert!(problems.iter().any(|p| p.contains("command toggle-history")) && problems.iter().any(|p| p == "sort and filter: found no sort or filter or view"), "{problems:?}");
}
