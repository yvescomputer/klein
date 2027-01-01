//! `branch-lookups.test.ts`, `stream-scheduler.test.ts`, `chat-walk.test.tsx` and the part of `bodies.test.tsx` that
//! isn't drawn, with the clock and the answers passed in.

use klein_model::bodies::{KeptBodies, WholeItems};
use klein_model::branch_lookups::{BranchLookups, BranchWorld, Branches};
use klein_model::chat_walk::{ChatWalk, WalkWorld, Way};
use klein_model::items::Timeline;
use klein_model::shared::timeline_rows::{Bodies, clip_text};
use klein_model::sidebar_shelves::{Snoozed, load_snoozed};
use klein_model::state::draft_tab;
use klein_model::stream_scheduler::{STREAM_CADENCE_MS, StreamScheduler};
use klein_model::tab::Tab;
use klein_wire::{AgentEvent, BranchInfo, DirTarget, EventEnvelope, PrState, TabStatus};
use serde_json::{Value, json};
use std::sync::Arc;

fn info(branch: &str, pr: PrState) -> Option<BranchInfo> {
    Some(BranchInfo {
        branch: branch.to_owned(),
        pr,
        ..BranchInfo::default()
    })
}

fn main_branch() -> Option<BranchInfo> {
    info("main", PrState::None)
}

struct Seen(Vec<&'static str>);

impl BranchWorld for Seen {
    fn target(&self, key: &str) -> Option<DirTarget> {
        (key != "unknown").then(|| DirTarget {
            project_id: key.to_owned(),
            ..DirTarget::default()
        })
    }

    fn seen(&self) -> Vec<String> {
        self.0.iter().map(|key| (*key).to_owned()).collect()
    }
}

struct Sidebar {
    lookups: BranchLookups,
    seen: Seen,
    asked: Vec<String>,
    waiting: Vec<String>,
    published: Vec<Branches>,
    now: f64,
}

impl Sidebar {
    fn seeing(seen: &[&'static str]) -> Self {
        Self {
            lookups: BranchLookups::default(),
            seen: Seen(seen.to_vec()),
            asked: Vec::new(),
            waiting: Vec::new(),
            published: Vec::new(),
            now: 1_000_000.0,
        }
    }

    fn collect(&mut self) {
        let asks = self.lookups.take_asks().into_iter().map(|(key, _)| key);
        for key in asks {
            self.asked.push(key.clone());
            self.waiting.push(key);
        }
        self.published.extend(self.lookups.take_published());
    }

    fn start(&mut self) {
        self.lookups.start(&self.seen, self.now);
        self.collect();
    }

    fn refresh(&mut self) {
        self.lookups.refresh(&self.seen, self.now);
        self.collect();
    }

    fn ask_now(&mut self, key: &str) {
        self.lookups.ask_now(key, &self.seen, self.now);
        self.collect();
    }

    fn settle(&mut self, key: &str, answer: Result<Option<BranchInfo>, ()>) {
        let at = self
            .waiting
            .iter()
            .position(|waiting| waiting == key)
            .unwrap();
        self.waiting.remove(at);
        self.lookups.answered(key, answer, &self.seen, self.now);
        self.collect();
    }

    fn answer(&mut self, key: &str) {
        self.settle(key, Ok(main_branch()));
    }

    fn answer_all(&mut self) {
        while let Some(key) = self.waiting.first().cloned() {
            self.answer(&key);
        }
    }

    fn advance(&mut self, ms: f64) {
        let until = self.now + ms;
        while let Some(due) = self.lookups.due().filter(|due| *due <= until) {
            self.now = self.now.max(due);
            self.lookups.tick(&self.seen, self.now);
            self.collect();
        }
        self.now = until;
    }

    fn take(&mut self) -> Vec<String> {
        std::mem::take(&mut self.asked)
    }
}

#[test]
fn asks_about_what_is_in_sight_four_at_a_time() {
    let mut sidebar = Sidebar::seeing(&["a", "b", "c", "d", "e", "f", "unknown"]);
    sidebar.start();
    assert_eq!(sidebar.take(), ["a", "b", "c", "d"]);
    sidebar.answer("b");
    assert_eq!(sidebar.take(), ["e"]);
    sidebar.answer_all();
    assert_eq!(sidebar.take(), ["f"]);
}

#[test]
fn draws_the_answers_together_and_not_at_all_when_nothing_changed() {
    let mut sidebar = Sidebar::seeing(&["a", "b", "c", "d", "e", "f"]);
    sidebar.start();
    sidebar.answer_all();
    assert_eq!(sidebar.published.len(), 1);
    assert_eq!(sidebar.published[0].len(), 6);
    sidebar.advance(60_000.0);
    assert_eq!(sidebar.asked.len(), 6 + 4);
    sidebar.answer_all();
    assert_eq!(sidebar.asked.len(), 12);
    assert_eq!(sidebar.published.len(), 1);
    sidebar.advance(60_000.0);
    sidebar.settle("a", Ok(info("main", PrState::Merged)));
    sidebar.answer_all();
    assert_eq!(sidebar.published.len(), 2);
    assert_eq!(sidebar.published[1]["a"], info("main", PrState::Merged));
}

#[test]
fn does_not_hold_an_answer_back_for_a_slow_one() {
    let mut sidebar = Sidebar::seeing(&["a", "slow"]);
    sidebar.start();
    sidebar.answer("a");
    assert!(sidebar.published.is_empty());
    sidebar.advance(500.0);
    assert_eq!(sidebar.published.len(), 1);
    sidebar.answer("slow");
    assert_eq!(sidebar.published.len(), 2);
}

#[test]
fn asks_again_each_minute_but_only_about_what_is_still_in_sight() {
    let mut sidebar = Sidebar::seeing(&["a", "b"]);
    sidebar.start();
    sidebar.answer_all();
    sidebar.take();
    sidebar.seen = Seen(vec!["b"]);
    sidebar.lookups.seen_changed(sidebar.now);
    sidebar.advance(59_000.0);
    assert!(sidebar.take().is_empty());
    sidebar.advance(1_000.0);
    assert_eq!(sidebar.take(), ["b"]);
    sidebar.answer_all();
    // Back in sight, with an answer older than a minute.
    sidebar.seen = Seen(vec!["a", "b"]);
    sidebar.lookups.seen_changed(sidebar.now);
    sidebar.advance(150.0);
    assert_eq!(sidebar.take(), ["a"]);
}

#[test]
fn asks_for_rows_that_come_into_sight_even_while_the_list_keeps_moving() {
    let mut sidebar = Sidebar::seeing(&[]);
    sidebar.start();
    sidebar.seen = Seen(vec!["a"]);
    for _ in 0..5 {
        sidebar.lookups.seen_changed(sidebar.now);
        sidebar.advance(50.0);
    }
    assert_eq!(sidebar.take(), ["a"]);
}

#[test]
fn asks_at_once_when_something_happened_though_four_are_out() {
    let mut sidebar = Sidebar::seeing(&["a", "b", "c", "d", "e"]);
    sidebar.start();
    sidebar.take();
    sidebar.ask_now("turned");
    assert_eq!(sidebar.take(), ["turned"]);
    // Asked about already, but that answer may be from before it happened.
    sidebar.ask_now("a");
    sidebar.ask_now("a");
    assert!(sidebar.take().is_empty());
    sidebar.answer("a");
    assert_eq!(sidebar.take(), ["a"]);
}

#[test]
fn starts_eight_at_most_when_many_turns_end_together() {
    let mut sidebar = Sidebar::seeing(&[]);
    sidebar.start();
    for i in 0..12 {
        sidebar.ask_now(&format!("t{i}"));
    }
    assert_eq!(sidebar.take().len(), 8);
    sidebar.answer_all();
    assert_eq!(sidebar.take(), ["t8", "t9", "t10", "t11"]);
}

#[test]
fn repeats_nothing_it_just_asked_when_the_window_is_focused_again() {
    let mut sidebar = Sidebar::seeing(&["a"]);
    sidebar.start();
    sidebar.answer_all();
    sidebar.take();
    sidebar.advance(3_000.0);
    sidebar.refresh();
    sidebar.refresh();
    assert!(sidebar.take().is_empty());
    // Late, not never: a branch may have been switched in between.
    sidebar.advance(7_000.0);
    assert_eq!(sidebar.take(), ["a"]);
    sidebar.answer_all();
    sidebar.advance(30_000.0);
    sidebar.refresh();
    assert_eq!(sidebar.take(), ["a"]);
}

#[test]
fn asks_nothing_while_stopped_and_catches_up_after() {
    let mut sidebar = Sidebar::seeing(&["a"]);
    sidebar.start();
    sidebar.lookups.stop();
    sidebar.settle("a", Ok(info("main", PrState::Open)));
    assert_eq!(sidebar.published.len(), 1);
    sidebar.take();
    sidebar.ask_now("a");
    sidebar.refresh();
    sidebar.lookups.seen_changed(sidebar.now);
    sidebar.advance(300_000.0);
    assert!(sidebar.take().is_empty());
    sidebar.start();
    assert_eq!(sidebar.take(), ["a"]);
}

#[test]
fn keeps_the_last_answer_when_a_lookup_fails_and_tries_again_in_a_minute() {
    let mut sidebar = Sidebar::seeing(&["a"]);
    sidebar.start();
    sidebar.settle("a", Ok(info("main", PrState::Open)));
    sidebar.advance(60_000.0);
    sidebar.settle("a", Err(()));
    assert_eq!(sidebar.published.len(), 1);
    sidebar.take();
    sidebar.advance(60_000.0);
    assert_eq!(sidebar.take(), ["a"]);
}

#[test]
fn does_not_let_lookups_that_never_answer_stop_the_rest() {
    let mut sidebar = Sidebar::seeing(&["s1", "s2", "s3", "s4", "a"]);
    sidebar.start();
    assert_eq!(sidebar.take(), ["s1", "s2", "s3", "s4"]);
    sidebar.advance(20_000.0);
    assert_eq!(sidebar.take(), ["a"]);
    sidebar.answer("a");
    assert_eq!(sidebar.published.len(), 1);
    // Those aren't started a second time on top.
    sidebar.advance(60_000.0);
    assert_eq!(sidebar.take(), ["a"]);
}

fn delta(session: &str, text: &str) -> EventEnvelope {
    let event = json!({ "provider": "claude", "sessionId": session, "turnId": "t1", "timestamp": 1, "type": "message.delta", "text": text });
    EventEnvelope {
        session_id: session.to_owned(),
        event: serde_json::from_value(event).unwrap(),
        ..EventEnvelope::default()
    }
}

fn words(fold: &[EventEnvelope]) -> Vec<&str> {
    let events = fold.iter().map(|envelope| &envelope.event);
    events
        .filter_map(|event| {
            if let AgentEvent::MessageDelta(delta) = event {
                Some(delta.text.as_str())
            } else {
                None
            }
        })
        .collect()
}

struct Stream {
    scheduler: StreamScheduler,
    active: &'static str,
    now: f64,
}

impl Stream {
    fn new() -> Self {
        Self {
            scheduler: StreamScheduler::new(256),
            active: "tab-a",
            now: 0.0,
        }
    }

    fn push(&mut self, batch: Vec<EventEnvelope>) -> klein_model::stream_scheduler::Pushed {
        let tab_of = |session: &str| match session {
            "s-a" => Some("tab-a"),
            "s-b" => Some("tab-b"),
            _ => None,
        };
        self.scheduler
            .push(batch, tab_of, Some(self.active), self.now)
    }

    fn say(&mut self, session: &str, text: &str) -> Vec<EventEnvelope> {
        self.push(vec![delta(session, text)]).fold
    }

    fn advance(&mut self, ms: f64) -> Vec<EventEnvelope> {
        self.now += ms;
        self.scheduler.tick(self.now)
    }
}

#[test]
fn folds_the_first_words_at_once_and_paces_the_rest() {
    let mut stream = Stream::new();
    assert_eq!(words(&stream.say("s-a", "Hello")), ["Hello"]);
    assert!(stream.advance(16.0).is_empty());
    assert!(stream.say("s-a", " world").is_empty());
    assert!(stream.advance(16.0).is_empty());
    assert!(stream.say("s-a", "!").is_empty());
    assert_eq!(stream.scheduler.due(), Some(STREAM_CADENCE_MS));
    assert_eq!(words(&stream.advance(1.0)), [" world!"]);
    stream.advance(100.0);
    assert_eq!(words(&stream.say("s-a", " Again")), [" Again"]);
}

#[test]
fn keeps_back_what_a_chat_behind_says_until_it_is_selected() {
    let mut stream = Stream::new();
    for i in 0..200 {
        assert!(stream.say("s-b", &format!("w{i} ")).is_empty());
        assert!(stream.advance(16.0).is_empty());
    }
    stream.active = "tab-b";
    let fold = stream.scheduler.flush_session("s-b", stream.now);
    assert_eq!(fold.len(), 1);
    assert!(words(&fold)[0].starts_with("w0 w1 ") && words(&fold)[0].ends_with("w199 "));
}

#[test]
fn drains_what_a_chat_behind_said_before_its_turn_ends() {
    let mut stream = Stream::new();
    stream.say("s-b", "Part 1 ");
    stream.say("s-b", "Part 2");
    let result = json!({ "turnId": "t1", "text": "Part 1 Part 2", "stopReason": "completed", "filesChanged": [] });
    let ends = json!({ "provider": "claude", "sessionId": "s-b", "turnId": "t1", "timestamp": 2, "type": "turn.completed", "result": result });
    let ends = EventEnvelope {
        session_id: "s-b".to_owned(),
        event: serde_json::from_value(ends).unwrap(),
        ..EventEnvelope::default()
    };
    let pushed = stream.push(vec![ends]);
    assert_eq!(pushed.fold.len(), 2);
    assert_eq!(words(&pushed.fold), ["Part 1 Part 2"]);
    assert!(matches!(pushed.fold[1].event, AgentEvent::TurnCompleted(_)));
    assert!(pushed.refresh);
    assert!(
        matches!(&pushed.notify[..], [(session, AgentEvent::TurnCompleted(_))] if session == "s-b")
    );
}

#[test]
fn flushes_everything_in_order() {
    let mut stream = Stream::new();
    stream.say("s-a", "A0");
    stream.advance(10.0);
    stream.say("s-a", " A1");
    stream.say("s-b", "B0");
    assert_eq!(
        words(&stream.scheduler.flush_all(stream.now)),
        [" A1", "B0"]
    );
    assert_eq!(stream.push(vec![delta("gone", "?")]).unknown.len(), 1);
}

#[test]
fn keeps_a_chats_words_in_order_when_it_is_left_and_reopened() {
    let mut stream = Stream::new();
    let mut said = Vec::new();
    said.extend(stream.say("s-a", "one "));
    said.extend(stream.say("s-a", "two "));
    stream.active = "tab-b";
    said.extend(stream.say("s-a", "three "));
    said.extend(stream.scheduler.flush_session("s-a", 0.0));
    stream.active = "tab-a";
    said.extend(stream.say("s-a", "four"));
    said.extend(stream.scheduler.flush_all(0.0));
    assert_eq!(words(&said).concat(), "one two three four");
}

/// The open chats, and the keys as a window hears them.
struct Chats {
    walk: ChatWalk,
    active: String,
    tabs: Vec<Arc<Tab>>,
    away: Snoozed,
    now: f64,
}

fn chat(id: &str, opened_at: Option<f64>) -> Arc<Tab> {
    let chat_id = Some(format!("chat-{id}"));
    Arc::new(Tab {
        id: id.to_owned(),
        chat_id,
        status: TabStatus::Live,
        opened_at,
        ..draft_tab("a", "local")
    })
}

impl Chats {
    fn new(tabs: Vec<Arc<Tab>>) -> Self {
        let mut walk = ChatWalk::default();
        walk.activated("a", 1_000_000.0);
        Self {
            walk,
            active: "a".to_owned(),
            tabs,
            away: Snoozed::default(),
            now: 1_000_000.0,
        }
    }

    fn four() -> Self {
        Self::new(["a", "b", "c", "d"].map(|id| chat(id, None)).to_vec())
    }

    fn go(&mut self, id: &str) {
        self.now += 10.0;
        self.active = id.to_owned();
        self.walk.activated(id, self.now);
    }

    fn hold(&mut self) {
        self.walk.look(true, self.now);
    }

    fn release(&mut self) {
        self.now += 10.0;
        self.walk.look(false, self.now);
    }

    fn step(&mut self, way: Way, direction: i32) -> String {
        self.now += 10.0;
        let world = WalkWorld {
            active_id: Some(&self.active),
            open: &self.tabs,
            listed: &self.tabs,
            away: &self.away,
        };
        if let Some(next) = self.walk.step(way, direction, &world, self.now) {
            self.walk.activated(&next, self.now);
            self.active = next;
        }
        self.active.clone()
    }

    fn press(&mut self) -> String {
        self.step(Way::Recent, 1)
    }

    fn presses<const N: usize>(&mut self) -> [String; N] {
        std::array::from_fn(|_| self.press())
    }
}

#[test]
fn goes_to_the_chat_before_and_between_the_two() {
    let mut chats = Chats::four();
    ["c", "b", "d"].into_iter().for_each(|id| chats.go(id));
    for expected in ["b", "d", "b"] {
        chats.hold();
        assert_eq!(chats.press(), expected);
        chats.release();
    }
}

#[test]
fn goes_further_back_while_ctrl_is_held_and_round_at_the_end() {
    let mut chats = Chats::four();
    ["c", "b", "d"].into_iter().for_each(|id| chats.go(id));
    chats.hold();
    assert_eq!(chats.presses::<3>(), ["b", "c", "a"]);
    assert!(chats.walk.walking());
    assert_eq!(chats.step(Way::Recent, -1), "c");
    assert_eq!(chats.presses::<2>(), ["a", "d"]);
    chats.presses::<2>();
    chats.release();
    assert!(!chats.walk.walking());
    // Those passed on the way were not opened: the one before is still where the walk began.
    chats.hold();
    assert_eq!(chats.presses::<2>(), ["d", "b"]);
}

#[test]
fn ends_when_the_window_loses_focus_or_the_release_went_elsewhere() {
    let mut chats = Chats::four();
    ["b", "c"].into_iter().for_each(|id| chats.go(id));
    chats.hold();
    chats.press();
    chats.walk.arrive(chats.now);
    assert!(!chats.walk.walking());
    chats.hold();
    assert_eq!(chats.press(), "c");
    chats.walk.look(false, chats.now);
    assert!(!chats.walk.walking());
}

#[test]
fn makes_one_step_at_a_time_with_no_key_held() {
    let mut chats = Chats::four();
    ["b", "c"].into_iter().for_each(|id| chats.go(id));
    assert_eq!(chats.presses::<3>(), ["b", "c", "b"]);
    assert!(!chats.walk.walking());
}

#[test]
fn takes_the_saved_times_for_chats_not_opened_since_the_start() {
    let mut chats = Chats::new(vec![
        chat("a", None),
        chat("b", Some(5.0)),
        chat("c", Some(9.0)),
        chat("d", None),
    ]);
    chats.hold();
    assert_eq!(chats.presses::<3>(), ["c", "b", "d"]);
}

#[test]
fn leaves_out_what_was_snoozed_since_and_an_empty_new_chat() {
    let mut chats = Chats::four();
    chats.tabs.push(Arc::new(draft_tab("a", "local")));
    chats.go("b");
    chats.now += 10.0;
    let entry =
        json!({ "at": chats.now, "until": chats.now + 9e6, "running": false, "unread": false });
    chats.away = load_snoozed(Some(&json!({ "chat-b": entry }).to_string()));
    chats.go("c");
    chats.hold();
    assert_eq!(chats.presses::<3>(), ["a", "d", "c"]);
    chats.release();
    ["b", "d"].into_iter().for_each(|id| chats.go(id));
    chats.hold();
    assert_eq!(chats.press(), "b");
}

#[test]
fn walks_the_list_as_it_was_when_the_walk_began() {
    let mut chats = Chats::four();
    chats.go("b");
    chats.hold();
    assert_eq!(chats.step(Way::List, 1), "c");
    chats.tabs = [2, 0, 1, 3].map(|at| chats.tabs[at].clone()).to_vec();
    assert_eq!(chats.step(Way::List, 1), "d");
    assert_eq!(chats.step(Way::List, 1), "a");
    assert_eq!(chats.step(Way::List, -1), "d");
    chats.release();
    chats.hold();
    assert_eq!(chats.press(), "b");
}

fn long_output(body: u64) -> String {
    format!("{}the last line of {body}", "line\n".repeat(200))
}

fn cut(id: &str, body: u64) -> Value {
    json!({
        "kind": "tool", "id": id, "toolId": id, "name": "Bash", "toolKind": "shell", "input": { "command": "pnpm test" }, "output": clip_text(&long_output(body)),
        "status": "success", "cut": { "id": body },
    })
}

#[test]
fn asks_once_for_rows_wanted_together_and_keeps_them() {
    let mut bodies = KeptBodies::default();
    for id in [2, 3, 4, 3] {
        assert!(bodies.want(id).is_none());
    }
    assert_eq!(bodies.take_asked(), [2.0, 3.0, 4.0]);
    // On its way, so not asked for again.
    assert!(bodies.want(2).is_none());
    assert!(bodies.take_asked().is_empty());
    let body = |text: &str| serde_json::from_value(json!({ "output": text })).unwrap();
    bodies.answered(
        &[2.0, 3.0, 4.0],
        Bodies::from_iter([(2, body("two")), (4, body("four"))]),
    );
    assert_eq!(bodies.want(2).unwrap()["output"], "two");
    // One that is gone shows what its row has, rather than being asked for again.
    assert!(bodies.want(3).unwrap().is_empty());
    assert!(bodies.take_asked().is_empty());
}

#[test]
fn gives_find_every_text_nested_ones_too() {
    let agent = json!({ "kind": "subagent", "id": "g", "subId": "g", "native": true, "startedAt": 0, "status": "success", "items": [cut("h", 8)] });
    let (light, prompt) = (
        cut("i", 7),
        json!({ "kind": "user", "id": "j", "text": "Hi" }),
    );
    let items = Timeline::read([&light, &agent, &prompt]);
    let mut whole = WholeItems::default();
    assert_eq!(whole.missing(&items), [7.0, 8.0]);
    assert!(whole.of(&items).same(&items));
    let body = |id| {
        (
            id,
            serde_json::from_value(json!({ "output": long_output(id) })).unwrap(),
        )
    };
    whole.answered(&[7.0, 8.0], Bodies::from_iter([7, 8].map(body)));
    assert!(whole.missing(&items).is_empty());
    let full = whole.of(&items);
    assert_eq!(full[0].tool().unwrap().output, long_output(7));
    assert_eq!(
        full[1].subagent().unwrap().items[0].tool().unwrap().output,
        long_output(8)
    );
    // A row that has nothing cut stays the same one.
    assert!(Arc::ptr_eq(&full[2], &items[2]));
    // And a row made whole does while the chat grows.
    let more = Timeline::read([&json!({ "kind": "user", "id": "k", "text": "More" })])[0].clone();
    let longer = Timeline::new(items.iter().cloned().chain([more]).collect());
    assert!(Arc::ptr_eq(&whole.of(&longer)[0], &full[0]));
}
