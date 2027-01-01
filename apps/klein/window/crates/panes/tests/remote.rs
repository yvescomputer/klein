//! Another computer's screen, which is made up.

mod common;

use std::cell::Cell;
use std::rc::Rc;

use common::World;
use hayai::*;
use klein_panes::remote_screen;
use klein_wire::{Args, Bytes, Payload, WireError};
use serde_json::{Value, json};

const PAGE: (f32, f32) = (800.0, 600.0);

struct Remote {
    world: World,
    closed: Rc<Cell<bool>>,
}

impl Remote {
    fn new(size: (f32, f32), handoff: Option<(&str, &str)>) -> Remote {
        let handoff = handoff.map(|(id, why)| (id.to_owned(), why.to_owned()));
        let closed = Rc::new(Cell::new(false));
        let done = closed.clone();
        let world = World::new(size, json!({ "connectionId": "local", "items": [] }), move |app| {
            let done = done.clone();
            col().fill().child(remote_screen(app, "far", signal("Studio".to_owned()), handoff.clone(), signal(false), move || done.set(true)))
        });
        Remote { world, closed }
    }
    fn live(size: (f32, f32)) -> Remote {
        let mut remote = Remote::new(size, None);
        remote.hello(&json!({}));
        remote.page(&json!({ "type": "ready" }));
        remote.picture();
        remote
    }

    fn viewer(&self) -> String {
        self.world.service.heard_on("remote:open").last().unwrap()[0]["viewer"].as_str().unwrap().to_owned()
    }
    fn says(&mut self, message: &Value) {
        let viewer = self.viewer();
        self.world.emit("klein:remote", &json!({ "type": "message", "viewer": viewer, "message": message }));
        self.world.go(100);
    }
    fn hello(&mut self, more: &Value) {
        let mut hello = json!({
            "t": "hello", "session": "s1", "platform": "linux", "display": "a", "locked": false, "viewOnly": false, "cursor": false,
            "displays": [{ "id": "a", "name": "Left", "width": 1600, "height": 1000, "scale": 1, "primary": true }, { "id": "b", "name": "Right", "width": 1600, "height": 1000, "scale": 1, "primary": false }],
        });
        more.as_object().unwrap().iter().for_each(|(name, value)| hello[name] = value.clone());
        self.says(&hello);
    }
    /// What the page with the decoder says.
    fn page(&mut self, message: &Value) {
        let id = self.world.service.heard_on("surface:open").last().unwrap()[0]["id"].clone();
        let mut message = message.clone();
        message["session"] = self.viewer().into();
        self.world.emit("klein:surface-message", &json!({ "id": id, "message": message }));
        self.world.go(40);
    }
    fn picture(&mut self) {
        self.page(&json!({ "type": "size", "width": 1600, "height": 1000 }));
        self.page(&json!({ "type": "drawn", "seq": 1 }));
    }
    fn frame(&mut self, seq: u32, keyframe: bool, data: &[u8]) {
        let args = Args::new().object(|o| o.put("viewer", self.viewer()).put("seq", seq).put("keyframe", keyframe).put("data", Bytes::from(data.to_vec())));
        self.world.service.emit_payload("klein:remote-frame", Payload { value: args.values[0].clone(), blobs: args.blobs });
        self.world.go(40);
    }
    /// What the other computer was sent, of one kind.
    fn sent(&self, kind: &str) -> Vec<Value> {
        self.world.service.heard_on("remote:send").iter().map(|args| args[0]["message"].clone()).filter(|message| message["t"] == kind).collect()
    }
    fn press(&mut self, name: &str) {
        let el = self.world.window.get_role(Role::Button, name);
        self.world.window.click(el);
        self.world.go(100);
    }
    fn there(&self, text: &str) -> bool {
        self.world.window.find(text).is_some()
    }
}

#[test]
fn shows_the_picture_it_is_sent() {
    let mut remote = Remote::new(PAGE, None);
    remote.world.window.assert_accessible();
    assert!(remote.there("Connecting\u{2026}"));
    remote.hello(&json!({}));
    assert!(remote.there("Waiting for the picture\u{2026}"));
    let view = remote.sent("view");
    assert!(view[0]["width"].as_f64().unwrap() > 700.0, "{view:?}");
    // The page with the decoder isn't there yet: what comes early waits for it.
    remote.frame(1, true, &[0, 0, 1, 0x67, 0x64, 0x00, 0x2a, 9]);
    assert!(remote.world.service.heard_on("surface:message").is_empty());
    remote.page(&json!({ "type": "ready" }));
    remote.frame(2, false, b"more");
    let frames: Vec<Value> = remote.world.service.heard_on("surface:message").iter().map(|args| args[0]["message"].clone()).collect();
    assert_eq!(frames.len(), 2);
    assert_eq!(frames[0]["codec"], "avc1.64002a");
    assert_eq!((&frames[0]["data"], &frames[1]["data"]), (&json!("AAABZ2QAKgk="), &json!("bW9yZQ==")));
    remote.picture();
    assert!(!remote.there("Waiting for the picture\u{2026}"));
    assert_eq!(remote.sent("ack").len(), 1);
    let screen = remote.world.window.get("Screen of Studio").bounds();
    assert!((screen.w / screen.h - 1.6).abs() < 0.01, "{screen:?}");
    remote.page(&json!({ "type": "lost" }));
    assert_eq!(remote.sent("refresh").len(), 1);
    remote.says(&json!({ "t": "state", "locked": false, "asleep": true }));
    assert!(remote.there("The display is off."));
    remote.press("Turn it on");
    assert_eq!(remote.sent("wake").len(), 1);
    remote.world.window.assert_accessible();
}

#[test]
fn passes_pointer_and_keys_on() {
    let mut remote = Remote::live(PAGE);
    let catcher = remote.world.window.get("Keyboard for Studio. Shift Escape leaves it.");
    assert_eq!(remote.world.window.focused(), Some(catcher));
    assert_eq!(remote.world.service.heard_on("computer:capture-keys").last().unwrap()[0]["capture"], true);
    let screen = remote.world.window.get("Screen of Studio").bounds();
    let window = &mut remote.world.window;
    window.move_to(screen.x + screen.w / 2.0, screen.y + screen.h / 4.0);
    window.press();
    remote.world.go(600);
    assert!(!remote.sent("ping").is_empty(), "a held button is kept alive");
    remote.world.window.release();
    remote.world.go(40);
    let buttons = remote.sent("button");
    assert_eq!(buttons.len(), 2);
    assert!((buttons[0]["x"].as_f64().unwrap() - 0.5).abs() < 0.01 && (buttons[0]["y"].as_f64().unwrap() - 0.25).abs() < 0.01);
    assert_eq!((&buttons[0]["down"], &buttons[1]["down"]), (&json!(true), &json!(false)));
    let pings = remote.sent("ping").len();
    remote.world.go(1000);
    assert_eq!(remote.sent("ping").len(), pings, "and not after that");
    remote.world.window.wheel(0.0, 40.0);
    assert_eq!(remote.sent("scroll")[0]["dy"], 40.0);

    remote.world.window.key(Key::Enter);
    remote.world.go(40);
    let keys = remote.sent("key");
    assert!(keys.iter().any(|key| key["code"] == "Enter" && key["down"] == true) && keys.iter().any(|key| key["code"] == "Enter" && key["down"] == false), "{keys:?}");
    remote.world.window.input(Input::Ime(Ime::Commit("\u{4f60}".to_owned())));
    remote.world.go(40);
    assert_eq!(remote.sent("text").last().unwrap()["text"], "\u{4f60}");
    remote.world.window.key(Key::Escape);
    assert_eq!(remote.world.window.focused(), Some(catcher), "Escape is that computer's");
    remote.world.window.key_with(Key::Escape, Mods { shift: true, ..Mods::default() });
    remote.world.go(40);
    assert_eq!(remote.world.window.focused(), Some(remote.world.window.get_role(Role::Button, "Expand screen")));
    assert_eq!(remote.world.service.heard_on("computer:capture-keys").last().unwrap()[0]["capture"], false);
    remote.press("Lock Studio");
    assert_eq!(remote.sent("lock").len(), 1);
}

#[test]
fn asks_for_the_password_of_a_locked_computer() {
    let mut remote = Remote::new(PAGE, None);
    remote.hello(&json!({ "locked": true }));
    remote.world.window.assert_accessible();
    assert!(remote.there("Studio is locked."));
    let field = remote.world.window.get("Password for Studio");
    remote.world.window.click(field);
    remote.world.window.type_text("hunter2");
    remote.press("Unlock");
    let asked = remote.sent("unlock").remove(0);
    assert_eq!(asked["password"], "hunter2");
    assert!(remote.world.window.semantics(field).text.unwrap().text.is_empty(), "nothing of it stays");
    remote.says(&json!({ "t": "unlocked", "id": asked["id"], "ok": false }));
    assert!(remote.there("That didn\u{2019}t unlock it. Try again."));
    remote.world.window.type_text("hunter3");
    remote.world.window.key(Key::Enter);
    remote.world.go(40);
    let asked = remote.sent("unlock").remove(1);
    remote.says(&json!({ "t": "state", "locked": false }));
    remote.says(&json!({ "t": "unlocked", "id": asked["id"], "ok": true }));
    assert!(remote.there("Unlocked."));
    remote.world.go(3100);
    assert!(!remote.there("Unlocked."));
    // One to type somewhere there.
    remote.press("Password");
    assert!(remote.there("Typed there, never saved."));
    remote.world.window.type_text("s3cret");
    remote.press("Type it");
    let typed = remote.sent("text").pop().unwrap();
    assert_eq!((&typed["text"], &typed["secret"], &typed["enter"]), (&json!("s3cret"), &json!(true), &json!(true)));
}

#[test]
fn comes_back_after_a_drop_and_says_when_it_is_over() {
    let mut remote = Remote::live(PAGE);
    let first = remote.viewer();
    remote.says(&json!({ "t": "end", "reason": "failed" }));
    assert!(remote.there("Reconnecting\u{2026}"));
    remote.world.go(600);
    assert_ne!(remote.viewer(), first);
    remote.hello(&json!({ "session": "s2" }));
    assert!(!remote.there("Reconnecting\u{2026}"));
    remote.says(&json!({ "t": "end", "reason": "replaced" }));
    assert!(remote.there("The screen of Studio closed") && remote.there("Another device took over."));
    remote.world.window.assert_accessible();
    remote.press("Open again");
    assert!(remote.there("Connecting\u{2026}"));
    remote.press("Close screen");
    assert!(remote.closed.get());

    let mut remote = Remote::new(PAGE, None);
    remote.world.service.answer_with("remote:open", |_| Err(WireError::Service("It is asleep.".to_owned())));
    remote.says(&json!({ "t": "end", "reason": "off" }));
    remote.press("Open again");
    assert!(remote.there("Can\u{2019}t open the screen of Studio") && remote.there("It is asleep."));
}

#[test]
fn only_watches_where_it_may_not_type() {
    let mut remote = Remote::new(PAGE, None);
    remote.hello(&json!({ "viewOnly": true }));
    assert!(remote.there("View only") && remote.there("You can watch, not type."));
    assert!(remote.world.window.find("Keyboard for Studio. Shift Escape leaves it.").is_none());
    assert!(remote.world.window.find_role(Role::Button, "Lock Studio").is_none());
}

#[test]
fn trades_control_for_command_on_a_mac() {
    let mut remote = Remote::new(PAGE, None);
    remote.hello(&json!({ "platform": "macos" }));
    let swap = remote.world.window.get_role(Role::Checkbox, "Ctrl is \u{2318} there");
    let press = |remote: &mut Remote| {
        let catcher = remote.world.window.get("Keyboard for Studio. Shift Escape leaves it.");
        catcher.focus();
        remote.world.window.key_with(Key::Char('c'), Mods { ctrl: true, ..Mods::default() });
        remote.world.go(40);
        remote.sent("key").iter().filter(|key| key["down"] == true).map(|key| key["code"].as_str().unwrap().to_owned()).collect::<Vec<_>>()
    };
    assert_eq!(press(&mut remote), ["MetaLeft", "KeyC"]);
    remote.world.window.click(swap);
    remote.world.go(40);
    assert_eq!(press(&mut remote)[2..], ["ControlLeft", "KeyC"]);
}

#[test]
fn chooses_a_display_and_finishes_a_step() {
    let mut remote = Remote::new((720.0, 520.0), Some(("p1", "Sign in to the bank")));
    remote.world.service.answer("computer:respond", &Value::Null);
    remote.hello(&json!({}));
    remote.world.window.assert_accessible();
    let select = remote.world.window.get_role(Role::ComboBox, "Display");
    remote.world.window.click(select);
    remote.world.go(100);
    let right = remote.world.window.elements().into_iter().find(|el| el.role == Role::ListItem && el.name == "Right").expect("the other one").el;
    remote.world.window.click(right);
    remote.world.go(100);
    assert_eq!(remote.sent("display")[0]["id"], "b");
    assert!(remote.there("Your turn: Sign in to the bank"));
    remote.press("Done");
    assert_eq!(remote.world.service.heard_on("computer:respond")[0][0]["answer"], "done");
    assert!(remote.closed.get());
}
