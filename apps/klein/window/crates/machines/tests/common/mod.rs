//! Klein with a service that says what a test wants, and one page or dialog in its window.
#![allow(dead_code)]

use hayai::{testing::{Found, TestApp}, *};
use klein_app::{App, Keep};
use klein_model::time::pin_clock;
use klein_wire::{FakeBridge, Klein, Payload, WireError};
use serde_json::{Value, json};
use std::{cell::{Cell, RefCell}, rc::Rc, time::Duration};

pub const NOW: f64 = 1_700_000_000_000.0;
pub const WIDE: (f32, f32) = (1000.0, 2400.0);

pub fn ago(minutes: f64) -> f64 {
    NOW - minutes * 60_000.0
}
pub fn local() -> Value {
    json!({ "id": "local", "kind": "local", "label": "studio", "status": "connected" })
}
pub fn server(id: &str, label: &str, status: &str) -> Value {
    json!({ "id": id, "kind": "remote", "label": label, "status": status, "url": "wss://100.64.10.8:12199" })
}
pub fn health(more: Value) -> Value {
    with(json!({
        "sampledAt": NOW, "platform": "linux", "arch": "x64", "cpus": 8, "cpuPercent": 10, "memoryTotal": 1e10, "memoryAvailable": 5e9, "pressure": "available", "reasons": [], "agents": 0, "commands": 0,
        "slots": 4, "compute": true,
    }), more)
}
pub fn with(mut a: Value, b: Value) -> Value {
    for (k, v) in b.as_object().unwrap() {
        a[k] = v.clone();
    }
    a
}
pub fn machines(all: &[Value]) -> Value {
    let all: Vec<Value> = all.iter().map(|c| if c["status"] == "connected" { json!({ "connection": c, "health": health(json!({})) }) } else { json!({ "connection": c }) }).collect();
    json!({ "machines": all, "settings": { "hostCompute": true, "secrets": {} }, "jobs": [], "workspaces": [], "pending": [] })
}
pub fn overview(more: Value) -> Value {
    with(json!({ "access": { "work": false, "screen": false, "agents": false }, "screen": { "id": "self", "name": "studio", "platform": "linux", "available": true }, "remoteAccess": true, "log": [] }), more)
}
pub fn pairing(secs: f64) -> Value {
    json!({
        "token": "token-123456", "fingerprint": "ab12cd34", "pairCode": { "code": "7K3QM-9TXWD", "expiresAt": NOW + secs * 1000.0 },
        "routes": [{ "label": "Tailscale", "url": "wss://100.64.10.5:12199/ws", "payload": "klein://connect?url=wss%3A%2F%2F100.64.10.5%3A12199%2Fws&token=token-123456" }],
    })
}

/// A service that answers what these pages ask, with these computers.
pub fn service(connections: &[Value], more: Value) -> FakeBridge {
    let service = FakeBridge::new();
    let mut settings: Value = serde_json::from_str(include_str!("../../../model/src/data/default-settings.json")).unwrap();
    settings["onboarded"] = json!(true);
    let start = with(json!({
        "homeDir": "/home/you", "platform": "linux", "projects": [], "chats": [], "connections": connections, "layout": { "tabs": [] }, "mobile": { "running": false }, "update": null,
        "settings": settings.clone(), "computer": { "paused": false, "chats": [] }, "computerPrompts": [], "themes": [], "pets": [], "archiveKeepsWorking": true,
    }), more);
    service.answer("app:bootstrap", &start).answer("chats:list", &json!([])).answer("providers:detect", &json!([
        { "provider": "claude", "installed": true, "authenticated": true }, { "provider": "codex", "installed": true, "authenticated": true },
    ]));
    service.answer_with("settings:patch", move |args| Ok(Payload::of(&with(settings.clone(), args.values[0].clone()))));
    let all = machines(connections);
    service.answer_with("machines:call", move |args| match args.values[0].as_str() {
        Some("snapshot" | "refresh") => Ok(Payload::of(&all)),
        other => Err(WireError::Service(format!("not asked for here: {other:?}"))),
    });
    service.answer("remote:overview", &overview(json!({}))).answer("remote:computers", &json!([])).answer("servers:discover-tailscale", &json!({ "running": true, "cliAvailable": true, "peers": [] }));
    service.answer("mobile:pairing", &pairing(300.0)).answer("mcp:standing", &json!([])).answer("sites:list", &json!([])).answer("accounts:signing-in", &Value::Null);
    service.answer("accounts:list", &json!([])).answer("accounts:standing", &json!({ "accounts": [], "switching": "automatic" }));
    for quiet in ["window:ready", "layout:save", "app:pending-approvals", "servers:remove", "servers:reconnect", "mobile:stop"] {
        service.answer(quiet, &Value::Null);
    }
    let paired = server("s9", "attic", "connecting");
    service.answer("servers:pair-code", &paired).answer("servers:add", &paired).answer("servers:update", &server("s1", "workshop two", "connected"));
    service
}

/// The dialogs, as the window has them over everything.
fn dialogs(app: App) -> El {
    klein_dialogs::layer_with(app, klein_dialogs::Parts { paired_access: Rc::new(|app| Some(klein_machines::paired_access(app))), changes: Rc::new(klein_panel::link_changes) })
}

pub struct World {
    pub service: FakeBridge,
    pub app: App,
    pub window: TestApp,
    now: f64,
}
impl World {
    /// `build` in a window of this size, once Klein has started.
    pub fn new(service: FakeBridge, size: (f32, f32), build: impl Fn(App) -> El + 'static) -> World {
        pin_clock(Some(NOW));
        let to = Rc::new(Cell::new(None));
        let (slot, from) = (to.clone(), service.clone());
        let window = TestApp::new(size.0, size.1, move || {
            klein_look::install();
            let app = App::new(Klein::new(from), Keep::in_memory());
            slot.set(Some(app));
            app.start();
            col().fill().child(dialogs(app)).child(col().fill().scroll().pad(32.0, 8.0).swap(app.booted, move |there: bool| if there { build(app) } else { col() }))
        });
        let mut w = World { service, app: to.get().unwrap(), window, now: NOW };
        w.go(300);
        w
    }
    /// One page of Settings.
    pub fn page(service: FakeBridge, section: &'static str) -> World {
        Self::new(service, WIDE, move |app| klein_machines::page(app, section))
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
    pub fn emit(&mut self, channel: &str, event: &Value) {
        self.service.emit(channel, event);
        self.go(60);
    }
    pub fn all(&self, role: Role, name: &str) -> Vec<Found> {
        self.window.elements().into_iter().filter(|f| f.role == role && f.name == name && f.bounds.w > 0.0).collect()
    }
    pub fn has(&self, role: Role, name: &str) -> bool {
        !self.all(role, name).is_empty()
    }
    #[track_caller]
    pub fn el(&self, role: Role, name: &str) -> El {
        match self.all(role, name).first() {
            Some(f) => f.el,
            None => panic!("no {role:?} {name:?} among {:?}", self.names(role)),
        }
    }
    pub fn names(&self, role: Role) -> Vec<String> {
        self.window.elements().into_iter().filter(|f| f.role == role && f.bounds.w > 0.0).map(|f| f.name).collect()
    }
    #[track_caller]
    pub fn press(&mut self, name: &str) {
        let e = self.el(Role::Button, name);
        self.window.click(e);
        self.go(300);
    }
    #[track_caller]
    pub fn pick(&mut self, role: Role, name: &str) {
        let e = self.el(role, name);
        self.window.click(e);
        self.go(300);
    }
    #[track_caller]
    pub fn write(&mut self, field: &str, text: &str) {
        let e = self.el(Role::TextInput, field);
        self.window.click(e);
        self.window.type_text(text);
        self.go(40);
    }
    pub fn says(&self, text: &str) -> bool {
        self.window.elements().iter().any(|f| f.bounds.w > 0.0 && (f.name.contains(text) || f.text.as_ref().is_some_and(|t| t.contains(text))))
    }
    #[track_caller]
    pub fn must_say(&self, text: &str) {
        assert!(self.says(text), "{text:?} is not among {:?}", self.window.elements().iter().filter(|f| f.bounds.w > 0.0 && !f.name.is_empty()).map(|f| f.name.clone()).collect::<Vec<_>>());
    }
    pub fn value(&self, field: &str) -> String {
        self.el(Role::TextInput, field).editing().buffer().text().to_string()
    }
    pub fn has_keyboard(&self, role: Role, name: &str) -> bool {
        self.window.focused().is_some_and(|e| self.all(role, name).iter().any(|f| f.el == e))
    }
    /// What the keyboard is on, for a message.
    pub fn keyboard(&self) -> Option<(Role, String)> {
        let at = self.window.focused()?;
        self.window.elements().into_iter().find(|f| f.el == at).map(|f| (f.role, f.name))
    }
    pub fn modals(&self) -> u32 {
        self.app.modals.peek() as u32
    }
    /// The arguments of the last call on a channel.
    #[track_caller]
    pub fn asked(&self, channel: &str) -> Vec<Value> {
        self.service.heard_on(channel).pop().unwrap_or_else(|| panic!("{channel} was not asked"))
    }
    pub fn allow(&mut self, channel: &str, answer: &Value) {
        assert!(self.service.release(channel, Ok(Payload::of(answer))));
        self.go(300);
    }
    pub fn refuse(&mut self, channel: &str, words: &str) {
        assert!(self.service.release(channel, Err(WireError::Service(words.to_owned()))));
        self.go(300);
    }
}
impl Drop for World {
    fn drop(&mut self) {
        self.app.close();
        pin_clock(None);
    }
}

/// What the page asked the system for.
pub type Heard = Rc<RefCell<Vec<String>>>;
pub const SOON: Duration = Duration::from_millis(1);
