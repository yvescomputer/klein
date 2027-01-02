//! Klein's first start on a computer with no agent, as `test/ui/onboarding.cjs` has it.
#![allow(dead_code)]

use hayai::testing::TestApp;
use hayai::*;
use klein_app::{App, Keep};
use klein_model::time::pin_clock;
use klein_wire::{FakeBridge, Klein, Payload};
use serde_json::{Value, json};
use std::{cell::Cell, rc::Rc};

pub const NOW: f64 = 1_700_000_000_000.0;
const PAGE: &str = "https://auth.openai.com/authorize?state=sample";

pub struct Welcome {
    pub service: FakeBridge,
    pub app: App,
    pub window: TestApp,
    now: f64,
}

pub fn agents(codex: Value) -> Value {
    let mut all = vec![codex];
    for id in ["claude", "cursor", "antigravity", "opencode", "pi"] {
        all.push(json!({ "provider": id, "installed": false }));
    }
    Value::Array(all)
}

pub fn codex(signed_in: bool) -> Value {
    json!({ "provider": "codex", "installed": true, "version": "9.9.9", "path": "/home/you/.local/bin/codex", "authenticated": signed_in })
}

pub fn no_codex() -> Value {
    json!({ "provider": "codex", "installed": false })
}

pub fn account(id: &str, name: &str) -> Value {
    json!({ "id": id, "provider": "codex", "name": name, "enabled": true, "signedIn": true })
}

pub fn workspace(dark: bool) -> Value {
    let mut settings: Value = serde_json::from_str(include_str!(
        "../../../model/src/data/default-settings.json"
    ))
    .unwrap();
    settings["onboarded"] = json!(false);
    settings["theme"] = json!(if dark { "dark" } else { "light" });
    json!({
        "homeDir": "/home/you", "platform": "linux", "projects": [], "chats": [],
        "connections": [{ "id": "local", "kind": "local", "label": "studio", "status": "connected" }],
        "layout": { "tabs": [], "activeTabId": null }, "mobile": { "running": false }, "update": null,
        "settings": settings, "editors": ["code"], "defaultEditor": "code", "computer": { "paused": false, "chats": [] },
        "computerPrompts": [], "themes": [], "pets": [], "archiveKeepsWorking": true,
    })
}

pub fn service(workspace: &Value) -> FakeBridge {
    let service = FakeBridge::new();
    service
        .answer("app:bootstrap", workspace)
        .answer("chats:list", &json!([]))
        .answer("providers:detect", &agents(no_codex()))
        .answer("agent-setup:state", &Value::Null)
        .answer("accounts:signing-in", &Value::Null);
    let settings = std::sync::Mutex::new(workspace["settings"].clone());
    service.answer_with("settings:patch", move |args| {
        let mut all = settings.lock().unwrap();
        for (key, value) in args.values[0].as_object().unwrap() {
            all[key] = value.clone();
        }
        Ok(Payload::of(&*all))
    });
    for quiet in [
        "window:ready", "agent-setup:start", "agent-setup:stop", "agent-setup:forget", "accounts:stop",
        "accounts:change", "accounts:remove", "accounts:prefer", "accounts:set-switching", "layout:save", "app:pending-approvals",
        "shell:open-external",
    ] {
        service.answer(quiet, &Value::Null);
    }
    service.hold("accounts:sign-in");
    have(&service, json!([account("default", "Default account")]));
    service
}

/// The accounts of Codex from now on.
pub fn have(service: &FakeBridge, accounts: Value) {
    service
        .answer("accounts:list", &accounts)
        .answer("accounts:standing", &json!({ "accounts": accounts, "switching": "automatic" }));
}

impl Welcome {
    pub fn new(dark: bool, width: f32, height: f32, scale: f32) -> Self {
        Self::with(service(&workspace(dark)), dark, width, height, scale)
    }

    pub fn with(service: FakeBridge, dark: bool, width: f32, height: f32, scale: f32) -> Self {
        pin_clock(Some(NOW));
        klein_look::set_scale(scale);
        klein_look::choose(|c| *c = klein_look::Choice::klein(dark));
        let (to, from) = (Rc::new(Cell::new(None)), service.clone());
        let slot = to.clone();
        let options = WindowOptions {
            width: width as u32,
            height: height as u32,
            background: klein_look::tokens().background,
            ..Default::default()
        };
        let window = TestApp::with(options, scale, move || {
            klein_look::install();
            let app = App::new(Klein::new(from), Keep::in_memory());
            slot.set(Some(app));
            col().fill().bg(|| klein_look::tokens().background).children([
                klein_look::watch_scale(),
                col().pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0)).focusable().skip_tab().focus_ring(false).label("Chat"),
                klein_welcome::welcome(app),
            ])
        });
        let mut world = Self { service, app: to.get().unwrap(), window, now: NOW };
        world.app.start();
        world.go(1500);
        world
    }

    /// Lets this much time pass, and everything in it happen.
    pub fn go(&mut self, ms: u64) {
        let mut left = ms;
        while left > 0 {
            let step = left.min(25);
            left -= step;
            self.now += step as f64;
            pin_clock(Some(self.now));
            self.window.advance_ms(step);
        }
        self.window.update();
    }

    /// The name of what has the keyboard.
    pub fn focused(&self) -> String {
        self.window.focused().and_then(|el| self.window.elements().into_iter().find(|found| found.el == el)).map_or(String::new(), |found| found.name)
    }

    pub fn key(&mut self, key: Key) {
        self.window.key(key);
        self.go(100);
    }

    /// Tabs to a control by name, the way a keyboard user gets there.
    pub fn tab_to(&mut self, name: &str) {
        for _ in 0..30 {
            if self.focused() == name {
                return;
            }
            self.key(Key::Tab);
        }
        panic!("could not reach {name} with Tab, now at {:?}", self.focused());
    }

    pub fn push(&mut self, name: &str) {
        self.tab_to(name);
        self.key(Key::Space);
        self.go(900);
    }

    pub fn has(&self, name: &str) -> bool {
        self.window.find(name).is_some()
    }

    pub fn setup(&mut self, state: Value) {
        self.service.emit("klein:agent-setup", &state);
        self.go(300);
    }

    /// From the opening to one of the states the references are of.
    pub fn reach(&mut self, state: &str) {
        if state == "opening" {
            return;
        }
        self.key(Key::Enter);
        self.go(900);
        if state == "welcome" {
            return;
        }
        if state == "welcome-short" {
            self.tab_to("Share usage data and check feature flags");
            self.key(Key::Space);
            self.key(Key::Tab);
            self.key(Key::Right);
            self.key(Key::Left);
            self.go(600);
            return;
        }
        if state == "welcome-ready" {
            self.tab_to("Share usage data and check feature flags");
            self.key(Key::Space);
            self.to_ready(state);
            self.push("Back");
            return;
        }
        self.push("Get started");
        if state == "accounts" {
            return;
        }
        self.to_ready(state);
    }

    fn to_ready(&mut self, state: &str) {
        if state == "welcome-ready" {
            self.push("Get started");
        }
        self.push("Set up ChatGPT");
        if state == "install" {
            return;
        }
        let install = |status: &str, output: &str| json!({ "provider": "codex", "action": "install", "status": status, "output": output,
            "command": "curl -fsSL https://chatgpt.com/codex/install.sh | sh" });
        self.tab_to("Install Codex");
        self.key(Key::Space);
        self.setup(install("running", "Downloading Codex 9.9.9\n"));
        if state == "installing" {
            return;
        }
        self.service.answer("providers:detect", &agents(codex(false)));
        self.setup(install("done", "Downloading Codex 9.9.9\nCodex 9.9.9 installed\n"));
        self.go(600);
        if state == "sign-in" {
            return;
        }
        let sign_in = |status: &str| json!({ "provider": "codex", "action": "signIn", "status": status, "url": PAGE, "command": "codex login",
            "output": format!("If your browser did not open, visit:\n{PAGE}\n") });
        self.key(Key::Space);
        self.setup(sign_in("running"));
        self.go(600);
        if state == "waiting" {
            return;
        }
        self.service.answer("providers:detect", &agents(codex(true)));
        self.setup(sign_in("done"));
        self.go(900);
        if ["ready", "welcome-ready"].contains(&state) {
            return;
        }
        if state.starts_with("extras") {
            self.push("Extras");
            if state != "extras" {
                self.add_project();
            }
            return;
        }
        self.push("Add another ChatGPT account");
        self.service.emit("klein:accounts", &json!({ "signIn": { "provider": "codex", "status": "browser", "url": PAGE } }));
        self.go(600);
        if state == "second-signing-in" {
            return;
        }
        let second = json!({ "id": "a2", "provider": "codex", "name": "sam@studio.example", "email": "sam@studio.example", "enabled": true, "signedIn": true });
        have(&self.service, json!([account("default", "Default account"), second]));
        self.service.emit("klein:accounts", &json!({ "signIn": null, "changed": true }));
        self.service.release("accounts:sign-in", Ok(Payload::of(&second)));
        self.go(900);
        if state == "second-label" {
            return;
        }
        let mut named = second;
        named["label"] = json!("Work");
        named["name"] = json!("Work");
        have(&self.service, json!([account("default", "Default account"), named]));
        self.push("Work");
        self.service.emit("klein:accounts", &json!({ "signIn": null, "changed": true }));
        self.go(600);
        if state == "second-account" {
            return;
        }
        self.tab_to("Automatic");
        let kept = json!({ "accounts": [account("default", "Default account"), {
            "id": "a2", "provider": "codex", "name": "Work", "label": "Work", "email": "sam@studio.example", "enabled": true, "signedIn": true,
        }], "switching": "manual" });
        self.service.answer("accounts:standing", &kept);
        self.key(Key::Right);
        self.service.emit("klein:accounts", &json!({ "signIn": null, "changed": true }));
        self.go(600);
    }

    pub fn add_project(&mut self) {
        let project = json!({ "id": "p1", "path": "/home/you/studio-site", "name": "studio-site", "color": "sage", "createdAt": NOW, "lastOpenedAt": NOW });
        self.service.answer("projects:add", &project);
        self.service.answer("projects:pick-and-add", &project);
        self.push("Choose folder…");
        self.go(900);
    }
}
