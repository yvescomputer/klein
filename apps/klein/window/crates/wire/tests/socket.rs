//! The connection itself, against a service made of a listener and the framing written out by hand.
#![cfg(unix)]

use klein_wire::bridge::{Args, Bridge, Payload, WireError};
use klein_wire::frame::{FrameError, Header, Limits, read_frame, write_frame};
use klein_wire::{Bytes, Klein, SocketBridge, WindowCommand};
use serde_json::{Value, json};
use std::io::{self, Cursor, Read, Write};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc;
use std::time::Duration;

const WAIT: Duration = Duration::from_secs(10);

fn frame(header: &str, blobs: &[&[u8]]) -> Vec<u8> {
    let mut out = (header.len() as u32).to_be_bytes().to_vec();
    out.extend_from_slice(header.as_bytes());
    blobs.iter().for_each(|blob| out.extend_from_slice(blob));
    out
}

/// Gives at most `1` byte at a time, with an interruption before each.
struct Drip(Cursor<Vec<u8>>, bool);

impl Read for Drip {
    fn read(&mut self, into: &mut [u8]) -> io::Result<usize> {
        self.1 = !self.1;
        if self.1 {
            return Err(io::ErrorKind::Interrupted.into());
        }
        let most = into.len().min(1);
        self.0.read(&mut into[..most])
    }
}

#[test]
fn messages_are_read_split_or_joined() {
    let mut bytes = frame(
        r#"{"t":"event","ch":"a","payload":[{"$blob":1},"é"],"blobs":[2,3,0]}"#,
        &[b"ab", b"cde", b""],
    );
    bytes.extend(frame(r#"{"t":"ok","id":7,"value":null}"#, &[]));
    bytes.extend(frame(r#"{"t":"err","id":8,"message":"No."}"#, &[]));
    let check = |from: &mut dyn Read| {
        let mut from = from;
        let (header, blobs) = read_frame(&mut from, Limits::default()).unwrap().unwrap();
        assert_eq!(
            (header.ch.as_deref(), header.payload),
            (Some("a"), Some(json!([{ "$blob": 1 }, "é"])))
        );
        assert_eq!(blobs, [&b"ab"[..], b"cde", b""].map(Bytes::from));
        let (header, blobs) = read_frame(&mut from, Limits::default()).unwrap().unwrap();
        assert_eq!((header.id, blobs.len()), (Some(7), 0));
        let (header, _) = read_frame(&mut from, Limits::default()).unwrap().unwrap();
        assert_eq!(header.message.as_deref(), Some("No."));
        assert!(read_frame(&mut from, Limits::default()).unwrap().is_none());
    };
    check(&mut Cursor::new(bytes.clone()));
    check(&mut Drip(Cursor::new(bytes), false));
}

#[test]
fn a_message_cut_short_is_an_error() {
    let whole = frame(r#"{"t":"event","ch":"a","blobs":[4]}"#, &[b"abcd"]);
    for length in 1..whole.len() {
        let read = read_frame(&mut Cursor::new(&whole[..length]), Limits::default());
        assert!(matches!(read, Err(FrameError::Io(_))), "{length}");
    }
}

#[test]
fn a_message_is_written_as_agreed() {
    let mut out = Vec::new();
    let header = Header {
        t: "call".into(),
        id: Some(3),
        ch: Some("x".into()),
        args: Some(vec![json!({ "$blob": 0 })]),
        ..Header::default()
    };
    write_frame(&mut out, header, &[vec![9, 8].into()], Limits::default()).unwrap();
    assert_eq!(
        out,
        frame(
            r#"{"t":"call","id":3,"ch":"x","args":[{"$blob":0}],"blobs":[2]}"#,
            &[&[9, 8]]
        )
    );
}

#[test]
fn too_large_is_refused_before_it_is_read() {
    let read = |bytes: Vec<u8>, limits| read_frame(&mut Cursor::new(bytes), limits);
    let limits = Limits::default();
    assert_eq!(
        (limits.header, limits.blob),
        (64 * 1024 * 1024, 256 * 1024 * 1024)
    );
    // Nothing follows the lengths: refused for what they say. At the limit it goes on, and finds the end.
    assert!(matches!(
        read(((64u32 << 20) + 1).to_be_bytes().to_vec(), limits),
        Err(FrameError::TooLarge)
    ));
    assert!(matches!(
        read((64u32 << 20).to_be_bytes().to_vec(), limits),
        Err(FrameError::Io(_))
    ));
    let blob = |length: u64| {
        frame(
            &format!(r#"{{"t":"event","ch":"a","blobs":[{length}]}}"#),
            &[],
        )
    };
    assert!(matches!(
        read(blob((256 << 20) + 1), limits),
        Err(FrameError::TooLarge)
    ));
    assert!(matches!(
        read(blob(256 << 20), limits),
        Err(FrameError::Io(_))
    ));
    assert!(matches!(
        read(blob(u64::MAX), limits),
        Err(FrameError::TooLarge)
    ));
    let many = frame(
        &json!({ "t": "event", "ch": "a", "blobs": vec![0; 4097] }).to_string(),
        &[],
    );
    assert!(matches!(read(many, limits), Err(FrameError::TooLarge)));
}

#[test]
fn too_large_is_not_written_at_all() {
    let small = Limits {
        header: 40,
        blob: 4,
        blobs: 2,
        all_blobs: 6,
    };
    let header = |text: &str| Header {
        t: "send".into(),
        ch: Some(text.into()),
        ..Header::default()
    };
    let mut out = Vec::new();
    assert!(matches!(
        write_frame(&mut out, header(&"x".repeat(40)), &[], small),
        Err(FrameError::TooLarge)
    ));
    assert!(matches!(
        write_frame(&mut out, header("x"), &[vec![0; 5].into()], small),
        Err(FrameError::TooLarge)
    ));
    for many in [vec![1, 1, 1], vec![4, 3]] {
        let blobs: Vec<Bytes> = many
            .into_iter()
            .map(|length| vec![0; length].into())
            .collect();
        assert!(matches!(
            write_frame(&mut out, header("x"), &blobs, small),
            Err(FrameError::TooLarge)
        ));
    }
    assert!(out.is_empty());
    write_frame(&mut out, header("x"), &[vec![0; 4].into()], small).unwrap();
}

#[test]
fn half_an_emoji_does_not_break_the_connection() {
    let text = r#"{"t":"event","ch":"a","payload":["cut \ud83d","\udc00 x","\ud83d\ude00","\\ud83d","\ud83d\n","\ud83d\ud83d\ude00"]}"#;
    let (header, _) = read_frame(&mut Cursor::new(frame(text, &[])), Limits::default())
        .unwrap()
        .unwrap();
    assert_eq!(
        header.payload.unwrap(),
        json!([
            "cut \u{fffd}",
            "\u{fffd} x",
            "😀",
            "\\ud83d",
            "\u{fffd}\n",
            "\u{fffd}😀"
        ])
    );
    for broken in [
        "{",
        "[]",
        r#"{"t":"a"} x"#,
        r#"{"t":"\ud83"}"#,
        "\\",
        r#"{"t":"\ud83d"#,
    ] {
        let read = read_frame(&mut Cursor::new(frame(broken, &[])), Limits::default());
        assert!(matches!(read, Err(FrameError::Broken)), "{broken}");
    }
}

// ---- Over a socket ----------------------------------------------------------------------

struct Service {
    stream: UnixStream,
}

impl Service {
    fn hear(&mut self) -> (Value, Vec<Bytes>) {
        let (header, blobs) = read_frame(&mut self.stream, Limits::default())
            .unwrap()
            .expect("a message");
        (serde_json::to_value(header).unwrap(), blobs)
    }

    fn say(&mut self, header: &Value, blobs: &[&[u8]]) {
        self.stream
            .write_all(&frame(&header.to_string(), blobs))
            .unwrap();
    }
}

fn connect_within(limits: Limits) -> (SocketBridge, Service) {
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    let name = format!(
        "klein-wire-{}-{}.sock",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    );
    let path: PathBuf = std::env::temp_dir().join(name);
    let listener = UnixListener::bind(&path).unwrap();
    let bridge = SocketBridge::connect_within(&path, "word", limits).unwrap();
    let (stream, _) = listener.accept().unwrap();
    std::fs::remove_file(&path).unwrap();
    stream.set_read_timeout(Some(WAIT)).unwrap();
    bridge.hello();
    let mut service = Service { stream };
    assert_eq!(service.hear().0, json!({ "t": "hello", "token": "word" }));
    (bridge, service)
}

fn connect() -> (SocketBridge, Service) {
    connect_within(Limits::default())
}

fn ask(
    bridge: &SocketBridge,
    channel: &str,
    args: Args,
) -> mpsc::Receiver<Result<Payload, WireError>> {
    let (tell, told) = mpsc::channel();
    bridge.call(
        channel,
        args,
        Box::new(move |answer| tell.send(answer).unwrap()),
    );
    told
}

#[test]
fn calls_are_answered_in_any_order_with_bytes_both_ways() {
    let (bridge, mut service) = connect();
    let first = ask(&bridge, "one", vec![json!(1)].into());
    let second = ask(
        &bridge,
        "two",
        Args::new().object(|object| object.put("jpeg", Bytes::from(vec![1, 2, 3]))),
    );
    let (one, _) = service.hear();
    let (two, blobs) = service.hear();
    assert_eq!(
        one,
        json!({ "t": "call", "id": one["id"], "ch": "one", "args": [1] })
    );
    assert_eq!(
        two,
        json!({ "t": "call", "id": two["id"], "ch": "two", "args": [{ "jpeg": { "$blob": 0 } }], "blobs": [3] })
    );
    assert_eq!(blobs[0][..], [1, 2, 3]);
    service.say(
        &json!({ "t": "ok", "id": two["id"], "value": { "$blob": 0 }, "blobs": [2] }),
        &[&[7, 8]],
    );
    service.say(
        &json!({ "t": "err", "id": one["id"], "message": "No such chat." }),
        &[],
    );
    // For nobody, and of a kind this window doesn't know.
    service.say(&json!({ "t": "ok", "id": 999 }), &[]);
    service.say(&json!({ "t": "wave" }), &[]);
    assert_eq!(
        second
            .recv_timeout(WAIT)
            .unwrap()
            .unwrap()
            .read::<Bytes>()
            .unwrap()[..],
        [7, 8]
    );
    assert_eq!(
        first.recv_timeout(WAIT).unwrap(),
        Err(WireError::Service("No such chat.".into()))
    );
}

#[test]
fn typed_calls_sends_and_events_cross() {
    let (bridge, mut service) = connect();
    let klein = Klein::new(bridge);
    let (tell, told) = mpsc::channel();
    klein
        .on_focus_tab(move |tab| tell.send(tab).unwrap())
        .keep();
    klein.set_dictation_recording(true);
    assert_eq!(
        service.hear().0,
        json!({ "t": "send", "ch": "dictation:recording", "args": [true] })
    );
    service.say(
        &json!({ "t": "event", "ch": "klein:focus-tab", "payload": { "not": "a string" } }),
        &[],
    );
    service.say(
        &json!({ "t": "event", "ch": "klein:focus-tab", "payload": "tab-1" }),
        &[],
    );
    assert_eq!(told.recv_timeout(WAIT).unwrap(), "tab-1");

    let reply = klein.search_chats("sheep");
    let (call, _) = service.hear();
    assert_eq!(
        (&call["ch"], &call["args"]),
        (&json!("chats:search"), &json!([{ "query": "sheep" }]))
    );
    service.say(&json!({ "t": "ok", "id": call["id"], "value": [{ "chatId": "c", "role": "user", "snippet": "s" }] }), &[]);
    assert_eq!(reply.wait().unwrap()[0].chat_id, "c");

    // An answer without a value: the service's `undefined`.
    let reply = klein.quit();
    let (call, _) = service.hear();
    service.say(&json!({ "t": "ok", "id": call["id"] }), &[]);
    reply.wait().unwrap();
}

#[test]
fn who_listens_before_the_first_call_misses_nothing() {
    let path = std::env::temp_dir().join(format!("klein-wire-{}-early.sock", std::process::id()));
    let listener = UnixListener::bind(&path).unwrap();
    let bridge = SocketBridge::connect(&path, "word").unwrap();
    std::fs::remove_file(&path).unwrap();
    let mut service = Service {
        stream: listener.accept().unwrap().0,
    };
    service.stream.set_nonblocking(true).unwrap();
    let nothing = read_frame(&mut service.stream, Limits::default());
    assert!(
        matches!(nothing, Err(FrameError::Io(error)) if error.kind() == io::ErrorKind::WouldBlock)
    );
    service.stream.set_nonblocking(false).unwrap();

    let klein = Klein::new(bridge);
    let (tell, told) = mpsc::channel();
    klein
        .on_window_command(move |command| tell.send(command).unwrap())
        .keep();
    let options = klein.window_options();
    assert_eq!(service.hear().0, json!({ "t": "hello", "token": "word" }));
    let (call, _) = service.hear();
    service.say(
        &json!({ "t": "event", "ch": "klein:window-command", "payload": { "command": "show" } }),
        &[],
    );
    let dark = json!({ "command": "appearance", "background": "#101010", "dark": true });
    service.say(
        &json!({ "t": "event", "ch": "klein:window-command", "payload": dark }),
        &[],
    );
    service.say(
        &json!({ "t": "event", "ch": "klein:window-command", "payload": { "command": "spin" } }),
        &[],
    );
    let how = json!({ "width": 1280, "height": 800, "minWidth": 720, "minHeight": 480, "maximized": false, "background": "#fff", "dark": false });
    service.say(&json!({ "t": "ok", "id": call["id"], "value": how }), &[]);
    let heard: Vec<_> = (0..3).map(|_| told.recv_timeout(WAIT).unwrap()).collect();
    let background = "#101010".to_owned();
    assert_eq!(
        heard,
        [
            WindowCommand::Show,
            WindowCommand::Appearance {
                background,
                dark: true
            },
            WindowCommand::Unknown
        ]
    );
    assert_eq!(options.wait().unwrap().min_width, 720.0);
}

#[test]
fn what_waits_fails_when_the_service_goes() {
    let (bridge, mut service) = connect();
    let (tell, told) = mpsc::channel();
    bridge.on_closed(move || tell.send(()).unwrap());
    let waiting = ask(&bridge, "one", Args::new());
    service.hear();
    drop(service);
    assert_eq!(waiting.recv_timeout(WAIT).unwrap(), Err(WireError::Closed));
    told.recv_timeout(WAIT).unwrap();
    assert_eq!(
        ask(&bridge, "two", Args::new()).recv_timeout(WAIT).unwrap(),
        Err(WireError::Closed)
    );
}

#[test]
fn an_oversized_message_from_the_service_closes_the_connection() {
    let (bridge, mut service) = connect();
    let waiting = ask(&bridge, "one", Args::new());
    service.hear();
    service
        .stream
        .write_all(&((64u32 << 20) + 1).to_be_bytes())
        .unwrap();
    assert_eq!(waiting.recv_timeout(WAIT).unwrap(), Err(WireError::Closed));
}

#[test]
fn an_oversized_call_fails_alone() {
    let (bridge, mut service) = connect_within(Limits {
        header: 200,
        blob: 4,
        ..Limits::default()
    });
    let long = ask(&bridge, "long", vec![json!("x".repeat(300))].into());
    let heavy = ask(&bridge, "heavy", Args::new().with(Bytes::from(vec![0; 5])));
    assert_eq!(long.recv_timeout(WAIT).unwrap(), Err(WireError::TooLarge));
    assert_eq!(heavy.recv_timeout(WAIT).unwrap(), Err(WireError::TooLarge));
    bridge.send("after", Args::new());
    assert_eq!(service.hear().0["ch"], "after");
}

#[test]
fn what_was_sent_arrives_before_the_connection_closes() {
    let (bridge, mut service) = connect();
    for _ in 0..50 {
        bridge.send("app:snapshot", vec![json!("x".repeat(10_000))].into());
    }
    bridge.send("app:flushed", Args::new());
    let reader = std::thread::spawn(move || {
        let heard = (0..51)
            .map(|_| service.hear().0["ch"].clone())
            .collect::<Vec<_>>();
        assert!(
            read_frame(&mut service.stream, Limits::default())
                .unwrap()
                .is_none()
        );
        heard
    });
    assert!(bridge.drain(WAIT));
    drop(bridge);
    assert_eq!(reader.join().unwrap()[50], "app:flushed");
}

#[test]
fn a_deeply_nested_answer_is_read() {
    let (bridge, mut service) = connect();
    let reply = ask(&bridge, "deep", Args::new());
    let (call, _) = service.hear();
    let nested = format!(
        r#"{{"t":"ok","id":{},"value":{}1{}}}"#,
        call["id"],
        "[".repeat(3000),
        "]".repeat(3000)
    );
    service.stream.write_all(&frame(&nested, &[])).unwrap();
    assert!(reply.recv_timeout(WAIT).unwrap().unwrap().value.is_array());
}
