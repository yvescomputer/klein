//! Klein with a made-up service, and one pane of this crate in the window.
#![allow(dead_code)]

use std::cell::{Cell, RefCell};
use std::rc::Rc;

use hayai::testing::TestApp;
use hayai::*;
use klein_app::{App, Keep};
use klein_wire::{Args, Bytes, FakeBridge, Klein, Payload};
use serde_json::{Value, json};

pub struct World {
    pub service: FakeBridge,
    pub app: App,
    pub window: TestApp,
    /// The writes `typed` has told of.
    read: usize,
    /// How many calls about shells have their answer.
    answered: usize,
}

impl World {
    /// `build` makes what the window shows, once the workspace is there.
    pub fn new(size: (f32, f32), tab: Value, build: impl Fn(App) -> El + 'static) -> World {
        World::at(size, 1.0, tab, build)
    }
    /// The same with more of the screen's pixels to a logical one.
    pub fn at(size: (f32, f32), scale: f32, tab: Value, build: impl Fn(App) -> El + 'static) -> World {
        let service = service(&tab);
        let (slot, from) = (Rc::new(Cell::new(None)), service.clone());
        let to = slot.clone();
        let build = RefCell::new(Some(build));
        let options = WindowOptions { width: size.0 as u32, height: size.1 as u32, ..WindowOptions::default() };
        let window = TestApp::with(options, scale, move || {
            klein_look::install();
            let app = App::new(Klein::new(from), Keep::in_memory());
            to.set(Some(app));
            let build = build.take().unwrap();
            col().fill().bg(|| klein_look::tokens().background).children([klein_look::watch_scale()]).child_if(app.booted, move || build(app).grow())
        });
        let mut world = World { service, app: slot.get().unwrap(), window, read: 0, answered: 0 };
        world.app.start();
        world.go(200);
        world
    }

    pub fn go(&mut self, ms: u64) {
        for _ in 0..ms.div_ceil(20) {
            self.window.advance_ms(20);
        }
        self.window.update();
    }

    pub fn emit(&mut self, channel: &str, event: &Value) {
        self.service.emit(channel, event);
        self.go(40);
    }

    /// A part of a surface's picture in one colour: blue, green, red, alpha.
    pub fn paint(&mut self, id: &str, size: (u32, u32), dirty: [u32; 4], pixel: [u8; 4]) {
        let pixels = Bytes::from(pixel.repeat((dirty[2] * dirty[3]) as usize));
        let args = Args::new().object(|o| o.put("id", id).put("width", size.0).put("height", size.1).put("dirty", dirty).put("pixels", pixels));
        self.service.emit_payload("klein:surface-frame", Payload { value: args.values[0].clone(), blobs: args.blobs });
        self.go(40);
    }

    /// From now on shells wait for what the test says.
    pub fn hold_shells(&mut self) {
        self.service.hold("machines:call");
        self.answered = self.service.heard_on("machines:call").len();
    }
    /// Lets the shell that waits open.
    pub fn open_shell(&mut self) {
        self.answer_shell("terminal.open", &json!({ "id": "sh", "shell": "zsh", "cwd": "/home/you/atlas" }));
    }
    /// What a shell prints next.
    pub fn print(&mut self, text: &str) {
        self.answer_shell("terminal.read", &json!({ "data": text }));
    }
    /// Answers the calls that wait: one with `answer`, the others as done.
    pub fn answer_shell(&mut self, action: &str, answer: &Value) {
        while let Some(asked) = self.service.heard_on("machines:call").get(self.answered) {
            let own = asked[0] == action;
            self.answered += 1;
            self.service.release("machines:call", Ok(Payload::of(if own { answer } else { &Value::Null })));
        }
        self.go(40);
    }
    /// The same for one that fails.
    pub fn fail_shell(&mut self, why: &str) {
        while self.service.heard_on("machines:call").len() > self.answered {
            self.answered += 1;
            self.service.release("machines:call", Err(klein_wire::WireError::Service(why.to_owned())));
        }
        self.go(100);
    }
    /// What a shell was asked, by the name of the call.
    pub fn asked(&self, action: &str) -> Vec<Value> {
        self.service.heard_on("machines:call").into_iter().filter(|args| args[0] == action).map(|args| args[1].clone()).collect()
    }
    /// What was typed into it since this was asked last.
    pub fn typed(&mut self) -> String {
        self.go(20);
        // Each write waits for the one before it.
        let count = self.asked("terminal.write").len();
        let text = self.asked("terminal.write").iter().skip(self.read).map(|args| args["data"].as_str().unwrap().to_owned()).collect();
        self.read = count;
        text
    }

    /// The events a surface was given, without what is the same in all of them.
    pub fn inputs(&self) -> Vec<Value> {
        self.service.heard_on("surface:input").iter().map(|args| args[0]["event"].clone()).collect()
    }
}

impl Drop for World {
    fn drop(&mut self) {
        self.app.close();
    }
}

pub fn state(id: &str, url: &str) -> Value {
    json!({ "id": id, "url": url, "title": "", "loading": false, "canGoBack": false, "canGoForward": false })
}

fn service(tab: &Value) -> FakeBridge {
    let mut settings: Value = serde_json::from_str(include_str!("../../../model/src/data/default-settings.json")).unwrap();
    settings["onboarded"] = json!(true);
    let service = FakeBridge::new();
    service.answer("app:bootstrap", &json!({
        "homeDir": "/home/you", "platform": "linux",
        "projects": [{ "id": "p1", "path": "/home/you/atlas", "name": "atlas", "color": "sage", "createdAt": 1, "lastOpenedAt": 1 }],
        "chats": [{ "id": "c1", "projectId": "p1", "connectionId": tab["connectionId"], "provider": "claude", "title": "Charts", "createdAt": 1, "updatedAt": 1, "messageCount": 2 }],
        "connections": [{ "id": "local", "kind": "local", "label": "studio", "status": "connected" }, { "id": "far", "kind": "remote", "label": "shed", "status": "connected" }],
        "layout": { "tabs": [{ "id": "t1", "projectId": "p1", "connectionId": tab["connectionId"], "chatId": "c1", "provider": "claude" }], "activeTabId": "t1" },
        "mobile": { "running": false }, "update": null, "settings": settings,
        "computer": { "paused": false, "chats": [] }, "computerPrompts": [], "themes": [], "pets": [], "archiveKeepsWorking": true,
    }));
    let local = tab["connectionId"] == "local";
    service.answer_with("session:start", move |args| {
        let asked = &args.values[0];
        Ok(Payload::of(&json!({
            "sessionId": "s1", "chatId": "c1", "connectionId": asked["connectionId"], "projectId": "p1", "provider": "claude",
            "cwd": "/home/you/atlas", "title": "Charts", "transcript": [], "modelChangeSupported": true, "modelDiscoverySupported": false,
            "attachmentsSupported": true, "effortSupported": true, "steering": "native", "joinsTurns": true, "local": local, "running": false,
            "mode": "accept-edits", "timelineRead": asked["timeline"] == "read",
        })))
    });
    service.answer("chats:history", &json!({ "transcript": [], "timeline": tab["items"] }));
    service.answer_with("surface:open", |args| {
        let asked = &args.values[0];
        Ok(Payload::of(&state(asked["id"].as_str().unwrap(), asked["url"].as_str().unwrap_or_default())))
    });
    service.answer("chats:list", &json!([])).answer("session:release", &true).answer("timeline:change", &json!([])).answer("providers:detect", &json!([]));
    service.answer("providers:models", &json!({ "models": [], "modelChangeSupported": true, "effortSupported": true }));
    service.answer("sites:list", &json!([])).answer("viz:state", &Value::Null);
    for quiet in ["remote:open", "window:ready", "session:warm", "timeline:save", "layout:save", "draft:save", "app:pending-approvals", "viz:set-state"] {
        service.answer(quiet, &Value::Null);
    }
    service
}
