//! The pet on the composer: what it acts out, where it walks, where it looks, and what it says it is.

#[path = "../../app/tests/common/mod.rs"]
mod world;

use hayai::{testing::{Picture, TestApp}, *};
use klein_app::{App, Keep, pets::PetState};
use klein_model::time::pin_clock;
use klein_wire::{Bytes, FakeBridge, Klein, TabStatus};
use klein_welcome::*;
use serde_json::{Value, json};
use std::{cell::Cell, rc::Rc};
use world::{service, workspace};

const NOW: f64 = 1_700_000_000_000.0;

/// Every cell in a colour of its own: red says the row, green the column.
fn sheet() -> Bytes {
    let (w, h) = (192 * 8, 208 * 11);
    let rgba = (0..w * h).flat_map(|at| [(at / w / 208 * 20 + 20) as u8, (at % w / 192 * 30 + 20) as u8, 99, 255]).collect();
    Picture { w: w as u32, h: h as u32, rgba }.png().into()
}

fn pet(version: u32, at: f64) -> Value {
    json!({ "id": "klein:miku", "source": "klein", "folder": "miku", "name": "Miku", "description": "Sings", "version": version, "updatedAt": at })
}

struct Seen {
    service: FakeBridge,
    app: App,
    window: TestApp,
    now: f64,
}

impl Seen {
    fn new(version: u32, visibility: &str, hero: bool) -> Seen {
        pin_clock(Some(NOW));
        let mut all = workspace();
        all["pets"] = json!([pet(version, 1.0)]);
        all["settings"]["pet"]["id"] = json!("klein:miku");
        all["settings"]["pet"]["visibility"] = json!(visibility);
        let service = service(&all);
        service.answer("pets:sheet", &sheet());
        let (slot, from) = (Rc::new(Cell::new(None)), service.clone());
        let to = slot.clone();
        let window = TestApp::new(900.0, 700.0, move || {
            klein_look::install();
            let app = App::new(Klein::new(from), Keep::in_memory());
            to.set(Some(app));
            let root = col().fill().bg(rgb(0));
            let pointer = pointer_in(root);
            let chat = memo(move || app.active_tab_id.get().and_then(|id| app.tab_signals(&id)).is_some());
            root.child(col().h(500.0)).child(col().w(700.0).h(100.0).bg(rgb(0x202020)).child_if(chat, move || {
                let tab = app.tab_signals("t1").unwrap();
                let draft = memo(move || {
                    let mut tab = (*tab.head.get()).clone();
                    (tab.status, tab.running) = (TabStatus::Draft, false);
                    std::sync::Arc::new(tab)
                });
                let (head, tab) = if hero { (draft, draft) } else { (tab.head, tab.tab) };
                composer_pet(app, head, tab, Perch { hero, active: signal(true), beside: signal(0.0), down: signal(0.0), pointer })
            }))
        });
        let mut seen = Seen { service, app: slot.get().unwrap(), window, now: NOW };
        seen.app.start();
        seen.go(60);
        seen.window.wait_background();
        // A chat that woke up has the last turn's end to cheer about.
        seen.go(if hero { 40 } else { 1600 });
        seen
    }
    fn go(&mut self, ms: u64) {
        for _ in 0..ms / 20 {
            self.now += 20.0;
            pin_clock(Some(self.now));
            self.window.advance_ms(20);
        }
        self.window.update();
    }
    fn events(&mut self, session: &str, events: impl IntoIterator<Item = Value>) {
        let all: Vec<Value> = events
            .into_iter()
            .map(|mut event| {
                for (key, value) in [("provider", json!("claude")), ("sessionId", json!(session)), ("timestamp", json!(self.now))] {
                    event[key] = value;
                }
                json!({ "sessionId": session, "event": event })
            })
            .collect();
        self.service.emit("klein:events", &all);
        self.go(40);
    }
    fn place(&self) -> Rect {
        self.window.get_role(Role::Button, "Miku").bounds()
    }
    /// Row and column of the cell that shows.
    fn cell(&mut self) -> (u32, u32) {
        let place = self.place();
        let [r, g, b, _] = self.window.picture().pixel((place.x + place.w / 2.0) as u32, (place.y + place.h / 2.0) as u32);
        assert_eq!(b, 99, "no pet there");
        ((u32::from(r) - 20) / 20, (u32::from(g) - 20) / 30)
    }
    fn says(&self, name: &str) -> bool {
        self.window.find_role(Role::Button, name).is_some()
    }
}

#[test]
fn acts_out_what_its_chat_does() {
    let mut w = Seen::new(1, "always", false);
    let place = w.place();
    // Medium: 64 high on the composer, its feet 5 % below the edge, 40 from the right.
    assert!((place.h - 64.0).abs() < 0.6 && (place.y - (500.0 - 60.8)).abs() < 0.6, "{place:?}");
    assert!((place.x + place.w - 660.0).abs() < 0.6, "{place:?}");
    assert_eq!(w.cell().0, PetState::Idle.row());
    w.window.assert_accessible();

    w.events("s-c1", [json!({ "type": "turn.started", "turnId": "t" })]);
    assert!(w.says("Miku: working"));
    assert_eq!(w.cell().0, PetState::Running.row());
    let before = w.cell().1;
    w.go(160);
    assert_ne!(w.cell().1, before);

    w.events("s-c1", [json!({ "type": "turn.completed", "turnId": "t", "status": "completed" })]);
    assert_eq!(w.cell().0, PetState::Jumping.row());
    w.go(1200);
    assert_ne!(w.cell().0, PetState::Jumping.row());

    // A click where nobody waits is a wave, once.
    w.window.click(w.window.get_role(Role::Button, "Miku"));
    w.go(40);
    assert_eq!(w.cell().0, PetState::Waving.row());
    w.go(900);
    assert_ne!(w.cell().0, PetState::Waving.row());
    // Read once, whoever draws it.
    assert_eq!(w.service.heard_on("pets:sheet").len(), 1);
}

#[test]
fn walks_to_the_chat_that_waits_and_goes_there() {
    let mut w = Seen::new(1, "always", false);
    w.app.activate("t2");
    w.go(100);
    w.app.activate("t1");
    w.go(100);
    w.events("s-c2", [
        json!({ "type": "turn.started", "turnId": "t" }),
        json!({ "type": "permission.requested", "turnId": "t", "request": { "id": "r1", "kind": "shell", "title": "Run it", "command": "ls" } }),
    ]);
    let home = w.place().x;
    w.go(300);
    assert_eq!(w.cell().0, PetState::RunningLeft.row());
    assert!(w.place().x < home && w.place().x > 40.0);
    w.go(1100);
    assert!((w.place().x - 40.0).abs() < 0.6, "{:?}", w.place());
    assert_eq!(w.cell().0, PetState::Waiting.row());
    assert!(w.says("Miku: New chat is waiting on your approval. Click to go there."));
    w.window.click(w.window.get_role(Role::Button, "Miku"));
    w.go(40);
    assert_eq!(w.app.active_tab_id.peek().as_deref(), Some("t2"));
}

#[test]
fn comes_only_while_something_happens_if_asked_to() {
    let mut w = Seen::new(1, "working", false);
    assert!(!w.says("Miku"));
    w.events("s-c1", [json!({ "type": "turn.started", "turnId": "t" })]);
    assert!(w.says("Miku: working"));
}

#[test]
fn greets_on_a_new_chat_and_watches_the_pointer() {
    let mut w = Seen::new(2, "always", true);
    assert_eq!(w.cell().0, PetState::Waving.row());
    w.go(1000);
    assert_eq!(w.cell().0, PetState::Idle.row());
    let place = w.place();
    let (x, y) = (place.x + place.w / 2.0, place.y + place.h * 0.4);
    // Straight up, then to the right, as the cells go.
    w.window.move_to(x, y - 200.0);
    w.go(40);
    assert_eq!(w.cell(), (9, 0));
    w.window.move_to(x + 120.0, y);
    w.go(40);
    assert_eq!(w.cell(), (9, 4));
    // On the pet itself it idles.
    w.window.move_to(x, y);
    w.go(40);
    assert_eq!(w.cell().0, PetState::Idle.row());
}

#[test]
fn a_notification_gets_one_cell() {
    let png = pet_icon(&sheet(), 3, 2).unwrap();
    let path = std::env::temp_dir().join(format!("klein-pet-{}.png", std::process::id()));
    std::fs::write(&path, png).unwrap();
    let cell = Picture::load(&path).unwrap();
    std::fs::remove_file(&path).unwrap();
    assert_eq!((cell.w, cell.h), (192, 208));
    assert_eq!((cell.pixel(0, 0), cell.pixel(191, 207)), ([80, 80, 99, 255], [80, 80, 99, 255]));
    assert!(pet_icon(b"no picture", 0, 0).is_none());
}
