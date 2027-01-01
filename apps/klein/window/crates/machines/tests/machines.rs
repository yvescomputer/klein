//! Settings → Machines: pairing, editing and removing computers, what paired devices may do, and a computer's terminal.

mod common;
use common::*;
use hayai::*;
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
fn the_switch_in_the_toolbar_lists_the_computers() {
    let mut w = World::new(service(&two(), json!({ "mobile": { "running": true, "phones": 2 } })), (1000.0, 700.0), |app| row().child(klein_machines::workspace_switcher(app)));
    assert_eq!(w.names(Role::Button), ["Switch computer, Local, mobile access on, 2 devices connected"]);
    w.press("Switch computer, Local, mobile access on, 2 devices connected");
    eprintln!("{:?}", w.names(Role::MenuItem));
}
