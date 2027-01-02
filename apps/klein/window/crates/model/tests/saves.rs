//! `timeline-saves.test.ts`, with the clock and the answers of the service passed in.

mod common;

use klein_model::items::Timeline;
use klein_model::state::{draft_tab, initial_timeline};
use klein_model::tab::{Tab, apply_to_tab};
use klein_model::timeline_saves::{SaveRequest, TimelineSaves, only_agent_progress};
use klein_model::{saved_rows, timeline};
use klein_wire::{AgentEvent, ProviderId, TabStatus, TimelineChange};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

const STALE: &str = "The saved timeline changed.";

fn event(mut fields: Value) -> AgentEvent {
    for (key, value) in [
        ("provider", json!("claude")),
        ("sessionId", json!("s")),
        ("timestamp", json!(1)),
    ] {
        fields.as_object_mut().unwrap().entry(key).or_insert(value);
    }
    serde_json::from_value(fields).unwrap()
}

fn agent(id: &str) -> AgentEvent {
    event(
        json!({ "type": "subagent.started", "subagent": { "id": id, "native": true, "background": true } }),
    )
}

fn agent_ends(id: &str) -> AgentEvent {
    let agent = json!({ "id": id, "native": true });
    event(
        json!({ "type": "subagent.completed", "subagent": agent, "outcome": "success", "summary": "Done." }),
    )
}

fn turn_starts() -> AgentEvent {
    event(json!({ "type": "turn.started", "turnId": "t" }))
}

fn turn_ends() -> AgentEvent {
    let result =
        json!({ "turnId": "t", "stopReason": "completed", "text": "", "filesChanged": [] });
    event(json!({ "type": "turn.completed", "turnId": "t", "result": result }))
}

fn step_with(agent: Option<&str>, input: Value) -> AgentEvent {
    static TOOLS: AtomicUsize = AtomicUsize::new(0);
    let id = format!("tool-{}", TOOLS.fetch_add(1, Ordering::Relaxed));
    let mut fields = json!({ "type": "tool.started", "tool": { "id": id, "name": "Bash", "kind": "shell", "input": input } });
    if let Some(agent) = agent {
        fields["subagentId"] = agent.into();
    }
    event(fields)
}

fn step(agent: &str) -> AgentEvent {
    step_with(Some(agent), json!({}))
}

fn prompt(id: &str) -> Value {
    json!({ "kind": "user", "id": id, "text": id })
}

fn tool(id: &str) -> Value {
    json!({ "kind": "tool", "id": id, "toolId": "t", "name": "Bash", "toolKind": "shell", "input": {}, "output": "ok", "status": "success" })
}

fn with_items(tab: &Tab, items: Timeline) -> Tab {
    Tab {
        items,
        ..tab.clone()
    }
}

/// The timeline with one more item, the others the same ones.
fn grown(items: &Timeline, item: Value) -> Timeline {
    let mut next = items.to_vec();
    next.push(Timeline::read([&item])[0].clone());
    Timeline::new(next)
}

/// Saved timelines in memory, one row per item, as the database keeps them.
#[derive(Default)]
struct Rows {
    chats: HashMap<String, Vec<(f64, Value)>>,
    next: f64,
}

impl Rows {
    fn change(&mut self, chat: &str, change: &TimelineChange) -> Result<Vec<f64>, String> {
        let saved = self.chats.remove(chat).unwrap_or_default();
        let result = self.changed(&saved, change);
        let (rows, kept) = match result {
            Ok((from, added)) => {
                let rows = added.iter().map(|(row, _)| *row).collect();
                (
                    Ok(rows),
                    saved[..from].iter().cloned().chain(added).collect(),
                )
            }
            Err(error) => (Err(error), saved),
        };
        self.chats.insert(chat.to_owned(), kept);
        rows
    }

    fn changed(
        &mut self,
        saved: &[(f64, Value)],
        change: &TimelineChange,
    ) -> Result<(usize, Vec<(f64, Value)>), String> {
        let place = |row: f64, from: usize| {
            saved
                .iter()
                .skip(from)
                .find(|(own, _)| *own == row)
                .ok_or(STALE.to_owned())
        };
        let from = match change.after {
            Some(after) => {
                saved
                    .iter()
                    .position(|(row, _)| *row == after)
                    .ok_or(STALE)?
                    + 1
            }
            None => 0,
        };
        let mut last = change.after.unwrap_or(0.0);
        let mut added = Vec::new();
        for entry in &change.rows {
            let entry = serde_json::to_value(entry).unwrap();
            let was = entry.as_f64().or(entry["row"].as_f64());
            let item = match (was, entry.get("item"), entry.get("change")) {
                (_, Some(item), _) => item.clone(),
                (Some(row), _, Some(change)) => apply_steps(&place(row, from)?.1, change)?,
                (Some(row), ..) => place(row, from)?.1.clone(),
                _ => unreachable!(),
            };
            last = match was.filter(|was| *was > last) {
                Some(was) => was,
                None => {
                    self.next += 1.0;
                    self.next
                }
            };
            self.next = self.next.max(last);
            added.push((last, item));
        }
        Ok((from, added))
    }

    fn items(&self, chat: &str) -> Vec<Value> {
        self.chats
            .get(chat)
            .into_iter()
            .flatten()
            .map(|(_, item)| item.clone())
            .collect()
    }
}

/// What the service does with a change to an agent's card.
fn apply_steps(saved: &Value, change: &Value) -> Result<Value, String> {
    let step = |at: &Value| {
        saved["items"]
            .get(at.as_f64().unwrap() as usize)
            .ok_or(STALE.to_owned())
    };
    let mut card = change["card"].clone();
    let steps = change["steps"].as_array().unwrap().iter().map(|entry| {
        if entry.is_number() {
            return step(entry).cloned();
        }
        entry
            .get("item")
            .cloned()
            .map_or_else(|| apply_steps(step(&entry["at"])?, &entry["change"]), Ok)
    });
    card["items"] = Value::Array(steps.collect::<Result<_, _>>()?);
    Ok(card)
}

struct Write {
    chat: String,
    items: Vec<Value>,
    change: TimelineChange,
}

/// A window with two open chats, saving into `saved`.
struct App {
    tabs: Vec<Arc<Tab>>,
    saves: TimelineSaves,
    saved: Rows,
    writes: Vec<Write>,
    fail: bool,
    now: f64,
}

impl App {
    fn new() -> Self {
        let open = |chat: &str| {
            let (chat_id, provider) = (Some(chat.to_owned()), Some(ProviderId::Claude));
            Arc::new(Tab {
                chat_id,
                provider,
                status: TabStatus::Live,
                ..draft_tab("p", "local")
            })
        };
        let tabs = vec![open("chat"), open("other")];
        let (saves, saved) = (
            TimelineSaves::default(),
            Rows {
                next: 1.0,
                ..Rows::default()
            },
        );
        let mut app = Self {
            tabs,
            saves,
            saved,
            writes: Vec::new(),
            fail: false,
            now: 1_000_000.0,
        };
        app.commit();
        app
    }

    /// A chat whose turn has ended and been saved, with two agents still at work.
    fn outlived() -> Self {
        let mut app = Self::new();
        app.on("chat", &[turn_starts(), agent("a"), agent("b")]);
        app.on("chat", &[turn_ends()]);
        app.advance(1_000.0);
        app.writes.clear();
        app
    }

    fn send(&mut self, requests: Vec<SaveRequest>) {
        for request in requests {
            let mut next = Some(request);
            while let Some(SaveRequest::Change { chat_id, change }) = next {
                let answer = if self.fail {
                    Err("The disk is full.".to_owned())
                } else {
                    self.saved.change(&chat_id, &change)
                };
                self.writes.push(Write {
                    chat: chat_id.clone(),
                    items: self.saved.items(&chat_id),
                    change,
                });
                next = self.saves.answered(&chat_id, answer);
            }
        }
    }

    fn commit(&mut self) {
        let requests = self.saves.changed(&self.tabs, self.now);
        self.send(requests);
    }

    fn advance(&mut self, ms: f64) {
        let until = self.now + ms;
        while let Some(due) = self.saves.due().filter(|due| *due <= until) {
            self.now = self.now.max(due);
            let requests = self.saves.tick(&self.tabs, self.now);
            self.send(requests);
        }
        self.now = until;
    }

    fn save(&mut self) {
        let tab = self.tab();
        let request = self.saves.save(&tab, self.now);
        self.send(request.into_iter().collect());
    }

    fn tab(&self) -> Arc<Tab> {
        self.tabs[0].clone()
    }

    fn edit(&mut self, update: impl FnOnce(&Tab) -> Tab) {
        self.tabs[0] = Arc::new(update(&self.tabs[0]));
        self.commit();
    }

    fn show(&mut self, items: Timeline) {
        self.edit(|tab| with_items(tab, items));
    }

    fn on(&mut self, chat: &str, events: &[AgentEvent]) {
        let tab = self
            .tabs
            .iter_mut()
            .find(|tab| tab.chat_id.as_deref() == Some(chat))
            .unwrap();
        *tab = events.iter().fold(tab.clone(), |tab, event| {
            apply_to_tab(&tab, event, true, None)
        });
        self.commit();
    }

    /// The chat as the last one saved `items`, and as a window finds it then.
    fn reopened(items: &[Value]) -> Self {
        let mut app = Self::new();
        // The empty chats it starts with.
        app.advance(1_000.0);
        app.writes.clear();
        let rows: Vec<Value> = items.iter().map(|item| json!({ "item": item })).collect();
        app.other_window(json!({ "rows": rows }));
        app
    }

    fn other_window(&mut self, change: Value) {
        self.saved
            .change("chat", &serde_json::from_value(change).unwrap())
            .unwrap();
    }

    fn load(&self) -> Timeline {
        let saved = &self.saved.chats["chat"];
        let rows: Vec<f64> = saved.iter().map(|(row, _)| *row).collect();
        saved_rows::load_timeline(&self.saved.items("chat"), &rows, None)
    }

    /// The last write has all the chat shows.
    fn assert_saved(&self) {
        let shown: Vec<Value> = self
            .tab()
            .items
            .iter()
            .map(|item| item.to_value())
            .collect();
        assert_eq!(self.writes.last().unwrap().items, shown);
    }
}

/// Rows that stay keep the ids of the window that saved them.
fn said(items: impl IntoIterator<Item = Value>) -> Vec<Value> {
    let unnamed = |mut item: Value| {
        item["id"] = "".into();
        item
    };
    items.into_iter().map(unnamed).collect()
}

fn shown(items: &Timeline) -> Vec<Value> {
    items.iter().map(|item| item.to_value()).collect()
}

#[test]
fn saves_steady_agent_activity_every_ten_seconds() {
    let mut app = App::outlived();
    for i in 0..120 {
        app.on("chat", &[step(if i % 2 == 1 { "a" } else { "b" })]);
        app.advance(500.0);
    }
    assert!(
        (5..=6).contains(&app.writes.len()),
        "{} writes",
        app.writes.len()
    );
}

#[test]
fn saves_the_last_activity_of_agents_that_go_quiet() {
    let mut app = App::outlived();
    app.on("chat", &[step("a")]);
    app.advance(5_000.0);
    assert!(app.writes.is_empty());
    app.advance(5_000.0);
    app.assert_saved();
    app.advance(60_000.0);
    assert_eq!(app.writes.len(), 1);
}

#[test]
fn saves_within_a_round_when_an_agent_ends() {
    let mut app = App::outlived();
    for id in ["a", "b"] {
        app.on("chat", &[step(id)]);
        app.advance(800.0);
        app.writes.clear();
        app.on("chat", &[agent_ends(id)]);
        app.advance(700.0);
        assert_eq!(app.writes.len(), 1);
        app.assert_saved();
    }
}

#[test]
fn saves_before_a_new_turn_which_waits_for_its_end() {
    let mut app = App::outlived();
    app.on("chat", &[step("a")]);
    app.advance(800.0);
    assert!(app.writes.is_empty());
    app.edit(|tab| Tab {
        running: true,
        ..with_items(tab, grown(&tab.items, prompt("And this?")))
    });
    assert_eq!(app.writes.len(), 1);
    app.assert_saved();
    app.on("chat", &[step("a"), step_with(None, json!({}))]);
    app.advance(60_000.0);
    assert_eq!(app.writes.len(), 1);
    app.on("chat", &[turn_ends()]);
    app.advance(700.0);
    assert_eq!(app.writes.len(), 2);
}

#[test]
fn saves_anything_else_in_the_chat_within_a_round() {
    let mut app = App::outlived();
    let asks = |agent: Option<&str>, id: &str| {
        let mut fields = json!({ "type": "permission.requested", "request": { "id": id, "kind": "shell", "title": "Run it?" } });
        agent
            .into_iter()
            .for_each(|agent| fields["subagentId"] = agent.into());
        event(fields)
    };
    let allowed = |agent: Option<&str>, id: &str| {
        let mut fields =
            json!({ "type": "permission.resolved", "requestId": id, "behavior": "allow" });
        agent
            .into_iter()
            .for_each(|agent| fields["subagentId"] = agent.into());
        event(fields)
    };
    let on = |event: AgentEvent| {
        move |tab: &Tab| (*apply_to_tab(&Arc::new(tab.clone()), &event, true, None)).clone()
    };
    let notice = json!({ "kind": "notice", "id": "n", "level": "info", "message": "Renamed." });
    type Change = Box<dyn Fn(&Tab) -> Tab>;
    let changes: Vec<Change> = vec![
        Box::new(move |tab| with_items(tab, grown(&tab.items, notice.clone()))),
        Box::new(on(asks(None, "p"))),
        Box::new(on(allowed(None, "p"))),
        Box::new(on(asks(Some("a"), "q"))),
        Box::new(on(allowed(Some("a"), "q"))),
        Box::new(on(agent("c"))),
        // Going back in the chat takes rows off its end.
        Box::new(|tab| {
            with_items(
                tab,
                Timeline::new(tab.items[..tab.items.len() - 1].to_vec()),
            )
        }),
    ];
    for change in changes {
        app.on("chat", &[step("a")]);
        app.edit(change);
        app.writes.clear();
        app.advance(700.0);
        app.assert_saved();
    }
}

#[test]
fn does_not_hold_off_another_chats_save() {
    let mut app = App::outlived();
    app.on("chat", &[step("a")]);
    app.advance(3_000.0);
    app.on(
        "other",
        &[turn_starts(), step_with(None, json!({})), turn_ends()],
    );
    app.advance(700.0);
    assert_eq!(
        app.writes
            .iter()
            .map(|write| write.chat.as_str())
            .collect::<Vec<_>>(),
        ["other"]
    );
}

#[test]
fn saves_when_the_window_hides_the_tab_closes_or_the_app_asks() {
    let mut app = App::outlived();
    app.on("chat", &[step("a")]);
    app.advance(800.0);
    for _ in 0..2 {
        let requests = app.saves.save_held(&app.tabs, app.now);
        app.send(requests);
        app.assert_saved();
    }
    assert_eq!(app.writes.len(), 1);
    // Closing and quitting go through save(), whatever waits.
    app.on("chat", &[step("a")]);
    app.save();
    assert_eq!(app.writes.len(), 2);
    app.saves.forget("chat");
    app.tabs.remove(0);
    app.commit();
    app.advance(60_000.0);
    assert_eq!(app.writes.len(), 2);
}

#[test]
fn saves_what_a_chat_held_when_its_session_is_let_go() {
    let mut app = App::outlived();
    app.on("chat", &[step("a")]);
    app.advance(800.0);
    let items = shown(&app.tab().items);
    app.edit(|tab| Tab {
        status: TabStatus::Cold,
        ..with_items(tab, Timeline::default())
    });
    assert_eq!(app.writes.last().unwrap().items, items);
    app.advance(60_000.0);
    assert_eq!(app.writes.len(), 1);
}

#[test]
fn does_not_wait_once_the_connection_is_lost() {
    let mut app = App::outlived();
    app.on("chat", &[step("a")]);
    app.advance(800.0);
    app.edit(|tab| Tab {
        ended: true,
        ..tab.clone()
    });
    app.advance(700.0);
    app.assert_saved();
}

#[test]
fn keeps_saving_after_a_failed_save() {
    let mut app = App::new();
    app.fail = true;
    app.on("chat", &[turn_starts(), agent("a"), turn_ends()]);
    app.save();
    app.fail = false;
    app.writes.clear();
    app.on("chat", &[step("a")]);
    app.advance(10_000.0);
    app.writes.retain(|write| write.chat == "chat");
    assert_eq!(app.writes.len(), 1);
    app.assert_saved();
}

#[test]
fn sends_nothing_for_a_chat_that_was_only_opened() {
    let mut app = App::reopened(&[prompt("a"), tool("b"), prompt("c")]);
    // The second time with ids of its own.
    for _ in 0..2 {
        let items = app.load();
        app.show(items);
        app.advance(5_000.0);
        assert!(app.writes.is_empty());
    }
}

#[test]
fn sends_the_turn_that_was_added() {
    let mut app = App::reopened(&[prompt("a"), tool("b")]);
    let items = app.load();
    app.show(items.clone());
    app.show(grown(&grown(&items, prompt("c")), tool("d")));
    app.advance(1_000.0);
    assert_eq!(app.writes.len(), 1);
    let change = serde_json::to_value(&app.writes[0].change).unwrap();
    assert_eq!(change["after"], json!(app.saved.chats["chat"][1].0));
    assert_eq!(
        change["rows"],
        json!([{ "item": prompt("c") }, { "item": tool("d") }])
    );
    assert_eq!(
        said(app.writes[0].items.clone()),
        said(shown(&app.tab().items))
    );
}

#[test]
fn names_rows_that_stay_whatever_changes_around_them() {
    let mut app = App::reopened(&[prompt("a"), tool("b"), tool("c"), tool("d"), tool("e")]);
    let items = app.load();
    app.show(items);
    let mut seed = 3_u64;
    let mut random = |n: usize| {
        seed = seed * 48_271 % 2_147_483_647;
        seed as usize % n
    };
    for round in 0..200 {
        let mut items = app.tab().items.to_vec();
        let at = random(items.len() + 1);
        let what = random(6);
        let made = |item: Value| Timeline::read([&item])[0].clone();
        match what {
            0 => items.insert(at, made(tool(&format!("new-{round}")))),
            1 if items.len() > 1 => drop((at < items.len()).then(|| items.remove(at))),
            2 if at < items.len() => {
                let mut changed = items[at].to_value();
                let text = if changed["kind"] == "user" {
                    "text"
                } else {
                    "output"
                };
                changed[text] = format!("t-{round}").into();
                items[at] = made(changed);
            }
            3 => {
                let to = (at + 2).min(items.len());
                let moved: Vec<_> = items.drain(at..to).collect();
                items.extend(moved);
            }
            4 => {}
            _ => items.push(made(prompt(&format!("p-{round}")))),
        }
        let next = if what == 4 {
            app.load()
        } else {
            Timeline::new(items)
        };
        app.show(next);
        app.advance(1_000.0);
        if what != 4 {
            assert_eq!(
                said(app.saved.items("chat")),
                said(shown(&app.tab().items)),
                "round {round}"
            );
        }
        assert!(
            app.saved.chats["chat"].is_sorted_by(|(a, _), (b, _)| a < b),
            "round {round}"
        );
    }
}

#[test]
fn sends_only_the_new_step_of_an_agent_at_work() {
    let mut app = App::outlived();
    app.on(
        "chat",
        &[step_with(Some("a"), json!({ "text": "x".repeat(10_000) }))],
    );
    app.advance(10_000.0);
    app.writes.clear();
    app.on("chat", &[step_with(Some("a"), json!({ "text": "second" }))]);
    app.advance(10_000.0);
    app.assert_saved();
    assert!(serde_json::to_string(&app.writes[0].change).unwrap().len() < 1_500);
}

#[test]
fn tracks_saves_from_the_first_turn_and_from_a_chat_without_rows() {
    let mut app = App::new();
    app.save();
    let items = Timeline::read([&prompt("a")]);
    app.show(items);
    app.save();
    assert_eq!(
        app.writes
            .iter()
            .map(|write| write.change.saves)
            .collect::<Vec<_>>(),
        [Some(0.0), Some(1.0)]
    );

    app.saves.forget("chat");
    let started = json!({
        "sessionId": "s", "chatId": "chat", "connectionId": "local", "projectId": "p", "provider": "claude", "cwd": "", "title": "",
        "timeline": [], "timelineRows": [], "timelineSaves": 3, "transcript": [{ "role": "user", "text": "back" }],
        "modelChangeSupported": false, "modelDiscoverySupported": false, "attachmentsSupported": false, "effortSupported": false,
        "steering": "none", "joinsTurns": false, "local": true, "running": false, "mode": "ask",
    });
    app.show(initial_timeline(&serde_json::from_value(started).unwrap()));
    app.save();
    assert_eq!(app.writes.last().unwrap().change.saves, Some(3.0));
}

fn change_of(request: Option<SaveRequest>) -> TimelineChange {
    match request {
        Some(SaveRequest::Change { change, .. }) => change,
        other => panic!("{other:?} is no change"),
    }
}

/// A chat loaded with its save number, so another window's save can be told.
fn loaded_at_five() -> App {
    let mut app = App::new();
    app.saves = TimelineSaves::default();
    app.tabs[0] = Arc::new(with_items(
        &app.tab(),
        saved_rows::load_timeline(&[prompt("a")], &[1.0], Some(5.0)),
    ));
    app
}

#[test]
fn takes_over_once_something_else_saved_the_chat() {
    let mut app = loaded_at_five();
    let add = |app: &mut App, id: &str| {
        app.tabs[0] = Arc::new(with_items(&app.tab(), grown(&app.tab().items, prompt(id))));
        app.saves.save(&app.tab(), 0.0)
    };
    assert_eq!(change_of(add(&mut app, "b")).saves, Some(5.0));
    let taken = change_of(app.saves.answered("chat", Err(STALE.to_owned())));
    assert!(taken.take.is_some() && taken.saves.is_none() && taken.after.is_none());
    assert_eq!(taken.rows.len(), 2);
    assert!(app.saves.answered("chat", Ok(vec![10.0, 11.0])).is_none());
    let next = change_of(add(&mut app, "c"));
    assert_eq!(
        (next.saves, next.after, next.rows.len()),
        (taken.take, Some(11.0), 1)
    );
}

#[test]
fn carries_the_save_number_forward_and_never_overwrites_another_window() {
    let mut app = loaded_at_five();
    let mut asked = Vec::new();
    for id in ["b", "c", "d"] {
        app.tabs[0] = Arc::new(with_items(&app.tab(), grown(&app.tab().items, prompt(id))));
        let mut request = app.saves.save(&app.tab(), 0.0);
        while request.is_some() {
            let change = change_of(request);
            asked.push(change.saves);
            let stale = change.saves == Some(6.0) || change.take.is_some();
            request = app.saves.answered(
                "chat",
                if stale {
                    Err(STALE.to_owned())
                } else {
                    Ok(vec![2.0])
                },
            );
        }
    }
    // What it lacks is for the store to tell: it is asked each time.
    assert_eq!(asked, [Some(5.0), Some(6.0), None, Some(6.0), None]);
}

#[test]
fn sends_everything_once_the_rows_were_changed_by_something_else() {
    let mut app = App::reopened(&[prompt("a"), tool("b")]);
    let items = app.load();
    app.show(items.clone());
    app.advance(1_000.0);
    app.other_window(json!({ "rows": [{ "item": prompt("other") }] }));
    app.show(grown(&items, prompt("c")));
    app.advance(1_000.0);
    assert_eq!(app.saved.items("chat"), shown(&app.tab().items));
    app.show(grown(&app.tab().items, prompt("d")));
    app.advance(1_000.0);
    assert_eq!(app.writes.last().unwrap().change.rows.len(), 1);
}

#[test]
fn sends_the_whole_timeline_to_a_service_from_before_rows() {
    let mut app = App::new();
    app.saves = TimelineSaves::default();
    let error = "Error invoking remote method 'timeline:change': Error: No handler registered for 'timeline:change'";
    app.tabs[0] = Arc::new(with_items(&app.tab(), Timeline::read([&prompt("a")])));
    change_of(app.saves.save(&app.tab(), 0.0));
    let whole = app.saves.answered("chat", Err(error.to_owned()));
    assert!(matches!(whole, Some(SaveRequest::Whole { items, .. }) if items.len() == 1));
    assert!(app.saves.answered("chat", Ok(Vec::new())).is_none());
    app.tabs[0] = Arc::new(with_items(&app.tab(), grown(&app.tab().items, prompt("b"))));
    let whole = app.saves.save(&app.tab(), 0.0);
    assert!(matches!(whole, Some(SaveRequest::Whole { items, .. }) if items.len() == 2));
}

#[test]
fn sends_again_after_a_failure_when_nothing_else_changed() {
    let mut app = App::new();
    app.saves = TimelineSaves::default();
    // Past the most that is saved, so what is saved isn't the tab's own list.
    let items: Vec<Value> = (0..2_500).map(|i| tool(&format!("t{i}"))).collect();
    app.tabs[0] = Arc::new(with_items(
        &app.tab(),
        Timeline::read([&prompt("a")].into_iter().chain(&items)),
    ));
    app.fail = true;
    app.save();
    app.fail = false;
    app.save();
    assert!(app.saved.items("chat").len() > 1_000);
    assert!(app.saves.save(&app.tab(), 0.0).is_none());
}

#[test]
fn sends_one_save_at_a_time_and_of_those_that_wait_only_the_last() {
    let mut app = App::new();
    app.saves = TimelineSaves::default();
    let mut sent = Vec::new();
    for id in ["a", "b", "c", "d"] {
        app.tabs[0] = Arc::new(with_items(&app.tab(), grown(&app.tab().items, prompt(id))));
        sent.extend(app.saves.save(&app.tab(), 0.0));
    }
    assert_eq!(sent.len(), 1);
    assert!(app.saves.is_saving("chat"));
    app.send(sent);
    assert_eq!(app.writes.len(), 2);
    assert!(!app.saves.is_saving("chat"));
    app.assert_saved();
}

#[test]
fn saves_the_last_state_of_a_closed_chat_and_lets_go_of_its_rows() {
    let mut app = App::new();
    app.saves = TimelineSaves::default();
    let first: Vec<_> = app.saves.save(&app.tab(), 0.0).into_iter().collect();
    app.tabs[0] = Arc::new(with_items(&app.tab(), Timeline::read([&prompt("later")])));
    assert!(app.saves.save(&app.tab(), 0.0).is_none());
    app.saves.forget("chat");
    app.send(first);
    app.assert_saved();
    app.save();
    assert_eq!(app.writes.len(), 3);
}

#[test]
fn sees_an_agents_own_agent_ending_however_deep() {
    let fold = |tab: &Arc<Tab>, event: AgentEvent| apply_to_tab(tab, &event, true, None);
    let mut nested = serde_json::to_value(agent("deep")).unwrap();
    nested["subagentId"] = "a".into();
    let before = fold(
        &fold(&Arc::new(draft_tab("p", "local")), agent("a")),
        serde_json::from_value(nested).unwrap(),
    );
    assert!(only_agent_progress(
        &before.items,
        &fold(&before, step("deep")).items
    ));
    assert!(!only_agent_progress(
        &before.items,
        &fold(&before, agent_ends("deep")).items
    ));
}

#[test]
fn a_timeline_read_again_has_ids_of_its_own() {
    let saved = [prompt("a"), tool("b")];
    let (first, second) = (
        timeline::restore_timeline(&saved),
        timeline::restore_timeline(&saved),
    );
    assert_ne!(first[0].id(), second[0].id());
}
