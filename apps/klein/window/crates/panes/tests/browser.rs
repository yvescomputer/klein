//! The browser pane, with a service that is made up.

mod common;

use std::cell::RefCell;

use common::{World, state};
use hayai::*;
use klein_model::panel_surfaces::{PanelAction, Surface};
use klein_panes::surface;
use klein_wire::{Payload, WireError};
use serde_json::{Value, json};

const PANE: (f32, f32) = (459.0, 852.0);

fn browser(size: (f32, f32), url: &str) -> (World, String) {
    thread_local!(static SHOWN: RefCell<Option<Signal<Option<String>>>> = const { RefCell::new(None) });
    let mut world = World::new(size, json!({ "connectionId": "local", "items": [] }), |app| {
        let shown = signal(None::<String>);
        SHOWN.set(Some(shown));
        col().fill().dynamic(move || shown.get().map(|id| untrack(|| surface(app, &id).grow())).into_iter().collect())
    });
    world.app.panel_action(&PanelAction::OpenBrowser { url: Some(url.to_owned()), reuse: false }, None);
    let id = world.app.active_panel.peek().surfaces.last().unwrap().id().to_owned();
    SHOWN.with_borrow(|shown| shown.unwrap().set(Some(id.clone())));
    world.go(200);
    (world, id)
}

fn address(world: &World) -> String {
    world.window.semantics(world.window.get("Address")).text.unwrap().text
}

fn at(id: &str, url: &str, more: &Value) -> Value {
    let mut all = state(id, url);
    for (key, value) in more.as_object().unwrap() {
        all[key] = value.clone();
    }
    all
}

#[test]
fn a_new_tab_waits_for_an_address() {
    let (mut world, id) = browser(PANE, "about:blank");
    world.window.assert_accessible();
    assert!(world.window.find("Type an address or a search above.").is_some());
    assert_eq!(world.window.focused(), Some(world.window.get("Address")));
    for off in ["Back", "Forward", "Reload"] {
        assert!(world.window.semantics(world.window.get_role(Role::Button, off)).disabled, "{off}");
    }
    let own = id.clone();
    world.service.answer_with("surface:navigate", move |args| match args.values[0]["url"].as_str() {
        Some("bad") => Err(WireError::Service("That isn't a web address.".to_owned())),
        _ => Ok(Payload::of(&state(&own, "https://example.org/docs"))),
    });
    world.window.type_text("bad");
    world.window.key(Key::Enter);
    world.go(200);
    assert!(world.window.find("That isn't a web address.").is_some());
    assert_eq!(address(&world), "bad", "it stays to be corrected");
    world.window.assert_accessible();

    world.window.keys("ctrl+a");
    world.window.type_text("example.org/docs");
    world.window.key(Key::Enter);
    world.go(200);
    assert_eq!(world.service.heard_on("surface:navigate").last().unwrap()[0]["url"], "example.org/docs");
    assert!(world.window.find("That isn't a web address.").is_none() && world.window.find("Type an address or a search above.").is_none());
    assert_eq!(address(&world), "https://example.org/docs");
}

#[test]
fn the_page_drives_the_bar() {
    let (mut world, id) = browser(PANE, "https://example.org/");
    assert_eq!(world.service.heard_on("surface:open")[0][0]["url"], "https://example.org/");
    assert_eq!(address(&world), "https://example.org/");
    world.emit("klein:surface-state", &at(&id, "https://example.org/a", &json!({ "title": "A page", "loading": true, "canGoBack": true })));
    assert!(world.window.find("Stop loading").is_some() && world.window.find("Reload").is_none());
    // The tab is called after the page, and opens there again.
    let kept = world.app.active_panel.peek().surfaces.last().unwrap().clone();
    assert_eq!(kept, Surface::Browser { id: id.clone(), url: "https://example.org/a".to_owned(), title: Some("A page".to_owned()) });
    world.service.answer("surface:navigate", &Value::Null);
    for (name, action) in [("Stop loading", "stop"), ("Back", "back")] {
        let button = world.window.get_role(Role::Button, name);
        world.window.click(button);
        world.go(50);
        assert_eq!(world.service.heard_on("surface:navigate").last().unwrap()[0]["action"], action);
    }
    world.emit("klein:surface-state", &at(&id, "https://example.org/a", &json!({ "error": "The site can't be reached." })));
    assert!(world.window.find("The site can't be reached.").is_some() && world.window.find("Reload").is_some());
}

#[test]
fn typing_is_not_disturbed_and_escape_undoes_it() {
    let (mut world, id) = browser(PANE, "https://example.org/");
    let field = world.window.get("Address");
    world.window.click(field);
    world.go(50);
    // All of it is selected, so typing replaces it.
    world.window.type_text("other");
    world.emit("klein:surface-state", &state(&id, "https://example.org/b"));
    assert_eq!(address(&world), "other");
    world.window.key(Key::Escape);
    world.go(50);
    assert_eq!(address(&world), "https://example.org/b");
}

#[test]
fn pages_hear_the_pointer_and_fit_a_narrow_pane() {
    let (mut world, id) = browser((300.0, 480.0), "https://example.org/");
    let asked = world.service.heard_on("surface:open")[0][0].clone();
    assert_eq!((asked["width"].as_f64(), asked["height"].as_f64()), (Some(300.0), Some(436.0)));
    world.paint(&id, (300, 436), [0, 0, 300, 436], [0, 0, 255, 255]);
    assert_eq!(world.window.picture().pixel(150, 300)[0], 255, "the page is drawn");
    world.window.click_at(150.0, 144.0);
    world.go(50);
    let down = world.inputs().into_iter().find(|event| event["type"] == "down").unwrap();
    assert_eq!((down["x"].as_f64(), down["y"].as_f64()), (Some(150.0), Some(100.0)));
    world.window.assert_accessible();
    let (bar, wide) = (world.window.get("Address").bounds(), 300.0);
    assert!(bar.x + bar.w < wide && bar.w > 100.0);
}
