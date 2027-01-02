//! The background picker.

mod common;

use common::*;
use hayai::{Key, Role};
use klein_wire::FakeBridge;
use serde_json::{Value, json};

fn paper(id: &str) -> Value {
    json!({ "id": id, "thumb": thumb(40, 90, 200), "resolution": "3840x2160" })
}
fn page(ids: &str, last: u32) -> Value {
    json!({ "wallpapers": (0..24).map(|i| paper(&format!("{ids}{i}"))).collect::<Vec<_>>(), "page": 1, "lastPage": last, "seed": "abc" })
}
fn kept(id: &str, at: u32) -> Value {
    json!({ "id": format!("wh-{id}"), "source": "wallhaven", "resolution": "1920x1080", "thumb": thumb(140, 60, 60), "savedAt": at, "wallhavenId": id })
}
fn open(s: FakeBridge, size: (f32, f32)) -> World {
    let mut w = World::of(s, size);
    w.app.backgrounds_open.set(true);
    w.go(1000);
    w
}
fn usual() -> FakeBridge {
    let s = service(&workspace());
    s.answer("backdrops:search", &page("w", 1234));
    s
}
fn tiles(w: &World) -> Vec<hayai::testing::Found> {
    w.all(Role::Toggle).into_iter().filter(|t| t.name.starts_with("Image")).collect()
}
fn asked(w: &World) -> Value {
    w.sent("backdrops:search").pop().unwrap()[0].clone()
}

#[test]
fn it_opens_on_the_best_of_wallhaven_in_six_by_four() {
    for size in [(1280.0, 860.0), (720.0, 520.0)] {
        let w = open(usual(), size);
        assert_eq!((w.app.modals.peek(), w.sent("backdrops:search").len()), (1, 1));
        assert_eq!((asked(&w)["sorting"].clone(), asked(&w)["page"].clone()), (json!("toplist"), json!(1)));
        let t = tiles(&w);
        assert_eq!(t.len(), 24);
        assert!((t[0].bounds.y - t[5].bounds.y).abs() < 1.0 && t[6].bounds.y > t[5].bounds.y + t[5].bounds.h);
        let d = w.all(Role::Dialog)[0].bounds;
        assert!(t.iter().all(|t| t.bounds.x >= d.x && t.bounds.x + t.bounds.w <= d.x + d.w && t.bounds.h > 20.0), "{size:?}");
        assert!(d.y >= 0.0 && d.y + d.h <= size.1, "{size:?} {d:?}");
        w.says("1 / 1,234");
        w.window.assert_accessible();
    }
}

#[test]
fn typing_searches_a_beat_after_the_last_key() {
    let mut w = open(usual(), (1280.0, 860.0));
    for c in ["m", "i", "s", "t"] {
        w.window.type_text(c);
        w.go(100);
    }
    assert_eq!(w.sent("backdrops:search").len(), 1);
    w.go(400);
    assert_eq!(w.sent("backdrops:search").len(), 2);
    assert_eq!((asked(&w)["query"].clone(), asked(&w)["sorting"].clone()), (json!("mist"), json!("relevance")));
}

#[test]
fn only_the_last_search_counts() {
    let s = usual();
    let mut w = open(s, (1280.0, 860.0));
    w.service.hold("backdrops:search");
    w.window.type_text("a");
    w.go(400);
    w.window.type_text("b");
    w.go(400);
    w.allow("backdrops:search", &json!({ "wallpapers": [], "page": 1, "lastPage": 1 }));
    w.silent("Nothing found.");
    w.allow("backdrops:search", &page("b", 7));
    w.says("1 / 7");
}

#[test]
fn the_arrows_turn_pages_until_there_is_text() {
    let mut w = open(usual(), (1280.0, 860.0));
    w.key(Key::Right);
    w.says("2 / 1,234");
    assert_eq!((asked(&w)["page"].clone(), asked(&w)["seed"].clone()), (json!(2), json!("abc")));
    w.key(Key::Left);
    w.key(Key::Left);
    w.says("1 / 1,234");
    w.press(Role::Button, "Next page");
    w.says("2 / 1,234");
    w.named(Role::TextInput, "Search wallhaven").focus();
    w.window.type_text("ab");
    w.go(500);
    w.says("1 / 1,234");
    w.key(Key::Left);
    w.window.type_text("x");
    w.go(500);
    assert_eq!(asked(&w)["query"], json!("axb"));
    w.says("1 / 1,234");
}

#[test]
fn shuffling_asks_for_any_and_back() {
    let mut w = open(usual(), (1280.0, 860.0));
    w.press(Role::Toggle, "Shuffle");
    w.go(300);
    assert_eq!(asked(&w)["sorting"], json!("random"));
    w.press(Role::Toggle, "Shuffle");
    w.go(300);
    assert_eq!(asked(&w)["sorting"], json!("toplist"));
}

#[test]
fn an_image_picked_late_does_not_undo_what_was_done_since() {
    let s = usual();
    s.hold("backdrops:preview");
    let mut w = open(s, (1280.0, 860.0));
    let t = tiles(&w);
    w.window.click(t[0].el);
    w.go(100);
    w.window.click(t[1].el);
    w.go(100);
    w.allow("backdrops:preview", &json!("wh-w0"));
    assert!(w.app.settings.peek().backdrop.image.is_empty());
    w.allow("backdrops:preview", &json!("wh-w1"));
    let b = w.app.settings.peek().backdrop.clone();
    assert!(b.image == "wh-w1" && b.enabled);
    assert!(w.window.semantics(tiles(&w)[1].el).checked == Some(true));
    w.window.click(t[2].el);
    w.go(100);
    w.press(Role::Toggle, "No background");
    w.allow("backdrops:preview", &json!("wh-w2"));
    let b = w.app.settings.peek().backdrop.clone();
    assert!(b.image == "wh-w1" && !b.enabled);
    w.go(1000);
    assert_eq!(w.sent("settings:patch").pop().unwrap()[0]["backdrop"]["enabled"], json!(false));
}

#[test]
fn closing_drops_what_was_on_its_way() {
    let s = usual();
    s.hold("backdrops:preview");
    let mut w = open(s, (1280.0, 860.0));
    let t = tiles(&w);
    w.window.click(t[0].el);
    w.key(Key::Escape);
    w.go(300);
    assert!(!w.app.backgrounds_open.peek());
    w.allow("backdrops:preview", &json!("wh-w0"));
    assert!(w.app.settings.peek().backdrop.image.is_empty());
}

#[test]
fn a_failed_download_is_told_under_the_grid() {
    let s = usual();
    s.hold("backdrops:preview");
    let mut w = open(s, (1280.0, 860.0));
    let t = tiles(&w);
    w.window.click(t[0].el);
    w.go(100);
    w.refuse("backdrops:preview", "Wallhaven is asleep.");
    assert!(w.all(Role::Alert).iter().any(|a| a.name.contains("Wallhaven is asleep.")));
    w.window.assert_accessible();
}

#[test]
fn a_failed_search_is_told_in_its_place() {
    let s = service(&workspace());
    s.fail_once("backdrops:search", "No network.");
    let w = open(s, (1280.0, 860.0));
    w.says("No network.");
}

#[test]
fn stars_keep_and_forget() {
    let s = usual();
    s.hold("backdrops:star").hold("backdrops:remove");
    let mut w = open(s, (1280.0, 860.0));
    let first = tiles(&w)[0].el;
    w.window.hover(first);
    w.go(300);
    let star = w.all(Role::Button).into_iter().find(|b| b.name == "Star").unwrap().el;
    w.window.click(star);
    w.window.click(star);
    w.go(60);
    assert_eq!(w.sent("backdrops:star").len(), 1, "once, however often it is pressed");
    w.allow("backdrops:star", &kept("w0", 5));
    w.named(Role::Button, "Unstar");
    w.press(Role::Toggle, "Saved");
    assert_eq!(tiles(&w).len(), 1);
    w.press(Role::Button, "Unstar");
    w.allow("backdrops:remove", &Value::Null);
    assert!(tiles(&w).is_empty());
    w.named(Role::Button, "From disk");
}

#[test]
fn saved_pages_end_with_the_tile_that_adds_one() {
    let s = usual();
    s.answer("backdrops:list", &(0..24).map(|i| kept(&format!("k{i}"), i)).collect::<Value>());
    s.hold("backdrops:import");
    let mut w = open(s, (1280.0, 860.0));
    w.press(Role::Toggle, "Saved");
    w.says("1 / 2");
    assert!(tiles(&w).len() == 24 && w.find(Role::Button, "From disk").is_none());
    w.press(Role::Button, "Next page");
    assert!(tiles(&w).is_empty());
    assert!(w.off(Role::Button, "Next page"));
    w.press(Role::Button, "From disk");
    w.allow("backdrops:import", &json!({ "id": "own", "source": "upload", "resolution": "", "thumb": thumb(1, 2, 3), "savedAt": 99 }));
    w.says("1 / 2");
    assert_eq!(w.app.settings.peek().backdrop.image, "own");
    let saved = w.named(Role::Toggle, "Saved");
    saved.focus();
    w.key_with(Key::Tab, SHIFT);
    w.key_with(Key::Tab, SHIFT);
    assert!(!w.on(Role::Toggle, "Saved"), "the field goes back to the search");
    w.press(Role::Toggle, "Saved");
    let field = w.named(Role::TextInput, "Search wallhaven");
    w.window.click(field);
    w.go(100);
    assert!(!w.on(Role::Toggle, "Saved"));
}

#[test]
fn how_it_looks_is_set_below() {
    let mut w = open(usual(), (1280.0, 860.0));
    assert!(w.off(Role::Button, "Clear image"));
    w.press(Role::Radio, "Coarse");
    w.press(Role::Radio, "Mono");
    w.press(Role::Radio, "Entire background");
    w.press(Role::Radio, "Image");
    w.silent("Coarse");
    let b = w.app.settings.peek().backdrop.clone();
    assert_eq!((b.density.as_str(), b.style.as_str(), b.blur.as_str(), b.rendering.as_str()), ("coarse", "mono", "full", "image"));
    let dim = w.named(Role::Slider, "Dim background");
    dim.focus();
    w.key(Key::Right);
    w.key(Key::Right);
    assert!((w.app.settings.peek().backdrop.dim - b.dim - 0.02).abs() < 1e-6, "the slider has the arrows first");
    let r = dim.bounds();
    w.window.drag((r.x + 10.0, r.y + r.h / 2.0), (r.x + r.w - 1.0, r.y + r.h / 2.0));
    w.go(100);
    assert!(w.app.settings.peek().backdrop.dim > 0.9);
    w.says("1 / 1,234");
}

#[test]
fn the_image_is_cleared_for_good() {
    let s = service(&with(|w| { w["settings"]["backdrop"]["image"] = json!("wh-k"); w["settings"]["backdrop"]["enabled"] = json!(true); }));
    s.answer("backdrops:search", &page("w", 3));
    let mut w = open(s, (1280.0, 860.0));
    w.press(Role::Button, "Clear image");
    assert!(w.app.settings.peek().backdrop.image.is_empty());
    assert!(w.on(Role::Toggle, "No background"));
}
