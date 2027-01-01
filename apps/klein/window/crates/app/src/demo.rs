//! The demo workspace, as `DEMO_FIXTURE=1` opens it: made-up chats and no service. Nothing of it is saved.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};

use klein_model::demo;
use klein_model::panel_surfaces::{PanelAction, SingletonKind};
use klein_model::time::now;
use klein_wire::bridge::{Done, Listener};
use klein_wire::*;
use serde_json::json;

use crate::App;
use crate::keep::Keep;

/// Once the demo's chat is the one in front.
const PANEL_MS: f64 = 300.0;

/// Stands where the service would. It knows the agent the demo's chats run on, has nothing where a service that was just
/// set up has nothing, and keeps every other question waiting, as an unreachable service does.
#[derive(Default)]
pub struct DemoBridge {
    waiting: Mutex<Vec<Done>>,
}

fn model(id: &str, name: &str, is_default: bool) -> ModelInfo {
    ModelInfo {
        id: id.to_owned(),
        display_name: name.to_owned(),
        is_default: is_default.then_some(true),
        reasoning_efforts: Some(
            ["low", "medium", "high", "xhigh", "max"]
                .map(str::to_owned)
                .to_vec(),
        ),
        ..ModelInfo::default()
    }
}

impl Bridge for DemoBridge {
    fn call(&self, channel: &str, _args: Args, done: Done) {
        match channel {
            "providers:detect" => done(Ok(Payload::of(&[ProviderStatus {
                provider: ProviderId::Claude,
                installed: true,
                authenticated: Some(true),
                ..ProviderStatus::default()
            }]))),
            "providers:models" => done(Ok(Payload::of(&ProviderModels {
                models: vec![
                    model("opus", "Opus 5.6", true),
                    model("sonnet", "Sonnet 5.6", false),
                    model("haiku", "Haiku 5.5", false),
                ],
                model_change_supported: true,
                effort_supported: true,
            }))),
            "worktrees:orphans" | "backdrops:list" => done(Ok(Payload::of(&json!([])))),
            "chats:importable" => {
                done(Ok(Payload::of(&json!({ "chats": [], "errors": [] }))));
            }
            "backdrops:search" => {
                done(Ok(Payload::of(&json!({ "wallpapers": [], "page": 1, "lastPage": 1 }))));
            }
            // The demo's projects are only in the window.
            "projects:setup" => done(Err(WireError::Service(
                "That project no longer exists.".to_owned(),
            ))),
            _ => self
                .waiting
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .push(done),
        }
    }

    fn send(&self, _channel: &str, _args: Args) {}

    fn on(&self, _channel: &str, _listener: Listener) -> Subscription {
        Subscription::default()
    }
}

/// `launcher`, or `review,browser:https://example.com,run^files`, where ^ stacks one under the rest.
fn panel_actions(wanted: &str) -> Vec<PanelAction> {
    let mut parts = wanted.split('^');
    let list = parts.next().unwrap_or_default();
    let stack = parts.next();
    let mut opened = Vec::new();
    for entry in list
        .split(',')
        .filter(|entry| !entry.is_empty() && *entry != "launcher")
    {
        if entry.starts_with("browser") {
            let url = entry
                .get("browser:".len()..)
                .filter(|url| !url.is_empty())
                .unwrap_or("about:blank");
            opened.push(PanelAction::OpenBrowser {
                url: Some(url.to_owned()),
                reuse: false,
            });
        } else if let Some(path) = entry.strip_prefix("file:") {
            opened.push(PanelAction::OpenFile {
                path: path.to_owned(),
                keep: true,
            });
        } else if let Some(kind) = SingletonKind::of(entry) {
            opened.push(PanelAction::Show(kind));
        }
    }
    opened.extend(stack.and_then(SingletonKind::of).map(PanelAction::Show));
    let first = opened.first().cloned();
    let mut actions = vec![PanelAction::SetOpen(true)];
    actions.extend(opened);
    if let Some(stack) = stack {
        actions.push(PanelAction::Stack(Some(stack.to_owned())));
    }
    if let Some(PanelAction::Show(kind)) = first {
        actions.push(PanelAction::Activate(kind.as_str().to_owned()));
    }
    actions
}

impl App {
    /// The demo, with the panel `DEMO_PANEL` asks for.
    pub fn demo() -> Self {
        let panel = std::env::var("DEMO_PANEL")
            .ok()
            .filter(|panel| !panel.is_empty());
        Self::demo_with(panel.as_deref())
    }

    /// The demo, with a side panel as `DEMO_PANEL` writes it.
    pub fn demo_with(panel: Option<&str>) -> Self {
        let app = Self::new(Klein::new(DemoBridge::default()), Keep::in_memory());
        app.open_demo();
        if let Some(panel) = panel {
            let actions = panel_actions(panel);
            app.after(PANEL_MS, move |app| {
                for action in &actions {
                    app.panel_action(action, None);
                }
            });
        }
        app
    }

    fn open_demo(self) {
        self.fixture.set(true);
        let demo = demo::load(now());
        *self.fixture_git.borrow_mut() = Some(demo.git_status);
        hayai::untrack(|| {
            self.projects.set(Arc::new(demo.projects));
            self.chats.set(Arc::new(demo.chats));
            self.connections.set(Arc::new(demo.connections));
            self.home_dir.set(demo.home_dir);
            self.checklists.set(HashMap::new());
            self.commit_tabs(demo.tabs);
            self.active_tab_id.set(Some(demo.active_tab_id));
            self.publish_active();
            self.booted.set(true);
            self.after(16.0, |app| app.settled.set(true));
        });
    }

    /// Nothing behind the window is real, and nothing in it is saved.
    pub fn is_demo(self) -> bool {
        self.fixture.get()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_panel_is_written_as_a_list() {
        assert_eq!(panel_actions("launcher"), [PanelAction::SetOpen(true)]);
        assert_eq!(
            panel_actions("review,browser:https://example.com,run^files"),
            [
                PanelAction::SetOpen(true),
                PanelAction::Show(SingletonKind::Review),
                PanelAction::OpenBrowser {
                    url: Some("https://example.com".to_owned()),
                    reuse: false
                },
                PanelAction::Show(SingletonKind::Run),
                PanelAction::Show(SingletonKind::Files),
                PanelAction::Stack(Some("files".to_owned())),
                PanelAction::Activate("review".to_owned()),
            ]
        );
        assert_eq!(
            panel_actions("browser,file:src/a.rs"),
            [
                PanelAction::SetOpen(true),
                PanelAction::OpenBrowser {
                    url: Some("about:blank".to_owned()),
                    reuse: false
                },
                PanelAction::OpenFile {
                    path: "src/a.rs".to_owned(),
                    keep: true
                },
            ]
        );
    }
}
