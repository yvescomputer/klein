//! What the window knows, and the plumbing under its actions. `App` is a handle to copy into every closure; its
//! signals are its fields. What the page kept in refs is private to this crate.

use std::cell::{Cell, RefCell};
use std::collections::{HashMap, HashSet};
use std::ops::Deref;
use std::rc::Rc;
use std::sync::Arc;
use std::time::Duration;

use hayai::{Mailbox, Scope, Signal, Timer, after, mailbox, scope, signal};
use klein_model::branch_lookups::{BranchLookups, Branches};
use klein_model::chat_visits::{ChatVisits, Return, Returns, WatchedChats};
use klein_model::chat_walk::ChatWalk;
use klein_model::closed_tabs::{ClosedBatch, PaneSnapshot};
use klein_model::inbox::Sections;
use klein_model::panel_surfaces::{PanelState, Panels};
use klein_model::settings_patch::SettingsFlusher;
use klein_model::shared::ipc::{LOCAL_CONNECTION_ID, default_chat_filter, default_settings};
use klein_model::shelves::Shelves;
use klein_model::shortcuts::ShortcutHeld;
use klein_model::state::Tabs;
use klein_model::stream_scheduler::StreamScheduler;
use klein_model::tab::Tab;
use klein_model::workflows::WorkflowPick;
use klein_model::tabs_derived::{TabsDerived, derive_tabs};
use klein_model::timeline_saves::TimelineSaves;
use klein_wire::*;

use crate::ask::{Job, Waits};
use crate::bodies::BodyStore;
use crate::keep::Keep;
use crate::remote_view::RemoteView;
use crate::tabs::TabStore;

/// Past this many pieces waiting (a hidden window draws nothing), they fold in at once.
const MAX_STREAMED: usize = 256;

/// What the question over the window asks, or what it says. `run` does it.
#[derive(Clone)]
pub struct Confirm {
    pub title: String,
    pub body: String,
    pub list: Vec<String>,
    pub confirm_label: String,
    pub danger: bool,
    /// Enter doesn't do it: the other button has the focus.
    pub cancel_default: bool,
    /// A notice with one button, not a question.
    pub acknowledge: bool,
    pub run: Rc<dyn Fn(App)>,
}

impl Confirm {
    pub(crate) fn asking(
        title: impl Into<String>,
        body: impl Into<String>,
        run: impl Fn(App) + 'static,
    ) -> Self {
        Self {
            acknowledge: false,
            run: Rc::new(run),
            ..Self::notice(title, body)
        }
    }

    /// Something to read, with an OK.
    pub fn notice(title: impl Into<String>, body: impl Into<String>) -> Self {
        Self {
            title: title.into(),
            body: body.into(),
            list: Vec::new(),
            confirm_label: "OK".to_owned(),
            danger: false,
            cancel_default: false,
            acknowledge: true,
            run: Rc::new(|_| {}),
        }
    }
}

impl PartialEq for Confirm {
    fn eq(&self, other: &Self) -> bool {
        Rc::ptr_eq(&self.run, &other.run) && self.title == other.title && self.body == other.body
    }
}

impl std::fmt::Debug for Confirm {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Confirm({:?}, {:?})", self.title, self.body)
    }
}

/// The dialog that takes a name.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Rename {
    Chat { chat_id: String, initial: String },
    Project { project_id: String, initial: String },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PresetDialog {
    Save,
    Rename(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MobileDialog {
    Start,
    Revoke,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Onboarding {
    Welcome,
    /// Straight to the account step.
    Account,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SettingsSection {
    General,
    Appearance,
    Chats,
    Archived,
    Accounts,
    Models,
    Tools,
    Computer,
    Machines,
    Usage,
    Help,
}

/// The section Settings opens on, and what to show in it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SettingsTarget {
    Section(SettingsSection),
    /// Each request counts up, so asking for the same one again goes there again.
    Machine {
        id: Option<String>,
        /// The handoff a notice asked about: its id and why it stopped.
        handoff: Option<(String, String)>,
        request: u64,
    },
    Account {
        provider: ProviderId,
        request: u64,
    },
}

impl SettingsTarget {
    pub fn section(&self) -> SettingsSection {
        match self {
            Self::Section(section) => *section,
            Self::Machine { .. } => SettingsSection::Machines,
            Self::Account { .. } => SettingsSection::Accounts,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LaunchTone {
    Done,
    Warning,
    Info,
}

/// The chip in the bar that reports how something went.
#[derive(Debug, Clone, PartialEq)]
pub struct LaunchNote {
    pub text: String,
    pub at: f64,
    /// `None` for a launch that failed.
    pub tone: Option<LaunchTone>,
}

/// Where a context menu opens, and what the list said about the chat then.
#[derive(Debug, Clone, PartialEq)]
pub struct TabMenu {
    pub tab_id: String,
    /// A history row with no open tab.
    pub saved_chat_id: Option<String>,
    pub x: f64,
    pub y: f64,
    /// Opened from the keyboard, so the menu takes focus.
    pub keyboard: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ProjectMenu {
    pub project_id: String,
    pub x: f64,
    pub y: f64,
}

/// What a note under the list says, and whether it can be taken back.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UndoNote {
    pub label: String,
    pub can_undo: bool,
}

/// The chat or saved chat a row stands for, and everything the list is drawn from.
#[derive(Debug, Clone, Default)]
pub struct ListView {
    /// Every row's chat, those without a tab as `recent-<chat id>`.
    pub all: Arc<Tabs>,
    /// The chats without a tab, by their row.
    pub saved: Arc<HashMap<String, ChatSummary>>,
    /// The rows of chats with a tab, in a project.
    pub open_tabs: Arc<Tabs>,
    /// And those without a project.
    pub loose: Arc<Tabs>,
    pub shelves: klein_model::shelves::ShelfView,
    pub sections: Sections,
    /// The reply on screen, which keeps its place while it is read.
    pub reading: Option<String>,
}

/// A command `/run` handed the Run panel, until the panel takes it.
#[derive(Debug, Clone, PartialEq)]
pub struct RunSeed {
    pub command: String,
    pub tab_id: String,
    pub nonce: f64,
}

/// A composer asked to open its model menu, with what was typed after `/model`.
#[derive(Debug, Clone, PartialEq)]
pub struct Nudge {
    pub tab_id: String,
    pub text: String,
    pub nonce: u64,
}

/// The active folder's git state, with what it was read for so it is never shown for another.
#[derive(Debug, Clone, PartialEq)]
pub struct GitRead {
    pub(crate) key: String,
    pub status: GitStatus,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SettingsNotice {
    pub tab_id: String,
    pub notice_id: String,
}

macro_rules! signals {
    ($($(#[$doc:meta])* $name:ident: $type:ty = $value:expr;)*) => {
        /// Everything that is drawn. Each field is read with `get` or `with`, and followed by whatever read it.
        pub struct Signals {
            $($(#[$doc])* pub $name: Signal<$type>,)*
        }

        impl Signals {
            fn new() -> Self {
                Self { $($name: signal($value),)* }
            }
        }
    };
}

signals! {
    home_dir: String = String::new();
    platform: String = "linux".to_owned();
    default_editor: Option<String> = None;
    editors: Arc<Vec<String>> = Arc::default();
    default_terminal: Option<String> = None;
    projects: Arc<Vec<Project>> = Arc::default();
    /// Out of the lists, the last one last. Their archived chats still name them.
    removed_projects: Arc<Vec<RemovedProject>> = Arc::default();
    chats: Arc<Vec<ChatSummary>> = Arc::default();
    connections: Arc<Vec<ConnectionInfo>> = Arc::default();

    /// Every tab, in the sidebar's order. Changes with every word a chat streams: follow `tab_ids`, `sidebar_tabs` or
    /// one tab's own signals wherever they say enough.
    tabs: Arc<Tabs> = Arc::default();
    tab_ids: Arc<Vec<String>> = Arc::default();
    /// The tabs as last drawn in the sidebar: the same while nothing it shows of them changes.
    sidebar_tabs: Arc<Tabs> = Arc::default();
    /// The subthreads that need the user: chat id and why.
    thread_attention: Arc<Vec<(String, &'static str)>> = Arc::default();
    approvals: Arc<Vec<PendingApproval>> = Arc::default();
    /// Any tab waits for an answer.
    any_awaiting: bool = false;
    pet_waiting_tabs: Arc<Tabs> = Arc::default();
    persisted_version: u64 = 0;
    project_ids_version: u64 = 0;
    note_tabs_version: u64 = 0;
    active_tab_id: Option<String> = None;
    /// The tab in front without its timeline, and only when the workspace on screen has it.
    active_tab: Option<Arc<Tab>> = None;
    /// The tabs whose pane has been opened; one never looked at isn't built.
    mounted: Arc<HashSet<String>> = Arc::default();
    collapsed: Arc<HashSet<String>> = Arc::default();
    /// Chats showing the ones they started in the list.
    open_threads: Arc<HashSet<String>> = Arc::default();

    /// Each connection's agents: `None` while they are looked for the first time.
    providers: HashMap<String, Option<Arc<Vec<ProviderStatus>>>> = HashMap::new();
    /// What an agent can run for a new chat, by `connection:provider`.
    draft_models: HashMap<String, Arc<ProviderModels>> = HashMap::new();
    draft_model_errors: HashMap<String, String> = HashMap::new();
    /// Model probes in flight, by `connection:provider`.
    probing: HashMap<String, u32> = HashMap::new();
    probe_nonce: u64 = 0;
    /// Agents whose "not signed in" note was dismissed, by connection.
    sign_in_dismissed: HashMap<String, HashSet<String>> = HashMap::new();
    /// Connections whose agents are being looked for now.
    detecting: HashSet<String> = HashSet::new();

    palette_open: bool = false;
    /// Which computer's workspace is on screen: `local`, or a connection's id.
    workspace_scope: String = LOCAL_CONNECTION_ID.to_owned();
    remote_workspaces: HashMap<String, Arc<RemoteWorkspaceSnapshot>> = HashMap::new();
    /// The chat here that stands for `connection:session`.
    remote_chat_map: HashMap<String, String> = HashMap::new();
    /// What another computer's workspace looks like, while it is on screen.
    remote_view: Option<Arc<RemoteView>> = None;
    /// The remote connection whose folders the browser is showing.
    browsing: Option<String> = None;
    /// Folders each server offers for new chats, by connection.
    server_folders: HashMap<String, Arc<Vec<ServerFolder>>> = HashMap::new();
    reconnecting: HashSet<String> = HashSet::new();
    mobile_open: Option<MobileDialog> = None;
    mobile_status: MobileStatus = MobileStatus::default();

    nightly: bool = false;
    update: Option<UpdateReady> = None;
    update_status: Option<UpdateStatus> = None;
    /// Why the workspace isn't reaching the disk, while it isn't.
    store_error: Option<String> = None;
    launch_note: Option<LaunchNote> = None;

    chats_hidden: bool = false;
    /// The list laid over the chat in a window too narrow for both.
    sidebar_open: bool = false;
    sidebar_width: Option<f64> = None;
    side_panel_width: Option<f64> = None;
    document_panel_width: Option<f64> = None;
    chat_filter: ChatFilter = default_chat_filter();
    /// Projects as the user dragged them; any it doesn't name follow.
    saved_project_order: Option<Arc<Vec<String>>> = None;
    /// Set a frame after the saved layout is back, so restoring it doesn't animate.
    settled: bool = false;
    /// The window's own size in logical pixels. The window sets it.
    window_width: f64 = 1280.0;
    /// How much of the chat in front its composer covers at the foot. The window sets it.
    composer_room: f64 = 0.0;
    /// What the pinned context takes from the right of the chat's column. The window sets it.
    aside_room: f64 = 0.0;
    /// The pinned context is in the margin, where it shows the checklist and the agents at work: the thread leaves them out.
    context_docked: bool = false;
    /// Something was quoted in a chat's message: its thread goes to the end.
    quote_nudge: Option<Nudge> = None;
    /// Physical pixels to a logical one. The window sets it.
    window_scale: f64 = 1.0;
    /// Whether the window has the keyboard. The window sets it, through `window_focus`.
    focused: bool = true;
    /// Whether any of the window can be seen.
    visible: bool = true;
    prefers_dark: bool = false;
    /// How many dialogs are open, each counted once with `counted`: shortcuts don't act on what is behind one.
    modals: u32 = 0;

    tab_menu: Option<TabMenu> = None;
    project_menu: Option<ProjectMenu> = None;
    rename: Option<Rename> = None;
    confirm: Option<Confirm> = None;
    settings: Arc<Settings> = Arc::new(default_settings().clone());
    themes: Arc<Vec<ThemeInfo>> = Arc::default();
    pets: Arc<Vec<PetInfo>> = Arc::default();
    hatch_open: bool = false;
    /// Nothing is drawn until the workspace has loaded.
    booted: bool = false;
    boot_error: Option<String> = None;
    settings_open: bool = false;
    settings_target: SettingsTarget = SettingsTarget::Section(SettingsSection::General);
    settings_error: Option<String> = None;
    backgrounds_open: bool = false;
    preset_dialog: Option<PresetDialog> = None;
    project_settings: Option<String> = None;
    /// The setup notice the project settings were opened from.
    settings_notice: Option<SettingsNotice> = None;
    worktrees_open: bool = false;
    /// The import dialog, and the folder it was opened for.
    importing: Option<Option<String>> = None;
    onboarding: Option<Onboarding> = None;

    /// Goes up when what the panels hold changes; read one with `panel`.
    panel_version: u64 = 0;
    /// The side panel of the chat in front.
    active_panel: PanelState = PanelState::default();
    side_refresh: u64 = 0;
    /// The run of agents the Workflow tab shows, and the agent in it. A run is named by its own id, so a pick never
    /// applies to another chat.
    workflow_pick: Option<WorkflowPick> = None;
    /// A file a link in a chat on another computer names, until the side panel shows it.
    remote_file: Option<RemoteFile> = None;
    /// Live checklists by chat, or `draft:<tab id>` before a chat starts.
    checklists: HashMap<String, Arc<ChatChecklist>> = HashMap::new();
    run_seed: Option<RunSeed> = None;
    model_nudge: Option<Nudge> = None;
    side_nudge: Option<Nudge> = None;
    /// An agent of a chat, by its item's id, to be opened and scrolled to.
    agent_nudge: Option<Nudge> = None;
    /// The chat in front is asked to open its find bar; each of these counts up.
    find_nudge: u64 = 0;
    document_find_nudge: u64 = 0;
    dictate_nudge: u64 = 0;
    /// The composer in front is asked to take the focus.
    focus_composer: u64 = 0;
    /// The open question of a chat, by its request id, to be scrolled to the middle.
    reveal_request: Option<Nudge> = None;
    /// The focus is in the document pane, so Find looks in the document. The pane sets it.
    document_focused: bool = false;
    /// The list is asked to keep the focus on a row beside this one, which goes.
    keep_focus: Option<Nudge> = None;
    /// Klein MCP's part of the tools section is asked for.
    mcp_nudge: u64 = 0;
    /// The chat the move dialog is open for.
    move_chat: Option<String> = None;
    /// A command on another computer, shown in its dialog.
    remote_job: Option<String> = None;
    /// A command from the Run panel is running in the folder on screen.
    run_active: bool = false;
    git: Option<GitRead> = None;

    computer: Arc<ComputerState> = Arc::default();
    remote: Option<RemoteControlState> = None;
    /// Why a chat's live view gets no frames.
    computer_stalled: HashMap<String, String> = HashMap::new();
    computer_accent: Option<String> = None;

    closed: Arc<Vec<ClosedBatch>> = Arc::default();

    /// The list as it is drawn now.
    list: ListView = ListView::default();
    /// Only this project's chats are listed.
    list_scope: Option<String> = None;
    /// The pointer or the focus is in the list: rows stay where they were drawn.
    list_held: bool = false;
    /// The pointer moved a moment ago, or something is dragged.
    list_moving: bool = false;
    /// A chat or project is being dragged.
    list_dragging: bool = false;
    /// The numbers over the rows are showing.
    list_numbered: bool = false;
    /// Ctrl+Tab is walking through the chats.
    walking: bool = false;
    undo: Option<UndoNote> = None;
    branches: Arc<Branches> = Arc::default();
    /// Once a minute, for times that say how long ago.
    now: f64 = klein_model::time::now();

    /// The chat in front was away for a while: what to say over its composer.
    returned: Option<Return> = None;
    /// The return whose line has done its job.
    dismissed_return: Option<f64> = None;
    watched: Arc<WatchedChats> = Arc::default();

    machines: Arc<MachineSnapshot> = Arc::default();
    /// `None` until they were read.
    sites: Option<Arc<Vec<SiteSummary>>> = None;
    /// They couldn't be read, and no event has brought them since.
    sites_unavailable: bool = false;
    /// What each agent used, as far as it has been read, by provider.
    usage: HashMap<String, UsageRead> = HashMap::new();
    usage_at: Option<f64> = None;
    usage_error: Option<String> = None;
    usage_loading: bool = false;
    /// How much of each agent's plan on this computer is used.
    plans: Arc<klein_model::plan_limits::PlanWindows> = Arc::default();
    /// What each machine's agents can run, for the menus that offer them.
    known_models: HashMap<String, Arc<KnownModels>> = HashMap::new();
    accounts: HashMap<String, Arc<AccountsStanding>> = HashMap::new();
    account_sign_in: Option<AccountSignIn> = None;
    /// Goes up when an account was added, changed or used up: lists of them look again.
    accounts_changed: u64 = 0;
    agent_setup: Option<AgentSetupState> = None;
    /// Goes up when rows kept elsewhere arrived; read them with `whole_item`.
    bodies_version: u64 = 0;
    /// Projects with a command from the Run panel still running.
    running_projects: Arc<HashSet<String>> = Arc::default();
    /// Goes up when Klein itself started a command: whatever shows runs looks again.
    runs_started: u64 = 0;
    dictation: crate::dictation::Dictation = crate::dictation::Dictation::default();
}

/// A file in the folder of a chat that runs on another computer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteFile {
    pub chat_id: String,
    pub path: String,
}

/// How to read a chat's pane as it closes: its draft, and where it was scrolled to.
pub type ReadPane = Rc<dyn Fn() -> PaneSnapshot>;
/// Where a chat is scrolled to as it closes.
pub type ReadScroll = Rc<dyn Fn() -> klein_wire::ReopenedViewScroll>;

/// What the list's own way back does, when it isn't only about shelves.
pub(crate) type Undoing = Rc<dyn Fn(App)>;

/// An agent's use as far as it has been read; a piece still on its way is `None`.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct UsageRead {
    pub accounts: Option<Vec<AccountUsage>>,
    pub installed: Option<bool>,
    pub plan: Option<PlanUsage>,
    /// `Some(None)`: its logs were read and hold nothing.
    pub activity: Option<Option<LocalActivity>>,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct KnownModels {
    /// An agent that is ready but listed nothing, yet or at all, has an empty list.
    pub agents: klein_model::mention_catalog::AgentModels,
    /// Agents still being asked.
    pub asking: Vec<ProviderId>,
    pub loading: bool,
}

pub struct Core {
    signals: Signals,
    pub(crate) klein: Klein,
    pub(crate) open: Cell<bool>,
    pub(crate) inbox: Mailbox<Job>,
    pub(crate) waits: Waits,
    pub keep: Keep,
    /// The demo: nothing of it may be saved over a real workspace.
    pub(crate) fixture: Cell<bool>,
    pub(crate) fixture_git: RefCell<Option<GitStatus>>,
    scope: RefCell<Option<Scope>>,
    pub(crate) listening: RefCell<Vec<Subscription>>,
    timers: RefCell<HashMap<&'static str, Timer>>,

    pub(crate) store: TabStore,
    pub(crate) derived: RefCell<Option<TabsDerived>>,
    pub(crate) stream: RefCell<StreamScheduler>,
    pub(crate) saves: RefCell<TimelineSaves>,
    /// Events of sessions no tab has yet: their start hasn't been answered.
    pub(crate) buffered: RefCell<HashMap<String, Vec<EventEnvelope>>>,
    pub(crate) flusher: RefCell<SettingsFlusher>,

    /// What is typed on each new chat's page.
    pub(crate) draft_texts: RefCell<HashMap<String, String>>,
    /// Each tab's stash, which outlives its composer.
    pub(crate) stashes: RefCell<HashMap<String, Vec<SavedDraftStash>>>,
    /// The unsent messages the service holds, as last sent to it.
    pub(crate) saved_drafts: RefCell<HashMap<String, String>>,
    pub(crate) drafts_ready: Cell<bool>,
    pub(crate) panes: RefCell<HashMap<String, ReadPane>>,
    pub(crate) scrolls: RefCell<HashMap<String, ReadScroll>>,
    /// Worktree setups a chat's notice waits on, by run: the tab it is in.
    pub(crate) setup_runs: RefCell<HashMap<String, String>>,
    /// Runs that ended before anything waited on them, oldest first.
    pub(crate) ended_runs: RefCell<Vec<(String, RunEnd)>>,
    /// Klein Computer cards still waiting for an answer, by id.
    pub(crate) computer_prompts: RefCell<Vec<ComputerPrompt>>,
    pub(crate) saved_layout: RefCell<Option<String>>,
    pub(crate) reconnect_chats: RefCell<HashSet<String>>,
    /// False with a service from before an update, which ends the agent of a chat it archives.
    pub(crate) archive_keeps_working: Cell<bool>,
    /// Projects being removed: reopening one waits for that first.
    pub(crate) removals: RefCell<HashMap<String, Vec<crate::ask::Tell<()>>>>,
    pub(crate) detected: RefCell<HashSet<String>>,
    pub(crate) detected_at: RefCell<HashMap<String, f64>>,
    pub(crate) detect_run: RefCell<HashMap<String, u64>>,
    pub(crate) probed: RefCell<Option<(crate::providers::Probe, u64)>>,
    pub(crate) probed_at: RefCell<HashMap<String, f64>>,
    pub(crate) last_tab_by_scope: RefCell<HashMap<String, String>>,
    pub(crate) releasing: RefCell<HashSet<String>>,
    pub(crate) reopening: RefCell<Option<std::collections::VecDeque<Option<String>>>>,
    pub(crate) woke_initial: Cell<bool>,
    pub(crate) nonce: Cell<u64>,

    pub(crate) panels: RefCell<Panels>,
    pub(crate) visits: RefCell<ChatVisits>,
    pub(crate) returns: RefCell<Returns>,
    pub(crate) walk: RefCell<ChatWalk>,
    pub(crate) shortcut_held: RefCell<ShortcutHeld>,
    pub(crate) left: RefCell<Option<klein_model::attention::AttentionMark>>,
    pub(crate) shelves: RefCell<Shelves>,
    pub(crate) undoing: RefCell<Option<Undoing>>,
    /// The rows on screen, top to bottom, as the list last said.
    pub(crate) rows: RefCell<Vec<String>>,
    /// The rows in sight, for their branches.
    pub(crate) rows_seen: RefCell<Vec<String>>,
    /// The tab in front when the list was last kept to one project.
    pub(crate) scope_for: RefCell<Option<String>>,
    pub(crate) lookups: RefCell<BranchLookups>,
    pub(crate) running_before: RefCell<Option<klein_model::tab_sidebar::RunningFolders>>,

    pub(crate) drawn: RefCell<Option<crate::list::Drawn>>,
    pub(crate) drawn_projects: RefCell<Option<(ChatFilter, klein_model::chat_sort::ListedOrder)>>,
    /// The chat that has been in front for long enough to count as opened.
    pub(crate) stayed: RefCell<Option<String>>,
    pub(crate) moving_chats: RefCell<HashSet<String>>,
    /// Timeline saves under way, and who waits for the last of them.
    pub(crate) saving: Cell<usize>,
    pub(crate) saves_waits: RefCell<Vec<crate::ask::Tell<()>>>,
    pub(crate) settings_saving: Cell<bool>,
    pub(crate) settings_waits: RefCell<Vec<crate::ask::Tell<()>>>,
    /// The remote workspace last read, and how its computer's connection stood then.
    /// The workspace that was on screen when they were last looked at, and its computer's connection.
    pub(crate) remote_read: RefCell<Option<(String, Option<ConnectionStatus>)>>,
    /// The folder whose running command the bar shows, and that command.
    pub(crate) run_shown: RefCell<Option<(String, Option<String>)>>,
    pub(crate) run_listeners: RefCell<Vec<Rc<dyn Fn(&RunOutput)>>>,
    pub(crate) computer_listeners: RefCell<Vec<Rc<dyn Fn(&ComputerEvent)>>>,
    pub(crate) git_asked: Cell<u64>,
    pub(crate) standings_asked: RefCell<HashMap<String, u64>>,
    pub(crate) models_asked_at: RefCell<HashMap<String, f64>>,
    pub(crate) plans_asked_at: Cell<Option<f64>>,
    pub(crate) sheets: RefCell<crate::pets::Sheets>,
    pub(crate) pet_icon: RefCell<Option<crate::pets::DrawIcon>>,
    pub(crate) shells: RefCell<HashMap<String, crate::terminal::Shell>>,

    pub(crate) bodies: BodyStore,
    pub(crate) images: RefCell<crate::bodies::Images>,
    pub(crate) documents: crate::documents::Documents,
    pub(crate) sides: crate::side::Sides,
}

/// The window's state and everything that can be done with it.
#[derive(Clone, Copy)]
pub struct App(&'static Core);

impl Deref for App {
    type Target = Core;
    fn deref(&self) -> &Core {
        self.0
    }
}

impl Deref for Core {
    type Target = Signals;
    fn deref(&self) -> &Signals {
        &self.signals
    }
}

impl App {
    /// The window over a service, with what the page kept before in `keep`. `start` loads the workspace.
    pub fn new(klein: Klein, keep: Keep) -> Self {
        let slot: Rc<Cell<Option<App>>> = Rc::default();
        let to = slot.clone();
        let (core, owned) = scope(|| {
            let inbox = mailbox(move |job: Job| {
                if let Some(app) = to.get() {
                    app.handle(job);
                }
            });
            let stored = |key: &str| keep.get(key);
            Core {
                signals: Signals::new(),
                klein,
                open: Cell::new(true),
                waits: Waits::new(inbox.clone()),
                inbox,
                fixture: Cell::new(false),
                fixture_git: RefCell::default(),
                scope: RefCell::default(),
                listening: RefCell::default(),
                timers: RefCell::default(),
                store: TabStore::default(),
                derived: RefCell::default(),
                stream: RefCell::new(StreamScheduler::new(MAX_STREAMED)),
                saves: RefCell::default(),
                buffered: RefCell::default(),
                flusher: RefCell::default(),
                draft_texts: RefCell::default(),
                stashes: RefCell::default(),
                saved_drafts: RefCell::default(),
                drafts_ready: Cell::new(false),
                panes: RefCell::default(),
                scrolls: RefCell::default(),
                setup_runs: RefCell::default(),
                ended_runs: RefCell::default(),
                computer_prompts: RefCell::default(),
                saved_layout: RefCell::default(),
                reconnect_chats: RefCell::default(),
                archive_keeps_working: Cell::new(true),
                removals: RefCell::default(),
                detected: RefCell::default(),
                detected_at: RefCell::default(),
                detect_run: RefCell::default(),
                probed: RefCell::default(),
                probed_at: RefCell::default(),
                last_tab_by_scope: RefCell::default(),
                releasing: RefCell::default(),
                reopening: RefCell::default(),
                woke_initial: Cell::new(false),
                nonce: Cell::new(0),
                panels: RefCell::new(Panels::load(
                    stored(klein_model::panel_surfaces::STORAGE_KEY).as_deref(),
                )),
                visits: RefCell::new(ChatVisits::load(
                    stored(klein_model::chat_visits::VISITS_KEY).as_deref(),
                )),
                returns: RefCell::default(),
                walk: RefCell::default(),
                shortcut_held: RefCell::default(),
                left: RefCell::default(),
                shelves: RefCell::new(Shelves::new(klein_model::sidebar_shelves::load_snoozed(
                    stored(klein_model::sidebar_shelves::SHELF_KEY).as_deref(),
                ))),
                undoing: RefCell::default(),
                rows: RefCell::default(),
                rows_seen: RefCell::default(),
                scope_for: RefCell::default(),
                lookups: RefCell::default(),
                running_before: RefCell::default(),
                drawn: RefCell::default(),
                drawn_projects: RefCell::default(),
                stayed: RefCell::default(),
                moving_chats: RefCell::default(),
                saving: Cell::new(0),
                saves_waits: RefCell::default(),
                settings_saving: Cell::new(false),
                settings_waits: RefCell::default(),
                remote_read: RefCell::default(),
                run_shown: RefCell::default(),
                run_listeners: RefCell::default(),
                computer_listeners: RefCell::default(),
                git_asked: Cell::new(0),
                standings_asked: RefCell::default(),
                models_asked_at: RefCell::default(),
                plans_asked_at: Cell::new(None),
                sheets: RefCell::default(),
                pet_icon: RefCell::default(),
                shells: RefCell::default(),
                bodies: BodyStore::default(),
                images: RefCell::default(),
                documents: crate::documents::Documents::default(),
                sides: crate::side::Sides::default(),
                keep,
            }
        });
        // One window has one app, for as long as the process runs.
        let app = App(Box::leak(Box::new(core)));
        slot.set(Some(app));
        app.watched.set(Arc::new(WatchedChats::load(
            app.keep.get(klein_model::chat_visits::WATCH_KEY).as_deref(),
        )));
        *app.scope.borrow_mut() = Some(owned);
        app.owned(|| app.follow());
        app
    }

    /// Makes signals or effects that last as long as the app.
    pub(crate) fn owned(self, make: impl FnOnce()) {
        let ((), made) = scope(make);
        let before = self.scope.borrow_mut().take();
        *self.scope.borrow_mut() =
            Some(scope(|| hayai::on_cleanup(move || drop((before, made)))).1);
    }

    /// Stops listening and doing anything. For tests, and a window that closes before the process does.
    pub fn close(self) {
        self.open.set(false);
        self.listening.borrow_mut().clear();
        for (_, timer) in self.timers.borrow_mut().drain() {
            timer.stop();
        }
        let owned = self.scope.borrow_mut().take();
        drop(owned);
    }

    /// The service. Surfaces use the actions; this is for the window itself, its size and its closing.
    pub fn klein(&self) -> &Klein {
        &self.klein
    }

    // ---- time ----

    pub(crate) fn after(self, ms: f64, run: impl FnOnce(App) + 'static) -> Timer {
        after(Duration::from_secs_f64(ms.max(0.0) / 1000.0), move || {
            if self.open.get() {
                hayai::untrack(|| run(self));
            }
        })
    }

    /// As `after`, in place of whatever waits under the same name.
    pub(crate) fn later(self, name: &'static str, ms: f64, run: impl FnOnce(App) + 'static) {
        let timer = self.after(ms, move |app| {
            app.timers.borrow_mut().remove(name);
            run(app);
        });
        if let Some(before) = self.timers.borrow_mut().insert(name, timer) {
            before.stop();
        }
    }

    /// As `later`, but one that already waits stays as it is.
    pub(crate) fn soon(self, name: &'static str, ms: f64, run: impl FnOnce(App) + 'static) {
        if !self.timers.borrow().contains_key(name) {
            self.later(name, ms, run);
        }
    }

    pub(crate) fn cancel(self, name: &'static str) {
        if let Some(timer) = self.timers.borrow_mut().remove(name) {
            timer.stop();
        }
    }

    /// Calls at a moment of the model's clock, or never.
    pub(crate) fn at(self, name: &'static str, due: Option<f64>, run: impl FnOnce(App) + 'static) {
        match due {
            Some(due) => self.later(name, due - klein_model::time::now(), run),
            None => self.cancel(name),
        }
    }

    pub(crate) fn next_nonce(self) -> u64 {
        self.nonce.set(self.nonce.get() + 1);
        self.nonce.get()
    }

    // ---- events ----

    /// Hands events over in their turn. `act` runs on the window's thread.
    pub(crate) fn hear<T: Send + 'static>(
        self,
        listen: impl FnOnce(&Klein, Box<dyn Fn(T) + Send + Sync>) -> Subscription,
        act: impl Fn(App, T) + Send + Sync + Copy + 'static,
    ) {
        let inbox = self.inbox.clone();
        let heard = listen(
            &self.klein,
            Box::new(move |event| inbox.send(Job::Do(Box::new(move |app| act(app, event))))),
        );
        self.listening.borrow_mut().push(heard);
    }

    /// Asks without caring what comes of it.
    pub(crate) fn tell<T: Send + 'static>(self, reply: Reply<T>) {
        drop(reply);
    }

    // ---- derived ----

    pub(crate) fn publish_tabs(self, tabs: &Arc<Tabs>) {
        let derived = derive_tabs(self.derived.borrow().as_ref(), tabs);
        self.tab_ids.set(derived.tab_ids.clone());
        if !Arc::ptr_eq(&self.sidebar_tabs.peek(), &derived.sidebar_tabs) {
            let tabs = derived.sidebar_tabs.clone();
            self.sidebar_tabs.update(|now| *now = tabs);
        }
        self.thread_attention.set(derived.thread_attention.clone());
        self.approvals.set(derived.approvals.clone());
        self.any_awaiting.set(derived.any_awaiting);
        if !Arc::ptr_eq(&self.pet_waiting_tabs.peek(), &derived.pet_waiting_tabs) {
            let tabs = derived.pet_waiting_tabs.clone();
            self.pet_waiting_tabs.update(|now| *now = tabs);
        }
        self.persisted_version.set(derived.persisted_version);
        self.project_ids_version.set(derived.project_ids_version);
        self.note_tabs_version.set(derived.note_tabs_version);
        *self.derived.borrow_mut() = Some(derived);
        let tabs = tabs.clone();
        self.tabs.update(|now| *now = tabs);
    }

    /// The side panel of one chat.
    pub fn panel(self, tab_id: Option<&str>) -> PanelState {
        self.panel_version.get();
        self.panels.borrow().get(tab_id)
    }
}
