//! The Changes tab: reading, staging, discarding, committing, pushing and pull requests.

mod common;

use common::*;
use hayai::{Key, Mods, Role};
use klein_model::panel_surfaces::{PanelAction, SingletonKind::*};
use serde_json::{Value, json};

fn open() -> World {
    let mut world = World::panel(repository());
    world.show(Review);
    world
}

#[test]
fn lists_what_is_changed_and_opens_a_diff() {
    let mut world = open();
    assert!(world.says("2 changed files") && world.says("+2"));
    world.window.assert_accessible();
    let row = world.named(Role::Button).into_iter().find(|name| name.starts_with("src/fetch.ts")).unwrap();
    assert!(!world.says("const a = 2;"));
    world.press(Role::Button, &row);
    assert!(world.says("const a = 2;"));
    world.press(Role::Button, &row);
    assert!(!world.says("const a = 2;"));
    // A click on the file's own mark opens it in the editor.
    world.press(Role::Button, "Refresh");
    assert!(world.service.heard_on("git:status").len() >= 2);
}

#[test]
fn stages_and_unstages_one_file_or_all() {
    let mut world = open();
    world.press(Role::Checkbox, "Unstage src/fetch.ts");
    let said = world.last("git:stage");
    assert!(said.contains("src/fetch.ts") && said.contains("false") && !said.contains("src/new.ts"), "{said}");
    world.press(Role::Checkbox, "Stage src/new.ts");
    assert!(world.last("git:stage").contains("src/new.ts") && world.last("git:stage").contains("true"));
    world.press(Role::Button, "Stage all");
    let said = world.last("git:stage");
    assert!(said.contains("src/fetch.ts") && said.contains("src/new.ts") && said.contains("true"), "{said}");
}

#[test]
fn asks_before_it_discards() {
    let mut world = open();
    world.press(Role::Button, "Discard all");
    assert!(world.says("1 changed file goes back to its last committed version, and 1 new file is deleted. This can't be undone."));
    assert!(world.app.modals.peek() > 0);
    world.key(Key::Escape);
    world.go(400);
    assert_eq!(world.app.modals.peek(), 0);
    assert!(world.service.heard_on("git:discard").is_empty());
    world.press(Role::Button, "Discard all");
    world.press(Role::Button, "Discard");
    assert!(world.last("git:discard").contains("src/new.ts"));
}

#[test]
fn commits_with_the_keyboard_and_says_so() {
    let mut world = open();
    let field = world.el(Role::TextInput, "Commit message for staged changes");
    world.window.click(field);
    world.types("Wait longer");
    world.key(Key::Enter);
    assert!(world.service.heard_on("git:commit").is_empty());
    world.window.key_with(Key::Enter, Mods { ctrl: true, ..Mods::default() });
    world.go(300);
    assert!(world.last("git:commit").contains("Wait longer"), "{}", world.last("git:commit"));
    assert!(world.says("Committed."));
    assert!(world.el(Role::TextInput, "Commit message for staged changes").editing().buffer().text().is_empty());
    // It doesn't stay.
    world.go(6_500);
    assert!(!world.says("Committed."));
}

#[test]
fn a_failure_stays_until_it_is_put_away_and_keeps_the_message() {
    let mut world = open();
    world.service.fail_once("git:commit", "The hook said no.");
    let field = world.el(Role::TextInput, "Commit message for staged changes");
    world.window.click(field);
    world.types("Try");
    world.press(Role::Button, "Commit staged");
    assert!(world.says("The hook said no."));
    world.window.assert_accessible();
    world.go(8_000);
    assert!(world.says("The hook said no."));
    world.press(Role::Button, "Dismiss");
    assert!(!world.says("The hook said no."));
    assert_eq!(world.el(Role::TextInput, "Commit message for staged changes").editing().buffer().text(), "Try");
}

#[test]
fn pushes_and_opens_a_pull_request() {
    let mut world = open();
    world.service.answer("git:push", &"origin/main").answer("git:pr", &json!({ "url": "https://github.com/a/b/pull/12", "existed": false }));
    world.press(Role::Button, "Push");
    assert!(world.says("Pushed origin/main."));
    world.press(Role::Button, "Create PR");
    world.window.assert_accessible();
    world.types("Better fetch");
    world.key(Key::Escape);
    world.go(300);
    assert!(world.window.find_role(Role::TextInput, "Pull request title").is_none());
    // What was typed is there when it opens again.
    world.press(Role::Button, "Create PR");
    assert_eq!(world.el(Role::TextInput, "Pull request title").editing().buffer().text(), "Better fetch");
    world.press(Role::Button, "Create pull request");
    world.go(300);
    assert!(world.last("git:pr").contains("Better fetch"));
    world.el(Role::Link, "pull request #12");
    // A link to click stays.
    world.go(8_000);
    world.el(Role::Link, "pull request #12");
}

#[test]
fn says_what_it_cannot_show() {
    let world_of = |status: Value| {
        let service = repository();
        service.answer("git:status", &status);
        let mut world = World::panel(service);
        world.show(Review);
        world
    };
    let plain = |more: Value| {
        let mut all = json!({ "isRepo": true, "files": [], "canCreatePr": false });
        all.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        all
    };
    assert!(world_of(plain(json!({ "isRepo": false }))).says("No Git repository."));
    assert!(world_of(plain(json!({ "isRepo": false, "gitMissing": true }))).says("Install Git"));

    let service = repository();
    service.answer("git:status", &plain(json!({ "branch": "main" }))).answer("git:diff", &json!([]));
    let mut world = World::panel(service);
    world.show(Review);
    assert!(world.says("No changes"));
    assert!(world.window.semantics(world.el(Role::Button, "Push")).disabled);

    let mut world = World::panel(repository());
    world.go(500);
    world.service.hold("git:status");
    world.show(Review);
    while world.refuse("git:status", "The folder is gone.") {}
    world.go(100);
    assert!(world.says("The folder is gone."));
    world.press(Role::Button, "Try again");
    while world.allow("git:status", &plain(json!({ "branch": "main" }))) {}
    world.go(100);
    assert!(!world.says("The folder is gone."));

    // Files are listed without their diffs when those can't be read.
    let service = repository();
    service.fail_once("git:diff", "too large");
    let mut world = World::panel(service);
    world.show(Review);
    assert!(world.says("Couldn't read the diff: too large") && world.says("2 changed files"));
}

#[test]
fn an_answer_after_the_tab_is_gone_changes_nothing() {
    let service = repository();
    service.hold("git:status");
    let mut world = World::panel(service);
    world.show(Review);
    assert!(world.says("Reading changes\u{2026}"));
    world.act(PanelAction::CloseSurface("review".to_owned()));
    world.allow("git:status", &json!({ "isRepo": true, "files": [], "canCreatePr": false }));
    world.go(400);
}
