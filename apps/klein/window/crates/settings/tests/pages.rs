//! What the pages do beside saving a switch.

mod common;

use common::*;
use hayai::{Key, Role};
use klein_app::SettingsSection as S;
use klein_wire::{Payload, WireError};
use serde_json::{Value, json};
use std::sync::{Arc, atomic::{AtomicBool, Ordering}};

// ---- General ----

#[test]
fn notifications_are_off_or_one_of_two_styles() {
    let mut w = World::at(service(&with(|w| w["settings"]["notifications"] = json!(true))), S::General);
    w.says("Notify when chats finish");
    w.press(Role::Radio, "Off");
    w.silent("Notify when chats finish");
    let island = w.named(Role::Radio, "Off");
    island.focus();
    w.key(Key::Right);
    w.go(500);
    assert!(w.on(Role::Radio, "Island") && w.named(Role::Radio, "Island").is_focused());
    assert_eq!((w.saved()["notifications"].clone(), w.app.settings.peek().notification_style.as_str()), (json!(true), "island"));
}

#[test]
fn computers_are_linked_with_a_code() {
    let s = service(&with(|w| w["settings"]["telemetryEnabled"] = json!(true)));
    s.hold("analytics:link");
    let mut w = World::at(s, S::General);
    assert!(w.sent("analytics:link").is_empty(), "nothing is asked before it is opened");
    w.press(Role::Button, "Link analytics across computers");
    assert_eq!(w.sent("analytics:link")[0][0], json!("status"));
    w.allow("analytics:link", &json!({ "available": true, "linked": false }));
    w.write("Analytics code", " wrong ");
    w.press(Role::Button, "Link");
    assert_eq!(w.sent("analytics:link")[1], vec![json!("join"), json!("wrong")]);
    assert!(w.off(Role::Button, "Link"));
    w.refuse("analytics:link", "no");
    w.says("Check the analytics code and try again.");
    w.window.assert_accessible();
    w.press(Role::Button, "Create and copy code");
    w.allow("analytics:link", &json!({ "available": true, "linked": true, "code": "abc-123" }));
    assert_eq!(w.window.clipboard, "abc-123");
    w.says("Code active");
    w.silent("Check the analytics code");
    w.press(Role::Button, "Unlink this computer");
    w.allow("analytics:link", &json!({ "available": false, "linked": false }));
    w.says("Analytics are unavailable for this session.");
}

#[test]
fn chat_history_is_exported_and_restored() {
    let s = service(&workspace());
    s.hold("history:export").hold("history:restore");
    let mut w = World::at(s, S::General);
    w.press(Role::Button, "Export\u{2026}");
    assert!(w.off(Role::Button, "Export\u{2026}") && w.off(Role::Button, "Restore\u{2026}"));
    w.allow("history:export", &json!({ "count": 1, "name": "klein.json" }));
    w.says("Saved 1 chat to klein.json.");
    w.press(Role::Button, "Restore\u{2026}");
    w.silent("Saved 1 chat");
    w.refuse("history:restore", "That is not a backup.");
    w.says("That is not a backup.");
    w.press(Role::Button, "Restore\u{2026}");
    w.allow("history:restore", &json!(3));
    w.says("Added 3 chats to Archived chats.");
    w.press(Role::Button, "Export\u{2026}");
    w.allow("history:export", &Value::Null);
    w.silent("Saved");
}

// ---- Chats ----

#[test]
fn new_chats_start_with_what_is_chosen() {
    let mut w = World::at(service(&workspace()), S::Chats);
    w.press(Role::ComboBox, "Snooze for");
    w.window.assert_accessible();
    w.key(Key::Down);
    w.key(Key::Enter);
    w.go(500);
    assert!(w.saved().get("snoozeFor").is_some(), "{}", w.saved());
    w.says("Codex unavailable. Chats use the first message as the title.");
    w.press(Role::ComboBox, "Written by");
    w.press(Role::ListItem, "Claude Code");
    w.go(400);
    assert_eq!((w.saved()["textProvider"].clone(), w.saved()["textModel"].clone()), (json!("claude"), json!("haiku")));
    w.silent("unavailable");
}

// ---- Archived chats ----

fn many(n: usize) -> Value {
    with(|w| w["chats"] = (0..n).map(|i| archived(&format!("a{i}"), &format!("Chat number {i}"), i as f64)).collect())
}

#[test]
fn nothing_archived_says_what_would_be_here() {
    let w = World::at(service(&workspace()), S::Archived);
    w.says("Nothing archived.");
    assert!(w.find(Role::TextInput, "Search archived chats").is_none());
}

#[test]
fn archived_chats_come_in_pages_and_the_search_goes_through_all() {
    let mut w = World::at(service(&many(120)), S::Archived);
    assert_eq!(w.all(Role::ListItem).len(), 50);
    w.press(Role::Button, "Show 50 more");
    w.press(Role::Button, "Show 20 more");
    assert_eq!(w.all(Role::ListItem).len(), 120);
    w.write("Search archived chats", "atlas 119");
    assert_eq!(w.all(Role::ListItem).len(), 1);
    w.says("Select all 1");
    w.window.type_text("x");
    w.go(60);
    w.says("No archived chats match.");
    assert!(w.all(Role::ListItem).is_empty());
}

#[test]
fn only_what_the_search_shows_is_restored_or_deleted() {
    let mut w = World::at(service(&many(3)), S::Archived);
    w.press(Role::Checkbox, "Select all 3");
    w.says("3 selected");
    w.write("Search archived chats", "number 1");
    w.says("1 selected");
    w.press(Role::Button, "Restore");
    assert_eq!(w.sent("chats:archive").iter().map(|a| a[0]["id"].clone()).collect::<Vec<_>>(), vec![json!("a1")]);
}

#[test]
fn a_chat_is_deleted_only_after_a_question() {
    let mut w = World::at(service(&many(2)), S::Archived);
    w.press(Role::Button, "Delete \u{201c}Chat number 1\u{201d} permanently");
    assert!(w.sent("chats:delete").is_empty());
    assert!(w.app.confirm.peek().is_some());
}

#[test]
fn an_archived_chat_opens_from_its_row() {
    let mut w = World::at(service(&many(2)), S::Archived);
    w.press(Role::Button, "Chat number 0");
    assert!(w.app.tabs.peek().iter().any(|t| t.chat_id.as_deref() == Some("a0")));
    assert!(!w.app.settings_open.peek(), "the chat is seen, and not Settings over it");
}

#[test]
fn an_archived_chat_names_the_project_that_was_removed() {
    let gone = with(|w| {
        let project = w["projects"][0].take();
        w["projects"] = json!([]);
        w["removedProjects"] = json!([{ "project": project, "removedAt": NOW }]);
        w["chats"] = json!([archived("a0", "Chat number 0", 0.0)]);
    });
    let name = gone["removedProjects"][0]["project"]["name"].as_str().unwrap().to_owned();
    let w = World::at(service(&gone), S::Archived);
    w.says(&name);
}

// ---- Models ----

const OPUS: &str = r#"{ "models": [{ "id": "opus", "displayName": "Opus", "isDefault": true, "reasoningEfforts": ["low", "high"] }, { "id": "haiku", "displayName": "Haiku" }], "modelChangeSupported": true, "effortSupported": true }"#;

#[test]
fn a_provider_says_how_it_stands_and_can_be_asked_again() {
    let s = service(&workspace());
    s.answer("providers:detect", &json!([{ "provider": "claude", "installed": true, "authenticated": true }, { "provider": "codex", "installed": true, "authenticated": true }, { "provider": "cursor", "installed": true, "authenticated": false }]));
    let broken = Arc::new(AtomicBool::new(true));
    let b = broken.clone();
    s.answer_with("providers:models", move |a| match a.values.iter().any(|v| v.to_string().contains("codex")) {
        true if b.load(Ordering::Relaxed) => Err(WireError::Service("Codex did not start.".into())),
        true => Ok(Payload::of(&json!({ "models": [], "modelChangeSupported": true }))),
        false => Ok(Payload::of(&serde_json::from_str::<Value>(OPUS).unwrap())),
    });
    let mut w = World::at(s, S::Models);
    w.says("Signed out");
    w.says("Not installed");
    w.says("2 of 2 shown");
    w.window.assert_accessible();
    broken.store(false, Ordering::Relaxed);
    w.press(Role::Button, "Retry Codex");
    w.says("No models");
}

#[test]
fn models_that_are_still_to_come_say_so() {
    let s = service(&workspace());
    s.hold("providers:models");
    let w = World::at(s, S::Models);
    w.says("Loading\u{2026}");
}

#[test]
fn no_answer_about_providers_can_be_asked_for_again() {
    let s = service(&workspace());
    s.hold("providers:detect");
    let mut w = World::at(s, S::Models);
    w.says("Finding providers\u{2026}");
    // The window asks for them as well.
    while w.service.release("providers:detect", Err(WireError::Service("gone".into()))) {}
    w.go(100);
    w.says("Couldn\u{2019}t find providers");
    w.press(Role::Button, "Try again");
    while w.service.release("providers:detect", Ok(Payload::of(&json!([{ "provider": "claude", "installed": true, "authenticated": true }])))) {}
    w.go(100);
    w.says("2 of 2 shown");
}

#[test]
fn the_default_model_is_searched_for_and_hiding_it_goes_back_to_automatic() {
    let mut w = World::at(service(&workspace()), S::Models);
    w.press(Role::Button, "Default model, Automatic");
    w.window.assert_accessible();
    w.window.type_text("hai");
    w.go(100);
    w.key(Key::Enter);
    w.go(500);
    assert_eq!(w.saved()["defaultModel"], json!({ "provider": "claude", "model": "haiku" }));
    w.press(Role::Button, "Claude Code 2 of 2 shown");
    w.press(Role::Switch, "Haiku");
    w.go(400);
    assert_eq!((w.saved()["hiddenModels"].clone(), w.saved()["defaultModel"].clone()), (json!({ "claude": ["haiku"] }), Value::Null));
    w.says("1 of 2 shown");
    w.named(Role::Button, "Default model, Automatic");
    w.press(Role::Switch, "Haiku");
    w.says("2 of 2 shown");
}

#[test]
fn an_effort_the_next_model_lacks_is_dropped() {
    let mut w = World::at(service(&with(|w| { w["settings"]["defaultModel"] = json!({ "provider": "claude", "model": "opus" }); w["settings"]["defaultEffort"] = json!("high"); })), S::Models);
    w.press(Role::Button, "Default model, Claude Code, Opus");
    w.window.type_text("haiku");
    w.go(100);
    w.key(Key::Enter);
    w.go(500);
    assert_eq!(w.saved()["defaultEffort"], Value::Null);
    w.says("Unavailable");
}

#[test]
fn a_default_model_that_is_gone_says_so() {
    let w = World::at(service(&with(|w| w["settings"]["defaultModel"] = json!({ "provider": "claude", "model": "gone" }))), S::Models);
    w.says("Unavailable. New chats use a fallback.");
}

// ---- Usage ----

#[test]
fn usage_is_read_each_time_and_a_failure_is_told() {
    let s = service(&workspace());
    s.hold("usage:fetch");
    let mut w = World::at(s, S::Usage);
    w.says("Checking\u{2026}");
    assert!(w.off(Role::Button, "Refresh usage"));
    w.refuse("usage:fetch", "No answer.");
    w.says("Couldn\u{2019}t read usage. No answer.");
    w.press(Role::Button, "Refresh usage");
    w.allow("usage:fetch", &json!([
        { "provider": "claude", "installed": true, "fetchedAt": NOW, "plan": { "state": "ok", "windows": [{ "id": "a", "label": "5-hour limit", "usedPercent": 42.0, "resetsAt": NOW + 7_200_000.0 }], "spend": [] },
          "activity": { "days": [{ "day": "2023-11-14", "input": 1000, "output": 500, "cacheRead": 0, "cacheWrite": 0 }], "sessions": 1, "hasCost": false } },
        { "provider": "codex", "installed": false, "fetchedAt": NOW, "plan": { "state": "ok", "windows": [], "spend": [] }, "activity": null },
    ]));
    w.silent("Couldn\u{2019}t read usage");
    w.says("42%");
    w.says("Not installed: Codex");
    w.says("1 session");
    w.window.assert_accessible();

    let chart = w.named(Role::Image, "Tokens per day over the last 30 days");
    chart.reveal();
    w.go(300);
    let b = chart.bounds();
    w.window.move_to(b.x + b.w - 4.0, b.y + b.h - 8.0);
    w.go(300);
    w.says("1.5k tokens");
    w.window.move_to(b.x + 4.0, b.y + b.h - 2.0);
    w.go(100);
    w.says("No use");
    w.window.move_to(b.x, b.y - 200.0);
    w.go(100);
    w.silent("No use");

    w.press(Role::Button, "Daily token counts");
    assert_eq!(w.all(Role::Row).len(), 31);
    w.says("1,500");
    w.window.assert_accessible();
    w.press(Role::Button, "Manage accounts");
    assert_eq!(w.app.settings_target.peek().section(), S::Accounts);
}

// ---- Help ----

#[test]
fn updates_say_where_they_stand() {
    let s = service(&workspace());
    s.answer("app:about", &json!({ "version": "1.0.1", "electron": "44.0.0", "update": { "state": "current", "checkedAt": NOW } }));
    s.hold("update:check");
    let mut w = World::at(s, S::Help);
    w.says("Klein 1.0.1");
    w.says("Up to date. Checked");
    w.press(Role::Button, "Check now");
    assert_eq!(w.sent("update:check").len(), 1);
    for (status, words) in [
        (json!({ "state": "checking" }), "Checking for updates\u{2026}"), (json!({ "state": "error", "error": "No network." }), "No network."), (json!({ "state": "unsupported", "note": "Your package manager updates Klein." }), "Your package manager updates Klein."),
        (json!({ "state": "available", "version": "1.1.0", "url": "https://example.com/release" }), "Klein 1.1.0 is out. Install its package to update."), (json!({ "state": "ready", "version": "1.1.0" }), "1.1.0 is ready."),
    ] {
        w.emit("klein:update-status", &status);
        w.says(words);
        w.window.assert_accessible();
    }
    w.press(Role::Button, "Restart to update");
    assert_eq!(w.sent("update:install").len(), 1);
}

#[test]
fn a_draft_that_cannot_be_opened_names_the_address() {
    let s = service(&workspace());
    s.fail_once("app:issue", "no").fail_once("app:feedback", "no");
    let mut w = World::at(s, S::Help);
    w.press(Role::Button, "Report issue");
    w.says("Couldn\u{2019}t open your browser.");
    let mail = w.all(Role::Button).into_iter().find(|f| f.name.contains('@')).unwrap().name;
    w.press(Role::Button, &mail);
    w.says("Couldn\u{2019}t open mail.");
}

#[test]
fn diagnostics_hold_only_what_is_shown() {
    let mut w = World::at(service(&workspace()), S::Help);
    w.press(Role::Button, "Diagnostics");
    w.press(Role::Button, "Copy diagnostics");
    assert_eq!(w.window.clipboard, "Klein 1.0.1\nElectron 44.0.0\nPlatform: Linux\nUpdate: idle");
    w.says("Copied to clipboard.");
    w.press(Role::Button, "Keyboard shortcuts");
    w.press(Role::Button, "Troubleshooting");
    w.press(Role::Button, "What\u{2019}s new");
    w.window.assert_accessible();
    w.press(Role::Button, "Show welcome");
    assert!(!w.app.settings_open.peek());
}
