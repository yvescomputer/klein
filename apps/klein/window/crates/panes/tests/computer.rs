//! The Computer pane, with a desktop that is made up.

mod common;

use common::World;
use hayai::*;
use klein_panes::{paired_computer_access, surface};
use klein_wire::{Args, Bytes, Payload, WireError};
use serde_json::{Value, json};

const PANE: (f32, f32) = (459.0, 852.0);

fn desktop() -> Value {
    json!({ "id": "d1", "size": "1280x800", "width": 1280, "height": 800, "windows": [
        { "window": "w1", "app": "Chromium", "title": "Atlas" }, { "window": "w2", "app": "Chromium", "title": "Docs" }, { "window": "w3", "app": "Files", "title": "atlas" },
    ] })
}

fn chat(more: &Value) -> Value {
    let mut chat = json!({ "chatId": "c1", "stopped": false, "paused": false, "control": "agent", "busy": false, "waiting": false });
    more.as_object().unwrap().iter().for_each(|(name, value)| chat[name] = value.clone());
    chat
}

fn tell(world: &mut World, more: &Value) {
    tell_all(world, &json!({ "paused": false, "chats": [chat(more)] }));
}
fn tell_all(world: &mut World, state: &Value) {
    world.emit("klein:computer", &json!({ "type": "state", "state": state }));
    world.go(100);
}

fn pane(size: (f32, f32), more: &Value) -> World {
    let mut world = World::new(size, json!({ "connectionId": "local", "items": [] }), |app| col().fill().child(surface(app, "computer").grow()));
    for quiet in ["pause", "stop", "resume", "take-over", "hand-back", "send-back", "open-audit", "resume-app", "paired-end"] {
        world.service.answer(&format!("computer:{quiet}"), &Value::Null);
    }
    world.service.answer("computer:log", &json!([])).answer("computer:pop-out", &json!(3)).answer("settings:set", &Value::Null);
    tell(&mut world, more);
    world
}

fn frame(world: &mut World, pointer: Option<(u32, u32)>) {
    let image = include_bytes!("common/frame.jpg");
    let pointer = pointer.map_or(Value::Null, |(x, y)| json!({ "x": x, "y": y }));
    let args = Args::new().object(|o| {
        let o = o.put("chatId", "c1").put("seq", 1).put("image", Bytes::from(image.to_vec())).put("width", 1280).put("height", 800);
        if pointer.is_null() { o } else { o.put("pointer", pointer) }
    });
    world.service.emit_payload("klein:computer-frame", Payload { value: args.values[0].clone(), blobs: args.blobs });
    world.go(40);
    world.window.wait_background();
    world.go(100);
}

fn press(world: &mut World, name: &str) {
    let el = world.window.get_role(Role::Button, name);
    world.window.click(el);
    world.go(200);
}

fn off(world: &World, name: &str) -> bool {
    world.window.semantics(world.window.get_role(Role::Button, name)).disabled
}

fn inputs(world: &World) -> Vec<Value> {
    world.service.heard_on("computer:input").iter().map(|args| args.get(1).cloned().unwrap_or_else(|| args[0]["input"].clone())).collect()
}

#[test]
fn says_what_a_desktop_is_before_there_is_one() {
    let mut world = pane(PANE, &json!({}));
    world.window.assert_accessible();
    for text in ["Agent desktop", "Starting", "No agent desktop yet.", "A private desktop opens when the agent starts an app.", "What the agent does shows here."] {
        assert!(world.window.find(text).is_some(), "{text}");
    }
    assert!(off(&world, "Take over") && off(&world, "Pop out") && !off(&world, "Pause"));
    for (more, says) in [
        (json!({ "busy": true }), "Working"),
        (json!({ "waiting": true }), "Waiting for you"),
        (json!({ "stopped": true }), "Stopped"),
        (json!({ "desktop": desktop() }), "Idle"),
    ] {
        tell(&mut world, &more);
        assert!(world.window.find(says).is_some(), "{says}");
    }
    assert!(world.window.find("Connecting to the agent desktop\u{2026}").is_some());
}

#[test]
fn shows_the_desktop_and_what_the_agent_does() {
    let mut world = pane(PANE, &json!({ "desktop": desktop(), "busy": true }));
    let names: Vec<String> = world.window.elements().into_iter().filter_map(|el| el.text).filter(|text| text == "Chromium").collect();
    assert_eq!(names.len(), 1, "an app with two windows is named once");
    frame(&mut world, Some((640, 400)));
    assert!(world.window.find("Connecting to the agent desktop\u{2026}").is_none());
    assert!(world.window.find_role(Role::Image, "The agent desktop, live").is_some());
    let step = |at: u32, text: &str, more: Value| {
        let mut action = json!({ "chatId": "c1", "at": at, "tool": "click", "text": text, "ok": true, "ms": 240 });
        more.as_object().unwrap().iter().for_each(|(name, value)| action[name] = value.clone());
        json!({ "type": "action", "action": action })
    };
    world.emit("klein:computer", &step(1, "Clicked Reload", json!({ "point": { "x": 10, "y": 10 }, "rect": { "x": 0, "y": 0, "width": 200, "height": 100 } })));
    world.emit("klein:computer", &step(2, "Typed a word", json!({ "ms": 1830 })));
    world.emit("klein:computer", &step(3, "Elsewhere", json!({ "chatId": "c2" })));
    for text in ["Clicked Reload", "240 ms", "Typed a word", "1.8 s"] {
        assert!(world.window.find(text).is_some(), "{text}");
    }
    assert!(world.window.find("Elsewhere").is_none());
    assert!(world.window.find("What the agent does shows here.").is_none());
    // The marks go away by themselves.
    world.go(800);
    for n in 4..60 {
        world.emit("klein:computer", &step(n, &format!("Step {n}"), json!({})));
    }
    world.go(100);
    let last = world.window.get("Step 59").bounds();
    assert!(last.y + last.h <= PANE.1, "the log follows its end: {last:?}");
}

#[test]
fn takes_over_types_and_hands_back() {
    let mut world = pane(PANE, &json!({ "desktop": desktop() }));
    frame(&mut world, Some((640, 400)));
    press(&mut world, "Take over");
    assert_eq!(world.service.heard_on("computer:take-over").len(), 1);
    tell(&mut world, &json!({ "desktop": desktop(), "control": "user" }));
    let pad = world.window.get("Agent desktop. Press Control Alt Escape to focus Klein controls.");
    assert_eq!(world.window.focused(), Some(pad), "it has the keys at once");
    assert!(world.window.find("Keys go to the desktop").is_some());
    assert_eq!(world.service.heard_on("computer:capture-keys").last().unwrap()[0]["capture"], true);

    let area = pad.bounds();
    world.window.move_to(area.x + area.w / 2.0, area.y + area.h / 2.0);
    world.window.press();
    world.go(40);
    world.window.release();
    world.go(40);
    let sent = inputs(&world);
    let at = sent.iter().find(|input| input["type"] == "move").unwrap();
    assert!((at["x"].as_f64().unwrap() - 640.0).abs() < 2.0 && (at["y"].as_f64().unwrap() - 400.0).abs() < 2.0, "{at}");
    assert!(sent.iter().any(|input| input["type"] == "down" && input["button"] == "left"));
    assert_eq!(sent.last().unwrap(), &json!({ "type": "up", "button": "left" }));

    world.window.wheel(0.0, 120.0);
    world.go(40);
    assert!(inputs(&world).iter().any(|input| input["type"] == "scroll" && input["dy"] == 2.0), "{:?}", inputs(&world).last());

    // Tab and Escape are the desktop's.
    for key in [Key::Tab, Key::Escape, Key::Char('a')] {
        world.window.key(key);
    }
    world.go(40);
    let keys: Vec<Value> = inputs(&world).iter().filter(|input| input["type"] == "key").map(|input| input["key"]["key"].clone()).collect();
    assert_eq!(keys, ["Tab", "Escape", "a"]);
    assert_eq!(world.window.focused(), Some(pad));
    world.window.key_with(Key::Escape, Mods { ctrl: true, alt: true, ..Mods::default() });
    world.go(40);
    assert_eq!(world.window.focused(), Some(world.window.get_role(Role::Button, "Hand back")));
    assert!(world.window.find("Focus the desktop to type into it").is_some());
    assert_eq!(world.service.heard_on("computer:capture-keys").last().unwrap()[0]["capture"], false);
    press(&mut world, "Hand back");
    assert_eq!(world.service.heard_on("computer:hand-back").len(), 1);
    tell(&mut world, &json!({ "desktop": desktop() }));
    assert!(world.window.find_role(Role::Button, "Take over").is_some());
}

#[test]
fn pops_out_to_a_workspace_the_user_picks() {
    let mut world = pane(PANE, &json!({ "desktop": desktop() }));
    press(&mut world, "Pop out");
    assert!(world.service.heard_on("computer:pop-out").is_empty(), "it asks where first");
    let item = world.window.get_role(Role::MenuItem, "Workspace 3");
    world.window.click(item);
    world.go(600);
    assert_eq!(world.service.heard_on("computer:pop-out").len(), 1);
    assert_eq!(world.app.settings.peek().computer.watch_workspace, Some(3.0));
    assert_eq!(world.app.settings.peek().computer.auto_open_pane, serde_json::from_str::<Value>(include_str!("../../model/src/data/default-settings.json")).unwrap()["computer"]["autoOpenPane"]);

    press(&mut world, "More computer actions");
    assert!(world.window.find_role(Role::MenuItem, "Pop out to another workspace\u{2026}").is_some());
    world.window.key(Key::Escape);
    world.go(200);
    let mut out = desktop();
    out["poppedOut"] = json!(3);
    tell(&mut world, &json!({ "desktop": out, "control": "user" }));
    assert!(world.window.find("Popped out to workspace 3: the agent waits until you send it back").is_some());
    assert!(world.window.find_role(Role::Image, "The agent desktop, live").is_some(), "the view only watches then");
    press(&mut world, "Send back");
    assert_eq!(world.service.heard_on("computer:send-back").len(), 1);
}

#[test]
fn stops_pauses_and_says_what_fails() {
    let mut world = pane(PANE, &json!({ "desktop": desktop(), "busy": true }));
    press(&mut world, "Pause");
    assert_eq!(world.service.heard_on("computer:pause").len(), 1);
    tell_all(&mut world, &json!({ "paused": true, "chats": [chat(&json!({ "desktop": desktop(), "stopped": true }))], "suspended": [{ "pid": 7, "name": "Notes", "reason": "it took the focus" }] }));
    assert!(off(&world, "Stop"));
    assert!(world.window.find("Klein stopped acting on Notes: it took the focus.").is_some());
    press(&mut world, "Resume it");
    assert_eq!(world.service.heard_on("computer:resume-app").len(), 1);
    press(&mut world, "Resume");
    assert_eq!(world.service.heard_on("computer:resume").len(), 2, "Stop all is lifted first, then the chat's own");
    tell(&mut world, &json!({ "desktop": desktop() }));
    world.service.answer_with("computer:stop", |_| Err(WireError::Service("No helper.".to_owned())));
    press(&mut world, "More computer actions");
    let item = world.window.get_role(Role::MenuItem, "Stop and close the desktop");
    world.window.click(item);
    world.go(200);
    assert!(world.window.find("No helper.").is_some());
    world.window.assert_accessible();
}

#[test]
fn watches_a_paired_desktop_only_while_asked() {
    let target = json!({ "pairedTargets": [
        { "id": "r1", "label": "Build desktop", "approved": true, "busy": false, "tool": "window_list", "desktop": true },
        { "id": "r2", "label": "Shed", "approved": false, "busy": false, "tool": "open" },
    ] });
    let mut world = pane(PANE, &target);
    world.service.answer_with("computer:paired-view", |args| {
        Ok(Payload::of(&match args.values[0]["action"].as_str() {
            Some("begin") => json!({ "state": "active" }),
            Some("frame") => json!({ "state": "hidden" }),
            _ => json!({ "state": "ended" }),
        }))
    });
    world.window.assert_accessible();
    assert!(world.window.find("window list").is_some() && world.window.find("Waiting for the next screenshot.").is_some());
    assert!(world.window.find_role(Role::Button, "Take over").is_none());
    press(&mut world, "Watch live");
    assert!(world.window.find("Live view paused").is_some());
    world.go(1100);
    let asked = |world: &World| world.service.heard_on("computer:paired-view").iter().map(|args| args[0]["action"].as_str().unwrap().to_owned()).collect::<Vec<_>>();
    assert_eq!(asked(&world), ["begin", "frame", "frame"]);
    press(&mut world, "Stop watching");
    world.go(2000);
    assert_eq!(asked(&world), ["begin", "frame", "frame", "end"]);
    world.service.answer("computer:paired-view", &json!({ "state": "denied" }));
    press(&mut world, "Watch live");
    assert!(world.window.find("Live view declined or already in use.").is_some());
    press(&mut world, "End access");
    assert_eq!(world.service.heard_on("computer:paired-end").len(), 1);

    let select = world.window.get_role(Role::ComboBox, "Computer to watch");
    world.window.click(select);
    world.go(100);
    let shed = world.window.elements().into_iter().find(|el| el.role == Role::ListItem && el.name == "Shed").expect("the other one").el;
    world.window.click(shed);
    world.go(200);
    assert!(world.window.find("Waiting for connection approval").is_some());
    assert!(world.window.find_role(Role::Button, "Watch live").is_none());
}

#[test]
fn an_operator_from_elsewhere_can_be_sent_away() {
    let mut world = World::new((720.0, 520.0), json!({ "connectionId": "local", "items": [] }), |app| col().fill().child(paired_computer_access(app)));
    world.service.answer_with("computer:stop", |_| Err(WireError::Service("No.".to_owned())));
    tell(&mut world, &json!({}));
    assert!(world.window.find("End access").is_none());
    tell(&mut world, &json!({ "pairedFrom": "100.64.0.7", "busy": true, "lastAction": "Clicked Save" }));
    for text in ["Computer access", "100.64.0.7", "Control", "Clicked Save"] {
        assert!(world.window.find(text).is_some(), "{text}");
    }
    press(&mut world, "End access");
    assert!(world.window.find("Couldn\u{2019}t end access. Try Stop all in the Computer menu.").is_some());
    world.window.assert_accessible();
}

#[test]
fn fits_a_narrow_pane() {
    let mut world = pane((300.0, 520.0), &json!({ "desktop": desktop(), "busy": true }));
    frame(&mut world, None);
    world.window.assert_accessible();
    for name in ["Pause", "Stop", "Take over", "Pop out", "More computer actions"] {
        let at = world.window.get_role(Role::Button, name).bounds();
        assert!(at.x >= 0.0 && at.x + at.w <= 300.0, "{name}: {at:?}");
    }
}
