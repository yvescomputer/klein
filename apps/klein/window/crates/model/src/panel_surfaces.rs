//! `panel-surfaces.ts`: what the side panel holds for each chat: its open tabs ("surfaces"), the one in front, the one
//! stacked under it, and whether it fills the window.

use indexmap::IndexMap;
use serde::Serialize;
use serde::ser::{SerializeMap, Serializer};
use serde_json::{Map, Value};
use std::sync::atomic::{AtomicU64, Ordering};

use crate::time::now;

/// Tabs there is one of at most.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SingletonKind {
    Review,
    Run,
    Checklist,
    Workflow,
    Computer,
    Document,
    Files,
}

impl SingletonKind {
    pub const ALL: [Self; 7] = [
        Self::Review,
        Self::Run,
        Self::Checklist,
        Self::Workflow,
        Self::Computer,
        Self::Document,
        Self::Files,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Review => "review",
            Self::Run => "run",
            Self::Checklist => "checklist",
            Self::Workflow => "workflow",
            Self::Computer => "computer",
            Self::Document => "document",
            Self::Files => "files",
        }
    }

    pub fn of(kind: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|known| known.as_str() == kind)
    }
}

/// What kind of tab it is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SurfaceKind {
    One(SingletonKind),
    Browser,
    File,
}

impl SurfaceKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::One(kind) => kind.as_str(),
            Self::Browser => "browser",
            Self::File => "file",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Surface {
    One(SingletonKind),
    Browser {
        /// "browser:" and something of its own.
        id: String,
        url: String,
        title: Option<String>,
    },
    File {
        /// "file:" and the path.
        id: String,
        path: String,
        /// Kept open; a file only looked at gives its tab to the next one looked at.
        kept: bool,
    },
}

impl Surface {
    fn file(path: &str, kept: bool) -> Self {
        Self::File {
            id: format!("file:{path}"),
            path: path.to_owned(),
            kept,
        }
    }

    pub fn id(&self) -> &str {
        match self {
            Self::One(kind) => kind.as_str(),
            Self::Browser { id, .. } | Self::File { id, .. } => id,
        }
    }

    pub fn kind(&self) -> SurfaceKind {
        match self {
            Self::One(kind) => SurfaceKind::One(*kind),
            Self::Browser { .. } => SurfaceKind::Browser,
            Self::File { .. } => SurfaceKind::File,
        }
    }
}

impl Serialize for Surface {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut map = serializer.serialize_map(None)?;
        map.serialize_entry("id", self.id())?;
        map.serialize_entry("kind", self.kind().as_str())?;
        match self {
            Self::One(_) => {}
            Self::Browser { url, title, .. } => {
                map.serialize_entry("url", url)?;
                if let Some(title) = title {
                    map.serialize_entry("title", title)?;
                }
            }
            Self::File { path, kept, .. } => {
                map.serialize_entry("path", path)?;
                if *kept {
                    map.serialize_entry("kept", kept)?;
                }
            }
        }
        map.end()
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct PanelState {
    pub open: bool,
    pub surfaces: Vec<Surface>,
    /// The tab in front; `None` shows the launcher.
    pub active: Option<String>,
    /// A second tab shown under the front one.
    pub stacked: Option<String>,
    /// The panel covers the chat.
    pub maximized: bool,
    /// The front tab's share of the height while one is stacked under it.
    pub split: f64,
}

impl Default for PanelState {
    fn default() -> Self {
        Self {
            open: false,
            surfaces: Vec::new(),
            active: None,
            stacked: None,
            maximized: false,
            split: SPLIT,
        }
    }
}

const SPLIT: f64 = 0.55;

#[derive(Debug, Clone, PartialEq)]
pub enum PanelAction {
    /// Open the panel on the tab of that kind, adding it when it isn't there.
    Show(SingletonKind),
    OpenBrowser {
        url: Option<String>,
        reuse: bool,
    },
    OpenFile {
        path: String,
        keep: bool,
    },
    Activate(String),
    CloseSurface(String),
    CloseOthers(String),
    Move {
        id: String,
        to: usize,
    },
    Stack(Option<String>),
    /// On or off; `None` turns it the other way.
    Maximize(Option<bool>),
    Split(f64),
    Keep(String),
    BrowserMeta {
        id: String,
        url: String,
        title: String,
    },
    /// Show (with the launcher, when nothing is open) or hide the panel; hiding keeps its tabs.
    SetOpen(bool),
}

fn new_browser_id() -> String {
    static COUNT: AtomicU64 = AtomicU64::new(0);
    let count = COUNT.fetch_add(1, Ordering::Relaxed) + 1;
    format!("browser:{}{}", base36(now() as u64), base36(count))
}

pub(crate) fn base36(mut value: u64) -> String {
    let mut digits = Vec::new();
    loop {
        digits.push(char::from_digit((value % 36) as u32, 36).unwrap_or('0'));
        value /= 36;
        if value == 0 {
            return digits.iter().rev().collect();
        }
    }
}

/// What the panel shows in front.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Front {
    Tab(SurfaceKind),
    Launcher,
}

impl PanelState {
    fn find(&self, id: &str) -> Option<&Surface> {
        self.surfaces.iter().find(|surface| surface.id() == id)
    }

    /// The tab in front, if any.
    pub fn active_surface(&self) -> Option<&Surface> {
        self.find(self.active.as_deref()?)
    }

    pub fn stacked_surface(&self) -> Option<&Surface> {
        self.find(self.stacked.as_deref()?)
    }

    /// What the panel shows in front; `None` when the panel is shut.
    pub fn front(&self) -> Option<Front> {
        self.open.then(|| {
            self.active_surface()
                .map_or(Front::Launcher, |surface| Front::Tab(surface.kind()))
        })
    }

    /// Put `id` in front: the tab stacked under it trades places with what was in front.
    fn bring_forward(&mut self, id: &str) {
        self.open = true;
        if self.active.as_deref() == Some(id) {
            return;
        }
        let before = self.active.replace(id.to_owned());
        if self.stacked.as_deref() == Some(id) {
            self.stacked = before;
        }
    }

    /// Adds a tab after the one in front.
    fn add(&mut self, surface: Surface) {
        let front = self
            .active
            .as_deref()
            .and_then(|id| self.surfaces.iter().position(|surface| surface.id() == id));
        self.surfaces
            .insert(front.map_or(self.surfaces.len(), |at| at + 1), surface);
    }

    /// Which tab comes to front when `id` closes: the next one along, else the one before.
    fn neighbour(&self, id: &str) -> Option<String> {
        let index = self
            .surfaces
            .iter()
            .position(|surface| surface.id() == id)?;
        let next = self
            .surfaces
            .get(index + 1)
            .or_else(|| self.surfaces.get(index.checked_sub(1)?))?;
        Some(next.id().to_owned())
    }

    /// The panel after `action`. What changed nothing is equal to what was there.
    pub fn reduce(&self, action: &PanelAction) -> Self {
        let mut next = self.clone();
        next.apply(action);
        next
    }

    fn apply(&mut self, action: &PanelAction) {
        match action {
            PanelAction::Show(kind) => {
                if self.find(kind.as_str()).is_none() {
                    self.add(Surface::One(*kind));
                }
                self.bring_forward(kind.as_str());
            }
            PanelAction::OpenBrowser { url, reuse } => {
                let front = self
                    .active_surface()
                    .filter(|surface| surface.kind() == SurfaceKind::Browser);
                let any = || {
                    self.surfaces
                        .iter()
                        .find(|surface| surface.kind() == SurfaceKind::Browser)
                };
                let shown = front
                    .or_else(any)
                    .filter(|_| *reuse)
                    .map(|surface| surface.id().to_owned());
                let id = shown.unwrap_or_else(|| {
                    let id = new_browser_id();
                    self.add(Surface::Browser {
                        id: id.clone(),
                        url: "about:blank".to_owned(),
                        title: None,
                    });
                    id
                });
                for surface in &mut self.surfaces {
                    if let (
                        Surface::Browser {
                            id: own,
                            url: current,
                            ..
                        },
                        Some(url),
                    ) = (surface, url)
                        && *own == id
                    {
                        current.clone_from(url);
                    }
                }
                self.bring_forward(&id);
            }
            PanelAction::OpenFile { path, keep } => {
                let surface = Surface::file(path, *keep);
                let id = surface.id().to_owned();
                if self.find(&id).is_some() {
                    if *keep {
                        self.keep(&id);
                    }
                } else {
                    // A look at a file takes over the tab of the last file only looked at.
                    let looked_at = |entry: &Surface| {
                        matches!(entry, Surface::File { kept: false, .. })
                            && Some(entry.id()) != self.stacked.as_deref()
                    };
                    match self.surfaces.iter().position(looked_at).filter(|_| !keep) {
                        Some(at) => {
                            if self.active.as_deref() == Some(self.surfaces[at].id()) {
                                self.active = Some(id.clone());
                            }
                            self.surfaces[at] = surface;
                        }
                        None => self.add(surface),
                    }
                }
                self.bring_forward(&id);
            }
            PanelAction::Activate(id) => {
                if self.find(id).is_some() {
                    self.bring_forward(id);
                }
            }
            PanelAction::CloseSurface(id) => self.close(id),
            PanelAction::CloseOthers(id) => {
                if let Some(keep) = self.find(id).cloned() {
                    self.active = Some(keep.id().to_owned());
                    self.surfaces = vec![keep];
                    self.stacked = None;
                }
            }
            PanelAction::Move { id, to } => {
                if let Some(from) = self.surfaces.iter().position(|surface| surface.id() == id) {
                    let moved = self.surfaces.remove(from);
                    self.surfaces.insert((*to).min(self.surfaces.len()), moved);
                }
            }
            PanelAction::Stack(None) => self.stacked = None,
            PanelAction::Stack(Some(id)) => {
                if self.find(id).is_none() {
                    return;
                }
                if self.active.as_ref() == Some(id) {
                    // Stacking the front tab: the one beside it comes up instead.
                    let Some(beside) = self.neighbour(id) else {
                        return;
                    };
                    self.active = Some(beside);
                }
                self.stacked = Some(id.clone());
            }
            PanelAction::Maximize(on) => {
                self.open = true;
                self.maximized = on.unwrap_or(!self.maximized);
            }
            PanelAction::Split(ratio) => self.split = held_split(*ratio),
            PanelAction::Keep(id) => self.keep(id),
            PanelAction::BrowserMeta { id, url, title } => {
                for surface in &mut self.surfaces {
                    if let Surface::Browser {
                        id: own,
                        url: current,
                        title: named,
                    } = surface
                        && own == id
                    {
                        current.clone_from(url);
                        *named = Some(title.clone());
                    }
                }
            }
            PanelAction::SetOpen(open) => {
                self.open = *open;
                self.maximized &= open;
            }
        }
    }

    fn keep(&mut self, id: &str) {
        for surface in &mut self.surfaces {
            if let Surface::File { id: own, kept, .. } = surface {
                *kept |= own == id;
            }
        }
    }

    fn close(&mut self, id: &str) {
        if self.find(id).is_none() {
            return;
        }
        if self.stacked.as_deref() == Some(id) {
            self.stacked = None;
        } else if self.active.as_deref() == Some(id) {
            // The stacked tab comes up to the front rather than leaving a gap.
            self.active = self.stacked.take().or_else(|| self.neighbour(id));
            self.maximized &= self.active.is_some();
        }
        self.surfaces.retain(|surface| surface.id() != id);
    }

    /// A saved panel, checked over: anything it doesn't understand is dropped rather than trusted.
    pub fn restore(value: &Value) -> Option<Self> {
        if !value.is_object() && !value.is_array() {
            return None;
        }
        let text = |value: Option<&Value>| value.and_then(Value::as_str).map(str::to_owned);
        let mut surfaces: Vec<Surface> = Vec::new();
        for entry in value
            .get("surfaces")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let Some(kind) = entry.get("kind").and_then(Value::as_str) else {
                continue;
            };
            if let Some(kind) = SingletonKind::of(kind) {
                // The Computer pane's agent desktop doesn't outlive Klein.
                if kind != SingletonKind::Computer && !surfaces.contains(&Surface::One(kind)) {
                    surfaces.push(Surface::One(kind));
                }
            } else if kind == "browser" {
                let Some(id) = text(entry.get("id")).filter(|id| id.starts_with("browser:")) else {
                    continue;
                };
                let url = text(entry.get("url")).unwrap_or_else(|| "about:blank".to_owned());
                surfaces.push(Surface::Browser {
                    id,
                    url,
                    title: text(entry.get("title")),
                });
            } else if kind == "file" {
                let Some(path) = text(entry.get("path")).filter(|path| !path.is_empty()) else {
                    continue;
                };
                surfaces.push(Surface::file(
                    &path,
                    entry.get("kept") == Some(&Value::Bool(true)),
                ));
            }
        }
        let has = |id: &String| surfaces.iter().any(|surface| surface.id() == id);
        let saved = text(value.get("active"));
        let named = saved.is_some();
        let active = saved
            .filter(has)
            .or_else(|| surfaces.first().map(|surface| surface.id().to_owned()));
        let stacked = text(value.get("stacked"))
            .filter(has)
            .filter(|id| active.as_ref() != Some(id));
        Some(Self {
            // A saved launcher stays open. A tab we could not restore leaves the chat in view.
            open: value.get("open") == Some(&Value::Bool(true)) && (active.is_some() || !named),
            active,
            stacked,
            maximized: false,
            split: held_split(value.get("split").and_then(Value::as_f64).unwrap_or(SPLIT)),
            surfaces,
        })
    }
}

fn held_split(ratio: f64) -> f64 {
    ratio.clamp(0.2, 0.8)
}

// ---- persistence ------------------------------------------------------------------------

/// Where every chat tab's panel is stored, as JSON.
pub const STORAGE_KEY: &str = "klein.side-panel.v2";
/// A change is saved this long after the last one, in milliseconds.
pub const SAVE_DELAY_MS: f64 = 400.0;

/// Every chat tab's panel, kept across launches.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Panels {
    panels: IndexMap<String, PanelState>,
}

impl Panels {
    pub fn load(stored: Option<&str>) -> Self {
        let parsed: Map<String, Value> = stored
            .and_then(|text| serde_json::from_str(text).ok())
            .unwrap_or_default();
        let panels = parsed
            .iter()
            .filter_map(|(key, value)| Some((key.clone(), PanelState::restore(value)?)));
        Self {
            panels: panels.collect(),
        }
    }

    pub fn to_json(&self) -> String {
        serde_json::to_string(&self.panels).expect("plain data has a JSON form")
    }

    pub fn get(&self, key: Option<&str>) -> PanelState {
        key.and_then(|key| self.panels.get(key))
            .cloned()
            .unwrap_or_default()
    }

    /// Change one chat tab's panel. Tells whether that changed anything.
    pub fn apply(&mut self, key: Option<&str>, action: &PanelAction) -> bool {
        let Some(key) = key else { return false };
        let before = self.get(Some(key));
        let after = before.reduce(action);
        if after == before {
            return false;
        }
        self.panels.insert(key.to_owned(), after);
        true
    }

    /// Forget the panels of chat tabs that closed. Tells whether there were any.
    pub fn prune(&mut self, live: &[String]) -> bool {
        let before = self.panels.len();
        self.panels.retain(|key, _| live.contains(key));
        self.panels.len() != before
    }
}
