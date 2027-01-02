//! The transcript in a window of its own, with a service that says what a test wants.

#[path = "../../app/tests/common/mod.rs"]
mod common;

use common::*;
use hayai::{testing::Found, *};
use klein_app::{App, Keep, SendHow};
use klein_wire::{FakeBridge, Payload};
use serde_json::{Value, json};
use std::{cell::Cell, rc::Rc};

fn user(id: &str, text: &str) -> Value {
    json!({ "kind": "user", "id": id, "text": text, "turnId": format!("{id}-turn") })
}
fn reply(id: &str, text: &str) -> Value {
    json!({ "kind": "assistant", "id": id, "text": text, "streaming": false })
}
fn shell(id: &str, command: &str, output: &str) -> Value {
    json!({ "kind": "tool", "id": id, "name": "Bash", "toolKind": "shell", "title": command, "input": { "command": command }, "output": output, "status": "ok" })
}
fn asks(id: &str, request: Value) -> Value {
    let mut request = request;
    request["id"] = json!(id);
    json!({ "type": "permission.requested", "turnId": "t", "request": request })
}

/// The chat `c1` with these rows, drawn as the window draws it.
fn open(rows: Vec<Value>, size: (f32, f32)) -> World {
    let service = service(&workspace());
    service.answer_with("chats:history", move |_| Ok(Payload::of(&json!({ "transcript": [], "timeline": rows }))));
    for quiet in ["session:edit", "session:fork", "computer:respond"] {
        service.answer(quiet, &Value::Null);
    }
    with(service, size)
}
fn with(service: FakeBridge, size: (f32, f32)) -> World {
    let mut world = World::drawn(service, Keep::in_memory(), size, |app| {
        klein_look::install();
        app.composer_room.set(128.0);
        // What the composer does with the keys it gets.
        let keys = move |key: &KeyEvent| app.active_tab_id.peek().is_some_and(|tab| klein_thread::answers_key(&tab, key));
        col().fill().children([
            col().fill().dynamic(move || app.active_tab_id.get().map(|tab| klein_thread::transcript(app, &tab).fill()).into_iter().collect()),
            row().pin(Some(40.0), None, Some(40.0), Some(20.0)).h(80.0).child(klein_kit::TextField::new(signal(String::new())).label("Message").el().grow().on_key(move |key| keys(key))),
        ])
    });
    world.app.start();
    world.go(400);
    world
}
const WIDE: (f32, f32) = (1160.0, 852.0);

fn named(world: &World, role: Role, name: &str) -> Vec<Found> {
    world.window.elements().into_iter().filter(|el| el.role == role && el.name == name && el.bounds.h > 0.0).collect()
}
fn button(world: &World, name: &str) -> El {
    let all = named(world, Role::Button, name);
    all.first().unwrap_or_else(|| panic!("no button \"{name}\"\n{}", world.window.tree())).el
}
fn there(world: &World, words: &str) -> bool {
    world.window.find(words).is_some()
}
fn press(world: &mut World, name: &str) {
    let el = button(world, name);
    world.window.click(el);
    world.go(300);
}
fn ctrl(world: &mut World, key: Key) {
    world.window.key_with(key, Mods { ctrl: true, ..Mods::default() });
    world.go(300);
}
fn running(world: &mut World) {
    world.app.send("t1", says("Go on"), SendHow::default());
    world.turn();
    world.event("s-c1", json!({ "type": "turn.started", "turnId": "t" }));
}
/// The part of the conversation there is to see, and how far down it is.
fn scrolled(world: &World) -> f32 {
    world.window.get_role(Role::Group, "Messages").scroll_position().1
}
fn sent(world: &World, channel: &str) -> Value {
    let all = world.service.heard_on(channel);
    json!(all.last().unwrap_or_else(|| panic!("nothing was sent on {channel}")))
}
fn long(turns: usize) -> Vec<Value> {
    (0..turns).flat_map(|at| [user(&format!("u{at}"), &format!("Question {at}")), reply(&format!("a{at}"), &format!("Answer {at}.\n\nIt has a second paragraph."))]).collect()
}

#[test]
fn a_reply_streams_at_the_end_and_lets_the_reader_go_up() {
    let mut world = open(long(12), WIDE);
    running(&mut world);
    for at in 0..30 {
        world.event("s-c1", json!({ "type": "message.delta", "turnId": "t", "text": format!("Line {at} of it.\n\n") }));
        world.go(40);
    }
    world.go(200);
    let view = world.window.get_role(Role::Group, "Messages");
    let end = view.content_size().peek().1 - view.measured().peek().1;
    assert!((scrolled(&world) - end).abs() < 1.0, "follows the end: {} of {end}", scrolled(&world));
    assert!(named(&world, Role::Button, "Jump to latest").is_empty());

    world.window.move_to(580.0, 400.0);
    world.window.wheel(0.0, -600.0);
    world.go(400);
    let mut up = scrolled(&world);
    if up >= end {
        world.window.wheel(0.0, 600.0);
        world.go(400);
        up = scrolled(&world);
    }
    assert!(up < end - 100.0, "{up} of {end}");
    for at in 30..40 {
        world.event("s-c1", json!({ "type": "message.delta", "turnId": "t", "text": format!("Line {at} of it.\n\n") }));
        world.go(40);
    }
    assert!((scrolled(&world) - up).abs() < 1.0, "what is written below moves nobody");
    press(&mut world, "Jump to latest");
    world.go(600);
    let end = view.content_size().peek().1 - view.measured().peek().1;
    assert!((scrolled(&world) - end).abs() < 1.0, "{} of {end}", scrolled(&world));
    assert!(named(&world, Role::Button, "Jump to latest").is_empty());
    world.window.assert_accessible();
}

#[test]
fn a_dock_opening_keeps_the_last_message_clear_of_the_composer() {
    let mut world = open(long(15), WIDE);
    let list = world.window.get_role(Role::Group, "Messages");
    let distance = || list.content_size().peek().1 - list.measured().peek().1 - list.scroll_position().1;
    assert!(distance().abs() < 1.0);
    world.app.composer_room.set(166.0);
    world.go(400);
    assert!(distance().abs() < 1.0, "{} pixels from the end", distance());

    world.window.move_to(580.0, 400.0);
    world.window.wheel(0.0, -300.0);
    world.go(400);
    let reading = list.scroll_position().1;
    assert!(distance() > 100.0);
    world.app.composer_room.set(204.0);
    world.go(400);
    assert!((list.scroll_position().1 - reading).abs() < 1.0);
}

#[test]
fn an_approval_is_answered_by_its_buttons() {
    let mut world = open(long(1), WIDE);
    running(&mut world);
    world.event("s-c1", asks("r1", json!({ "kind": "shell", "title": "Run command", "command": "pnpm test" })));
    world.go(700);
    press(&mut world, "Run command pnpm test");
    world.window.assert_accessible();
    press(&mut world, "Deny");
    let said = sent(&world, "permission:respond").to_string();
    assert!(said.contains("r1") && said.contains("deny"), "{said}");
    assert!(named(&world, Role::Button, "More ways to allow").is_empty() && named(&world, Role::Button, "Deny").is_empty());

    world.event("s-c1", asks("r2", json!({ "kind": "shell", "title": "Run command", "command": "pnpm lint" })));
    world.go(700);
    press(&mut world, "More ways to allow");
    world.window.assert_accessible();
    world.window.key(Key::Escape);
    world.go(300);
    assert!(!there(&world, "Allow for this chat"), "{}", world.window.tree());
    press(&mut world, "More ways to allow");
    let item = world.window.get("Allow for this chat");
    world.window.click(item);
    world.go(300);
    let said = sent(&world, "permission:respond").to_string();
    assert!(said.contains("r2") && said.contains("session"), "{said}");
    // What was answered is work like any other, and folded away with it.
    let work = world.window.elements().into_iter().find(|el| el.role == Role::Button && el.name.starts_with("Working")).expect("the work has a head").el;
    world.window.click(work);
    world.go(400);
    assert!(there(&world, "Denied") && there(&world, "Allowed for this chat"), "{}", world.window.tree());
}

#[test]
fn the_answers_stand_at_the_end_when_they_wrap() {
    let mut world = open(long(1), (440.0, 852.0));
    running(&mut world);
    world.event("s-c1", asks("r1", json!({ "kind": "shell", "title": "Run command", "command": "pnpm vitest run --reporter dot" })));
    world.go(700);
    let at = |name: &str| world.window.on_screen(button(&world, name));
    let (what, last) = (world.window.elements().into_iter().find(|el| el.role == Role::Button && el.name.starts_with("Run command")).unwrap().el, at("More ways to allow"));
    let what = world.window.on_screen(what);
    assert!(last.y > what.y + 20.0, "they have a line of their own");
    assert!((last.x + last.w - what.x - what.w).abs() < 1.0, "{last:?} {what:?}");
}

#[test]
fn the_chord_answers_the_newest_approval_but_not_one_nobody_has_read() {
    let mut world = open(long(1), WIDE);
    running(&mut world);
    let field = world.window.get("Message");
    world.window.click(field);
    world.event("s-c1", asks("r1", json!({ "kind": "shell", "title": "Run command", "command": "pnpm test" })));
    std::thread::sleep(std::time::Duration::from_millis(650));
    world.go(50);
    ctrl(&mut world, Key::Enter);
    assert!(sent(&world, "permission:respond").to_string().contains("allow"));
    let before = world.service.heard_on("permission:respond").len();
    // A question has answers of its own.
    world.event("s-c1", asks("q", json!({ "kind": "question", "title": "A question", "requiresUserInteraction": true, "questions": [{ "id": "a", "question": "Which?", "options": [{ "label": "One" }, { "label": "Two" }], "allowOther": true }] })));
    world.go(700);
    ctrl(&mut world, Key::Enter);
    assert_eq!(world.service.heard_on("permission:respond").len(), before);
}

#[test]
fn a_chord_on_another_card_allows_nothing() {
    let mut world = open(long(1), WIDE);
    running(&mut world);
    world.event("s-c1", asks("r1", json!({ "kind": "shell", "title": "Run command", "command": "pnpm old" })));
    world.event("s-c1", asks("r2", json!({ "kind": "shell", "title": "Run command", "command": "pnpm new" })));
    std::thread::sleep(std::time::Duration::from_millis(650));
    world.go(700);
    let older = button(&world, "Run command pnpm old");
    older.focus();
    world.go(50);
    ctrl(&mut world, Key::Enter);
    assert!(world.service.heard_on("permission:respond").is_empty(), "the card with the keyboard is not the one the keys are for");
    let newer = button(&world, "Run command pnpm new");
    newer.focus();
    world.go(50);
    ctrl(&mut world, Key::Enter);
    assert!(sent(&world, "permission:respond").to_string().contains("r2"));
}

#[test]
fn questions_are_answered_page_by_page() {
    let mut world = open(long(1), WIDE);
    running(&mut world);
    world.event("s-c1", asks("q", json!({ "kind": "question", "title": "Claude has some questions", "requiresUserInteraction": true, "questions": [
        { "id": "where", "header": "Storage", "question": "Where to?", "options": [{ "label": "Here", "description": "On this computer" }, { "label": "There" }], "allowOther": true },
        { "id": "what", "question": "What of it?", "options": [{ "label": "Theme" }, { "label": "Projects" }, { "label": "Servers" }], "multiSelect": true, "allowOther": true },
    ] })));
    world.go(700);
    world.window.assert_accessible();
    assert!(there(&world, "1 of 2"));
    assert!(world.window.semantics(button(&world, "Next")).disabled, "nothing is picked yet");
    let here = world.window.get_role(Role::Radio, "Here");
    world.window.click(here);
    world.go(100);
    world.window.key(Key::Down);
    world.go(300);
    let second = world.window.get_role(Role::Radio, "There");
    assert!(second.is_focused() && world.window.semantics(second).checked == Some(true), "arrows move the choice");
    press(&mut world, "Next");
    assert!(there(&world, "2 of 2") && world.window.get_role(Role::Checkbox, "Theme").is_focused());
    world.window.key(Key::Space);
    let servers = world.window.get_role(Role::Checkbox, "Servers");
    world.window.click(servers);
    press(&mut world, "Back");
    assert!(world.window.semantics(world.window.get_role(Role::Radio, "There")).checked == Some(true), "the first answer is kept");
    press(&mut world, "Next");
    press(&mut world, "Answer");
    let said = sent(&world, "permission:respond").to_string();
    for word in ["where", "There", "what", "Servers", "Theme"] {
        assert!(said.contains(word), "{word} in {said}");
    }
    assert!(named(&world, Role::Button, "Answer").is_empty());
}

#[test]
fn a_message_is_written_anew_or_left_as_it_was() {
    let mut world = open(long(2), WIDE);
    fn world_edit(world: &World) -> El {
        named(world, Role::Button, "Edit message").last().expect("the message can be edited").el
    }
    let message = world.window.get("Question 1");
    world.window.hover(message);
    world.go(300);
    let edit = world_edit(&world);
    world.window.click(edit);
    world.go(300);
    let field = world.window.get_role(Role::TextInput, "Edit message");
    assert!(field.is_focused());
    world.window.assert_accessible();
    world.window.type_text(" and more");
    world.window.key(Key::Escape);
    world.go(300);
    assert!(world.window.find_role(Role::TextInput, "Edit message").is_none() && there(&world, "Question 1"));
    assert!(world_edit(&world).is_focused(), "the keyboard is back where it came from");
}

#[test]
fn a_step_opens_and_a_long_output_keeps_its_ends() {
    let output: String = (0..400).map(|at| format!("line {at} of the output\n")).collect();
    let mut rows = long(1);
    rows.insert(1, shell("s1", "pnpm build", &output));
    let mut world = open(rows, WIDE);
    let head = world.window.elements().into_iter().find(|el| el.role == Role::Button && el.name.starts_with("Worked")).map(|el| el.el);
    if let Some(head) = head {
        world.window.click(head);
        world.go(400);
    }
    press(&mut world, "Ran pnpm build");
    assert!(there(&world, "line 0 of the output") && there(&world, "line 399 of the output"));
    let all = world.window.elements().into_iter().find(|el| el.role == Role::Button && el.name.contains("Show all")).expect("the middle is left out").el;
    // What matters in an output is at its end, so that is where it starts.
    all.reveal();
    world.go(500);
    world.window.click(all);
    world.go(300);
    assert!(there(&world, "line 200 of the output"));
    world.window.assert_accessible();
    press(&mut world, "Ran pnpm build");
    assert!(!there(&world, "line 0 of the output"));
}

#[test]
fn a_failed_turn_says_why_and_is_tried_again() {
    let mut world = open(long(1), WIDE);
    running(&mut world);
    world.event("s-c1", json!({ "type": "turn.failed", "turnId": "t", "error": { "message": "stream disconnected before the turn completed" } }));
    world.go(400);
    world.window.assert_accessible();
    assert!(there(&world, "Check the internet connection"), "{}", world.window.tree());
    press(&mut world, "Show details");
    assert!(there(&world, "Stream disconnected before the turn completed"));
    press(&mut world, "Retry");
    assert_eq!(world.app.confirm.with(|asked| asked.as_ref().map(|asked| asked.title.clone())).as_deref(), Some("Retry message?"));
    world.app.accept_confirm();
    world.turn();
    assert_eq!(world.service.heard_on("session:retry").len(), 1);
}

#[test]
fn an_empty_chat_says_who_listens() {
    let world = open(vec![], WIDE);
    assert!(there(&world, "New chat with Claude"), "{}", world.window.tree());
    world.window.assert_accessible();
}

/// A kept chat says it above its composer, where the message is given back; one that never was says it here. The app puts no
/// chat into that state by itself, so it is written down.
#[test]
fn a_session_that_cannot_start_can_be_tried_again() {
    let mut world = open(vec![], WIDE);
    let own = world.app.tab_signals("t1").unwrap();
    let mut tab = (*own.tab.peek()).clone();
    (tab.chat_id, tab.status) = (None, klein_wire::TabStatus::Error);
    own.tab.set(tab.into());
    world.go(300);
    assert!(there(&world, "Could not start this session."), "{}", world.window.tree());
    world.window.assert_accessible();
    let tries = world.service.heard_on("session:start").len();
    press(&mut world, "Try again");
    assert_eq!(world.service.heard_on("session:start").len(), tries + 1);
    assert!(there(&world, "New chat with Claude"), "{}", world.window.tree());
}

#[test]
fn an_ended_session_says_so_where_the_composer_was() {
    let mut world = open(long(2), WIDE);
    let composer = klein_thread::composer_shown(world.app, "t1");
    assert!(composer.peek());
    world.service.emit("klein:session-lost", &json!({ "sessionId": "s-c1", "reason": "The agent was stopped", "reattaching": false }));
    world.turn();
    world.go(300);
    assert!(!composer.peek());
    assert!(there(&world, "This session stopped unexpectedly."), "{}", world.window.tree());
    world.window.assert_accessible();
}

#[test]
fn a_picture_opens_over_the_window_and_gives_the_keyboard_back() {
    let mut rows = long(1);
    let pixel = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR4nGMwSFgARwzEcQDnQxMB0G9f9wAAAABJRU5ErkJggg==";
    rows[0]["attachments"] = json!([{ "id": "p", "name": "blue.png", "path": "/tmp/blue.png", "previewUrl": pixel, "kind": "image", "mimeType": "image/png", "size": 73 }]);
    let mut world = open(rows, WIDE);
    let way = button(&world, "Open blue.png");
    way.focus();
    world.window.key(Key::Enter);
    world.go(400);
    assert!(world.window.find_role(Role::Dialog, "blue.png").is_some(), "{}", world.window.tree());
    assert!(world.app.modal_open() && button(&world, "Close image").is_focused());
    world.window.assert_accessible();
    world.window.key(Key::Escape);
    world.go(400);
    assert!(world.window.find_role(Role::Dialog, "blue.png").is_none() && !world.app.modal_open());
    assert!(way.is_focused());
}

#[test]
fn a_long_return_link_keeps_its_lines_when_hovered() {
    let asked = "Compare the park and lake routes, then choose the quieter ride for Saturday morning.";
    let mut world = open(vec![user("u", asked), reply("a", "The lake is quieter.")], (420.0, 600.0));
    world.app.returned.set(Some(klein_model::chat_visits::Return {
        chat_id: "c1".to_owned(), since: klein_model::time::now() - 86_400_000.0, long: true,
    }));
    world.go(200);
    let link = button(&world, asked);
    let before = link.bounds();
    assert!(before.h >= 48.0);
    // A single line would put the pointer outside the link and undo the hover.
    world.window.hover(link);
    world.go(100);
    assert_eq!(link.bounds(), before);
    world.window.move_to(before.x + 14.0, before.y + before.h - 8.0);
    world.go(100);
    assert_eq!(link.bounds(), before);
    world.window.assert_accessible();
}

#[test]
fn a_chat_closed_and_opened_again_is_where_it_was_left() {
    let mut world = open(long(40), WIDE);
    world.window.get_role(Role::Group, "Messages").scroll_to(None, Some(1500.0), false);
    world.go(300);
    let at = scrolled(&world);
    let top = |world: &World| world.window.elements().into_iter().filter(|el| el.bounds.y > 60.0).find_map(|el| el.text.filter(|text| text.starts_with("Question "))).expect("a question is in view");
    let read = top(&world);
    world.app.close_tab("t1");
    world.go(600);
    world.app.reopen_closed(None);
    world.go(900);
    assert_eq!(top(&world), read, "{} and not {at}", scrolled(&world));
}

#[test]
fn find_opens_what_a_match_is_behind_and_steps_around() {
    let mut rows = long(20);
    rows.insert(1, shell("s1", "pnpm build", "the needle is in here"));
    rows.push(user("last", "Where is the needle?"));
    rows.push(reply("end", "The **needle** was in the output."));
    let mut world = open(rows, WIDE);
    let asked = world.app.focus_composer.peek();
    world.app.find_nudge.update(|n| *n += 1);
    world.go(300);
    let field = world.window.get_role(Role::TextInput, "Find in chat");
    assert!(field.is_focused());
    world.window.type_text("needle");
    world.go(900);
    assert!(there(&world, "3 of 3"), "{}", world.window.tree());
    world.window.assert_accessible();
    world.window.key(Key::Enter);
    world.go(1200);
    assert!(there(&world, "1 of 3"));
    let output = world.window.get("the needle is in here");
    let (at, view) = (output.bounds(), world.window.get_role(Role::Group, "Messages").bounds());
    assert!(at.y > view.y + 56.0 && at.y + at.h < view.y + view.h, "the output is open and can be seen: {at:?} in {view:?}");
    assert!(field.is_focused(), "the keyboard stays in the field");
    world.window.key_with(Key::Enter, Mods { shift: true, ..Mods::default() });
    world.go(1200);
    assert!(there(&world, "3 of 3"));
    world.window.key(Key::Escape);
    world.go(300);
    assert!(world.window.find_role(Role::TextInput, "Find in chat").is_none());
    assert_eq!(world.app.focus_composer.peek(), asked + 1);
}

#[test]
fn a_long_chat_draws_only_what_can_be_seen() {
    let few = open(long(30), WIDE).window.elements().len();
    let mut world = open(long(3000), WIDE);
    let many = world.window.elements().len();
    assert!(many < few * 2, "{many} elements for 3000 turns, {few} for 30");
    assert!(there(&world, "Answer 2999.") && !there(&world, "Answer 0."));
    let list = world.window.get_role(Role::Group, "Messages");
    list.scroll_to(None, Some(0.0), false);
    world.go(200);
    assert!(there(&world, "Question 0") && !there(&world, "Answer 2999."));
    // Going down in steps, nothing jumps: each row moves as far as the view did.
    world.window.move_to(580.0, 400.0);
    for _ in 0..20 {
        let before = world.window.elements().into_iter().filter(|el| el.text.as_ref().is_some_and(|text| text.starts_with("Question "))).map(|el| (el.el, el.bounds.y)).collect::<Vec<_>>();
        let from = list.scroll_position().1;
        list.scroll_to(None, Some(from + 150.0), false);
        world.go(20);
        let by = list.scroll_position().1 - from;
        for (el, y) in before {
            let now = world.window.elements().into_iter().find(|one| one.el == el);
            if let Some(now) = now {
                assert!((now.bounds.y - (y - by)).abs() < 1.0, "a row jumped from {y} to {} while the view went {by}", now.bounds.y);
            }
        }
    }
}

#[test]
fn the_keyboard_and_a_screen_reader_get_everywhere_in_a_narrow_window() {
    for size in [(720.0, 520.0), (440.0, 420.0), WIDE] {
        let picked = Rc::new(Cell::new(None::<App>));
        let slot = picked.clone();
        let mut window = testing::TestApp::new(size.0, size.1, move || {
            let app = App::demo();
            slot.set(Some(app));
            klein_look::install();
            app.composer_room.set(128.0);
            col().fill().dynamic(move || app.active_tab_id.get().map(|tab| klein_thread::transcript(app, &tab).fill()).into_iter().collect())
        });
        let app = picked.get().unwrap();
        for tab in app.tabs.peek().iter().map(|tab| tab.id.clone()).collect::<Vec<_>>() {
            app.activate(&tab);
            window.advance_ms(600);
            window.assert_accessible();
            // Everything that opens is opened.
            for _ in 0..3 {
                let shut: Vec<El> = window.elements().into_iter().filter(|el| el.role == Role::Button && window.semantics(el.el).expanded == Some(false) && el.name != "More ways to allow").map(|el| el.el).collect();
                for el in shut {
                    el.focus();
                    window.key(Key::Enter);
                    window.advance_ms(60);
                }
            }
            window.advance_ms(600);
            window.assert_accessible();
            for el in window.elements() {
                if el.role == Role::Button {
                    assert!(el.bounds.x >= -1.0 && el.bounds.x + el.bounds.w <= size.0 + 1.0, "{:?} \"{}\" is outside of the window of {size:?}: {:?}", el.role, el.name, el.bounds);
                }
            }
        }
    }
}

#[test]
fn looking_again_for_an_agent_says_what_it_found() {
    let mut world = open(long(1), WIDE);
    running(&mut world);
    world.event("s-c1", json!({ "type": "turn.failed", "turnId": "t", "error": { "message": "Not logged in. Please run /login" } }));
    world.go(400);
    press(&mut world, "Show details");
    let asked = world.service.heard_on("providers:detect").len();
    press(&mut world, "Check again");
    assert_eq!(world.service.heard_on("providers:detect").len(), asked + 1);
    assert!(there(&world, "Signed in"), "{}", world.window.tree());
    world.service.answer("providers:detect", &json!([{ "provider": "claude", "installed": true, "authenticated": false }]));
    press(&mut world, "Check again");
    assert!(there(&world, "Still signed out"), "{}", world.window.tree());
    world.service.fail_once("providers:detect", "No answer.");
    press(&mut world, "Check again");
    assert!(there(&world, "Couldn't check"), "{}", world.window.tree());
}

#[test]
fn a_subthread_shows_its_origin_and_opens_the_parent() {
    let mut prompt = user("u", "Check the order of the items.");
    prompt["from"] = json!({ "chatId": "c2", "title": "Sort the list" });
    let service = service(&workspace());
    service.answer_with("chats:history", move |args| {
        let rows = if args.values[0]["chatId"] == "c1" {
            vec![prompt.clone(), reply("a", "The items are in order.")]
        } else {
            vec![user("parent", "Sort the items by name.")]
        };
        Ok(Payload::of(&json!({ "transcript": [], "timeline": rows })))
    });
    let mut world = with(service, (720.0, 520.0));
    assert!(there(&world, "From"));
    press(&mut world, "Sort the list");
    assert_eq!(world.app.active_tab_id.peek().as_deref(), Some("t2"));
    assert!(there(&world, "Sort the items by name."));
}

const CLIP: &str = "0f8fad5b-d9cb-469f-a165-70867728950e";
const CHART: &str = "1f8fad5b-d9cb-469f-a165-70867728950e";

fn visual(id: &str, video: bool) -> Value {
    let (name, title, output) = if video {
        let media = json!({
            "id": CLIP, "title": "Route preview", "kind": "video", "source": format!("klein-media://files/{CLIP}"),
            "caption": "The path along the lake."
        });
        ("show_media", "Route preview", format!("klein-media: {media}"))
    } else {
        ("show_visualization", "Weekly distance", format!("klein-visualization: {CHART}"))
    };
    json!({ "kind": "tool", "id": id, "name": format!("klein-visualize/{name}"), "status": "success", "input": {"title": title}, "output": output })
}

fn illustrated(rows: Vec<Value>) -> World {
    illustrated_in(&workspace(), rows)
}

fn illustrated_in(start: &Value, rows: Vec<Value>) -> World {
    let service = service(start);
    service.answer("chats:history", &json!({ "transcript": [], "timeline": rows }));
    service.answer_with("surface:open", |args| {
        let asked = &args.values[0];
        Ok(Payload::of(&json!({ "id": asked["id"], "url": asked["url"], "title": "", "loading": false, "canGoBack": false, "canGoForward": false })))
    });
    with(service, (880.0, 1160.0))
}

#[test]
fn inline_visuals_stay_between_the_messages_that_introduced_them_after_reopening() {
    let mut world = illustrated(vec![
        user("u", "Show the route and this week’s distance."),
        reply("a", "Here’s the route from the station to the lake."),
        visual("clip", true),
        reply("b", "Wednesday was the longest ride."),
        visual("chart", false),
        reply("c", "You rode 84 km in total."),
    ]);
    for call in world.service.heard_on("surface:open") {
        let page = &call[0];
        let (width, height) = if page["kind"] == "video" { (270, 480) } else { (736, 160) };
        world.emit("klein:surface-message", &json!({"id":page["id"], "message":{"type":"size","width":width,"height":height}}));
    }
    world.go(400);
    for text in ["Route preview", "The path along the lake."] {
        assert_eq!(world.window.elements().iter().filter(|el| el.text.is_some() && el.name == text).count(), 1);
    }
    let y = |words| world.window.get(words).bounds().y;
    let video = y("Route preview");
    let chart = world.window.get_role(Role::Group, "Weekly distance").bounds().y;
    assert!(y("Here’s the route from the station to the lake.") < video);
    assert!(video < y("Wednesday was the longest ride.") && y("Wednesday was the longest ride.") < chart);
    assert!(chart < y("You rode 84 km in total."));
    assert_eq!(world.service.heard_on("surface:open").len(), 2);
    world.window.assert_accessible();
}

#[test]
fn inline_codex_visualization_uses_its_own_source_without_a_matching_tool() {
    let world = illustrated(vec![user("u", "Show the chart."), reply("a", r#"visualize{"path":"/a/b.html","title":"Weekly distance","mode":"wide"}"#)]);
    assert_eq!(sent(&world, "surface:open")[0]["url"], "klein-viz://codex/L2EvYi5odG1s");
}

#[test]
fn inline_streaming_and_settling_keep_the_same_players_in_call_order() {
    let mut world = illustrated(vec![]);
    running(&mut world);
    let video = visual("clip", true);
    let chart = visual("chart", false);
    for tool in [&video, &chart] {
        world.event("s-c1", json!({ "type": "tool.started", "turnId": "t", "tool": {
            "id": tool["id"], "kind": "mcp", "name": tool["name"], "input": tool["input"]
        } }));
    }
    // Finish the second request first.
    for tool in [&chart, &video] {
        world.events("s-c1", [
            json!({ "type": "tool.output", "turnId": "t", "toolId": tool["id"], "chunk": tool["output"] }),
            json!({ "type": "tool.completed", "turnId": "t", "toolId": tool["id"], "outcome": "success" }),
        ]);
        world.go(300);
    }
    let players = |world: &World| {
        world.service.heard_on("surface:open").iter().map(|args| args[0]["id"].as_str().unwrap().to_owned()).collect::<std::collections::HashSet<_>>()
    };
    let initial = players(&world);
    assert_eq!(initial.len(), 2);
    let check = |world: &World| {
        let chart = world.window.get_role(Role::Group, "Weekly distance");
        assert!(world.window.get("Route preview").bounds().y < chart.bounds().y);
        // The virtual list can remount a row. The service keeps the player by id.
        assert_eq!(players(world), initial);
    };
    check(&world);
    world.event("s-c1", json!({ "type": "message.delta", "turnId": "t", "text": "Done." }));
    world.go(200);
    check(&world);
    world.events("s-c1", [json!({ "type": "message.completed", "turnId": "t", "text": "Done." }), ended("t")]);
    world.go(400);
    check(&world);
    assert!(world.window.get_role(Role::Group, "Weekly distance").bounds().y < world.window.get("Done.").bounds().y);
}

#[test]
fn inline_visuals_survive_a_turn_without_a_final_reply_and_skip_repeated_results() {
    let world = illustrated(vec![
        user("u", "Show the route."), visual("clip", true), reply("a", "Here is the distance."),
        visual("repeat", true), visual("chart", false),
    ]);
    assert_eq!(world.service.heard_on("surface:open").len(), 2);
    let words = world.window.get("Here is the distance.").bounds().y;
    assert!(world.window.get("Route preview").bounds().y < words);
    assert!(world.window.get_role(Role::Group, "Weekly distance").bounds().y > words);
}

#[test]
fn inline_remote_snapshot_is_fetched_once_and_retries_in_place() {
    let mut start = workspace();
    start["connections"] = json!([machine("local", "studio", "connected"), machine("box", "Workshop", "connected")]);
    start["chats"][0]["connectionId"] = json!("box");
    start["layout"]["tabs"][0]["connectionId"] = json!("box");
    let mut world = illustrated_in(&start, vec![user("u", "Show a clip."), visual("clip", true), reply("a", "Done.")]);
    assert_eq!(world.service.heard_on("media:load-remote").len(), 1);
    assert!(world.service.heard_on("surface:open").is_empty());
    world.service.answer("media:load-remote", &true);
    press(&mut world, "Try again");
    assert_eq!(world.service.heard_on("media:load-remote").len(), 2);
    assert_eq!(world.service.heard_on("surface:open").len(), 1);
    assert!(world.window.get("Route preview").bounds().y < world.window.get("Done.").bounds().y);
}
