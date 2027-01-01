//! What is being written in a chat, drawn by now or not: over a close, a restart, a reload and a first message.

mod common;

use common::*;
use klein_app::{Keep, SendHow};
use klein_wire::{Payload, TabStatus};
use serde_json::{Value, json};

fn file() -> Value {
    json!({
        "id": "a1", "name": "plan.txt", "path": "/home/you/.klein/a1/plan.txt", "previewUrl": "", "kind": "file",
        "mimeType": "text/plain", "size": 3.0,
    })
}

fn attached() -> Value {
    json!({ "kind": "attachment", "id": "attachment:a1", "attachment": file() })
}

fn quoted() -> Value {
    json!({ "kind": "message-reference", "id": "message-reference:Done.", "text": "Done." })
}

/// The second chat, which nobody has opened, has an unsent message with a file and a quote.
fn with_unsent() -> Value {
    let mut start = workspace();
    start["drafts"] =
        json!({ "c2": { "draft": "half a thought", "context": [attached(), quoted()], "stash": [] } });
    start
}

/// What is saved of a chat's message: `None` before anything was, null once it was let go.
fn saved(world: &World, chat: &str) -> Option<Value> {
    let all = world.service.heard_on("draft:save");
    let of = all.iter().filter(|call| json!(call).to_string().contains(chat));
    of.last().map(|call| call[0]["draft"].clone())
}

fn beside(world: &World, tab: &str) -> usize {
    world.tab(tab).draft_context.as_ref().map_or(0, Vec::len)
}

#[test]
fn a_chat_nobody_looked_at_keeps_its_message_when_it_is_closed_and_opened_again() {
    let mut world = World::of(&with_unsent());
    assert_eq!(world.app.draft_text("t2"), "half a thought");
    assert_eq!(beside(&world, "t2"), 2);
    world.go(3_000);
    assert_eq!(saved(&world, "c2"), None, "it is what the service has");
    world.app.close_tab("t2");
    world.go(50);
    world.app.reopen_closed(None);
    world.go(50);
    let back = world.front();
    assert_eq!(back.chat_id.as_deref(), Some("c2"));
    assert_eq!(world.app.draft_text(&back.id), "half a thought");
    // The file went with the tab.
    assert_eq!(beside(&world, &back.id), 1);
}

#[test]
fn a_message_emptied_stays_empty() {
    let mut world = World::of(&with_unsent());
    world.app.keep_draft_text("t2", "");
    world.app.remove_draft_context("t2", "attachment:a1");
    world.app.remove_draft_context("t2", "message-reference:Done.");
    // Whatever else happens to the chat, and when it is opened.
    world.app.activate("t2");
    world.go(3_000);
    assert_eq!(world.app.draft_text("t2"), "");
    assert_eq!(beside(&world, "t2"), 0);
    assert_eq!(saved(&world, "c2"), Some(Value::Null));
}

/// What the window hands the one after it.
fn handed(world: &mut World) -> Vec<Value> {
    world
        .service
        .emit_payload("klein:snapshot", Payload::of("ask"));
    world.turn();
    let heard = world.service.heard();
    let answer = heard.iter().rfind(|call| call.channel == "app:snapshot");
    answer.unwrap().args.values[1].as_array().unwrap().clone()
}

#[test]
fn a_reload_keeps_the_message_its_files_and_the_place_in_the_thread() {
    let mut world = World::of(&with_unsent());
    let mut tabs = handed(&mut world);
    drop(world);
    // As a window wrote it that had the chat on screen.
    tabs[1].as_object_mut().unwrap().remove("draftContext");
    tabs[1]["reopened"]["scroll"] = json!({ "top": 120.0, "pinned": false });
    let mut start = workspace();
    start["warmTabs"] = json!(tabs);
    let mut world = World::of(&start);
    assert_eq!(world.app.draft_text("t2"), "half a thought");
    assert_eq!(beside(&world, "t2"), 2);
    // Once more, still without opening it.
    let again = handed(&mut world);
    assert_eq!(again[1]["reopened"]["draft"], "half a thought");
    assert_eq!(again[1]["reopened"]["scroll"]["top"], 120.0);
}

#[test]
fn a_first_message_sent_after_a_reload_does_not_come_back() {
    let mut world = World::new();
    world.app.new_tab(Some("p1"));
    world.go(50);
    let draft = world.front().id.clone();
    world.app.keep_draft_text(&draft, "Hello there");
    world.go(2_500);
    let layout = world.service.heard_on("layout:save").last().unwrap()[0].clone();
    let tabs = handed(&mut world);
    drop(world);
    let mut start = workspace();
    start["layout"] = if layout["tabs"].is_null() { layout["layout"].clone() } else { layout };
    start["warmTabs"] = json!(tabs);
    let mut world = World::of(&start);
    assert_eq!(world.front().id, draft);
    assert_eq!(world.app.draft_text(&draft), "Hello there");
    world.app.send_from_draft(&draft, says("Hello there"));
    world.go(100);
    assert_eq!(world.tab(&draft).status, TabStatus::Live);
    world.app.activate("t1");
    world.go(50);
    assert_eq!(world.app.draft_text(&draft), "");
}

#[test]
fn files_of_a_chat_closed_go_with_it() {
    let mut world = World::of(&with_unsent());
    world.app.close_tab("t2");
    world.go(50);
    let gone = world.service.heard_on("attachments:discard");
    assert_eq!(gone.len(), 1);
    assert_eq!(gone[0][0]["chatId"], "c2");
    assert_eq!(gone[0][0]["attachment"]["id"], "a1");
}

#[test]
fn an_answer_comes_after_the_words_said_before_it() {
    let mut world = World::new();
    world.events("s-c1", [
        json!({ "type": "turn.started", "turnId": "t" }),
        json!({ "type": "permission.requested", "turnId": "t", "request": { "id": "r1", "kind": "shell", "title": "Run pnpm test", "command": "pnpm test" } }),
    ]);
    world.app.activate("t2");
    world.turn();
    world.event(
        "s-c1",
        json!({ "type": "message.delta", "turnId": "t", "text": "While I wait" }),
    );
    world
        .service
        .fail_once("permission:respond", "The server didn't answer.");
    world.app.respond_permission(
        "t1",
        "r1",
        true,
        klein_wire::TimelineItemPermissionScope::Once,
        None,
    );
    world.turn();
    let rows = world.rows("t1");
    assert_eq!(rows[rows.len() - 2], "assistant: While I wait", "{rows:?}");
    assert_eq!(rows[rows.len() - 1], "notice: The server didn't answer.");
}

#[test]
fn a_new_chat_warms_its_agent_each_time_it_comes_up_and_not_with_every_word() {
    let mut world = World::new();
    world.app.new_tab(Some("p1"));
    world.go(400);
    let warmed = |world: &World| world.service.heard_on("session:warm").len();
    let first = warmed(&world);
    assert!(first > 0);
    let draft = world.front().id.clone();
    // Typing asks nothing.
    world.app.keep_draft_text(&draft, "One");
    world.go(400);
    assert_eq!(warmed(&world), first);
    world.app.activate("t1");
    world.go(400);
    world.app.activate(&draft);
    world.go(400);
    assert_eq!(warmed(&world), first + 1);
}

#[test]
fn a_computer_that_could_not_say_its_agents_is_not_asked_with_every_word() {
    let bridge = service(&workspace());
    bridge.answer_with("providers:detect", |_| {
        Err(klein_wire::WireError::Service("Out of reach.".to_owned()))
    });
    let mut world = World::with(bridge, Keep::in_memory());
    let asked = |world: &World| world.service.heard_on("providers:detect").len();
    world.app.send("t1", says("Go"), SendHow::default());
    world.go(100);
    let before = asked(&world);
    world.event("s-c1", json!({ "type": "turn.started", "turnId": "t" }));
    for word in ["One", " two", " three"] {
        world.event(
            "s-c1",
            json!({ "type": "message.delta", "turnId": "t", "text": word }),
        );
        world.go(50);
    }
    assert_eq!(asked(&world), before);
}

#[test]
fn chats_at_work_are_placed_in_the_order_the_service_names_them() {
    let mut start = workspace();
    start["layout"] = json!({ "tabs": [saved_tab("t1", "p1", "c1")], "activeTabId": "t1" });
    start["chats"]
        .as_array_mut()
        .unwrap()
        .push(chat("c4", "p2", "Newer", 0.5));
    start["liveChats"] = json!(["c4", "c3"]);
    let order = |live: Value| {
        let mut start = start.clone();
        start["liveChats"] = live;
        let world = World::of(&start);
        let tabs = world.app.tabs_now();
        tabs.iter()
            .filter_map(|tab| tab.chat_id.clone())
            .collect::<Vec<_>>()
    };
    let mut one = order(json!(["c4", "c3"]));
    let other = order(json!(["c3", "c4"]));
    assert_ne!(one, other);
    one[1..].reverse();
    assert_eq!(one, other);
}

#[test]
fn a_pdf_a_message_names_is_looked_for_in_the_folder_of_its_chat() {
    let mut world = World::new();
    world.app.show_document("docs/plan.pdf", None);
    world.turn();
    let open = world.app.document().unwrap();
    let target = open.target.unwrap();
    assert_eq!((target.project_id.as_str(), target.chat_id.as_deref()), ("p1", Some("c1")));
}

#[test]
fn the_list_over_a_chat_stays_while_the_window_is_dragged_narrower() {
    let mut world = World::new();
    world.app.window_width.set(500.0);
    world.turn();
    assert!(hayai::untrack(|| world.app.compact()));
    world.app.sidebar_open.set(true);
    world.turn();
    world.app.window_width.set(490.0);
    world.turn();
    assert!(world.app.sidebar_open.peek());
    world.app.activate("t2");
    world.turn();
    assert!(!world.app.sidebar_open.peek());
}
