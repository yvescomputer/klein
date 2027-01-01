//! What goes on around a chat: the list and its shelves, threads, side chats, other computers, the panel and the palette.

mod common;

use std::rc::Rc;

use common::*;
use klein_app::{SendHow, SidePhase};
use klein_model::panel_surfaces::SingletonKind;
use klein_model::shelves::Destination;
use klein_model::shortcuts::Keys;
use klein_wire::{
    ChecklistStatus, FoundMessage, FoundMessageRole, MenuCommand, ProviderId, TabStatus,
};
use serde_json::{Value, json};

#[test]
fn the_list_has_every_chat_open_or_not() {
    let world = World::new();
    assert_eq!(world.listed(), ["t1", "t2", "recent-c3"]);
    let mut world = world;
    world.app.open_row("recent-c3");
    world.go(50);
    assert_eq!(world.front().chat_id.as_deref(), Some("c3"));
    assert_eq!(world.front().status, TabStatus::Live);
}

#[test]
fn a_row_archived_by_hand_comes_back_with_undo() {
    let mut world = World::new();
    world.service.hold("chats:list");
    assert!(world.app.archive_row("t2"));
    world.go(50);
    assert!(!world.listed().contains(&"t2".to_owned()));
    assert!(world.app.undo.peek().unwrap().can_undo);
    world.app.take_undo();
    world.go(50);
    assert!(
        world
            .listed()
            .iter()
            .any(|id| id == "t2" || id == "recent-c2")
    );
    let sent: Vec<Value> = world
        .service
        .heard_on("chats:archive")
        .into_iter()
        .map(|args| args[0]["archived"].clone())
        .collect();
    assert_eq!(sent, [true, false]);
    assert!(world.app.undo.peek().is_none());
}

#[test]
fn a_snoozed_chat_comes_back_when_its_time_is_up() {
    let mut world = World::new();
    world.app.move_row("t2", Destination::Snoozed);
    world.go(50);
    assert!(world.app.snoozed_until("c2").is_some());
    let until = world.app.snoozed_until("c2").unwrap();
    assert_eq!(until - world.now(), 3_600_000.0 - 50.0);
    world.go(3_700_000);
    assert!(world.app.snoozed_until("c2").is_none());
}

fn key(name: &str, code: &str) -> Keys {
    serde_json::from_value(json!({ "key": name, "code": code, "ctrlKey": true })).unwrap()
}

#[test]
fn ctrl_tab_goes_between_the_two_chats_used_last() {
    let mut world = World::new();
    world.app.activate("t2");
    world.go(2_000);
    world.app.look_at_keys(true);
    world.app.look_at_keys(false);
    world.app.menu_command(MenuCommand::from("next-tab"));
    world.go(50);
    let first = world.front().id.clone();
    assert_eq!(first, "t1");
}

#[test]
fn ctrl_and_a_number_opens_that_row() {
    let mut world = World::new();
    world.app.set_rows(vec!["t1".to_owned(), "t2".to_owned()]);
    assert!(world.app.tab_key(&key("2", "Digit2")));
    world.turn();
    assert_eq!(world.front().id, "t2");
    assert!(!world.app.tab_key(&key("q", "KeyQ")));
}

#[test]
fn ctrl_held_by_itself_numbers_the_rows() {
    let mut world = World::new();
    let ctrl = key("Control", "ControlLeft");
    let numbered = |world: &World| world.app.list_numbered.peek();
    world.app.key_went_down(&ctrl);
    world.go(480);
    assert!(!numbered(&world));
    world.go(40);
    assert!(numbered(&world));
    // The digit it is held for leaves it, and letting go ends it.
    world.app.key_went_down(&key("2", "Digit2"));
    world.go(20);
    assert!(numbered(&world));
    world.app.key_went_up("Control");
    assert!(!numbered(&world));
    // Ctrl+C is no wait, and neither is a click or leaving the window.
    world.app.key_went_down(&ctrl);
    world.app.key_went_down(&key("c", "KeyC"));
    world.go(1_000);
    assert!(!numbered(&world));
    world.app.key_went_down(&ctrl);
    world.app.pointer_used();
    world.go(1_000);
    assert!(!numbered(&world));
    world.app.key_went_down(&ctrl);
    world.go(600);
    world.app.window_focus(false);
    assert!(!numbered(&world));
    // Nothing is numbered behind a dialog.
    world.app.open_settings();
    world.app.key_went_down(&ctrl);
    world.go(600);
    assert!(!numbered(&world));
}

#[test]
fn a_turn_at_work_does_not_ask_again_what_only_goes_by_the_folder() {
    let mut world = World::new();
    world.go(1_000);
    let asked = |world: &World| {
        ["git:status", "run:current", "computer:watch"]
            .map(|channel| world.service.heard_on(channel).len())
    };
    let before = asked(&world);
    assert!(
        before[0] > 0 && before[1] > 0 && before[2] > 0,
        "{before:?}"
    );
    world.event("s-c1", json!({ "type": "turn.started", "turnId": "t" }));
    world.event("s-c1", json!({ "type": "usage.updated", "turnId": "t", "usage": { "inputTokens": 5, "outputTokens": 7 } }));
    world.event("s-c1", json!({ "type": "model.changed", "model": "haiku" }));
    world.go(1_000);
    assert!(world.front().running);
    assert_eq!(asked(&world), before);
}

#[test]
fn the_next_chat_that_waits_is_the_one_that_asks() {
    let mut world = World::new();
    world.app.activate("t2");
    world.turn();
    world.events("s-c1", [
        json!({ "type": "turn.started", "turnId": "t" }),
        json!({ "type": "permission.requested", "turnId": "t", "request": { "id": "r", "kind": "shell", "title": "Run it" } }),
    ]);
    world.app.next_needing_you();
    world.turn();
    assert_eq!(world.front().id, "t1");
    // Already there: it shows what is asked.
    world.app.next_needing_you();
    assert_eq!(world.app.reveal_request.peek().unwrap().text, "r");
}

fn thread(world: &mut World, id: &str, request: Value) -> Value {
    world.emit(
        "klein:thread-request",
        &json!({ "id": id, "request": request }),
    );
    world.go(100);
    let replies = world.service.heard_on("threads:reply");
    replies
        .iter()
        .find(|args| args[0]["id"] == id)
        .expect("it was answered")[0]["reply"]
        .clone()
}

#[test]
fn an_agent_starts_a_thread_under_its_own_without_taking_the_focus() {
    let mut world = World::new();
    world.service.answer("threads:reply", &Value::Null);
    let start = json!({
        "kind": "start", "projectId": "p1", "provider": "claude", "mode": "accept-edits", "worktree": false, "text": "Look into it. Report back.",
        "shown": "Look into it", "origin": { "chatId": "c1", "title": "Retry the fetch" }, "startedBy": "c1", "independent": false,
    });
    assert_eq!(
        thread(&mut world, "a", start.clone()),
        json!({ "chatId": "new" })
    );
    assert_eq!(world.front().id, "t1");
    let tabs = world.app.tabs_now();
    let started = tabs
        .iter()
        .find(|tab| tab.chat_id.as_deref() == Some("new"))
        .unwrap();
    assert_eq!(started.started_by.as_deref(), Some("c1"));
    assert!(started.unread);
    assert_eq!(world.rows(&started.id), ["user: Look into it"]);

    let mut elsewhere = start.clone();
    elsewhere["projectId"] = json!("gone");
    assert_eq!(
        thread(&mut world, "b", elsewhere),
        json!({ "error": "That project is no longer in Klein." })
    );

    // One whose agent doesn't start leaves nothing behind.
    let open = world.app.tabs_now().len();
    world
        .service
        .fail_once("session:start-and-prompt", "Not signed in.");
    assert_eq!(
        thread(&mut world, "c", start),
        json!({ "error": "Not signed in." })
    );
    assert_eq!(world.app.tabs_now().len(), open);
}

#[test]
fn a_message_from_another_thread_wakes_the_chat_it_is_for() {
    let mut world = World::new();
    world.service.answer("threads:reply", &Value::Null);
    let send = json!({ "kind": "send", "chatId": "c3", "from": "c1", "text": "Any news?", "shown": "Any news?", "origin": { "chatId": "c1", "title": "Retry the fetch" } });
    assert_eq!(thread(&mut world, "a", send.clone())["chatId"], "c3");
    let tabs = world.app.tabs_now();
    let woken = tabs
        .iter()
        .find(|tab| tab.chat_id.as_deref() == Some("c3"))
        .unwrap();
    assert_eq!(woken.status, TabStatus::Live);
    assert!(woken.unread);
    assert_eq!(world.rows(&woken.id).last().unwrap(), "user: Any news?");
    let mut gone = send;
    gone["chatId"] = json!("c9");
    assert_eq!(
        thread(&mut world, "b", gone),
        json!({ "error": "That thread is gone." })
    );
}

#[test]
fn a_side_question_is_asked_once_its_copy_is_up() {
    let mut world = World::new();
    world
        .service
        .hold("side:open")
        .answer("side:ask", &Value::Null)
        .answer("side:close", &Value::Null);
    let app = world.app;
    let (side, scope) = hayai::scope(|| app.open_side("c1"));
    side.ask("Why retry?");
    world.turn();
    assert!(world.service.heard_on("side:ask").is_empty());
    let id = world.service.heard_on("side:open")[0][0]["sideId"]
        .as_str()
        .unwrap()
        .to_owned();
    world.allow(
        "side:open",
        &json!({ "provider": "claude", "native": true }),
    );
    world.turn();
    assert_eq!(side.phase().peek(), SidePhase::Ready { native: true });
    assert_eq!(
        world.service.heard_on("side:ask")[0][0],
        json!({ "sideId": id, "text": "Why retry?" })
    );
    // A second one waits its turn.
    side.ask("And then?");
    assert_eq!(side.later().peek(), ["And then?"]);
    let heard = |world: &mut World, mut event: Value| {
        for (key, value) in [("provider", "claude"), ("sessionId", "x")] {
            event[key] = json!(value);
        }
        event["timestamp"] = json!(1);
        world.emit("klein:side", &json!({ "sideId": id, "event": event }));
    };
    heard(
        &mut world,
        json!({ "type": "message.delta", "turnId": "q", "text": "It may fail." }),
    );
    heard(&mut world, ended("q"));
    assert_eq!(world.service.heard_on("side:ask").len(), 2);
    assert!(side.running().peek() && side.later().peek().is_empty());
    // The chat itself never sees any of it.
    assert_eq!(world.rows("t1").len(), 2);
    drop(scope);
    world.turn();
    assert_eq!(world.service.heard_on("side:close").len(), 1);
}

#[test]
fn another_computers_chats_are_listed_and_opened_as_its_own() {
    let mut start = workspace();
    start["connections"]
        .as_array_mut()
        .unwrap()
        .push(machine("s1", "workshop", "connected"));
    let mut world = World::with(service(&start), klein_app::Keep::in_memory());
    let session = |id: &str, title: &str, more: Value| {
        let mut all = json!({ "sessionId": id, "provider": "claude", "status": "ended", "resumable": true, "createdAt": 1, "updatedAt": 2, "cwd": "/srv/site", "projectName": "site", "title": title });
        all.as_object_mut()
            .unwrap()
            .extend(more.as_object().unwrap().clone());
        all
    };
    world.service.answer("servers:workspace", &json!({
        "connectionId": "s1", "projects": [{ "name": "site", "path": "/srv/site" }],
        "sessions": [session("a", "Fix the header", json!({})), session("b", "Put away", json!({ "archived": true }))],
    }));
    world.app.switch_workspace("s1");
    world.go(100);
    assert_eq!(
        world
            .app
            .scoped_projects()
            .iter()
            .map(|project| project.name.clone())
            .collect::<Vec<_>>(),
        ["site"]
    );
    let titles: Vec<String> = world
        .app
        .list
        .peek()
        .all
        .iter()
        .map(|tab| tab.title.clone())
        .collect();
    assert!(titles.contains(&"Fix the header".to_owned()), "{titles:?}");
    assert!(
        !titles.contains(&"Retry the fetch".to_owned()),
        "{titles:?}"
    );
    world.app.switch_workspace("local");
    world.go(50);
    assert_eq!(world.front().id, "t1");
    // Gone to again, it is read again.
    let read = world.service.heard_on("servers:workspace").len();
    world.app.switch_workspace("s1");
    world.go(50);
    assert_eq!(world.service.heard_on("servers:workspace").len(), read + 1);
}

#[test]
fn a_removed_project_takes_its_chats_along_and_brings_them_back() {
    let mut world = World::new();
    world
        .service
        .answer("projects:delete", &Value::Null)
        .answer("projects:restore", &project("p1", "atlas"))
        .hold("chats:list");
    world.app.remove_project("p1");
    world.go(50);
    assert!(
        world
            .app
            .projects
            .peek()
            .iter()
            .all(|project| project.id != "p1")
    );
    assert!(
        world
            .app
            .tabs_now()
            .iter()
            .all(|tab| tab.project_id != "p1")
    );
    assert_eq!(
        world.app.undo.peek().unwrap().label,
        "Removed, chats archived"
    );
    world.allow("chats:list", &workspace()["chats"]);
    world.app.take_undo();
    world.go(50);
    world.allow("chats:list", &workspace()["chats"]);
    world.go(50);
    assert!(
        world
            .app
            .projects
            .peek()
            .iter()
            .any(|project| project.id == "p1")
    );
}

#[test]
fn removing_a_project_at_work_asks_first() {
    let mut world = World::new();
    world.app.send("t1", says("Go"), SendHow::default());
    world.turn();
    world.app.remove_project("p1");
    let asks = world.app.confirm.peek().unwrap();
    assert_eq!(asks.confirm_label, "Stop and remove");
    assert!(
        world
            .app
            .projects
            .peek()
            .iter()
            .any(|project| project.id == "p1")
    );
}

#[test]
fn the_panel_shows_what_was_asked_for_in_each_chat() {
    let mut world = World::new();
    world.app.menu_command(MenuCommand::Review);
    world.turn();
    assert!(world.app.active_panel.peek().front().is_some());
    world.app.activate("t2");
    world.turn();
    assert!(world.app.active_panel.peek().front().is_none());
    world.app.activate("t1");
    world.turn();
    assert!(world.app.active_panel.peek().front().is_some());
    world.app.close_panel();
    world.turn();
    assert!(world.app.active_panel.peek().front().is_none());
}

#[test]
fn a_document_opens_in_the_panel_of_its_chat() {
    let mut world = World::new();
    world
        .app
        .open_document("/home/you/atlas/plan.pdf", None, Some(3));
    world.turn();
    let open = world.app.document().unwrap();
    assert_eq!(
        (open.path.as_str(), open.page),
        ("/home/you/atlas/plan.pdf", Some(3))
    );
    assert!(world.app.document_in_front());
    world.app.activate("t2");
    world.turn();
    assert!(world.app.document().is_none());
}

#[test]
fn finds_a_chat_by_what_was_said_in_it() {
    let mut world = World::new();
    let hit = json!({ "chatId": "c3", "role": "assistant", "snippet": "the old cache" });
    world.service.answer("chats:search", &[hit]);
    let found = Rc::new(std::cell::RefCell::new(Vec::new()));
    let to = found.clone();
    world
        .app
        .search_chat_text("cache")
        .then(move |rows| *to.borrow_mut() = rows.unwrap());
    world.turn();
    let found = found.take();
    assert_eq!(found[0].chat_id.as_deref(), Some("c3"));
    found[0].run(world.app);
    world.go(50);
    let front = world.front();
    assert_eq!(front.chat_id.as_deref(), Some("c3"));
    let wanted = FoundMessage {
        query: "cache".to_owned(),
        role: FoundMessageRole::Assistant,
        snippet: "the old cache".to_owned(),
    };
    assert_eq!(
        front.found.as_ref().map(|found| &found.query),
        Some(&wanted.query)
    );
}

#[test]
fn the_palette_offers_chats_and_commands() {
    let world = World::new();
    let actions = hayai::untrack(|| world.app.palette_actions());
    let titles: Vec<&str> = actions.iter().map(|action| action.label.as_str()).collect();
    for wanted in ["Sort the list", "Old idea", "Settings…"] {
        assert!(titles.contains(&wanted), "{wanted} in {titles:?}");
    }
}

#[test]
fn klein_commands_run_or_say_why_not() {
    let mut world = World::new();
    world.app.run_builtin("t1", "new", "what is next").unwrap();
    world.go(50);
    assert_eq!(world.front().status, TabStatus::Draft);
    assert!(
        world
            .front()
            .prefill
            .as_ref()
            .is_some_and(|prefill| prefill.text == "what is next")
    );
    let id = world.front().id.clone();
    assert!(
        world
            .app
            .run_builtin(&id, "side", "")
            .unwrap_err()
            .starts_with("Nothing to ask about yet")
    );
    assert_eq!(
        world.app.run_builtin("t2", "mode", "plan").unwrap_err(),
        "/mode works once this chat's agent is running."
    );
    world.app.run_builtin("t1", "settings", "").unwrap();
    assert!(world.app.settings_open.peek());
}

fn checklist(chat: &str) -> Value {
    let step = |id: &str, text: &str, status: &str| json!({ "id": id, "text": text, "status": status, "updatedAt": 1 });
    json!({ "chatId": chat, "checklist": {
        "chatId": chat, "title": "Ship it", "items": [step("1", "Write it", "completed"), step("2", "Test it", "pending")],
        "source": "user", "version": 1, "agentSyncedVersion": 0, "updatedAt": 1,
    } })
}

#[test]
fn goes_on_with_what_is_left_of_a_checklist() {
    let mut world = World::new();
    world.emit("klein:checklist", &checklist("c1"));
    world.app.continue_checklist();
    world.turn();
    let sent = world.service.heard_on("session:prompt")[0][0]["input"]["text"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(
        sent.ends_with("as you complete each one:\n- Test it"),
        "{sent}"
    );
    world
        .service
        .fail_once("checklists:toggle", "It is read-only.");
    world
        .app
        .toggle_step("c1", "2", Some(&ChecklistStatus::Completed));
    world.turn();
    assert!(world.app.launch_note.peek().is_some());
}

#[test]
fn hands_a_checklist_to_another_agent_in_a_new_chat() {
    let mut world = World::new();
    world.service.answer("checklists:clone", &Value::Null);
    world.emit("klein:checklist", &checklist("c1"));
    world.app.hand_off_checklist(&ProviderId::Codex);
    world.turn();
    let front = world.front();
    assert_eq!(
        (front.status.clone(), front.provider.clone()),
        (TabStatus::Draft, Some(ProviderId::Codex))
    );
    assert!(front.prefill.as_ref().unwrap().text.contains("Test it"));
    assert_eq!(
        world.app.active_panel.peek().front(),
        Some(klein_model::panel_surfaces::Front::Tab(
            klein_model::panel_surfaces::SurfaceKind::One(SingletonKind::Checklist)
        ))
    );
    let heard = world.service.heard();
    assert!(heard.iter().any(|call| {
        serde_json::to_string(&call.args.values)
            .unwrap()
            .contains(&format!("draft:{}", front.id))
    }));
}

/// The checklist was open beside the old chat; the new one opens its own all the same.
#[test]
fn a_checklist_handed_on_is_open_beside_the_new_chat_too() {
    let mut world = World::new();
    world.service.answer("checklists:clone", &Value::Null);
    world.emit("klein:checklist", &checklist("c1"));
    world.app.show_panel(SingletonKind::Checklist);
    world.turn();
    world.app.hand_off_checklist(&ProviderId::Codex);
    world.turn();
    assert_eq!(world.front().status, TabStatus::Draft);
    assert_eq!(
        world.app.active_panel.peek().front(),
        Some(klein_model::panel_surfaces::Front::Tab(
            klein_model::panel_surfaces::SurfaceKind::One(SingletonKind::Checklist)
        ))
    );
}

#[test]
fn a_site_question_for_a_chat_nobody_has_open_ends_at_once() {
    let mut world = World::new();
    world.service.answer("sites:answer", &Value::Null);
    let question = |chat: &str, id: &str| {
        json!({ "type": "question", "question": {
        "id": id, "chatId": chat, "title": "Publish?", "questions": [{ "id": "q", "question": "Where?", "options": [] }],
    } })
    };
    world.emit("klein:sites", &question("c9", "x"));
    assert_eq!(
        world.service.heard_on("sites:answer"),
        [vec![json!({ "id": "x", "answers": null })]]
    );
    world.emit("klein:sites", &question("c1", "y"));
    assert!(
        world
            .tab("t1")
            .items
            .iter()
            .any(|item| item.permission().is_some_and(|card| card.request.id == "y"))
    );
}

#[test]
fn words_are_branched_off_to_be_sent_again() {
    let mut world = World::new();
    let fork = chat("c4", "p1", "Retry the fetch", 0.0);
    world.service.answer("chats:fork", &fork);
    let asked = world.tab("t1").items[0].id().to_owned();
    world
        .app
        .edit_message("t1", &asked, "What about the cache?");
    world.go(100);
    assert_eq!(world.front().chat_id.as_deref(), Some("c4"));
    let sent = world.service.heard_on("session:prompt");
    assert_eq!(sent[0][0]["sessionId"], "s-c4");
    assert_eq!(sent[0][0]["input"]["text"], "What about the cache?");
}

#[test]
fn files_go_back_once_the_user_has_seen_which() {
    let mut world = World::new();
    let plan = |files: Value| json!({ "files": files, "edited": ["b.ts"], "othersWorking": false });
    world
        .service
        .answer("checkpoints:plan", &plan(json!(["a.ts", "b.ts"])))
        .answer("checkpoints:restore", &Value::Null);
    world.app.restore_turn("t1", "c1-turn");
    assert_eq!(world.tab("t1").restoring.as_deref(), Some("c1-turn"));
    world.turn();
    let asks = world.app.confirm.peek().unwrap();
    assert_eq!(asks.list, ["a.ts", "b.ts  (edited since)"]);
    (asks.run)(world.app);
    world.turn();
    assert!(world.tab("t1").restoring.is_none());
    assert_eq!(
        world.rows("t1").last().unwrap(),
        "notice: Files restored to how they were before that message."
    );
}

#[test]
fn a_checklist_asked_for_twice_starts_its_chat_once() {
    let mut world = World::new();
    world.app.new_tab(Some("p1"));
    world.turn();
    let page = world.front().id.clone();
    world.service.hold("session:start-and-prompt");
    world.app.run_builtin(&page, "checklist", "ship it").unwrap();
    world.turn();
    assert_eq!(world.tab(&page).status, TabStatus::Starting);
    world.app.run_builtin(&page, "checklist", "ship it").unwrap();
    world.turn();
    assert_eq!(
        world
            .service
            .heard_on("session:start-and-prompt")
            .len(),
        1
    );
    let waits = world.tab(&page).prefill.clone().unwrap();
    assert!(waits.text.contains("ship it"), "{}", waits.text);
}

#[test]
fn a_checklist_step_that_cannot_be_sent_is_an_error() {
    let mut world = World::new();
    world.service.fail_once("session:prompt", "It went away.");
    world.app.run_builtin("t1", "checklist", "ship it").unwrap();
    world.turn();
    let items = world.tab("t1").items.clone();
    let last = items.iter().last().unwrap().notice().unwrap();
    assert_eq!(last.message, "It went away.");
    assert_eq!(last.level, klein_wire::TimelineItemNoticeLevel::Error);
}
