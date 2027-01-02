//! Chats that don't work in the folder itself: in a worktree here, in one on another computer, or in a folder there.

mod common;

use common::*;
use hayai::{Key, Role};
use klein_model::panel_surfaces::SingletonKind::*;
use klein_wire::{FakeBridge, FileLinkAction, MachineSnapshot, Payload, WorkspaceLink, WorkspaceLinkUndo};
use serde_json::{Value, json};

/// The chat in front works right in a folder of another computer.
fn there() -> FakeBridge {
    let mut start = workspace();
    start["connections"] = json!([machine("local", "studio", "connected"), machine("box", "Workshop", "connected")]);
    start["chats"][0]["connectionId"] = json!("box");
    start["layout"]["tabs"][0]["connectionId"] = json!("box");
    let service = service(&start);
    service.answer("git:branch", &Value::Null).answer("run:live", &json!([]));
    service.answer_with("machines:call", |args| {
        let (method, path) = (args.values[0].as_str().unwrap_or_default(), args.values[1]["path"].as_str().unwrap_or_default().to_owned());
        let answer = match (method, path.as_str()) {
            ("files", "") => json!({ "entries": [{ "name": "src", "folder": true }, { "name": "README.md", "folder": false }], "truncated": false }),
            ("files", "empty") => json!({ "entries": [], "truncated": false }),
            ("files", _) => json!({ "entries": [{ "name": "main.rs", "folder": false }], "truncated": true }),
            ("file", _) => json!({ "size": 12, "text": "fn main() {}", "truncated": false }),
            ("download", _) => json!("/home/you/main.rs"),
            _ => Value::Null,
        };
        Ok(Payload::of(&answer))
    });
    service
}

#[test]
fn browses_a_folder_on_another_computer() {
    let mut world = World::panel(there());
    world.show(Files);
    assert_eq!(world.named(Role::ListItem), ["src, folder", "README.md, file"]);
    assert!(world.says("Symbolic links and common credential files are hidden."));
    world.window.assert_accessible();
    world.press(Role::ListItem, "src, folder");
    assert_eq!(world.named(Role::ListItem), ["main.rs, file"]);
    assert!(world.says("/src") && world.says("Showing the first 1,500 items."));
    world.press(Role::ListItem, "main.rs, file");
    assert!(world.says("fn main() {}") && world.says("/src/main.rs"));
    world.window.assert_accessible();
    world.press(Role::Button, "Save as\u{2026}");
    assert!(world.says("Saved /home/you/main.rs"));
    world.press(Role::Button, "Close file preview");
    // Back in the folder the row it came from has the keyboard.
    assert_eq!(world.window.focused(), Some(world.el(Role::ListItem, "main.rs, file")));
    world.press(Role::Button, "Go up a folder");
    assert_eq!(world.window.focused(), Some(world.el(Role::ListItem, "src, folder")));
    world.key(Key::Down);
    assert_eq!(world.window.focused(), Some(world.el(Role::ListItem, "README.md, file")));
    assert!(world.window.semantics(world.el(Role::Button, "Go up a folder")).disabled);
}

/// As `remote-file-links.test.tsx`.
#[test]
fn shows_the_file_a_link_asked_for_then_its_folder_and_says_when_it_is_outside_the_chats() {
    let mut world = World::panel(there());
    let asked = |world: &World| world.service.heard_on("machines:call").iter().map(|call| format!("{} {}", call[0].as_str().unwrap(), call[1]["path"].as_str().unwrap_or_default())).filter(|call| call.starts_with("file")).collect::<Vec<_>>();
    world.app.open_file("t1", Some("src/deep/main.rs:3"), Some(&FileLinkAction::Open));
    world.go(300);
    assert_eq!(asked(&world), ["file src/deep/main.rs"], "the folder was never asked for");
    assert_eq!(world.app.remote_file.peek(), None);
    assert!(world.says("fn main() {}") && world.says("/src/deep/main.rs"));
    world.press(Role::Button, "Close file preview");
    assert_eq!(asked(&world).last().unwrap(), "files src/deep");
    // One more link while the panel is open.
    world.app.open_file("t1", Some("README.md"), Some(&FileLinkAction::Open));
    world.go(300);
    assert_eq!(asked(&world)[2..], ["file README.md"]);
    world.app.open_file("t1", Some("/tmp/report.md"), Some(&FileLinkAction::Open));
    world.go(300);
    assert_eq!(asked(&world).len(), 3);
    assert!(world.says("This file is outside the chat's folder") && world.says("/tmp/report.md") && !world.says("//tmp"));
    world.window.assert_accessible();
}

#[test]
fn says_that_changes_there_cannot_be_read() {
    let mut world = World::panel(there());
    world.show(Review);
    assert!(world.says("This chat works right in its folder on Workshop."));
    world.window.assert_accessible();
}

fn link(undo: bool) -> Value {
    let mut link = WorkspaceLink { id: "w1".to_owned(), connection_id: "box".to_owned(), origin_cwd: "/home/you/atlas".to_owned(), ..Default::default() };
    link.workspace.branch = "klein/retry".to_owned();
    link.undo = undo.then(|| WorkspaceLinkUndo { from: "b".to_owned(), to: "a".to_owned(), ..Default::default() });
    json!(MachineSnapshot { workspaces: vec![link], ..Default::default() })
}

/// The chat in front works in a worktree on another computer.
fn copied(conflicts: Value) -> World {
    let mut start = workspace();
    let execution = json!({ "id": "w1", "cwd": "/srv/w1", "connectionId": "box", "workspaceId": "w1" });
    start["chats"][0]["execution"] = execution.clone();
    let service = repository();
    service.answer("app:bootstrap", &start).answer("chats:list", &start["chats"]);
    service.answer_with("session:start", move |args| {
        let mut started = started(&args.values[0]);
        if args.values[0]["chatId"] == "c1" {
            started["execution"] = execution.clone();
        }
        Ok(Payload::of(&started))
    });
    service.answer_with("machines:call", move |args| {
        let answer = match args.values[0].as_str().unwrap_or_default() {
            "snapshot" => link(true),
            "review" => json!({
                "from": "a", "to": "b", "files": ["src/a.rs"], "conflicts": conflicts, "patch": "", "truncated": false, "commits": ["Try it"],
                "rows": [{ "path": "src/a.rs", "status": "modified", "additions": 3, "deletions": 0, "patch": "@@ -1 +1,3 @@\n+a\n+b\n+c" }],
            }),
            "apply" => json!({ "conflicts": [] }),
            _ => Value::Null,
        };
        Ok(Payload::of(&answer))
    });
    let mut world = World::panel(service);
    world.show(Review);
    world
}

#[test]
fn brings_the_changes_of_a_worktree_elsewhere_here() {
    let mut world = copied(json!([]));
    assert!(world.says("klein/retry") && world.says("1 changed file") && world.says("Try it"), "{}", world.window.tree());
    world.window.assert_accessible();
    world.press(Role::Button, "src/a.rs +3");
    assert!(world.says("a\nb\nc"));
    world.press(Role::Button, "Apply here");
    assert!(world.says("Applied to /home/you/atlas."), "{}", world.window.tree());
    world.press(Role::Button, "Undo");
    assert!(world.says("Undone."));
    let asked = world.service.heard_on("machines:call");
    let undone = asked.iter().rfind(|args| args[0] == "apply").unwrap();
    assert_eq!((&undone[1]["from"], &undone[1]["undo"]), (&json!("b"), &json!(true)));
}

#[test]
fn leaves_what_changed_in_both_places() {
    let world = copied(json!(["src/a.rs"]));
    assert!(world.says("src/a.rs changed in both places. Resolve it before applying."));
    assert!(world.window.semantics(world.el(Role::Button, "Apply here")).disabled);
    world.window.assert_accessible();
}

/// The chat in front works in a worktree of its own here.
fn worktree(preview: Value) -> World {
    let mut start = workspace();
    let worktree = json!({ "path": "/home/you/wt/retry", "branch": "klein/retry", "base": "main" });
    start["chats"][0]["worktree"] = worktree.clone();
    let service = repository();
    service.answer("app:bootstrap", &start).answer("chats:list", &start["chats"]);
    service.answer_with("session:start", move |args| {
        let mut started = started(&args.values[0]);
        if args.values[0]["chatId"] == "c1" {
            started["worktree"] = worktree.clone();
        }
        Ok(Payload::of(&started))
    });
    service.answer("git:merge-preview", &preview).answer("git:merge-worktree", &"Merged klein/retry into main.");
    let mut world = World::panel(service);
    world.show(Review);
    world
}
fn preview(state: &str, conflicts: Value) -> Value {
    json!({
        "branch": "klein/retry", "base": "main", "ahead": 2, "behind": 1, "omitted": 3, "state": state, "dirty": false,
        "conflictCount": conflicts.as_array().unwrap().len(), "conflicts": conflicts,
        "commits": [
            { "hash": "a1b2c3d4e5", "subject": "Wait longer", "author": "Ada", "at": 1_699_999_000, "lane": "branch" },
            { "hash": "b1b2c3d4e5", "subject": "Raise the timeout", "author": "Grace", "at": 1_699_998_000, "lane": "base" },
        ],
    })
}

#[test]
fn merges_a_worktree_that_is_ready() {
    let mut world = worktree(preview("clean", json!([])));
    assert!(world.says("Wait longer"), "{}", world.window.tree());
    world.window.assert_accessible();
    world.press(Role::Button, "Merge into main");
    assert_eq!(world.service.heard_on("git:merge-worktree").len(), 1);
    assert!(world.says("Merged klein/retry into main."));
}

#[test]
fn shows_what_a_merge_runs_into_and_asks_the_agent() {
    let mut world = worktree(preview("conflict", json!([{ "path": "src/a.rs", "author": "Grace", "patch": "@@ -1 +1 @@\n-one\n+two" }])));
    assert!(world.says("1 conflict with main"), "{}", world.window.tree());
    let row = world.named(Role::Button).into_iter().find(|name| name.starts_with("a.rs")).unwrap();
    world.press(Role::Button, &row);
    assert!(!world.says("Against main"));
    world.press(Role::Button, &row);
    assert!(world.says("Against main") && world.says("two"));
    world.window.assert_accessible();
    world.press(Role::Button, "Resolve conflicts");
    // It is written into the message, to be read before it is sent.
    assert!(world.front().prefill.as_ref().is_some_and(|prefill| prefill.text.contains("src/a.rs")));
}

#[test]
fn offers_the_merge_when_git_cannot_say_more() {
    let service = json!(null);
    let world = worktree(service);
    assert!(world.says("Worktree on klein/retry, cut from main"), "{}", world.window.tree());
    world.window.assert_accessible();
}

#[test]
fn save_failure_keeps_the_remote_preview_and_retry_clears_the_error() {
    let mut world = World::panel(there());
    world.show(Files);
    world.press(Role::ListItem, "src, folder");
    world.press(Role::ListItem, "main.rs, file");
    world.service.fail_once("machines:call", "Could not save the file.");
    world.press(Role::Button, "Save as…");
    assert!(world.says("Could not save the file."));
    assert!(world.says("fn main() {}"));
    world.press(Role::Button, "Save as…");
    assert!(!world.says("Could not save the file."));
    assert!(world.says("Saved /home/you/main.rs"));
    world.window.assert_accessible();
}

#[test]
fn save_reply_after_following_another_link_cannot_replace_its_preview() {
    let mut world = World::panel(there());
    world.app.open_file("t1", Some("src/main.rs"), Some(&FileLinkAction::Open));
    world.go(300);
    world.service.hold("machines:call");
    world.press(Role::Button, "Save as…");
    world.app.open_file("t1", Some("README.md"), Some(&FileLinkAction::Open));
    world.go(300);
    assert!(world.refuse("machines:call", "Could not save main.rs."));
    assert!(world.allow("machines:call", &json!({ "size": 5, "text": "Atlas", "truncated": false })));
    world.go(300);
    assert!(!world.says("Could not save main.rs."));
    assert!(world.says("Atlas") && world.says("/README.md"));
}
