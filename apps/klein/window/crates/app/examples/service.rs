//! Klein's window without a picture, held against the real service: `test/ui/native-window.sh` has Electron start it
//! where klein-window would be. It is started twice, as the first one reloads, and the second one closes the window.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use hayai::testing::TestApp;
use klein_app::{App, Ask, Keep, SendHow};
use klein_model::items::TimelineItem;
use klein_wire::{
    Args, Attachment, AttachmentOwner, AttachmentOwnerSessionId, AttachmentUpload, Bytes, Klein,
    PromptInput, SocketBridge, TabStatus, TimelineItemPermissionScope, WindowCommand, WindowState,
    WireError,
};
use serde_json::{Value, json};

const TAB: &str = "tab";
const CHAT: &str = "40af1cb3-5a0c-4d9a-84fb-465d65f21181";
const STEP: Duration = Duration::from_secs(10);
/// What UTF-8, JSON and UTF-16 each count differently.
const WORDS: &str = "grüße 你好 🦀 \"quoted\"\n\u{2028}second line";

struct Window {
    app: App,
    test: TestApp,
    klein: Klein,
    closed: Arc<AtomicBool>,
}

impl Window {
    fn turn(&mut self) {
        std::thread::sleep(Duration::from_millis(4));
        self.test.advance_ms(4);
    }

    fn until(&mut self, what: &str, mut there: impl FnMut(&App) -> bool) {
        let end = Instant::now() + STEP;
        while !there(&self.app) {
            let rows = || self.rows().join("\n  ");
            assert!(
                !self.closed.load(Ordering::SeqCst),
                "the service hung up before {what}"
            );
            assert!(
                Instant::now() < end,
                "no {what}. The chat has\n  {}",
                rows()
            );
            self.turn();
        }
    }

    fn answer<T: 'static>(&mut self, what: &str, ask: Ask<T>) -> Result<T, String> {
        let here = std::rc::Rc::new(std::cell::RefCell::new(None));
        let to = here.clone();
        ask.then(move |answer| *to.borrow_mut() = Some(answer));
        self.until(what, |_| here.borrow().is_some());
        here.take().unwrap()
    }

    fn rows(&self) -> Vec<String> {
        let tab = self.app.tab_now(TAB);
        let items = tab.iter().flat_map(|tab| tab.items.iter());
        items.map(|item| said(item)).collect()
    }

    fn says(app: &App, words: &str) -> bool {
        let tab = app.tab_now(TAB);
        tab.is_some_and(|tab| tab.items.iter().any(|item| said(item) == words))
    }

    fn send(&mut self, text: &str, attachments: Vec<Attachment>) {
        let input = PromptInput {
            text: text.to_owned(),
            attachments,
            ..PromptInput::default()
        };
        let sent = self.app.send(TAB, input, SendHow::default());
        self.answer("an answer to the prompt", sent)
            .expect("the prompt is taken");
    }

    fn settled(&mut self) {
        self.until("end of the turn", |app| {
            let tab = app.tab_now(TAB).unwrap();
            tab.status == TabStatus::Live && !tab.running
        });
    }
}

fn said(item: &TimelineItem) -> String {
    let item = serde_json::to_value(item).unwrap();
    let words = item["text"].as_str().or(item["message"].as_str());
    format!(
        "{}: {}",
        item["kind"].as_str().unwrap(),
        words.unwrap_or_default()
    )
}

/// One page, 200 by 100 points, red all over.
fn document() -> Vec<u8> {
    let draw = "1 0 0 rg 0 0 200 100 re f";
    format!(
        "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n\
         2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n\
         3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R>>endobj\n\
         4 0 obj<</Length {}>>stream\n{draw}\nendstream endobj\n\
         trailer<</Root 1 0 R>>\n%%EOF",
        draw.len()
    )
    .into_bytes()
}

fn main() {
    let state = PathBuf::from(std::env::var_os("KLEIN_TEST_STATE").expect("KLEIN_TEST_STATE"));
    let again = state.join("first").exists();
    let name = if again { "second" } else { "first" };
    let failed = state.join("failed");
    let before = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        // The service starts it again; the first failure is the one that says why.
        if !failed.exists() {
            _ = std::fs::write(&failed, info.to_string());
        }
        before(info);
        std::process::exit(1);
    }));

    let bridge = Arc::new(SocketBridge::from_environment().expect("the service is there"));
    let closed = Arc::new(AtomicBool::new(false));
    let hung_up = closed.clone();
    bridge.on_closed(move || hung_up.store(true, Ordering::SeqCst));
    let klein = Klein::over(bridge);
    let commands = Arc::new(Mutex::new(Vec::new()));
    let heard = commands.clone();
    klein
        .on_window_command(move |command| heard.lock().unwrap().push(command))
        .keep();

    let options = klein.window_options().wait().expect("how to open");
    assert_eq!((options.min_width, options.min_height), (720.0, 520.0));
    assert!(options.background.starts_with('#'), "{options:?}");
    let of_app = klein.clone();
    let slot = std::rc::Rc::new(std::cell::Cell::new(None));
    let to = slot.clone();
    let test = TestApp::new(options.width as f32, options.height as f32, move || {
        to.set(Some(App::new(of_app, Keep::in_memory())));
        hayai::col()
    });
    let mut window = Window {
        app: slot.get().unwrap(),
        test,
        klein,
        closed,
    };
    window.app.start();
    window.until("workspace", |app| {
        assert_eq!(app.boot_error.peek(), None);
        app.booted.peek()
    });
    assert_eq!(window.app.chats.peek()[0].title, "Example");
    if again {
        second(&mut window);
    } else {
        first(&mut window, &commands);
        // The next one only says "second" if this one's words reached it.
        std::fs::write(state.join("first"), "").unwrap();
        drop(window.klein.reload());
    }
    if again {
        std::fs::write(state.join("second"), "").unwrap();
        window.klein.window_close();
    }
    // The service asks for what is unsaved before it hangs up, so the window stays at work until then.
    let end = Instant::now() + STEP;
    while !window.closed.load(Ordering::SeqCst) {
        assert!(Instant::now() < end, "the service keeps the {name} window");
        window.turn();
    }
}

fn first(window: &mut Window, commands: &Mutex<Vec<WindowCommand>>) {
    let klein = window.klein.clone();
    let unknown = klein.ask_done("no:such-channel", Args::new()).wait();
    let refused = WireError::Service("No handler registered for 'no:such-channel'".to_owned());
    assert_eq!(unknown, Err(refused));

    // A turn, with a file made of every byte.
    window.until("the chat's agent", |app| {
        app.tab_now(TAB)
            .is_some_and(|tab| tab.status == TabStatus::Live)
    });
    let tab = window.app.tab_now(TAB).unwrap();
    assert_eq!(tab.chat_id.as_deref(), Some(CHAT));
    assert!(
        window
            .rows()
            .contains(&"assistant: Welcome back".to_owned()),
        "{:?}",
        window.rows()
    );
    let owner = AttachmentOwner::SessionId(AttachmentOwnerSessionId {
        session_id: tab.session_id.clone().unwrap(),
    });
    let file: Vec<u8> = (0..=255).cycle().take(300_001).collect();
    let upload = AttachmentUpload {
        name: "every byte.bin".to_owned(),
        mime_type: "application/octet-stream".to_owned(),
        data: Bytes::from(file.clone()),
    };
    let staged = window.app.stage_attachment(&owner, &upload);
    let staged = window
        .answer("the staged file", staged)
        .expect("the file is staged");
    assert_eq!(
        (staged.name.as_str(), staged.size),
        ("every byte.bin", 300_001.0)
    );
    assert!(
        std::fs::read(&staged.path).unwrap() == file,
        "the file arrived changed"
    );
    let path = staged.path.clone();
    window.send(WORDS, vec![staged]);
    window.until("the echo", |app| {
        Window::says(app, &format!("assistant: echo: {WORDS} {path}"))
    });
    window.settled();

    // A question on a card, answered.
    window.send("ask: keep-running", Vec::new());
    let mut card = None;
    window.until("the question", |app| {
        let tab = app.tab_now(TAB).unwrap();
        card = tab
            .items
            .iter()
            .find_map(|item| Some(item.permission()?.request.id.clone()));
        card.is_some()
    });
    let once = TimelineItemPermissionScope::Once;
    let app = window.app;
    drop(app.respond_permission(TAB, &card.unwrap(), true, once, None));
    window.until("what the agent made of it", |app| {
        Window::says(app, "assistant: permission allow")
    });
    window.settled();

    // Bytes the other way: a document goes, its picture comes.
    let pdf = Args::new().object(|o| o.put("id", "paper").put("bytes", Bytes::from(document())));
    let opened: Value = klein
        .ask("pdf:open", pdf)
        .wait()
        .expect("the document opens");
    let (width, height) = (
        opened["pages"][0]["width"].as_f64(),
        opened["pages"][0]["height"].as_f64(),
    );
    assert!(
        (width.unwrap() - 800.0 / 3.0).abs() < 0.01 && (height.unwrap() - 400.0 / 3.0).abs() < 0.01,
        "{opened}"
    );
    let page = json!({ "id": "paper", "page": 1, "scale": 1.5 });
    let drawn: Picture = klein
        .ask("pdf:render", Args::new().with(page))
        .wait()
        .expect("the page is drawn");
    assert_eq!((drawn.width, drawn.height), (400, 200));
    drawn.all([0, 0, 255, 255]);
    klein.tell("pdf:close", Args::new().with(json!({ "id": "paper" })));

    // A page drawn by the service, as events.
    let frames = Arc::new(Mutex::new(Vec::<Frame>::new()));
    let to = frames.clone();
    let listening = klein.listen("klein:surface-frame", move |frame: Frame| {
        to.lock().unwrap().push(frame)
    });
    let page = json!({
        "id": "box", "kind": "html", "width": 120, "height": 80, "scale": 2,
        "html": "<style>html,body{margin:0;height:100%;background:rgb(0,128,255)}</style>",
    });
    let _: Value = klein
        .ask("surface:open", Args::new().with(page))
        .wait()
        .expect("the page opens");
    window.until("its picture", |_| {
        let frames = frames.lock().unwrap();
        frames.last().is_some_and(|last| {
            assert_eq!(
                (last.id.as_str(), last.picture.width, last.picture.height),
                ("box", 240, 160)
            );
            let [_, _, width, height] = last.dirty;
            assert_eq!(last.picture.pixels.len(), width * height * 4);
            last.picture.pixels[..4] == [255, 128, 0, 255]
        })
    });
    drop(listening);
    klein.tell("surface:close", Args::new().with(json!({ "id": "box" })));

    // A setting comes back changed, and the window is told of its new colours.
    assert_eq!(window.app.settings.peek().theme.as_str(), "dark");
    window.app.set_setting("theme", json!("light"));
    window.until("the light look", |_| {
        let commands = commands.lock().unwrap();
        commands
            .iter()
            .any(|command| matches!(command, WindowCommand::Appearance { dark: false, .. }))
    });

    let state = WindowState {
        x: Some(40.0),
        y: Some(30.0),
        width: 1011.0,
        height: 701.0,
        focused: true,
        visible: true,
        scale: 2.0,
        ..WindowState::default()
    };
    klein.window_state(&state);
    let pane = || klein_model::closed_tabs::PaneSnapshot {
        draft: format!("Unsent {WORDS}"),
        ..Default::default()
    };
    window.app.register_pane(TAB, Some(std::rc::Rc::new(pane)));
}

fn second(window: &mut Window) {
    let options = window.klein.window_options().wait().unwrap();
    assert_eq!((options.width, options.height), (1011.0, 701.0));
    assert_eq!(
        (options.x, options.y, options.dark),
        (Some(40.0), Some(30.0), false)
    );
    let tab = window.app.tab_now(TAB).unwrap();
    let rows = window.rows();
    assert!(
        rows.iter()
            .any(|row| row.starts_with("assistant: echo: ") && row.contains(WORDS)),
        "{rows:?}"
    );
    assert!(
        rows.contains(&"assistant: permission allow".to_owned()),
        "{rows:?}"
    );
    let draft = tab.reopened.as_ref().and_then(|view| view.draft.clone());
    assert_eq!(draft, Some(format!("Unsent {WORDS}")));
    // The agent was kept, and goes on.
    window.settled();
    window.send("still here", Vec::new());
    window.until("the echo", |app| {
        Window::says(app, "assistant: echo: still here")
    });
    window.settled();
}

#[derive(serde::Deserialize)]
struct Picture {
    width: usize,
    height: usize,
    pixels: Bytes,
}

impl Picture {
    fn all(&self, color: [u8; 4]) {
        assert_eq!(self.pixels.len(), self.width * self.height * 4);
        let off = self
            .pixels
            .chunks_exact(4)
            .filter(|pixel| *pixel != color)
            .count();
        assert_eq!(
            off,
            0,
            "pixels of another colour, the first {:?}",
            &self.pixels[..4]
        );
    }
}

#[derive(serde::Deserialize)]
struct Frame {
    id: String,
    dirty: [usize; 4],
    #[serde(flatten)]
    picture: Picture,
}
