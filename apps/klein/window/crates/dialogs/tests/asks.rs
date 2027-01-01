//! Names, yes or no, and what a new pet is to look like.
mod common;
use common::*;
use hayai::Key;
use klein_app::{Confirm, PresetDialog, Rename};
use serde_json::json;
use std::{cell::Cell, rc::Rc};

fn confirm(ran: &Rc<Cell<u32>>) -> Confirm {
    let ran = ran.clone();
    Confirm {
        title: "Delete this chat?".into(), body: "It can't be brought back.".into(), list: vec!["Old idea".into()], confirm_label: "Delete".into(), danger: true, cancel_default: false, acknowledge: false,
        run: Rc::new(move |_| ran.set(ran.get() + 1)),
    }
}

#[test]
fn yes_or_no() {
    let mut w = World::new();
    let ran = Rc::new(Cell::new(0));
    w.app.confirm.set(Some(confirm(&ran)));
    w.go(500);
    w.check("confirm");
    assert!(w.sees("Delete this chat?") && w.sees("Old idea"));
    assert_eq!(w.focused(), "Delete");
    w.key(Key::Escape);
    w.go(500);
    assert_eq!((w.dialogs(), ran.get()), (0, 0));
    w.app.confirm.set(Some(confirm(&ran)));
    w.go(500);
    w.key(Key::Enter);
    w.go(500);
    assert_eq!((w.dialogs(), ran.get()), (0, 1));
    w.app.confirm.set(Some(Confirm { cancel_default: true, ..confirm(&ran) }));
    w.go(500);
    w.key(Key::Enter);
    w.go(500);
    assert_eq!((w.dialogs(), ran.get()), (0, 1), "Enter does not do it");
}

#[test]
fn a_notice_has_one_button() {
    let mut w = World::new();
    let ran = Rc::new(Cell::new(0));
    w.app.confirm.set(Some(Confirm { acknowledge: true, danger: false, confirm_label: "OK".into(), ..confirm(&ran) }));
    w.go(500);
    assert!(!w.sees("Cancel"));
    w.click("OK");
    w.go(500);
    assert_eq!(w.dialogs(), 0);
}

#[test]
fn one_question_after_another() {
    let mut w = World::new();
    let ran = Rc::new(Cell::new(0));
    let second = confirm(&ran);
    w.app.confirm.set(Some(Confirm { title: "First?".into(), run: Rc::new(move |app| app.confirm.set(Some(second.clone()))), ..confirm(&ran) }));
    w.go(500);
    w.key(Key::Enter);
    w.go(500);
    assert!(w.sees("Delete this chat?") && !w.sees("First?"), "{}", w.window.tree());
}

#[test]
fn a_chat_gets_another_name() {
    let mut w = World::new();
    w.app.rename.set(Some(Rename::Chat { chat_id: "c1".into(), initial: "Retry the fetch".into() }));
    w.go(500);
    w.check("rename");
    assert_eq!(w.focused(), "Rename chat");
    let go = w.window.get_role(hayai::Role::Button, "Rename");
    assert!(w.window.semantics(go).disabled, "it is its name already");
    w.type_text("Fetch twice");
    w.key(Key::Enter);
    w.go(500);
    assert_eq!(w.dialogs(), 0);
    assert!(format!("{:?}", w.heard("chats:rename")).contains("Fetch twice"));
    w.app.rename.set(Some(Rename::Project { project_id: "p1".into(), initial: "atlas".into() }));
    w.go(500);
    assert!(w.sees("Rename project"));
    w.click("Cancel");
    w.go(500);
    assert!(w.app.rename.peek().is_none());
}

#[test]
fn a_preset_is_saved_with_the_name_it_suggests() {
    let mut w = World::new();
    w.service.answer("settings:update", &json!(null));
    w.app.preset_dialog.set(Some(PresetDialog::Save));
    w.go(500);
    w.check("preset");
    w.key(Key::Enter);
    w.go(500);
    assert_eq!(w.dialogs(), 0);
    assert_eq!(w.app.settings.with(|s| s.presets.len()), 1);
}

#[test]
fn a_new_pet() {
    let mut w = World::new();
    w.app.hatch_open.set(true);
    w.go(500);
    w.check("hatch");
    assert_eq!(w.focused(), "Name");
    w.type_text("Momo");
    w.key(Key::Tab);
    assert_eq!(w.focused(), "What it looks like");
    w.type_text("a capybara");
    w.key(Key::Enter);
    assert_eq!(w.dialogs(), 1, "Enter is a new line there");
    w.ctrl(Key::Enter);
    w.go(500);
    assert_eq!(w.dialogs(), 0);
}
