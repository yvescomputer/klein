//! A chat from the start to its end: waking, sending, streaming, questions, the queue and what goes wrong.

mod common;

use std::cell::Cell;
use std::rc::Rc;

use common::*;
use klein_app::SendHow;
use klein_wire::{TabStatus, TimelineItemPermissionResolved, TimelineItemPermissionScope as Scope};
use serde_json::json;

#[test]
fn wakes_the_chat_it_was_left_on_and_no_other() {
    let world = World::new();
    assert!(world.app.booted.peek());
    assert_eq!(world.front().id, "t1");
    assert_eq!(world.tab("t1").status, TabStatus::Live);
    assert_eq!(
        world.rows("t1"),
        ["user: What about c1?", "assistant: Done."]
    );
    assert_eq!(world.tab("t2").status, TabStatus::Cold);
    assert_eq!(world.service.heard_on("session:start").len(), 1);
    assert_eq!(world.service.heard_on("window:ready").len(), 1);
}

#[test]
fn says_why_the_workspace_did_not_load_and_tries_again() {
    let service = service(&workspace());
    service.fail_once("app:bootstrap", "The workspace is locked.");
    let mut world = World::with(service, klein_app::Keep::in_memory());
    assert_eq!(
        world.app.boot_error.peek().as_deref(),
        Some("The workspace is locked.")
    );
    assert!(!world.app.booted.peek());
    world.app.boot();
    world.go(100);
    assert_eq!(world.app.boot_error.peek(), None);
    assert_eq!(world.front().id, "t1");
}

#[test]
fn shows_a_message_as_it_is_sent_and_the_reply_as_it_comes() {
    let mut world = World::new();
    world.app.send("t1", says("Add a test"), SendHow::default());
    assert_eq!(world.rows("t1").last().unwrap(), "user: Add a test");
    assert!(world.tab("t1").running);
    world.turn();
    let turn = world.last_turn();
    world.event("s-c1", json!({ "type": "turn.started", "turnId": turn }));
    world.event(
        "s-c1",
        json!({ "type": "message.delta", "turnId": turn, "text": "Sure, " }),
    );
    assert_eq!(world.rows("t1").last().unwrap(), "assistant: Sure, ");
    world.event(
        "s-c1",
        json!({ "type": "message.delta", "turnId": turn, "text": "here " }),
    );
    world.event(
        "s-c1",
        json!({ "type": "message.delta", "turnId": turn, "text": "it is." }),
    );
    world.go(200);
    assert_eq!(
        world.rows("t1").last().unwrap(),
        "assistant: Sure, here it is."
    );
    world.event("s-c1", ended(&turn));
    assert!(!world.tab("t1").running);
    world.go(3_000);
    let saved = ["timeline:save", "timeline:change"].map(|channel| world.service.heard_on(channel));
    assert!(
        serde_json::to_string(&saved)
            .unwrap()
            .contains("Sure, here it is.")
    );
}

#[test]
fn a_reply_touches_nothing_of_another_chat() {
    let mut world = World::new();
    let (own, other, heads) = (
        Rc::new(Cell::new(0)),
        Rc::new(Cell::new(0)),
        Rc::new(Cell::new(0)),
    );
    let (first, second) = (
        world.app.tab_signals("t1").unwrap(),
        world.app.tab_signals("t2").unwrap(),
    );
    let (_, _scope) = hayai::scope(|| {
        for (signal, count) in [(first.items, own.clone()), (second.items, other.clone())] {
            hayai::effect(move || {
                signal.with(|_| ());
                count.set(count.get() + 1);
            });
        }
        let count = heads.clone();
        hayai::effect(move || {
            first.head.with(|_| ());
            count.set(count.get() + 1);
        });
    });
    world.event("s-c1", json!({ "type": "turn.started", "turnId": "t" }));
    world.event(
        "s-c1",
        json!({ "type": "message.delta", "turnId": "t", "text": "One" }),
    );
    let (before, head) = (own.get(), heads.get());
    world.event(
        "s-c1",
        json!({ "type": "message.delta", "turnId": "t", "text": " two" }),
    );
    world.go(200);
    assert!(own.get() > before);
    assert_eq!(heads.get(), head);
    assert_eq!(other.get(), 1);
}

#[test]
fn takes_a_message_back_when_it_did_not_go_out() {
    let mut world = World::new();
    world
        .service
        .fail_once("session:prompt", "The agent is gone.");
    let failed = Rc::new(Cell::new(None));
    let to = failed.clone();
    world
        .app
        .send("t1", says("Add a test"), SendHow::default())
        .then(move |sent| to.set(sent.err()));
    world.turn();
    // The composer keeps the words, with these.
    assert_eq!(failed.take().as_deref(), Some("The agent is gone."));
    assert_eq!(
        world.rows("t1"),
        ["user: What about c1?", "assistant: Done."]
    );
    assert!(!world.tab("t1").running);
}

#[test]
fn starts_a_new_chat_with_its_first_message() {
    let mut world = World::new();
    world.app.new_tab(Some("p2"));
    world.go(50);
    let draft = world.front();
    assert_eq!(
        (draft.status.clone(), draft.project_id.as_str()),
        (TabStatus::Draft, "p2")
    );
    world.app.send_from_draft(&draft.id, says("Plan the trip"));
    assert_eq!(world.front().status, TabStatus::Starting);
    world.go(50);
    let tab = world.front();
    assert_eq!(
        (tab.id.as_str(), tab.status.clone(), tab.chat_id.as_deref()),
        (draft.id.as_str(), TabStatus::Live, Some("new"))
    );
    assert_eq!(tab.title, "Plan the trip");
    assert!(tab.running);
    assert_eq!(world.rows(&tab.id), ["user: Plan the trip"]);
    let asked = &world.service.heard_on("session:start-and-prompt")[0][0];
    assert_eq!(asked["start"]["projectId"], "p2");
    assert_eq!(asked["input"]["text"], "Plan the trip");
}

#[test]
fn keeps_the_first_message_when_the_agent_does_not_start() {
    let mut world = World::new();
    world.app.new_tab(Some("p1"));
    world.go(50);
    let draft = world.front().id.clone();
    world
        .service
        .fail_once("session:start-and-prompt", "Not signed in.");
    world.app.send_from_draft(&draft, says("Plan the trip"));
    world.turn();
    let tab = world.front();
    assert_eq!(tab.status, TabStatus::Draft);
    assert_eq!(tab.error.as_deref(), Some("Not signed in."));
    assert_eq!(tab.prefill.as_ref().unwrap().text, "Plan the trip");
}

#[test]
fn hears_what_came_before_the_start_was_answered() {
    let mut world = World::new();
    world.app.new_tab(Some("p1"));
    world.go(50);
    let draft = world.front().id.clone();
    world.service.hold("session:start-and-prompt");
    world.app.send_from_draft(&draft, says("Go"));
    world.turn();
    let turn = world.service.heard_on("session:start-and-prompt")[0][0]["input"]["turnId"]
        .as_str()
        .unwrap()
        .to_owned();
    world.events(
        "s-new",
        [
            json!({ "type": "turn.started", "turnId": turn }),
            json!({ "type": "message.delta", "turnId": turn, "text": "On it." }),
        ],
    );
    let start = world.service.heard_on("session:start-and-prompt")[0][0]["start"].clone();
    world.allow(
        "session:start-and-prompt",
        &json!({ "result": started(&start) }),
    );
    world.turn();
    assert_eq!(world.rows(&draft), ["user: Go", "assistant: On it."]);
}

fn asks_to_run(world: &mut World) {
    world.events("s-c1", [
        json!({ "type": "turn.started", "turnId": "t" }),
        json!({ "type": "permission.requested", "turnId": "t", "request": { "id": "r1", "kind": "shell", "title": "Run pnpm test", "command": "pnpm test" } }),
    ]);
}

#[test]
fn settles_an_approval_once_the_agent_has_it() {
    let mut world = World::new();
    asks_to_run(&mut world);
    assert_eq!(world.app.approvals.peek().len(), 1);
    world.service.hold("permission:respond");
    world
        .app
        .respond_permission("t1", "r1", true, Scope::Session, None);
    world.turn();
    // A second press does nothing.
    world
        .app
        .respond_permission("t1", "r1", false, Scope::Once, None);
    world.turn();
    let card = |world: &World| {
        world
            .tab("t1")
            .items
            .iter()
            .find_map(|item| item.permission().cloned())
            .unwrap()
    };
    assert_eq!(
        (card(&world).responding, card(&world).resolved),
        (Some(true), None)
    );
    world.allow("permission:respond", &json!(null));
    world.turn();
    assert_eq!(
        card(&world).resolved,
        Some(TimelineItemPermissionResolved::Allow)
    );
    assert!(world.app.approvals.peek().is_empty());
    let sent = world.service.heard_on("permission:respond");
    assert_eq!(sent.len(), 1);
    assert_eq!(
        sent[0][0]["response"],
        json!({ "behavior": "allow", "scope": "session" })
    );
}

#[test]
fn opens_an_approval_again_when_the_answer_was_lost() {
    let mut world = World::new();
    asks_to_run(&mut world);
    world
        .service
        .fail_once("permission:respond", "The server didn't answer.");
    world
        .app
        .respond_permission("t1", "r1", false, Scope::Once, None);
    world.turn();
    let tab = world.tab("t1");
    let card = tab.items.iter().find_map(|item| item.permission()).unwrap();
    assert_eq!(
        (card.responding, card.resolved.clone()),
        (Some(false), None)
    );
    assert_eq!(
        world.rows("t1").last().unwrap(),
        "notice: The server didn't answer."
    );
}

#[test]
fn answers_a_question_with_what_was_picked() {
    let mut world = World::new();
    world.events("s-c1", [
        json!({ "type": "turn.started", "turnId": "t" }),
        json!({ "type": "permission.requested", "turnId": "t", "request": {
            "id": "q1", "kind": "question", "title": "Which one?", "requiresUserInteraction": true,
            "questions": [{ "id": "colour", "question": "Which colour?", "options": [{ "label": "Red" }, { "label": "Blue" }] }],
        } }),
    ]);
    let answers = [("colour".to_owned(), vec!["Blue".to_owned()])]
        .into_iter()
        .collect();
    world
        .app
        .respond_permission("t1", "q1", true, Scope::Once, Some(answers));
    world.turn();
    assert_eq!(
        world.service.heard_on("permission:respond")[0][0]["response"]["answers"],
        json!({ "colour": ["Blue"] })
    );
}

fn busy(world: &mut World) -> String {
    world.app.send("t1", says("First"), SendHow::default());
    world.turn();
    let turn = world.last_turn();
    world.event("s-c1", json!({ "type": "turn.started", "turnId": turn }));
    turn
}

#[test]
fn queues_what_is_sent_while_a_turn_runs() {
    let mut world = World::new();
    let first = busy(&mut world);
    world.app.send("t1", says("Second"), SendHow::default());
    world.turn();
    let second = world.last_turn();
    assert_eq!(world.tab("t1").queue[0].text, "Second");
    assert_eq!(world.rows("t1").last().unwrap(), "user: First");
    world.events(
        "s-c1",
        [
            ended(&first),
            json!({ "type": "turn.started", "turnId": second }),
        ],
    );
    assert!(world.tab("t1").queue.is_empty());
    assert_eq!(world.rows("t1").last().unwrap(), "user: Second");
    assert!(world.tab("t1").running);
}

#[test]
fn takes_a_message_off_the_queue_when_the_agent_says_so() {
    let mut world = World::new();
    busy(&mut world);
    world.app.send("t1", says("Second"), SendHow::default());
    world.turn();
    let second = world.last_turn();
    world.app.cancel_queued("t1", &second);
    world.turn();
    assert_eq!(
        world.service.heard_on("session:cancel-queued"),
        [vec![json!({ "sessionId": "s-c1", "turnId": second })]]
    );
    assert_eq!(world.tab("t1").queue.len(), 1);
    world.event("s-c1", json!({ "type": "turn.failed", "turnId": second, "error": { "code": "QUEUE_CANCELED", "message": "Canceled" } }));
    assert!(world.tab("t1").queue.is_empty());
}

#[test]
fn saves_new_words_for_a_queued_message() {
    let mut world = World::new();
    busy(&mut world);
    world.app.send("t1", says("Second"), SendHow::default());
    world.turn();
    let second = world.last_turn();
    world
        .service
        .answer("session:replace-queued", &true)
        .answer("session:hold-queued", &true);
    world.app.hold_queued("t1", &second, true);
    world.app.edit_queued("t1", &second, says("Better"));
    world.turn();
    assert_eq!(world.tab("t1").queue[0].text, "Better");
}

#[test]
fn steers_a_message_into_the_running_turn() {
    let mut world = World::new();
    let first = busy(&mut world);
    world.service.answer("session:steer-queued", &true);
    world.app.send(
        "t1",
        says("Use pnpm"),
        SendHow {
            join: true,
            ..SendHow::default()
        },
    );
    world.turn();
    let second = world.last_turn();
    assert_eq!(
        world.service.heard_on("session:steer-queued"),
        [vec![
            json!({ "sessionId": "s-c1", "turnId": second, "join": true })
        ]]
    );
    assert_eq!(world.tab("t1").queue[0].joining, Some(true));
    world.event(
        "s-c1",
        json!({ "type": "turn.steered", "turnId": second, "intoTurnId": first }),
    );
    assert!(world.tab("t1").queue.is_empty());
    assert_eq!(world.rows("t1").last().unwrap(), "steer: Use pnpm");
    assert!(world.tab("t1").running);
}

#[test]
fn stops_a_turn_and_says_when_it_could_not() {
    let mut world = World::new();
    busy(&mut world);
    world.app.interrupt("t1");
    world.turn();
    assert_eq!(
        world.service.heard_on("session:interrupt")[0][0]["sessionId"],
        "s-c1"
    );
    world
        .service
        .fail_once("session:interrupt", "It didn't listen.");
    world.app.interrupt("t1");
    world.turn();
    assert_eq!(
        world.rows("t1").last().unwrap(),
        "notice: It didn't listen."
    );
}

#[test]
fn shows_what_failed_and_runs_it_again_once_confirmed() {
    let mut world = World::new();
    let first = busy(&mut world);
    world.event("s-c1", json!({ "type": "turn.failed", "turnId": first, "error": { "code": "PROVIDER", "message": "Overloaded" } }));
    assert!(!world.tab("t1").running);
    assert!(
        world
            .tab("t1")
            .items
            .iter()
            .any(|item| serde_json::to_string(item).unwrap().contains("Overloaded"))
    );
    world.app.retry("t1", None);
    world.turn();
    let asks = world.app.confirm.peek().expect("it asks first");
    (asks.run)(world.app);
    world.turn();
    assert_eq!(world.service.heard_on("session:retry").len(), 1);
    assert!(world.tab("t1").running);
}

#[test]
fn holds_what_is_sent_to_a_sleeping_chat_until_its_agent_is_up() {
    let mut world = World::new();
    world.service.hold("session:start");
    world.app.send("t2", says("Wake up"), SendHow::default());
    world.turn();
    assert_eq!(world.tab("t2").status, TabStatus::Starting);
    assert_eq!(world.tab("t2").queue[0].text, "Wake up");
    assert!(world.service.heard_on("session:prompt").is_empty());
    let request = world.service.heard_on("session:start").last().unwrap()[0].clone();
    world.allow("session:start", &started(&request));
    world.turn();
    assert_eq!(
        world.service.heard_on("session:prompt")[0][0]["input"]["text"],
        "Wake up"
    );
    // It waits in the queue until its turn is heard of.
    let turn = world.last_turn();
    assert_eq!(
        world
            .tab("t2")
            .queue
            .iter()
            .map(|entry| entry.turn_id.as_str())
            .collect::<Vec<_>>(),
        [turn.as_str()]
    );
    world.event("s-c2", json!({ "type": "turn.started", "turnId": turn }));
    assert!(world.tab("t2").queue.is_empty());
    assert_eq!(world.rows("t2").last().unwrap(), "user: Wake up");
}

#[test]
fn gives_a_held_message_back_when_the_agent_does_not_start() {
    let mut world = World::new();
    world.service.fail_once("session:start", "Not signed in.");
    world.app.send("t2", says("Wake up"), SendHow::default());
    world.turn();
    let tab = world.tab("t2");
    assert_eq!(
        (tab.status.clone(), tab.error.as_deref()),
        (TabStatus::Error, Some("Not signed in."))
    );
    assert_eq!(tab.prefill.as_ref().unwrap().text, "Wake up");
    assert!(tab.unread);
    world.app.restart("t2");
    world.turn();
    assert_eq!(
        (
            world.tab("t2").status.clone(),
            world.tab("t2").error.clone()
        ),
        (TabStatus::Live, None)
    );
}

#[test]
fn stars_go_over_swear_words_only_where_settings_want_them() {
    let world = World::new();
    assert_eq!(world.app.censored("what the fuck"), "what the ****");
    world.app.set_setting("censorSwearWords", false);
    assert_eq!(world.app.censored("what the fuck"), "what the fuck");
}
