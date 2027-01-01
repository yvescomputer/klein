//! Settings over a service that says what a test wants.
#![allow(dead_code)]

use hayai::{testing::{Found, TestApp}, *};
use klein_app::{App, Keep, SettingsSection};
use klein_model::time::pin_clock;
use klein_wire::{FakeBridge, Klein, Payload, WireError};
use serde_json::{Value, json};
use std::{cell::Cell, rc::Rc, sync::{Arc, Mutex}};

pub const NOW: f64 = 1_700_000_000_000.0;
pub const DAY: f64 = 86_400_000.0;

pub fn project(id: &str, name: &str) -> Value {
    json!({ "id": id, "path": format!("/home/you/{name}"), "name": name, "color": "sage", "createdAt": NOW, "lastOpenedAt": NOW })
}
pub fn chat(id: &str, project: &str, title: &str, ago: f64) -> Value {
    json!({ "id": id, "projectId": project, "connectionId": "local", "provider": "claude", "title": title, "createdAt": NOW - 9.0 * DAY, "updatedAt": NOW - ago * 60_000.0, "messageCount": 2 })
}
pub fn archived(id: &str, title: &str, days: f64) -> Value {
    let mut c = chat(id, "p1", title, 0.0);
    c["archived"] = json!(true);
    c["archivedAt"] = json!(NOW - days * DAY);
    c
}

pub fn workspace() -> Value {
    let mut settings: Value = serde_json::from_str(include_str!("../../../model/src/data/default-settings.json")).unwrap();
    settings["onboarded"] = json!(true);
    json!({
        "homeDir": "/home/you", "platform": "linux",
        "projects": [project("p1", "atlas"), project("p2", "notes")],
        "chats": [chat("c1", "p1", "Retry the fetch", 1.0), chat("c2", "p2", "Sort the list", 2.0)],
        "connections": [{ "id": "local", "kind": "local", "label": "studio", "status": "connected" }],
        "layout": { "tabs": [], "activeTabId": null },
        "mobile": { "running": false }, "update": null, "settings": settings,
        "computer": { "paused": false, "chats": [] }, "computerPrompts": [], "themes": [], "pets": [],
        "archiveKeepsWorking": true,
    })
}

/// A service that answers what Settings asks when nothing is special.
pub fn service(workspace: &Value) -> FakeBridge {
    let s = FakeBridge::new();
    s.answer("app:bootstrap", workspace);
    s.answer("chats:list", &workspace["chats"]);
    // Saving answers with all of them, the change included.
    let now = Arc::new(Mutex::new(workspace["settings"].clone()));
    s.answer_with("settings:patch", move |args| {
        let mut now = now.lock().unwrap();
        for (k, v) in args.values[0].as_object().unwrap() {
            match (v.as_object(), now[k].as_object()) {
                (Some(new), Some(_)) if ["backdrop", "pet", "computer"].contains(&k.as_str()) => for (k2, v2) in new { now[k][k2] = v2.clone() },
                _ => now[k] = v.clone(),
            }
        }
        Ok(Payload::of(&*now))
    });
    s.answer("providers:detect", &json!([
        { "provider": "claude", "installed": true, "authenticated": true },
        { "provider": "codex", "installed": true, "authenticated": false },
    ]));
    s.answer("providers:models", &json!({
        "models": [{ "id": "opus", "displayName": "Opus", "isDefault": true, "reasoningEfforts": ["low", "high"] }, { "id": "haiku", "displayName": "Haiku" }],
        "modelChangeSupported": true, "effortSupported": true,
    }));
    s.answer("app:about", &json!({ "version": "1.0.1", "electron": "44.0.0", "update": { "state": "idle", "checkedAt": NOW } }));
    s.answer("usage:fetch", &json!([]));
    s.answer("backdrops:list", &json!([]));
    s.answer("backdrops:search", &json!({ "wallpapers": [], "page": 1, "lastPage": 1 }));
    s.answer("computer:overview", &json!({ "support": { "available": true, "dependencies": [{ "id": "grim", "label": "grim", "found": true, "needed": "screenshots" }] }, "state": { "paused": false, "chats": [] }, "apps": [], "profiles": [], "auditDir": "" }));
    s.answer("computer:omarchy", &json!({ "bind": { "state": "unavailable" }, "plugin": { "state": "unavailable" } }));
    s.answer("analytics:link", &json!({ "available": true, "linked": false }));
    for quiet in ["window:ready", "layout:save", "session:warm", "chats:archive", "chats:delete", "pets:sheet", "app:pending-approvals", "computer:stop", "computer:resume", "themes:open-folder", "pets:open-folder"] {
        s.answer(quiet, &Value::Null);
    }
    s
}

pub const CTRL: Mods = Mods { ctrl: true, alt: false, shift: false, meta: false };
pub const SHIFT: Mods = Mods { ctrl: false, alt: false, shift: true, meta: false };

/// The workspace with something else in it.
pub fn with(f: impl FnOnce(&mut Value)) -> Value {
    let mut w = workspace();
    f(&mut w);
    w
}

pub struct World {
    pub service: FakeBridge,
    pub app: App,
    pub window: TestApp,
    now: f64,
}
impl World {
    pub fn of(service: FakeBridge, size: (f32, f32)) -> World {
        pin_clock(Some(NOW));
        let (to, from) = (Rc::new(Cell::new(None)), service.clone());
        let slot = to.clone();
        let window = TestApp::new(size.0, size.1, move || {
            let app = App::new(Klein::new(from), Keep::in_memory());
            slot.set(Some(app));
            col().fill().bg(|| klein_look::tokens().background).child(klein_settings::settings(app)).child(klein_dialogs::layer(app))
        });
        let mut w = World { service, app: to.get().unwrap(), window, now: NOW };
        w.app.start();
        w.go(100);
        w
    }
    /// With Settings open at a page.
    pub fn at(service: FakeBridge, section: SettingsSection) -> World {
        World::of(service, (1280.0, 860.0)).opened(section)
    }
    pub fn opened(mut self, section: SettingsSection) -> World {
        self.app.open_settings_at(section);
        self.go(700);
        self
    }
    pub fn go(&mut self, ms: u64) {
        let mut left = ms;
        while left > 0 {
            let step = left.min(20);
            left -= step;
            self.now += step as f64;
            pin_clock(Some(self.now));
            self.window.advance_ms(step);
        }
        self.window.update();
    }
    pub fn all(&self, role: Role) -> Vec<Found> {
        self.window.elements().into_iter().filter(|f| f.role == role).collect()
    }
    pub fn has(&self, s: &str) -> bool {
        self.window.elements().iter().any(|f| f.text.as_deref().is_some_and(|t| t.contains(s)))
    }
    #[track_caller]
    pub fn says(&self, s: &str) {
        assert!(self.has(s), "nothing says \"{s}\"\n{}", self.window.tree());
    }
    #[track_caller]
    pub fn silent(&self, s: &str) {
        assert!(!self.has(s), "something says \"{s}\"\n{}", self.window.tree());
    }
    #[track_caller]
    pub fn press(&mut self, role: Role, name: &str) {
        let el = self.named(role, name);
        el.reveal();
        self.go(400);
        self.window.click(el);
        self.go(400);
    }
    #[track_caller]
    pub fn named(&self, role: Role, name: &str) -> El {
        let all = self.all(role);
        all.iter().find(|f| f.name == name).or_else(|| all.iter().find(|f| f.name.contains(name))).unwrap_or_else(|| panic!("no {role:?} \"{name}\"\n{}", self.window.tree())).el
    }
    /// A button that is there while the pointer is over what it belongs to.
    #[track_caller]
    pub fn press_on(&mut self, over: El, name: &str) {
        over.reveal();
        self.go(400);
        self.window.hover(over);
        self.go(300);
        self.press(Role::Button, name);
    }
    pub fn right_click_at(&mut self, x: f32, y: f32) {
        self.window.move_to(x, y);
        for down in [true, false] {
            self.window.input(Input::Button { button: PointerButton::Right, down });
        }
        self.go(200);
    }
    /// `named`, or nothing.
    pub fn find(&self, role: Role, name: &str) -> Option<El> {
        self.all(role).iter().find(|f| f.name == name).map(|f| f.el)
    }
    #[track_caller]
    pub fn on(&self, role: Role, name: &str) -> bool {
        self.window.semantics(self.named(role, name)).checked == Some(true)
    }
    #[track_caller]
    pub fn off(&self, role: Role, name: &str) -> bool {
        self.window.semantics(self.named(role, name)).disabled
    }
    /// Puts the keyboard into a field and types.
    #[track_caller]
    pub fn write(&mut self, field: &str, s: &str) {
        let el = self.named(Role::TextInput, field);
        el.reveal();
        self.go(400);
        self.window.click(el);
        self.window.type_text(s);
        self.go(60);
    }
    pub fn key(&mut self, key: Key) {
        self.key_with(key, Mods::default());
    }
    pub fn key_with(&mut self, key: Key, mods: Mods) {
        self.window.key_with(key, mods);
        self.go(200);
    }
    /// What the saves of settings held, one over the other.
    pub fn saved(&self) -> Value {
        let mut all = json!({});
        for args in self.sent("settings:patch") {
            for (k, v) in args[0].as_object().unwrap() {
                all[k] = v.clone();
            }
        }
        all
    }
    pub fn sent(&self, channel: &str) -> Vec<Vec<Value>> {
        self.service.heard_on(channel)
    }
    pub fn refuse(&mut self, channel: &str, words: &str) {
        assert!(self.service.release(channel, Err(WireError::Service(words.into()))), "nothing waits on {channel}");
        self.go(100);
    }
    pub fn allow(&mut self, channel: &str, answer: &Value) {
        assert!(self.service.release(channel, Ok(Payload::of(answer))), "nothing waits on {channel}");
        self.go(100);
    }
    pub fn emit(&mut self, channel: &str, event: &Value) {
        self.service.emit(channel, event);
        self.go(60);
    }
}
impl Drop for World {
    fn drop(&mut self) {
        if std::thread::panicking() {
            return;
        }
        // What is open says so to the app as it goes, which has to be there for that.
        for open in [self.app.settings_open, self.app.backgrounds_open, self.app.hatch_open] {
            open.set(false);
        }
        self.go(40);
        self.app.close();
        pin_clock(None);
    }
}

/// A picture in a `data:` address.
pub fn thumb(r: u8, g: u8, b: u8) -> String {
    let p = hayai::testing::Picture { w: 32, h: 18, rgba: [r, g, b, 255].repeat(32 * 18) };
    let bytes = p.png();
    const ABC: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::from("data:image/png;base64,");
    for c in bytes.chunks(3) {
        let n = u32::from(c[0]) << 16 | u32::from(*c.get(1).unwrap_or(&0)) << 8 | u32::from(*c.get(2).unwrap_or(&0));
        for i in 0..4 {
            out.push(if i <= c.len() { ABC[(n >> (18 - 6 * i)) as usize & 63] as char } else { '=' });
        }
    }
    out
}
