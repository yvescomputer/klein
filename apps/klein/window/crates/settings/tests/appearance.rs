//! Appearance: themes, saved looks, the pet, and what opens from there.

mod common;

use common::*;
use hayai::{Key, Role};
use klein_app::{PresetDialog, SettingsSection as S};
use klein_wire::FakeBridge;
use serde_json::{Value, json};

fn look(w: &mut Value, id: &str, name: &str, theme: &str) {
    let mut b = w["settings"]["backdrop"].clone();
    b["image"] = json!("img");
    b["enabled"] = json!(true);
    w["settings"]["presets"].as_array_mut().unwrap().push(json!({ "id": id, "name": name, "theme": "dark", "colorTheme": theme, "backdrop": b, "pet": "klein:fox" }));
}
fn full() -> Value {
    with(|w| {
        w["settings"]["presets"] = json!([]);
        look(w, "a", "Evening", "nord");
        look(w, "b", "Forest", "everforest");
        w["pets"] = json!([
            { "id": "klein:fox", "source": "klein", "folder": "fox", "name": "Fox", "description": "A fox", "version": 2, "updatedAt": 1 },
            { "id": "codex:cat", "source": "codex", "folder": "cat", "name": "Cat", "description": "", "version": 1, "updatedAt": 1 },
            { "id": "klein:bad", "source": "klein", "folder": "bad", "name": "Bad", "description": "", "version": 1, "updatedAt": 1, "error": "No sheet" },
        ]);
    })
}
fn service_of(ws: &Value) -> FakeBridge {
    let s = service(ws);
    s.answer("backdrops:list", &json!([{ "id": "img", "source": "upload", "resolution": "1x1", "thumb": thumb(40, 120, 60), "savedAt": 1 }]));
    s
}

#[test]
fn a_theme_is_chosen_with_the_pointer_and_the_arrows() {
    let mut w = World::at(service(&workspace()), S::Appearance);
    w.press(Role::Radio, "Nord");
    w.go(300);
    assert_eq!(w.saved()["colorTheme"], json!("nord"));
    assert!(w.on(Role::Radio, "Nord"));
    w.says("Nord only comes in dark.");
    w.key(Key::Right);
    let next = w.app.settings.peek().color_theme.clone();
    assert!(next != "nord" && !next.is_empty());
    w.key(Key::Left);
    assert_eq!(w.app.settings.peek().color_theme, "nord");
}

#[test]
fn a_theme_that_cannot_be_read_says_why_and_cannot_be_chosen() {
    let mut w = World::at(service(&with(|w| w["themes"] = json!([
        { "id": "klein", "name": "Klein", "source": "klein", "light": { "background": "#ffffff", "foreground": "#111111" }, "dark": { "background": "#101010", "foreground": "#eeeeee" } },
        { "id": "omarchy", "name": "Omarchy", "source": "omarchy", "dark": { "background": "#101820", "foreground": "#e0e0e0" }, "following": "tokyo-night" },
        { "id": "custom:x.json", "name": "x.json", "source": "custom", "file": "x.json", "error": "Not JSON" },
    ]))), S::Appearance);
    w.says("Couldn't read");
    w.named(Role::Radio, "Omarchy Follows tokyo-night");
    w.press(Role::Radio, "x.json");
    assert_eq!(w.app.settings.peek().color_theme, "klein");
    w.window.assert_accessible();
}

#[test]
fn a_saved_look_is_put_on_with_a_click() {
    let mut w = World::at(service_of(&full()), S::Appearance);
    w.window.assert_accessible();
    w.press(Role::Toggle, "Evening");
    w.go(300);
    let s = w.app.settings.peek();
    assert_eq!((s.color_theme.as_str(), s.pet.id.as_str(), s.backdrop.image.as_str()), ("nord", "klein:fox", "img"));
    assert!(w.on(Role::Toggle, "Evening") && !w.on(Role::Toggle, "Forest"));
    let sent = w.sent("settings:patch").len();
    w.press(Role::Toggle, "Evening");
    w.go(300);
    assert_eq!(w.sent("settings:patch").len(), sent, "the one that is on has nothing to change");
}

#[test]
fn the_menu_of_a_saved_look_opens_three_ways() {
    let mut w = World::at(service_of(&full()), S::Appearance);
    let card = w.named(Role::Toggle, "Evening");
    card.reveal();
    w.go(300);
    w.window.right_click(card);
    w.go(200);
    w.window.assert_accessible();
    w.press(Role::MenuItem, "Rename\u{2026}");
    assert_eq!(w.app.preset_dialog.peek(), Some(PresetDialog::Rename("a".into())));
    w.app.preset_dialog.set(None);

    card.focus();
    w.key_with(Key::F(10), SHIFT);
    assert!(w.named(Role::MenuItem, "Rename\u{2026}").is_focused(), "from the keyboard it takes the keyboard");
    w.key(Key::Escape);
    assert!(w.find(Role::MenuItem, "Rename\u{2026}").is_none() && w.app.settings_open.peek());

    let over = w.named(Role::Toggle, "Forest");
    w.press_on(over, "Rename or delete Forest");
    w.press(Role::MenuItem, "Delete");
    w.go(400);
    assert_eq!(w.app.settings.peek().presets.iter().map(|p| p.id.clone()).collect::<Vec<_>>(), ["a"]);
    w.press(Role::Button, "Save current");
    assert_eq!(w.app.preset_dialog.peek(), Some(PresetDialog::Save));
}

#[test]
fn a_look_is_updated_to_what_is_on_screen_unless_it_is_that_already() {
    let mut w = World::at(service_of(&full()), S::Appearance);
    let over = w.named(Role::Toggle, "Evening");
    w.press_on(over, "Rename or delete Evening");
    w.press(Role::MenuItem, "Update to current look");
    w.go(400);
    assert_eq!(w.app.settings.peek().presets[0].color_theme, w.app.settings.peek().color_theme);
    let over = w.named(Role::Toggle, "Evening");
    w.press_on(over, "Rename or delete Evening");
    w.says("Already this look");
    assert!(w.off(Role::MenuItem, "Update to current look"));
}

#[test]
fn no_more_looks_than_fit() {
    let w = World::at(service_of(&with(|w| {
        w["settings"]["presets"] = json!([]);
        for i in 0..klein_app::presets::PRESET_LIMIT {
            look(w, &format!("p{i}"), &format!("Look {i}"), "nord");
        }
    })), S::Appearance);
    w.says("You can save up to");
    assert!(w.off(Role::Button, "Save current"));
}

#[test]
fn a_pet_is_chosen_and_set() {
    let mut w = World::at(service_of(&full()), S::Appearance);
    assert!(w.find(Role::Radio, "None No pet").is_none(), "folded at first");
    w.press(Role::Button, "Pet");
    w.press(Role::Radio, "Fox Looks around");
    w.press(Role::Radio, "Large");
    w.press(Role::Switch, "In the chat list");
    w.press(Role::Button, "Per agent");
    w.press(Role::ComboBox, "Codex");
    w.press(Role::ListItem, "Cat");
    w.go(400);
    w.window.assert_accessible();
    let pet = w.app.settings.peek().pet.clone();
    assert_eq!((pet.id.as_str(), pet.size.as_str(), pet.by_provider.get("codex").map(String::as_str)), ("klein:fox", "large", Some("codex:cat")));
    w.press(Role::ComboBox, "Codex");
    w.press(Role::ListItem, "Same as above");
    assert!(w.app.settings.peek().pet.by_provider.is_empty());
    assert!(w.off(Role::Radio, "Bad Can't be shown"));
    w.press(Role::Radio, "None No pet");
    assert!(w.app.settings.peek().pet.id.is_empty());
    w.silent("In the chat list");
}

#[test]
fn removing_a_pet_asks_first_and_says_what_went_wrong() {
    let s = service_of(&full());
    s.hold("pets:remove");
    let mut w = World::at(s, S::Appearance);
    w.press(Role::Button, "Pet");
    assert!(w.find(Role::Button, "Remove Cat").is_none(), "Codex's own stay");
    let over = w.named(Role::Radio, "Fox Looks around");
    w.press_on(over, "Remove Fox");
    assert_eq!(w.app.modals.peek(), 2);
    w.key(Key::Enter);
    w.go(300);
    assert!(w.sent("pets:remove").is_empty(), "Enter cancels what destroys");
    assert_eq!(w.app.modals.peek(), 1);
    let over = w.named(Role::Radio, "Fox Looks around");
    w.press_on(over, "Remove Fox");
    w.press(Role::Button, "Move to Trash");
    w.refuse("pets:remove", "The trash is full.");
    w.says("The trash is full.");
}

#[test]
fn a_pet_from_a_file_becomes_the_pet() {
    let s = service_of(&full());
    s.hold("pets:import");
    let mut w = World::at(s, S::Appearance);
    w.press(Role::Button, "Pet");
    w.press(Role::Button, "Add from file\u{2026}");
    w.refuse("pets:import", "That is not a pet.");
    w.says("That is not a pet.");
    w.press(Role::Button, "Add from file\u{2026}");
    w.silent("That is not a pet.");
    w.allow("pets:import", &json!("codex:cat"));
    assert_eq!(w.app.settings.peek().pet.id, "codex:cat");
}

#[test]
fn a_new_pet_is_asked_for_with_ctrl_enter_once() {
    let s = service_of(&full());
    s.hold("pets:hatch");
    let mut w = World::at(s, S::Appearance);
    w.press(Role::Button, "Pet");
    w.press(Role::Button, "Create with Claude\u{2026}");
    w.window.assert_accessible();
    assert!(w.named(Role::TextInput, "Name").is_focused() && w.app.modals.peek() == 2);
    w.window.type_text("Biscuit");
    w.key(Key::Tab);
    w.window.type_text("a sleepy capybara");
    w.key(Key::Enter);
    assert!(w.app.hatch_open.peek(), "Enter is a new line");
    w.window.key_with(Key::Enter, CTRL);
    w.window.key_with(Key::Enter, CTRL);
    w.go(300);
    assert!(!w.app.hatch_open.peek());
    assert_eq!(w.sent("pets:hatch").len(), 1);
}

#[test]
fn the_right_button_in_a_field_offers_what_can_be_done_with_its_text() {
    let mut w = World::at(service_of(&full()), S::Appearance);
    for (field, open) in [("Search settings", false), ("Name", true)] {
        w.app.hatch_open.set(open);
        w.go(500);
        let f = w.named(Role::TextInput, field);
        w.window.click(f);
        w.window.type_text("fox");
        // On the words, as a click beside them lets go of what is selected.
        let b = f.bounds();
        w.right_click_at(b.x + 16.0, b.y + b.h / 2.0);
        assert!(w.off(Role::MenuItem, "Cut") && !w.off(Role::MenuItem, "Paste"));
        w.press(Role::MenuItem, "Select All");
        // On the words, as a click beside them lets go of what is selected.
        let b = f.bounds();
        w.right_click_at(b.x + 16.0, b.y + b.h / 2.0);
        w.press(Role::MenuItem, "Cut");
        assert_eq!((w.window.clipboard.as_str(), f.editing().buffer().peek().to_string()), ("fox", String::new()));
        // On the words, as a click beside them lets go of what is selected.
        let b = f.bounds();
        w.right_click_at(b.x + 16.0, b.y + b.h / 2.0);
        w.press(Role::MenuItem, "Paste");
        assert_eq!(f.editing().buffer().peek().to_string(), "fox");
    }
}

#[test]
fn a_background_is_chosen_from_here_and_turned_off_here() {
    let mut w = World::at(service(&with(|w| { w["settings"]["backdrop"]["image"] = json!("img"); w["settings"]["backdrop"]["enabled"] = json!(true); })), S::Appearance);
    assert!(w.on(Role::Switch, "Background"));
    w.press(Role::Switch, "Background");
    w.go(800);
    assert_eq!(w.saved()["backdrop"], json!({ "enabled": false }));
    w.press(Role::Button, "Change background");
    assert!(w.app.backgrounds_open.peek() && w.app.modals.peek() == 2);
    w.key(Key::Escape);
    w.go(300);
    assert!(!w.app.backgrounds_open.peek() && w.app.settings_open.peek());
}
