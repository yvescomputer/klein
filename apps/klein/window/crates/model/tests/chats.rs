//! What the window's tests check by what stays the same object, or through a page: the sidebar's shelves
//! (`sidebar.test.tsx`, `sidebar-shelves.test.ts`), messages held for an agent, visits, closed tabs, derived lists and
//! turns, settings on their way, the context card and the demo.

use klein_model::chat_sort::Chats;
use klein_model::chat_visits::{ChatVisits, Returns};
use klein_model::closed_tabs::{ClosedBatch, ClosedTab, take_latest};
use klein_model::composer_attachments::{PasteIntent, paste_intent};
use klein_model::context_card::{ContextCard, radio_key};
use klein_model::held_prompts::{
    Release, edit_unsent, hold_prompt, let_edit_go, release_failed, release_next,
};
use klein_model::items::Timeline;
use klein_model::pane_widths::{PaneBounds, PaneDrag, PaneEdge};
use klein_model::panel_surfaces::{PanelAction, Panels, SingletonKind, SurfaceKind};
use klein_model::settings_patch::SettingsFlusher;
use klein_model::shared::ipc::default_settings;
use klein_model::shelves::{Destination, ShelfAct, ShelfWorld, Shelves, Slide, slides};
use klein_model::sidebar_shelves::{Shelf, Snoozed, load_snoozed, save_snoozed, take_settled};
use klein_model::state::{Tabs, cold_tab, draft_tab};
use klein_model::tab::{Tab, apply_session_events};
use klein_model::tabs_derived::{TabsDerived, derive_tabs};
use klein_model::time::{DAY, HOUR};
use klein_model::timeline::apply_event;
use klein_model::turn_result::Tests;
use klein_model::workgroups::{
    TimelineRow, derive_turns, group_timeline, keep_groups, split_turns,
};
use klein_model::{demo, motion};
use klein_wire::{
    ChatFilter, ChatSummary, EventEnvelope, PromptInput, ProviderId, TabStatus, TabUnreadEnd,
};
use serde_json::{Map, Value, json};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

const NOW: f64 = 1_772_724_000_000.0;

fn items(values: Value) -> Timeline {
    Timeline::read(values.as_array().unwrap())
}

fn chat(id: &str) -> Tab {
    Tab {
        id: id.to_owned(),
        chat_id: Some(format!("chat-{id}")),
        provider: Some(ProviderId::Claude),
        status: TabStatus::Live,
        ..draft_tab("a", "local")
    }
}

fn running(id: &str) -> Tab {
    Tab {
        running: true,
        ..chat(id)
    }
}

fn unread(id: &str) -> Tab {
    Tab {
        unread: true,
        ..chat(id)
    }
}

fn child(tab: Tab, of: &str) -> Tab {
    Tab {
        started_by: Some(format!("chat-{of}")),
        ..tab
    }
}

fn approval() -> Value {
    json!([{ "kind": "permission", "id": "p", "request": { "id": "r", "kind": "shell", "title": "Run a command" } }])
}

fn failure() -> Value {
    json!([{ "kind": "user", "id": "u", "text": "run", "turnEndedAt": 2, "turnOutcome": "failed" }])
}

fn with(tab: Tab, list: Value) -> Tab {
    Tab {
        items: items(list),
        ..tab
    }
}

// ---- the shelves --------------------------------------------------------------------

struct Sidebar {
    shelves: Shelves,
    tabs: Tabs,
    active: &'static str,
    open_threads: HashSet<String>,
    chats: Chats,
    now: f64,
}

impl Sidebar {
    fn new(tabs: Vec<Tab>) -> Self {
        let mut sidebar = Self {
            shelves: Shelves::new(Snoozed::default()),
            tabs: Vec::new(),
            active: "front",
            open_threads: HashSet::new(),
            chats: Chats::default(),
            now: NOW,
        };
        sidebar.show(tabs);
        sidebar
    }

    fn act<T>(&mut self, act: impl FnOnce(&mut Shelves, &ShelfWorld) -> T) -> T {
        let world = ShelfWorld {
            tabs: &self.tabs,
            saved: &HashMap::new(),
            chats: &self.chats,
            scope: None,
            active_tab_id: Some(self.active),
            open_threads: &self.open_threads,
            filter: &ChatFilter::default(),
            hold: false,
            archive_stops: false,
            snooze_ms: 3.0 * HOUR,
            now: self.now,
        };
        act(&mut self.shelves, &world)
    }

    fn update(&mut self) -> Vec<ShelfAct> {
        self.act(Shelves::update)
    }

    fn show(&mut self, tabs: Vec<Tab>) -> Vec<ShelfAct> {
        self.tabs = tabs.into_iter().map(Arc::new).collect();
        self.update()
    }

    fn rows(&self) -> Vec<String> {
        self.tabs.iter().map(|tab| tab.id.clone()).collect()
    }

    fn move_to(&mut self, id: &str, target: Destination) -> Vec<ShelfAct> {
        let rows = self.rows();
        let acts = self.act(|shelves, world| shelves.move_to(id, target, &rows, world));
        self.update();
        acts
    }

    fn undo(&mut self) -> Vec<ShelfAct> {
        let acts = self.shelves.take_back();
        self.update();
        acts
    }

    fn place(&self, id: &str) -> Shelf {
        self.shelves.view().shelf_by_id[id]
    }
}

#[test]
fn routes_active_pinned_working_and_waiting_chats() {
    let pinned = Tab {
        pinned: Some(true),
        ..chat("pinned")
    };
    let sidebar = Sidebar::new(vec![
        chat("front"),
        pinned,
        running("busy"),
        with(running("ask"), approval()),
        unread("done"),
    ]);
    let places = ["front", "pinned", "busy", "ask", "done"].map(|id| sidebar.place(id));
    assert_eq!(
        places,
        [
            Shelf::Active,
            Shelf::Pinned,
            Shelf::Working,
            Shelf::NeedsYou,
            Shelf::ReadyToReview
        ]
    );
}

#[test]
fn moves_and_takes_back_a_family_and_wakes_it_on_a_childs_request() {
    let (root, busy) = (chat("root"), child(running("child"), "root"));
    let mut sidebar = Sidebar::new(vec![chat("front"), root.clone(), busy.clone()]);
    sidebar.move_to("root", Destination::Snoozed);
    assert_eq!(
        [sidebar.place("root"), sidebar.place("child")],
        [Shelf::Snoozed; 2]
    );
    assert!(
        sidebar
            .shelves
            .undo()
            .unwrap()
            .label
            .starts_with("Snoozed until")
    );
    sidebar.undo();
    assert_eq!(
        [sidebar.place("root"), sidebar.place("child")],
        [Shelf::Working; 2]
    );
    sidebar.move_to("root", Destination::Snoozed);
    sidebar.show(vec![chat("front"), root, with(busy, approval())]);
    assert_eq!(
        [sidebar.place("root"), sidebar.place("child")],
        [Shelf::NeedsYou; 2]
    );
    assert!(sidebar.shelves.snoozed().is_empty());
}

#[test]
fn wakes_a_snoozed_chat_on_failure_and_lets_its_turn_end_quietly() {
    let mut sidebar = Sidebar::new(vec![chat("front"), running("root")]);
    sidebar.move_to("root", Destination::Snoozed);
    sidebar.show(vec![chat("front"), unread("root")]);
    assert_eq!(sidebar.place("root"), Shelf::Snoozed);
    sidebar.show(vec![chat("front"), with(unread("root"), failure())]);
    assert_eq!(sidebar.place("root"), Shelf::NeedsYou);
    assert!(sidebar.shelves.snoozed().is_empty());
}

#[test]
fn brings_a_snooze_that_ran_out_back_as_unread() {
    let mut sidebar = Sidebar::new(vec![chat("front"), chat("later")]);
    sidebar.move_to("later", Destination::Snoozed);
    sidebar.shelves.dismiss_undo();
    assert_eq!(sidebar.shelves.due(), Some(NOW + 3.0 * HOUR));
    sidebar.now += 3.0 * HOUR;
    let acts = sidebar.update();
    assert_eq!(
        acts,
        [ShelfAct::MarkUnread {
            tab_id: "later".to_owned(),
            saved_chat_id: None
        }]
    );
    assert_eq!(sidebar.place("later"), Shelf::Active);
    assert!(sidebar.shelves.snoozed().is_empty());
}

#[test]
fn folds_a_family_once_after_leaving_the_last_read_child() {
    let done = Tab {
        completed_turn_id: Some("turn".to_owned()),
        ..child(chat("child"), "root")
    };
    let read = || vec![chat("front"), chat("root"), done.clone()];
    let mut sidebar = Sidebar::new(vec![
        chat("front"),
        chat("root"),
        Tab {
            unread: true,
            ..done.clone()
        },
    ]);
    sidebar.open_threads.insert("chat-root".to_owned());
    sidebar.active = "child";
    assert!(sidebar.show(read()).is_empty());
    sidebar.active = "front";
    assert_eq!(
        sidebar.show(read()),
        [ShelfAct::ToggleSubthreads {
            chat_id: "chat-root".to_owned()
        }]
    );
    sidebar.open_threads.clear();
    sidebar.show(read());
    sidebar.open_threads.insert("chat-root".to_owned());
    assert!(sidebar.show(read()).is_empty());
}

#[test]
fn archives_the_chat_in_front_with_a_way_back() {
    let mut sidebar = Sidebar::new(vec![
        with(running("ask"), approval()),
        chat("front"),
        chat("next"),
    ]);
    let rows = sidebar.rows();
    let archived = |archived| ShelfAct::Archive {
        chat_id: "chat-front".to_owned(),
        archived,
    };
    let acts = sidebar
        .act(|shelves, world| shelves.archive("front", &rows, world))
        .unwrap();
    assert!(acts.contains(&archived(true)));
    let back = sidebar.undo();
    assert_eq!(
        back,
        [
            archived(false),
            ShelfAct::Activate {
                tab_id: "front".to_owned()
            }
        ]
    );
    // One that waits for an answer stays, and says so.
    assert_eq!(
        sidebar.act(|shelves, world| shelves.archive("ask", &rows, world)),
        Some(Vec::new())
    );
    let note = sidebar.shelves.undo().unwrap();
    assert_eq!(
        (note.label.as_str(), note.can_undo()),
        ("It waits for your answer first", false)
    );
}

#[test]
fn slides_only_rows_that_can_be_seen_to_move() {
    let before = [("a", 0.0), ("b", 40.0), ("far", 900.0)]
        .map(|(id, top)| (id.to_owned(), top))
        .into();
    let after = [
        ("b", 0.0),
        ("a", 40.0),
        ("new", 80.0),
        ("far", 940.0),
        ("below", 980.0),
    ];
    let found = slides(
        &before,
        &after.map(|(id, top)| (id.to_owned(), top)).into(),
        600.0,
    );
    let expected = [
        ("b", Slide::From(40.0)),
        ("a", Slide::From(-40.0)),
        ("new", Slide::FadeIn),
    ];
    assert_eq!(found, expected.map(|(id, slide)| (id.to_owned(), slide)));
}

fn summary(id: &str, extra: Value) -> ChatSummary {
    let mut chat = json!({
        "id": id, "title": id, "projectId": "p", "connectionId": "local", "provider": "claude", "createdAt": 1, "updatedAt": 1, "messageCount": 2,
    });
    chat.as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    serde_json::from_value(chat).unwrap()
}

fn settled(at: f64) -> Value {
    json!({ "at": at, "messages": 2, "running": false, "unread": false })
}

fn until(mut entry: Value, until: f64) -> Value {
    entry["until"] = until.into();
    entry
}

#[test]
fn hands_over_what_was_listed_under_settled_once() {
    let later = until(settled(5.0), NOW + 9_000.0);
    let stored = json!({
        "second": settled(20.0), "first": settled(10.0), "snoozed": later, "moved": settled(30.0), "news": settled(30.0), "gone": settled(1.0),
    });
    let chats = [
        summary("open", json!({})),
        summary("first", json!({})),
        summary("second", json!({})),
        summary("snoozed", json!({})),
        summary("closed", json!({ "updatedAt": 15 })),
        summary("pinned", json!({ "pinned": true })),
        summary("archived", json!({ "archived": true })),
        summary("moved", json!({ "updatedAt": 40, "messageCount": 4 })),
        summary("news", json!({})),
    ];
    let cold = |id: &str| Tab {
        chat_id: Some(id.to_owned()),
        status: TabStatus::Cold,
        ..chat(id)
    };
    let news = Tab {
        unread: true,
        ..cold("news")
    };
    let tabs: Tabs = [
        cold("open"),
        cold("first"),
        cold("snoozed"),
        news,
        cold("moved"),
    ]
    .map(Arc::new)
    .to_vec();
    let (found, left) = take_settled(&chats, &tabs, Some(&stored.to_string()), true);
    assert_eq!(found, ["first", "closed", "second"]);
    let left = left.unwrap();
    assert_eq!(
        load_snoozed(Some(&left)).keys().collect::<Vec<_>>(),
        ["snoozed"]
    );
    // From now on a chat without a tab is just a chat.
    assert!(take_settled(&chats, &tabs, Some(&left), false).0.is_empty());
    assert_eq!(take_settled(&chats, &[], None, true), (Vec::new(), None));
}

#[test]
fn keeps_settled_chats_beside_a_saved_snooze_and_ignores_broken_entries() {
    let stored =
        json!({ "settled": settled(1.0), "broken": null, "odd": { "at": "x", "until": 4 } })
            .to_string();
    assert!(load_snoozed(Some(&stored)).is_empty());
    let later = load_snoozed(Some(
        &json!({ "later": until(settled(2.0), 9.0) }).to_string(),
    ));
    let saved: Map<String, Value> =
        serde_json::from_str(&save_snoozed(&later, Some(&stored)).unwrap()).unwrap();
    let mut kept: Vec<&String> = saved.keys().collect();
    kept.sort();
    assert_eq!(kept, ["later", "settled"]);
    assert!(load_snoozed(Some("[broken")).is_empty());
    assert_eq!(save_snoozed(&Snoozed::default(), None), None);
}

// ---- visits -------------------------------------------------------------------------

#[test]
fn notes_what_a_loaded_chat_left_and_marks_a_cold_one_by_it() {
    let list = json!([
        { "kind": "user", "id": "u", "text": "build", "turnEndedAt": 2, "turnOutcome": "failed" },
        { "kind": "changes", "id": "c", "turnId": "t", "source": "git", "restorable": false,
          "files": [{ "path": "a", "status": "modified", "additions": 1, "deletions": 0, "patch": "" }] },
    ]);
    let mut visits = ChatVisits::default();
    let loaded = with(chat("x"), list);
    assert!(visits.note_tabs(&[Arc::new(loaded.clone())], NOW));
    assert!(!visits.note_tabs(&[Arc::new(loaded)], NOW + 5.0));
    let visits = ChatVisits::load(Some(&visits.to_json()));
    let left = visits.get("chat-x").unwrap().result.unwrap();
    assert_eq!((left.files, left.tests), (1, None::<Tests>));
    let cold = Tab {
        status: TabStatus::Cold,
        ..chat("x")
    };
    assert_eq!(
        visits.mark_unread(&cold).unwrap().unread_end,
        Some(TabUnreadEnd::Failed)
    );
    assert!(visits.mark_unread(&running("x")).is_none());
    assert!(visits.mark_unread(&unread("x")).is_none());
}

#[test]
fn says_a_chat_was_away_after_an_hour_and_that_it_was_long_after_a_day() {
    let (mut visits, mut returns) = (ChatVisits::default(), Returns::default());
    returns.show(Some("one"), true, &mut visits, NOW);
    assert!(returns.back("one").is_none());
    returns.show(Some("two"), true, &mut visits, NOW + 10.0);
    returns.show(Some("one"), true, &mut visits, NOW + 2.0 * HOUR);
    let back = returns.back("one").unwrap();
    assert_eq!((back.since, back.long), (NOW + 10.0, false));
    returns.leave(&mut visits, NOW + 2.0 * HOUR);
    returns.arrive(&mut visits, NOW + 2.0 * HOUR + DAY);
    assert!(returns.back("one").unwrap().long);
}

// ---- messages held for an agent -------------------------------------------------------

fn say(text: &str) -> PromptInput {
    PromptInput {
        text: text.to_owned(),
        ..PromptInput::default()
    }
}

fn awake() -> Tab {
    Tab {
        session_id: Some("s".to_owned()),
        ..chat("held")
    }
}

#[test]
fn held_messages_go_out_once_and_in_order() {
    let waking = Tab {
        status: TabStatus::Starting,
        ..chat("held")
    };
    let held = hold_prompt(
        &hold_prompt(&waking, "1", say("one"), false),
        "2",
        say("two"),
        true,
    );
    assert_eq!(release_next(&held, true, 0.0), Release::Nothing);
    let mut tab = Tab {
        status: TabStatus::Live,
        session_id: Some("s".to_owned()),
        ..held
    };
    let mut sent = Vec::new();
    while let Release::Send(next) = release_next(&tab, sent.is_empty(), 0.0) {
        sent.push((next.input.text.clone(), next.started.running, next.steer));
        tab = next.tab;
    }
    assert_eq!(
        sent,
        [
            ("one".to_owned(), false, false),
            ("two".to_owned(), true, true)
        ]
    );
    assert!(tab.queue.is_empty());
}

#[test]
fn a_held_message_comes_back_with_those_after_it_when_it_cannot_go() {
    let held = hold_prompt(
        &hold_prompt(&awake(), "1", say("one"), false),
        "2",
        say("two"),
        false,
    );
    let Release::Send(next) = release_next(&held, true, 0.0) else {
        panic!("nothing went")
    };
    let back = release_failed(&next.tab, next.prompt, 1.0);
    assert!(back.queue.is_empty());
    assert_eq!(back.prefill.unwrap().text, "one\n\ntwo");
    let ended = Tab {
        ended: true,
        ..hold_prompt(&awake(), "1", say("one"), false)
    };
    let Release::Back(back) = release_next(&ended, true, 1.0) else {
        panic!("it was sent")
    };
    assert_eq!(back.prefill.unwrap().text, "one");
}

#[test]
fn a_held_message_waits_while_it_is_edited() {
    let held = hold_prompt(
        &hold_prompt(&awake(), "1", say("one"), true),
        "2",
        say("two"),
        false,
    );
    let editing = edit_unsent(&held, "1");
    assert_eq!(release_next(&editing, true, 0.0), Release::Nothing);
    let edited = let_edit_go(&editing, "1", 1.0, Some(say("new")));
    let Release::Send(next) = release_next(&edited, true, 0.0) else {
        panic!("nothing went")
    };
    assert_eq!((next.input.text.as_str(), next.steer), ("new", true));
}

// ---- closed tabs, pastes, panes -------------------------------------------------------

fn batch(id: &str, chats: &[&str]) -> ClosedBatch {
    let tab = |chat: &&str| ClosedTab {
        chat_id: Some((*chat).to_owned()),
        ..ClosedTab::default()
    };
    ClosedBatch {
        id: id.to_owned(),
        tabs: chats.iter().map(tab).collect(),
        ..ClosedBatch::default()
    }
}

#[test]
fn brings_back_the_newest_close_passing_over_ones_with_nothing_left() {
    let chats = |batch: &ClosedBatch| {
        batch
            .tabs
            .iter()
            .filter_map(|tab| tab.chat_id.clone())
            .collect::<Vec<_>>()
    };
    let mut stack = vec![batch("older", &["a", "b"]), batch("newer", &["c"])];
    let taken = take_latest(&mut stack, |tab, _| tab.chat_id.as_deref() != Some("c")).unwrap();
    assert_eq!(
        (taken.id.as_str(), chats(&taken)),
        ("older", vec!["a".to_owned(), "b".to_owned()])
    );
    assert!(stack.is_empty());
    let taken = take_latest(&mut vec![batch("one", &["a", "b"])], |tab, _| {
        tab.chat_id.as_deref() == Some("b")
    });
    assert_eq!(chats(&taken.unwrap()), ["b"]);
    let removed = ClosedBatch {
        removed_project: Some(Default::default()),
        ..batch("removed", &[])
    };
    assert!(take_latest(&mut vec![removed], |_, _| false).is_some());
    assert!(take_latest(&mut stack, |_, _| true).is_none());
}

#[test]
fn takes_from_a_paste_what_was_meant() {
    let first = PasteIntent::Files(vec![0]);
    assert_eq!(paste_intent(&[], &[], "", "hello"), PasteIntent::Text);
    assert_eq!(paste_intent(&["image/png"], &[], "", ""), first);
    // The text of spreadsheet cells, not the picture of them; but an image copied from a browser brings its address.
    assert_eq!(
        paste_intent(&["image/png"], &[], "", "a\tb\n1\t2"),
        PasteIntent::Text
    );
    assert_eq!(
        paste_intent(&["image/png"], &[], "", "https://example.com/cat.png"),
        first
    );
    assert_eq!(
        paste_intent(
            &["application/pdf"],
            &[],
            "file:///home/me/notes.pdf",
            "/home/me/notes.pdf"
        ),
        first
    );
    let named = PasteIntent::Paths(vec!["/home/me/notes.pdf".to_owned()]);
    assert_eq!(
        paste_intent(&[], &[], "file:///home/me/notes.pdf", "/home/me/notes.pdf"),
        named
    );
    assert_eq!(
        paste_intent(&[], &["text/plain", "image/png"], "", ""),
        PasteIntent::Files(vec![1])
    );
}

#[test]
fn keeps_a_panel_for_each_chat_and_its_tabs_while_hidden() {
    let mut panels = Panels::default();
    assert!(panels.apply(Some("one"), &PanelAction::Show(SingletonKind::Review)));
    panels.apply(
        Some("one"),
        &PanelAction::OpenFile {
            path: "a.md".to_owned(),
            keep: true,
        },
    );
    panels.apply(Some("one"), &PanelAction::SetOpen(false));
    let kept = Panels::load(Some(&panels.to_json()));
    let panel = kept.get(Some("one"));
    assert!(!panel.open);
    assert_eq!(panel.active_surface().unwrap().kind(), SurfaceKind::File);
    assert_eq!(panel.surfaces.len(), 2);
    assert!(kept.get(Some("two")).surfaces.is_empty());
    panels.prune(&["two".to_owned()]);
    assert!(panels.get(Some("one")).surfaces.is_empty());
}

#[test]
fn shows_the_context_card_near_the_edge_and_docks_it_by_its_button() {
    let mut card = ContextCard::load(None);
    card.place(Some("t"), true);
    card.go(true, 0.0);
    assert!(!card.shown());
    card.tick(card.due().unwrap());
    assert!(card.shown() && !card.docked());
    card.press(false);
    assert!(card.docked() && card.stored() == "1");
    // Unpinned under the pointer, it stays until the pointer goes.
    card.press(false);
    assert!(card.shown() && !card.docked());
    card.go(false, 0.0);
    card.tick(card.due().unwrap());
    assert!(!card.shown());
    // Without room in the margin the button only holds it open, and Escape shuts it.
    card.place(Some("t"), false);
    assert!(card.press(true) && card.shown());
    assert!(card.escape(false) && !card.shown());
    assert!(!card.escape(true));
}

#[test]
fn moves_through_a_row_of_choices_as_radio_buttons_do() {
    let to = |key| radio_key(key, 0, 3);
    assert_eq!(
        ["ArrowLeft", "ArrowRight", "Home", "End", "a"].map(to),
        [Some(2), Some(1), Some(0), Some(2), None]
    );
}

// ---- derived lists and turns ------------------------------------------------------------

fn envelope(mut event: Value) -> EventEnvelope {
    event.as_object_mut().unwrap().extend(
        json!({ "provider": "claude", "sessionId": "sess-live", "turnId": "t1" })
            .as_object()
            .unwrap()
            .clone(),
    );
    serde_json::from_value(json!({ "sessionId": "sess-live", "event": event })).unwrap()
}

fn workspace(count: usize) -> Arc<Tabs> {
    let list = json!([
        { "kind": "user", "id": "u", "text": "Write a helper", "at": 1, "turnId": "t1" },
        { "kind": "assistant", "id": "a", "text": "Start ", "streaming": true },
    ]);
    let live = Tab {
        session_id: Some("sess-live".to_owned()),
        ..with(running("live"), list)
    };
    let cold = |i: usize| {
        let id = format!("chat-{i}");
        let chat = summary(
            &id,
            json!({ "projectId": format!("p{}", i % 25), "updatedAt": i * 10 }),
        );
        let saved = json!({ "id": format!("tab-{i}"), "projectId": chat.project_id, "connectionId": "local", "chatId": id, "provider": "claude" });
        cold_tab(&serde_json::from_value(saved).unwrap(), Some(&chat))
    };
    Arc::new(
        std::iter::once(live)
            .chain((1..count).map(cold))
            .map(Arc::new)
            .collect(),
    )
}

fn heard(tabs: &Arc<Tabs>, event: Value) -> Arc<Tabs> {
    Arc::new(
        apply_session_events(tabs, &[envelope(event)], Some("live")).expect("the chat heard it"),
    )
}

#[test]
fn keeps_every_derived_list_while_an_answer_streams() {
    let mut tabs = workspace(783);
    let first = derive_tabs(None, &tabs);
    let mut now = first.clone();
    for i in 0..300 {
        tabs = heard(
            &tabs,
            json!({ "type": "message.delta", "timestamp": i + 2, "text": format!("tok{i} ") }),
        );
        now = derive_tabs(Some(&now), &tabs);
    }
    assert!(Arc::ptr_eq(&now.tabs, &tabs));
    assert!(Arc::ptr_eq(&now.sidebar_tabs, &first.sidebar_tabs));
    assert!(Arc::ptr_eq(&now.tab_ids, &first.tab_ids));
    assert!(Arc::ptr_eq(&now.thread_attention, &first.thread_attention));
    assert!(Arc::ptr_eq(&now.approvals, &first.approvals));
    assert!(Arc::ptr_eq(&now.pet_waiting_tabs, &first.pet_waiting_tabs));
    let versions = |derived: &TabsDerived| {
        (
            derived.project_ids_version,
            derived.persisted_version,
            derived.note_tabs_version,
        )
    };
    assert_eq!(versions(&now), versions(&first));
}

#[test]
fn updates_only_what_a_change_touches() {
    let tabs = workspace(10);
    let first = derive_tabs(None, &tabs);
    let request = json!({ "id": "req-1", "kind": "shell", "title": "Run tests" });
    let asked_tabs = heard(
        &tabs,
        json!({ "type": "permission.requested", "timestamp": 10, "request": request }),
    );
    let asked = derive_tabs(Some(&first), &asked_tabs);
    assert_eq!(
        (
            asked.approvals.len(),
            asked.any_awaiting,
            asked.pet_waiting_tabs.len()
        ),
        (1, true, 1)
    );
    assert!(Arc::ptr_eq(&asked.sidebar_tabs, &asked_tabs));
    assert_eq!(asked.persisted_version, first.persisted_version);
    assert_eq!(asked.note_tabs_version, first.note_tabs_version);

    let result =
        json!({ "turnId": "t1", "text": "done", "stopReason": "completed", "filesChanged": [] });
    let done = derive_tabs(
        Some(&asked),
        &heard(
            &asked_tabs,
            json!({ "type": "turn.completed", "timestamp": 20, "result": result }),
        ),
    );
    assert!(!done.any_awaiting && done.approvals.is_empty());
    assert_eq!(done.note_tabs_version, asked.note_tabs_version + 1);

    let change = |tabs: &Tabs, change: &dyn Fn(&Tab) -> Tab| {
        let mut next = tabs.clone();
        next[1] = Arc::new(change(&next[1]));
        Arc::new(next)
    };
    let pinned = derive_tabs(
        Some(&done),
        &change(&done.tabs, &|tab| Tab {
            pinned: Some(true),
            ..tab.clone()
        }),
    );
    assert_eq!(pinned.persisted_version, done.persisted_version + 1);
    assert_eq!(pinned.project_ids_version, done.project_ids_version);
    assert!(Arc::ptr_eq(&pinned.tab_ids, &done.tab_ids));
    let moved = derive_tabs(
        Some(&pinned),
        &change(&pinned.tabs, &|tab| Tab {
            project_id: "p99".to_owned(),
            ..tab.clone()
        }),
    );
    assert_eq!(moved.project_ids_version, pinned.project_ids_version + 1);
    assert_eq!(moved.persisted_version, pinned.persisted_version + 1);
    let marked = derive_tabs(
        Some(&moved),
        &change(&moved.tabs, &|tab| Tab {
            unread: true,
            ..tab.clone()
        }),
    );
    assert_ne!(marked.persisted_version, moved.persisted_version);
    assert!(Arc::ptr_eq(&marked.sidebar_tabs, &marked.tabs));
}

fn call(id: &str, output: &str) -> Value {
    json!({ "kind": "tool", "id": id, "toolId": id, "name": "Bash", "toolKind": "shell", "input": {}, "output": output, "status": "running" })
}

fn same_row(a: &TimelineRow, b: &TimelineRow) -> bool {
    match (a.group(), b.group(), a.item(), b.item()) {
        (Some(a), Some(b), ..) => Arc::ptr_eq(a, b),
        (_, _, Some(a), Some(b)) => Arc::ptr_eq(a, b),
        _ => false,
    }
}

#[test]
fn keeps_a_workgroup_while_its_calls_are_unchanged() {
    let words =
        |text: &str| json!([{ "kind": "assistant", "id": "m", "text": text, "streaming": true }]);
    let first = items(json!([call("a", "")]))[0].clone();
    let list = |calls: &[&klein_model::items::Item], text: &str| {
        Timeline::new(
            calls
                .iter()
                .map(|call| Arc::clone(call))
                .chain([items(words(text))[0].clone()])
                .collect(),
        )
    };
    let before = group_timeline(&list(&[&first], "Hel"));
    let streamed = keep_groups(&before, group_timeline(&list(&[&first], "Hello")));
    assert!(same_row(&streamed[0], &before[0]) && !same_row(&streamed[1], &before[1]));
    let more = items(json!([call("a", "out"), call("b", "")]));
    assert!(!same_row(
        &keep_groups(&streamed, group_timeline(&list(&[&more[0]], "Hello")))[0],
        &before[0]
    ));
    assert!(!same_row(
        &keep_groups(
            &streamed,
            group_timeline(&list(&[&first, &more[1]], "Hello"))
        )[0],
        &before[0]
    ));
}

#[test]
fn keeps_settled_turns_while_the_last_one_streams() {
    let turn = |i: usize| {
        let user = json!({ "kind": "user", "id": format!("u{i}"), "text": format!("prompt {i}"), "at": i, "turnId": format!("t{i}"), "turnEndedAt": i + 1 });
        let steps = (0..5).map(move |step| {
            let mut tool = call(&format!("c{i}-{step}"), "ok");
            tool["status"] = "success".into();
            tool
        });
        let reply = json!({ "kind": "assistant", "id": format!("a{i}"), "text": "Done.", "streaming": false });
        std::iter::once(user).chain(steps).chain([reply])
    };
    let mut list = items((0..200).flat_map(turn).collect());
    let first = derive_turns(None, &list, true);
    assert_eq!(first.turns, split_turns(&group_timeline(&list), true));
    let mut now = first.clone();
    for i in 0..300 {
        let words = envelope(
            json!({ "type": "message.delta", "timestamp": i, "text": format!("word{i} ") }),
        );
        list = apply_event(&list, &words.event);
        now = derive_turns(Some(&now), &list, true);
    }
    assert!((0..199).all(|at| Arc::ptr_eq(&now.turns[at], &first.turns[at])));
    assert!(Arc::ptr_eq(&now.settled_turns, &first.settled_turns));
    assert_eq!(now.turns, split_turns(&group_timeline(&list), true));
    let steer = items(
        json!([{ "kind": "steer", "id": "s", "text": "Also check edge cases", "at": 999_999 }]),
    )[0]
    .clone();
    list = Timeline::new(list.iter().cloned().chain([steer]).collect());
    now = derive_turns(Some(&now), &list, true);
    assert_eq!(now.turns, split_turns(&group_timeline(&list), true));
    assert!(Arc::ptr_eq(&now.turns[0], &first.turns[0]));
    now = derive_turns(Some(&now), &list, false);
    assert_eq!(now.turns, split_turns(&group_timeline(&list), false));
}

// ---- settings, motion, the demo -----------------------------------------------------------

fn patch(value: Value) -> Map<String, Value> {
    value.as_object().unwrap().clone()
}

#[test]
fn saves_settings_one_at_a_time_and_puts_a_failed_save_back() {
    let mut flusher = SettingsFlusher::default();
    flusher.queue(&patch(json!({ "backdrop": { "strength": 0.5 } })));
    assert_eq!(
        flusher.flush(),
        Some(patch(json!({ "backdrop": { "strength": 0.5 } })))
    );
    flusher.queue(&patch(json!({ "backdrop": { "dim": 0.3 } })));
    assert_eq!((flusher.flush(), flusher.flush()), (None, None));
    assert_eq!(
        flusher.unsaved(),
        patch(json!({ "backdrop": { "strength": 0.5, "dim": 0.3 } }))
    );
    assert_eq!(
        flusher.saved(),
        Some(patch(json!({ "backdrop": { "dim": 0.3 } })))
    );
    flusher.queue(&patch(json!({ "pet": { "size": "large" } })));
    flusher.flush();
    // It fails: its change goes again, under the newer one.
    assert_eq!(
        flusher.failed(),
        Some(patch(
            json!({ "backdrop": { "dim": 0.3 }, "pet": { "size": "large" } })
        ))
    );
    assert_eq!(flusher.saved(), None);
    assert!(flusher.unsaved().is_empty());
}

#[test]
fn gives_escape_the_saved_width_back_not_the_squeezed_one() {
    let pane = PaneBounds {
        width: 530.0,
        min: 300.0,
        max: 530.0,
    };
    let drag = PaneDrag {
        start_x: 500.0,
        edge: PaneEdge::Left,
        pane,
        stored: Some(900.0),
    };
    assert_eq!(
        [540.0, 0.0, 2_000.0].map(|x| drag.moved(x)),
        [490.0, 530.0, 300.0]
    );
    assert_eq!(drag.stored, Some(900.0));
}

#[test]
fn steps_ambient_motion_on_a_shared_clock() {
    let step = 1_000.0 / motion::AMBIENT_FPS;
    assert_eq!(motion::until_next_step(step), step);
    assert_eq!(motion::until_next_step(step + 30.0), step - 30.0);
    // A timer that fired a little early doesn't run its step twice.
    assert_eq!(motion::until_next_step(2.0 * step - 1.0), step + 1.0);
}

#[test]
fn ships_the_demo_and_the_settings_of_a_new_install() {
    let demo = demo::load(NOW);
    assert_eq!(
        (demo.projects.len(), demo.chats.len(), demo.tabs.len()),
        (2, 6, 4)
    );
    assert_eq!(
        (demo.home_dir.as_str(), demo.active_tab_id.as_str()),
        ("/Users/demo", "t1")
    );
    let ids: HashSet<&str> = demo
        .projects
        .iter()
        .map(|project| project.id.as_str())
        .collect();
    assert!(
        demo.tabs
            .iter()
            .all(|tab| ids.contains(tab.project_id.as_str()))
    );
    // Its times go along with the clock.
    let week = 7.0 * DAY;
    assert!(
        demo.chats
            .iter()
            .all(|chat| (NOW - week..=NOW).contains(&chat.updated_at))
    );
    assert_eq!(
        demo::load(NOW + week).chats[0].updated_at,
        demo.chats[0].updated_at + week
    );
    assert!(std::ptr::eq(default_settings(), default_settings()));
}
