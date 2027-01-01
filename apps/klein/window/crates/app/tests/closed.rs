//! `closed-chats.test.tsx`, `old-workflow-tabs.test.tsx` and `setup-return.test.tsx`: chats put away and what comes
//! back, over a service that keeps them.

mod common;

use std::sync::{Arc, Mutex};

use common::*;
use klein_app::{Keep, SendHow};
use klein_model::sidebar_shelves::SHELF_KEY;
use klein_wire::{FakeBridge, MenuCommand, Payload, ProviderId, TabStatus};
use serde_json::{Value, json};

#[derive(Default)]
struct Kept {
    chats: Vec<Value>,
    projects: Vec<Value>,
    removed: Vec<Value>,
    clock: f64,
}

/// What the service keeps, as its tests' stand-in does.
#[derive(Clone, Default)]
struct Store(Arc<Mutex<Kept>>);

fn mark(chat: &mut Value, at: Option<f64>) {
    let chat = chat.as_object_mut().unwrap();
    chat.remove("archived");
    chat.remove("archivedAt");
    if let Some(at) = at {
        chat.insert("archived".to_owned(), json!(true));
        chat.insert("archivedAt".to_owned(), json!(at));
    }
}

impl Store {
    fn new(chats: Vec<Value>) -> Self {
        let projects = vec![project("here", "here"), project("there", "there")];
        Self(Arc::new(Mutex::new(Kept {
            chats,
            projects,
            removed: Vec::new(),
            clock: 1e13,
        })))
    }

    fn archive(&self, id: &str, archived: bool) {
        let mut kept = self.0.lock().unwrap();
        kept.clock += 1.0;
        let at = archived.then_some(kept.clock);
        for chat in kept.chats.iter_mut().filter(|chat| chat["id"] == id) {
            mark(chat, at);
        }
    }

    fn away(&self) -> Vec<String> {
        let kept = self.0.lock().unwrap();
        let mut ids: Vec<String> = kept
            .chats
            .iter()
            .filter(|chat| chat["archived"] == true)
            .map(|chat| chat["id"].as_str().unwrap().to_owned())
            .collect();
        ids.sort();
        ids
    }

    fn workspace(&self, layout: Value) -> Value {
        let kept = self.0.lock().unwrap();
        let mut all = workspace();
        all["chats"] = json!(kept.chats);
        all["projects"] = json!(kept.projects);
        all["removedProjects"] = json!(kept.removed);
        all["layout"] = layout;
        all
    }

    fn service(&self, workspace: &Value) -> FakeBridge {
        let service = service(workspace);
        let to = self.clone();
        service.answer_with("chats:list", move |_| {
            Ok(Payload::of(&to.0.lock().unwrap().chats))
        });
        let to = self.clone();
        service.answer_with("chats:archive", move |args| {
            to.archive(
                args.values[0]["id"].as_str().unwrap(),
                args.values[0]["archived"] == true,
            );
            Ok(Payload::of(&Value::Null))
        });
        let to = self.clone();
        service.answer_with("chats:delete", move |args| {
            to.0.lock()
                .unwrap()
                .chats
                .retain(|chat| chat["id"] != args.values[0]["id"]);
            Ok(Payload::of(&json!([])))
        });
        let to = self.clone();
        service.answer_with("projects:delete", move |args| {
            let mut kept = to.0.lock().unwrap();
            kept.clock += 1.0;
            let (at, id) = (kept.clock, args.values[0]["id"].clone());
            let project = kept
                .projects
                .iter()
                .find(|project| project["id"] == id)
                .unwrap()
                .clone();
            kept.removed
                .push(json!({ "project": project, "removedAt": at }));
            kept.projects.retain(|project| project["id"] != id);
            for chat in kept
                .chats
                .iter_mut()
                .filter(|chat| chat["projectId"] == id && chat["archived"] != true)
            {
                mark(chat, Some(at));
            }
            Ok(Payload::of(&Value::Null))
        });
        let to = self.clone();
        service.answer_with("projects:restore", move |args| {
            let mut kept = to.0.lock().unwrap();
            let id = args.values[0]["id"].clone();
            let Some(at) = kept
                .removed
                .iter()
                .position(|entry| entry["project"]["id"] == id)
            else {
                return Ok(Payload::of(&Value::Null));
            };
            let back = kept.removed.remove(at);
            for chat in kept
                .chats
                .iter_mut()
                .filter(|chat| chat["archivedAt"] == back["removedAt"])
            {
                mark(chat, None);
            }
            kept.projects.push(back["project"].clone());
            Ok(Payload::of(&back["project"]))
        });
        service
    }

    fn open(&self, layout: Value) -> World {
        World::with(self.service(&self.workspace(layout)), Keep::in_memory())
    }
}

fn empty() -> Value {
    json!({ "tabs": [], "chatsHidden": false, "collapsed": [] })
}

fn tabs(ids: &[&str], active: &str) -> Value {
    let tabs: Vec<Value> = ids
        .iter()
        .map(|id| saved_tab(&format!("t-{id}"), "here", id))
        .collect();
    json!({ "tabs": tabs, "activeTabId": format!("t-{active}"), "chatsHidden": false, "collapsed": [] })
}

fn chats(ids: &[&str]) -> Vec<Value> {
    ids.iter()
        .enumerate()
        .map(|(at, id)| chat(id, "here", id, at as f64))
        .collect()
}

fn open(world: &mut World, store: &Store, id: &str) {
    let found = store
        .0
        .lock()
        .unwrap()
        .chats
        .iter()
        .find(|chat| chat["id"] == id)
        .unwrap()
        .clone();
    world.emit(
        "klein:open-chat",
        &json!({ "chat": found, "project": project("here", "here") }),
    );
    world.go(50);
    assert_eq!(world.front().chat_id.as_deref(), Some(id));
}

/// The chats with a row.
fn listed(world: &World) -> Vec<String> {
    world
        .app
        .list
        .peek()
        .all
        .iter()
        .filter_map(|tab| tab.chat_id.clone())
        .collect()
}

fn names(world: &World) -> Vec<String> {
    world
        .app
        .projects
        .peek()
        .iter()
        .map(|project| project.id.clone())
        .collect()
}

#[test]
fn lets_go_of_a_chat_archived_and_asleep_and_brings_it_back_from_the_store() {
    let store = Store::new(chats(&["one", "two", "kept"]));
    let mut world = store.open(empty());
    for id in ["kept", "one", "two"] {
        open(&mut world, &store, id);
    }
    for id in ["one", "two"] {
        open(&mut world, &store, id);
        world.app.menu_command(MenuCommand::CloseTab);
        world.go(50);
        assert!(store.away().contains(&id.to_owned()));
        assert_ne!(world.front().chat_id.as_deref(), Some(id));
        world.emit(
            "klein:agent-idle",
            &json!({ "sessionId": format!("s-{id}"), "messages": 0, "unseenSince": 1e15 }),
        );
        world.go(50);
        let all = world.app.tabs_now();
        let tab = all.iter().find(|tab| tab.chat_id.as_deref() == Some(id));
        assert!(
            tab.is_none_or(
                |tab| tab.items.is_empty() && !world.app.mounted.peek().contains(&tab.id)
            ),
            "{id}"
        );
    }
    // Ctrl+Shift+T brings them back, the last one first.
    for id in ["two", "one"] {
        world.app.menu_command(MenuCommand::ReopenTab);
        world.go(50);
        assert_eq!(world.front().chat_id.as_deref(), Some(id));
        assert!(!store.away().contains(&id.to_owned()));
        assert_eq!(world.front().items.len(), 2);
    }
}

#[test]
fn leaves_an_archived_chats_agent_at_work_and_lists_it_again_once_it_is_back() {
    let store = Store::new(chats(&["one", "later"]));
    let mut world = store.open(empty());
    open(&mut world, &store, "one");
    world.event("s-one", json!({ "type": "turn.started", "turnId": "turn" }));
    world.app.menu_command(MenuCommand::CloseTab);
    world.go(50);
    assert_eq!(
        world.app.undo.peek().unwrap().label,
        "Archived, still working"
    );
    assert!(!listed(&world).contains(&"one".to_owned()));
    assert!(world.service.heard_on("session:close").is_empty());
    world.event("s-one", ended("turn"));
    store.archive("one", false);
    world.emit(
        "klein:chat-changed",
        &json!({ "chatId": "one", "archived": false }),
    );
    world.go(50);
    assert!(listed(&world).contains(&"one".to_owned()));
    // One this window never had open comes back too, unread.
    store.archive("later", true);
    world.emit(
        "klein:chat-changed",
        &json!({ "chatId": "later", "archived": true }),
    );
    world.go(50);
    assert!(!listed(&world).contains(&"later".to_owned()));
    store.archive("later", false);
    world.emit(
        "klein:chat-changed",
        &json!({ "chatId": "later", "archived": false }),
    );
    world.go(50);
    assert!(
        world
            .app
            .tabs_now()
            .iter()
            .any(|tab| tab.chat_id.as_deref() == Some("later") && tab.unread)
    );
}

#[test]
fn opens_on_another_chat_when_the_one_in_front_was_archived_meanwhile() {
    let store = Store::new(chats(&["one", "two", "three", "kept"]));
    for id in ["one", "two", "three"] {
        store.archive(id, true);
    }
    let mut start = store.workspace(tabs(&["one", "two", "three"], "one"));
    start["liveChats"] = json!(["two"]);
    start["drafts"] = json!({ "three": { "draft": "Half a thought", "context": [], "stash": [] } });
    let mut world = World::with(store.service(&start), Keep::in_memory());
    world.go(1_000);
    // A tab is kept only for an agent at work or a draft.
    let saved = world.service.heard_on("layout:save").last().unwrap()[0].clone();
    let ids: Vec<&Value> = saved["tabs"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tab| &tab["chatId"])
        .collect();
    assert_eq!(ids, [&json!("two"), &json!("three"), &Value::Null]);
    // None of them was opened, which would bring it back.
    assert_eq!(store.away(), ["one", "three", "two"]);
    assert!(
        listed(&world)
            .iter()
            .all(|id| !["one", "two", "three"].contains(&id.as_str()))
    );
}

#[test]
fn archives_what_was_kept_under_settled_once_and_leaves_every_snooze() {
    let store = Store::new(chats(&["kept", "one", "two", "three"]));
    let shelf = json!({
        "one": { "at": 5, "messages": 2, "running": false, "unread": false },
        "two": { "at": 5, "until": 9e15, "messages": 2, "running": false, "unread": false },
    });
    let folder = std::env::temp_dir().join(format!("klein-app-shelf-{}", std::process::id()));
    let file = folder.join("kept.json");
    Keep::in_file(&file).set(SHELF_KEY, &shelf.to_string());
    let mut start = store.workspace(tabs(&["kept", "one", "two"], "kept"));
    // A window on the service from before the update leaves them for later.
    start["archiveKeepsWorking"] = json!(false);
    drop(World::with(store.service(&start), Keep::in_file(&file)));
    assert!(store.away().is_empty());
    start["archiveKeepsWorking"] = json!(true);
    let world = World::with(store.service(&start), Keep::in_file(&file));
    // "one" by hand, the other for being closed.
    assert_eq!(store.away(), ["one", "three"]);
    let left: Value = serde_json::from_str(&world.app.keep.get(SHELF_KEY).unwrap()).unwrap();
    _ = std::fs::remove_dir_all(folder);
    assert_eq!(
        left.as_object().unwrap().keys().collect::<Vec<_>>(),
        ["two"]
    );
}

#[test]
fn says_what_deleting_takes_along() {
    let mut all = chats(&["one", "two", "kept"]);
    all[0]["worktree"] = json!({ "path": "/trees/one", "branch": "klein/one", "base": "main" });
    all[1]["startedBy"] = json!("one");
    let store = Store::new(all);
    store.archive("one", true);
    store.archive("two", true);
    let mut world = store.open(tabs(&["kept"], "kept"));
    world.service.answer("git:uncommitted", &true);
    world.app.delete_chats(&["one".to_owned()]);
    world.turn();
    let asks = world.app.confirm.peek().unwrap();
    assert_eq!(
        (asks.title.as_str(), asks.confirm_label.as_str()),
        ("Delete “one”?", "Delete permanently")
    );
    assert!(asks.body.contains("1 subthread"), "{}", asks.body);
    assert!(
        asks.body.contains("uncommitted work (klein/one)"),
        "{}",
        asks.body
    );
    (asks.run)(world.app);
    world.go(50);
    assert_eq!(
        world
            .app
            .chats
            .peek()
            .iter()
            .map(|chat| chat.id.clone())
            .collect::<Vec<_>>(),
        ["kept"]
    );
    assert!(store.away().is_empty());
}

fn removable() -> Store {
    let store = Store::new(chats(&["one", "two", "three", "five"]));
    store.archive("five", true);
    store
}

#[test]
fn undo_brings_back_exactly_the_chats_a_project_took_along() {
    let store = removable();
    let mut world = store.open(tabs(&["one"], "one"));
    world.app.remove_project("here");
    world.go(50);
    assert!(world.app.confirm.peek().is_none());
    assert_eq!(store.away(), ["five", "one", "three", "two"]);
    assert_eq!(names(&world), ["there"]);
    assert_eq!(
        world.app.undo.peek().unwrap().label,
        "Removed, chats archived"
    );
    world.app.take_undo();
    world.go(100);
    assert_eq!(store.away(), ["five"]);
    assert_eq!(world.front().chat_id.as_deref(), Some("one"));
    assert!(names(&world).contains(&"here".to_owned()));
}

#[test]
fn a_removed_project_comes_back_with_its_key_after_a_restart_too() {
    let store = removable();
    let mut world = store.open(tabs(&["one"], "one"));
    world.app.remove_project("here");
    world.go(50);
    drop(world);
    let mut world = store.open(empty());
    assert_eq!(names(&world), ["there"]);
    world.app.menu_command(MenuCommand::ReopenTab);
    world.go(100);
    assert_eq!(store.away(), ["five"]);
    assert!(names(&world).contains(&"here".to_owned()));
    // And from the search.
    world.app.remove_project("here");
    world.go(50);
    let actions = hayai::untrack(|| world.app.palette_actions());
    actions
        .iter()
        .find(|action| action.label.contains("Bring back here"))
        .unwrap()
        .run(world.app);
    world.go(100);
    assert_eq!(store.away(), ["five"]);
    // Listed again, it is no longer the next thing the key brings back.
    world.app.menu_command(MenuCommand::ReopenTab);
    world.go(100);
    assert!(store.away().is_empty());
}

#[test]
fn a_folder_opened_again_is_its_project_with_the_chats_still_away() {
    let store = removable();
    let mut world = store.open(tabs(&["one"], "one"));
    world.app.remove_project("here");
    world.go(50);
    let all = {
        let mut kept = store.0.lock().unwrap();
        kept.removed.clear();
        kept.projects.push(project("here", "here"));
        json!({ "projects": kept.projects, "chats": kept.chats })
    };
    world.emit("klein:workspace", &all);
    world.go(50);
    assert!(names(&world).contains(&"here".to_owned()));
    let actions = hayai::untrack(|| world.app.palette_actions());
    assert!(
        !actions
            .iter()
            .any(|action| action.label.contains("Bring back here"))
    );
    assert_eq!(store.away().len(), 4);
    // The key takes the chat archived last, not the project.
    world.app.menu_command(MenuCommand::ReopenTab);
    world.go(100);
    assert_eq!(store.away().len(), 3);
}

#[test]
fn says_which_agents_removing_a_project_stops() {
    let store = removable();
    let mut world = store.open(tabs(&["one", "two"], "one"));
    open(&mut world, &store, "two");
    world.event("s-one", json!({ "type": "turn.started", "turnId": "turn" }));
    world.events("s-two", [
        json!({ "type": "turn.started", "turnId": "turn" }),
        json!({ "type": "permission.requested", "turnId": "turn", "request": { "id": "ask", "kind": "command", "title": "Run a command", "command": "make" } }),
    ]);
    world.app.remove_project("here");
    let asks = world.app.confirm.peek().unwrap();
    assert_eq!(asks.title, "Remove here?");
    assert!(asks.body.contains("One of its chats is still working. One of its chats is waiting for your answer. Removing the project stops them."), "{}", asks.body);
    assert!(
        asks.body.contains("move to Archived chats"),
        "{}",
        asks.body
    );
    assert_eq!(store.away(), ["five"]);
    (asks.run)(world.app);
    world.go(50);
    assert_eq!(store.away().len(), 4);
}

#[test]
fn a_project_is_listed_again_once_one_of_its_chats_is() {
    let store = removable();
    let mut world = store.open(tabs(&["one"], "one"));
    world.app.remove_project("here");
    world.go(50);
    assert_eq!(world.app.removed_projects.peek()[0].project.id, "here");
    world.app.restore_chats(&["two".to_owned()]);
    world.go(50);
    assert_eq!(store.away(), ["five", "one", "three"]);
    assert!(names(&world).contains(&"here".to_owned()));
}

#[test]
fn a_tab_that_showed_a_workflow_run_is_left_out() {
    let store = Store::new(chats(&["kept"]));
    let run =
        json!({ "id": "run", "projectId": "here", "connectionId": "local", "workflowRunId": "w1" });
    let mut both = tabs(&["kept"], "kept");
    both["tabs"].as_array_mut().unwrap().insert(0, run.clone());
    both["activeTabId"] = json!("run");
    let world = store.open(both);
    assert_eq!(world.app.tabs_now().len(), 1);
    assert_eq!(world.front().id, "t-kept");
    // Runs were all there was: a new chat.
    let world = store.open(json!({ "tabs": [run], "activeTabId": "run" }));
    assert_eq!(world.app.tabs_now().len(), 1);
    assert_ne!(world.front().id, "run");
    assert_eq!(world.front().status, TabStatus::Draft);
}

#[test]
fn the_welcome_goes_back_to_the_chat_or_on_with_the_account_picked() {
    let store = Store::new(chats(&["saved"]));
    let mut world = store.open(tabs(&["saved"], "saved"));
    world.app.show_welcome(klein_app::Onboarding::Welcome);
    world.app.finish_onboarding(None);
    world.go(50);
    assert_eq!(world.front().chat_id.as_deref(), Some("saved"));

    world.app.new_tab(Some("here"));
    world.go(50);
    let draft = world.front().id.clone();
    world
        .service
        .fail_once("session:start-and-prompt", "claude: not signed in");
    world.app.send_from_draft(&draft, says("my first message"));
    world.go(50);
    assert!(world.front().error.is_some());
    let open = world.app.tabs_now().len();
    world.app.show_welcome(klein_app::Onboarding::Account);
    world.app.finish_onboarding(Some(&ProviderId::Codex));
    world.go(50);
    let front = world.front();
    assert_eq!(
        (front.id.as_str(), front.provider.clone()),
        (draft.as_str(), Some(ProviderId::Codex))
    );
    assert!(front.error.is_none() && world.app.onboarding.peek().is_none());
    assert_eq!(front.prefill.as_ref().unwrap().text, "my first message");
    assert_eq!(world.app.tabs_now().len(), open);
}

#[test]
fn still_acts_on_the_chat_in_front_once_others_are_archived() {
    let store = Store::new(chats(&["kept", "one", "two"]));
    let mut world = store.open(empty());
    for id in ["kept", "one", "two"] {
        open(&mut world, &store, id);
    }
    world.app.menu_command(MenuCommand::CloseTab);
    world.go(50);
    open(&mut world, &store, "one");
    world.app.menu_command(MenuCommand::PinChat);
    world.go(50);
    assert!(world.front().is_pinned());
    world
        .app
        .send(&world.front().id, says("Go on"), SendHow::default());
    world.turn();
    assert_eq!(
        world.service.heard_on("session:prompt")[0][0]["sessionId"],
        "s-one"
    );
}

#[test]
fn an_import_opens_even_before_the_workspace_has_heard_of_it() {
    let store = Store::new(chats(&["kept"]));
    let mut world = store.open(tabs(&["kept"], "kept"));
    world.app.show_welcome(klein_app::Onboarding::Welcome);
    store
        .0
        .lock()
        .unwrap()
        .chats
        .push(chat("brought", "here", "brought", 0.0));
    world.app.open_imported("brought");
    world.go(50);
    assert_eq!(world.front().chat_id.as_deref(), Some("brought"));
    assert!(world.app.onboarding.peek().is_none());
}
