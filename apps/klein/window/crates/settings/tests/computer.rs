//! Computer use: what shows when, and what its buttons ask the service for.

mod common;

use common::*;
use hayai::{Key, Role};
use klein_app::SettingsSection as S;
use klein_wire::FakeBridge;
use serde_json::{Value, json};

fn on(f: impl FnOnce(&mut Value)) -> Value {
    with(|w| {
        w["settings"]["computer"]["enabled"] = json!(true);
        f(&mut w["settings"]["computer"]);
    })
}
fn overview(extra: &Value) -> Value {
    let mut o = json!({
        "support": { "available": true, "dependencies": [{ "id": "grim", "label": "grim", "found": true, "needed": "screenshots" }] }, "state": { "paused": false, "chats": [] },
        "apps": [{ "id": "firefox", "name": "Firefox" }, { "id": "foot", "name": "Foot", "kind": "terminal" }, { "id": "vault", "name": "Vault", "blocked": "Holds passwords" }], "profiles": ["firefox"], "auditDir": "",
        "browser": { "serving": true, "connections": [], "setup": { "browsers": [{ "id": "chromium", "name": "Chromium", "command": "chromium", "installed": true }], "extensionDir": "/home/you/.klein/extension", "setUp": false } },
    });
    for (k, v) in extra.as_object().unwrap() {
        o[k] = v.clone();
    }
    o
}
fn service_of(ws: &Value, extra: &Value) -> FakeBridge {
    let s = service(ws);
    s.answer("computer:overview", &overview(extra));
    s
}

#[test]
fn off_it_shows_only_the_switch_and_the_browser() {
    let mut w = World::at(service_of(&workspace(), &json!({})), S::Computer);
    w.window.assert_accessible();
    w.silent("Ask before risky actions");
    w.says("Agents in your browser");
    w.press(Role::Switch, "Let agents use this computer");
    w.go(300);
    w.says("Ask before risky actions");
    assert_eq!(w.saved()["computer"], json!({ "enabled": true }));
    w.press(Role::ComboBox, "Ask before risky actions");
    w.press(Role::ListItem, "Every time");
    w.go(300);
    assert_eq!(w.app.settings.peek().computer.confirm_risky.as_str(), "always");
}

#[test]
fn what_is_missing_comes_with_the_command_for_it() {
    let mut w = World::at(service_of(&on(|_| ()), &json!({ "support": { "available": false, "reason": "Two programs are missing.", "installMissing": "sudo pacman -S grim cage", "dependencies": [
        { "id": "grim", "label": "grim", "found": false, "needed": "screenshots", "install": "sudo pacman -S grim" }, { "id": "cage", "label": "cage", "found": false, "needed": "desktops", "detail": "Build it yourself." },
    ] } })), S::Computer);
    w.says("Two programs are missing.");
    w.says("2 missing");
    w.says("Needed for screenshots");
    w.says("Build it yourself.");
    w.window.assert_accessible();
    w.press(Role::Button, "Copy the install command");
    assert_eq!(w.window.clipboard, "sudo pacman -S grim");
}

#[test]
fn what_runs_can_be_stopped() {
    let s = service_of(&on(|_| ()), &json!({ "state": { "paused": false, "chats": [{ "chatId": "c1", "busy": true, "desktop": {} }, { "chatId": "c2", "pairedFrom": "laptop" }] } }));
    let mut w = World::at(s, S::Computer);
    w.says("1 running.");
    w.says("Connected from laptop");
    w.window.assert_accessible();
    w.press(Role::Button, "End access");
    w.press(Role::Button, "Stop and close");
    w.press(Role::Button, "Stop all");
    println!("{:?}", w.sent("computer:stop"));
    assert_eq!(w.sent("computer:stop").len(), 3);
    w.emit("klein:computer", &json!({ "type": "state", "state": { "paused": true, "chats": [] } }));
    w.says("Paused");
    w.press(Role::Button, "Resume");
    assert_eq!(w.sent("computer:resume").len(), 1);
}

#[test]
fn a_refusal_is_told() {
    let s = service_of(&on(|_| ()), &json!({ "state": { "paused": true, "chats": [] } }));
    s.hold("computer:resume");
    let mut w = World::at(s, S::Computer);
    w.press(Role::Button, "Resume");
    w.refuse("computer:resume", "The service is busy.");
    w.says("The service is busy.");
    assert!(w.all(Role::Alert).iter().any(|a| a.name == "The service is busy."));
}

#[test]
fn each_app_keeps_its_answer() {
    let mut w = World::at(service_of(&on(|c| c["apps"] = json!({ "firefox": { "user": "allow" } })), &json!({})), S::Computer);
    w.press(Role::Button, "Apps");
    w.says("1 saved");
    w.says("Blocked");
    w.says("Approval is required in every chat for");
    w.window.assert_accessible();
    let group = |w: &World, app: &str| w.named(Role::RadioGroup, &format!("Access to {app}")).bounds();
    let pick = |w: &mut World, app: &str, what: &str| {
        let g = group(w, app);
        let el = w.all(Role::Radio).into_iter().find(|f| f.name == what && f.bounds.y >= g.y && f.bounds.y < g.y + g.h).unwrap_or_else(|| panic!("no {what} for {app}")).el;
        el.reveal();
        w.go(300);
        w.window.click(el);
        w.go(500);
    };
    pick(&mut w, "Firefox", "Never");
    assert_eq!(w.saved()["computer"]["apps"], json!({ "firefox": { "agent": "never", "user": "allow" } }));
    let foot = group(&w, "Foot");
    assert!(!w.all(Role::Radio).iter().any(|f| f.name == "Allow" && f.bounds.y >= foot.y && f.bounds.y < foot.y + foot.h), "a terminal asks each time");
    w.press(Role::Radio, "Your windows");
    w.says("Agents leave your active window, mouse and keyboard alone.");
    pick(&mut w, "Firefox", "Ask");
    assert_eq!(w.saved()["computer"]["apps"], json!({ "firefox": { "agent": "never" } }));

    w.write("Filter apps", "foo");
    assert!(w.find(Role::RadioGroup, "Access to Firefox").is_none());
    w.window.type_text("zz");
    w.go(100);
    w.says("No apps match.");
}

#[test]
fn a_login_is_reset_with_a_second_click() {
    let s = service_of(&on(|_| ()), &json!({}));
    s.answer("computer:reset-profile", &Value::Null);
    let mut w = World::at(s, S::Computer);
    w.press(Role::Button, "Apps");
    w.press(Role::Button, "Reset firefox");
    assert!(w.sent("computer:reset-profile").is_empty());
    w.press(Role::Button, "Click again to reset firefox");
    assert_eq!(w.sent("computer:reset-profile").len(), 1);
    w.named(Role::Button, "Reset firefox");
}

#[test]
fn websites_are_added_by_their_host() {
    let mut w = World::at(service_of(&workspace(), &json!({})), S::Computer);
    w.press(Role::Button, "Websites");
    w.says("Ask on first use");
    w.write("Website domain", "not a site");
    w.key(Key::Enter);
    w.says("\"not a site\" is not a website.");
    w.key_with(Key::Char('a'), CTRL);
    w.window.type_text("https://www.Example.com/a");
    w.key(Key::Enter);
    w.go(400);
    w.silent("is not a website");
    w.says("1 saved");
    assert_eq!(w.saved()["computer"]["sites"], json!({ "example.com": "allow" }));
    w.window.type_text("bank.example");
    w.go(60);
    // The second "Never" is that beside the field: the first belongs to the site above.
    w.press(Role::Button, "Never");
    assert_eq!(w.app.settings.peek().computer.sites.len(), 2);
    w.window.assert_accessible();
    w.press(Role::Button, "Forget example.com");
    assert_eq!(w.app.settings.peek().computer.sites.keys().collect::<Vec<_>>(), ["bank.example"]);
}

#[test]
fn the_browser_is_set_up_and_disconnected() {
    let s = service_of(&workspace(), &json!({}));
    s.hold("computer:browser-install").hold("computer:browser-uninstall");
    s.answer("computer:browser-extensions", &Value::Null);
    let mut w = World::at(s, S::Computer);
    w.press(Role::Button, "Set up");
    assert!(w.off(Role::Button, "Set up"));
    w.refuse("computer:browser-install", "No room.");
    w.says("No room.");
    w.press(Role::Button, "Set up");
    let mut b = overview(&json!({}))["browser"].clone();
    b["setup"]["setUp"] = json!(true);
    w.allow("computer:browser-install", &b);
    w.says("Load the extension to connect.");
    w.says("Load unpacked");
    w.window.assert_accessible();
    w.press(Role::Button, "Copy the folder");
    assert_eq!(w.window.clipboard, "/home/you/.klein/extension");
    w.press(Role::Button, "Chromium");
    assert_eq!(w.sent("computer:browser-extensions").len(), 1);
    b["connections"] = json!([{ "browser": "Chromium", "version": "1.2" }]);
    w.service.answer("computer:overview", &overview(&json!({ "browser": b })));
    w.emit("klein:computer", &json!({ "type": "browser" }));
    w.go(100);
    w.says("Extension 1.2");
    w.press(Role::Button, "Disconnect");
    b["connections"] = json!([]);
    b["setup"]["setUp"] = json!(false);
    w.allow("computer:browser-uninstall", &b);
    w.named(Role::Button, "Set up");
}

#[test]
fn on_a_mac_it_needs_two_permissions() {
    let s = service_of(&on(|_| ()), &json!({ "support": { "available": false, "reason": "Needs two permissions.", "dependencies": [], "macos": { "helper": true, "accessibility": false, "screenRecording": false } },
        "state": { "paused": false, "chats": [], "suspended": [{ "pid": 4, "name": "Notes", "reason": "It asked for a password." }] } }));
    s.hold("computer:request-permission");
    s.answer("computer:resume-app", &Value::Null);
    let mut w = World::at(s, S::Computer);
    w.says("Lets Klein Computer read and control app windows.");
    w.window.assert_accessible();
    w.press(Role::Button, "Request Accessibility");
    w.refuse("computer:request-permission", "macOS said no.");
    w.says("macOS said no.");
    w.says("Suspended: Notes");
    let all = w.sent("computer:overview").len();
    w.press(Role::Button, "Check again");
    assert_eq!(w.sent("computer:overview").len(), all + 1);
    w.press(Role::Button, "Resume");
    assert_eq!(w.sent("computer:resume-app").len(), 1);
}

#[test]
fn where_nothing_of_it_works_there_is_nothing_to_switch_on() {
    let mut o = overview(&json!({ "support": { "available": false, "reason": "x", "dependencies": [] } }));
    o.as_object_mut().unwrap().remove("browser");
    let s = service(&workspace());
    s.answer("computer:overview", &o);
    let w = World::at(s, S::Computer);
    w.says("Native app control is unavailable.");
    assert!(w.all(Role::Switch).is_empty());
}

#[test]
fn the_stop_key_shows_its_lines_before_they_are_written() {
    let s = service_of(&on(|_| ()), &json!({}));
    s.answer("computer:omarchy", &json!({ "bind": { "state": "available", "file": "/home/you/.config/hypr/bindings.conf", "lines": "\nbindd = SUPER SHIFT, ESCAPE, Stop agents, exec, klein stop\n" }, "plugin": { "state": "installed", "enabled": false, "outdated": false } }));
    s.hold("computer:add-stop-bind").hold("computer:install-plugin");
    let mut w = World::at(s, S::Computer);
    w.press(Role::Button, "Enable");
    w.refuse("computer:install-plugin", "No bar.");
    w.says("No bar.");
    w.press(Role::Button, "Add the key");
    w.says("+ bindd = SUPER SHIFT");
    w.window.assert_accessible();
    assert_eq!(w.app.modals.peek(), 2);
    w.key(Key::Enter);
    w.go(300);
    assert!(w.sent("computer:add-stop-bind").is_empty() && w.app.modals.peek() == 1, "the keyboard starts on Cancel");
    w.press(Role::Button, "Add the key");
    let all: Vec<_> = w.all(Role::Button).into_iter().filter(|b| b.name == "Add the key").collect();
    w.window.click(all.last().unwrap().el);
    w.go(300);
    w.says("Adding\u{2026}");
    w.allow("computer:add-stop-bind", &json!({ "bind": { "state": "installed" }, "plugin": { "state": "installed", "enabled": true, "outdated": false } }));
    w.silent("Your desktop");
}
