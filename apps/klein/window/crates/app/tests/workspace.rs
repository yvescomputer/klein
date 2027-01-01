//! What is around the chats: switching and closing them, settings, servers and restarts.

mod common;

use common::*;
use klein_app::{App, Keep, SendHow};
use klein_model::panel_surfaces::{Front, SingletonKind, SurfaceKind};
use klein_wire::{FileLinkAction, TabStatus};
use serde_json::json;

#[test]
fn wakes_a_chat_as_it_is_opened_and_clears_its_mark() {
    let mut start = workspace();
    start["layout"]["tabs"][1]["unread"] = json!(true);
    let mut world = World::of(&start);
    assert!(world.tab("t2").unread);
    world.app.activate("t2");
    world.turn();
    assert_eq!(world.front().id, "t2");
    assert_eq!(world.tab("t2").status, TabStatus::Live);
    assert!(!world.tab("t2").unread);
    // The layout follows.
    world.go(2_000);
    let saved = world.service.heard_on("layout:save");
    assert_eq!(saved.last().unwrap()[0]["activeTabId"], "t2");
    // Back to the first: its agent is still up.
    world.app.activate("t1");
    world.turn();
    assert_eq!(world.service.heard_on("session:start").len(), 2);
}

#[test]
fn words_of_a_chat_behind_are_there_when_it_is_opened() {
    let mut world = World::new();
    world.app.activate("t2");
    world.turn();
    world.event("s-c1", json!({ "type": "turn.started", "turnId": "t" }));
    for word in ["One", " two", " three"] {
        world.event(
            "s-c1",
            json!({ "type": "message.delta", "turnId": "t", "text": word }),
        );
    }
    world.app.activate("t1");
    assert_eq!(world.rows("t1").last().unwrap(), "assistant: One two three");
    world.app.activate("t2");
    world.events(
        "s-c1",
        [
            json!({ "type": "message.completed", "turnId": "t", "text": "One two three" }),
            ended("t"),
        ],
    );
    assert!(world.tab("t1").unread);
}

#[test]
fn keeps_the_choice_of_the_last_window_and_leaves_out_what_has_nowhere_to_run() {
    let mut start = workspace();
    start["layout"] = json!({
        "tabs": [saved_tab("t1", "p1", "c1"), saved_tab("t2", "p1", "c2"), saved_tab("gone", "p9", "c9")],
        "activeTabId": "t2", "collapsed": ["p1", "p2"], "chatsHidden": true,
    });
    let world = World::of(&start);
    let ids: Vec<String> = world
        .app
        .tabs_now()
        .iter()
        .map(|tab| tab.id.clone())
        .collect();
    assert_eq!(ids, ["t1", "t2"]);
    assert_eq!(world.front().id, "t2");
    assert!(world.app.chats_hidden.peek());
    // The group of the chat in front stays open.
    assert!(!world.app.collapsed.peek().contains("p1"));
    assert!(world.app.collapsed.peek().contains("p2"));
}

#[test]
fn a_layout_written_otherwise_opens_its_chats_all_the_same() {
    let mut start = workspace();
    let layout = start["layout"].as_object_mut().unwrap();
    layout.insert("chatFilter".to_owned(), json!({ "provider": "claude" }));
    layout.insert("projectOrder".to_owned(), json!([7, "p2", "p1"]));
    layout.insert("collapsed".to_owned(), json!("p2"));
    layout.insert("sidebarWidth".to_owned(), json!("wide"));
    let world = World::of(&start);
    assert_eq!(world.app.boot_error.peek(), None);
    assert_eq!(world.app.tabs_now().len(), 2);
    let filter = world.app.chat_filter.peek();
    assert!(filter.provider.is_some() && filter.idle_projects);
    assert_eq!(hayai::untrack(|| world.app.project_order()).first().map(String::as_str), Some("p2"));
    assert_eq!(world.app.sidebar_width.peek(), None);
}

#[test]
fn an_empty_workspace_is_welcomed_on_a_new_chat() {
    let mut start = workspace();
    for (key, value) in [
        ("projects", json!([])),
        ("chats", json!([])),
        ("layout", json!({ "tabs": [] })),
    ] {
        start[key] = value;
    }
    start["settings"]["onboarded"] = json!(false);
    let world = World::of(&start);
    assert!(world.app.onboarding.peek().is_some());
    assert_eq!(world.front().status, TabStatus::Draft);
}

#[test]
fn a_message_that_was_not_sent_is_back_after_a_restart() {
    let mut start = workspace();
    start["drafts"] = json!({ "c2": { "draft": "half a thought", "context": [], "stash": [] } });
    let world = World::of(&start);
    assert_eq!(world.app.draft_text("t2"), "half a thought");
}

#[test]
fn closes_a_chat_and_brings_it_back() {
    let mut world = World::new();
    world.app.close_tab("t1");
    world.go(50);
    assert!(world.app.tab_now("t1").is_none());
    assert_eq!(world.front().id, "t2");
    assert_eq!(
        world.service.heard_on("session:close")[0][0]["sessionId"],
        "s-c1"
    );
    world.app.reopen_closed(None);
    world.go(50);
    assert_eq!(world.front().chat_id.as_deref(), Some("c1"));
}

#[test]
fn closing_the_last_chat_leaves_a_new_one() {
    let mut world = World::new();
    world.app.close_tab("t1");
    world.app.close_tab("t2");
    world.go(50);
    assert_eq!(world.app.tabs_now().len(), 1);
    assert_eq!(world.front().status, TabStatus::Draft);
}

#[test]
fn a_setting_holds_at_once_and_is_saved_once_typing_stops() {
    let mut world = World::new();
    world.service.hold("settings:patch");
    for text in ["c", "co", "code"] {
        world.app.set_setting("editorCommand", text);
        world.go(50);
    }
    assert_eq!(world.app.settings.peek().editor_command, "code");
    world.go(1_000);
    assert_eq!(
        world.service.heard_on("settings:patch"),
        [vec![json!({ "editorCommand": "code" })]]
    );
}

#[test]
fn a_setting_that_could_not_be_saved_says_so_and_goes_with_the_next() {
    let mut world = World::new();
    world
        .service
        .fail_once("settings:patch", "The disk is full.");
    world.app.set_setting("editorCommand", "code");
    world.go(1_000);
    assert_eq!(
        world.app.settings_error.peek().as_deref(),
        Some("The disk is full.")
    );
    let mut saved = workspace()["settings"].clone();
    saved["editorCommand"] = json!("code");
    saved["terminalCommand"] = json!("ghostty");
    world.service.answer("settings:patch", &saved);
    world.app.set_setting("terminalCommand", "ghostty");
    world.go(1_000);
    let sent = world.service.heard_on("settings:patch");
    assert_eq!(
        sent.last().unwrap()[0],
        json!({ "editorCommand": "code", "terminalCommand": "ghostty" })
    );
    assert_eq!(world.app.settings_error.peek(), None);
}

#[test]
fn a_change_from_another_window_does_not_undo_one_on_its_way() {
    let mut world = World::new();
    world.service.hold("settings:patch");
    world.app.set_setting("editorCommand", "code");
    world.go(1_000);
    let mut other = workspace()["settings"].clone();
    other["terminalCommand"] = json!("ghostty");
    world.emit("klein:settings", &other);
    let now = world.app.settings.peek();
    assert_eq!(
        (now.editor_command.as_str(), now.terminal_command.as_str()),
        ("code", "ghostty")
    );
}

#[test]
fn a_new_name_is_everywhere_at_once() {
    let mut world = World::new();
    world.app.rename_chat("c1", "Better name");
    assert_eq!(world.tab("t1").title, "Better name");
    world.go(50);
    assert_eq!(
        world
            .app
            .chats
            .peek()
            .iter()
            .find(|chat| chat.id == "c1")
            .unwrap()
            .title,
        "Better name"
    );
    assert_eq!(
        world.service.heard_on("chats:rename")[0][0],
        json!({ "id": "c1", "title": "Better name" })
    );
}

fn with_server(status: &str) -> serde_json::Value {
    let mut start = workspace();
    start["connections"]
        .as_array_mut()
        .unwrap()
        .push(machine("s1", "workshop", status));
    start["chats"][0]["connectionId"] = json!("s1");
    start["layout"]["tabs"][0]["connectionId"] = json!("s1");
    start
}

#[test]
fn a_chat_whose_server_went_away_goes_on_when_it_is_back() {
    let mut world = World::of(&with_server("connected"));
    world.app.send("t1", says("Go"), SendHow::default());
    world.turn();
    let turn = world.last_turn();
    world.event("s-c1", json!({ "type": "turn.started", "turnId": turn }));
    world.emit(
        "klein:connection",
        &machine("s1", "workshop", "reconnecting"),
    );
    world.emit(
        "klein:session-lost",
        &json!({ "sessionId": "s-c1", "reason": "Connection lost", "reattaching": true }),
    );
    let tab = world.tab("t1");
    assert!(tab.ended && !tab.running && tab.lost.as_ref().unwrap().reattaching);
    world.emit("klein:connection", &machine("s1", "workshop", "connected"));
    world.emit("klein:session-restored", &json!({ "sessionId": "s-c1", "running": true, "activeTurnId": turn, "queuedTurnIds": [], "settledTurnIds": [], "missedOutput": true }));
    let tab = world.tab("t1");
    assert!(!tab.ended && tab.running && tab.lost.is_none());
    assert_eq!(
        world.rows("t1").last().unwrap(),
        "notice: Reconnected. Output from while the connection was down may be missing here."
    );
}

#[test]
fn a_server_that_sent_again_what_was_missed_leaves_no_note() {
    let mut world = World::of(&with_server("connected"));
    world.app.send("t1", says("Go"), SendHow::default());
    world.turn();
    let turn = world.last_turn();
    world.event("s-c1", json!({ "type": "turn.started", "turnId": turn }));
    world.emit(
        "klein:session-lost",
        &json!({ "sessionId": "s-c1", "reason": "Connection lost", "reattaching": true }),
    );
    let before = world.rows("t1");
    world.emit("klein:session-restored", &json!({ "sessionId": "s-c1", "running": true, "activeTurnId": turn, "queuedTurnIds": [], "settledTurnIds": [], "replayed": true }));
    assert_eq!(world.rows("t1"), before);
}

/// As `remote-scope.test.tsx`.
#[test]
fn another_computer_is_asked_once_when_it_comes_into_view_and_when_it_connects_never_as_it_fails() {
    let mut world = World::of(&with_server("closed"));
    let asked = |world: &World| world.service.heard_on("servers:workspace").len();
    let status = |world: &mut World, status: &str| {
        world.emit("klein:connection", &machine("s1", "workshop", status));
    };
    assert_eq!(asked(&world), 0);
    // Out of reach: looking at it tries once, and each failed attempt changes its state.
    world.app.switch_workspace("s1");
    world.turn();
    for _ in 0..5 {
        status(&mut world, "connecting");
        status(&mut world, "closed");
    }
    status(&mut world, "blocked");
    assert_eq!(asked(&world), 1);
    for now in ["connected", "reconnecting", "connected"] {
        status(&mut world, now);
    }
    assert_eq!(asked(&world), 3);
    // Coming back to it asks again.
    world.app.switch_workspace("local");
    world.turn();
    status(&mut world, "closed");
    world.app.switch_workspace("s1");
    world.turn();
    assert_eq!(asked(&world), 4);
}

/// The chat of `with_server` works in a folder of that server.
fn in_a_folder(folder: &str) -> World {
    let mut start = with_server("connected");
    start["projects"][0]["path"] = json!(folder);
    World::of(&start)
}

#[test]
fn a_file_link_of_a_chat_on_another_computer_goes_to_the_side_panel() {
    let mut world = in_a_folder("/srv/atlas");
    let app = world.app;
    app.open_file("t1", Some("/srv/atlas/src/a.ts:12"), Some(&FileLinkAction::Open));
    world.turn();
    let asked = app.remote_file.peek().unwrap();
    assert_eq!((asked.chat_id.as_str(), asked.path.as_str()), ("c1", "src/a.ts"));
    assert_eq!(app.active_panel.peek().front(), Some(Front::Tab(SurfaceKind::One(SingletonKind::Files))));
    assert!(world.service.heard_on("editor:open").is_empty());
    for (link, whole) in [("src/a.ts:12", "/srv/atlas/src/a.ts"), ("/tmp/report.md", "/tmp/report.md")] {
        app.open_file("t1", Some(link), Some(&FileLinkAction::Copy));
        world.turn();
        assert_eq!(world.window.clipboard, whole);
    }
}

#[test]
fn a_message_the_server_never_got_comes_back_to_the_composer() {
    let mut world = World::of(&with_server("connected"));
    world.app.send("t1", says("Go"), SendHow::default());
    world.turn();
    let turn = world.last_turn();
    world.event("s-c1", json!({ "type": "turn.started", "turnId": turn }));
    world.app.send("t1", says("And then"), SendHow::default());
    world.turn();
    world.emit(
        "klein:session-lost",
        &json!({ "sessionId": "s-c1", "reason": "Connection lost", "reattaching": true }),
    );
    world.emit("klein:session-restored", &json!({ "sessionId": "s-c1", "running": true, "activeTurnId": turn, "queuedTurnIds": [], "settledTurnIds": [] }));
    assert_eq!(world.tab("t1").prefill.as_ref().unwrap().text, "And then");
    assert!(world.tab("t1").queue.is_empty());
}

#[test]
fn a_message_says_it_waits_while_its_server_is_away() {
    let mut world = World::of(&with_server("connected"));
    world.emit(
        "klein:connection",
        &machine("s1", "workshop", "reconnecting"),
    );
    world.app.send("t1", says("Go"), SendHow::default());
    let item = serde_json::to_value(world.tab("t1").items.iter().last().unwrap()).unwrap();
    assert_eq!(item["waiting"], true);
}

#[test]
fn an_idle_agent_is_let_go_only_behind_another_chat() {
    let mut world = World::new();
    world.emit(
        "klein:agent-idle",
        &json!({ "sessionId": "s-c1", "messages": 2, "unseenSince": world.now() }),
    );
    assert_eq!(
        world.service.heard_on("session:release").last().unwrap()[0]["agreed"],
        false
    );
    world.app.activate("t2");
    world.go(100);
    world.emit(
        "klein:agent-idle",
        &json!({ "sessionId": "s-c1", "messages": 2, "unseenSince": world.now() + 1_000.0 }),
    );
    assert_eq!(
        world.service.heard_on("session:release").last().unwrap()[0]["agreed"],
        true
    );
    assert_eq!(world.tab("t1").status, TabStatus::Cold);
}

#[test]
fn what_is_typed_on_a_new_chat_is_saved() {
    let mut world = World::new();
    world.app.new_tab(Some("p1"));
    world.go(50);
    let draft = world.front().id.clone();
    world.app.keep_draft_text(&draft, "half a thought");
    world.go(3_000);
    let saved = world.service.heard_on("draft:save");
    assert!(
        serde_json::to_string(&saved)
            .unwrap()
            .contains("half a thought")
    );
}

/// `c1` with a reply quoted and words typed.
fn typed_in_a_chat() -> World {
    let mut start = workspace();
    start["drafts"] = json!({ "c1": { "draft": "half a thought", "stash": [],
        "context": [{ "kind": "message-reference", "id": "q", "text": "Use a queue" }] } });
    let mut world = World::of(&start);
    world.app.keep_draft_text("t1", "a whole thought");
    world.turn();
    world
}

#[test]
fn what_is_typed_in_a_chat_is_saved() {
    let mut world = typed_in_a_chat();
    world.go(3_000);
    let saved = world.service.heard_on("draft:save");
    let last = serde_json::to_string(saved.last().unwrap()).unwrap();
    assert!(
        last.contains("a whole thought") && last.contains("Use a queue"),
        "{last}"
    );
}

#[test]
fn a_closed_chat_comes_back_with_what_was_typed_in_it() {
    let mut world = typed_in_a_chat();
    world.app.close_tab("t1");
    world.go(50);
    world.app.reopen_closed(None);
    world.go(50);
    let front = world.front();
    assert_eq!(front.chat_id.as_deref(), Some("c1"));
    assert_eq!(world.app.draft_text(&front.id), "a whole thought");
    assert_eq!(world.front().draft_context.as_ref().unwrap().len(), 1);
}

#[test]
fn the_next_window_has_what_was_typed_in_a_chat() {
    let mut world = typed_in_a_chat();
    world
        .service
        .emit_payload("klein:snapshot", klein_wire::Payload::of("ask"));
    world.turn();
    let heard = world.service.heard();
    let answer = heard
        .iter()
        .find(|call| call.channel == "app:snapshot")
        .unwrap();
    let handed = answer.args.values[1].as_array().unwrap();
    assert_eq!(handed[0]["reopened"]["draft"], "a whole thought");
    assert_eq!(handed[0]["reopened"]["context"][0]["text"], "Use a queue");
}

/// Files that never went out go with the tab, out of the folder of the chat they were added to.
#[test]
fn closing_a_chat_drops_the_files_it_did_not_send() {
    let mut world = World::new();
    world
        .service
        .answer("attachments:discard", &serde_json::Value::Null);
    let file = json!({ "kind": "attachment", "id": "a",
        "attachment": { "id": "f", "name": "plan.txt", "path": "/tmp/plan.txt", "mimeType": "text/plain", "size": 3 } });
    world
        .app
        .add_draft_context("t1", serde_json::from_value(file).unwrap());
    world.app.close_tab("t1");
    world.turn();
    let dropped = world.service.heard_on("attachments:discard");
    assert_eq!(dropped.len(), 1);
    assert!(
        serde_json::to_string(&dropped[0])
            .unwrap()
            .contains("\"c1\"")
    );
}

/// "This computer" picked where it already is: the chat still has no project, and doesn't land in the last one.
#[test]
fn a_chat_without_a_project_stays_without_one_here() {
    let mut world = World::new();
    world.app.new_tab(Some(klein_model::shared::ipc::NO_PROJECT));
    world.turn();
    assert_eq!(
        world.front().project_id,
        klein_model::shared::ipc::NO_PROJECT
    );
    world.app.pick_connection("local");
    world.turn();
    assert_eq!(
        world.front().project_id,
        klein_model::shared::ipc::NO_PROJECT
    );
}

#[test]
fn a_chat_archived_goes_from_the_list_and_opening_it_brings_it_back() {
    let mut world = World::new();
    assert!(world.listed().contains(&"t2".to_owned()));
    world.service.hold("chats:list");
    world.app.archive_chat("c2", true);
    world.go(50);
    assert_eq!(
        world.service.heard_on("chats:archive")[0],
        [json!({ "id": "c2", "archived": true })]
    );
    assert!(!world.listed().contains(&"t2".to_owned()));
    world.app.activate("t2");
    world.go(50);
    assert_eq!(
        world.service.heard_on("chats:archive")[1],
        [json!({ "id": "c2", "archived": false })]
    );
}

/// The demo workspace, as `DEMO_FIXTURE=1` opens it, asks the service for nothing.
#[test]
fn the_demo_opens_on_its_own() {
    let slot = std::rc::Rc::new(std::cell::Cell::new(None));
    let to = slot.clone();
    let mut window = hayai::testing::TestApp::new(1280.0, 800.0, move || {
        to.set(Some(App::demo()));
        hayai::col()
    });
    window.advance_ms(500);
    let app = slot.get().unwrap();
    assert!(app.is_demo() && app.booted.peek());
    assert_eq!(app.active_tab_id.peek().as_deref(), Some("t1"));
    assert_eq!(app.projects.peek().len(), 2);
    assert_eq!(app.tabs_now().len(), 4);
    assert!(
        app.tabs_now()
            .iter()
            .all(|tab| tab.status == TabStatus::Live)
    );
    app.close();
}

#[test]
fn what_the_page_kept_is_there_in_the_next_window() {
    let folder = std::env::temp_dir().join(format!("klein-app-test-{}", std::process::id()));
    let file = folder.join("kept.json");
    let mut world = World::with(service(&workspace()), Keep::in_file(&file));
    world
        .app
        .show_panel(klein_model::panel_surfaces::SingletonKind::Review);
    world.go(1_000);
    drop(world);
    let world = World::with(service(&workspace()), Keep::in_file(&file));
    let front = world.app.active_panel.peek().front();
    _ = std::fs::remove_dir_all(folder);
    assert!(front.is_some());
}

/// The folders of a computer are read for the chat in front. One that comes after another chat was opened is too late.
#[test]
fn folders_of_a_server_that_come_late_are_left_out() {
    let service = service(&with_server("connected"));
    service.hold("folders:server");
    let mut world = World::with(service, Keep::in_memory());
    world.app.activate("t2");
    world.turn();
    let folders = |path: &str| json!([{ "path": path, "name": "x" }]);
    assert!(world.allow("folders:server", &folders("/srv/late")));
    world.turn();
    assert!(world.app.server_folders.peek().get("s1").is_none());
    world.app.activate("t1");
    world.turn();
    assert!(world.allow("folders:server", &folders("/srv/now")));
    world.turn();
    assert_eq!(
        world.app.server_folders.peek()["s1"][0].path,
        "/srv/now"
    );
}

/// A thread's tab can be there before the list has its chat.
#[test]
fn a_chat_named_in_a_message_opens_by_its_tab() {
    let mut world = World::new();
    world.app.chats.update(|chats| {
        *chats = std::sync::Arc::new(
            chats
                .iter()
                .filter(|chat| chat.id != "c2")
                .cloned()
                .collect(),
        );
    });
    world.app.open_chat_id("c2");
    world.turn();
    assert_eq!(world.app.active_tab_id.peek().as_deref(), Some("t2"));
}

/// Someone who reads a chat and closes the window was there until then.
#[test]
fn a_chat_was_seen_until_the_window_closed() {
    let mut world = World::new();
    world.app.window_focus(true);
    world.go(600_000);
    drop(world.app.flush());
    let kept = world
        .app
        .keep
        .get(klein_model::chat_visits::VISITS_KEY)
        .unwrap();
    let kept: serde_json::Value = serde_json::from_str(&kept).unwrap();
    assert_eq!(kept["c1"]["seen"], json!(world.now() as u64), "{kept}");
}
