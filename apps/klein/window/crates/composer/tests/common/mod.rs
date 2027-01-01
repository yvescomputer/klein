//! A chat's page with the composer on it, over the service the app's own tests use.
#![allow(dead_code, unused_imports)]

#[path = "../../../app/tests/common/mod.rs"]
mod world;

pub use world::*;

use hayai::testing::{Found, TestApp};
use hayai::{El, Input, Key, KeyEvent, Mods, Role};
use klein_app::Keep;
use klein_composer::Around;
use klein_wire::FakeBridge;
use serde_json::{Value, json};

pub const WIDE: (f32, f32) = (1160.0, 860.0);

/// The page of the tab in front.
pub fn open_with(service: FakeBridge, size: (f32, f32)) -> World {
    let mut world = World::drawn(service, Keep::in_memory(), size, |app| {
        hayai::col().fill().swap(app.active_tab_id, move |id: Option<String>| match id {
            Some(id) => klein_composer::for_tab(app, &id, hayai::col().fill(), Around::default()).fill(),
            None => hayai::col(),
        })
    });
    world.app.start();
    world.go(300);
    world
}
pub fn open() -> World {
    open_with(service(&workspace()), WIDE)
}
/// With these settings changed.
pub fn open_set(change: impl FnOnce(&mut Value)) -> World {
    let mut w = workspace();
    change(&mut w["settings"]);
    open_with(service(&w), WIDE)
}
pub fn vim() -> World {
    open_set(|s| s["composerVimMode"] = json!(true))
}

/// What the composer's hands do and see, in words.
pub trait Hands {
    fn text(&self) -> String;
    fn names(&self, role: Role) -> Vec<String>;
    fn button(&self, name: &str) -> El;
    fn has(&self, role: Role, name: &str) -> bool;
    fn says(&self, words: &str) -> bool;
    fn press(&mut self, name: &str);
    fn types(&mut self, text: &str);
    fn keys(&mut self, keys: &str);
    fn busy(&mut self) -> String;
    fn tip(&mut self, name: &str) -> String;
    fn sent(&self) -> Vec<String>;
}
impl Hands for World {
    fn text(&self) -> String {
        self.app.draft_text(&self.app.active_tab_id.peek().unwrap())
    }
    fn names(&self, role: Role) -> Vec<String> {
        self.window.elements().into_iter().filter(|f| f.role == role).map(|f| f.name).collect()
    }
    fn button(&self, name: &str) -> El {
        match self.window.find_role(Role::Button, name) {
            Some(e) => e,
            None => panic!("no button {name:?} among {:?}", self.names(Role::Button)),
        }
    }
    fn has(&self, role: Role, name: &str) -> bool {
        self.window.find_role(role, name).is_some()
    }
    /// Somewhere in a text or a name.
    fn says(&self, words: &str) -> bool {
        self.window.elements().iter().any(|f| f.name.contains(words) || f.text.as_ref().is_some_and(|t| t.contains(words)))
    }
    fn press(&mut self, name: &str) {
        let e = self.button(name);
        self.window.click(e);
        self.go(300);
    }
    fn types(&mut self, text: &str) {
        self.window.type_text(text);
        self.go(40);
    }
    /// One after another, as `esc d w shift+v`.
    fn keys(&mut self, keys: &str) {
        for k in keys.split(' ') {
            self.window.keys(k);
            self.go(20);
        }
    }
    /// A turn that runs in the first chat; its id.
    fn busy(&mut self) -> String {
        self.app.send("t1", world::says("First"), klein_app::SendHow::default());
        self.turn();
        let turn = self.last_turn();
        self.event("s-c1", json!({ "type": "turn.started", "turnId": turn }));
        self.go(300);
        turn
    }
    /// What a button says to the pointer resting on it.
    fn tip(&mut self, name: &str) -> String {
        let before: Vec<Option<String>> = self.window.elements().into_iter().map(|f| f.text).collect();
        let e = self.button(name);
        self.window.hover(e);
        let (x, y) = { let r = self.window.on_screen(e); (r.x + r.w * 0.4, r.y + r.h * 0.5) };
        self.window.move_to(x, y);
        self.go(1500);
        self.window.elements().into_iter().map(|f| f.text).filter(|t| t.is_some() && !before.contains(t)).flatten().collect::<Vec<_>>().join("\n")
    }
    fn sent(&self) -> Vec<String> {
        self.service.heard_on("session:prompt").iter().map(|a| a[0]["input"]["text"].as_str().unwrap_or_default().to_owned()).collect()
    }
}
