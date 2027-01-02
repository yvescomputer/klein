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
        description: Some("Most capable.".to_owned()),
        is_default: is_default.then_some(true),
        default_reasoning_effort: Some("medium".to_owned()),
        reasoning_efforts: Some(
            ["low", "medium", "high", "xhigh", "max"]
                .map(str::to_owned)
                .to_vec(),
        ),
        ..ModelInfo::default()
    }
}

/// What a development build calls itself in the pictures of Electron.
const VERSION: &str = "44.13.3";

/// The computer the pictures of Electron were taken on: two agents ready, one signed out, three missing.
fn providers() -> Vec<ProviderStatus> {
    [
        (ProviderId::Codex, true, Some(false)),
        (ProviderId::Claude, true, Some(true)),
        (ProviderId::Opencode, false, None),
        (ProviderId::Cursor, false, None),
        (ProviderId::Pi, false, None),
        (ProviderId::Antigravity, true, Some(true)),
    ]
    .map(|(provider, installed, authenticated)| ProviderStatus {
        provider,
        installed,
        authenticated,
        ..ProviderStatus::default()
    })
    .to_vec()
}

fn usage() -> Vec<ProviderUsage> {
    let of = |provider, installed, state, message: Option<&str>| ProviderUsage {
        provider,
        installed,
        plan: PlanUsage {
            state,
            message: message.map(str::to_owned),
            ..PlanUsage::default()
        },
        fetched_at: now(),
        ..ProviderUsage::default()
    };
    vec![
        of(
            ProviderId::Codex,
            true,
            PlanUsageState::SignedOut,
            Some("Not signed in to Codex. Run codex login."),
        ),
        of(
            ProviderId::Claude,
            true,
            PlanUsageState::SignedOut,
            Some("Not signed in to a Claude plan. Run claude and /login."),
        ),
        of(ProviderId::Opencode, false, PlanUsageState::None, None),
        of(ProviderId::Cursor, false, PlanUsageState::None, None),
        of(ProviderId::Pi, false, PlanUsageState::None, None),
        of(
            ProviderId::Antigravity,
            true,
            PlanUsageState::None,
            Some("Antigravity's CLI doesn't report plan usage."),
        ),
    ]
}

fn computer() -> ComputerOverview {
    let fields = "accessibility actions (buttons and fields by name)";
    let missing = [
        (DependencyId::Hyprland, "Hyprland 0.56 or newer", "the agent desktop", "hyprland"),
        (DependencyId::Grim, "grim", "screenshots", "grim"),
        (DependencyId::Wtype, "wtype", "typing and key presses", "wtype"),
        (DependencyId::WlClipboard, "wl-clipboard", "the agent desktop's clipboard", "wl-clipboard"),
        (DependencyId::AtSpi2Core, "at-spi2-core", fields, "at-spi2-core"),
        (DependencyId::PythonGobject, "python-gobject", fields, "python-gobject"),
    ]
    .map(|(id, label, needed, package)| DependencyStatus {
        id,
        label: label.to_owned(),
        needed: needed.to_owned(),
        install: Some(format!("sudo pacman -S {package}")),
        ..DependencyStatus::default()
    });
    let helper = DependencyStatus {
        id: DependencyId::KleinInput,
        label: "klein-input helper".to_owned(),
        needed: "clicking, scrolling and dragging".to_owned(),
        detail: Some("not bundled with this build of Klein".to_owned()),
        ..DependencyStatus::default()
    };
    ComputerOverview {
        support: ComputerSupport {
            reason: Some(
                "Hyprland is not running (HYPRLAND_INSTANCE_SIGNATURE is not set).".to_owned(),
            ),
            dependencies: missing.into_iter().chain([helper]).collect(),
            ..ComputerSupport::default()
        },
        install_missing: Some(
            "sudo pacman -S --needed hyprland grim wtype wl-clipboard at-spi2-core python-gobject"
                .to_owned(),
        ),
        browser: Some(BrowserOverview {
            busy: Some(true),
            ..BrowserOverview::default()
        }),
        ..ComputerOverview::default()
    }
}

/// This computer, idle. Of the others the pictures of Electron know nothing.
fn machines(connections: &[ConnectionInfo]) -> MachineSnapshot {
    let here = connections
        .iter()
        .filter(|connection| connection.kind == ConnectionInfoKind::Local);
    MachineSnapshot {
        machines: here
            .map(|connection| MachineView {
                connection: connection.clone(),
                health: Some(MachineHealth::default()),
                ..MachineView::default()
            })
            .collect(),
        ..MachineSnapshot::default()
    }
}

impl Bridge for DemoBridge {
    fn call(&self, channel: &str, args: Args, done: Done) {
        match channel {
            "providers:detect" => done(Ok(Payload::of(&providers()))),
            "providers:models" => done(Ok(Payload::of(&ProviderModels {
                models: vec![
                    model("opus", "Opus 5.6", true),
                    model("sonnet", "Sonnet 5.6", false),
                    model("haiku", "Haiku 5.5", false),
                ],
                model_change_supported: true,
                effort_supported: true,
            }))),
            "usage:fetch" => done(Ok(Payload::of(&usage()))),
            "computer:overview" => done(Ok(Payload::of(&computer()))),
            "analytics:link" => done(Ok(Payload::of(&AnalyticsLinkAnswer::default()))),
            "app:about" => done(Ok(Payload::of(&AboutInfo {
                version: VERSION.to_owned(),
                electron: VERSION.to_owned(),
                update: UpdateStatus {
                    state: UpdateStatusState::Unsupported,
                    note: Some("Development build: updates are off.".to_owned()),
                    ..UpdateStatus::default()
                },
            }))),
            // None of its folders is there.
            "files:list" | "commands:list" => done(Err(WireError::Service(
                "That project no longer exists.".to_owned(),
            ))),
            "documents:list" => done(Ok(Payload::of(&Vec::<String>::new()))),
            // There is no folder to start a shell in either.
            "machines:call"
                if args.read::<String>(0).is_ok_and(|method| method == "terminal.open") =>
            {
                done(Err(WireError::Service(
                    "That project no longer exists.".to_owned(),
                )));
            }
            // Its other computer is only in the window, too.
            "servers:mcp" => done(Err(WireError::Service(
                "that server was removed".to_owned(),
            ))),
            "sites:list" => done(Ok(Payload::of(&Vec::<SiteSummary>::new()))),
            "remote:overview" => done(Ok(Payload::of(&RemoteControlOverview {
                screen: RemoteComputer {
                    platform: Some(RemotePlatform::Linux),
                    unavailable: Some(RemoteUnavailable::Unsupported),
                    message: Some("Klein can't share this computer's screen.".to_owned()),
                    ..RemoteComputer::default()
                },
                ..RemoteControlOverview::default()
            }))),
            "backdrops:read" => done(Ok(Payload::of(&demo_backdrop().and_then(|file| std::fs::read(file).ok()).map(Bytes::from)))),
            "backdrops:list" => done(Ok(Payload::of(&Vec::<BackdropEntry>::new()))),
            "backdrops:search" => done(Ok(Payload::of(&WallhavenPage {
                page: 1.0,
                last_page: 1.0,
                ..WallhavenPage::default()
            }))),
            "worktrees:orphans" => done(Ok(Payload::of(&json!([])))),
            "chats:importable" => {
                done(Ok(Payload::of(&json!({ "chats": [], "errors": [] }))));
            }
            // The demo's projects are only in the window.
            "projects:setup" => done(Err(WireError::Service(
                "That project no longer exists.".to_owned(),
            ))),
            // None of its folders is there, and the service says so.
            _ if ["git:", "files:", "run:"]
                .iter()
                .any(|part| channel.starts_with(part)) =>
            {
                done(Err(WireError::Service(
                    "That project no longer exists.".to_owned(),
                )));
            }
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

/// `DEMO_BACKDROP` is the file of a picture to put behind the demo's window.
fn demo_backdrop() -> Option<std::ffi::OsString> {
    std::env::var_os("DEMO_BACKDROP").filter(|file| !file.is_empty())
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
    /// The demo, with the panel `DEMO_PANEL` asks for, and the run of agents `DEMO_WORKFLOW` does.
    pub fn demo() -> Self {
        let asked = |name| std::env::var(name).ok().filter(|value: &String| !value.is_empty());
        Self::demo_with(asked("DEMO_PANEL").as_deref(), asked("DEMO_WORKFLOW").as_deref())
    }

    /// The demo, with a side panel as `DEMO_PANEL` writes it, and in its first chat a run of claude, codex or antigravity.
    pub fn demo_with(panel: Option<&str>, workflow: Option<&str>) -> Self {
        let app = Self::new(Klein::new(DemoBridge::default()), Keep::in_memory());
        app.open_demo(workflow);
        if demo_backdrop().is_some() {
            let backdrop = BackdropSetting { enabled: true, image: "local-demo".to_owned(), rendering: BackdropRendering::Image, strength: 1.0, dim: 0.0, ..BackdropSetting::default() };
            app.settings.update(|settings| Arc::make_mut(settings).backdrop = backdrop);
        }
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

    fn open_demo(self, workflow: Option<&str>) {
        self.fixture.set(true);
        let demo = demo::load_with(now(), workflow);
        *self.fixture_git.borrow_mut() = Some(demo.git_status);
        hayai::untrack(|| {
            self.projects.set(Arc::new(demo.projects));
            self.chats.set(Arc::new(demo.chats));
            self.machines.set(Arc::new(machines(&demo.connections)));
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

    #[test]
    fn the_run_of_a_chat_names_its_tab_and_opens_in_the_side_panel() {
        let mut app = None;
        let _window = hayai::testing::TestApp::new(1280.0, 800.0, || {
            app = Some(App::demo_with(None, Some("codex")));
            hayai::col()
        });
        let app = app.unwrap();
        hayai::untrack(|| {
            assert_eq!(app.panel_status().workflow, Some(("Ultra", true)));
            app.open_workflow("ultra", Some("agent"));
            let front = app.active_panel.peek().front();
            assert_eq!(front, Some(klein_model::panel_surfaces::Front::Tab(klein_model::panel_surfaces::SurfaceKind::One(SingletonKind::Workflow))));
            // A pick in another chat is none here.
            assert_eq!(app.panel_status().workflow, Some(("Ultra", true)));
            let other = app.tabs_now().iter().find(|tab| tab.id != app.active_tab_id.peek().unwrap()).unwrap().id.clone();
            app.activate(&other);
            assert_eq!(app.panel_status().workflow, None);
        });
        app.close();
    }
}
