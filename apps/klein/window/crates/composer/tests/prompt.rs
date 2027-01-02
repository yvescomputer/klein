//! `composer-vim.test.tsx` and its neighbours: what is typed, sent, queued and offered.

mod common;

use common::*;
use hayai::{Input, Key, KeyEvent, Mods, Role};
use serde_json::json;

const MESSAGE: &str = "Message";

#[test]
fn has_the_keyboard_and_sends_what_is_typed() {
    let mut w = open();
    assert!(w.window.get_role(Role::TextInput, MESSAGE).is_focused());
    w.types("Fix it");
    assert_eq!(w.text(), "Fix it");
    w.window.assert_accessible();
    w.keys("enter");
    w.go(100);
    assert_eq!(w.sent(), ["Fix it"]);
    assert_eq!(w.text(), "");
}

/// `app.tsx`'s `reopened`: what was typed and quoted before the last quit is in the composer again, to be saved again.
#[test]
fn has_what_the_chat_was_left_with() {
    let mut start = workspace();
    start["drafts"] = json!({ "c1": { "draft": "half a thought", "stash": [],
        "context": [{ "kind": "message-reference", "id": "q", "text": "Use a queue" }] } });
    let mut w = open_with(service(&start), WIDE);
    assert_eq!(w.text(), "half a thought");
    assert_eq!(w.app.draft_text("t1"), "half a thought");
    assert!(w.says("Use a queue"));
    w.keys("enter");
    w.go(100);
    assert!(w.sent()[0].contains("half a thought"));
    w.app.activate("t2");
    w.go(50);
    w.app.activate("t1");
    w.go(50);
    assert_eq!(w.text(), "");
}

#[test]
fn breaks_the_line_with_shift_enter() {
    let mut w = open();
    w.types("a");
    w.keys("shift+enter");
    w.types("b");
    assert_eq!(w.text(), "a\nb");
    assert!(w.sent().is_empty());
}

#[test]
fn shows_the_microphone_only_for_an_empty_draft() {
    let mut w = open();
    assert!(w.has(Role::Button, "Dictate message"));
    w.types("Go");
    assert!(w.has(Role::Button, "Send"));
    assert!(!w.has(Role::Button, "Dictate message"));
}

#[test]
fn joins_the_running_turn_with_enter_and_queues_with_alt_enter() {
    let mut w = open();
    w.service.answer("session:steer-queued", &true);
    w.busy();
    assert!(w.has(Role::Button, "Stop"));
    assert!(!w.has(Role::Button, "Queue message"));
    w.types("Check the tests too");
    assert_eq!(w.tip("Queue message"), "Queue for after this turn  Alt+Enter\nAdd to this turn  Enter");
    w.keys("enter");
    w.go(100);
    assert_eq!(w.service.heard_on("session:steer-queued").len(), 1);
    assert_eq!(w.service.heard_on("session:steer-queued")[0][0]["join"], true);
    w.types("And later this");
    w.keys("alt+enter");
    w.go(100);
    assert_eq!(w.sent().last().unwrap(), "And later this");
    assert_eq!(w.service.heard_on("session:steer-queued").len(), 1);
}

#[test]
fn holds_the_agents_own_commands_for_a_turn_of_their_own_but_not_a_path() {
    let mut w = open();
    w.service.answer("session:steer-queued", &true).answer("commands:list", &json!([]));
    w.busy();
    w.types("/compact now");
    assert_eq!(w.tip("Queue message"), "Queue for after this turn  Enter");
    w.keys("enter");
    w.go(100);
    assert_eq!(w.sent().last().unwrap(), "/compact now");
    assert!(w.service.heard_on("session:steer-queued").is_empty());
    w.types("/srv/app/log has the error");
    w.keys("enter");
    w.go(100);
    assert_eq!(w.service.heard_on("session:steer-queued").len(), 1);
}

#[test]
fn stops_the_turn_with_the_button_and_not_with_escape() {
    let mut w = open();
    w.busy();
    w.keys("escape");
    assert!(w.service.heard_on("session:interrupt").is_empty());
    w.press("Stop");
    assert_eq!(w.service.heard_on("session:interrupt").len(), 1);
}

#[test]
fn keeps_the_text_beside_the_error_when_sending_fails() {
    let mut w = open();
    w.service.fail_once("session:prompt", "No connection");
    w.types("Go");
    w.keys("enter");
    w.go(300);
    assert_eq!(w.text(), "Go");
    assert!(w.says("No connection"), "{}", w.window.tree());
}

#[test]
fn opens_the_commands_and_runs_one_without_sending() {
    let mut w = open();
    w.service.answer("commands:list", &json!([]));
    w.types("/se");
    w.go(200);
    assert!(w.window.elements().iter().any(|f| f.role == Role::ListItem && f.name.starts_with("/settings")), "{}", w.window.tree());
    // Tab writes its name out; only Enter runs it.
    w.keys("tab");
    assert_eq!(w.text(), "/settings ");
    assert!(w.sent().is_empty());
    w.window.assert_accessible();
}

#[test]
fn closes_the_commands_with_escape_and_keeps_the_text() {
    let mut w = open();
    w.service.answer("commands:list", &json!([]));
    w.types("/");
    w.go(200);
    assert!(!w.names(Role::ListItem).is_empty());
    w.keys("escape");
    w.go(300);
    assert!(w.names(Role::ListItem).is_empty());
    assert_eq!(w.text(), "/");
}

#[test]
fn leaves_the_list_with_shift_tab_without_taking_a_suggestion() {
    let mut w = open();
    w.service.answer("commands:list", &json!([]));
    w.types("/se");
    w.keys("shift+tab");
    assert_eq!(w.text(), "/se");
}

#[test]
fn writes_a_projects_command_out() {
    let mut w = open();
    w.service.answer("commands:list", &json!([{ "name": "ship", "description": "Ship it", "source": "claude", "kind": "command", "content": "Ship $ARGUMENTS now." }]));
    w.types("/ship the docs");
    w.keys("enter");
    w.go(200);
    assert_eq!(w.sent().len(), 1, "{}", w.window.tree());
    assert!(w.text().is_empty());
}

#[test]
fn mentions_a_file_with_at() {
    let mut w = open();
    w.service.answer("files:list", &json!([{ "path": "src/lib/fetch.ts", "directory": false }, { "path": "src/lib", "directory": true }]));
    w.types("See @fet");
    w.go(400);
    assert!(w.window.elements().iter().any(|f| f.role == Role::ListItem && f.name.contains("fetch.ts")), "{}", w.window.tree());
    w.keys("enter");
    w.go(200);
    assert_eq!(w.text(), "See @src/lib/fetch.ts ");
    assert!(w.sent().is_empty());
    // Backspace right behind it takes the whole chip, as one thing.
    w.keys("backspace");
    assert_eq!(w.text(), "See @src/lib/fetch.ts");
}

#[test]
fn walks_the_prompts_sent_before() {
    let mut w = open();
    for text in ["one", "two"] {
        w.types(text);
        w.keys("enter");
        w.go(100);
        let turn = w.last_turn();
        w.events("s-c1", [json!({ "type": "turn.started", "turnId": turn }), ended(&turn)]);
    }
    w.keys("up");
    assert_eq!(w.text(), "two");
    w.keys("up");
    assert_eq!(w.text(), "one");
    w.keys("down down");
    assert_eq!(w.text(), "");
}

#[test]
fn sets_a_draft_aside_and_brings_it_back_with_its_selection() {
    let mut w = open();
    w.types("one two");
    w.keys("shift+left shift+left");
    w.keys("ctrl+s");
    assert_eq!(w.text(), "");
    assert!(w.has(Role::Button, "Stashed messages, 1"), "{:?}", w.names(Role::Button));
    w.keys("ctrl+s");
    w.go(200);
    assert_eq!(w.text(), "one two");
    w.types("X");
    assert_eq!(w.text(), "one tX");
    assert!(w.sent().is_empty());
}

#[test]
fn picks_among_several_stashed_drafts() {
    let mut w = open();
    for text in ["first", "second", "third"] {
        w.types(text);
        w.keys("ctrl+s");
    }
    assert!(w.has(Role::Button, "Stashed messages, 3"));
    w.keys("ctrl+s");
    w.go(300);
    assert!(w.says("Restore stashed message third"), "{}", w.window.tree());
    w.window.assert_accessible();
    w.keys("down enter");
    w.go(300);
    assert_eq!(w.text(), "second");
    assert!(w.has(Role::Button, "Stashed messages, 2"));
}

#[test]
fn says_how_to_stash_in_an_empty_drawer() {
    let mut w = open();
    w.keys("ctrl+s");
    w.go(300);
    assert!(w.says("Ctrl+S"), "{}", w.window.tree());
    w.types("n");
    w.go(300);
    assert!(!w.says("Ctrl+S"));
    assert_eq!(w.text(), "n");
}

fn queue_two(w: &mut World) {
    w.busy();
    for text in ["Second", "Third"] {
        w.types(text);
        w.keys("alt+enter");
        w.go(100);
    }
    w.press("Queued");
}

#[test]
fn keeps_queued_messages_under_one_word() {
    let mut w = open();
    w.busy();
    w.types("Second");
    w.keys("alt+enter");
    w.go(300);
    let head = w.button("Queued");
    assert_eq!(w.window.semantics(head).expanded, Some(false));
    assert!(!w.says("Second"));
    w.press("Queued");
    assert!(w.says("Second"));
    w.window.assert_accessible();
}

#[test]
fn edits_a_queued_message_in_its_row() {
    let mut w = open();
    w.service.answer("session:hold-queued", &true).answer("session:replace-queued", &true);
    queue_two(&mut w);
    let field = w.window.get_role(Role::TextInput, MESSAGE);
    w.window.click(field);
    w.types("draft");
    w.press("Edit queued message");
    assert_eq!(w.service.heard_on("session:hold-queued")[0][0]["held"], true);
    w.types(", then ship");
    w.keys("enter");
    w.go(300);
    let sent = w.service.heard_on("session:replace-queued");
    assert_eq!(sent.len(), 1, "{}", w.window.tree());
    assert_eq!(sent[0][0]["input"]["text"], "Second, then ship");
    assert_eq!(w.text(), "draft");
    assert!(w.window.get_role(Role::TextInput, MESSAGE).is_focused());
}

#[test]
fn lets_go_of_a_queued_message_with_escape() {
    let mut w = open();
    w.service.answer("session:hold-queued", &true);
    queue_two(&mut w);
    w.press("Edit queued message");
    w.types(" else");
    w.keys("escape");
    w.go(300);
    assert_eq!(w.service.heard_on("session:hold-queued").last().unwrap()[0]["held"], false);
    assert!(w.service.heard_on("session:replace-queued").is_empty());
    assert!(w.service.heard_on("session:interrupt").is_empty());
    assert!(w.says("Second"));
}

#[test]
fn keeps_the_words_when_saving_them_fails() {
    let mut w = open();
    w.service.answer("session:hold-queued", &true).fail_once("session:replace-queued", "The server is out of reach.");
    queue_two(&mut w);
    w.press("Edit queued message");
    w.types("!");
    w.keys("enter");
    w.go(300);
    assert!(w.says("Couldn't save: The server is out of reach."), "{}", w.window.tree());
}

#[test]
fn takes_a_queued_message_off() {
    let mut w = open();
    queue_two(&mut w);
    w.press("Remove from queue");
    assert_eq!(w.service.heard_on("session:cancel-queued").len(), 1);
}

#[test]
fn attaches_what_is_dropped_anywhere_on_the_page() {
    let mut w = open();
    w.service.answer("attachments:import", &json!([{ "id": "a", "name": "notes.txt", "path": "/k/notes.txt", "kind": "file", "previewUrl": "", "size": 12, "mimeType": "text/plain" }]));
    w.window.input(Input::Pointer(Some((500.0, 200.0))));
    w.window.input(Input::DragOver(Some(hayai::Dragged { files: true, text: false })));
    w.go(200);
    assert!(w.says("Drop to attach"), "{}", w.window.tree());
    let dir = std::env::temp_dir().join(format!("klein-composer-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("notes.txt");
    std::fs::write(&file, "hi").unwrap();
    w.window.input(Input::Drop(vec![file]));
    w.go(400);
    assert!(w.says("notes.txt"), "{:?} {}", w.service.heard(), w.window.tree());
    assert!(w.has(Role::Button, "Send"));
    w.window.assert_accessible();
}

#[test]
fn ignores_the_keys_of_an_input_method() {
    let mut w = open();
    w.window.input(Input::Ime(hayai::Ime::Preedit { text: "に".into(), cursor: None }));
    w.go(40);
    w.keys("enter");
    assert!(w.sent().is_empty());
}

#[test]
fn undoes_what_was_typed() {
    let mut w = open();
    w.types("one");
    w.keys("ctrl+a delete ctrl+z");
    assert_eq!(w.text(), "one");
}

#[test]
fn fits_a_narrow_window() {
    for size in [(720.0, 520.0), (360.0, 420.0)] {
        let mut w = open_with(service(&workspace()), size);
        w.busy();
        w.types("Something long enough to need more than one line in a window as small as this one is, and then some more");
        w.go(200);
        w.window.assert_accessible();
        for name in ["Stop", "Queue message", "Attach files"] {
            let r = w.window.on_screen(w.button(name));
            assert!(r.x >= 0.0 && r.x + r.w <= size.0 && r.y >= 0.0 && r.y + r.h <= size.1, "{name} {r:?} in {size:?}");
        }
    }
}

#[test]
fn keeps_the_held_key_from_sending_twice() {
    let mut w = open();
    w.types("Go");
    for repeat in [false, true, true] {
        w.window.input(Input::Key(KeyEvent { key: Key::Enter, text: None, mods: Mods::default(), down: true, repeat }));
    }
    w.go(100);
    assert_eq!(w.sent(), ["Go"]);
}

#[test]
fn without_an_agent_it_says_what_to_install_and_looks_again() {
    let service = service(&workspace());
    service.answer("providers:detect", &json!([{ "provider": "claude", "installed": false, "models": [] }]));
    let mut w = open_with(service, WIDE);
    w.keys("ctrl+t");
    w.app.menu_command(klein_wire::MenuCommand::NewTab);
    w.go(600);
    assert!(w.says("Set up an agent to chat."), "{}", w.window.tree());
    w.service.hold("providers:detect");
    w.press("Check again");
    w.go(60);
    assert!(w.has(Role::Button, "Checking\u{2026}") && w.window.semantics(w.button("Checking\u{2026}")).disabled);
    w.window.assert_accessible();
    w.service.release("providers:detect", Ok(klein_wire::Payload::of(&json!([{ "provider": "claude", "installed": false, "models": [] }]))));
    w.go(600);
    assert!(w.has(Role::Button, "Check again"));
}

/// As the page's test of the same: the other computer lists its files, and nothing else of its folder is read.
#[test]
fn finds_files_to_mention_in_a_chat_on_another_computer_without_reading_commands_there() {
    let mut start = workspace();
    start["connections"] = json!([machine("local", "studio", "connected"), machine("box", "Workshop", "connected")]);
    start["chats"][0]["connectionId"] = json!("box");
    start["layout"]["tabs"][0]["connectionId"] = json!("box");
    let mut w = open_with(service(&start), WIDE);
    w.service.answer("files:list", &json!([{ "path": "docs/plan.md", "directory": false }]));
    w.types("@pl");
    w.go(400);
    let asked = w.service.heard_on("files:list");
    assert_eq!(asked.last().unwrap()[0], json!({ "target": { "projectId": "p1", "chatId": "c1" }, "query": "pl" }));
    w.keys("enter");
    w.go(200);
    assert_eq!(w.text(), "@docs/plan.md ");
    w.types("/");
    w.go(400);
    assert!(w.service.heard_on("commands:list").is_empty());
}

#[test]
fn a_repeated_file_search_ignores_the_previous_request_for_the_same_words() {
    let mut start = workspace();
    start["connections"] = json!([machine("local", "studio", "connected"), machine("box", "Workshop", "connected")]);
    start["chats"][0]["connectionId"] = json!("box");
    start["layout"]["tabs"][0]["connectionId"] = json!("box");
    let mut w = open_with(service(&start), (640.0, 460.0));
    w.service.hold("files:list");
    w.types("@pl");
    w.go(250);
    w.types("a");
    w.keys("backspace");
    w.go(250);
    assert_eq!(w.service.heard_on("files:list").len(), 2);
    assert!(w.allow("files:list", &json!([{ "path": "old/plan.md", "directory": false }])));
    w.go(150);
    assert!(w.says("Searching"));
    assert!(!w.says("plan.md"));
    assert!(w.allow("files:list", &json!([{ "path": "docs/plan.md", "directory": false }])));
    w.go(150);
    w.keys("enter");
    assert_eq!(w.text(), "@docs/plan.md ");
}
