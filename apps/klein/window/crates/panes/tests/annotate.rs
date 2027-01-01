//! Commenting on a passage of a reply.

mod common;

use std::{cell::RefCell, rc::Rc};

use common::World;
use hayai::*;
use klein_panes::Annotator;
use serde_json::json;

type Said = Rc<RefCell<Vec<(String, Option<String>, bool)>>>;

struct Chat {
    world: World,
    said: Said,
    active: Signal<bool>,
}

/// Two replies with one of the user's messages between them; the last reply is still being written.
fn chat(size: (f32, f32)) -> Chat {
    let (said, slot) = (Said::default(), Rc::new(RefCell::new(None)));
    let (add, to) = (said.clone(), slot.clone());
    let world = World::new(size, json!({ "connectionId": "local", "items": [] }), move |_| {
        let (active, add) = (signal(true), add.clone());
        *to.borrow_mut() = Some(active);
        let notes = Annotator::new(active, move |text, note, focus| add.borrow_mut().push((text.to_owned(), note.map(str::to_owned), focus)));
        let line = |words: &str| text(words.to_owned()).label(words.to_owned());
        let first = notes.reply("a", col().children([line("Retries are in"), line("with some jitter")]), signal(true));
        let last = notes.reply("b", col().child(line("Still going")), signal(false));
        let thread = col().scroll().align(Align::Stretch).pad(20.0, 0.0).children([col().h(120.0), first, line("My question"), last, col().h(2000.0)]);
        col().children([notes.over(thread).grow(), text("Elsewhere")])
    });
    let active = slot.borrow().unwrap();
    Chat { world, said, active }
}

impl Chat {
    fn part(&mut self, name: &str, from: f32, to: f32) {
        let at = self.world.window.get(name).bounds();
        self.world.window.drag((at.x + from, at.y + at.h / 2.0), (at.x + to, at.y + at.h / 2.0));
        self.world.go(200);
    }
    fn open(&mut self) {
        self.part("Retries are in", 0.0, 60.0);
        self.click("Reply");
        self.world.go(200);
    }
    fn click(&mut self, name: &str) {
        let el = self.world.window.get(name);
        self.world.window.click(el);
    }
    fn has(&self, name: &str) -> bool {
        self.world.window.find(name).is_some()
    }
}

#[test]
fn a_selected_passage_goes_to_the_message_with_a_comment() {
    let mut chat = chat((900.0, 700.0));
    assert!(!chat.has("Reply"));
    chat.part("Retries are in", 0.0, 60.0);
    let text = selected_text().unwrap();
    let (offer, line) = (chat.world.window.get_role(Role::Button, "Reply").bounds(), chat.world.window.get("Retries are in").bounds());
    assert_eq!(offer.h, 30.0);
    // Eight over the selection, which is nine high on each side of its middle.
    assert!((offer.y + offer.h - (line.y + line.h / 2.0 - 17.0)).abs() <= 1.0, "{offer:?} {line:?}");
    chat.click("Reply");
    chat.world.go(200);
    assert!(!chat.has("Reply") && selected_text().is_none());
    assert!(chat.world.window.get("Comment on this passage").is_focused());
    chat.world.window.assert_accessible();
    chat.world.window.type_text(" Which ones? ");
    chat.world.window.key(Key::Enter);
    chat.world.go(200);
    assert_eq!(*chat.said.borrow(), [(text.trim().to_owned(), Some("Which ones?".to_owned()), true)]);
    assert!(!chat.has("Comment on this passage"));
}

#[test]
fn escape_forgets_it_and_a_click_elsewhere_keeps_it() {
    let mut chat = chat((900.0, 700.0));
    chat.open();
    chat.world.window.key(Key::Escape);
    chat.world.go(200);
    assert!(chat.said.borrow().is_empty() && !chat.has("Comment on this passage"));
    chat.open();
    chat.click("Elsewhere");
    chat.world.go(200);
    assert_eq!(chat.said.borrow().len(), 1);
    assert_eq!(chat.said.borrow()[0].1, None);
    chat.open();
    chat.click("Add to message");
    chat.world.go(200);
    assert_eq!(chat.said.borrow().len(), 2);
}

#[test]
fn leaving_the_chat_keeps_it_without_taking_the_keyboard() {
    let mut chat = chat((900.0, 700.0));
    chat.open();
    chat.active.set(false);
    chat.world.go(200);
    assert!(!chat.said.borrow()[0].2);
    chat.part("Retries are in", 0.0, 60.0);
    assert!(!chat.has("Reply"));
}

#[test]
fn only_one_finished_reply_is_offered() {
    let mut chat = chat((900.0, 700.0));
    chat.part("Still going", 0.0, 50.0);
    assert!(selected_text().is_some() && !chat.has("Reply"));
    chat.part("My question", 0.0, 50.0);
    assert!(selected_text().is_some() && !chat.has("Reply"));
    let (from, to) = (chat.world.window.get("Retries are in").bounds(), chat.world.window.get("Still going").bounds());
    chat.world.window.drag((from.x + 2.0, from.y + 5.0), (to.x + 40.0, to.y + 8.0));
    chat.world.go(200);
    assert!(!chat.has("Reply"));
    // Across the lines of one reply, and gone as the selection is.
    let to = chat.world.window.get("with some jitter").bounds();
    chat.world.window.drag((from.x + 2.0, from.y + 5.0), (to.x + 40.0, to.y + 8.0));
    chat.world.go(200);
    assert!(chat.has("Reply"));
    chat.click("My question");
    chat.world.go(200);
    assert!(!chat.has("Reply"));
}

#[test]
fn it_moves_with_the_text_and_fits_a_narrow_window() {
    let mut chat = chat((720.0, 520.0));
    chat.open();
    let field = chat.world.window.get("Comment on this passage");
    let before = field.bounds();
    assert!(before.x >= 20.0);
    let line = chat.world.window.get("Retries are in");
    let was = line.bounds().y;
    chat.world.window.move_to(300.0, 300.0);
    chat.world.window.wheel(0.0, 40.0);
    chat.world.go(400);
    let moved = was - line.bounds().y;
    assert!(moved.abs() > 1.0);
    assert!((before.y - field.bounds().y - moved).abs() < 1.0);
    chat.world.window.wheel(0.0, 400.0);
    chat.world.go(400);
    assert!(field.bounds().x < 0.0 && chat.said.borrow().is_empty());
}
