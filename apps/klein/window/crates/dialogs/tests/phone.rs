mod common;
use common::*;
use hayai::Key;
use klein_app::MobileDialog;
use klein_dialogs::Parts;
use klein_wire::{Payload, WireError};
use serde_json::{Value, json};

const NOW: f64 = 1_700_000_000_000.0;

fn pairing(code: &str) -> Value {
    let url = "wss://100.64.0.7:4747/ws";
    json!({
        "token": "abcdefghijklmnop", "fingerprint": "0123456789abcdef", "tailscaleIp": "100.64.0.7",
        "routes": [{ "label": "Tailscale", "url": url, "payload": format!("klein://connect?url={url}&token=abcdefghijklmnop&name=studio&fp=0123456789abcdef") }],
        "pairCode": { "code": code, "expiresAt": NOW + 545_000.0 },
    })
}
fn open(answer: impl Fn(&World)) -> World {
    // As high as the rows about what paired devices may do, with the gap over them.
    let access = |_| Some(hayai::col().h(175.0).shrink(0.0).pad_each(0.0, 12.0, 0.0, 0.0).child(hayai::text("Paired devices may")));
    let parts = Parts { paired_access: std::rc::Rc::new(access), ..Parts::default() };
    let mut w = World::with_parts(service(&workspace()), klein_app::Keep::in_memory(), parts);
    answer(&w);
    w.app.mobile_open.set(Some(MobileDialog::Start));
    w.go(700);
    w
}
fn paired() -> World {
    let mut w = open(|w| _ = w.service.answer("mobile:pairing", &pairing("ABCDE-FGHIJ")));
    w.emit("klein:mobile", &json!({ "running": true, "hosts": ["100.64.0.7"], "phones": 2 }));
    w
}

#[test]
fn a_phone_scans() {
    let mut w = paired();
    w.check("phone-scan");
    assert!(w.sees("Paired devices may"));
    assert!(w.sees("Pairing QR code. A direct link is available under connection details.") && w.sees("2 connected") && w.sees("100.64.0.7"));
    assert_eq!(w.service.heard_on("mobile:pairing").len(), 1, "the hosts are the same, so nothing is asked again");
    w.key(Key::Escape);
    w.go(700);
    assert_eq!(w.dialogs(), 0);
    assert!(w.app.mobile_open.peek().is_none());
}

#[test]
fn a_computer_types_a_code() {
    let mut w = paired();
    w.click("PC & Mac");
    w.check("phone-type");
    assert!(w.sees("ABCDE-FGHIJ") && w.sees("Valid for 9m 04s"), "{}", w.window.tree());
    w.service.hold("mobile:refresh-code");
    w.click("New code");
    w.click("New code");
    assert_eq!(w.service.heard_on("mobile:refresh-code").len(), 1, "one at a time");
    w.allow("mobile:refresh-code", &pairing("KLMNO-PQRST"));
    w.go(40);
    assert!(w.sees("KLMNO-PQRST"));
    w.service.answer("mobile:refresh-code", &Value::Null);
}

#[test]
fn a_code_runs_out() {
    let mut w = open(|w| {
        let mut p = pairing("ABCDE-FGHIJ");
        p["pairCode"]["expiresAt"] = json!(NOW + 3000.0);
        w.service.answer("mobile:pairing", &p);
    });
    w.click("PC & Mac");
    w.go(3000);
    w.check("phone-expired");
    assert!(w.sees("Code expired \u{2014} generate a new one"));
}

#[test]
fn the_details_hide_the_token_again() {
    let mut w = paired();
    w.click("Connection details");
    w.go(500);
    w.check("phone-details");
    assert!(w.sees("abcd\u{2022}\u{2022}\u{2022}\u{2022}\u{2022}\u{2022}\u{2022}\u{2022}\u{2022}\u{2022}\u{2022}\u{2022}") && w.sees("0123 4567 89ab cdef"));
    w.click("Show token");
    assert!(w.sees("abcdefghijklmnop"));
    w.click("Connection details");
    w.go(500);
    w.click("Connection details");
    w.go(500);
    assert!(!w.sees("abcdefghijklmnop") && w.sees("Show token"));
}

#[test]
fn another_address_makes_new_codes() {
    let mut w = paired();
    let mut next = pairing("KLMNO-PQRST");
    next["tailscaleIp"] = json!("100.64.0.9");
    next["routes"][0]["url"] = json!("wss://100.64.0.9:4747/ws");
    w.service.answer("mobile:pairing", &next);
    w.emit("klein:mobile", &json!({ "running": true, "hosts": ["100.64.0.9"] }));
    w.go(40);
    assert!(w.sees("100.64.0.9") && w.sees("No devices"));
}

#[test]
fn revoking_asks_first() {
    let mut w = paired();
    w.click("Revoke all devices");
    w.go(700);
    assert_eq!(w.dialogs(), 2, "the question is over it");
    assert!(w.sees("Revoke paired devices?"));
    w.key(Key::Escape);
    w.go(700);
    assert!(!w.sees("Revoke paired devices?") && w.sees("Remote Access"));
    w.click("Revoke all devices");
    w.go(700);
    w.service.answer("mobile:revoke", &pairing("KLMNO-PQRST"));
    w.click("Revoke");
    w.go(700);
    assert!(w.sees("All devices disconnected. Pair again using the new codes."));
    w.check("phone-revoked");
}

#[test]
fn off_after_revoking_until_it_is_started() {
    let mut w = World::new();
    w.service.answer("mobile:revoke", &Value::Null).answer("mobile:pairing", &pairing("ABCDE-FGHIJ"));
    w.app.mobile_open.set(Some(MobileDialog::Revoke));
    w.go(700);
    w.check("phone-off");
    assert!(w.sees("Previously paired devices must pair again. Turn on Remote Access to pair a device."), "{}", w.window.tree());
    assert_eq!(w.focused(), "Start remote server");
    w.key(Key::Enter);
    w.go(100);
    assert!(w.sees("iPhone & iPad") && !w.sees("All devices disconnected. Pair again using the new codes."));
}

#[test]
fn it_comes_up_by_itself() {
    let mut w = open(|w| _ = w.service.answer_with("mobile:pairing", |_| Err(WireError::Service("Tailscale is not running".into()))));
    w.emit("klein:mobile", &json!({ "running": false, "waiting": "no address yet" }));
    w.go(40);
    w.check("phone-failed");
    assert!(w.sees("Tailscale is not running") && w.sees("Install and sign in to Tailscale on both devices.") && w.sees("Turn off remote"));
    assert_eq!(w.focused(), "Try again");
    w.key(Key::Enter);
    assert_eq!(w.service.heard_on("mobile:pairing").len(), 2);
    w.service.answer_with("mobile:pairing", |_| Ok(Payload::of(&pairing("ABCDE-FGHIJ"))));
    w.emit("klein:mobile", &json!({ "running": true, "portMoved": { "saved": 4747, "port": 4800 } }));
    w.go(40);
    w.check("phone-moved");
    assert!(w.sees("iPhone & iPad") && !w.sees("Tailscale is not running"));
}

#[test]
fn turning_it_off() {
    let mut w = paired();
    w.service.answer_with("mobile:stop", |_| Err(WireError::Service("It is stuck".into())));
    w.click("Turn off remote");
    assert!(w.sees("It is stuck") && w.sees("iPhone & iPad"));
    w.service.answer("mobile:stop", &Value::Null);
    w.click("Turn off remote");
    w.go(700);
    assert_eq!(w.dialogs(), 0);
}

#[test]
fn a_narrow_window_scrolls_all_of_it() {
    let mut w = paired();
    w.window.resize(720.0, 520.0, 1.0);
    w.go(40);
    w.check("phone-narrow");
    let e = w.window.get("Turn off remote");
    assert!(w.window.on_screen(e).y > 520.0);
    w.window.move_to(360.0, 300.0);
    w.window.wheel(0.0, 2000.0);
    w.go(600);
    let at = w.window.on_screen(e);
    assert!(at.y > 0.0 && at.y + at.h <= 520.0, "{at:?}");
    w.service.answer("mobile:stop", &Value::Null);
    w.window.click(e);
    w.go(700);
    assert_eq!(w.dialogs(), 0);
}
