//! Klein's dialogs over an empty window, with a service that says what a test wants.
#![allow(dead_code)]

use hayai::{Key, Mods, testing::TestApp};
use klein_app::{App, Keep};
use klein_dialogs::Parts;
use klein_model::time::pin_clock;
use klein_wire::{FakeBridge, Klein, Payload, WireError};
use serde_json::{Value, json};

const NOW: f64 = 1_700_000_000_000.0;

pub struct World {
    pub service: FakeBridge,
    pub app: App,
    pub window: TestApp,
    now: f64,
}

pub fn project(id: &str, name: &str) -> Value {
    json!({ "id": id, "path": format!("/home/you/{name}"), "name": name, "color": "sage", "createdAt": NOW, "lastOpenedAt": NOW })
}

/// The bigger `ago`, the longer since it was used.
pub fn chat(id: &str, project: &str, title: &str, ago: f64) -> Value {
    json!({
        "id": id, "projectId": project, "connectionId": "local", "provider": "claude", "title": title,
        "createdAt": NOW - 1e9, "updatedAt": NOW - ago * 60_000.0, "messageCount": 2,
    })
}

pub fn saved_tab(id: &str, project: &str, chat: &str) -> Value {
    json!({ "id": id, "projectId": project, "connectionId": "local", "chatId": chat, "provider": "claude" })
}

pub fn machine(id: &str, label: &str, status: &str) -> Value {
    let kind = if id == "local" { "local" } else { "remote" };
    json!({ "id": id, "kind": kind, "label": label, "status": status })
}

/// A workspace with two chats open, asleep as they are after a start, the first one in front.
pub fn workspace() -> Value {
    let mut settings: Value = serde_json::from_str(include_str!(
        "../../../model/src/data/default-settings.json"
    ))
    .unwrap();
    settings["onboarded"] = json!(true);
    json!({
        "homeDir": "/home/you", "platform": "linux",
        "projects": [project("p1", "atlas"), project("p2", "notes")],
        "chats": [chat("c1", "p1", "Retry the fetch", 1.0), chat("c2", "p1", "Sort the list", 2.0), chat("c3", "p2", "Old idea", 3.0)],
        "connections": [machine("local", "studio", "connected")],
        "layout": { "tabs": [saved_tab("t1", "p1", "c1"), saved_tab("t2", "p1", "c2")], "activeTabId": "t1" },
        "mobile": { "running": false }, "update": null, "settings": settings,
        "computer": { "paused": false, "chats": [] }, "computerPrompts": [], "themes": [], "pets": [],
        "archiveKeepsWorking": true,
    })
}

/// What a start comes to: session `s-<chat>`, or `s-new` of chat `new`.
pub fn started(request: &Value) -> Value {
    let chat = request["chatId"].as_str().unwrap_or("new");
    json!({
        "sessionId": format!("s-{chat}"), "chatId": chat, "connectionId": request["connectionId"],
        "projectId": request["projectId"], "provider": request["provider"], "cwd": "/home/you/atlas",
        "title": "New chat", "transcript": [], "modelChangeSupported": true, "modelDiscoverySupported": false,
        "attachmentsSupported": true, "effortSupported": true, "steering": "native", "joinsTurns": true,
        "local": request["connectionId"] == "local", "running": false, "mode": "accept-edits",
        "timelineRead": request["timeline"] == "read",
    })
}

pub fn history(chat: &str) -> Value {
    json!({ "transcript": [], "timeline": [
        { "kind": "user", "id": format!("{chat}-ask"), "text": format!("What about {chat}?"), "turnId": format!("{chat}-turn") },
        { "kind": "assistant", "id": format!("{chat}-answer"), "text": "Done.", "streaming": false, "turnId": format!("{chat}-turn") },
    ] })
}

/// A service that answers everything a window asks of itself.
pub fn service(workspace: &Value) -> FakeBridge {
    let service = FakeBridge::new();
    service.answer("app:bootstrap", workspace);
    service.answer("chats:list", &workspace["chats"]);
    service.answer_with("session:start", |args| {
        Ok(Payload::of(&started(&args.values[0])))
    });
    service.answer_with("session:start-and-prompt", |args| {
        Ok(Payload::of(
            &json!({ "result": started(&args.values[0]["start"]) }),
        ))
    });
    service.answer_with("chats:history", |args| {
        Ok(Payload::of(&history(
            args.values[0]["chatId"].as_str().unwrap(),
        )))
    });
    service
        .answer("session:release", &true)
        .answer("timeline:change", &json!([]));
    service.answer(
        "providers:detect",
        &json!([
            { "provider": "claude", "installed": true, "authenticated": true },
            { "provider": "codex", "installed": true, "authenticated": true },
        ]),
    );
    service.answer("providers:models", &json!({
        "models": [{ "id": "opus", "displayName": "Opus", "isDefault": true, "reasoningEfforts": ["low", "high"] }, { "id": "haiku", "displayName": "Haiku" }],
        "modelChangeSupported": true, "effortSupported": true,
    }));
    for quiet in [
        "window:ready",
        "session:warm",
        "session:prompt",
        "session:retry",
        "session:interrupt",
        "session:close",
        "session:cancel-queued",
        "session:set-model",
        "session:set-mode",
        "session:set-effort",
        "permission:respond",
        "timeline:save",
        "layout:save",
        "draft:save",
        "chats:rename",
        "chats:archive",
        "chats:delete",
        "chats:pin",
        "app:pending-approvals",
    ] {
        service.answer(quiet, &Value::Null);
    }
    service
}

impl World {
    pub fn new() -> Self {
        Self::of(&workspace())
    }

    pub fn of(workspace: &Value) -> Self {
        Self::with(service(workspace), Keep::in_memory())
    }

    pub fn with(service: FakeBridge, keep: Keep) -> Self {
        Self::with_parts(service, keep, Parts::default())
    }

    pub fn with_parts(service: FakeBridge, keep: Keep, parts: Parts) -> Self {
        let mut world = Self::unstarted(service, keep, parts);
        world.app.start();
        world.go(100);
        world
    }

    /// With something of a test's own under the dialogs.
    pub fn beside(build: impl FnOnce(App) -> hayai::El + 'static) -> Self {
        let mut world = Self::build(service(&workspace()), Keep::in_memory(), Parts::default(), build);
        world.app.start();
        world.go(100);
        world
    }

    pub fn unstarted(service: FakeBridge, keep: Keep, parts: Parts) -> Self {
        Self::build(service, keep, parts, |_| hayai::col())
    }

    fn build(service: FakeBridge, keep: Keep, parts: Parts, under: impl FnOnce(App) -> hayai::El + 'static) -> Self {
        pin_clock(Some(NOW));
        let (to, from) = (
            std::rc::Rc::new(std::cell::Cell::new(None)),
            service.clone(),
        );
        let slot = to.clone();
        let window = TestApp::new(1280.0, 800.0, move || {
            klein_look::install();
            if std::env::var("KLEIN_THEME").is_ok_and(|t| t == "light") {
                klein_look::choose(|c| *c = klein_look::Choice::klein(false));
            }
            let app = App::new(Klein::new(from), keep);
            slot.set(Some(app));
            hayai::col().fill().child(under(app)).child(klein_dialogs::layer_with(app, parts))
        });
        Self {
            service,
            app: to.get().unwrap(),
            window,
            now: NOW,
        }
    }

    /// Lets this much time pass, and everything in it happen.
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

    /// Lets what was asked be answered, in no time.
    pub fn turn(&mut self) {
        for _ in 0..4 {
            self.window.update();
        }
    }

    pub fn emit(&mut self, channel: &str, event: &Value) {
        self.service.emit(channel, event);
        self.turn();
    }

    pub fn refuse(&self, channel: &str, words: &str) -> bool {
        self.service
            .release(channel, Err(WireError::Service(words.to_owned())))
    }

    pub fn allow(&self, channel: &str, answer: &Value) -> bool {
        self.service.release(channel, Ok(Payload::of(answer)))
    }

    /// What the service was asked last on this channel.
    pub fn heard(&self, channel: &str) -> Option<Vec<Value>> {
        self.service.heard_on(channel).pop()
    }

    /// Whether these words, or this name, are shown.
    pub fn sees(&self, words: &str) -> bool {
        self.window.find(words).is_some()
    }

    pub fn click(&mut self, name: &str) {
        let e = self.window.get(name);
        self.window.click(e);
        self.go(40);
    }

    pub fn key(&mut self, key: Key) {
        self.window.key(key);
        self.go(40);
    }

    pub fn ctrl(&mut self, key: Key) {
        self.window.key_with(key, Mods { ctrl: true, ..Mods::default() });
        self.go(40);
    }

    pub fn type_text(&mut self, text: &str) {
        self.window.type_text(text);
        self.go(40);
    }

    /// The name of what has the keyboard.
    pub fn focused(&self) -> String {
        let Some(e) = self.window.focused() else { return String::new() };
        self.window.semantics(e).label.or_else(|| self.window.elements().into_iter().find(|f| f.el == e).map(|f| f.name)).unwrap_or_default()
    }

    /// Checks what is shown now, and keeps a picture of it in `$KLEIN_PICTURES` for who wants to look.
    pub fn check(&mut self, name: &str) {
        if let Ok(to) = std::env::var("KLEIN_PICTURES") {
            self.window.picture().save(format!("{to}/{name}.png")).unwrap();
            let all = self.window.elements().into_iter().map(|f| format!("{:?}\t{}\t{:?}\t{:?}", f.role, f.name, f.text, f.bounds)).collect::<Vec<_>>();
            std::fs::write(format!("{to}/{name}.txt"), all.join("\n")).unwrap();
        }
        self.window.assert_accessible();
    }

    /// Every dialog that is open, and none left once they are closed.
    pub fn dialogs(&self) -> usize {
        self.window.tree().lines().filter(|l| l.trim_start().starts_with("Dialog ")).count()
    }
}

impl Drop for World {
    fn drop(&mut self) {
        self.app.close();
        pin_clock(None);
    }
}
