//! Settings → Accounts: what is signed in, in which order, and keys of the user's own.

mod common;
use common::*;
use hayai::*;
use klein_wire::{FakeBridge, Payload};
use serde_json::{Value, json};

fn account(provider: &str, id: &str, name: &str, more: Value) -> Value {
    with(json!({ "id": id, "provider": provider, "name": name, "enabled": true }), more)
}
fn claude() -> Vec<Value> {
    vec![
        account("claude", "default", "ada@example.com", json!({ "email": "ada@example.com", "signedIn": true })),
        account("claude", "a2", "Work", json!({ "label": "Work", "email": "ada@work.example", "signedIn": true, "loginCommand": "x" })),
        account("claude", "a3", "lab@example.org", json!({ "email": "lab@example.org", "signedIn": false, "loginCommand": "x" })),
    ]
}
fn signed(accounts: Vec<Value>) -> FakeBridge {
    let s = service(&[local()], json!({}));
    s.answer_with("accounts:list", move |args| Ok(Payload::of(&match &args.values[0] {
        p if p == "claude" || p["provider"] == "claude" => accounts.clone(),
        p if p == "codex" || p["provider"] == "codex" => vec![account("codex", "default", "Signed out", json!({ "signedIn": false }))],
        _ => vec![],
    })));
    for quiet in ["accounts:prefer", "accounts:change", "accounts:remove", "accounts:add", "accounts:stop", "accounts:set-switching"] {
        s.answer(quiet, &Value::Null);
    }
    s
}
fn page() -> World {
    World::page(signed(claude()), "accounts")
}

#[test]
fn each_account_says_where_it_stands() {
    let w = page();
    let rows = w.names(Role::ListItem).join(" | ");
    w.must_say("In use");
    w.must_say("Next");
    assert!(rows.contains("ada@work.example"), "{rows}");
    assert!(w.has(Role::Button, "Sign in to lab@example.org") && w.has(Role::Button, "Sign in to Signed out"));
    assert!(w.window.semantics(w.el(Role::Button, "Add account for ChatGPT")).disabled, "its first one comes first");
    w.must_say("Not set up here: ");
    w.window.assert_accessible();
}

#[test]
fn an_account_is_chosen_turned_off_and_removed() {
    let mut w = page();
    w.press("More for Work");
    assert_eq!(w.names(Role::MenuItem), ["Use this account", "Edit label", "Sign in again", "Turn off", "Remove"]);
    w.pick(Role::MenuItem, "Use this account");
    assert_eq!(w.asked("accounts:prefer")[0], json!({ "provider": "claude", "id": "a2" }));
    w.press("More for Work");
    w.pick(Role::MenuItem, "Turn off");
    assert_eq!(w.asked("accounts:change")[0], json!({ "provider": "claude", "id": "a2", "change": { "enabled": false } }));
    w.press("More for Work");
    w.pick(Role::MenuItem, "Remove");
    w.must_say("Klein stops using this account. Your chats stay.");
    w.window.key(Key::Escape);
    w.go(300);
    assert!(w.service.heard_on("accounts:remove").is_empty());
    w.press("More for Work");
    w.pick(Role::MenuItem, "Remove");
    w.press("Remove");
    assert_eq!(w.asked("accounts:remove")[0], json!({ "provider": "claude", "id": "a2" }));
    // The user's own stays.
    w.press("More for ada@example.com");
    assert!(!w.names(Role::MenuItem).contains(&"Remove".to_owned()), "{:?}", w.names(Role::MenuItem));
}

#[test]
fn a_label_is_written_in_place() {
    let mut w = page();
    w.press("More for ada@example.com");
    w.pick(Role::MenuItem, "Add label");
    assert!(w.has_keyboard(Role::TextInput, "Label for ada@example.com"), "{:?}", w.keyboard());
    assert!(!w.has(Role::Button, "Work"), "that one is taken");
    w.window.type_text("Home");
    w.window.key(Key::Enter);
    w.go(300);
    assert_eq!(w.asked("accounts:change")[0], json!({ "provider": "claude", "id": "default", "change": { "label": "Home" } }));
    let before = w.service.heard_on("accounts:change").len();
    w.press("More for ada@example.com");
    w.pick(Role::MenuItem, "Add label");
    w.window.type_text("nothing");
    w.window.key(Key::Escape);
    w.go(300);
    assert_eq!(w.service.heard_on("accounts:change").len(), before);
    // Leaving it keeps it, and a word beside it is one press.
    w.press("More for lab@example.org");
    w.pick(Role::MenuItem, "Add label");
    w.press("Personal");
    assert_eq!(w.asked("accounts:change")[0]["change"], json!({ "label": "Personal" }));
    assert_eq!(w.service.heard_on("accounts:change").len(), before + 1);
}

#[test]
fn a_new_account_signs_in_in_the_browser() {
    let s = signed(claude());
    s.hold("accounts:sign-in");
    let mut w = World::page(s, "accounts");
    w.press("Add account for Claude");
    assert_eq!(w.asked("accounts:sign-in")[0], json!({ "provider": "claude" }));
    w.emit("klein:accounts", &json!({ "signIn": { "provider": "claude", "status": "browser", "url": "https://example.com/sign-in" } }));
    w.must_say("Sign in to the account in your browser.");
    assert!(w.has(Role::Link, "Open page"));
    assert!(w.window.semantics(w.el(Role::Button, "Sign in to lab@example.org")).disabled, "one at a time");
    w.press("Cancel");
    assert_eq!(w.service.heard_on("accounts:stop").len(), 1);
    w.emit("klein:accounts", &json!({ "changed": true }));
    w.allow("accounts:sign-in", &account("claude", "a3", "lab@example.org", json!({})));
    // It gets its label at once.
    assert!(w.has_keyboard(Role::TextInput, "Label for lab@example.org"), "{:?}", w.keyboard());
}

#[test]
fn a_sign_in_that_fails_says_why() {
    let s = signed(claude());
    s.hold("accounts:sign-in");
    let mut w = World::page(s, "accounts");
    w.press("Sign in to lab@example.org");
    assert_eq!(w.asked("accounts:sign-in")[0], json!({ "provider": "claude", "id": "a3" }));
    w.refuse("accounts:sign-in", "The browser was closed.");
    assert!(w.has(Role::Alert, "The browser was closed."), "{:?}", w.names(Role::Alert));
}

#[test]
fn switching_is_the_same_for_all() {
    let mut w = page();
    w.must_say("When one is used up, Klein goes on with the next and says so in the chat.");
    w.pick(Role::Radio, "Manual");
    assert_eq!(w.service.heard_on("accounts:set-switching").len(), 1);
    w.must_say("When one is used up, the chat stops");
}

#[test]
fn a_key_is_kept_by_main_and_never_shown_again() {
    let mut w = page();
    w.press("Use an API key or another profile");
    w.write("Label", "Lab");
    w.press("Add");
    assert!(w.has_keyboard(Role::TextInput, "API key"), "{:?}", w.keyboard());
    w.window.type_text("k");
    w.service.fail_once("accounts:add", "That key was refused.");
    w.window.key(Key::Enter);
    w.go(200);
    w.must_say("That key was refused.");
    w.window.assert_accessible();
    w.press("Add");
    assert_eq!(w.asked("accounts:add")[0], json!({ "provider": "claude", "name": "Lab", "env": { "ANTHROPIC_API_KEY": "k" } }));
    w.must_say("Added.");
    assert_eq!((w.value("Label"), w.value("API key")), (String::new(), String::new()));

    // An environment of one's own, which has to be JSON.
    // Its words tick it too.
    let words = w.window.get("Set environment variables instead");
    w.window.click(words);
    w.go(300);
    assert!(!w.has(Role::TextInput, "API key"));
    w.write("Label", "Own");
    w.write("Environment variables, as JSON", "SECRET");
    w.press("Add");
    w.must_say("Enter the variables as JSON.");
    assert!(!w.names(Role::Alert).join(" ").contains("SECRET"));
    // Another agent starts afresh.
    w.pick(Role::ComboBox, "Agent");
    w.pick(Role::ListItem, "OpenCode");
    assert!(w.has(Role::TextInput, "Model provider") && w.has(Role::TextInput, "API key"));
    w.pick(Role::ComboBox, "Agent");
    w.pick(Role::ListItem, "Pi");
    assert!(w.has(Role::TextInput, "Environment variables, as JSON") && !w.has(Role::Checkbox, "Set environment variables instead"));
}

#[test]
fn it_all_fits_a_narrow_window() {
    let mut w = World::new(signed(claude()), (720.0, 520.0), |app| klein_machines::page(app, "accounts"));
    w.press("More for Work");
    w.pick(Role::MenuItem, "Edit label");
    w.window.assert_accessible();
    for f in w.window.elements() {
        assert!(f.bounds.x + f.bounds.w <= 721.0, "{f:?}");
    }
}
