//! The Checklist tab and the side chat.

mod common;

use common::*;
use hayai::{Key, Mods, Role};
use klein_model::panel_surfaces::SingletonKind::*;
use serde_json::{Value, json};

fn list() -> Value {
    let step = |id: &str, text: &str, status: &str| json!({ "id": id, "text": text, "status": status, "updatedAt": 1 });
    json!({
        "chatId": "c1", "title": "Retry", "source": "user", "version": 2, "agentSyncedVersion": 1, "updatedAt": 1,
        "items": [step("i1", "Read", "completed"), step("i2", "Write", "in_progress"), step("i3", "Test", "pending")],
    })
}
fn open() -> World {
    let mut world = World::panel(repository());
    world.show(Checklist);
    world.emit("klein:checklist", &json!({ "chatId": "c1", "checklist": list() }));
    world.go(400);
    world
}

#[test]
fn starts_with_ways_to_get_steps() {
    let mut world = World::panel(repository());
    world.show(Checklist);
    world.window.assert_accessible();
    assert!(world.says("Your agent updates progress."));
    let field = world.el(Role::TextInput, "Add step");
    world.window.click(field);
    world.types("Build: make it");
    world.key(Key::Enter);
    world.go(300);
    let heard = world.service.heard().iter().filter(|heard| heard.channel.starts_with("checklist:")).map(|heard| format!("{heard:?}")).collect::<String>();
    assert!(heard.contains("make it") && heard.contains("Build"), "{heard}");
}

#[test]
fn ticks_edits_and_removes_steps() {
    let mut world = open();
    assert!(world.says("1 of 3 done (33%)"));
    world.window.assert_accessible();
    world.press(Role::Button, "Mark \"Test\" complete");
    assert!(world.last("checklist:toggle-item").contains("i3"));

    world.press(Role::Button, "Write");
    let field = world.el(Role::TextInput, "Step text");
    assert_eq!(world.window.focused(), Some(field));
    world.types(" it down");
    world.key(Key::Escape);
    assert!(world.window.find_role(Role::TextInput, "Step text").is_none());
    assert!(world.service.heard_on("checklist:update-item").is_empty());
    // Opened with the keyboard the caret is behind the text too, and nothing is selected.
    let row = world.el(Role::Button, "Write");
    row.focus();
    world.key(Key::Enter);
    world.go(200);
    world.types(" it down");
    world.window.assert_accessible();
    world.key(Key::Enter);
    world.go(200);
    assert!(world.last("checklist:update-item").contains("Write it down"), "{}", world.last("checklist:update-item"));

    let row = world.el(Role::Group, "Step 3, Pending");
    world.window.hover(row);
    world.go(300);
    let remove = world.window.elements().into_iter().filter(|found| found.name == "Delete step" && found.role == Role::Button).next_back().unwrap();
    world.window.click(remove.el);
    world.go(200);
    assert!(world.last("checklist:remove-item").contains("i3"));
}

#[test]
fn clears_only_after_asking_and_renames() {
    let mut world = open();
    world.press(Role::Button, "Clear checklist");
    assert!(world.says("This removes all 3 steps and their notes from this chat."));
    world.key(Key::Escape);
    world.go(400);
    assert!(world.service.heard_on("checklist:clear").is_empty());
    world.press(Role::Button, "Retry");
    world.window.key_with(Key::Char('a'), Mods { ctrl: true, ..Mods::default() });
    world.types("Retry better");
    world.key(Key::Enter);
    world.go(200);
    assert!(world.last("checklist:set-title").contains("Retry better"), "{}", world.last("checklist:set-title"));
}

#[test]
fn hands_the_rest_to_another_agent() {
    let mut world = open();
    world.press(Role::Button, "Hand off\u{2026}");
    let items = world.named(Role::MenuItem);
    assert!(items.iter().any(|item| item.contains("Codex")), "{items:?}");
    world.window.assert_accessible();
    world.key(Key::Escape);
    world.go(300);
    assert!(world.named(Role::MenuItem).is_empty());
    world.press(Role::Button, "Continue (2)");
    world.go(300);
    assert_eq!(world.service.heard_on("session:prompt").len(), 1);
}

fn side_event(world: &mut World, event: Value) {
    let asked = world.service.heard_on("side:open");
    let id = asked.last().unwrap().iter().find_map(|value| value.as_str().map(str::to_owned).or_else(|| value["sideId"].as_str().map(str::to_owned))).unwrap();
    let mut event = event;
    event.as_object_mut().unwrap().extend(json!({ "provider": "claude", "sessionId": "side", "timestamp": 1 }).as_object().unwrap().clone());
    world.emit("klein:side", &json!({ "sideId": id, "event": event }));
    world.go(60);
}

#[test]
fn a_side_chat_answers_queues_and_closes() {
    let mut world = World::panel(repository());
    world.app.request_side("t1", "");
    world.go(400);
    world.window.assert_accessible();
    let field = world.el(Role::TextInput, "Side question");
    assert_eq!(world.window.focused(), Some(field));
    world.types("How long?");
    world.key(Key::Enter);
    assert!(world.last("side:ask").contains("How long?"), "{}", world.last("side:ask"));
    side_event(&mut world, json!({ "type": "turn.started", "turnId": "x1" }));
    side_event(&mut world, json!({ "type": "message.delta", "turnId": "x1", "text": "Half a " }));
    assert!(world.says("Half a"));
    // While it answers, the next question waits, and Escape closes nothing.
    world.types("And then?");
    world.key(Key::Enter);
    assert_eq!(world.service.heard_on("side:ask").len(), 1);
    world.el(Role::Button, "Don't ask this");
    world.key(Key::Escape);
    world.el(Role::Dialog, "Side chat");
    side_event(&mut world, json!({ "type": "message.completed", "turnId": "x1", "messageId": "m1", "text": "Half a second." }));
    side_event(&mut world, json!({ "type": "turn.completed", "turnId": "x1", "result": { "turnId": "x1", "stopReason": "completed", "text": "Half a second.", "filesChanged": [] } }));
    assert_eq!(world.service.heard_on("side:ask").len(), 2);
    side_event(&mut world, json!({ "type": "turn.started", "turnId": "x2" }));
    side_event(&mut world, json!({ "type": "turn.completed", "turnId": "x2", "result": { "turnId": "x2", "stopReason": "completed", "text": "", "filesChanged": [] } }));
    world.press(Role::Button, "Quote in chat");
    assert_eq!(QUOTED.take(), ["Half a second."]);
    world.window.assert_accessible();
    let field = world.el(Role::TextInput, "Side question");
    world.window.click(field);
    world.types("half-written");
    world.key(Key::Escape);
    world.el(Role::Dialog, "Side chat");
    world.window.key_with(Key::Char('a'), Mods { ctrl: true, ..Mods::default() });
    world.key(Key::Backspace);
    world.key(Key::Escape);
    world.go(400);
    assert!(world.window.find_role(Role::Dialog, "Side chat").is_none());
    assert_eq!(world.service.heard_on("side:close").len(), 1);
}

#[test]
fn a_side_chat_that_cannot_start_asks_again() {
    let service = repository();
    service.fail_once("side:open", "No room for a copy.");
    let mut world = World::panel(service);
    world.app.request_side("t1", "Why?");
    world.go(400);
    assert!(world.says("No room for a copy."));
    world.window.assert_accessible();
    world.press(Role::Button, "Try again");
    assert!(world.last("side:ask").contains("Why?"));
}

#[test]
fn a_side_chat_is_dragged_within_its_pane_and_fits_a_narrow_one() {
    let mut world = World::panel(repository());
    world.app.request_side("t1", "");
    world.go(400);
    let place = |world: &World| world.window.on_screen(world.el(Role::Dialog, "Side chat"));
    let before = place(&world);
    world.window.drag((before.x + 120.0, before.y + 20.0), (before.x + 60.0, before.y + 90.0));
    world.go(300);
    let after = place(&world);
    assert_eq!((after.x, after.y), (before.x - 60.0, before.y + 70.0));
    world.window.drag((after.x + 120.0, after.y + 20.0), (-500.0, -500.0));
    world.go(300);
    let edge = place(&world);
    assert!(edge.x >= 11.5 && edge.y >= 11.5, "{edge:?}");
    world.window.resize(720.0, 520.0, 1.0);
    world.go(300);
    let small = place(&world);
    assert!(small.x >= 11.5 && small.x + small.w <= 709.0 && small.y + small.h <= 509.0, "{small:?}");
    world.window.assert_accessible();
}
