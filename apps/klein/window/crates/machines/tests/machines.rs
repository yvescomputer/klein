//! Settings → Machines: pairing, editing and removing computers, what paired devices may do, and a computer's terminal.

mod common;
use common::*;
use hayai::*;
use klein_app::App;
use serde_json::json;

fn two() -> Vec<serde_json::Value> {
    vec![local(), server("s1", "workshop", "connected"), server("s2", "garage", "closed")]
}

#[test]
fn a_computer_is_edited_in_its_row() {
    let mut w = World::page(service(&two(), json!({})), "machines");
    w.press("Actions for workshop");
    w.pick(Role::MenuItem, "Rename or edit…");
    w.must_say("Edit connection");
    assert!(w.has_keyboard(Role::TextInput, "Address"), "{:?}", w.keyboard());
}

#[test]
fn also_in_the_dialog_of_settings() {
    let mut w = World::new(service(&two(), json!({})), (1440.0, 900.0), |app| {
        let now = signal("machines".to_owned());
        let sections = vec![klein_kit::Section { id: "machines".into(), label: "Machines".into(), group: None, icon: klein_look::icons::NETWORK }];
        _ = klein_kit::WorkspaceDialog::new("Settings", move || sections.clone(), now, |_| ()).open(move |id, _| klein_machines::page(app, &id));
        col()
    });
    for name in ["Actions for workshop", "Rename or edit…"] {
        let e = if w.has(Role::MenuItem, name) { w.el(Role::MenuItem, name) } else { w.el(Role::Button, name) };
        assist(e, Assist::Focus);
        assist(e, Assist::Click);
        w.window.update();
        w.go(300);
    }
    w.must_say("Edit connection");
    assert!(w.has_keyboard(Role::TextInput, "Address"), "{:?}", w.keyboard());
}

#[test]
fn a_computer_is_paired_with_its_code() {
    let s = service(&[local()], json!({}));
    s.hold("servers:pair-code");
    let mut w = World::page(s, "machines");
    w.must_say("Add a computer");
    assert!(!w.has(Role::Button, "Add computer"), "nothing to cancel back to");
    assert!(w.window.semantics(w.el(Role::Button, "Connect")).disabled);
    w.write("Pair Code", "7k3qm9txwd");
    // Set in groups while it is typed.
    let shown = w.value("Pair Code");
    assert_eq!(shown, "7K3QM-9TXWD");
    w.window.key(Key::Enter);
    w.go(100);
    assert!(w.window.semantics(w.el(Role::Button, "Connect")).disabled, "only once");
    w.refuse("servers:pair-code", "That code isn’t active.");
    assert!(w.has(Role::Alert, "That code isn’t active."), "{:?}", w.names(Role::Alert));
    // It goes with the next letter, and what was typed stays.
    w.window.key(Key::Backspace);
    w.go(60);
    assert!(!w.says("That code isn’t active."));
    w.window.type_text("d");
    w.press("Connect");
    w.allow("servers:pair-code", &server("s9", "attic", "connecting"));
    // The first one is there, and another can be added.
    assert!(w.has(Role::Button, "Actions for attic") && !w.has(Role::TextInput, "Pair Code"));
    assert!(w.has_keyboard(Role::Button, "Add computer"), "{:?}", w.keyboard());
    w.window.assert_accessible();
}

#[test]
fn a_pasted_link_fills_the_form() {
    let mut w = World::page(service(&[local()], json!({})), "machines");
    let field = w.el(Role::TextInput, "Pair Code");
    w.window.click(field);
    w.window.clipboard = "klein://connect?url=wss%3A%2F%2F100.64.10.9%3A12199%2Fws&token=tok&name=attic&fp=ab12".into();
    w.window.keys("ctrl+v");
    w.go(400);
    assert_eq!(w.value("Pair Code"), "");
    assert!(w.has_keyboard(Role::TextInput, "Address"), "{:?}", w.keyboard());
    assert_eq!((w.value("Name"), w.value("Address"), w.value("Certificate SHA-256")), ("attic".into(), "wss://100.64.10.9:12199/ws".into(), "ab12".into()));
    w.window.assert_accessible();
    w.press("Add connection");
    assert_eq!(w.asked("servers:add")[0], json!({ "label": "attic", "url": "wss://100.64.10.9:12199/ws", "token": "tok", "fingerprint": "ab12" }));
    // Done: the form is shut and empty.
    assert!(!w.has(Role::TextInput, "Address"));
}

#[test]
fn a_computer_is_added_by_hand() {
    let s = service(&two(), json!({}));
    s.hold("servers:add");
    let mut w = World::page(s, "machines");
    w.press("Add computer");
    assert!(w.has_keyboard(Role::TextInput, "Pair Code"), "{:?}", w.keyboard());
    w.press("Manual setup");
    assert!(w.window.semantics(w.el(Role::Button, "Add connection")).disabled);
    w.write("Address", "ws://100.64.10.9:12199");
    assert!(!w.has(Role::TextInput, "Certificate SHA-256"), "nothing to pin without TLS");
    w.write("Token", "tok");
    w.window.key(Key::Enter);
    w.go(100);
    w.refuse("servers:add", "No answer from there.");
    w.must_say("No answer from there.");
    assert_eq!(w.value("Address"), "ws://100.64.10.9:12199");
    // Escape takes it all back, and the keyboard is where it was.
    w.window.key(Key::Escape);
    w.go(300);
    assert!(!w.has(Role::TextInput, "Pair Code"));
    assert!(w.has_keyboard(Role::Button, "Add computer"), "{:?}", w.keyboard());
    w.press("Add computer");
    w.press("Cancel");
    assert!(w.has_keyboard(Role::Button, "Add computer"), "{:?}", w.keyboard());
}

#[test]
fn a_computer_is_edited_and_removed() {
    let mut w = World::page(service(&two(), json!({})), "machines");
    w.press("Actions for workshop");
    w.pick(Role::MenuItem, "Rename or edit…");
    w.write("Name", " two");
    w.press("Save");
    let asked = w.asked("servers:update")[0].clone();
    assert_eq!((&asked["id"], &asked["label"], &asked["token"]), (&json!("s1"), &json!("workshop two"), &json!(null)), "{asked}");
    assert!(!w.says("Edit connection"));
    w.service.hold("servers:reconnect");
    w.press("Actions for garage");
    w.pick(Role::MenuItem, "Reconnect");
    assert_eq!(w.asked("servers:reconnect")[0]["id"], "s2");
    w.must_say("Connecting…");

    w.press("Actions for garage");
    w.pick(Role::MenuItem, "Remove");
    assert_eq!((w.modals(), w.says("Remove garage?")), (1, true));
    w.window.assert_accessible();
    w.window.key(Key::Escape);
    w.go(300);
    assert_eq!(w.modals(), 0);
    assert!(w.service.heard_on("servers:remove").is_empty());
    w.press("Actions for garage");
    w.pick(Role::MenuItem, "Remove");
    w.press("Remove");
    assert_eq!(w.asked("servers:remove")[0]["id"], "s2");
}

#[test]
fn a_rejected_token_is_asked_for_again() {
    let blocked = with(server("s3", "attic", "blocked"), json!({ "error": "Token rejected. Pair it again." }));
    let mut w = World::page(service(&[local(), blocked], json!({})), "machines");
    w.must_say("Token rejected. Pair it again.");
    assert!(!w.has(Role::Button, "Open screen of attic"));
    w.press("Actions for attic");
    w.pick(Role::MenuItem, "Rename or edit…");
    assert!(w.has_keyboard(Role::TextInput, "Token"), "{:?}", w.keyboard());
}

#[test]
fn what_paired_devices_may_do_is_one_choice() {
    let s = service(&[local()], json!({}));
    s.hold("remote:set-access");
    let mut w = World::page(s, "machines");
    w.pick(Role::ComboBox, "Paired devices may");
    w.pick(Role::ListItem, "Chat and work");
    assert_eq!(w.asked("remote:set-access")[0]["level"], "work");
    // It is still the old one until main agrees.
    w.must_say("Read, start and answer chats here.");
    w.allow("remote:set-access", &overview(json!({ "access": { "work": true, "screen": false, "agents": false } })));
    w.must_say("Also open a terminal");
    // Somebody came: read again.
    w.service.answer("remote:overview", &overview(json!({ "access": { "work": true, "screen": false, "agents": true }, "log": [{ "at": ago(5.0), "endedAt": ago(4.9), "device": "Ada’s iPhone", "address": "", "screen": "this computer", "viewOnly": true }] })));
    w.emit("klein:remote", &json!({ "type": "state", "state": { "enabled": true, "controllers": [] } }));
    w.must_say("Set before: chat, work, agents may ask to use apps here.");
    w.must_say("Who used this screen");
}

#[test]
fn without_a_screen_it_cant_be_allowed() {
    let s = service(&[local()], json!({}));
    s.answer("remote:overview", &overview(json!({ "screen": { "id": "self", "name": "studio", "platform": "linux", "available": false, "message": "No portal here." } })));
    let mut w = World::page(s, "machines");
    w.must_say("This screen can’t be shared. No portal here.");
    w.pick(Role::ComboBox, "Paired devices may");
    assert_eq!(w.names(Role::ListItem), ["Chat", "Chat and work"]);
}

#[test]
fn a_screen_that_isnt_offered_says_so_in_its_row() {
    let mut w = World::page(service(&two(), json!({})), "machines");
    w.press("Open screen of workshop");
    w.must_say("workshop doesn’t offer its screen. Allow it there, in Klein: Settings → Machines.");
    w.service.answer("remote:computers", &json!([{ "id": "s1", "name": "workshop", "available": false, "message": "Locked there." }]));
    w.press("Open screen of workshop");
    w.must_say("Locked there.");
    // Chats only: no shell either.
    let all = json!({ "machines": [{ "connection": local(), "health": health(json!({})) }, { "connection": server("s1", "workshop", "connected"), "health": health(json!({ "compute": false })) }], "settings": { "hostCompute": true, "secrets": {} }, "jobs": [], "workspaces": [], "pending": [] });
    w.app.machines.set(serde_json::from_value(all).unwrap());
    w.go(40);
    w.press("Open terminal on workshop");
    w.must_say("workshop allows chats only. Allow more there, in Klein: Settings → Machines.");
}

#[test]
fn a_screen_takes_the_place_of_the_list() {
    let s = service(&two(), json!({}));
    s.answer("remote:computers", &json!([{ "id": "s1", "name": "workshop", "available": true }]));
    let mut w = World::new(s, WIDE, |app| {
        klein_machines::draw_screens_with(|_, place| {
            let close = place.close.clone();
            col().children([words_of(place.label), klein_kit::Button::new("Leave").on_click(move || close()).el()])
        });
        klein_machines::page(app, "machines")
    });
    w.press("Open screen of workshop");
    w.must_say("the screen of workshop");
    assert!(!w.says("Paired computers"));
    w.press("Leave");
    w.must_say("Paired computers");
}
fn words_of(label: Signal<String>) -> El {
    text(move || format!("the screen of {}", label.get()))
}

/// The page with the terminal the window has for it.
fn with_terminals(app: App) -> El {
    klein_machines::draw_terminals_with(|app, place| {
        let close = place.close;
        klein_panes::machine_terminal(app, &place.computer, &place.label.peek(), place.expanded, move || close())
    });
    klein_machines::page(app, "machines")
}

#[test]
fn a_terminal_runs_until_it_is_closed() {
    let (s, step) = (service(&two(), json!({})), std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0)));
    let all = machines(&two());
    s.answer_with("machines:call", move |args| match args.values[0].as_str().unwrap() {
        "snapshot" | "refresh" => Ok(klein_wire::Payload::of(&all)),
        "terminal.open" => Ok(klein_wire::Payload::of(&json!({ "id": "t1", "shell": "zsh", "cwd": "/srv" }))),
        "terminal.read" => Ok(klein_wire::Payload::of(&match step.fetch_add(1, std::sync::atomic::Ordering::SeqCst) {
            0 => json!({ "data": "hello" }),
            _ => json!({ "data": "", "exitCode": 3 }),
        })),
        _ => Ok(klein_wire::Payload::of(&json!(null))),
    });
    let mut w = World::new(s, WIDE, with_terminals);
    w.press("Open terminal on workshop");
    w.must_say("Shell exited with code 3");
    assert!(w.has(Role::Button, "Restart"));
    w.press("Expand terminal");
    assert!(w.has(Role::Button, "Restore terminal size"));
    w.window.assert_accessible();
    w.press("Close terminal");
    w.must_say("Paired computers");
}

#[test]
fn a_terminal_that_cant_open_can_be_tried_again() {
    let s = service(&two(), json!({}));
    let mut w = World::new(s, WIDE, with_terminals);
    w.press("Open terminal on workshop");
    w.must_say("Can’t open a terminal on workshop");
    assert!(!w.has(Role::Button, "Clear terminal"), "nothing to clear");
    w.press("Retry");
    w.must_say("Can’t open a terminal on workshop");
    let opens = w.service.heard_on("machines:call").iter().filter(|a| a[0] == "terminal.open").count();
    assert_eq!(opens, 2);
}

#[test]
fn it_all_fits_a_narrow_window() {
    let mut w = World::new(service(&two(), json!({})), (720.0, 520.0), |app| klein_machines::page(app, "machines"));
    w.press("Add computer");
    w.press("Manual setup");
    w.window.assert_accessible();
    for f in w.window.elements() {
        assert!(f.bounds.x >= -8.0 && f.bounds.x + f.bounds.w <= 721.0, "{f:?}");
    }
}

#[test]
fn who_has_the_screen_is_named_and_can_be_stopped() {
    let s = service(&two(), json!({}));
    s.answer("remote:stop", &json!(null));
    let mut w = World::new(s, (720.0, 520.0), |app| col().child(klein_machines::remote_access(app)));
    assert!(w.names(Role::Button).is_empty());
    let phone = json!({ "id": "r1", "device": "Ada’s iPhone", "viewOnly": false, "since": NOW });
    let agent = json!({ "id": "r2", "device": "workshop", "viewOnly": true, "agentDesktop": true, "since": NOW });
    w.emit("klein:remote", &json!({ "type": "state", "state": { "enabled": true, "controllers": [phone, agent] } }));
    w.must_say("Ada’s iPhone is controlling this computer");
    w.must_say("workshop is watching an agent’s desktop");
    w.window.assert_accessible();
    w.press("Stop");
    assert_eq!(w.service.heard_on("remote:stop").len(), 1);
    w.emit("klein:remote", &json!({ "type": "state", "state": { "enabled": true, "controllers": [] } }));
    assert!(w.names(Role::Button).is_empty());
}
