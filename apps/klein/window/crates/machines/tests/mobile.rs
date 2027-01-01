//! Remote Access: the codes for a phone and for another computer, and taking them back.

mod common;
use common::*;
use hayai::*;
use klein_app::MobileDialog;
use serde_json::{Value, json};

fn on() -> Value {
    json!({ "running": true, "url": "wss://100.64.10.5:12199/ws", "hosts": ["100.64.10.5"], "phones": 2 })
}
fn open(service: klein_wire::FakeBridge, first: MobileDialog) -> World {
    let mut w = World::new(service, (900.0, 1000.0), |_| col());
    w.app.mobile_open.set(Some(first));
    w.go(400);
    w
}
fn with_mobile(mobile: Value) -> klein_wire::FakeBridge {
    service(&[local()], json!({ "mobile": mobile }))
}

#[test]
fn a_phone_scans_and_a_computer_types() {
    let mut w = open(with_mobile(on()), MobileDialog::Start);
    assert_eq!(w.modals(), 1);
    assert_eq!(w.names(Role::Image), ["Pairing QR code. A direct link is available under connection details."]);
    w.must_say("2 connected");
    w.window.assert_accessible();
    w.pick(Role::Radio, "PC & Mac");
    assert!(w.names(Role::Image).is_empty());
    w.must_say("7K3QM-9TXWD");
    w.must_say("Valid for 4m 59s");
    w.press("Copy code");
    assert_eq!(w.window.clipboard, "7K3QM-9TXWD");
    w.window.assert_accessible();
    w.window.key(Key::Escape);
    w.go(400);
    assert_eq!((w.modals(), w.app.mobile_open.peek()), (0, None));
}

#[test]
fn a_code_runs_out_and_another_is_made() {
    let s = with_mobile(on());
    s.answer("mobile:pairing", &pairing(3.0)).hold("mobile:refresh-code");
    let mut w = open(s, MobileDialog::Start);
    w.pick(Role::Radio, "PC & Mac");
    w.go(5000);
    w.must_say("Code expired — generate a new one");
    w.press("New code");
    assert!(w.window.semantics(w.el(Role::Button, "New code")).disabled);
    w.refuse("mobile:refresh-code", "The server didn’t answer.");
    w.must_say("The server didn’t answer.");
    // What is there stays to be used.
    w.must_say("Code expired");
    w.press("New code");
    let mut next = pairing(300.0);
    next["pairCode"]["code"] = json!("0100K-HERE3");
    w.allow("mobile:refresh-code", &next);
    w.must_say("0100K-HERE3");
    assert!(!w.says("The server didn’t answer."));
}

#[test]
fn the_details_hide_the_token() {
    let mut w = open(with_mobile(on()), MobileDialog::Start);
    w.press("Connection details");
    w.must_say("toke••••••••••••");
    w.must_say("ab12 cd34");
    w.press("Show token");
    w.must_say("token-123456");
    w.press("Copy klein:// link");
    assert!(w.window.clipboard.starts_with("klein://connect?url="));
    w.press("Copy token");
    assert_eq!(w.window.clipboard, "token-123456");
    // Shut and opened again it is hidden.
    w.press("Connection details");
    w.press("Connection details");
    w.must_say("toke••••••••••••");
}

#[test]
fn all_devices_are_sent_away_once_that_is_sure() {
    let s = with_mobile(on());
    s.answer("mobile:revoke", &pairing(300.0));
    let mut w = open(s, MobileDialog::Start);
    w.press("Revoke all devices");
    assert_eq!(w.modals(), 2);
    w.press("Cancel");
    assert!(w.service.heard_on("mobile:revoke").is_empty());
    w.press("Revoke all devices");
    w.press("Revoke");
    assert_eq!(w.service.heard_on("mobile:revoke").len(), 1);
    w.must_say("All devices disconnected. Pair again using the new codes.");
    assert_eq!(w.modals(), 1);
}

#[test]
fn it_is_turned_off_and_closes() {
    let s = with_mobile(on());
    s.hold("mobile:stop");
    let mut w = open(s, MobileDialog::Start);
    w.press("Turn off remote");
    w.refuse("mobile:stop", "It wouldn’t stop.");
    w.must_say("It wouldn’t stop.");
    w.press("Turn off remote");
    w.allow("mobile:stop", &json!(null));
    w.go(300);
    assert_eq!(w.modals(), 0);
}

#[test]
fn revoked_while_off_it_offers_to_start() {
    let s = with_mobile(json!({ "running": false }));
    s.answer("mobile:revoke", &Value::Null);
    let mut w = open(s, MobileDialog::Revoke);
    w.must_say("Previously paired devices must pair again. Turn on Remote Access to pair a device.");
    assert!(w.has_keyboard(Role::Button, "Start remote server"), "{:?}", w.keyboard());
    w.window.key(Key::Enter);
    w.go(400);
    assert_eq!(w.names(Role::Image).len(), 1);
}

#[test]
fn without_tailscale_it_says_what_to_do() {
    let s = with_mobile(json!({ "running": false }));
    s.hold("mobile:pairing");
    let mut w = open(s, MobileDialog::Start);
    w.must_say("Starting Tailscale remote server…");
    w.refuse("mobile:pairing", "Tailscale isn’t running on this computer.");
    w.must_say("Install and sign in to Tailscale on both devices.");
    assert!(w.has_keyboard(Role::Button, "Try again"), "{:?}", w.keyboard());
    w.press("Try again");
    w.must_say("Starting Tailscale remote server…");
    w.allow("mobile:pairing", &pairing(300.0));
    assert_eq!(w.names(Role::Image).len(), 1);
    // Another address since: what was shown points nowhere, so it is read again.
    w.emit("klein:mobile", &json!({ "running": true, "hosts": ["100.64.10.77"] }));
    assert_eq!(w.service.heard_on("mobile:pairing").len(), 3);
    let mut next = pairing(300.0);
    next["routes"][0]["url"] = json!("wss://100.64.10.77:12199/ws");
    w.allow("mobile:pairing", &next);
    w.must_say("100.64.10.77");
}

#[test]
fn it_waits_for_tailscale_and_goes_on_by_itself() {
    let s = with_mobile(json!({ "running": false, "waiting": "Tailscale is starting" }));
    s.hold("mobile:pairing");
    let mut w = open(s, MobileDialog::Start);
    w.refuse("mobile:pairing", "Tailscale isn’t running on this computer.");
    assert!(w.has(Role::Button, "Turn off remote"));
    w.emit("klein:mobile", &json!({ "running": true, "hosts": ["100.64.10.5"] }));
    w.allow("mobile:pairing", &pairing(300.0));
    assert_eq!(w.names(Role::Image).len(), 1);
}

#[test]
fn in_a_low_window_it_scrolls() {
    let mut w = World::new(with_mobile(on()), (720.0, 520.0), |_| col());
    w.app.mobile_open.set(Some(MobileDialog::Start));
    w.go(400);
    let all = w.window.elements();
    let dialog = all.iter().find(|f| f.role == Role::Dialog).unwrap();
    assert!(dialog.bounds.h <= 496.0, "{dialog:?}");
    let last = w.el(Role::Button, "Turn off remote");
    // Backwards from its start is its end, which comes into view.
    w.window.keys("shift+Tab");
    w.go(600);
    assert!(w.has_keyboard(Role::Button, "Turn off remote"), "{:?}", w.keyboard());
    assert!(w.window.on_screen(last).y < 500.0);
    w.window.assert_accessible();
}
