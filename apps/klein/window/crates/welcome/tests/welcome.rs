//! What the welcome does, by its keys, its buttons and what the service says.

mod common;

use common::{Welcome, agents, codex, service, workspace};
use hayai::*;
use serde_json::{Value, json};

fn start() -> Welcome {
    Welcome::new(true, 1080.0, 850.0, 1.0)
}

fn saved(w: &Welcome, key: &str) -> Vec<Value> {
    let all = w.service.heard_on("settings:patch");
    all.iter().filter_map(|args| args[0].get(key).cloned()).collect()
}

#[test]
fn enter_begins_and_the_steps_say_where_they_are() {
    let mut w = start();
    assert_eq!(w.focused(), "Klein");
    assert!(w.has("Begin"));
    w.window.assert_accessible();
    w.reach("welcome");
    assert_eq!(w.focused(), "Welcome, step 1 of 2");
    assert!(!w.has("Begin"));
    w.window.assert_accessible();
    w.push("Get started");
    assert_eq!(w.focused(), "Account, step 2 of 2");
    w.key(Key::Left);
    w.go(500);
    assert_eq!(w.focused(), "Welcome, step 1 of 2");
}

#[test]
fn sharing_is_turned_off_by_key_and_by_mouse() {
    let mut w = start();
    w.reach("welcome");
    let name = "Share usage data and check feature flags";
    w.tab_to(name);
    w.key(Key::Space);
    assert_eq!(saved(&w, "telemetryEnabled"), [json!(false)]);
    let tick = w.window.get_role(Role::Checkbox, name);
    w.window.click(tick);
    w.go(100);
    assert_eq!(saved(&w, "telemetryEnabled"), [json!(false), json!(true)]);
    let words = w.window.elements().into_iter().find(|f| f.text.as_deref() == Some(name)).unwrap().el;
    w.window.click(words);
    w.go(100);
    assert_eq!(saved(&w, "telemetryEnabled").len(), 3);
    assert_eq!(w.focused(), name);
}

fn gone(w: &Welcome) -> bool {
    !w.has("Welcome to Klein")
}

fn setup(action: &str, status: &str, more: Value) -> Value {
    let mut all = json!({ "provider": "codex", "action": action, "status": status, "output": "", "command": "codex login" });
    more.as_object().into_iter().flatten().for_each(|(key, value)| all[key] = value.clone());
    all
}

#[test]
fn every_state_can_be_read_aloud_at_any_size() {
    for state in [
        "welcome", "accounts", "install", "installing", "sign-in", "waiting", "ready", "second-signing-in", "second-label",
        "second-account", "extras", "extras-project", "welcome-ready",
    ] {
        let mut w = start();
        w.reach(state);
        w.window.assert_accessible();
        for (wide, high) in [(720.0, 520.0), (400.0, 700.0)] {
            w.window.resize(wide, high, 1.0);
            w.go(900);
            w.window.assert_accessible();
            let inside = w.window.elements().into_iter().filter(|f| f.text.is_some() && f.bounds.w > 0.0);
            for found in inside {
                let on = w.window.on_screen(found.el);
                assert!(on.x >= -0.5 && on.x + on.w <= wide + 0.5, "{state} at {wide}: {:?} at {on:?}", found.name);
            }
        }
    }
}

#[test]
fn skipping_ends_it_after_it_has_faded() {
    let mut w = start();
    w.reach("welcome");
    assert_eq!(w.app.modals.peek(), 1);
    w.window.click(w.window.get("Skip setup"));
    w.go(100);
    assert!(!gone(&w));
    assert!(saved(&w, "onboarded").is_empty());
    w.go(200);
    assert!(gone(&w));
    assert_eq!(saved(&w, "onboarded"), [json!(true)]);
    assert_eq!(w.app.modals.peek(), 0);
}

#[test]
fn escape_leaves_the_opening_and_then_the_welcome() {
    let mut w = start();
    w.key(Key::Escape);
    w.go(500);
    assert_eq!(w.focused(), "Welcome, step 1 of 2");
    w.key(Key::Escape);
    w.go(300);
    assert!(gone(&w));
}

#[test]
fn enter_with_a_modifier_or_on_a_control_goes_nowhere() {
    let mut w = start();
    w.reach("welcome");
    w.window.key_with(Key::Enter, Mods { shift: true, ..Mods::default() });
    w.go(300);
    assert_eq!(w.focused(), "Welcome, step 1 of 2");
    w.key(Key::Enter);
    w.go(500);
    assert_eq!(w.focused(), "Account, step 2 of 2");
}

#[test]
fn the_keyboard_follows_what_there_is_to_do() {
    let mut w = start();
    w.reach("sign-in");
    assert_eq!(w.focused(), "Sign in");
    let heard = w.service.heard_on("agent-setup:start");
    assert_eq!(heard.len(), 1);
    assert_eq!(heard[0][0]["command"], "curl -fsSL https://chatgpt.com/codex/install.sh | sh");
    w.key(Key::Space);
    w.setup(setup("signIn", "running", json!({ "url": "https://auth.openai.com/authorize" })));
    w.go(300);
    assert_eq!(w.focused(), "Stop");
    w.key(Key::Space);
    assert_eq!(w.service.heard_on("agent-setup:stop").len(), 1);
    w.setup(setup("signIn", "stopped", Value::Null));
    w.go(300);
    assert!(w.has("Stopped."));
    assert_eq!(w.focused(), "Sign in");
    w.service.answer("providers:detect", &agents(codex(true)));
    w.key(Key::Space);
    w.setup(setup("signIn", "running", Value::Null));
    w.setup(setup("signIn", "done", Value::Null));
    w.go(900);
    assert_eq!(w.focused(), "Chat with ChatGPT");
    w.key(Key::Space);
    w.go(400);
    assert!(gone(&w));
}

#[test]
fn what_went_wrong_is_said_and_can_be_tried_again() {
    let mut w = start();
    w.reach("install");
    w.service.fail_once("agent-setup:start", "Another step is running.");
    w.push("Install Codex");
    assert!(w.has("Another step is running."));
    w.push("Try again");
    w.setup(setup("install", "failed", json!({ "error": "The installer ended with 1.", "output": "\u{1b}[31mno room\u{1b}[0m" })));
    assert!(w.has("The installer ended with 1."));
    w.push("Show output");
    assert!(w.has("no room"));
    w.window.assert_accessible();
}

#[test]
fn checking_again_looks_for_agents() {
    let mut w = start();
    w.reach("accounts");
    let before = w.service.heard_on("providers:detect").len();
    w.service.answer("providers:detect", &agents(codex(true)));
    w.push("Check again");
    assert!(w.service.heard_on("providers:detect").len() > before);
    assert!(w.has("You’re ready to chat."));
    assert!(w.has("Signed in to ChatGPT."));
}

#[test]
fn only_one_step_is_open() {
    let mut w = start();
    w.reach("install");
    w.push("Set up Claude");
    assert!(w.has("Install Claude Code"));
    assert!(!w.has("Install Codex"));
    w.push("Hide Claude setup");
    assert!(!w.has("Install Claude Code"));
    assert_eq!(w.focused(), "Set up Claude");
}

#[test]
fn with_two_agents_one_is_chosen_to_start_with() {
    let service = service(&workspace(true));
    let mut all = agents(codex(true));
    all[1] = json!({ "provider": "claude", "installed": true, "version": "2.1.0", "authenticated": true });
    service.answer("providers:detect", &all);
    let mut w = Welcome::with(service, true, 1080.0, 850.0, 1.0);
    w.key(Key::Enter);
    w.go(900);
    assert!(w.has("Chat with ChatGPT") || w.has("Chat with Claude"));
    w.push("Accounts");
    let first = w.window.get_role(Role::Radio, "Start with ChatGPT");
    let second = w.window.get_role(Role::Radio, "Start with Claude");
    let (on, other) = if w.window.semantics(first).checked == Some(true) { ("ChatGPT", "Claude") } else { ("Claude", "ChatGPT") };
    assert_ne!(w.window.semantics(first).checked, w.window.semantics(second).checked);
    w.tab_to(&format!("Start with {on}"));
    w.key(Key::Down);
    w.go(300);
    assert_eq!(w.focused(), format!("Start with {other}"));
    assert!(w.has(&format!("Chat with {other}")));
    w.window.assert_accessible();
}

#[test]
fn a_label_is_kept_by_enter_and_dropped_by_escape() {
    for (key, kept) in [(Key::Enter, 1), (Key::Escape, 0)] {
        let mut w = start();
        w.reach("second-label");
        assert_eq!(w.focused(), "Label for sam@studio.example");
        w.window.type_text("Studio");
        w.key(key);
        w.go(400);
        let heard = w.service.heard_on("accounts:change");
        let labels: Vec<_> = heard.iter().filter(|args| args[0]["change"].get("label").is_some()).collect();
        assert_eq!(labels.len(), kept, "{heard:?}");
        assert!(!w.has("Label for sam@studio.example"));
        // Escape was the field's, not the welcome's.
        assert!(!gone(&w));
    }
}

#[test]
fn an_account_is_taken_out_only_after_a_question() {
    let mut w = start();
    w.reach("second-account");
    w.window.click(w.window.get_role(Role::Button, "More for Work"));
    w.go(300);
    let remove = w.window.elements().into_iter().filter(|f| f.role == Role::MenuItem).map(|f| f.name).collect::<Vec<_>>();
    let last = remove.last().cloned().unwrap_or_default();
    assert!(last.contains("Remove"), "{remove:?}");
    w.window.click(w.window.get_role(Role::MenuItem, &last));
    w.go(400);
    assert!(w.service.heard_on("accounts:remove").is_empty());
    w.window.click(w.window.get_role(Role::Button, "Remove"));
    w.go(400);
    assert_eq!(w.service.heard_on("accounts:remove").len(), 1);
}

#[test]
fn a_folder_that_cannot_be_opened_is_said() {
    let mut w = start();
    w.reach("extras");
    w.service.fail_once("projects:add", "no");
    w.push("Choose folder…");
    assert!(w.has("Couldn’t open that folder. Try again."));
    w.service.fail_once("cli:install", "Couldn’t write to ~/.profile");
    w.push("Add to PATH");
    assert!(w.has("Couldn’t write to ~/.profile"));
    w.service.answer("cli:install", &json!({ "message": "Installed", "path": "/home/you/.local/bin/klein" }));
    w.push("Retry");
    assert!(w.has("Done"));
    w.push("Import…");
    assert!(w.app.importing.peek().is_some());
}

#[test]
fn what_cannot_be_saved_is_said() {
    let mut w = start();
    w.reach("welcome");
    w.service.fail_once("settings:patch", "disk full");
    w.tab_to("Share usage data and check feature flags");
    w.key(Key::Space);
    w.go(500);
    assert!(w.has("Couldn’t save your preferences. Check Settings after setup."));
    w.window.assert_accessible();
}

#[test]
fn shown_again_from_a_chat_it_goes_back_to_it() {
    let service = service(&workspace(true));
    service.answer("providers:detect", &agents(codex(true)));
    let mut w = Welcome::with(service, true, 1080.0, 850.0, 1.0);
    w.key(Key::Escape);
    w.go(500);
    w.key(Key::Escape);
    w.go(500);
    assert!(gone(&w));
    w.app.show_welcome(klein_app::Onboarding::Account);
    w.go(600);
    assert_eq!(w.focused(), "Account, step 2 of 2");
    assert!(!w.has("Begin"));
}
