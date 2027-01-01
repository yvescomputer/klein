//! Klein with a service that says what a test wants.
#![allow(dead_code)]

use std::sync::Arc;

use hayai::testing::TestApp;
use klein_app::{App, Keep};
use klein_model::items::TimelineItem;
use klein_model::tab::Tab;
use klein_model::time::pin_clock;
use klein_wire::{FakeBridge, Klein, Payload, WireError};
use serde_json::{Value, json};

thread_local! {
    /// What was quoted from a side chat into the message.
    pub static QUOTED: std::cell::RefCell<Vec<String>> = const { std::cell::RefCell::new(vec![]) };
}
pub const WIDE: (f32, f32) = (1280.0, 800.0);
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
        let mut world = Self::unstarted(service, keep);
        world.app.start();
        world.go(100);
        world
    }

    pub fn unstarted(service: FakeBridge, keep: Keep) -> Self {
        pin_clock(Some(NOW));
        let (to, from) = (
            std::rc::Rc::new(std::cell::Cell::new(None)),
            service.clone(),
        );
        let slot = to.clone();
        let window = TestApp::new(WIDE.0, WIDE.1, move || {
            let app = App::new(Klein::new(from), keep);
            slot.set(Some(app));
            klein_look::install();
            let size = hayai::window_size(hayai::this_window());
            hayai::effect(move || app.window_width.set(f64::from(size.get().0)));
            let chat = hayai::col().grow().min_w(0.0).role(hayai::Role::Group).label("Chat").child_if(move || app.active_tab.with(Option::is_some), move || {
                let pane = hayai::col().fill();
                let steps = std::rc::Rc::new(|work: hayai::Signal<Vec<klein_model::items::Item>>, _| hayai::text(move || format!("{} steps", work.with(Vec::len))));
                let quote = std::rc::Rc::new(|text: &str| QUOTED.with_borrow_mut(|quoted| quoted.push(text.to_owned())));
                klein_panel::side_chat(app, "t1", pane, klein_panel::SideHooks { steps, quote, prose: klein_prose::Hooks::default() });
                pane
            });
            hayai::row().fill().children([chat, klein_panel::side_panel(app)])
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

    /// The rows of the list, by their tab, or `recent-<chat>`.
    pub fn listed(&self) -> Vec<String> {
        self.app
            .list
            .peek()
            .all
            .iter()
            .map(|tab| tab.id.clone())
            .collect()
    }

    pub fn now(&self) -> f64 {
        self.now
    }

    pub fn tab(&self, id: &str) -> Arc<Tab> {
        self.app
            .tab_now(id)
            .unwrap_or_else(|| panic!("{id} is not open"))
    }

    pub fn front(&self) -> Arc<Tab> {
        self.tab(&self.app.active_tab_id.peek().unwrap())
    }

    /// One event of a chat's agent, shown at once.
    pub fn event(&mut self, session: &str, event: Value) {
        self.events(session, [event]);
    }

    pub fn events(&mut self, session: &str, events: impl IntoIterator<Item = Value>) {
        let all: Vec<Value> = events
            .into_iter()
            .map(|mut event| {
                for (key, value) in [
                    ("provider", json!("claude")),
                    ("sessionId", json!(session)),
                    ("timestamp", json!(self.now)),
                ] {
                    event.as_object_mut().unwrap().entry(key).or_insert(value);
                }
                json!({ "sessionId": session, "event": event })
            })
            .collect();
        self.service.emit("klein:events", &all);
        self.turn();
    }

    pub fn emit(&mut self, channel: &str, event: &Value) {
        self.service.emit(channel, event);
        self.turn();
    }

    /// The id the window gave the turn it asked for last.
    pub fn last_turn(&self) -> String {
        let sent = self.service.heard_on("session:prompt");
        sent.last().unwrap()[0]["input"]["turnId"]
            .as_str()
            .unwrap()
            .to_owned()
    }

    pub fn refuse(&self, channel: &str, words: &str) -> bool {
        self.service
            .release(channel, Err(WireError::Service(words.to_owned())))
    }

    pub fn allow(&self, channel: &str, answer: &Value) -> bool {
        self.service.release(channel, Ok(Payload::of(answer)))
    }

    /// Each row in a few words: what it is and what it says.
    pub fn rows(&self, id: &str) -> Vec<String> {
        self.tab(id).items.iter().map(|item| row(item)).collect()
    }
}

fn row(item: &TimelineItem) -> String {
    let item = serde_json::to_value(item).unwrap();
    let words = item["text"]
        .as_str()
        .or(item["message"].as_str())
        .or(item["name"].as_str());
    format!(
        "{}: {}",
        item["kind"].as_str().unwrap(),
        words.unwrap_or_default()
    )
}

impl Drop for World {
    fn drop(&mut self) {
        self.app.close();
        pin_clock(None);
    }
}

pub fn says(text: &str) -> klein_wire::PromptInput {
    klein_wire::PromptInput {
        text: text.to_owned(),
        ..Default::default()
    }
}

pub fn ended(turn: &str) -> Value {
    json!({ "type": "turn.completed", "turnId": turn, "result": { "turnId": turn, "stopReason": "completed", "text": "", "filesChanged": [] } })
}

/// A panel's world: a folder with changes in it, files to read, and the tab "Retry the fetch" in front.
pub fn repository() -> FakeBridge {
    let service = service(&workspace());
    let file = |path: &str, code: &str, staged: bool| json!({ "path": path, "code": code, "staged": staged, "unstaged": !staged, "untracked": code == "??" });
    service
        .answer("git:status", &json!({
            "isRepo": true, "root": "/home/you/atlas", "branch": "main", "upstream": "origin/main", "ahead": 2, "behind": 1, "hasRemote": true,
            "pushRemote": "origin", "defaultBranch": "trunk", "canCreatePr": true,
            "files": [file("src/fetch.ts", "M ", true), file("src/new.ts", "??", false)],
        }))
        .answer("git:diff", &json!([
            { "path": "src/fetch.ts", "status": "modified", "additions": 1, "deletions": 1, "patch": "@@ -1,2 +1,2 @@\n-const a = 1;\n+const a = 2;\n export {};" },
            { "path": "src/new.ts", "status": "added", "additions": 1, "deletions": 0, "patch": "@@ -0,0 +1 @@\n+new" },
        ]))
        .answer("files:all", &json!({ "files": ["README.md", "src/fetch.ts", "src/new.ts", "src/lib/deep.ts"], "truncated": false }))
        .answer("files:list", &json!([{ "path": "src/lib", "directory": true }, { "path": "src/lib/deep.ts", "directory": false }]))
        .answer("run:current", &Value::Null)
        .answer("run:live", &json!([]))
        .answer("git:branch", &Value::Null)
        .answer("git:uncommitted", &json!({ "files": 2 }))
        .answer("side:open", &json!({ "provider": "claude", "native": true }))
        .answer_with("files:read", |args| {
            let heard = args.values[0]["path"].as_str().unwrap_or_default().to_owned();
            let text = if heard.ends_with(".md") { "# Atlas\n\nA **map**." } else { "const a = 1;\nconst b = 2;" };
            Ok(Payload::of(&json!({ "path": heard, "size": text.len(), "binary": false, "truncated": false, "text": text })))
        });
    for quiet in ["git:stage", "git:discard", "git:commit", "side:ask", "side:stop", "side:close", "open:editor", "run:kill", "run:clear"] {
        service.answer(quiet, &Value::Null);
    }
    for (channel, _) in CHECKLIST_CALLS {
        service.answer(channel, &Value::Null);
    }
    service
}
pub const CHECKLIST_CALLS: [(&str, &str); 9] = [
    ("checklist:get", "get"), ("checklist:set", "set"), ("checklist:set-title", "title"), ("checklist:auto-track", "track"), ("checklist:add-item", "add"),
    ("checklist:update-item", "update"), ("checklist:toggle-item", "toggle"), ("checklist:remove-item", "remove"), ("checklist:clear", "clear"),
];

impl World {
    pub fn panel(service: FakeBridge) -> World {
        World::with(service, Keep::in_memory())
    }
    pub fn act(&mut self, action: klein_model::panel_surfaces::PanelAction) {
        self.app.panel_action(&action, None);
        self.go(400);
    }
    pub fn show(&mut self, kind: klein_model::panel_surfaces::SingletonKind) {
        self.act(klein_model::panel_surfaces::PanelAction::Show(kind));
    }
    /// What has this name and this role, as a person finds it.
    pub fn el(&self, role: hayai::Role, name: &str) -> hayai::El {
        let all = self.window.elements();
        let exact = all.iter().find(|found| found.role == role && found.name == name).map(|found| found.el);
        exact.or_else(|| self.window.find_role(role, name)).unwrap_or_else(|| panic!("no {role:?} \"{name}\" in\n{}", self.window.tree()))
    }
    pub fn press(&mut self, role: hayai::Role, name: &str) {
        let el = self.el(role, name);
        self.window.click(el);
        self.go(400);
    }
    pub fn key(&mut self, key: hayai::Key) {
        self.window.key(key);
        self.go(100);
    }
    pub fn types(&mut self, text: &str) {
        self.window.type_text(text);
        self.go(100);
    }
    /// The names of everything of a role that can be seen.
    pub fn named(&self, role: hayai::Role) -> Vec<String> {
        self.window.elements().into_iter().filter(|found| found.role == role).map(|found| found.name).collect()
    }
    pub fn says(&self, words: &str) -> bool {
        self.window.elements().iter().any(|found| found.text.as_deref().is_some_and(|text| text.contains(words)))
    }
    /// What the last call said, as text to look things up in.
    pub fn last(&self, channel: &str) -> String {
        self.service.heard_on(channel).last().map_or(String::new(), |args| json!(args).to_string())
    }
    /// The ids of the tabs that are open, as in the strip.
    pub fn surfaces(&self) -> Vec<String> {
        self.app.active_panel.peek().surfaces.iter().map(|surface| surface.id().to_owned()).collect()
    }
}
