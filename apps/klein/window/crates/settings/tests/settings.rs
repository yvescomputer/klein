//! The dialog itself: opening and closing, its search, how a change is saved, and every page for a screen reader.

mod common;

use common::*;
use hayai::{Key, Role};
use klein_app::SettingsSection as S;
use klein_wire::ProviderId;
use serde_json::json;

const ALL: [(S, &str); 11] = [
    (S::General, "General"), (S::Appearance, "Appearance"), (S::Chats, "Chats"), (S::Archived, "Archived chats"), (S::Accounts, "Accounts"), (S::Models, "Models"), (S::Tools, "Tools and MCP"),
    (S::Machines, "Machines"), (S::Computer, "Computer use"), (S::Usage, "Usage"), (S::Help, "Help and about"),
];

fn page(w: &World) -> String {
    w.all(Role::Heading)[0].name.clone()
}
fn listed(w: &World) -> Vec<String> {
    w.all(Role::Button).into_iter().filter(|f| f.bounds.w > 180.0 && f.bounds.x < 200.0 && ALL.iter().any(|a| a.1 == f.name)).map(|f| f.name).collect()
}
fn search(w: &mut World, s: &str) {
    w.write("Search settings", s);
    w.go(300);
}

#[test]
fn escape_and_the_cross_close_it_and_it_counts_as_a_dialog() {
    let mut w = World::at(service(&workspace()), S::General);
    assert_eq!((w.app.settings_open.peek(), w.app.modals.peek()), (true, 1));
    w.key(Key::Escape);
    w.go(400);
    assert_eq!((w.app.settings_open.peek(), w.app.modals.peek(), w.all(Role::Dialog).len()), (false, 0, 0));
    let mut w = w.opened(S::Help);
    assert_eq!(page(&w), "Help and about");
    w.press(Role::Button, "Close settings");
    assert!(!w.app.settings_open.peek() && w.app.modals.peek() == 0);
}

#[test]
fn the_list_leads_to_every_page_and_all_of_them_can_be_read_out() {
    for size in [(1280.0, 860.0), (720.0, 520.0), (560.0, 520.0)] {
        let mut w = World::of(service(&workspace()), size).opened(S::General);
        for (section, name) in ALL {
            if size.0 > 620.0 {
                w.press(Role::Button, name);
            } else {
                // There the list is a field to choose from.
                w.press(Role::ComboBox, "Settings section");
                w.press(Role::ListItem, name);
            }
            assert_eq!(w.app.settings_target.peek().section(), section, "{size:?}");
            if size.0 > 620.0 {
                assert_eq!(page(&w), name, "{size:?}");
            }
            w.window.assert_accessible();
            let dialog = w.all(Role::Dialog)[0].bounds;
            assert!(dialog.x >= 0.0 && dialog.x + dialog.w <= size.0 && dialog.y + dialog.h <= size.1, "{size:?} {dialog:?}");
        }
    }
}

#[test]
fn a_word_leads_to_the_page_that_fits_best_and_enter_goes_through_what_was_found() {
    let mut w = World::at(service(&workspace()), S::General);
    search(&mut w, "vim");
    assert_eq!((page(&w), listed(&w)), ("Chats".into(), vec!["Chats".to_string()]));
    w.says("1 of ");
    // The one word on one page: the next after the last is the first.
    w.key(Key::Enter);
    assert_eq!(page(&w), "Chats");
    w.press(Role::Button, "Clear search");
    assert_eq!((listed(&w).len(), page(&w)), (11, "Chats".into()));
    assert!(w.named(Role::TextInput, "Search settings").is_focused());

    search(&mut w, "chat");
    let (first, all) = (page(&w), listed(&w));
    assert!(all.len() > 3, "{all:?}");
    let mut seen = vec![first.clone()];
    for _ in 0..200 {
        w.key(Key::Enter);
        if *seen.last().unwrap() != page(&w) {
            seen.push(page(&w));
        }
        if seen.len() > 1 && page(&w) == first {
            break;
        }
    }
    assert!(seen.len() >= all.len(), "{seen:?} of {all:?}");
    // Back to where that came from.
    w.key_with(Key::Enter, SHIFT);
    assert_eq!(page(&w), seen[seen.len() - 2]);
}

#[test]
fn the_arrows_beside_the_count_do_the_same() {
    let mut w = World::at(service(&workspace()), S::General);
    search(&mut w, "notif");
    w.says("1 of ");
    w.press(Role::Button, "Next match");
    w.says("2 of ");
    w.press(Role::Button, "Previous match");
    w.says("1 of ");
}

#[test]
fn escape_empties_the_search_before_it_closes() {
    let mut w = World::at(service(&workspace()), S::General);
    search(&mut w, "zzzz");
    w.says("No matches");
    assert_eq!(listed(&w).len(), 11, "nothing found leaves the list as it was");
    assert!(w.off(Role::Button, "Next match") && !w.off(Role::Button, "Clear search"));
    w.key(Key::Escape);
    w.silent("No matches");
    assert!(w.app.settings_open.peek());
    w.key(Key::Escape);
    w.go(300);
    assert!(!w.app.settings_open.peek());
}

#[test]
fn ctrl_f_goes_to_the_search_and_what_is_there_gets_replaced() {
    let mut w = World::at(service(&workspace()), S::Chats);
    search(&mut w, "vim");
    w.named(Role::Switch, "Vim mode").focus();
    w.key_with(Key::Char('f'), CTRL);
    w.window.type_text("pet");
    w.go(300);
    assert_eq!(page(&w), "Appearance");
}

#[test]
fn a_match_in_a_folded_part_opens_it() {
    let mut w = World::at(service(&workspace()), S::General);
    search(&mut w, "pin or unpin");
    assert_eq!(page(&w), "Help and about");
    w.go(400);
    w.says("Pin or unpin this chat");
    let (row, dialog) = (w.window.get("Pin or unpin this chat").bounds(), w.all(Role::Dialog)[0].bounds);
    assert!(row.y > dialog.y + 60.0 && row.y + row.h < dialog.y + dialog.h, "{row:?}");
}

#[test]
fn being_sent_to_an_account_forgets_the_search() {
    let mut w = World::at(service(&workspace()), S::General);
    search(&mut w, "vim");
    assert_eq!(listed(&w).len(), 1);
    w.app.open_accounts(Some(&ProviderId::Claude));
    w.go(500);
    assert_eq!((page(&w), listed(&w).len()), ("Accounts".into(), 11));
}

/// A computer paired with this one, and a terminal that only fills its place.
fn with_workshop() -> World {
    let s = service(&with(|w| w["connections"].as_array_mut().unwrap().push(json!({ "id": "r1", "kind": "remote", "label": "workshop", "url": "https://workshop:7443", "status": "connected" }))));
    s.answer("machines:call", &json!({ "machines": [{ "connection": { "id": "local", "kind": "local", "label": "studio", "status": "connected" } }] }));
    World::at(s, S::Machines)
}

#[test]
fn a_terminal_fills_the_page_and_then_the_window() {
    let mut w = with_workshop();
    klein_machines::draw_terminals_with(|_, place| {
        let (expanded, close) = (place.expanded, place.close);
        hayai::col().grow().role(Role::Group).label("Console").children([
            klein_kit::Button::new("Expand").on_click(move || expanded.set(true)).el(),
            klein_kit::Button::new("Leave").on_click(move || close()).el(),
        ])
    });
    w.press(Role::Button, "Open terminal");
    let (dialog, console) = (w.all(Role::Dialog)[0].bounds, w.named(Role::Group, "Console").bounds());
    // Under the title and over the room below the page.
    assert!((console.h - (dialog.h - 60.0 - 8.0 - 32.0)).abs() < 1.0, "{console:?} in {dialog:?}");
    w.press(Role::Button, "Expand");
    let (dialog, console) = (w.all(Role::Dialog)[0].bounds, w.named(Role::Group, "Console").bounds());
    assert!(dialog.w > 1180.0 && dialog.h > 780.0, "{dialog:?}");
    assert!((console.x - dialog.x - 24.0).abs() < 1.0 && (console.y - dialog.y - 24.0).abs() < 1.0 && (console.h - dialog.h + 48.0).abs() < 1.0, "{console:?} in {dialog:?}");
    assert!(w.find(Role::Button, "General").is_none() && w.find(Role::Button, "Close settings").is_none());
    w.press(Role::Button, "Leave");
    assert!(w.all(Role::Dialog)[0].bounds.w <= 940.0);
    w.says("This computer");
    assert_eq!(page(&w), "Machines");
}

#[test]
fn a_search_for_what_adding_a_computer_asks_shows_its_fields() {
    let mut w = with_workshop();
    let before = w.all(Role::TextInput).len();
    search(&mut w, "certificate");
    assert!(w.all(Role::TextInput).len() > before, "{}", w.window.tree());
}

#[test]
fn a_change_is_on_screen_at_once_and_saved_a_moment_later() {
    let mut w = World::at(service(&workspace()), S::Chats);
    assert!(!w.on(Role::Switch, "Vim mode"));
    let s = w.named(Role::Switch, "Vim mode");
    s.reveal();
    w.go(300);
    w.window.click(s);
    w.go(20);
    assert!(w.on(Role::Switch, "Vim mode") && w.app.settings.peek().composer_vim_mode);
    assert!(w.sent("settings:patch").is_empty());
    let other = w.named(Role::Switch, "Mask swear words before sending");
    w.window.click(other);
    w.go(400);
    assert_eq!(w.sent("settings:patch").len(), 1, "two changes in a row are one save");
    assert_eq!(w.saved(), json!({ "composerVimMode": true, "censorSwearWords": false }));
}

#[test]
fn a_save_that_fails_says_so_on_every_page_and_goes_with_the_next() {
    let s = service(&workspace());
    s.fail_once("settings:patch", "The disk is full");
    let mut w = World::at(s, S::Chats);
    w.press(Role::Switch, "Vim mode");
    w.go(400);
    w.says("Couldn't save: The disk is full");
    w.app.open_settings_at(S::General);
    w.go(400);
    w.says("Couldn't save: The disk is full");
    w.press(Role::Switch, "Notify when chats finish");
    w.go(500);
    w.silent("Couldn't save");
    let last = w.sent("settings:patch").pop().unwrap();
    assert_eq!(last[0]["composerVimMode"], json!(true));
    assert!(last[0].get("notifyFinished").is_some());
}

#[test]
fn whoever_controls_this_computer_is_named_and_can_be_stopped() {
    let s = service(&with(|w| w["remote"] = json!({ "enabled": true, "controllers": [
        { "id": "r1", "device": "Ada's iPhone", "viewOnly": true }, { "id": "r2", "device": "laptop", "through": "studio", "viewOnly": false },
    ] })));
    s.answer("remote:stop", &json!(null));
    let mut w = World::at(s, S::Usage);
    w.says("Ada's iPhone is watching this computer");
    w.says("laptop is controlling studio");
    w.press(Role::Button, "Stop");
    assert_eq!(w.sent("remote:stop"), vec![vec![json!({ "id": "r1" })]]);
}

#[test]
fn the_page_under_it_scrolls_and_starts_over_with_each_section() {
    let mut w = World::of(service(&workspace()), (720.0, 520.0)).opened(S::Chats);
    w.named(Role::Switch, "Composer suggestions").reveal();
    w.go(300);
    let low = w.named(Role::Switch, "Composer suggestions").bounds();
    assert!(low.y + low.h < 520.0);
    w.app.open_settings_at(S::General);
    w.go(400);
    w.app.open_settings_at(S::Chats);
    w.go(400);
    assert!(w.named(Role::Switch, "Composer suggestions").bounds().y > low.y);
}

#[test]
fn a_page_chosen_with_the_keyboard_has_the_keyboard() {
    let mut w = World::at(service(&workspace()), S::General);
    let chats = w.named(Role::Button, "Chats");
    chats.focus();
    w.go(60);
    w.key(Key::Enter);
    w.go(100);
    assert_eq!(page(&w), "Chats");
    assert!(!chats.is_focused(), "it stays on the list");
    w.press(Role::Button, "Appearance");
    assert!(w.named(Role::Button, "Appearance").is_focused(), "the pointer took the keyboard away");
}
