//! What the written tests don't cover: union choice, null beside absent, answers that come late or not at all.

use klein_wire::*;
use serde_json::{Value, json};
use std::future::Future;
use std::pin::pin;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll, Wake, Waker};

fn read<T: serde::de::DeserializeOwned>(value: Value) -> T {
    Payload::from(value).read().unwrap()
}

fn write<T: serde::Serialize>(value: &T) -> Value {
    Payload::of(value).value
}

fn klein() -> (FakeBridge, Klein) {
    let bridge = FakeBridge::new();
    (bridge.clone(), Klein::new(bridge))
}

#[test]
fn a_word_or_shape_from_a_newer_service_is_kept() {
    let event = json!({ "sessionId": "s", "event": { "type": "turn.dreamt", "about": ["sheep"] }, "new": 1 });
    let envelope: EventEnvelope = read(event);
    assert!(matches!(&envelope.event, AgentEvent::Unknown(value) if value["about"][0] == "sheep"));
    assert_eq!(
        write(&envelope.event),
        json!({ "type": "turn.dreamt", "about": ["sheep"] })
    );

    let provider: ProviderId = read(json!("abacus"));
    assert_eq!(provider, ProviderId::Unknown("abacus".into()));
    assert_eq!(write(&provider), json!("abacus"));
}

#[test]
fn one_unknown_entry_does_not_fail_the_others() {
    let events: Vec<EventEnvelope> = read(json!([
        { "sessionId": "s", "event": { "type": "message.delta", "text": 5 } },
        { "sessionId": "s", "event": { "type": "session.ended", "provider": "claude", "sessionId": "s", "timestamp": 1, "reason": "exit" } },
    ]));
    assert!(matches!(events[0].event, AgentEvent::Unknown(_)));
    assert!(
        matches!(&events[1].event, AgentEvent::SessionEnded(ended) if ended.reason.as_str() == "exit")
    );
    assert_eq!(events[1].event.provider(), Some(&ProviderId::Claude));
}

#[test]
fn what_is_left_out_does_not_cost_the_rest() {
    // A project from before they had colours: the page opened with it, and so does this window.
    let project: Project = read(json!({ "id": "p", "name": "atlas", "path": "/atlas" }));
    assert_eq!(
        (project.name.as_str(), project.color.as_str()),
        ("atlas", "")
    );
    let event = json!({ "type": "message.delta", "text": "hi" });
    assert!(
        matches!(read(event), AgentEvent::MessageDelta(delta) if delta.text == "hi" && delta.timestamp == 0.0)
    );
    // Without a literal to go by, a shape still needs what is its own.
    assert!(matches!(
        read(json!({ "nothing": "known" })),
        Reference::Unknown(_)
    ));
}

#[test]
fn a_reference_is_read_as_the_shape_that_knows_the_most_of_it() {
    assert!(matches!(read(json!("a")), Reference::Text(text) if text == "a"));
    assert!(matches!(
        read(json!({ "text": "a", "note": "b" })),
        Reference::TextNote(_)
    ));
    assert!(matches!(
        read(json!({ "text": "a", "note": "b", "label": "c" })),
        Reference::PassageReference(_)
    ));
    assert!(matches!(
        read(json!({ "thread": "a", "title": "b" })),
        Reference::ThreadReference(_)
    ));
    assert!(matches!(
        read(json!({ "mention": "file", "label": "a", "path": "b" })),
        Reference::Mention(Mention::File(_))
    ));
}

#[test]
fn null_and_absent_are_told_apart_where_typescript_does() {
    let changes = |pet| ProjectChanges {
        pet,
        ..Default::default()
    };
    assert_eq!(write(&changes(None)), json!({}));
    assert_eq!(write(&changes(Some(None))), json!({ "pet": null }));
    assert_eq!(
        write(&changes(Some(Some("cat".into())))),
        json!({ "pet": "cat" })
    );
    assert_eq!(read::<ProjectChanges>(json!({})), changes(None));
    assert_eq!(
        read::<ProjectChanges>(json!({ "pet": null })),
        changes(Some(None))
    );
}

#[test]
fn whole_numbers_are_written_as_javascript_writes_them() {
    let text =
        serde_json::to_string(&write(&json!([1.0, 1.5, 1_700_000_000_123.0, -0.0]))).unwrap();
    assert_eq!(text, "[1,1.5,1700000000123,0]");
}

#[test]
fn stored_bodies_are_read_as_entries_or_as_an_object() {
    for value in [
        json!([[7, { "output": "x" }]]),
        json!({ "7": { "output": "x" } }),
    ] {
        let bodies: ById<Body> = read(value);
        assert_eq!(bodies.0[&7]["output"], "x");
    }
}

#[test]
fn bytes_that_did_not_come_are_an_error() {
    assert!(
        Payload::from(json!({ "$blob": 0 }))
            .read::<Bytes>()
            .is_err()
    );
    let payload = Payload {
        value: json!({ "$blob": 1 }),
        blobs: vec![vec![1].into(), vec![2, 3].into()],
    };
    assert_eq!(payload.bytes(&payload.value).unwrap()[..], [2, 3]);
    assert_eq!(payload.read::<Bytes>().unwrap()[..], [2, 3]);
}

#[test]
fn a_recording_goes_as_the_bytes_of_its_samples() {
    let (bridge, klein) = klein();
    bridge.answer("dictation:transcribe", "hello");
    assert_eq!(klein.transcribe(&[0.5, -1.0]).wait().unwrap(), "hello");
    let heard = bridge.heard();
    assert_eq!(heard[0].args.values, [json!({ "$blob": 0 })]);
    assert_eq!(heard[0].args.blobs[0][..], [0, 0, 0, 63, 0, 0, 128, 191]);
}

#[test]
fn the_service_gets_its_snapshot_even_when_nobody_answers() {
    let (bridge, klein) = klein();
    let listening = klein.on_snapshot(|request| {
        request.answer(&[Tab {
            id: "one".into(),
            ..Default::default()
        }])
    });
    bridge.emit("klein:snapshot", "a");
    drop(listening);
    klein.on_snapshot(drop).keep();
    bridge.emit("klein:snapshot", "b");
    let heard = bridge.heard_on("app:snapshot");
    assert_eq!(
        (&heard[0][0], &heard[0][1][0]["id"]),
        (&json!("a"), &json!("one"))
    );
    assert_eq!(heard[1], [json!("b"), Value::Null]);
}

#[test]
fn a_flush_is_over_when_its_request_is_dropped() {
    let (bridge, klein) = klein();
    let kept: Arc<Mutex<Vec<FlushRequest>>> = Arc::default();
    let keep = kept.clone();
    klein
        .on_flush(move |request| keep.lock().unwrap().push(request))
        .keep();
    bridge.emit("klein:flush", &Value::Null);
    assert!(bridge.heard_on("app:flushed").is_empty());
    kept.lock().unwrap().pop().unwrap().done();
    assert_eq!(bridge.heard_on("app:flushed"), [Vec::<Value>::new()]);
}

#[test]
fn an_answer_reaches_then_whether_it_was_early_or_late() {
    let (bridge, klein) = klein();
    let seen: Arc<Mutex<Vec<Result<bool, WireError>>>> = Arc::default();
    let note = |seen: &Arc<Mutex<Vec<_>>>| {
        let seen = seen.clone();
        move |answer| seen.lock().unwrap().push(answer)
    };
    bridge
        .answer_once("session:release", &true)
        .fail_once("session:release", "No such session.");
    klein.release_session("s", true).then(note(&seen));
    klein.release_session("s", true).then(note(&seen));
    bridge.hold("session:release");
    klein.release_session("s", true).then(note(&seen));
    klein.release_session("s", true).then(note(&seen));
    assert_eq!(seen.lock().unwrap().len(), 2);
    bridge.release("session:release", Ok(json!(false).into()));
    bridge.release("session:release", Ok(json!("what").into()));
    assert!(!bridge.release("session:release", Ok(json!(false).into())));
    let unreadable = WireError::Unreadable {
        channel: "session:release".into(),
    };
    assert_eq!(
        *seen.lock().unwrap(),
        [
            Ok(true),
            Err(WireError::Service("No such session.".into())),
            Ok(false),
            Err(unreadable)
        ]
    );
    assert!(
        matches!(klein.list_chats().wait(), Err(WireError::Service(message)) if message.contains("chats:list"))
    );
}

#[test]
fn a_reply_is_a_future() {
    struct Count(Mutex<usize>);
    impl Wake for Count {
        fn wake(self: Arc<Self>) {
            *self.0.lock().unwrap() += 1;
        }
    }
    let (bridge, klein) = klein();
    bridge.hold("app:quit");
    let count = Arc::new(Count(Mutex::new(0)));
    let waker = Waker::from(count.clone());
    let mut reply = pin!(klein.quit());
    let mut context = Context::from_waker(&waker);
    assert!(reply.as_mut().poll(&mut context).is_pending());
    bridge.release("app:quit", Ok(Payload::default()));
    assert_eq!(*count.0.lock().unwrap(), 1);
    assert_eq!(reply.as_mut().poll(&mut context), Poll::Ready(Ok(())));
}

#[test]
fn a_listener_may_stop_and_start_others_while_it_hears() {
    let (bridge, klein) = klein();
    let other: Arc<Mutex<Option<Subscription>>> = Arc::default();
    *other.lock().unwrap() = Some(klein.on_focus_tab(|_| {}));
    let (stop, again) = (other.clone(), klein.clone());
    klein
        .on_focus_tab(move |_| {
            let started = again.on_run_started(|_| {});
            *stop.lock().unwrap() = Some(started);
        })
        .keep();
    bridge.emit("klein:focus-tab", "tab");
    assert!(other.lock().unwrap().is_some());
}
