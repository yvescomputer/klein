//! Settings → Tools and MCP: commands, MCP servers of the user's own, Klein's MCP endpoint and published sites.

mod common;
use common::*;
use hayai::*;
use klein_wire::{FakeBridge, Payload};
use serde_json::{Value, json};

fn mcp(all: Value, more: Value) -> FakeBridge {
    let mut settings: Value = serde_json::from_str(include_str!("../../model/src/data/default-settings.json")).unwrap();
    settings["onboarded"] = json!(true);
    settings["mcpServers"] = all;
    service(&[local()], with(json!({ "settings": settings, "defaultEditor": "code" }), more))
}
fn files() -> Value {
    json!({ "enabled": true, "name": "files", "command": "npx", "args": ["-y", "@example/server-files"], "env": { "LEVEL": "info" } })
}
fn tracker() -> Value {
    json!({ "enabled": true, "name": "tracker", "url": "https://tracker.example.com/mcp" })
}
/// What is kept after a moment.
fn kept(w: &mut World) -> Vec<Value> {
    w.go(1500);
    serde_json::to_value(w.app.settings.with(|s| s.mcp_servers.clone())).unwrap().as_array().unwrap().clone()
}

#[test]
fn commands_are_written_and_kept() {
    let mut w = World::page(mcp(json!([]), json!({})), "tools");
    w.must_say("No terminal found. Enter a command.");
    assert!(!w.says("Leave blank to auto-detect."), "the editor was found");
    assert!(!w.says("Klein MCP"), "there is no other server");
    w.write("Terminal", "foot -e");
    w.go(1500);
    assert_eq!(w.app.settings.with(|s| s.terminal_command.clone()), "foot -e");
    assert_eq!(w.asked("settings:patch")[0]["terminalCommand"], "foot -e");
    w.window.assert_accessible();
}

#[test]
fn a_server_is_added_and_only_kept_once_it_can_start() {
    let mut w = World::page(mcp(json!([]), json!({})), "tools");
    w.press("Add MCP server");
    assert!(w.has_keyboard(Role::TextInput, "Server name"), "{:?}", w.keyboard());
    // The keyboard left the button that is part of the list, which is when problems show, as in Electron.
    w.must_say("Give this server a name.");
    w.window.type_text("my files");
    w.go(40);
    assert_eq!(w.value("Server name"), "my-files");
    // Moving within it is not leaving it.
    w.write("Command", "");
    assert!(w.names(Role::Group).contains(&"my-files".to_owned()), "{:?}", w.names(Role::Group));
    assert!(kept(&mut w).is_empty());
    w.pick(Role::TextInput, "Terminal");
    let field = w.el(Role::TextInput, "Command");
    assert!(w.window.semantics(field).invalid, "left without a command");
    w.window.assert_accessible();
    w.write("Command", "npx -y 'a b'");
    w.write("Environment", "LEVEL=info\nnothing");
    assert_eq!(kept(&mut w), [json!({ "enabled": true, "name": "my-files", "command": "npx", "args": ["-y", "a b"], "env": { "LEVEL": "info" } })]);
    w.pick(Role::Switch, "Enable my-files");
    assert_eq!(kept(&mut w)[0]["enabled"], false);
}

#[test]
fn a_server_changes_its_kind_and_back() {
    let mut w = World::page(mcp(json!([files()]), json!({})), "tools");
    w.pick(Role::Radio, "URL");
    w.write("Server URL", "https://example.com/mcp");
    assert_eq!(kept(&mut w)[0]["url"], "https://example.com/mcp");
    assert_eq!(kept(&mut w)[0].get("command"), None);
    w.pick(Role::Radio, "Command");
    assert_eq!(w.value("Command"), "npx -y @example/server-files");
    assert_eq!(kept(&mut w)[0]["command"], "npx");
}

#[test]
fn a_removed_server_leaves_the_keyboard_to_the_next() {
    let mut w = World::page(mcp(json!([files(), tracker()]), json!({})), "tools");
    w.press("Remove server");
    assert_eq!(kept(&mut w), [tracker()]);
    assert!(w.has_keyboard(Role::TextInput, "Server name"), "{:?}", w.keyboard());
    assert_eq!(w.value("Server name"), "tracker");
    w.press("Remove server");
    assert!(kept(&mut w).is_empty());
    assert!(w.has_keyboard(Role::Button, "Add MCP server"), "{:?}", w.keyboard());
}

#[test]
fn what_agents_ran_into_is_noted_until_it_changes() {
    let s = mcp(json!([tracker()]), json!({}));
    s.answer("mcp:standing", &json!([{ "server": "tracker", "provider": "claude", "message": "needs you to sign in", "at": NOW }]));
    let mut w = World::page(s, "tools");
    w.must_say("Claude Code: needs you to sign in");
    w.write("Server URL", "/v2");
    assert!(!w.says("needs you to sign in"));
}

fn hosted(keys: Value) -> Value {
    json!({ "status": { "enabled": true, "url": "https://100.64.10.8:12199/mcp", "keys": keys } })
}
fn with_host(keys: Value) -> FakeBridge {
    let s = service(&[local(), server("s1", "workshop", "connected"), server("s2", "garage", "closed")], json!({}));
    s.answer("servers:mcp", &hosted(keys));
    s
}
fn key() -> Value {
    json!({ "id": "k1", "name": "Laptop", "prefix": "klein_mcp_9f", "maxMode": "accept-edits", "createdAt": ago(3000.0) })
}

#[test]
fn a_key_is_made_shown_once_and_revoked() {
    let mut w = World::page(with_host(json!([])), "tools");
    w.must_say("No keys yet.");
    w.window.assert_accessible();
    assert!(w.window.semantics(w.el(Role::Button, "Create")).disabled);
    w.write("New key, e.g. Claude on my laptop", " Laptop ");
    w.service.answer("servers:mcp", &with(hosted(json!([key()])), json!({ "created": { "key": key(), "secret": "klein_mcp_secret" } })));
    w.press("Create");
    assert_eq!(w.asked("servers:mcp")[0], json!({ "connectionId": "s1", "action": { "kind": "create-key", "name": "Laptop", "maxMode": "accept-edits" } }));
    w.must_say("Copy this key now. It won't be shown again.");
    w.must_say("claude mcp add --transport http klein https://100.64.10.8:12199/mcp");
    w.press("Copy key");
    assert_eq!(w.window.clipboard, "klein_mcp_secret");
    w.pick(Role::Radio, "JSON (Cursor, .mcp.json…)");
    w.press("Copy JSON (Cursor, .mcp.json…) config");
    assert!(w.window.clipboard.contains("\"Bearer klein_mcp_secret\""), "{}", w.window.clipboard);
    w.window.assert_accessible();
    w.press("Done");
    assert!(!w.says("klein_mcp_secret"));

    // Once isn't meant until it is pressed again in time.
    let before = w.service.heard_on("servers:mcp").len();
    w.press("Revoke");
    w.go(3200);
    assert!(w.has(Role::Button, "Revoke"));
    w.press("Revoke");
    assert!(w.has_keyboard(Role::Button, "Revoke now"), "{:?}", w.keyboard());
    assert_eq!(w.service.heard_on("servers:mcp").len(), before);
    w.service.answer("servers:mcp", &hosted(json!([])));
    w.press("Revoke now");
    assert_eq!(w.asked("servers:mcp")[0]["action"], json!({ "kind": "revoke-key", "keyId": "k1" }));
    w.must_say("No keys yet.");
}

#[test]
fn the_endpoint_is_set_and_another_server_asked() {
    let s = with_host(json!([]));
    s.answer_with("servers:mcp", |args| {
        let url = args.values[0]["action"]["publicUrl"].as_str().map(str::to_owned);
        if args.values[0]["connectionId"] == "s2" {
            return Err(klein_wire::WireError::Service("garage is offline.".into()));
        }
        let mut r = hosted(json!([]));
        if let Some(url) = url {
            r["status"]["publicUrl"] = json!(url);
        }
        Ok(Payload::of(&r))
    });
    let mut w = World::page(s, "tools");
    w.write("Public URL", " https://klein.example.com/mcp ");
    w.window.key(Key::Enter);
    w.go(200);
    assert_eq!(w.asked("servers:mcp")[0]["action"], json!({ "kind": "configure", "publicUrl": "https://klein.example.com/mcp" }));
    assert_eq!(w.value("Public URL"), "https://klein.example.com/mcp");
    w.press("Copy address");
    assert_eq!(w.window.clipboard, "https://klein.example.com/mcp");
    // Left as it is there is nothing to save.
    let before = w.service.heard_on("servers:mcp").len();
    w.pick(Role::TextInput, "Terminal");
    assert_eq!(w.service.heard_on("servers:mcp").len(), before);
    w.pick(Role::Switch, "Serve MCP clients");
    assert_eq!(w.asked("servers:mcp")[0]["action"]["enabled"], false);
    w.pick(Role::ComboBox, "Server");
    w.pick(Role::ListItem, "garage");
    assert!(w.has(Role::Alert, "garage is offline."), "{:?}", w.names(Role::Alert));
    assert!(!w.says("API keys"));
}

#[test]
fn keys_may_be_restricted() {
    let strict = with(server("s1", "workshop", "connected"), json!({ "permissionModes": ["read-only"] }));
    let s = service(&[local(), strict], json!({}));
    s.answer("servers:mcp", &hosted(json!([])));
    let w = World::page(s, "tools");
    w.must_say("Key creation is restricted on this server.");
}

fn site(id: &str, title: &str, access: &str) -> Value {
    json!({ "id": id, "title": title, "host": "cloudflare", "access": access, "url": format!("https://{id}.example.com/"), "publishedAt": ago(120.0), "createdAt": ago(130.0), "passwordKept": access == "password" })
}
fn with_sites(all: &[Value]) -> World {
    let s = service(&[local()], json!({}));
    s.answer("sites:list", &all);
    World::page(s, "tools")
}

#[test]
fn a_site_gets_another_password() {
    let mut w = with_sites(&[site("handbook", "Handbook", "password"), site("notes", "Notes", "public")]);
    w.window.assert_accessible();
    assert_eq!(w.all(Role::Button, "Change password").len(), 1);
    assert_eq!(w.all(Role::Link, "Open").len(), 2);
    w.service.answer("sites:password", "rhubarb");
    w.press("Copy password");
    assert_eq!(w.window.clipboard, "rhubarb");
    w.press("Change password");
    assert!(w.has_keyboard(Role::TextInput, "New password for Handbook"), "{:?}", w.keyboard());
    w.window.type_text("abc");
    w.go(40);
    assert!(w.window.semantics(w.el(Role::Button, "Save and publish")).disabled, "three are too few");
    w.window.key(Key::Enter);
    w.go(100);
    assert!(w.service.heard_on("sites:change-password").is_empty());
    w.window.key(Key::Escape);
    w.go(200);
    assert!(w.has_keyboard(Role::Button, "Change password"), "{:?}", w.keyboard());
    w.press("Change password");
    w.window.type_text("abcd");
    w.service.fail_once("sites:change-password", "Cloudflare didn’t answer.").answer("sites:change-password", &json!({}));
    w.press("Save and publish");
    assert!(w.has(Role::Alert, "Cloudflare didn’t answer."), "{:?}", w.names(Role::Alert));
    w.press("Save and publish");
    assert_eq!(w.asked("sites:change-password")[0], json!({ "id": "handbook", "password": "abcd" }));
    w.must_say("New password published.");
    w.service.answer("sites:change-password", &json!({ "password": "made" }));
    w.press("Change password");
    w.press("Generate and publish");
    assert_eq!(w.asked("sites:change-password")[0], json!({ "id": "handbook" }));
    w.must_say("New password published. Use Copy password to share it.");
}

#[test]
fn a_site_is_taken_offline() {
    let mut w = with_sites(&[site("notes", "Notes", "public")]);
    w.service.answer("sites:unpublish", &json!({ "note": "The repository stays on GitHub." }));
    w.press("Unpublish");
    w.must_say("This takes the site offline at https://notes.example.com/");
    assert_eq!(w.modals(), 1);
    w.window.click(w.all(Role::Button, "Unpublish").last().unwrap().el);
    w.go(300);
    assert_eq!(w.asked("sites:unpublish")[0]["id"], "notes");
    w.must_say("The repository stays on GitHub.");
}

#[test]
fn sites_that_cant_be_read_are_asked_for_again() {
    let s = service(&[local()], json!({}));
    s.fail_once("sites:list", "no");
    let mut w = World::page(s, "tools");
    w.must_say("Couldn’t load published sites.");
    w.press("Try again");
    w.must_say("Ask an agent to publish a page or folder.");
}

#[test]
fn it_all_fits_a_narrow_window() {
    let s = with_host(json!([key()]));
    s.answer("sites:list", &[site("handbook", "Handbook", "password")]);
    let mut w = World::new(s, (720.0, 520.0), |app| klein_machines::page(app, "tools"));
    w.press("Add MCP server");
    w.window.assert_accessible();
    for f in w.window.elements() {
        assert!(f.bounds.x + f.bounds.w <= 721.0, "{f:?}");
    }
}
