mod common;
use common::*;
use hayai::*;
use serde_json::{Value, json};

const DOT: &str = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
fn paper(id: &str) -> Value {
    json!({ "id": id, "pageUrl": "https://example.com/w", "fullUrl": "https://example.com/full", "thumb": DOT, "resolution": format!("1920x{id}"), "colors": [], "category": "general", "favorites": 3 })
}
fn saved(id: &str, of: Option<&str>) -> Value {
    let mut e = json!({ "id": id, "source": "file", "resolution": "800x600", "thumb": DOT, "savedAt": 5 });
    if let Some(w) = of {
        e["wallhavenId"] = json!(w);
        e["resolution"] = json!(format!("1920x{w}"));
    }
    e
}
fn opened(list: Value) -> World {
    let mut w = World::new();
    w.service.answer("backdrops:list", &list).answer("backdrops:search", &json!({ "wallpapers": [paper("101"), paper("102")], "page": 1, "lastPage": 3, "seed": "x" }));
    w.service.answer("settings:update", &Value::Null);
    w.app.backgrounds_open.set(true);
    w.go(1200);
    w
}
fn image(w: &World) -> String {
    w.app.settings.with(|s| s.backdrop.image.clone())
}

#[test]
fn pages_and_words() {
    let mut w = opened(json!([]));
    w.check("backgrounds");
    assert_eq!(w.focused(), "Search wallhaven");
    assert!(w.sees("Image, 1920x101") && w.sees("1 / 3"), "{}", w.window.tree());
    let first = w.window.get("Image, 1920x101");
    assert!(w.window.on_screen(first).h < 130.0, "as high as when the page is full");
    w.click("Next page");
    w.go(400);
    assert!(w.sees("2 / 3"));
    assert_eq!(w.heard("backdrops:search").unwrap()[0]["page"], json!(2));
    w.click("Search wallhaven");
    w.type_text("forest");
    w.go(700);
    let last = w.heard("backdrops:search").unwrap()[0].clone();
    assert_eq!((last["query"].as_str(), last["page"].clone()), (Some("forest"), json!(1)));
}

#[test]
fn only_the_last_one_chosen_counts() {
    let mut w = opened(json!([]));
    w.service.hold("backdrops:preview");
    w.click("Image, 1920x101");
    w.click("Image, 1920x102");
    w.allow("backdrops:preview", &json!("wh-101"));
    w.go(40);
    assert_eq!(image(&w), "");
    w.allow("backdrops:preview", &json!("wh-102"));
    w.go(40);
    assert_eq!(image(&w), "wh-102");
    w.check("backgrounds-chosen");
    w.click("No background");
    assert!(!w.app.settings.with(|s| s.backdrop.enabled));
    w.click("Clear image");
    assert_eq!(image(&w), "");
}

#[test]
fn stars_and_what_was_saved() {
    let mut w = opened(json!([saved("wh-102", Some("102"))]));
    assert!(w.sees("Saved 1") && w.sees("Unstar"));
    w.service.answer("backdrops:star", &saved("wh-101", Some("101"))).answer("backdrops:remove", &Value::Null);
    let first = w.window.get("Image, 1920x101");
    w.window.hover(first);
    w.go(300);
    let star = w.window.get_role(Role::Button, "Star");
    w.window.click(star);
    w.go(100);
    assert!(w.sees("Saved 2"), "{}", w.window.tree());
    w.click("Saved 2");
    w.go(300);
    w.check("backgrounds-saved");
    assert!(w.sees("From disk") && w.sees("1 / 1"));
    let star = w.window.get_role(Role::Button, "Unstar");
    w.window.click(star);
    w.go(100);
    assert!(w.sees("Saved 1"));
    w.service.answer("backdrops:import", &saved("mine", None));
    w.click("From disk");
    w.go(100);
    assert_eq!(image(&w), "mine");
    assert!(w.sees("Saved 2"));
}

#[test]
fn no_network_and_little_room() {
    let mut w = World::new();
    w.service.answer("backdrops:list", &json!([])).answer_with("backdrops:search", |_| Err(klein_wire::WireError::Service("No connection".into())));
    w.app.backgrounds_open.set(true);
    w.window.resize(720.0, 520.0, 1.0);
    w.go(1200);
    w.check("backgrounds-narrow");
    assert!(w.sees("No connection"), "{}", w.window.tree());
    w.key(Key::Escape);
    w.go(700);
    assert_eq!(w.dialogs(), 0);
}
