//! What stands around the message: its menus, the docks on it, what is offered, spoken and dropped, and a new chat.

mod common;

use std::cell::RefCell;
use std::path::PathBuf;
use std::rc::Rc;

use common::*;
use hayai::{Input, Role};
use klein_app::{Microphone, Recording};
use serde_json::{Value, json};

fn options(w: &World) -> Vec<String> {
    w.names(Role::ListItem)
}
fn start() -> World {
    let mut w = open();
    w.app.new_chat_or_step();
    w.go(400);
    w
}
fn done(w: &mut World, turn: &str, answer: &str) {
    w.events("s-c1", [
        json!({ "type": "message.delta", "turnId": turn, "messageId": "m", "text": answer }),
        ended(turn),
    ]);
    w.go(600);
}

// ---- its buttons ----

#[test]
fn names_every_permission_and_changes_nothing_by_opening_the_menu() {
    let mut w = open();
    w.press("Permissions: Auto");
    for said in ["Just looking", "Ask first", "Auto", "Full access"] {
        assert!(options(&w).iter().any(|o| o.starts_with(said)), "{said} in {:?}", options(&w));
    }
    w.window.assert_accessible();
    assert!(w.service.heard_on("session:set-mode").is_empty());
    w.keys("up enter");
    w.go(300);
    assert_eq!(w.service.heard_on("session:set-mode").len(), 1, "{}", w.window.tree());
    assert!(w.has(Role::Button, "Permissions: Ask first"));
    assert!(w.window.get_role(Role::TextInput, "Message").is_focused());
}

#[test]
fn closes_a_menu_with_escape_and_with_its_button() {
    let mut w = open();
    for close in [true, false] {
        w.press("Permissions: Auto");
        assert!(!options(&w).is_empty());
        if close { w.keys("escape"); w.go(300); } else { w.press("Permissions: Auto"); }
        assert!(options(&w).is_empty(), "{:?}", options(&w));
    }
}

#[test]
fn finds_a_model_by_name_and_picks_it() {
    let mut w = open();
    let name = w.names(Role::Button).into_iter().find(|n| n.starts_with("Model: ")).unwrap();
    w.press(&name);
    w.types("hai");
    w.go(100);
    assert!(options(&w).iter().any(|o| o.contains("Haiku")), "{:?}", options(&w));
    w.window.assert_accessible();
    w.keys("enter");
    w.go(300);
    assert!(w.has(Role::Button, "Model: Haiku"), "{:?}", w.names(Role::Button));
    assert_eq!(w.text(), "");
}

#[test]
fn takes_a_model_id_nothing_matches() {
    let mut w = open();
    let name = w.names(Role::Button).into_iter().find(|n| n.starts_with("Model: ")).unwrap();
    w.press(&name);
    w.types("custom/model");
    w.keys("enter");
    w.go(300);
    assert_eq!(w.service.heard_on("session:set-model")[0][0]["model"], "custom/model");
}

#[test]
fn sets_how_hard_it_thinks() {
    let mut w = open();
    w.press("Reasoning: Default");
    assert_eq!(options(&w).len(), 4, "{:?}", options(&w));
    w.types("h");
    w.keys("enter");
    w.go(300);
    assert!(w.has(Role::Button, "Reasoning: High"), "{:?}", w.names(Role::Button));
}

#[test]
fn groups_the_reasoning_with_the_model_in_a_narrow_box() {
    let w = open_with(service(&workspace()), (380.0, 600.0));
    let buttons = w.names(Role::Button);
    assert!(buttons.iter().any(|b| b.starts_with("Model: ") && b.contains("Reasoning: Default")), "{buttons:?}");
    assert!(!buttons.iter().any(|b| b.starts_with("Reasoning")), "{buttons:?}");
}

// ---- suggestions ----

#[test]
fn offers_how_to_go_on_and_takes_it_with_tab() {
    let mut w = open_set(|s| s["composerSuggestions"] = json!(true));
    w.service.answer("reply:suggest", &"Run the tests");
    let turn = w.busy();
    done(&mut w, &turn, "The fix is ready.");
    assert!(w.window.tree().contains("Run the tests") || w.says("Run the tests"), "{:?}", w.service.heard_on("reply:suggest"));
    assert_eq!(w.text(), "");
    w.keys("tab");
    assert_eq!(w.text(), "Run the tests");
}

#[test]
fn walks_into_the_projects_other_chats() {
    let mut w = open();
    w.service.answer("chats:earlier-prompts", &json!([{ "text": "newest there" }, { "text": "oldest there" }]));
    w.keys("up");
    w.go(100);
    // This chat's own come first.
    assert_eq!(w.text(), "What about c1?");
    w.keys("up");
    assert_eq!(w.text(), "newest there");
    w.keys("up");
    assert_eq!(w.text(), "oldest there");
    w.keys("down down down");
    assert_eq!(w.text(), "");
    assert_eq!(w.service.heard_on("chats:earlier-prompts").len(), 1);
}

// ---- speaking ----

struct Tape;
impl Recording for Tape {
    fn finish(self: Box<Self>) -> Result<Vec<f32>, String> {
        Ok(vec![0.0; 16_000])
    }
    fn level(&self) -> f32 {
        0.4
    }
}
struct Mic(Rc<RefCell<bool>>);
impl Microphone for Mic {
    fn open(&self, opened: Box<dyn FnOnce(Result<Box<dyn Recording>, String>)>) {
        opened(if *self.0.borrow() { Ok(Box::new(Tape)) } else { Err("denied".into()) });
    }
}
fn speaking(allowed: bool) -> World {
    let mut w = open();
    w.service.answer("dictation:prepare", &Value::Null).answer("dictation:transcribe", &"Ask Claude and Codex.");
    w.app.set_microphone(Rc::new(Mic(Rc::new(RefCell::new(allowed)))));
    w.go(20);
    w
}

#[test]
fn writes_what_is_spoken_and_sends_nothing() {
    let mut w = speaking(true);
    w.press("Dictate message");
    assert!(w.has(Role::Button, "Stop dictation"), "{:?}", w.names(Role::Button));
    w.window.assert_accessible();
    w.press("Stop dictation");
    w.go(200);
    assert_eq!(w.text(), "Ask Claude and Codex.", "{:?}", w.service.heard());
    assert!(w.has(Role::Button, "Send"));
    assert!(w.sent().is_empty());
}

#[test]
fn throws_a_recording_away_with_escape() {
    let mut w = speaking(true);
    w.types("Fix");
    w.app.menu_command(klein_wire::MenuCommand::Dictate);
    w.go(100);
    assert!(w.has(Role::Button, "Stop dictation"), "{:?}", w.names(Role::Button));
    w.keys("escape");
    w.go(200);
    assert!(!w.has(Role::Button, "Stop dictation"));
    assert_eq!(w.text(), "Fix");
    assert!(w.service.heard_on("dictation:transcribe").is_empty());
}

#[test]
fn ends_a_recording_with_enter_instead_of_sending_half_a_message() {
    let mut w = speaking(true);
    w.types("Fix");
    w.app.menu_command(klein_wire::MenuCommand::Dictate);
    w.go(100);
    w.keys("enter");
    w.go(200);
    assert_eq!(w.text(), "Fix Ask Claude and Codex.");
    assert!(w.sent().is_empty());
}

#[test]
fn says_when_it_may_not_listen() {
    let mut w = speaking(false);
    w.press("Dictate message");
    assert!(w.says("microphone permissions"), "{}", w.window.tree());
    let field = w.window.get_role(Role::TextInput, "Message");
    w.window.click(field);
    w.keys("escape");
    w.go(300);
    assert!(!w.says("microphone permissions"));
}

// ---- folders and files ----

fn folder(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("klein-composer-{}", std::process::id())).join(name);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn mentions_dropped_folders_at_the_cursor() {
    let mut w = open();
    w.service.answer("files:place-folders", &json!([{ "path": "src/", "inside": true }, { "path": "/shared/old specs/", "inside": false }]));
    w.types("Compare with this");
    w.keys("home ctrl+right");
    w.window.move_to(500.0, 200.0);
    w.window.input(Input::Drop(vec![folder("src"), folder("old specs")]));
    w.go(300);
    assert_eq!(w.text(), "Compare @src/ \"/shared/old specs/\" with this");
    assert!(options(&w).is_empty());
}

#[test]
fn says_why_a_folder_could_not_be_placed() {
    let mut w = open();
    w.service.fail_once("files:place-folders", "That project no longer exists.");
    w.types("Look at");
    w.window.move_to(500.0, 200.0);
    w.window.input(Input::Drop(vec![folder("src")]));
    w.go(300);
    assert!(w.says("That project no longer exists."), "{}", w.window.tree());
    assert_eq!(w.text(), "Look at");
}

#[test]
fn pastes_pictures_and_files_as_attachments() {
    let mut w = open();
    w.service.answer("attachments:import", &json!([{ "id": "a", "name": "notes.txt", "path": "/k/notes.txt", "kind": "file", "previewUrl": "", "size": 12, "mimeType": "text/plain" }]));
    w.service.answer("attachments:discard", &Value::Null);
    let file = folder("in").join("notes.txt");
    std::fs::write(&file, "hi").unwrap();
    w.window.input(Input::PasteFiles(vec![file]));
    w.go(300);
    assert!(w.says("notes.txt"), "{:?}", w.service.heard());
    assert_eq!(w.text(), "");
    // The button comes with the pointer.
    let name = w.window.get("notes.txt");
    w.window.hover(name);
    w.go(200);
    w.press("Remove notes.txt");
    assert!(!w.has(Role::Button, "Remove notes.txt"), "{}", w.window.tree());
    let field = w.window.get_role(Role::TextInput, "Message");
    w.window.click(field);
    w.window.input(Input::Paste("plain words".into()));
    w.go(40);
    assert_eq!(w.text(), "plain words");
}

// ---- docks ----

fn list(w: &mut World, title: &str, steps: &[(&str, &str)], version: u32) {
    let items: Vec<Value> = steps.iter().enumerate().map(|(i, (text, status))| json!({ "id": format!("s{i}"), "text": text, "status": status, "updatedAt": 0 })).collect();
    w.emit("klein:checklist", &json!({ "chatId": "c1", "checklist": {
        "chatId": "c1", "title": title, "items": items, "source": "agent", "version": version, "agentSyncedVersion": version, "updatedAt": version,
    } }));
    w.go(300);
}

#[test]
fn shows_the_checklists_step_at_hand_and_all_of_it_once_opened() {
    let mut w = open();
    list(&mut w, "Move the checks", &[("Step 0", "completed"), ("Step 1", "in_progress"), ("Step 2", "pending")], 1);
    w.press("Move the checks, 1 of 3, Step 1");
    assert!(w.says("Step 0") && w.says("Step 2"), "{}", w.window.tree());
    w.window.assert_accessible();
}

#[test]
fn hides_a_finished_checklist_until_it_changes() {
    let mut w = open();
    list(&mut w, "Checklist", &[("Step 0", "completed")], 1);
    assert!(w.says("Checklist done"), "{}", w.window.tree());
    w.press("Hide completed checklist bar");
    assert!(!w.says("Checklist done"));
    list(&mut w, "Checklist", &[("Step 0", "completed"), ("Step 1", "pending")], 2);
    assert!(w.says("Step 1"));
}

// ---- asleep, starting, failed ----

fn waking() -> World {
    let s = service(&workspace());
    s.hold("session:start");
    open_with(s, WIDE)
}

#[test]
fn takes_a_message_while_its_agent_starts_and_shows_what_it_waits_for() {
    let mut w = waking();
    w.types("fix the date");
    assert!(w.window.semantics(w.button("Attach files")).disabled);
    w.keys("enter");
    w.go(300);
    assert_eq!(w.text(), "");
    assert!(w.has(Role::Button, "Queued until Claude Code starts"), "{:?}", w.names(Role::Button));
    assert!(w.says("fix the date"));
    assert!(w.has(Role::Button, "Edit queued message") && w.has(Role::Button, "Remove from queue"));
    w.window.assert_accessible();
}

#[test]
fn recovery_actions_share_the_first_line() {
    let mut w = waking();
    w.types("fix the date");
    w.refuse("session:start", "Not logged in. Please run /login");
    w.go(500);
    let title = w.window.on_screen(w.window.find("Claude Code is signed out.").unwrap());
    let setup = w.window.on_screen(w.button("Open setup"));
    let retry = w.window.on_screen(w.button("Try again"));
    assert_eq!(setup.y, title.y - 3.0);
    assert_eq!(retry.y, setup.y);
}

#[test]
fn keeps_the_text_beside_the_error_when_the_agent_does_not_start() {
    let mut w = waking();
    w.types("fix the date");
    w.refuse("session:start", "Not signed in");
    w.go(500);
    assert_eq!(w.text(), "fix the date");
    assert!(w.has(Role::Button, "Try again"), "{:?} {}", w.names(Role::Button), w.window.tree());
    w.window.assert_accessible();
    let asked = w.service.heard_on("session:start").len();
    w.press("Try again");
    assert!(w.service.heard_on("session:start").len() > asked);
}

// ---- a new chat ----

#[test]
fn starts_a_chat_from_its_page() {
    let mut w = start();
    assert!(w.window.elements().iter().any(|f| f.role == Role::Heading), "{}", w.window.tree());
    w.window.assert_accessible();
    assert!(w.has(Role::Button, "Folder: atlas"), "{:?}", w.names(Role::Button));
    w.types("Build it");
    w.keys("enter");
    w.go(400);
    assert_eq!(w.service.heard_on("session:start-and-prompt").len(), 1, "{}", w.window.tree());
}

#[test]
fn says_why_a_chat_did_not_start_and_keeps_its_message() {
    let mut w = start();
    w.service.fail_once("session:start-and-prompt", "No space left.");
    w.types("Build it");
    w.keys("enter");
    w.go(400);
    assert!(w.says("No space left."), "{}", w.window.tree());
    assert_eq!(w.text(), "Build it");
    w.window.assert_accessible();
}

#[test]
fn picks_another_folder_by_typing() {
    let mut w = start();
    w.press("Folder: atlas");
    assert!(options(&w).iter().any(|o| o.starts_with("notes")), "{}", w.window.tree());
    w.window.assert_accessible();
    w.types("not");
    w.keys("enter");
    w.go(300);
    assert!(w.has(Role::Button, "Folder: notes"), "{:?}", w.names(Role::Button));
    assert!(w.window.get_role(Role::TextInput, "Message").is_focused());
}

#[test]
fn clears_the_folder_search_before_it_closes() {
    let mut w = start();
    w.press("Folder: atlas");
    w.types("zzz");
    assert!(w.says("No folder matches"));
    w.keys("escape");
    assert!(!options(&w).is_empty());
    w.keys("escape");
    w.go(300);
    assert!(options(&w).is_empty());
}

#[test]
fn takes_the_folder_away() {
    let mut w = start();
    w.press("Remove folder atlas");
    assert!(w.has(Role::Button, "Add folder"), "{:?}", w.names(Role::Button));
    assert!(!w.has(Role::Button, "Remove folder atlas"));
}

#[test]
fn keeps_each_drafts_words_apart() {
    let mut w = open();
    w.types("for the first");
    w.app.activate("t2");
    w.go(300);
    assert_eq!(w.text(), "");
    w.types("second");
    w.app.activate("t1");
    w.go(300);
    assert_eq!(w.text(), "for the first");
    assert_eq!(w.app.draft_text("t2"), "second");
}

#[test]
fn fits_a_new_chat_in_a_narrow_window() {
    let mut w = open_with(service(&workspace()), (720.0, 520.0));
    w.app.new_chat_or_step();
    w.go(400);
    w.window.assert_accessible();
    for name in ["Folder: atlas", "Attach files", "Dictate message"] {
        let r = w.window.on_screen(w.button(name));
        assert!(r.x >= 0.0 && r.x + r.w <= 720.0 && r.y >= 0.0 && r.y + r.h <= 520.0, "{name} {r:?}");
    }
}

#[test]
fn a_start_that_failed_for_the_sign_in_says_so_once() {
    let mut w = start();
    w.service.answer("providers:detect", &json!([{ "provider": "claude", "installed": true, "authenticated": false }]));
    w.app.refresh_providers("local");
    w.go(300);
    assert!(w.window.find("Claude Code may be signed out.").is_some(), "{}", w.window.tree());
    let page = w.front().id.clone();
    w.service.fail_once("session:start-and-prompt", "Not logged in. Please run /login");
    drop(w.app.send_from_draft(&page, says("Hello")));
    w.go(600);
    assert!(w.window.find("Claude Code is signed out.").is_some(), "{}", w.window.tree());
    assert!(w.window.find("Claude Code may be signed out.").is_none());
    w.press("Open setup");
    assert_eq!(w.app.onboarding.peek(), Some(klein_app::Onboarding::Welcome));
}

#[test]
fn checklist_rounds_only_the_corners_away_from_the_composer() {
    let mut w = open();
    list(&mut w, "Checklist", &[("Draft", "pending")], 1);
    let bounds = w.window.elements().into_iter().find(|e| e.name == "Live checklist").unwrap().bounds;
    let inset = 16.0; // The horizontal margin of .composer-dock-row.
    let left = (bounds.x + inset) as u32;
    let right = (bounds.x + bounds.w - inset) as u32 - 1;
    let top = bounds.y as u32;
    let bottom = (bounds.y + bounds.h) as u32 - 1;
    let picture = w.window.picture();
    // The composer's shadow can shift a channel by one near the ends.
    let surface = picture.pixel(left + 24, bottom);
    let filled = |x, y| picture.pixel(x, y).iter().zip(surface).all(|(a, b)| a.abs_diff(b) <= 1);
    for x in [left + 1, right - 1] {
        assert!(!filled(x, top + 1));
        assert!(filled(x, bottom));
    }
}
