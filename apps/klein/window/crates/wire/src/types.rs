// Written by gen/wire.mjs from ../../../src/shared and src/preload.ts. Change those, then run it again.
#![allow(clippy::large_enum_variant, clippy::doc_lazy_continuation)]

use crate::json::{Bytes, Map};
use serde::{Deserialize, Serialize};
use serde_json::Value;

// ---- Derived from other types ----

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct MachineViewProvider {
    pub provider: ProviderId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    /// Whether the provider has working credentials.
    /// `undefined` means detection could not determine it without side effects.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub authenticated: Option<bool>,
}

words! {
    ServicePromptAccessPlatform {
        Macos = "macos",
    }
}

words! {
    TimelineItemPermissionKlein {
        Sites = "sites",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct TimelineItemNoticeAccountSwitch {
    pub from: TimelineItemNoticeAccountSwitchFrom,
    pub to: TimelineItemNoticeAccountSwitchTo,
    pub reason: TimelineItemNoticeAccountSwitchReason,
    /// When `from` can be used again, in epoch milliseconds, where the provider says.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resets_at: Option<f64>,
    pub provider: ProviderId,
}

words! {
    TimelineItemChangesSource {
        Agent = "agent",
        Git = "git",
    }
}

words! {
    ProjectColor {
        Amber = "amber",
        Blue = "blue",
        Green = "green",
        Rose = "rose",
        Slate = "slate",
        Teal = "teal",
        Violet = "violet",
    }
}

words! {
    ProjectSymbol {
        BookOpen = "book-open",
        Bot = "bot",
        Box = "box",
        Brain = "brain",
        Briefcase = "briefcase",
        Camera = "camera",
        ChartLine = "chart-line",
        Cloud = "cloud",
        CodeXml = "code-xml",
        Cpu = "cpu",
        Database = "database",
        Flame = "flame",
        FlaskConical = "flask-conical",
        Folder = "folder",
        Gamepad2 = "gamepad-2",
        Globe = "globe",
        GraduationCap = "graduation-cap",
        Heart = "heart",
        House = "house",
        Layers = "layers",
        Leaf = "leaf",
        Music = "music",
        Package = "package",
        Palette = "palette",
        PenTool = "pen-tool",
        Rocket = "rocket",
        Server = "server",
        Shield = "shield",
        Smartphone = "smartphone",
        Sparkles = "sparkles",
        Star = "star",
        Terminal = "terminal",
        Wrench = "wrench",
        Zap = "zap",
    }
}

words! {
    SnoozeFor {
        N1d = "1d",
        N1h = "1h",
        N1w = "1w",
        N30m = "30m",
        N3h = "3h",
        N8h = "8h",
    }
}

words! {
    DesktopSizeSetting {
        N1280x800 = "1280x800",
        N1440x900 = "1440x900",
        N1920x1080 = "1920x1080",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct RunWorktreeSetupAnswer {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    /// The command's run, in the Run panel's slot for the worktree, or its job on the other computer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
    /// Why the command couldn't start.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ImportResultChat {
    pub provider: ImportProvider,
    pub native_session_id: String,
    pub chat: ChatSummary,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ImportResultFailed {
    pub provider: ImportProvider,
    pub native_session_id: String,
    pub message: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PatchSettingsPatch {
    /// Light or dark: the theme's mode, when it comes in both.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub theme: Option<ThemeSetting>,
    /// The colour theme's id (see shared/themes.ts); Klein's own when it is missing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color_theme: Option<String>,
    /// Saved combinations of theme, mode, and background.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub presets: Option<Vec<AppearancePreset>>,
    /// OS notifications when a background chat finishes or needs an approval.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notifications: Option<bool>,
    /// Klein's own island at the bottom of the screen, or the system's notifications.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notification_style: Option<NotificationStyle>,
    /// Also notify when a chat simply finishes; off, it waits quietly under Ready to review.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notify_finished: Option<bool>,
    /// Write a TL;DR for long replies as they land, with the text model.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_summaries: Option<bool>,
    /// How long a snoozed chat stays away.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snooze_for: Option<SnoozeFor>,
    /// Vim keybindings in the message composer; off by default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub composer_vim_mode: Option<bool>,
    /// Replace swear words in outgoing prompts with `*` before submitting.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub censor_swear_words: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_mode: Option<PermissionMode>,
    /// `null` leaves effort to the provider.
    #[serde(
        default,
        with = "crate::json::maybe_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub default_effort: Option<Option<ReasoningEffort>>,
    /// Command that opens a path in an editor (`code`, `cursor`, `zed`…); empty picks one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub editor_command: Option<String>,
    /// Terminal app to open a project in; empty picks the platform default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub terminal_command: Option<String>,
    /// Snapshot the working tree around every turn (git projects only), for diffs and rewind.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checkpoints: Option<bool>,
    /// Start new local chats in their own git worktree.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree_by_default: Option<bool>,
    /// Attached to new local sessions whose provider supports MCP.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mcp_servers: Option<Vec<McpServerSetting>>,
    /// Local CPU auto-permission classifier (off, shadow logging, or active enforcement).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_permission: Option<AutoPermissionSettings>,
    /// The agent on this computer that writes chat titles and TL;DR summaries.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text_provider: Option<ProviderId>,
    /// That agent's model for them; `""` is whichever model the agent defaults to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text_model: Option<String>,
    /// New chats are named by the text model instead of keeping their first message as the title.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub generated_titles: Option<bool>,
    /// Offer a Tab completion from the text model after a reply.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub composer_suggestions: Option<bool>,
    /// A single provider and model for new chats. Null follows the last usable provider.
    #[serde(
        default,
        with = "crate::json::maybe_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub default_model: Option<Option<ModelSelection>>,
    /// Model ids left out of that agent's menu. A missing provider shows every
    /// model it lists. A chat already using a hidden model keeps it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hidden_models: Option<Map<Vec<String>>>,
    /// Models at the top of the model menu, whichever agent runs them, in the order they were pinned.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pinned_models: Option<Vec<PinnedModel>>,
    /// Allow pseudonymous usage counts and PostHog feature flag checks.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub telemetry_enabled: Option<bool>,
    /// The first-run welcome was finished or skipped; it shows again only when asked for.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub onboarded: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub backdrop: Option<PatchSettingsPatchBackdrop>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pet: Option<PatchSettingsPatchPet>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub computer: Option<PatchSettingsPatchComputer>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct PatchSettingsPatchBackdrop {
    /// Switch off the wallpaper and its effects without losing the chosen image.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enabled: Option<bool>,
    /// Library entry id, empty until an image is chosen.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rendering: Option<BackdropRendering>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style: Option<BackdropStyle>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub density: Option<BackdropDensity>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blur: Option<BackdropBlur>,
    /// Layer opacity, 0.05–1.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub strength: Option<f64>,
    /// Reduce image brightness, 0–1; independent of layer opacity.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dim: Option<f64>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PatchSettingsPatchPet {
    /// The pet every chat gets, unless its agent or project has its own; empty for none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub visibility: Option<PetVisibility>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<PetSize>,
    /// Pets in the chat list, beside chats that are working or need you.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chat_list: Option<bool>,
    /// A pet per agent, over the default one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub by_provider: Option<Map<String>>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PatchSettingsPatchComputer {
    /// "Let agents use this computer": off until the user turns it on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enabled: Option<bool>,
    /// Offer this desktop to paired clients. Every connection needs local consent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allow_paired: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub desktop_size: Option<DesktopSizeSetting>,
    /// Agent desktops running at once, across chats. Klein decides; not saved.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_desktops: Option<f64>,
    /// Stop an agent desktop after this many idle minutes (0: never). Klein decides; not saved.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub idle_minutes: Option<f64>,
    /// Keyed by app id (the desktop entry id, e.g. "chromium" or "org.gnome.Nautilus").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub apps: Option<Map<AppAccessSetting>>,
    /// Warn-gated: a terminal is equivalent to shell access.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allow_terminals: Option<bool>,
    /// Warn-gated: a file manager can move and delete any of your files.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allow_file_managers: Option<bool>,
    /// Warn-gated: system settings can change your network, displays and accounts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allow_system_settings: Option<bool>,
    /// When a risky step (sending, deleting, installing, changing settings)
    /// shows a card: "uncovered" asks unless what the user asked for in the chat
    /// covers it, "always" asks every time, "never" doesn't. Payments and final
    /// submissions ask every time, whatever this says.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub confirm_risky: Option<ConfirmRisky>,
    /// Pop out moves an agent desktop onto this workspace of the user's (1-10)
    /// so they can use it with their own mouse and keyboard; null until they
    /// pick one. Never chosen for them: it puts a window on their screen.
    #[serde(
        default,
        with = "crate::json::maybe_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub watch_workspace: Option<Option<f64>>,
    /// Open the Computer pane when an agent starts using the computer in a turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_open_pane: Option<bool>,
    /// While a special workspace (a scratchpad) is open, an agent desktop that
    /// is in use waits on a hidden regular workspace, where it keeps drawing but
    /// cycling workspaces can show it for a moment. Off until the user turns it
    /// on: agent desktops pause meanwhile (see AgentDesktop.keepDrawing).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub draw_while_special_open: Option<bool>,
    /// Experimental (Linux): Klein's Hyprland plugin, klein-hypr, for clicks,
    /// scrolls and keys in the user's own windows without their cursor or
    /// focus. Off until the user turns it on: a plugin runs inside their
    /// compositor, where a bug can end the session.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub window_plugin: Option<bool>,
    /// Websites agents may use in the user's own browser (the Klein extension),
    /// keyed by host name without "www." and covering its subdomains. A site
    /// with no entry asks the first time in each chat.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sites: Option<Map<BrowserSiteAccess>>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(
    default,
    rename_all = "camelCase",
    tag = "type",
    rename = "session.started"
)]
pub struct AgentEventSessionStarted {
    pub provider: ProviderId,
    /// klein-kit session id (stable within a process; see `nativeSessionId` for resume).
    pub session_id: String,
    /// Turn the event belongs to, when it happened inside a turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    /// When the SDK observed the event (ms since epoch).
    pub timestamp: f64,
    /// The untouched native payload this event was derived from.
    /// Protocol fidelity contract: adapters must always populate this.
    #[serde(
        default,
        deserialize_with = "crate::json::even_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub raw: Option<Value>,
    /// Set when the event happened inside a subagent rather than the session's
    /// own agent; holds the `SubagentInfo.id` of the closest enclosing subagent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub native_session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<PermissionMode>,
    /// Set when the agent turned out to take a steered prompt another way than its capabilities said.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub steering: Option<Support>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub async_question: Option<PermissionRequest>,
}
fits! { AgentEventSessionStarted, tags: [("type", &["session.started"])], needs: ["provider", "sessionId", "timestamp"], knows: ["provider", "sessionId", "turnId", "timestamp", "raw", "subagentId", "type", "nativeSessionId", "model", "mode", "steering", "asyncQuestion"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(
    default,
    rename_all = "camelCase",
    tag = "type",
    rename = "session.ended"
)]
pub struct AgentEventSessionEnded {
    pub provider: ProviderId,
    /// klein-kit session id (stable within a process; see `nativeSessionId` for resume).
    pub session_id: String,
    /// Turn the event belongs to, when it happened inside a turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    /// When the SDK observed the event (ms since epoch).
    pub timestamp: f64,
    /// The untouched native payload this event was derived from.
    /// Protocol fidelity contract: adapters must always populate this.
    #[serde(
        default,
        deserialize_with = "crate::json::even_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub raw: Option<Value>,
    /// Set when the event happened inside a subagent rather than the session's
    /// own agent; holds the `SubagentInfo.id` of the closest enclosing subagent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent_id: Option<String>,
    pub reason: AgentEventSessionEndedReason,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub async_question: Option<PermissionRequest>,
}
fits! { AgentEventSessionEnded, tags: [("type", &["session.ended"])], needs: ["provider", "sessionId", "timestamp", "reason"], knows: ["provider", "sessionId", "turnId", "timestamp", "raw", "subagentId", "type", "reason", "asyncQuestion"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(
    default,
    rename_all = "camelCase",
    tag = "type",
    rename = "session.error"
)]
pub struct AgentEventSessionError {
    pub provider: ProviderId,
    /// klein-kit session id (stable within a process; see `nativeSessionId` for resume).
    pub session_id: String,
    /// Turn the event belongs to, when it happened inside a turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    /// When the SDK observed the event (ms since epoch).
    pub timestamp: f64,
    /// The untouched native payload this event was derived from.
    /// Protocol fidelity contract: adapters must always populate this.
    #[serde(
        default,
        deserialize_with = "crate::json::even_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub raw: Option<Value>,
    /// Set when the event happened inside a subagent rather than the session's
    /// own agent; holds the `SubagentInfo.id` of the closest enclosing subagent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent_id: Option<String>,
    pub error: ErrorInfo,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub async_question: Option<PermissionRequest>,
}
fits! { AgentEventSessionError, tags: [("type", &["session.error"])], needs: ["provider", "sessionId", "timestamp", "error"], knows: ["provider", "sessionId", "turnId", "timestamp", "raw", "subagentId", "type", "error", "asyncQuestion"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(
    default,
    rename_all = "camelCase",
    tag = "type",
    rename = "turn.started"
)]
pub struct AgentEventTurnStarted {
    pub provider: ProviderId,
    /// klein-kit session id (stable within a process; see `nativeSessionId` for resume).
    pub session_id: String,
    /// Turn the event belongs to, when it happened inside a turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    /// When the SDK observed the event (ms since epoch).
    pub timestamp: f64,
    /// The untouched native payload this event was derived from.
    /// Protocol fidelity contract: adapters must always populate this.
    #[serde(
        default,
        deserialize_with = "crate::json::even_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub raw: Option<Value>,
    /// Set when the event happened inside a subagent rather than the session's
    /// own agent; holds the `SubagentInfo.id` of the closest enclosing subagent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub async_question: Option<PermissionRequest>,
}
fits! { AgentEventTurnStarted, tags: [("type", &["turn.started"])], needs: ["provider", "sessionId", "timestamp"], knows: ["provider", "sessionId", "turnId", "timestamp", "raw", "subagentId", "type", "asyncQuestion"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(
    default,
    rename_all = "camelCase",
    tag = "type",
    rename = "turn.queued"
)]
pub struct AgentEventTurnQueued {
    pub provider: ProviderId,
    /// klein-kit session id (stable within a process; see `nativeSessionId` for resume).
    pub session_id: String,
    /// Turn the event belongs to, when it happened inside a turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    /// When the SDK observed the event (ms since epoch).
    pub timestamp: f64,
    /// The untouched native payload this event was derived from.
    /// Protocol fidelity contract: adapters must always populate this.
    #[serde(
        default,
        deserialize_with = "crate::json::even_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub raw: Option<Value>,
    /// Set when the event happened inside a subagent rather than the session's
    /// own agent; holds the `SubagentInfo.id` of the closest enclosing subagent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent_id: Option<String>,
    pub position: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub held: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub returned: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub async_question: Option<PermissionRequest>,
}
fits! { AgentEventTurnQueued, tags: [("type", &["turn.queued"])], needs: ["provider", "sessionId", "timestamp", "position"], knows: ["provider", "sessionId", "turnId", "timestamp", "raw", "subagentId", "type", "position", "held", "returned", "asyncQuestion"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(
    default,
    rename_all = "camelCase",
    tag = "type",
    rename = "turn.completed"
)]
pub struct AgentEventTurnCompleted {
    pub provider: ProviderId,
    /// klein-kit session id (stable within a process; see `nativeSessionId` for resume).
    pub session_id: String,
    /// Turn the event belongs to, when it happened inside a turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    /// When the SDK observed the event (ms since epoch).
    pub timestamp: f64,
    /// The untouched native payload this event was derived from.
    /// Protocol fidelity contract: adapters must always populate this.
    #[serde(
        default,
        deserialize_with = "crate::json::even_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub raw: Option<Value>,
    /// Set when the event happened inside a subagent rather than the session's
    /// own agent; holds the `SubagentInfo.id` of the closest enclosing subagent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent_id: Option<String>,
    pub result: TurnResult,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub async_question: Option<PermissionRequest>,
}
fits! { AgentEventTurnCompleted, tags: [("type", &["turn.completed"])], needs: ["provider", "sessionId", "timestamp", "result"], knows: ["provider", "sessionId", "turnId", "timestamp", "raw", "subagentId", "type", "result", "asyncQuestion"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(
    default,
    rename_all = "camelCase",
    tag = "type",
    rename = "turn.failed"
)]
pub struct AgentEventTurnFailed {
    pub provider: ProviderId,
    /// klein-kit session id (stable within a process; see `nativeSessionId` for resume).
    pub session_id: String,
    /// Turn the event belongs to, when it happened inside a turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    /// When the SDK observed the event (ms since epoch).
    pub timestamp: f64,
    /// The untouched native payload this event was derived from.
    /// Protocol fidelity contract: adapters must always populate this.
    #[serde(
        default,
        deserialize_with = "crate::json::even_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub raw: Option<Value>,
    /// Set when the event happened inside a subagent rather than the session's
    /// own agent; holds the `SubagentInfo.id` of the closest enclosing subagent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent_id: Option<String>,
    pub error: ErrorInfo,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub async_question: Option<PermissionRequest>,
}
fits! { AgentEventTurnFailed, tags: [("type", &["turn.failed"])], needs: ["provider", "sessionId", "timestamp", "error"], knows: ["provider", "sessionId", "turnId", "timestamp", "raw", "subagentId", "type", "error", "asyncQuestion"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(
    default,
    rename_all = "camelCase",
    tag = "type",
    rename = "turn.steered"
)]
pub struct AgentEventTurnSteered {
    pub provider: ProviderId,
    /// klein-kit session id (stable within a process; see `nativeSessionId` for resume).
    pub session_id: String,
    /// Turn the event belongs to, when it happened inside a turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    /// When the SDK observed the event (ms since epoch).
    pub timestamp: f64,
    /// The untouched native payload this event was derived from.
    /// Protocol fidelity contract: adapters must always populate this.
    #[serde(
        default,
        deserialize_with = "crate::json::even_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub raw: Option<Value>,
    /// Set when the event happened inside a subagent rather than the session's
    /// own agent; holds the `SubagentInfo.id` of the closest enclosing subagent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent_id: Option<String>,
    pub into_turn_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub async_question: Option<PermissionRequest>,
}
fits! { AgentEventTurnSteered, tags: [("type", &["turn.steered"])], needs: ["provider", "sessionId", "timestamp", "intoTurnId"], knows: ["provider", "sessionId", "turnId", "timestamp", "raw", "subagentId", "type", "intoTurnId", "asyncQuestion"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(
    default,
    rename_all = "camelCase",
    tag = "type",
    rename = "message.delta"
)]
pub struct AgentEventMessageDelta {
    pub provider: ProviderId,
    /// klein-kit session id (stable within a process; see `nativeSessionId` for resume).
    pub session_id: String,
    /// Turn the event belongs to, when it happened inside a turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    /// When the SDK observed the event (ms since epoch).
    pub timestamp: f64,
    /// The untouched native payload this event was derived from.
    /// Protocol fidelity contract: adapters must always populate this.
    #[serde(
        default,
        deserialize_with = "crate::json::even_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub raw: Option<Value>,
    /// Set when the event happened inside a subagent rather than the session's
    /// own agent; holds the `SubagentInfo.id` of the closest enclosing subagent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent_id: Option<String>,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub async_question: Option<PermissionRequest>,
}
fits! { AgentEventMessageDelta, tags: [("type", &["message.delta"])], needs: ["provider", "sessionId", "timestamp", "text"], knows: ["provider", "sessionId", "turnId", "timestamp", "raw", "subagentId", "type", "text", "asyncQuestion"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(
    default,
    rename_all = "camelCase",
    tag = "type",
    rename = "message.completed"
)]
pub struct AgentEventMessageCompleted {
    pub provider: ProviderId,
    /// klein-kit session id (stable within a process; see `nativeSessionId` for resume).
    pub session_id: String,
    /// Turn the event belongs to, when it happened inside a turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    /// When the SDK observed the event (ms since epoch).
    pub timestamp: f64,
    /// The untouched native payload this event was derived from.
    /// Protocol fidelity contract: adapters must always populate this.
    #[serde(
        default,
        deserialize_with = "crate::json::even_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub raw: Option<Value>,
    /// Set when the event happened inside a subagent rather than the session's
    /// own agent; holds the `SubagentInfo.id` of the closest enclosing subagent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent_id: Option<String>,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub async_question: Option<PermissionRequest>,
}
fits! { AgentEventMessageCompleted, tags: [("type", &["message.completed"])], needs: ["provider", "sessionId", "timestamp", "text"], knows: ["provider", "sessionId", "turnId", "timestamp", "raw", "subagentId", "type", "text", "asyncQuestion"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(
    default,
    rename_all = "camelCase",
    tag = "type",
    rename = "reasoning.started"
)]
pub struct AgentEventReasoningStarted {
    pub provider: ProviderId,
    /// klein-kit session id (stable within a process; see `nativeSessionId` for resume).
    pub session_id: String,
    /// Turn the event belongs to, when it happened inside a turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    /// When the SDK observed the event (ms since epoch).
    pub timestamp: f64,
    /// The untouched native payload this event was derived from.
    /// Protocol fidelity contract: adapters must always populate this.
    #[serde(
        default,
        deserialize_with = "crate::json::even_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub raw: Option<Value>,
    /// Set when the event happened inside a subagent rather than the session's
    /// own agent; holds the `SubagentInfo.id` of the closest enclosing subagent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub async_question: Option<PermissionRequest>,
}
fits! { AgentEventReasoningStarted, tags: [("type", &["reasoning.started"])], needs: ["provider", "sessionId", "timestamp"], knows: ["provider", "sessionId", "turnId", "timestamp", "raw", "subagentId", "type", "asyncQuestion"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(
    default,
    rename_all = "camelCase",
    tag = "type",
    rename = "reasoning.delta"
)]
pub struct AgentEventReasoningDelta {
    pub provider: ProviderId,
    /// klein-kit session id (stable within a process; see `nativeSessionId` for resume).
    pub session_id: String,
    /// Turn the event belongs to, when it happened inside a turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    /// When the SDK observed the event (ms since epoch).
    pub timestamp: f64,
    /// The untouched native payload this event was derived from.
    /// Protocol fidelity contract: adapters must always populate this.
    #[serde(
        default,
        deserialize_with = "crate::json::even_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub raw: Option<Value>,
    /// Set when the event happened inside a subagent rather than the session's
    /// own agent; holds the `SubagentInfo.id` of the closest enclosing subagent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent_id: Option<String>,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub async_question: Option<PermissionRequest>,
}
fits! { AgentEventReasoningDelta, tags: [("type", &["reasoning.delta"])], needs: ["provider", "sessionId", "timestamp", "text"], knows: ["provider", "sessionId", "turnId", "timestamp", "raw", "subagentId", "type", "text", "asyncQuestion"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(
    default,
    rename_all = "camelCase",
    tag = "type",
    rename = "reasoning.completed"
)]
pub struct AgentEventReasoningCompleted {
    pub provider: ProviderId,
    /// klein-kit session id (stable within a process; see `nativeSessionId` for resume).
    pub session_id: String,
    /// Turn the event belongs to, when it happened inside a turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    /// When the SDK observed the event (ms since epoch).
    pub timestamp: f64,
    /// The untouched native payload this event was derived from.
    /// Protocol fidelity contract: adapters must always populate this.
    #[serde(
        default,
        deserialize_with = "crate::json::even_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub raw: Option<Value>,
    /// Set when the event happened inside a subagent rather than the session's
    /// own agent; holds the `SubagentInfo.id` of the closest enclosing subagent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub async_question: Option<PermissionRequest>,
}
fits! { AgentEventReasoningCompleted, tags: [("type", &["reasoning.completed"])], needs: ["provider", "sessionId", "timestamp"], knows: ["provider", "sessionId", "turnId", "timestamp", "raw", "subagentId", "type", "text", "asyncQuestion"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", tag = "type", rename = "turn.diff")]
pub struct AgentEventTurnDiff {
    pub provider: ProviderId,
    /// klein-kit session id (stable within a process; see `nativeSessionId` for resume).
    pub session_id: String,
    /// Turn the event belongs to, when it happened inside a turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    /// When the SDK observed the event (ms since epoch).
    pub timestamp: f64,
    /// The untouched native payload this event was derived from.
    /// Protocol fidelity contract: adapters must always populate this.
    #[serde(
        default,
        deserialize_with = "crate::json::even_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub raw: Option<Value>,
    /// Set when the event happened inside a subagent rather than the session's
    /// own agent; holds the `SubagentInfo.id` of the closest enclosing subagent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent_id: Option<String>,
    pub diff: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub async_question: Option<PermissionRequest>,
}
fits! { AgentEventTurnDiff, tags: [("type", &["turn.diff"])], needs: ["provider", "sessionId", "timestamp", "diff"], knows: ["provider", "sessionId", "turnId", "timestamp", "raw", "subagentId", "type", "diff", "asyncQuestion"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(
    default,
    rename_all = "camelCase",
    tag = "type",
    rename = "limits.updated"
)]
pub struct AgentEventLimitsUpdated {
    pub provider: ProviderId,
    /// klein-kit session id (stable within a process; see `nativeSessionId` for resume).
    pub session_id: String,
    /// Turn the event belongs to, when it happened inside a turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    /// When the SDK observed the event (ms since epoch).
    pub timestamp: f64,
    /// The untouched native payload this event was derived from.
    /// Protocol fidelity contract: adapters must always populate this.
    #[serde(
        default,
        deserialize_with = "crate::json::even_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub raw: Option<Value>,
    /// Set when the event happened inside a subagent rather than the session's
    /// own agent; holds the `SubagentInfo.id` of the closest enclosing subagent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent_id: Option<String>,
    pub limits: Vec<RateLimit>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub async_question: Option<PermissionRequest>,
}
fits! { AgentEventLimitsUpdated, tags: [("type", &["limits.updated"])], needs: ["provider", "sessionId", "timestamp", "limits"], knows: ["provider", "sessionId", "turnId", "timestamp", "raw", "subagentId", "type", "limits", "asyncQuestion"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(
    default,
    rename_all = "camelCase",
    tag = "type",
    rename = "checklist.updated"
)]
pub struct AgentEventChecklistUpdated {
    pub provider: ProviderId,
    /// klein-kit session id (stable within a process; see `nativeSessionId` for resume).
    pub session_id: String,
    /// Turn the event belongs to, when it happened inside a turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    /// When the SDK observed the event (ms since epoch).
    pub timestamp: f64,
    /// The untouched native payload this event was derived from.
    /// Protocol fidelity contract: adapters must always populate this.
    #[serde(
        default,
        deserialize_with = "crate::json::even_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub raw: Option<Value>,
    /// Set when the event happened inside a subagent rather than the session's
    /// own agent; holds the `SubagentInfo.id` of the closest enclosing subagent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent_id: Option<String>,
    pub items: Vec<ChecklistItem>,
    pub source: ChecklistSource,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub async_question: Option<PermissionRequest>,
}
fits! { AgentEventChecklistUpdated, tags: [("type", &["checklist.updated"])], needs: ["provider", "sessionId", "timestamp", "items", "source"], knows: ["provider", "sessionId", "turnId", "timestamp", "raw", "subagentId", "type", "items", "source", "asyncQuestion"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(
    default,
    rename_all = "camelCase",
    tag = "type",
    rename = "tool.started"
)]
pub struct AgentEventToolStarted {
    pub provider: ProviderId,
    /// klein-kit session id (stable within a process; see `nativeSessionId` for resume).
    pub session_id: String,
    /// Turn the event belongs to, when it happened inside a turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    /// When the SDK observed the event (ms since epoch).
    pub timestamp: f64,
    /// The untouched native payload this event was derived from.
    /// Protocol fidelity contract: adapters must always populate this.
    #[serde(
        default,
        deserialize_with = "crate::json::even_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub raw: Option<Value>,
    /// Set when the event happened inside a subagent rather than the session's
    /// own agent; holds the `SubagentInfo.id` of the closest enclosing subagent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent_id: Option<String>,
    pub tool: ToolInvocation,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub async_question: Option<PermissionRequest>,
}
fits! { AgentEventToolStarted, tags: [("type", &["tool.started"])], needs: ["provider", "sessionId", "timestamp", "tool"], knows: ["provider", "sessionId", "turnId", "timestamp", "raw", "subagentId", "type", "tool", "asyncQuestion"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(
    default,
    rename_all = "camelCase",
    tag = "type",
    rename = "tool.output"
)]
pub struct AgentEventToolOutput {
    pub provider: ProviderId,
    /// klein-kit session id (stable within a process; see `nativeSessionId` for resume).
    pub session_id: String,
    /// Turn the event belongs to, when it happened inside a turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    /// When the SDK observed the event (ms since epoch).
    pub timestamp: f64,
    /// The untouched native payload this event was derived from.
    /// Protocol fidelity contract: adapters must always populate this.
    #[serde(
        default,
        deserialize_with = "crate::json::even_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub raw: Option<Value>,
    /// Set when the event happened inside a subagent rather than the session's
    /// own agent; holds the `SubagentInfo.id` of the closest enclosing subagent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent_id: Option<String>,
    pub tool_id: String,
    pub chunk: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub async_question: Option<PermissionRequest>,
}
fits! { AgentEventToolOutput, tags: [("type", &["tool.output"])], needs: ["provider", "sessionId", "timestamp", "toolId", "chunk"], knows: ["provider", "sessionId", "turnId", "timestamp", "raw", "subagentId", "type", "toolId", "chunk", "asyncQuestion"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(
    default,
    rename_all = "camelCase",
    tag = "type",
    rename = "tool.completed"
)]
pub struct AgentEventToolCompleted {
    pub provider: ProviderId,
    /// klein-kit session id (stable within a process; see `nativeSessionId` for resume).
    pub session_id: String,
    /// Turn the event belongs to, when it happened inside a turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    /// When the SDK observed the event (ms since epoch).
    pub timestamp: f64,
    /// The untouched native payload this event was derived from.
    /// Protocol fidelity contract: adapters must always populate this.
    #[serde(
        default,
        deserialize_with = "crate::json::even_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub raw: Option<Value>,
    /// Set when the event happened inside a subagent rather than the session's
    /// own agent; holds the `SubagentInfo.id` of the closest enclosing subagent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent_id: Option<String>,
    pub tool_id: String,
    pub outcome: AgentEventToolCompletedOutcome,
    /// Native result payload, untranslated.
    #[serde(
        default,
        deserialize_with = "crate::json::even_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub result: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub async_question: Option<PermissionRequest>,
}
fits! { AgentEventToolCompleted, tags: [("type", &["tool.completed"])], needs: ["provider", "sessionId", "timestamp", "toolId", "outcome"], knows: ["provider", "sessionId", "turnId", "timestamp", "raw", "subagentId", "type", "toolId", "outcome", "result", "asyncQuestion"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(
    default,
    rename_all = "camelCase",
    tag = "type",
    rename = "file.changed"
)]
pub struct AgentEventFileChanged {
    pub provider: ProviderId,
    /// klein-kit session id (stable within a process; see `nativeSessionId` for resume).
    pub session_id: String,
    /// Turn the event belongs to, when it happened inside a turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    /// When the SDK observed the event (ms since epoch).
    pub timestamp: f64,
    /// The untouched native payload this event was derived from.
    /// Protocol fidelity contract: adapters must always populate this.
    #[serde(
        default,
        deserialize_with = "crate::json::even_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub raw: Option<Value>,
    /// Set when the event happened inside a subagent rather than the session's
    /// own agent; holds the `SubagentInfo.id` of the closest enclosing subagent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent_id: Option<String>,
    pub changes: Vec<FileChange>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub async_question: Option<PermissionRequest>,
}
fits! { AgentEventFileChanged, tags: [("type", &["file.changed"])], needs: ["provider", "sessionId", "timestamp", "changes"], knows: ["provider", "sessionId", "turnId", "timestamp", "raw", "subagentId", "type", "changes", "asyncQuestion"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(
    default,
    rename_all = "camelCase",
    tag = "type",
    rename = "permission.requested"
)]
pub struct AgentEventPermissionRequested {
    pub provider: ProviderId,
    /// klein-kit session id (stable within a process; see `nativeSessionId` for resume).
    pub session_id: String,
    /// Turn the event belongs to, when it happened inside a turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    /// When the SDK observed the event (ms since epoch).
    pub timestamp: f64,
    /// The untouched native payload this event was derived from.
    /// Protocol fidelity contract: adapters must always populate this.
    #[serde(
        default,
        deserialize_with = "crate::json::even_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub raw: Option<Value>,
    /// Set when the event happened inside a subagent rather than the session's
    /// own agent; holds the `SubagentInfo.id` of the closest enclosing subagent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent_id: Option<String>,
    pub request: PermissionRequest,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub async_question: Option<PermissionRequest>,
}
fits! { AgentEventPermissionRequested, tags: [("type", &["permission.requested"])], needs: ["provider", "sessionId", "timestamp", "request"], knows: ["provider", "sessionId", "turnId", "timestamp", "raw", "subagentId", "type", "request", "asyncQuestion"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(
    default,
    rename_all = "camelCase",
    tag = "type",
    rename = "permission.resolved"
)]
pub struct AgentEventPermissionResolved {
    pub provider: ProviderId,
    /// klein-kit session id (stable within a process; see `nativeSessionId` for resume).
    pub session_id: String,
    /// Turn the event belongs to, when it happened inside a turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    /// When the SDK observed the event (ms since epoch).
    pub timestamp: f64,
    /// The untouched native payload this event was derived from.
    /// Protocol fidelity contract: adapters must always populate this.
    #[serde(
        default,
        deserialize_with = "crate::json::even_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub raw: Option<Value>,
    /// Set when the event happened inside a subagent rather than the session's
    /// own agent; holds the `SubagentInfo.id` of the closest enclosing subagent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent_id: Option<String>,
    pub request_id: String,
    /// "canceled": nobody answered; the agent withdrew the request, or its
    /// turn or session ended first.
    pub behavior: AgentEventPermissionResolvedBehavior,
    /// How long an allow applies, as the response asked.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope: Option<AgentEventPermissionResolvedScope>,
    /// What the user answered, for a "question" request.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answers: Option<Map<Vec<String>>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub async_question: Option<PermissionRequest>,
}
fits! { AgentEventPermissionResolved, tags: [("type", &["permission.resolved"])], needs: ["provider", "sessionId", "timestamp", "requestId", "behavior"], knows: ["provider", "sessionId", "turnId", "timestamp", "raw", "subagentId", "type", "requestId", "behavior", "scope", "answers", "asyncQuestion"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(
    default,
    rename_all = "camelCase",
    tag = "type",
    rename = "usage.updated"
)]
pub struct AgentEventUsageUpdated {
    pub provider: ProviderId,
    /// klein-kit session id (stable within a process; see `nativeSessionId` for resume).
    pub session_id: String,
    /// Turn the event belongs to, when it happened inside a turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    /// When the SDK observed the event (ms since epoch).
    pub timestamp: f64,
    /// The untouched native payload this event was derived from.
    /// Protocol fidelity contract: adapters must always populate this.
    #[serde(
        default,
        deserialize_with = "crate::json::even_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub raw: Option<Value>,
    /// Set when the event happened inside a subagent rather than the session's
    /// own agent; holds the `SubagentInfo.id` of the closest enclosing subagent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent_id: Option<String>,
    pub usage: Usage,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub async_question: Option<PermissionRequest>,
}
fits! { AgentEventUsageUpdated, tags: [("type", &["usage.updated"])], needs: ["provider", "sessionId", "timestamp", "usage"], knows: ["provider", "sessionId", "turnId", "timestamp", "raw", "subagentId", "type", "usage", "asyncQuestion"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(
    default,
    rename_all = "camelCase",
    tag = "type",
    rename = "subagent.started"
)]
pub struct AgentEventSubagentStarted {
    pub provider: ProviderId,
    /// klein-kit session id (stable within a process; see `nativeSessionId` for resume).
    pub session_id: String,
    /// Turn the event belongs to, when it happened inside a turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    /// When the SDK observed the event (ms since epoch).
    pub timestamp: f64,
    /// The untouched native payload this event was derived from.
    /// Protocol fidelity contract: adapters must always populate this.
    #[serde(
        default,
        deserialize_with = "crate::json::even_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub raw: Option<Value>,
    /// Set when the event happened inside a subagent rather than the session's
    /// own agent; holds the `SubagentInfo.id` of the closest enclosing subagent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent_id: Option<String>,
    pub subagent: SubagentInfo,
    /// Unset means running.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<SubagentState>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub async_question: Option<PermissionRequest>,
}
fits! { AgentEventSubagentStarted, tags: [("type", &["subagent.started"])], needs: ["provider", "sessionId", "timestamp", "subagent"], knows: ["provider", "sessionId", "turnId", "timestamp", "raw", "subagentId", "type", "subagent", "state", "asyncQuestion"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(
    default,
    rename_all = "camelCase",
    tag = "type",
    rename = "subagent.updated"
)]
pub struct AgentEventSubagentUpdated {
    pub provider: ProviderId,
    /// klein-kit session id (stable within a process; see `nativeSessionId` for resume).
    pub session_id: String,
    /// Turn the event belongs to, when it happened inside a turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    /// When the SDK observed the event (ms since epoch).
    pub timestamp: f64,
    /// The untouched native payload this event was derived from.
    /// Protocol fidelity contract: adapters must always populate this.
    #[serde(
        default,
        deserialize_with = "crate::json::even_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub raw: Option<Value>,
    /// Set when the event happened inside a subagent rather than the session's
    /// own agent; holds the `SubagentInfo.id` of the closest enclosing subagent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent_id: Option<String>,
    pub subagent: SubagentInfo,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<SubagentState>,
    /// Totals so far, as the provider counts them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<AgentEventSubagentUpdatedUsage>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub async_question: Option<PermissionRequest>,
}
fits! { AgentEventSubagentUpdated, tags: [("type", &["subagent.updated"])], needs: ["provider", "sessionId", "timestamp", "subagent"], knows: ["provider", "sessionId", "turnId", "timestamp", "raw", "subagentId", "type", "subagent", "state", "usage", "asyncQuestion"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(
    default,
    rename_all = "camelCase",
    tag = "type",
    rename = "workflow.message"
)]
pub struct AgentEventWorkflowMessage {
    pub provider: ProviderId,
    /// klein-kit session id (stable within a process; see `nativeSessionId` for resume).
    pub session_id: String,
    /// Turn the event belongs to, when it happened inside a turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    /// When the SDK observed the event (ms since epoch).
    pub timestamp: f64,
    /// The untouched native payload this event was derived from.
    /// Protocol fidelity contract: adapters must always populate this.
    #[serde(
        default,
        deserialize_with = "crate::json::even_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub raw: Option<Value>,
    /// Set when the event happened inside a subagent rather than the session's
    /// own agent; holds the `SubagentInfo.id` of the closest enclosing subagent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent_id: Option<String>,
    pub author: String,
    pub text: String,
    pub at: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub brief: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub async_question: Option<PermissionRequest>,
}
fits! { AgentEventWorkflowMessage, tags: [("type", &["workflow.message"])], needs: ["provider", "sessionId", "timestamp", "author", "text", "at"], knows: ["provider", "sessionId", "turnId", "timestamp", "raw", "subagentId", "type", "author", "text", "at", "brief", "asyncQuestion"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(
    default,
    rename_all = "camelCase",
    tag = "type",
    rename = "subagent.completed"
)]
pub struct AgentEventSubagentCompleted {
    pub provider: ProviderId,
    /// klein-kit session id (stable within a process; see `nativeSessionId` for resume).
    pub session_id: String,
    /// Turn the event belongs to, when it happened inside a turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    /// When the SDK observed the event (ms since epoch).
    pub timestamp: f64,
    /// The untouched native payload this event was derived from.
    /// Protocol fidelity contract: adapters must always populate this.
    #[serde(
        default,
        deserialize_with = "crate::json::even_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub raw: Option<Value>,
    /// Set when the event happened inside a subagent rather than the session's
    /// own agent; holds the `SubagentInfo.id` of the closest enclosing subagent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent_id: Option<String>,
    pub subagent: SubagentInfo,
    pub outcome: AgentEventSubagentCompletedOutcome,
    /// The subagent's final report, when the protocol delivers one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub async_question: Option<PermissionRequest>,
}
fits! { AgentEventSubagentCompleted, tags: [("type", &["subagent.completed"])], needs: ["provider", "sessionId", "timestamp", "subagent", "outcome"], knows: ["provider", "sessionId", "turnId", "timestamp", "raw", "subagentId", "type", "subagent", "outcome", "summary", "asyncQuestion"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(
    default,
    rename_all = "camelCase",
    tag = "type",
    rename = "mode.changed"
)]
pub struct AgentEventModeChanged {
    pub provider: ProviderId,
    /// klein-kit session id (stable within a process; see `nativeSessionId` for resume).
    pub session_id: String,
    /// Turn the event belongs to, when it happened inside a turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    /// When the SDK observed the event (ms since epoch).
    pub timestamp: f64,
    /// The untouched native payload this event was derived from.
    /// Protocol fidelity contract: adapters must always populate this.
    #[serde(
        default,
        deserialize_with = "crate::json::even_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub raw: Option<Value>,
    /// Set when the event happened inside a subagent rather than the session's
    /// own agent; holds the `SubagentInfo.id` of the closest enclosing subagent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent_id: Option<String>,
    pub mode: PermissionMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub async_question: Option<PermissionRequest>,
}
fits! { AgentEventModeChanged, tags: [("type", &["mode.changed"])], needs: ["provider", "sessionId", "timestamp", "mode"], knows: ["provider", "sessionId", "turnId", "timestamp", "raw", "subagentId", "type", "mode", "asyncQuestion"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(
    default,
    rename_all = "camelCase",
    tag = "type",
    rename = "effort.changed"
)]
pub struct AgentEventEffortChanged {
    pub provider: ProviderId,
    /// klein-kit session id (stable within a process; see `nativeSessionId` for resume).
    pub session_id: String,
    /// Turn the event belongs to, when it happened inside a turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    /// When the SDK observed the event (ms since epoch).
    pub timestamp: f64,
    /// The untouched native payload this event was derived from.
    /// Protocol fidelity contract: adapters must always populate this.
    #[serde(
        default,
        deserialize_with = "crate::json::even_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub raw: Option<Value>,
    /// Set when the event happened inside a subagent rather than the session's
    /// own agent; holds the `SubagentInfo.id` of the closest enclosing subagent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent_id: Option<String>,
    pub effort: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub async_question: Option<PermissionRequest>,
}
fits! { AgentEventEffortChanged, tags: [("type", &["effort.changed"])], needs: ["provider", "sessionId", "timestamp", "effort"], knows: ["provider", "sessionId", "turnId", "timestamp", "raw", "subagentId", "type", "effort", "asyncQuestion"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(
    default,
    rename_all = "camelCase",
    tag = "type",
    rename = "model.changed"
)]
pub struct AgentEventModelChanged {
    pub provider: ProviderId,
    /// klein-kit session id (stable within a process; see `nativeSessionId` for resume).
    pub session_id: String,
    /// Turn the event belongs to, when it happened inside a turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    /// When the SDK observed the event (ms since epoch).
    pub timestamp: f64,
    /// The untouched native payload this event was derived from.
    /// Protocol fidelity contract: adapters must always populate this.
    #[serde(
        default,
        deserialize_with = "crate::json::even_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub raw: Option<Value>,
    /// Set when the event happened inside a subagent rather than the session's
    /// own agent; holds the `SubagentInfo.id` of the closest enclosing subagent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent_id: Option<String>,
    pub model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub async_question: Option<PermissionRequest>,
}
fits! { AgentEventModelChanged, tags: [("type", &["model.changed"])], needs: ["provider", "sessionId", "timestamp", "model"], knows: ["provider", "sessionId", "turnId", "timestamp", "raw", "subagentId", "type", "model", "asyncQuestion"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", tag = "type", rename = "notice")]
pub struct AgentEventNotice {
    pub provider: ProviderId,
    /// klein-kit session id (stable within a process; see `nativeSessionId` for resume).
    pub session_id: String,
    /// Turn the event belongs to, when it happened inside a turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    /// When the SDK observed the event (ms since epoch).
    pub timestamp: f64,
    /// The untouched native payload this event was derived from.
    /// Protocol fidelity contract: adapters must always populate this.
    #[serde(
        default,
        deserialize_with = "crate::json::even_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub raw: Option<Value>,
    /// Set when the event happened inside a subagent rather than the session's
    /// own agent; holds the `SubagentInfo.id` of the closest enclosing subagent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent_id: Option<String>,
    pub level: AgentEventNoticeLevel,
    pub message: String,
    /// A hosted thread switched agents in place. Attached clients keep their cursor.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handoff: Option<AgentEventNoticeHandoff>,
    /// Notices with the same key are one status that changes (e.g. retry
    /// progress): a newer one replaces the last instead of adding a row.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    /// Set when the notice says that one of the session's `mcpServers` didn't
    /// connect. Each session says so once, until the server connects or its
    /// problem changes; an app with many sessions can use this to say it once.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mcp: Option<McpServerProblem>,
    /// Set when the session goes on under another of the user's accounts: say which, and why.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_switch: Option<AccountSwitch>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub async_question: Option<PermissionRequest>,
}
fits! { AgentEventNotice, tags: [("type", &["notice"])], needs: ["provider", "sessionId", "timestamp", "level", "message"], knows: ["provider", "sessionId", "turnId", "timestamp", "raw", "subagentId", "type", "level", "message", "handoff", "key", "mcp", "accountSwitch", "asyncQuestion"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(
    default,
    rename_all = "camelCase",
    tag = "type",
    rename = "mcp.connected"
)]
pub struct AgentEventMcpConnected {
    pub provider: ProviderId,
    /// klein-kit session id (stable within a process; see `nativeSessionId` for resume).
    pub session_id: String,
    /// Turn the event belongs to, when it happened inside a turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    /// When the SDK observed the event (ms since epoch).
    pub timestamp: f64,
    /// The untouched native payload this event was derived from.
    /// Protocol fidelity contract: adapters must always populate this.
    #[serde(
        default,
        deserialize_with = "crate::json::even_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub raw: Option<Value>,
    /// Set when the event happened inside a subagent rather than the session's
    /// own agent; holds the `SubagentInfo.id` of the closest enclosing subagent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent_id: Option<String>,
    pub server: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account: Option<McpAccount>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub async_question: Option<PermissionRequest>,
}
fits! { AgentEventMcpConnected, tags: [("type", &["mcp.connected"])], needs: ["provider", "sessionId", "timestamp", "server"], knows: ["provider", "sessionId", "turnId", "timestamp", "raw", "subagentId", "type", "server", "account", "asyncQuestion"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", tag = "type", rename = "unknown")]
pub struct AgentEventUnknown {
    pub provider: ProviderId,
    /// klein-kit session id (stable within a process; see `nativeSessionId` for resume).
    pub session_id: String,
    /// Turn the event belongs to, when it happened inside a turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    /// When the SDK observed the event (ms since epoch).
    pub timestamp: f64,
    /// The untouched native payload this event was derived from.
    /// Protocol fidelity contract: adapters must always populate this.
    #[serde(
        default,
        deserialize_with = "crate::json::even_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub raw: Option<Value>,
    /// Set when the event happened inside a subagent rather than the session's
    /// own agent; holds the `SubagentInfo.id` of the closest enclosing subagent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub native_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub async_question: Option<PermissionRequest>,
}
fits! { AgentEventUnknown, tags: [("type", &["unknown"])], needs: ["provider", "sessionId", "timestamp"], knows: ["provider", "sessionId", "turnId", "timestamp", "raw", "subagentId", "type", "nativeType", "asyncQuestion"] }

words! {
    FileLinkAction {
        App = "app",
        Copy = "copy",
        Editor = "editor",
        Folder = "folder",
        Open = "open",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct InstallCliAnswer {
    /// "present": it was there already, as it should be.
    pub status: InstallCliAnswerStatus,
    /// Where `klein` is, as the user would write it.
    pub path: String,
    /// Terminals find it without anything more.
    pub on_path: bool,
    /// The startup file (or "your user PATH") that now puts its folder on PATH: new terminals find it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path_added_to: Option<String>,
    /// Another `klein` that comes first on PATH, and so is the one that runs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shadowed_by: Option<String>,
    pub message: String,
}

one_of! {
    MachineTerminalOpenParams {
        ConnectionId(MachineTerminalOpenParamsConnectionId),
        Target(MachineTerminalOpenParamsTarget),
    }
}
impl MachineTerminalOpenParams {
    pub fn cols(&self) -> Option<&f64> {
        match self {
            Self::ConnectionId(shape) => Some(&shape.cols),
            Self::Target(shape) => Some(&shape.cols),
            Self::Unknown(_) => None,
        }
    }
    pub fn rows(&self) -> Option<&f64> {
        match self {
            Self::ConnectionId(shape) => Some(&shape.rows),
            Self::Target(shape) => Some(&shape.rows),
            Self::Unknown(_) => None,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct MachineTerminalOpenParamsConnectionId {
    pub cols: f64,
    pub rows: f64,
    pub connection_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chat_id: Option<String>,
}
fits! { MachineTerminalOpenParamsConnectionId, tags: [], needs: ["cols", "rows", "connectionId"], knows: ["cols", "rows", "connectionId", "chatId"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct MachineTerminalOpenParamsTarget {
    pub cols: f64,
    pub rows: f64,
    pub target: DirTarget,
}
fits! { MachineTerminalOpenParamsTarget, tags: [], needs: ["cols", "rows", "target"], knows: ["cols", "rows", "target"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct MachineReviewResult {
    pub from: String,
    pub to: String,
    pub files: Vec<String>,
    pub conflicts: Vec<String>,
    pub patch: String,
    pub truncated: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub commits: Option<Vec<String>>,
    pub rows: Vec<FileDiff>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct MachineTerminalResizeParams {
    pub cols: f64,
    pub rows: f64,
    pub id: String,
}

// ---- computer/dist/bridge-protocol.d.ts ----

words! {
    /// Typed failures, each with an actionable message for the model. They reach
    /// the agent as a tool result with isError and text "`<CODE>`: `<message>`".
    ComputerErrorCode {
        BackgroundUnsupported = "BACKGROUND_UNSUPPORTED",
        StaleElement = "STALE_ELEMENT",
        AppDenied = "APP_DENIED",
        AppBlocked = "APP_BLOCKED",
        HandoffRequired = "HANDOFF_REQUIRED",
        StoppedByUser = "STOPPED_BY_USER",
        UserHasControl = "USER_HAS_CONTROL",
        MissingDependency = "MISSING_DEPENDENCY",
        KleinNotRunning = "KLEIN_NOT_RUNNING",
        DesktopLimit = "DESKTOP_LIMIT",
        DesktopPaused = "DESKTOP_PAUSED",
        NoSuchApp = "NO_SUCH_APP",
        NoSuchWindow = "NO_SUCH_WINDOW",
        InvalidArgument = "INVALID_ARGUMENT",
        UnknownTool = "UNKNOWN_TOOL",
        Unauthorized = "UNAUTHORIZED",
        Disabled = "DISABLED",
        ReadOnly = "READ_ONLY",
        Timeout = "TIMEOUT",
        AppSuspended = "APP_SUSPENDED",
        PermissionRequired = "PERMISSION_REQUIRED",
        BrowserNotConnected = "BROWSER_NOT_CONNECTED",
        NoSuchTab = "NO_SUCH_TAB",
        SiteDenied = "SITE_DENIED",
        NotAllowedYet = "NOT_ALLOWED_YET",
        SiteBlocked = "SITE_BLOCKED",
        Failed = "FAILED",
    }
}

// ---- computer/dist/browser-hub.d.ts ----

/// A browser with the extension, as Settings shows it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct BrowserConnection {
    pub id: f64,
    /// "Chromium", "Google Chrome", "Brave"...
    pub browser: String,
    /// The extension's version.
    pub version: String,
    pub protocol: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user_agent: Option<String>,
    /// When it connected (ms since the epoch).
    pub since: f64,
}

// ---- computer/dist/browser-install.d.ts ----

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct BrowserSetup {
    /// Browsers with a profile here, and whether the host is set up for each.
    pub browsers: Vec<BrowserSetupBrowser>,
    /// The folder to load in the browser (Load unpacked), once copied.
    pub extension_dir: String,
    /// The extension copy's version, once copied.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extension_version: Option<String>,
    /// Whether the host is set up for any browser.
    pub set_up: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct BrowserSetupBrowser {
    pub id: String,
    pub name: String,
    pub command: String,
    pub installed: bool,
}

// ---- computer/dist/browser-sites.d.ts ----

words! {
    BrowserSiteAccess {
        Allow = "allow",
        Never = "never",
    }
}

// ---- computer/dist/deps.d.ts ----

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ComputerSupport {
    /// The agent desktop can run at all (Linux, Hyprland ≥ 0.56 running, dbus-daemon, setpriv or klein-nnp).
    pub available: bool,
    /// Why not, in one sentence for the settings page.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host_version: Option<String>,
    pub dependencies: Vec<DependencyStatus>,
    /// macOS: the helper (Klein Computer.app) and its permissions, which
    /// stand in for the dependencies there. Absent on Linux.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub macos: Option<ComputerSupportMacos>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct DependencyStatus {
    pub id: DependencyId,
    pub label: String,
    pub found: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    /// Version or the reason it is unusable.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    /// What stops working without it.
    pub needed: String,
    /// e.g. "sudo pacman -S grim"; absent for things only reinstalling Klein fixes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub install: Option<String>,
}

words! {
    DependencyId {
        Hyprland = "hyprland",
        Grim = "grim",
        Wtype = "wtype",
        WlClipboard = "wl-clipboard",
        Dbus = "dbus",
        Setpriv = "setpriv",
        AtSpi2Core = "at-spi2-core",
        PythonGobject = "python-gobject",
        KleinInput = "klein-input",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ComputerSupportMacos {
    /// This build has the helper.
    pub helper: bool,
    pub accessibility: bool,
    pub screen_recording: bool,
    /// The helper's version.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
}

// ---- computer/dist/input.d.ts ----

words! {
    PointerButton {
        Left = "left",
        Right = "right",
        Middle = "middle",
        Back = "back",
        Forward = "forward",
    }
}

/// A key press as the browser reports it (KeyboardEvent.key, .code and its modifiers).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct DomKey {
    pub key: String,
    /// The physical key ("Digit1", "KeyA"), for a chord whose key is no keysym (Ctrl+Shift+1 reports "!").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ctrl: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alt: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shift: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub meta: Option<bool>,
}

// ---- computer/dist/log.d.ts ----

/// One tool call, as the pane's action log shows it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ComputerAction {
    pub chat_id: String,
    /// When the call started (ms since the epoch).
    pub at: f64,
    pub tool: String,
    /// What happened, as a sentence.
    pub text: String,
    pub ok: bool,
    /// The user or a rule said no (shown in amber).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refused: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<ComputerErrorCode>,
    pub ms: f64,
    /// Where on the agent desktop it acted, in desktop pixels (a click, a scroll, a drag's end).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub point: Option<ComputerActionPoint>,
    /// What it acted on, in desktop pixels: the window (an element, once element actions arrive).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rect: Option<ComputerActionRect>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ComputerActionPoint {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ComputerActionRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

// ---- computer/dist/risk.d.ts ----

words! {
    RiskCategory {
        Delete = "delete",
        Send = "send",
        Pay = "pay",
        Submit = "submit",
        Install = "install",
        Settings = "settings",
        Credentials = "credentials",
        Other = "other",
    }
}

words! {
    /// When confirm_action shows a card: for every risky step, only for those the
    /// user's request doesn't cover, or not at all.
    ConfirmRisky {
        Always = "always",
        Uncovered = "uncovered",
        Never = "never",
    }
}

// ---- computer/dist/service.d.ts ----

one_of! {
    /// Something only the user can decide, shown as a card in the chat; the tool call waits for it.
    ServicePrompt {
        Access(ServicePromptAccess),
        Action(ServicePromptAction),
        Handoff(ServicePromptHandoff),
        Site(ServicePromptSite),
        Enable(ServicePromptEnable),
    }
}
impl ServicePrompt {
    pub fn id(&self) -> Option<&String> {
        match self {
            Self::Access(shape) => Some(&shape.id),
            Self::Action(shape) => Some(&shape.id),
            Self::Handoff(shape) => Some(&shape.id),
            Self::Site(shape) => Some(&shape.id),
            Self::Enable(shape) => Some(&shape.id),
            Self::Unknown(_) => None,
        }
    }
    pub fn chat_id(&self) -> Option<&String> {
        match self {
            Self::Access(shape) => Some(&shape.chat_id),
            Self::Action(shape) => Some(&shape.chat_id),
            Self::Handoff(shape) => Some(&shape.chat_id),
            Self::Site(shape) => Some(&shape.chat_id),
            Self::Enable(shape) => Some(&shape.chat_id),
            Self::Unknown(_) => None,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", tag = "kind", rename = "access")]
pub struct ServicePromptAccess {
    pub id: String,
    pub chat_id: String,
    pub app: PromptApp,
    pub scope: AccessScope,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub persistable: Option<bool>,
    /// "macos": the user's own Mac app, used in the background through the helper.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platform: Option<ServicePromptAccessPlatform>,
}
fits! { ServicePromptAccess, tags: [("kind", &["access"])], needs: ["id", "chatId", "app", "scope"], knows: ["id", "chatId", "kind", "app", "scope", "warning", "detail", "persistable", "platform"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct PromptApp {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", tag = "kind", rename = "action")]
pub struct ServicePromptAction {
    pub id: String,
    pub chat_id: String,
    pub category: RiskCategory,
    pub summary: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app: Option<PromptApp>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tab: Option<PromptTab>,
}
fits! { ServicePromptAction, tags: [("kind", &["action"])], needs: ["id", "chatId", "category", "summary"], knows: ["id", "chatId", "kind", "category", "summary", "app", "preview", "tab"] }

/// One of the agent's tabs in the user's browser, as a card shows it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct PromptTab {
    /// "t1234"
    pub id: String,
    pub url: String,
    pub title: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", tag = "kind", rename = "handoff")]
pub struct ServicePromptHandoff {
    pub id: String,
    pub chat_id: String,
    pub reason: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app: Option<PromptApp>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tab: Option<PromptTab>,
}
fits! { ServicePromptHandoff, tags: [("kind", &["handoff"])], needs: ["id", "chatId", "reason"], knows: ["id", "chatId", "kind", "reason", "app", "preview", "tab"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", tag = "kind", rename = "site")]
pub struct ServicePromptSite {
    pub id: String,
    pub chat_id: String,
    pub site: String,
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
}
fits! { ServicePromptSite, tags: [("kind", &["site"])], needs: ["id", "chatId", "site", "url"], knows: ["id", "chatId", "kind", "site", "url", "title"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", tag = "kind", rename = "enable")]
pub struct ServicePromptEnable {
    pub id: String,
    pub chat_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platform: Option<ServicePromptEnablePlatform>,
}
fits! { ServicePromptEnable, tags: [("kind", &["enable"])], needs: ["id", "chatId"], knows: ["id", "chatId", "kind", "platform"] }

words! {
    ServicePromptEnablePlatform {
        Macos = "macos",
        Browser = "browser",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ComputerState {
    /// Stopped for every chat until Resume.
    pub paused: bool,
    pub chats: Vec<ChatComputerState>,
    /// macOS: apps Klein stopped acting on because an action took the user's
    /// focus, until the user resumes them (helpers before protocol 2 only).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub suspended: Option<Vec<SuspendedApp>>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ChatComputerState {
    /// Actual socket address of a paired client using this desktop.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paired_from: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paired_read_only: Option<bool>,
    /// The paired operator has an active, explicitly approved live view.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paired_viewing: Option<bool>,
    /// Desktops attached from this chat. Previews never travel in state.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paired_targets: Option<Vec<ChatComputerStatePairedTarget>>,
    pub chat_id: String,
    /// Computer use is stopped for this chat (or for all).
    pub stopped: bool,
    /// The user paused this chat's agent: its next call waits until they resume it.
    pub paused: bool,
    /// Who drives the agent desktop: the agent, or the user, who took it over
    /// in Klein or popped it out onto their screen.
    pub control: ChatComputerStateControl,
    /// A tool call is running.
    pub busy: bool,
    /// A card waits for the user.
    pub waiting: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub desktop: Option<ChatComputerStateDesktop>,
    /// The last thing the agent did, in a few words ("Clicked in Chromium").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_action: Option<String>,
    /// The agent has used the user's browser (the Klein extension) in this chat.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub browser: Option<bool>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ChatComputerStatePairedTarget {
    pub id: String,
    pub label: String,
    pub approved: bool,
    pub busy: bool,
    pub tool: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_at: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub desktop: Option<bool>,
}

words! {
    ChatComputerStateControl {
        Agent = "agent",
        User = "user",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ChatComputerStateDesktop {
    pub id: String,
    pub size: String,
    pub width: f64,
    pub height: f64,
    pub windows: Vec<ComputerWindowState>,
    /// The user's workspace it is popped out to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub popped_out: Option<f64>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ComputerWindowState {
    pub window: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app: Option<String>,
    pub title: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SuspendedApp {
    pub pid: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app_id: Option<String>,
    /// The app's name, when Klein has seen its windows.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub reason: String,
}

words! {
    /// deny, or: allow (once), chat (for this chat), always (saved), done (handed back).
    PromptAnswer {
        Deny = "deny",
        Allow = "allow",
        Chat = "chat",
        Always = "always",
        Done = "done",
    }
}

// ---- computer/dist/settings.d.ts ----

words! {
    /// Apps the agent runs on its own desktop, or windows the user already has open. Granted separately.
    AccessScope {
        Agent = "agent",
        User = "user",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ComputerSettings {
    /// "Let agents use this computer": off until the user turns it on.
    pub enabled: bool,
    /// Offer this desktop to paired clients. Every connection needs local consent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allow_paired: Option<bool>,
    pub desktop_size: DesktopSizeSetting,
    /// Agent desktops running at once, across chats. Klein decides; not saved.
    pub max_desktops: f64,
    /// Stop an agent desktop after this many idle minutes (0: never). Klein decides; not saved.
    pub idle_minutes: f64,
    /// Keyed by app id (the desktop entry id, e.g. "chromium" or "org.gnome.Nautilus").
    pub apps: Map<AppAccessSetting>,
    /// Warn-gated: a terminal is equivalent to shell access.
    pub allow_terminals: bool,
    /// Warn-gated: a file manager can move and delete any of your files.
    pub allow_file_managers: bool,
    /// Warn-gated: system settings can change your network, displays and accounts.
    pub allow_system_settings: bool,
    /// When a risky step (sending, deleting, installing, changing settings)
    /// shows a card: "uncovered" asks unless what the user asked for in the chat
    /// covers it, "always" asks every time, "never" doesn't. Payments and final
    /// submissions ask every time, whatever this says.
    pub confirm_risky: ConfirmRisky,
    /// Pop out moves an agent desktop onto this workspace of the user's (1-10)
    /// so they can use it with their own mouse and keyboard; null until they
    /// pick one. Never chosen for them: it puts a window on their screen.
    pub watch_workspace: Option<f64>,
    /// Open the Computer pane when an agent starts using the computer in a turn.
    pub auto_open_pane: bool,
    /// While a special workspace (a scratchpad) is open, an agent desktop that
    /// is in use waits on a hidden regular workspace, where it keeps drawing but
    /// cycling workspaces can show it for a moment. Off until the user turns it
    /// on: agent desktops pause meanwhile (see AgentDesktop.keepDrawing).
    pub draw_while_special_open: bool,
    /// Experimental (Linux): Klein's Hyprland plugin, klein-hypr, for clicks,
    /// scrolls and keys in the user's own windows without their cursor or
    /// focus. Off until the user turns it on: a plugin runs inside their
    /// compositor, where a bug can end the session.
    pub window_plugin: bool,
    /// Websites agents may use in the user's own browser (the Klein extension),
    /// keyed by host name without "www." and covering its subdomains. A site
    /// with no entry asks the first time in each chat.
    pub sites: Map<BrowserSiteAccess>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct AppAccessSetting {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<AppAccess>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user: Option<AppAccess>,
}

words! {
    /// Per app and target: ask the first time in each chat, always allow, or never.
    AppAccess {
        Ask = "ask",
        Allow = "allow",
        Never = "never",
    }
}

words! {
    /// Apps whose class makes them riskier: the user is asked in every chat.
    AppClass {
        Terminal = "terminal",
        FileManager = "file-manager",
        SystemSettings = "system-settings",
    }
}

// ---- core/dist/account-identity.d.ts ----

/// An account and how it stands now.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ProviderAccountStatus {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub signed_in: Option<bool>,
    /// Its usage limit is reached: when Klein tries it again, in ms.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limited_until: Option<f64>,
    /// Sessions start on this one unless they are given another.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preferred: Option<bool>,
    /// "default" for the CLI's own sign-in, which every provider has one of.
    pub id: String,
    pub provider: ProviderId,
    /// What to call it: its label, else the address it is signed in with.
    pub name: String,
    /// The user's own word for it, such as "Work".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    /// The address it was last seen signed in with.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub email: Option<String>,
    pub enabled: bool,
    /// A command to sign into an isolated CLI profile. Contains no credentials.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub login_command: Option<String>,
}

// ---- core/dist/accounts.d.ts ----

words! {
    /// What happens once an account is used up: the next one takes over, or the turn stops and the user says with which to go on.
    AccountSwitching {
        Automatic = "automatic",
        Manual = "manual",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct AddProviderAccount {
    pub provider: ProviderId,
    /// The label. Left out, the account goes by its address once it is signed in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// Advanced: account-specific credential environment, never returned by listProviderAccounts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub env: Option<Map<String>>,
    /// False keeps it out of use until updateProviderAccount() enables it, e.g. once its sign-in finished.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enabled: Option<bool>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ProviderAccountChange {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enabled: Option<bool>,
    /// An empty one takes the label away.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub email: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ProviderAccount {
    /// "default" for the CLI's own sign-in, which every provider has one of.
    pub id: String,
    pub provider: ProviderId,
    /// What to call it: its label, else the address it is signed in with.
    pub name: String,
    /// The user's own word for it, such as "Work".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    /// The address it was last seen signed in with.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub email: Option<String>,
    pub enabled: bool,
    /// A command to sign into an isolated CLI profile. Contains no credentials.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub login_command: Option<String>,
}

// ---- core/dist/types/events.d.ts ----

words! {
    /// Broad classification of a tool invocation; `name` keeps the native name.
    ToolKind {
        Shell = "shell",
        FileRead = "file_read",
        FileEdit = "file_edit",
        Search = "search",
        Web = "web",
        Mcp = "mcp",
        Task = "task",
        Other = "other",
    }
}

/// Several agents a provider runs as one piece of work. Every provider's own
/// form of it arrives the same way: a subagent of kind "workflow", whose agents
/// are subagents started with its id as their `subagentId`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct WorkflowInfo {
    /// A Claude Code workflow script, an Antigravity swarm, or the agents Codex delegates to at Ultra effort.
    pub r#type: WorkflowInfoType,
    /// The phases it declared, in order. Absent where the provider has none (swarms and Ultra).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub phases: Option<Vec<WorkflowPhase>>,
}

words! {
    WorkflowInfoType {
        Workflow = "workflow",
        Swarm = "swarm",
        Ultra = "ultra",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct WorkflowPhase {
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

words! {
    ChecklistItemStatus {
        Pending = "pending",
        InProgress = "in_progress",
        Completed = "completed",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct FileChange {
    pub path: String,
    pub kind: FileChangeKind,
    /// Unified diff when the protocol provides one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub diff: Option<String>,
    /// For renames.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from_path: Option<String>,
}

words! {
    FileChangeKind {
        Create = "create",
        Modify = "modify",
        Delete = "delete",
        Rename = "rename",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct TimelineItemNoticeAccountSwitchFrom {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct TimelineItemNoticeAccountSwitchTo {
    pub id: String,
    pub name: String,
}

words! {
    TimelineItemNoticeAccountSwitchReason {
        Limit = "limit",
        SignedOut = "signed-out",
        Chosen = "chosen",
    }
}

/// One provider rate-limit window, normalized. Values are as reported.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct RateLimit {
    /// Window identity (e.g. "primary", "secondary").
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub used_percent: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub window_minutes: Option<f64>,
    /// When the window resets, in the provider's own clock/units.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resets_at: Option<f64>,
}

one_of! {
    /// The normalized event stream. Every variant carries `raw` with the native
    /// payload; nothing the backend says is dropped — anything that doesn't map
    /// onto a variant below is surfaced as `{ type: "unknown" }`.
    AgentEvent {
        SessionStarted(AgentEventSessionStarted),
        SessionEnded(AgentEventSessionEnded),
        SessionError(AgentEventSessionError),
        TurnStarted(AgentEventTurnStarted),
        TurnQueued(AgentEventTurnQueued),
        TurnCompleted(AgentEventTurnCompleted),
        TurnFailed(AgentEventTurnFailed),
        TurnSteered(AgentEventTurnSteered),
        MessageDelta(AgentEventMessageDelta),
        MessageCompleted(AgentEventMessageCompleted),
        ReasoningStarted(AgentEventReasoningStarted),
        ReasoningDelta(AgentEventReasoningDelta),
        ReasoningCompleted(AgentEventReasoningCompleted),
        TurnDiff(AgentEventTurnDiff),
        LimitsUpdated(AgentEventLimitsUpdated),
        ChecklistUpdated(AgentEventChecklistUpdated),
        ToolStarted(AgentEventToolStarted),
        ToolOutput(AgentEventToolOutput),
        ToolCompleted(AgentEventToolCompleted),
        FileChanged(AgentEventFileChanged),
        PermissionRequested(AgentEventPermissionRequested),
        PermissionResolved(AgentEventPermissionResolved),
        UsageUpdated(AgentEventUsageUpdated),
        SubagentStarted(AgentEventSubagentStarted),
        SubagentUpdated(AgentEventSubagentUpdated),
        WorkflowMessage(AgentEventWorkflowMessage),
        SubagentCompleted(AgentEventSubagentCompleted),
        ModeChanged(AgentEventModeChanged),
        EffortChanged(AgentEventEffortChanged),
        ModelChanged(AgentEventModelChanged),
        Notice(AgentEventNotice),
        McpConnected(AgentEventMcpConnected),
        UnknownShape(AgentEventUnknown),
    }
}
impl AgentEvent {
    pub fn provider(&self) -> Option<&ProviderId> {
        match self {
            Self::SessionStarted(shape) => Some(&shape.provider),
            Self::SessionEnded(shape) => Some(&shape.provider),
            Self::SessionError(shape) => Some(&shape.provider),
            Self::TurnStarted(shape) => Some(&shape.provider),
            Self::TurnQueued(shape) => Some(&shape.provider),
            Self::TurnCompleted(shape) => Some(&shape.provider),
            Self::TurnFailed(shape) => Some(&shape.provider),
            Self::TurnSteered(shape) => Some(&shape.provider),
            Self::MessageDelta(shape) => Some(&shape.provider),
            Self::MessageCompleted(shape) => Some(&shape.provider),
            Self::ReasoningStarted(shape) => Some(&shape.provider),
            Self::ReasoningDelta(shape) => Some(&shape.provider),
            Self::ReasoningCompleted(shape) => Some(&shape.provider),
            Self::TurnDiff(shape) => Some(&shape.provider),
            Self::LimitsUpdated(shape) => Some(&shape.provider),
            Self::ChecklistUpdated(shape) => Some(&shape.provider),
            Self::ToolStarted(shape) => Some(&shape.provider),
            Self::ToolOutput(shape) => Some(&shape.provider),
            Self::ToolCompleted(shape) => Some(&shape.provider),
            Self::FileChanged(shape) => Some(&shape.provider),
            Self::PermissionRequested(shape) => Some(&shape.provider),
            Self::PermissionResolved(shape) => Some(&shape.provider),
            Self::UsageUpdated(shape) => Some(&shape.provider),
            Self::SubagentStarted(shape) => Some(&shape.provider),
            Self::SubagentUpdated(shape) => Some(&shape.provider),
            Self::WorkflowMessage(shape) => Some(&shape.provider),
            Self::SubagentCompleted(shape) => Some(&shape.provider),
            Self::ModeChanged(shape) => Some(&shape.provider),
            Self::EffortChanged(shape) => Some(&shape.provider),
            Self::ModelChanged(shape) => Some(&shape.provider),
            Self::Notice(shape) => Some(&shape.provider),
            Self::McpConnected(shape) => Some(&shape.provider),
            Self::UnknownShape(shape) => Some(&shape.provider),
            Self::Unknown(_) => None,
        }
    }
    /// klein-kit session id (stable within a process; see `nativeSessionId` for resume).
    pub fn session_id(&self) -> Option<&String> {
        match self {
            Self::SessionStarted(shape) => Some(&shape.session_id),
            Self::SessionEnded(shape) => Some(&shape.session_id),
            Self::SessionError(shape) => Some(&shape.session_id),
            Self::TurnStarted(shape) => Some(&shape.session_id),
            Self::TurnQueued(shape) => Some(&shape.session_id),
            Self::TurnCompleted(shape) => Some(&shape.session_id),
            Self::TurnFailed(shape) => Some(&shape.session_id),
            Self::TurnSteered(shape) => Some(&shape.session_id),
            Self::MessageDelta(shape) => Some(&shape.session_id),
            Self::MessageCompleted(shape) => Some(&shape.session_id),
            Self::ReasoningStarted(shape) => Some(&shape.session_id),
            Self::ReasoningDelta(shape) => Some(&shape.session_id),
            Self::ReasoningCompleted(shape) => Some(&shape.session_id),
            Self::TurnDiff(shape) => Some(&shape.session_id),
            Self::LimitsUpdated(shape) => Some(&shape.session_id),
            Self::ChecklistUpdated(shape) => Some(&shape.session_id),
            Self::ToolStarted(shape) => Some(&shape.session_id),
            Self::ToolOutput(shape) => Some(&shape.session_id),
            Self::ToolCompleted(shape) => Some(&shape.session_id),
            Self::FileChanged(shape) => Some(&shape.session_id),
            Self::PermissionRequested(shape) => Some(&shape.session_id),
            Self::PermissionResolved(shape) => Some(&shape.session_id),
            Self::UsageUpdated(shape) => Some(&shape.session_id),
            Self::SubagentStarted(shape) => Some(&shape.session_id),
            Self::SubagentUpdated(shape) => Some(&shape.session_id),
            Self::WorkflowMessage(shape) => Some(&shape.session_id),
            Self::SubagentCompleted(shape) => Some(&shape.session_id),
            Self::ModeChanged(shape) => Some(&shape.session_id),
            Self::EffortChanged(shape) => Some(&shape.session_id),
            Self::ModelChanged(shape) => Some(&shape.session_id),
            Self::Notice(shape) => Some(&shape.session_id),
            Self::McpConnected(shape) => Some(&shape.session_id),
            Self::UnknownShape(shape) => Some(&shape.session_id),
            Self::Unknown(_) => None,
        }
    }
    /// Turn the event belongs to, when it happened inside a turn.
    pub fn turn_id(&self) -> Option<&String> {
        match self {
            Self::SessionStarted(shape) => shape.turn_id.as_ref(),
            Self::SessionEnded(shape) => shape.turn_id.as_ref(),
            Self::SessionError(shape) => shape.turn_id.as_ref(),
            Self::TurnStarted(shape) => shape.turn_id.as_ref(),
            Self::TurnQueued(shape) => shape.turn_id.as_ref(),
            Self::TurnCompleted(shape) => shape.turn_id.as_ref(),
            Self::TurnFailed(shape) => shape.turn_id.as_ref(),
            Self::TurnSteered(shape) => shape.turn_id.as_ref(),
            Self::MessageDelta(shape) => shape.turn_id.as_ref(),
            Self::MessageCompleted(shape) => shape.turn_id.as_ref(),
            Self::ReasoningStarted(shape) => shape.turn_id.as_ref(),
            Self::ReasoningDelta(shape) => shape.turn_id.as_ref(),
            Self::ReasoningCompleted(shape) => shape.turn_id.as_ref(),
            Self::TurnDiff(shape) => shape.turn_id.as_ref(),
            Self::LimitsUpdated(shape) => shape.turn_id.as_ref(),
            Self::ChecklistUpdated(shape) => shape.turn_id.as_ref(),
            Self::ToolStarted(shape) => shape.turn_id.as_ref(),
            Self::ToolOutput(shape) => shape.turn_id.as_ref(),
            Self::ToolCompleted(shape) => shape.turn_id.as_ref(),
            Self::FileChanged(shape) => shape.turn_id.as_ref(),
            Self::PermissionRequested(shape) => shape.turn_id.as_ref(),
            Self::PermissionResolved(shape) => shape.turn_id.as_ref(),
            Self::UsageUpdated(shape) => shape.turn_id.as_ref(),
            Self::SubagentStarted(shape) => shape.turn_id.as_ref(),
            Self::SubagentUpdated(shape) => shape.turn_id.as_ref(),
            Self::WorkflowMessage(shape) => shape.turn_id.as_ref(),
            Self::SubagentCompleted(shape) => shape.turn_id.as_ref(),
            Self::ModeChanged(shape) => shape.turn_id.as_ref(),
            Self::EffortChanged(shape) => shape.turn_id.as_ref(),
            Self::ModelChanged(shape) => shape.turn_id.as_ref(),
            Self::Notice(shape) => shape.turn_id.as_ref(),
            Self::McpConnected(shape) => shape.turn_id.as_ref(),
            Self::UnknownShape(shape) => shape.turn_id.as_ref(),
            Self::Unknown(_) => None,
        }
    }
    /// When the SDK observed the event (ms since epoch).
    pub fn timestamp(&self) -> Option<&f64> {
        match self {
            Self::SessionStarted(shape) => Some(&shape.timestamp),
            Self::SessionEnded(shape) => Some(&shape.timestamp),
            Self::SessionError(shape) => Some(&shape.timestamp),
            Self::TurnStarted(shape) => Some(&shape.timestamp),
            Self::TurnQueued(shape) => Some(&shape.timestamp),
            Self::TurnCompleted(shape) => Some(&shape.timestamp),
            Self::TurnFailed(shape) => Some(&shape.timestamp),
            Self::TurnSteered(shape) => Some(&shape.timestamp),
            Self::MessageDelta(shape) => Some(&shape.timestamp),
            Self::MessageCompleted(shape) => Some(&shape.timestamp),
            Self::ReasoningStarted(shape) => Some(&shape.timestamp),
            Self::ReasoningDelta(shape) => Some(&shape.timestamp),
            Self::ReasoningCompleted(shape) => Some(&shape.timestamp),
            Self::TurnDiff(shape) => Some(&shape.timestamp),
            Self::LimitsUpdated(shape) => Some(&shape.timestamp),
            Self::ChecklistUpdated(shape) => Some(&shape.timestamp),
            Self::ToolStarted(shape) => Some(&shape.timestamp),
            Self::ToolOutput(shape) => Some(&shape.timestamp),
            Self::ToolCompleted(shape) => Some(&shape.timestamp),
            Self::FileChanged(shape) => Some(&shape.timestamp),
            Self::PermissionRequested(shape) => Some(&shape.timestamp),
            Self::PermissionResolved(shape) => Some(&shape.timestamp),
            Self::UsageUpdated(shape) => Some(&shape.timestamp),
            Self::SubagentStarted(shape) => Some(&shape.timestamp),
            Self::SubagentUpdated(shape) => Some(&shape.timestamp),
            Self::WorkflowMessage(shape) => Some(&shape.timestamp),
            Self::SubagentCompleted(shape) => Some(&shape.timestamp),
            Self::ModeChanged(shape) => Some(&shape.timestamp),
            Self::EffortChanged(shape) => Some(&shape.timestamp),
            Self::ModelChanged(shape) => Some(&shape.timestamp),
            Self::Notice(shape) => Some(&shape.timestamp),
            Self::McpConnected(shape) => Some(&shape.timestamp),
            Self::UnknownShape(shape) => Some(&shape.timestamp),
            Self::Unknown(_) => None,
        }
    }
    /// The untouched native payload this event was derived from.
    /// Protocol fidelity contract: adapters must always populate this.
    pub fn raw(&self) -> Option<&Value> {
        match self {
            Self::SessionStarted(shape) => shape.raw.as_ref(),
            Self::SessionEnded(shape) => shape.raw.as_ref(),
            Self::SessionError(shape) => shape.raw.as_ref(),
            Self::TurnStarted(shape) => shape.raw.as_ref(),
            Self::TurnQueued(shape) => shape.raw.as_ref(),
            Self::TurnCompleted(shape) => shape.raw.as_ref(),
            Self::TurnFailed(shape) => shape.raw.as_ref(),
            Self::TurnSteered(shape) => shape.raw.as_ref(),
            Self::MessageDelta(shape) => shape.raw.as_ref(),
            Self::MessageCompleted(shape) => shape.raw.as_ref(),
            Self::ReasoningStarted(shape) => shape.raw.as_ref(),
            Self::ReasoningDelta(shape) => shape.raw.as_ref(),
            Self::ReasoningCompleted(shape) => shape.raw.as_ref(),
            Self::TurnDiff(shape) => shape.raw.as_ref(),
            Self::LimitsUpdated(shape) => shape.raw.as_ref(),
            Self::ChecklistUpdated(shape) => shape.raw.as_ref(),
            Self::ToolStarted(shape) => shape.raw.as_ref(),
            Self::ToolOutput(shape) => shape.raw.as_ref(),
            Self::ToolCompleted(shape) => shape.raw.as_ref(),
            Self::FileChanged(shape) => shape.raw.as_ref(),
            Self::PermissionRequested(shape) => shape.raw.as_ref(),
            Self::PermissionResolved(shape) => shape.raw.as_ref(),
            Self::UsageUpdated(shape) => shape.raw.as_ref(),
            Self::SubagentStarted(shape) => shape.raw.as_ref(),
            Self::SubagentUpdated(shape) => shape.raw.as_ref(),
            Self::WorkflowMessage(shape) => shape.raw.as_ref(),
            Self::SubagentCompleted(shape) => shape.raw.as_ref(),
            Self::ModeChanged(shape) => shape.raw.as_ref(),
            Self::EffortChanged(shape) => shape.raw.as_ref(),
            Self::ModelChanged(shape) => shape.raw.as_ref(),
            Self::Notice(shape) => shape.raw.as_ref(),
            Self::McpConnected(shape) => shape.raw.as_ref(),
            Self::UnknownShape(shape) => shape.raw.as_ref(),
            Self::Unknown(_) => None,
        }
    }
    /// Set when the event happened inside a subagent rather than the session's
    /// own agent; holds the `SubagentInfo.id` of the closest enclosing subagent.
    pub fn subagent_id(&self) -> Option<&String> {
        match self {
            Self::SessionStarted(shape) => shape.subagent_id.as_ref(),
            Self::SessionEnded(shape) => shape.subagent_id.as_ref(),
            Self::SessionError(shape) => shape.subagent_id.as_ref(),
            Self::TurnStarted(shape) => shape.subagent_id.as_ref(),
            Self::TurnQueued(shape) => shape.subagent_id.as_ref(),
            Self::TurnCompleted(shape) => shape.subagent_id.as_ref(),
            Self::TurnFailed(shape) => shape.subagent_id.as_ref(),
            Self::TurnSteered(shape) => shape.subagent_id.as_ref(),
            Self::MessageDelta(shape) => shape.subagent_id.as_ref(),
            Self::MessageCompleted(shape) => shape.subagent_id.as_ref(),
            Self::ReasoningStarted(shape) => shape.subagent_id.as_ref(),
            Self::ReasoningDelta(shape) => shape.subagent_id.as_ref(),
            Self::ReasoningCompleted(shape) => shape.subagent_id.as_ref(),
            Self::TurnDiff(shape) => shape.subagent_id.as_ref(),
            Self::LimitsUpdated(shape) => shape.subagent_id.as_ref(),
            Self::ChecklistUpdated(shape) => shape.subagent_id.as_ref(),
            Self::ToolStarted(shape) => shape.subagent_id.as_ref(),
            Self::ToolOutput(shape) => shape.subagent_id.as_ref(),
            Self::ToolCompleted(shape) => shape.subagent_id.as_ref(),
            Self::FileChanged(shape) => shape.subagent_id.as_ref(),
            Self::PermissionRequested(shape) => shape.subagent_id.as_ref(),
            Self::PermissionResolved(shape) => shape.subagent_id.as_ref(),
            Self::UsageUpdated(shape) => shape.subagent_id.as_ref(),
            Self::SubagentStarted(shape) => shape.subagent_id.as_ref(),
            Self::SubagentUpdated(shape) => shape.subagent_id.as_ref(),
            Self::WorkflowMessage(shape) => shape.subagent_id.as_ref(),
            Self::SubagentCompleted(shape) => shape.subagent_id.as_ref(),
            Self::ModeChanged(shape) => shape.subagent_id.as_ref(),
            Self::EffortChanged(shape) => shape.subagent_id.as_ref(),
            Self::ModelChanged(shape) => shape.subagent_id.as_ref(),
            Self::Notice(shape) => shape.subagent_id.as_ref(),
            Self::McpConnected(shape) => shape.subagent_id.as_ref(),
            Self::UnknownShape(shape) => shape.subagent_id.as_ref(),
            Self::Unknown(_) => None,
        }
    }
    pub fn async_question(&self) -> Option<&PermissionRequest> {
        match self {
            Self::SessionStarted(shape) => shape.async_question.as_ref(),
            Self::SessionEnded(shape) => shape.async_question.as_ref(),
            Self::SessionError(shape) => shape.async_question.as_ref(),
            Self::TurnStarted(shape) => shape.async_question.as_ref(),
            Self::TurnQueued(shape) => shape.async_question.as_ref(),
            Self::TurnCompleted(shape) => shape.async_question.as_ref(),
            Self::TurnFailed(shape) => shape.async_question.as_ref(),
            Self::TurnSteered(shape) => shape.async_question.as_ref(),
            Self::MessageDelta(shape) => shape.async_question.as_ref(),
            Self::MessageCompleted(shape) => shape.async_question.as_ref(),
            Self::ReasoningStarted(shape) => shape.async_question.as_ref(),
            Self::ReasoningDelta(shape) => shape.async_question.as_ref(),
            Self::ReasoningCompleted(shape) => shape.async_question.as_ref(),
            Self::TurnDiff(shape) => shape.async_question.as_ref(),
            Self::LimitsUpdated(shape) => shape.async_question.as_ref(),
            Self::ChecklistUpdated(shape) => shape.async_question.as_ref(),
            Self::ToolStarted(shape) => shape.async_question.as_ref(),
            Self::ToolOutput(shape) => shape.async_question.as_ref(),
            Self::ToolCompleted(shape) => shape.async_question.as_ref(),
            Self::FileChanged(shape) => shape.async_question.as_ref(),
            Self::PermissionRequested(shape) => shape.async_question.as_ref(),
            Self::PermissionResolved(shape) => shape.async_question.as_ref(),
            Self::UsageUpdated(shape) => shape.async_question.as_ref(),
            Self::SubagentStarted(shape) => shape.async_question.as_ref(),
            Self::SubagentUpdated(shape) => shape.async_question.as_ref(),
            Self::WorkflowMessage(shape) => shape.async_question.as_ref(),
            Self::SubagentCompleted(shape) => shape.async_question.as_ref(),
            Self::ModeChanged(shape) => shape.async_question.as_ref(),
            Self::EffortChanged(shape) => shape.async_question.as_ref(),
            Self::ModelChanged(shape) => shape.async_question.as_ref(),
            Self::Notice(shape) => shape.async_question.as_ref(),
            Self::McpConnected(shape) => shape.async_question.as_ref(),
            Self::UnknownShape(shape) => shape.async_question.as_ref(),
            Self::Unknown(_) => None,
        }
    }
}

words! {
    AgentEventSessionEndedReason {
        Closed = "closed",
        Exit = "exit",
        Error = "error",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ErrorInfo {
    pub message: String,
    /// Stable machine-readable code when one exists.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ChecklistItem {
    /// Stable id when the provider supplies one; absent for plan-style lists.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    pub text: String,
    pub status: ChecklistItemStatus,
}

words! {
    /// Which native mechanism produced a checklist. Providers ship exactly one of
    /// these — Codex a plan, OpenCode a todo list, Claude either — so klein-kit
    /// normalizes them to one event and records the origin here.
    ChecklistSource {
        Plan = "plan",
        Todo = "todo",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ToolInvocation {
    /// Correlates tool.started / tool.output / tool.completed.
    pub id: String,
    /// Native tool name (e.g. "Bash", "apply_patch", "webfetch").
    pub name: String,
    pub kind: ToolKind,
    /// Native input payload, untranslated.
    pub input: Value,
    /// Short human-readable description when the protocol provides one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
}

words! {
    AgentEventToolCompletedOutcome {
        Success = "success",
        Error = "error",
        Canceled = "canceled",
    }
}

words! {
    AgentEventPermissionResolvedBehavior {
        Allow = "allow",
        Deny = "deny",
        Canceled = "canceled",
    }
}

words! {
    AgentEventPermissionResolvedScope {
        Once = "once",
        Session = "session",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct SubagentInfo {
    pub id: String,
    /// Agent/subagent name when named (e.g. a Claude agent definition).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// The task the subagent was given.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task: Option<String>,
    /// True when the provider ran the subagent natively, false when klein-kit emulated it.
    pub native: bool,
    /// Runs in the background: it can outlive the turn that started it, and reports back later.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background: Option<bool>,
    /// What runs, when it isn't an agent: a background shell command, or a
    /// workflow script. Unset for an agent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<SubagentInfoKind>,
    /// The model it runs on, when the provider says.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// Set when `kind` is "workflow": what sort of run it is. Its agents are subagents scoped to it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workflow: Option<WorkflowInfo>,
    /// For an agent of a workflow with phases: which one it belongs to, as an index into `WorkflowInfo.phases`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub phase: Option<f64>,
}

words! {
    SubagentInfoKind {
        Shell = "shell",
        Workflow = "workflow",
    }
}

words! {
    /// Where a subagent that hasn't finished is: not started yet, at work, or
    /// asleep until another agent calls on it.
    SubagentState {
        Queued = "queued",
        Running = "running",
        Waiting = "waiting",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AgentEventSubagentUpdatedUsage {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tokens: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_calls: Option<f64>,
}

words! {
    AgentEventSubagentCompletedOutcome {
        Success = "success",
        Error = "error",
        Canceled = "canceled",
    }
}

words! {
    AgentEventNoticeLevel {
        Info = "info",
        Warning = "warning",
        Error = "error",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AgentEventNoticeHandoff {
    pub from: ProviderId,
    pub to: ProviderId,
    pub capabilities: ProviderCapabilities,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permission_mode: Option<PermissionMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
}

/// Why one of the session's own MCP servers isn't connected.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct McpServerProblem {
    /// Its name in `SessionOptions.mcpServers`.
    pub server: String,
    pub problem: McpServerProblemProblem,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account: Option<McpAccount>,
}

words! {
    McpServerProblemProblem {
        SignIn = "sign-in",
        Failed = "failed",
    }
}

/// The added provider account a session ran on; absent for the agent's own sign-in.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct McpAccount {
    pub id: String,
    pub name: String,
}

/// The session now runs on `to`, because `from` is used up or signed out, or because the user chose it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AccountSwitch {
    pub from: TimelineItemNoticeAccountSwitchFrom,
    pub to: TimelineItemNoticeAccountSwitchTo,
    pub reason: TimelineItemNoticeAccountSwitchReason,
    /// When `from` can be used again, in epoch milliseconds, where the provider says.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resets_at: Option<f64>,
}

// ---- core/dist/types/permissions.d.ts ----

words! {
    /// Preset permission modes, translated per provider to the closest native
    /// policy. `ask` routes every privileged action through
    /// SessionOptions.onPermissionRequest.
    PermissionMode {
        ReadOnly = "read-only",
        Ask = "ask",
        AcceptEdits = "accept-edits",
        FullAuto = "full-auto",
    }
}

/// A normalized approval request raised by the backend mid-turn.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PermissionRequest {
    /// Use with `session.respond(id, ...)` if not handled by the callback.
    pub id: String,
    pub kind: PermissionKind,
    /// One-line description suitable for showing a user.
    pub title: String,
    /// Shell command being requested, when kind is "shell".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    /// Proposed file changes, when kind is "file_edit".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub changes: Option<Vec<FileChange>>,
    /// What else is being approved, in short: a URL, a path, a query, or tool arguments.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    /// A base64-encoded JPEG showing a computer action in context.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview: Option<String>,
    /// What the agent is asking, when kind is "question".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub questions: Option<Vec<PermissionQuestion>>,
    /// A one-tap Allow would skip what the agent needs from the user: the card is
    /// the interaction, so offer the answer (or Deny), not Allow.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub requires_user_interaction: Option<bool>,
    /// The untouched native request payload.
    #[serde(
        default,
        deserialize_with = "crate::json::even_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub raw: Option<Value>,
}

words! {
    PermissionKind {
        Shell = "shell",
        FileEdit = "file_edit",
        FileRead = "file_read",
        Network = "network",
        Mcp = "mcp",
        Question = "question",
        Other = "other",
    }
}

/// One thing an agent asks the user, with the choices it offers.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PermissionQuestion {
    /// Key for this question's entry in PermissionResponse.answers.
    pub id: String,
    /// A short label for the question, when the agent gives one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub header: Option<String>,
    pub question: String,
    pub options: Vec<PermissionQuestionOption>,
    /// More than one option may be picked.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub multi_select: Option<bool>,
    /// A typed answer is accepted too; with no options it is the only way to answer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allow_other: Option<bool>,
    /// The typed answer is a secret (a password or token) and should be masked.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secret: Option<bool>,
    /// May be left unanswered (e.g. a form field the server doesn't require); otherwise every question needs an answer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub optional: Option<bool>,
    /// The typed answer must be a number, or a whole number, to be sent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub numeric: Option<PermissionQuestionNumeric>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct PermissionQuestionOption {
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

words! {
    PermissionQuestionNumeric {
        Number = "number",
        Integer = "integer",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PermissionResponse {
    pub behavior: PermissionResponseBehavior,
    /// How long the decision applies. Providers that can't scope decisions
    /// treat everything as "once".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope: Option<PermissionResponseScope>,
    /// Optional reason passed back to the agent on deny.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    /// Providers that support it apply this modified input instead (e.g. an edited command).
    #[serde(
        default,
        deserialize_with = "crate::json::even_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub updated_input: Option<Value>,
    /// Answers to a "question" request, keyed by PermissionQuestion.id:
    /// the picked option labels, or the typed text. Each provider builds its own
    /// reply from these; `updatedInput` still wins when both are given.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answers: Option<Map<Vec<String>>>,
}

words! {
    PermissionResponseBehavior {
        Allow = "allow",
        Deny = "deny",
    }
}

words! {
    PermissionResponseScope {
        Once = "once",
        Session = "session",
    }
}

// ---- core/dist/types/provider.d.ts ----

words! {
    /// Identifiers for the coding-agent backends klein-kit can drive.
    ProviderId {
        Codex = "codex",
        Claude = "claude",
        Opencode = "opencode",
        Cursor = "cursor",
        Pi = "pi",
        Antigravity = "antigravity",
    }
}

/// A model the active provider account/install can select.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ModelInfo {
    /// Exact value accepted by `setModel()` and per-turn model overrides.
    pub id: String,
    /// Provider-supplied human-readable name, falling back to `id`.
    pub display_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// Provider namespace when one backend exposes multiple upstream vendors.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_default: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hidden: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<ModelInfoStatus>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning_efforts: Option<Vec<String>>,
    /// The effort the model runs at when none is set, where the agent says.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_reasoning_effort: Option<String>,
    /// Absent when the provider does not report speed tiers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supports_fast_mode: Option<bool>,
    /// Fast mode from the provider's configuration or model default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_fast_mode: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_window: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supports_images: Option<bool>,
}

words! {
    ModelInfoStatus {
        Active = "active",
        Alpha = "alpha",
        Beta = "beta",
        Deprecated = "deprecated",
    }
}

/// Result of probing the local machine for a provider.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ProviderStatus {
    pub provider: ProviderId,
    pub installed: bool,
    /// Absolute path of the binary or entry module that will be used.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    /// Whether the provider has working credentials.
    /// `undefined` means detection could not determine it without side effects.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub authenticated: Option<bool>,
    /// Auth method in use when known (e.g. "chatgpt", "subscription", "api-key").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auth_method: Option<String>,
    /// Human-readable notes from detection (never required for programmatic use).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notes: Option<Vec<String>>,
}

words! {
    /// Degree of support a provider has for a feature.
    Support {
        Native = "native",
        Emulated = "emulated",
        None = "none",
    }
}

/// What a provider can do, as klein-kit exposes it.
///
/// "native" means the underlying protocol carries the feature and klein-kit
/// translates it faithfully; "emulated" means klein-kit reconstructs it on top
/// of primitives the protocol does have; "none" means calls relying on it
/// throw CapabilityUnsupportedError.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ProviderCapabilities {
    /// Supplying a local file as structured turn input.
    pub file_input: Support,
    /// Supplying a local image as structured turn input.
    pub image_input: Support,
    /// Discovering the models currently available to this account/install.
    pub model_discovery: Support,
    /// Structured task checklist (plan or todo list, whichever the provider has).
    pub checklist: Support,
    /// Per-request permission interception (not just preset modes).
    pub permission_callback: Support,
    /// Preset permission modes.
    pub permission_modes: Support,
    /// Resuming a persisted session by id.
    pub resume: Support,
    /// Resuming as a new session: a copy of a persisted one's history that
    /// goes its own way, leaving the original as it was. Absent means "none".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fork: Option<Support>,
    /// Spawning subagents within a session.
    pub subagents: Support,
    /// Reasoning-effort / thinking controls.
    pub reasoning_controls: Support,
    /// Token/context-usage reporting.
    pub usage: Support,
    /// Streamed reasoning content.
    pub reasoning_stream: Support,
    /// Interrupting a running turn.
    pub interrupt: Support,
    /// Attaching MCP servers.
    pub mcp: Support,
    /// Changing model mid-session.
    pub mid_session_model_change: Support,
    /// Steering a queued prompt into the running turn: "native" means the agent
    /// reads it at its next step, "emulated" that the running turn stops and
    /// the prompt starts next. Left out by older servers; read that as "emulated".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub steering: Option<Support>,
}

// ---- core/dist/types/session.d.ts ----

words! {
    /// Normalized and provider-native effort levels currently reported by supported agents.
    ReasoningEffort {
        None = "none",
        Minimal = "minimal",
        Low = "low",
        Medium = "medium",
        High = "high",
        Xhigh = "xhigh",
        Max = "max",
        Ultra = "ultra",
    }
}

/// Token/context accounting, normalized. All fields optional — providers report what they report.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Usage {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input_tokens: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_tokens: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cached_input_tokens: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning_tokens: Option<f64>,
    /// Tokens currently occupying the context window.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_used: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_window: Option<f64>,
    #[serde(rename = "costUSD", default, skip_serializing_if = "Option::is_none")]
    pub cost_usd: Option<f64>,
}

/// A picture, video or page that belongs under a reply.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ReplyMedia {
    pub id: String,
    pub title: String,
    /// `page`: a self-contained HTML document.
    pub kind: ReplyMediaKind,
    /// A web address, or a reference only the host that made it can resolve.
    pub source: String,
    pub caption: String,
    /// An image the agent looked at while it worked, not one it chose to show.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seen: Option<bool>,
    /// Known for images, so a viewer can leave room before they load.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bytes: Option<f64>,
}

words! {
    ReplyMediaKind {
        Image = "image",
        Video = "video",
        Page = "page",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct TurnResult {
    pub turn_id: String,
    /// What shows under the reply. It stays with the turn after its tool events are gone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media: Option<Vec<ReplyMedia>>,
    /// Final assistant text for the turn.
    pub text: String,
    pub stop_reason: StopReason,
    /// What stopped the turn, in words, when it ended on a limit (e.g. the context window filled).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stop_detail: Option<String>,
    /// Whether telling the agent to go on can get past that limit (it can't past a full context).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stop_continuable: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<Usage>,
    pub files_changed: Vec<FileChange>,
    /// Native result payload, untranslated.
    #[serde(
        default,
        deserialize_with = "crate::json::even_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub raw: Option<Value>,
}

words! {
    StopReason {
        Completed = "completed",
        Interrupted = "interrupted",
        Error = "error",
        Limit = "limit",
    }
}

// ---- core/dist/usage/types.d.ts ----

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ProviderUsage {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub accounts: Option<Vec<AccountUsage>>,
    pub provider: ProviderId,
    pub installed: bool,
    pub plan: PlanUsage,
    /// Undefined when the agent keeps no logs Klein can read, or none in the period.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub activity: Option<LocalActivity>,
    /// Epoch milliseconds.
    pub fetched_at: f64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct AccountUsage {
    pub account: ProviderAccount,
    pub plan: PlanUsage,
}

/// What the provider says about the account's plan right now.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct PlanUsage {
    pub state: PlanUsageState,
    /// The plan's name as the provider sells it ("Max 20x", "Pro").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plan: Option<String>,
    pub windows: Vec<UsageWindow>,
    pub spend: Vec<UsageSpend>,
    /// Why the plan couldn't be read, or what to do about it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

words! {
    PlanUsageState {
        Ok = "ok",
        SignedOut = "signed-out",
        None = "none",
        Error = "error",
    }
}

/// One plan window the provider meters, such as Claude's 5-hour limit or Codex's weekly one.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct UsageWindow {
    /// Stable within a provider (e.g. "five_hour", "primary").
    pub id: String,
    /// In words, e.g. "5-hour limit", "Weekly limit (Fable)".
    pub label: String,
    pub used_percent: f64,
    /// When the window resets, in epoch milliseconds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resets_at: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub window_minutes: Option<f64>,
}

/// Money spent beyond, or instead of, the plan's windows: on-demand usage, credits.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct UsageSpend {
    pub label: String,
    /// In `currency`, which defaults to USD.
    pub used: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub currency: Option<String>,
    /// The balance is all there is (prepaid credits): `used` is what's left.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub balance: Option<bool>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct LocalActivity {
    /// Days with any use, oldest first. Days without use are left out.
    pub days: Vec<DailyActivity>,
    /// Sessions with any use in the period.
    pub sessions: f64,
    /// Whether the agent records costs, so a missing cost means $0, not unknown.
    pub has_cost: bool,
}

/// One local day's tokens, from the agent's own session logs.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct DailyActivity {
    /// YYYY-MM-DD in local time.
    pub day: String,
    /// Uncached input.
    pub input: f64,
    pub output: f64,
    pub cache_read: f64,
    pub cache_write: f64,
    /// Only where the agent records it (OpenCode, Pi).
    #[serde(rename = "costUSD", default, skip_serializing_if = "Option::is_none")]
    pub cost_usd: Option<f64>,
}

/// One piece of a provider's usage as it comes in: whether it's installed
/// first, then its plan and its activity, each on its own as soon as it's
/// read. `activity: null` means the logs were read and hold nothing.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ProviderUsageUpdate {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub accounts: Option<Vec<AccountUsage>>,
    pub provider: ProviderId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub installed: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plan: Option<PlanUsage>,
    #[serde(
        default,
        with = "crate::json::maybe_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub activity: Option<Option<LocalActivity>>,
}

// ---- protocol/dist/machines.d.ts ----

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct MachineHealth {
    pub sampled_at: f64,
    pub platform: String,
    pub arch: String,
    pub cpus: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cpu_percent: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub load1: Option<f64>,
    pub memory_total: f64,
    pub memory_available: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub swap_used: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub swap_total: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub memory_stall_percent: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub battery_percent: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub on_battery: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub low_power: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thermal: Option<ThermalState>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub idle_seconds: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gpus: Option<Vec<MachineGpu>>,
    pub pressure: MachinePressure,
    pub reasons: Vec<String>,
    pub agents: f64,
    pub commands: f64,
    /// Zero when blocked, Number.MAX_SAFE_INTEGER when unlimited (v1 requires a finite number).
    pub slots: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blocked: Option<String>,
    /// Capabilities actually permitted by the operator and current mode policy.
    pub compute: bool,
    pub specialties: Vec<String>,
    pub tools: Vec<String>,
}

words! {
    ThermalState {
        Nominal = "nominal",
        Fair = "fair",
        Serious = "serious",
        Critical = "critical",
        UnknownWord = "unknown",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct MachineGpu {
    pub name: String,
    #[serde(rename = "totalMB", default, skip_serializing_if = "Option::is_none")]
    pub total_mb: Option<f64>,
    #[serde(rename = "freeMB", default, skip_serializing_if = "Option::is_none")]
    pub free_mb: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub utilization: Option<f64>,
}

words! {
    MachinePressure {
        Available = "available",
        Busy = "busy",
        Overloaded = "overloaded",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct CommandSummary {
    pub id: String,
    pub cwd: String,
    pub executable: String,
    pub status: CommandSummaryStatus,
    pub started_at: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<f64>,
    pub artifacts: Vec<String>,
}

words! {
    CommandSummaryStatus {
        Running = "running",
        Completed = "completed",
        Failed = "failed",
        TimedOut = "timed-out",
        Canceled = "canceled",
        Interrupted = "interrupted",
    }
}

/// A chat's or command's own Git worktree, in the host's private folder.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct IsolatedWorkspace {
    pub id: String,
    pub cwd: String,
    pub branch: String,
    pub base: String,
    pub tree: String,
    pub created_at: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct MachineTerminalOpenResult {
    pub id: String,
    pub shell: String,
    pub cwd: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct CommandResult {
    /// Bounded combined stdout/stderr tail.
    pub output: String,
    pub truncated: bool,
    pub id: String,
    pub cwd: String,
    pub executable: String,
    pub status: CommandSummaryStatus,
    pub started_at: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<f64>,
    pub artifacts: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct WorkspaceReview {
    pub from: String,
    pub to: String,
    pub files: Vec<String>,
    pub conflicts: Vec<String>,
    pub patch: String,
    pub truncated: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub commits: Option<Vec<String>>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct MachineTerminalReadParams {
    pub id: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct MachineTerminalReadResult {
    pub data: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<f64>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct MachineTerminalWriteParams {
    pub id: String,
    pub data: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct MachineTerminalCloseParams {
    pub id: String,
}

// ---- protocol/dist/remote.d.ts ----

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct RemoteComputer {
    /// REMOTE_SELF, or the id of a computer the host is paired with.
    pub id: String,
    pub name: String,
    /// Its server's certificate, SHA-256 in lowercase hex: the same computer whichever way it is reached.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platform: Option<RemotePlatform>,
    pub available: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unavailable: Option<RemoteUnavailable>,
    /// What to do about `unavailable`, for people.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub locked: Option<bool>,
}

words! {
    RemotePlatform {
        Macos = "macos",
        Linux = "linux",
        Windows = "windows",
    }
}

words! {
    /// Why a computer's screen can't be opened now.
    RemoteUnavailable {
        Off = "off",
        Permission = "permission",
        Unsupported = "unsupported",
        NoScreen = "no-screen",
        Offline = "offline",
    }
}

one_of! {
    /// Positions are fractions of the display, 0..1, from its top left.
    RemoteClientMessage {
        Ack(RemoteClientMessageAck),
        Ping(RemoteClientMessagePing),
        View(RemoteClientMessageView),
        Display(RemoteClientMessageDisplay),
        Pause(RemoteClientMessagePause),
        Resume(RemoteClientMessageResume),
        Refresh(RemoteClientMessageRefresh),
        Move(RemoteClientMessageMove),
        Button(RemoteClientMessageButton),
        Scroll(RemoteClientMessageScroll),
        Key(RemoteClientMessageKey),
        Text(RemoteClientMessageText),
        Release(RemoteClientMessageRelease),
        Wake(RemoteClientMessageWake),
        Unlock(RemoteClientMessageUnlock),
        Lock(RemoteClientMessageLock),
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "t", rename = "ack")]
pub struct RemoteClientMessageAck {
    pub seq: f64,
}
fits! { RemoteClientMessageAck, tags: [("t", &["ack"])], needs: ["seq"], knows: ["t", "seq"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "t", rename = "ping")]
pub struct RemoteClientMessagePing {
    pub at: f64,
}
fits! { RemoteClientMessagePing, tags: [("t", &["ping"])], needs: ["at"], knows: ["t", "at"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "t", rename = "view")]
pub struct RemoteClientMessageView {
    pub width: f64,
    pub height: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fps: Option<f64>,
}
fits! { RemoteClientMessageView, tags: [("t", &["view"])], needs: ["width", "height"], knows: ["t", "width", "height", "fps"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "t", rename = "display")]
pub struct RemoteClientMessageDisplay {
    pub id: String,
}
fits! { RemoteClientMessageDisplay, tags: [("t", &["display"])], needs: ["id"], knows: ["t", "id"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "t", rename = "pause")]
pub struct RemoteClientMessagePause {}
fits! { RemoteClientMessagePause, tags: [("t", &["pause"])], needs: [], knows: ["t"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "t", rename = "resume")]
pub struct RemoteClientMessageResume {}
fits! { RemoteClientMessageResume, tags: [("t", &["resume"])], needs: [], knows: ["t"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "t", rename = "refresh")]
pub struct RemoteClientMessageRefresh {}
fits! { RemoteClientMessageRefresh, tags: [("t", &["refresh"])], needs: [], knows: ["t"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "t", rename = "move")]
pub struct RemoteClientMessageMove {
    pub x: f64,
    pub y: f64,
}
fits! { RemoteClientMessageMove, tags: [("t", &["move"])], needs: ["x", "y"], knows: ["t", "x", "y"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "t", rename = "button")]
pub struct RemoteClientMessageButton {
    pub button: RemoteButton,
    pub down: bool,
    pub x: f64,
    pub y: f64,
    pub clicks: f64,
}
fits! { RemoteClientMessageButton, tags: [("t", &["button"])], needs: ["button", "down", "x", "y", "clicks"], knows: ["t", "button", "down", "x", "y", "clicks"] }

words! {
    RemoteButton {
        Left = "left",
        Right = "right",
        Middle = "middle",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "t", rename = "scroll")]
pub struct RemoteClientMessageScroll {
    pub dx: f64,
    pub dy: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub phase: Option<RemoteClientMessageScrollPhase>,
}
fits! { RemoteClientMessageScroll, tags: [("t", &["scroll"])], needs: ["dx", "dy"], knows: ["t", "dx", "dy", "phase"] }

words! {
    RemoteClientMessageScrollPhase {
        Begin = "begin",
        Change = "change",
        End = "end",
        Momentum = "momentum",
        MomentumEnd = "momentum-end",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "t", rename = "key")]
pub struct RemoteClientMessageKey {
    pub code: String,
    pub down: bool,
}
fits! { RemoteClientMessageKey, tags: [("t", &["key"])], needs: ["code", "down"], knows: ["t", "code", "down"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "t", rename = "text")]
pub struct RemoteClientMessageText {
    pub id: f64,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enter: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secret: Option<bool>,
}
fits! { RemoteClientMessageText, tags: [("t", &["text"])], needs: ["id", "text"], knows: ["t", "id", "text", "enter", "secret"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "t", rename = "release")]
pub struct RemoteClientMessageRelease {}
fits! { RemoteClientMessageRelease, tags: [("t", &["release"])], needs: [], knows: ["t"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "t", rename = "wake")]
pub struct RemoteClientMessageWake {}
fits! { RemoteClientMessageWake, tags: [("t", &["wake"])], needs: [], knows: ["t"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "t", rename = "unlock")]
pub struct RemoteClientMessageUnlock {
    pub id: f64,
    pub password: String,
}
fits! { RemoteClientMessageUnlock, tags: [("t", &["unlock"])], needs: ["id", "password"], knows: ["t", "id", "password"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "t", rename = "lock")]
pub struct RemoteClientMessageLock {}
fits! { RemoteClientMessageLock, tags: [("t", &["lock"])], needs: [], knows: ["t"] }

one_of! {
    RemoteHostMessage {
        Hello(RemoteHostMessageHello),
        Displays(RemoteHostMessageDisplays),
        State(RemoteHostMessageState),
        Cursor(RemoteHostMessageCursor),
        CursorImage(RemoteHostMessageCursorImage),
        Typed(RemoteHostMessageTyped),
        Unlocked(RemoteHostMessageUnlocked),
        Pong(RemoteHostMessagePong),
        Stalled(RemoteHostMessageStalled),
        End(RemoteHostMessageEnd),
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", tag = "t", rename = "hello")]
pub struct RemoteHostMessageHello {
    pub session: String,
    pub platform: RemotePlatform,
    pub displays: Vec<RemoteDisplay>,
    pub display: String,
    pub locked: bool,
    pub view_only: bool,
    /// false: the pointer is drawn into the video and `cursor` never comes.
    pub cursor: bool,
}
fits! { RemoteHostMessageHello, tags: [("t", &["hello"])], needs: ["session", "platform", "displays", "display", "locked", "viewOnly", "cursor"], knows: ["t", "session", "platform", "displays", "display", "locked", "viewOnly", "cursor"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct RemoteDisplay {
    pub id: String,
    pub name: String,
    /// Logical size (points), which has the display's aspect ratio.
    pub width: f64,
    pub height: f64,
    /// Physical pixels per point.
    pub scale: f64,
    pub primary: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "t", rename = "displays")]
pub struct RemoteHostMessageDisplays {
    pub displays: Vec<RemoteDisplay>,
    pub display: String,
}
fits! { RemoteHostMessageDisplays, tags: [("t", &["displays"])], needs: ["displays", "display"], knows: ["t", "displays", "display"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "t", rename = "state")]
pub struct RemoteHostMessageState {
    pub locked: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secure: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asleep: Option<bool>,
}
fits! { RemoteHostMessageState, tags: [("t", &["state"])], needs: ["locked"], knows: ["t", "locked", "secure", "asleep"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "t", rename = "cursor")]
pub struct RemoteHostMessageCursor {
    pub x: f64,
    pub y: f64,
    pub visible: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image: Option<String>,
}
fits! { RemoteHostMessageCursor, tags: [("t", &["cursor"])], needs: ["x", "y", "visible"], knows: ["t", "x", "y", "visible", "image"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", tag = "t", rename = "cursor-image")]
pub struct RemoteHostMessageCursorImage {
    pub id: String,
    pub png: String,
    pub width: f64,
    pub height: f64,
    pub hot_x: f64,
    pub hot_y: f64,
}
fits! { RemoteHostMessageCursorImage, tags: [("t", &["cursor-image"])], needs: ["id", "png", "width", "height", "hotX", "hotY"], knows: ["t", "id", "png", "width", "height", "hotX", "hotY"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "t", rename = "typed")]
pub struct RemoteHostMessageTyped {
    pub id: f64,
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}
fits! { RemoteHostMessageTyped, tags: [("t", &["typed"])], needs: ["id", "ok"], knows: ["t", "id", "ok", "message"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "t", rename = "unlocked")]
pub struct RemoteHostMessageUnlocked {
    pub id: f64,
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}
fits! { RemoteHostMessageUnlocked, tags: [("t", &["unlocked"])], needs: ["id", "ok"], knows: ["t", "id", "ok", "message"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "t", rename = "pong")]
pub struct RemoteHostMessagePong {
    pub at: f64,
}
fits! { RemoteHostMessagePong, tags: [("t", &["pong"])], needs: ["at"], knows: ["t", "at"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "t", rename = "stalled")]
pub struct RemoteHostMessageStalled {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}
fits! { RemoteHostMessageStalled, tags: [("t", &["stalled"])], needs: [], knows: ["t", "message"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "t", rename = "end")]
pub struct RemoteHostMessageEnd {
    pub reason: RemoteEndReason,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}
fits! { RemoteHostMessageEnd, tags: [("t", &["end"])], needs: ["reason"], knows: ["t", "reason", "message"] }

words! {
    RemoteEndReason {
        Stopped = "stopped",
        Replaced = "replaced",
        Off = "off",
        Idle = "idle",
        HandoffEnded = "handoff-ended",
        Failed = "failed",
        Closed = "closed",
    }
}

// ---- renderer/composer-context.tsx ----

one_of! {
    ComposerContextItem {
        MessageReference(MessageReferenceContextItem),
        Attachment(AttachmentContextItem),
        ThreadReference(ThreadReferenceContextItem),
        Mention(MentionContextItem),
    }
}
impl ComposerContextItem {
    pub fn id(&self) -> Option<&String> {
        match self {
            Self::MessageReference(shape) => Some(&shape.id),
            Self::Attachment(shape) => Some(&shape.id),
            Self::ThreadReference(shape) => Some(&shape.id),
            Self::Mention(shape) => Some(&shape.id),
            Self::Unknown(_) => None,
        }
    }
}

/// A reply being answered, or a passage of one in the prompt's text with what the user said about it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "kind", rename = "message-reference")]
pub struct MessageReferenceContextItem {
    pub id: String,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    /// How the prompt's text has the passage (shared/passages.ts); without one the reply shows above the text.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}
fits! { MessageReferenceContextItem, tags: [("kind", &["message-reference"])], needs: ["id", "text"], knows: ["id", "kind", "text", "note", "label"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "kind", rename = "attachment")]
pub struct AttachmentContextItem {
    pub id: String,
    pub attachment: Attachment,
}
fits! { AttachmentContextItem, tags: [("kind", &["attachment"])], needs: ["id", "attachment"], knows: ["id", "kind", "attachment"] }

/// Another thread, picked from the `@` menu: the agent gets its latest messages.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "kind", rename = "thread-reference")]
pub struct ThreadReferenceContextItem {
    pub id: String,
    pub thread: String,
    pub title: String,
    /// Its `@label` in the prompt's text; without one it shows as a chip above it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}
fits! { ThreadReferenceContextItem, tags: [("kind", &["thread-reference"])], needs: ["id", "thread", "title"], knows: ["id", "kind", "thread", "title", "label"] }

/// A model, computer or file picked from the `@` menu; the prompt's text has its `@label`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "kind", rename = "mention")]
pub struct MentionContextItem {
    pub id: String,
    pub reference: Mention,
}
fits! { MentionContextItem, tags: [("kind", &["mention"])], needs: ["id", "reference"], knows: ["id", "kind", "reference"] }

// ---- renderer/find.ts ----

/// A result of searching all chats: what was looked for, and the message it was found in.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct FoundMessage {
    pub query: String,
    pub role: FoundMessageRole,
    /// The matching message, clipped around the first occurrence.
    pub snippet: String,
}

// ---- renderer/state.ts ----

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Tab {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub execution: Option<TabExecution>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub execution_hint: Option<ExecutionHint>,
    pub id: String,
    pub project_id: String,
    pub connection_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chat_id: Option<String>,
    /// Assigned on first send for a chat without a project.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scratch_dir: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<ProviderId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    pub title: String,
    pub status: TabStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub items: Vec<TimelineItem>,
    pub running: bool,
    /// Only a fresh, successful turn can trigger a follow-up suggestion.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub completed_turn_id: Option<String>,
    pub ended: bool,
    /// A background result or a manual reminder. Cleared on the next visit.
    pub unread: bool,
    /// How it ended, while the chat's history is unloaded.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unread_end: Option<TabUnreadEnd>,
    /// When the user last stayed on it; unset until they do.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub opened_at: Option<f64>,
    pub mode: PermissionMode,
    /// A stored chat from before Klein kept its mode: `mode` is a placeholder until it runs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode_unknown: Option<bool>,
    pub model: Option<String>,
    /// The provider account it runs on, or on a draft the one picked; unset leaves it to the preferred one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account: Option<String>,
    pub model_change_supported: bool,
    pub attachments_supported: bool,
    /// `null` while discovery is running; the custom model field remains available.
    pub models: Option<Vec<ModelInfo>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_discovery_error: Option<String>,
    /// A choice for the next send. Keep the running session's settings intact until then.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handoff: Option<TabHandoff>,
    /// `null` leaves it to the provider.
    pub effort: Option<ReasoningEffort>,
    pub effort_supported: bool,
    /// Leave unset to inherit Codex's configured service tier.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fast_mode: Option<bool>,
    /// How the agent takes a steered prompt: mid-turn ("native"), or by stopping the turn for it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub steering: Option<TabSteering>,
    /// Enter can put a message into the running turn without any risk of stopping it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub joins_turns: Option<bool>,
    /// Prompts sent while a turn was running, waiting their turn.
    pub queue: Vec<QueuedPrompt>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<Usage>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limits: Option<Vec<RateLimit>>,
    /// Runs on this machine, so git, files and checkpoints are reachable.
    pub local: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree: Option<WorktreeInfo>,
    /// What to put in the composer, e.g. a message being edited in a fork; cleared once it is there.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prefill: Option<Prefill>,
    /// Opened from a search result: the match to show, until it has been.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub found: Option<FoundMessage>,
    /// Drafts only: the composer holds text that hasn't been sent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub typed: Option<bool>,
    /// Drafts only: start the chat in its own git worktree.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub isolate: Option<bool>,
    /// Drafts only: the permission mode picked before the session exists.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub draft_mode: Option<PermissionMode>,
    /// A subthread: the chat whose agent started it to work for it (start_thread); listed under that chat.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_by: Option<String>,
    /// Drafts only: a top-level thread this chat's agent started as one of its own, which the new chat records.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spawned_from: Option<String>,
    /// Drafts only: the pet (a folder in Klein's pets folder) this chat hatches; its agent may write there.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pet_studio: Option<String>,
    /// Drafts only: files attached before the session exists, staged under `draftAttachmentsId`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub draft_context: Option<Vec<ComposerContextItem>>,
    /// A restore is putting the chat's files back: to before this turn, or "undo" for undoing one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub restoring: Option<String>,
    /// The event stream stopped without the session ending (process died,
    /// connection dropped). `reattaching` — main is waiting to pick the remote
    /// session back up by itself; otherwise the tab offers Resume. `removed` —
    /// its server was removed, so Resume waits for it to be added back.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lost: Option<TabLost>,
    /// The agent no longer has this chat's session; starting it again goes on in a new one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expired: Option<bool>,
    /// Cold because its agent was ended for being idle, not because Klein
    /// restarted: everything shown is still right, unless the chat no longer
    /// has this many messages.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asleep: Option<TabAsleep>,
    /// Reopened after a close: what its pane held then, put back when the pane mounts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reopened: Option<ReopenedView>,
    /// Kept at the start of its project group and protected from bulk close.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pinned: Option<bool>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct TabExecution {
    pub id: String,
    pub cwd: String,
}

words! {
    /// `draft` — a new-tab page, no chat yet. `cold` — a restored tab whose chat
    /// is not running; activating it resumes the session. `live` — running.
    TabStatus {
        Draft = "draft",
        Cold = "cold",
        Starting = "starting",
        Live = "live",
        Error = "error",
    }
}

words! {
    TabUnreadEnd {
        Failed = "failed",
        Stopped = "stopped",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct TabHandoff {
    pub provider: ProviderId,
    pub model: Option<String>,
    pub models: Option<Vec<ModelInfo>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_discovery_error: Option<String>,
    pub effort: Option<ReasoningEffort>,
    pub effort_supported: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fast_mode: Option<bool>,
}

words! {
    TabSteering {
        Native = "native",
        Emulated = "emulated",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct QueuedPrompt {
    pub turn_id: String,
    /// What was typed; the agent gets it with any quoted replies and expanded command.
    pub text: String,
    pub attachments: Vec<Attachment>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub references: Option<Vec<Reference>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<MessageOrigin>,
    /// Sent before the chat's agent was up, and still here: what goes to it once it is (held-prompts.ts).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unsent: Option<QueuedPromptUnsent>,
    /// The agent has it, and reads it at the running turn's next step.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub joining: Option<bool>,
    /// Stop left it waiting: it goes after the user's next message, or when they send it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub held: Option<bool>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct QueuedPromptUnsent {
    pub input: PromptInput,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub steer: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub editing: Option<bool>,
}

/// A prompt handed back to the composer: its text, files and quoted replies.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Prefill {
    pub text: String,
    /// Staged for this tab's chat, ready to send again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attachments: Option<Vec<Attachment>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub references: Option<Vec<Reference>>,
    /// It comes back by itself, while the user may be typing: the focus and the caret stay where they are.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quiet: Option<bool>,
    pub nonce: f64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct TabLost {
    pub reason: String,
    pub reattaching: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub removed: Option<bool>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct TabAsleep {
    pub messages: f64,
}

/// A closed chat's unsent prompt, quoted replies and place in the conversation, for when it reopens.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ReopenedView {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context: Option<Vec<ComposerContextItem>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub draft: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub references: Option<Vec<Reference>>,
    /// Where the thread was scrolled; `pinned` was following the newest output.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scroll: Option<ReopenedViewScroll>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ReopenedViewScroll {
    pub top: f64,
    pub pinned: bool,
}

// ---- renderer/timeline.ts ----

one_of! {
    TimelineItem {
        User(TimelineItemUser),
        Steer(TimelineItemSteer),
        Assistant(TimelineItemAssistant),
        Reasoning(TimelineItemReasoning),
        Tool(TimelineItemTool),
        Subagent(TimelineItemSubagent),
        Plan(TimelineItemPlan),
        Permission(TimelineItemPermission),
        Notice(TimelineItemNotice),
        Changes(TimelineItemChanges),
    }
}
impl TimelineItem {
    pub fn id(&self) -> Option<&String> {
        match self {
            Self::User(shape) => Some(&shape.id),
            Self::Steer(shape) => Some(&shape.id),
            Self::Assistant(shape) => Some(&shape.id),
            Self::Reasoning(shape) => Some(&shape.id),
            Self::Tool(shape) => Some(&shape.id),
            Self::Subagent(shape) => Some(&shape.id),
            Self::Plan(shape) => Some(&shape.id),
            Self::Permission(shape) => Some(&shape.id),
            Self::Notice(shape) => Some(&shape.id),
            Self::Changes(shape) => Some(&shape.id),
            Self::Unknown(_) => None,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", tag = "kind", rename = "user")]
pub struct TimelineItemUser {
    pub id: String,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attachments: Option<Vec<Attachment>>,
    /// Replies the prompt quoted, shown over it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub references: Option<Vec<Reference>>,
    /// Sent by another thread or by Klein, not typed by the user.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<MessageOrigin>,
    /// When the prompt was sent; anchors the turn's "Working for Xs" counter.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<f64>,
    /// Remote turns: `at` is restamped from the server's clock when the turn
    /// starts, to match `turnEndedAt`; this keeps the send time on this
    /// machine's clock for the live counter.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local_at: Option<f64>,
    /// When the turn this prompt started settled; fixes its "Worked for X" label.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_ended_at: Option<f64>,
    /// How that turn ended, when it didn't simply finish: it failed, was stopped, or hit a limit.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_outcome: Option<TurnOutcome>,
    /// Sent while the chat's server was unreachable: held until it's back.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub waiting: Option<bool>,
    /// The turn this prompt started: the key for its checkpoint, rewind and fork.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    /// The prompt's first turn, when it has been retried: restoring to
    /// before the prompt goes back past every attempt, not just the last.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub restore_turn_id: Option<String>,
}
fits! { TimelineItemUser, tags: [("kind", &["user"])], needs: ["id", "text"], knows: ["kind", "id", "text", "attachments", "references", "from", "at", "localAt", "turnEndedAt", "turnOutcome", "waiting", "turnId", "restoreTurnId"] }

words! {
    TurnOutcome {
        Failed = "failed",
        Interrupted = "interrupted",
        Limit = "limit",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", tag = "kind", rename = "steer")]
pub struct TimelineItemSteer {
    pub id: String,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attachments: Option<Vec<Attachment>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub references: Option<Vec<Reference>>,
    /// Sent by another thread or by Klein, not typed by the user.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<MessageOrigin>,
    /// When the agent took it; the turn's work from here on counts under it.
    pub at: f64,
    /// Remote turns: `at` on this machine's clock, for the live counter.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local_at: Option<f64>,
}
fits! { TimelineItemSteer, tags: [("kind", &["steer"])], needs: ["id", "text", "at"], knows: ["kind", "id", "text", "attachments", "references", "from", "at", "localAt"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "kind", rename = "assistant")]
pub struct TimelineItemAssistant {
    pub id: String,
    pub text: String,
    pub streaming: bool,
    /// Asked for from the reply's TL;DR button; saved with the timeline.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<ReplySummary>,
}
fits! { TimelineItemAssistant, tags: [("kind", &["assistant"])], needs: ["id", "text", "streaming"], knows: ["kind", "id", "text", "streaming", "summary"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "kind", rename = "reasoning")]
pub struct TimelineItemReasoning {
    pub id: String,
    pub text: String,
    pub streaming: bool,
}
fits! { TimelineItemReasoning, tags: [("kind", &["reasoning"])], needs: ["id", "text", "streaming"], knows: ["kind", "id", "text", "streaming"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", tag = "kind", rename = "tool")]
pub struct TimelineItemTool {
    pub id: String,
    pub tool_id: String,
    pub name: String,
    pub tool_kind: ToolKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    pub input: Value,
    pub output: String,
    pub status: RunStatus,
    /// Loaded without its long texts: these are their starts, and `useWhole` reads the rest.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cut: Option<Cut>,
}
fits! { TimelineItemTool, tags: [("kind", &["tool"])], needs: ["id", "toolId", "name", "toolKind", "input", "output", "status"], knows: ["kind", "id", "toolId", "name", "toolKind", "title", "input", "output", "status", "cut"] }

words! {
    RunStatus {
        Running = "running",
        Success = "success",
        Error = "error",
        Canceled = "canceled",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", tag = "kind", rename = "subagent")]
pub struct TimelineItemSubagent {
    pub id: String,
    pub sub_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task: Option<String>,
    pub native: bool,
    /// Runs in the background: the turn ending doesn't stop it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background: Option<bool>,
    /// Was still running when its turn ended, so it reports back after the reply.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outlived_turn: Option<bool>,
    /// A background shell command, a workflow, or a Klein thread (a chat of its own) rather than an agent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_kind: Option<TimelineItemSubagentAgentKind>,
    /// Set for a run of many agents, whose agents are in `items`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workflow: Option<WorkflowInfo>,
    /// An agent of such a run: which of the run's phases it is in, from zero.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub phase: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// While `status` is running: it hasn't begun, or sleeps until another agent needs it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<TimelineItemSubagentState>,
    /// As the provider counts them, which can be ahead of `items`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<TimelineItemSubagentUsage>,
    /// What the agents of a run posted to each other.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub posts: Option<Vec<WorkflowPost>>,
    /// A Klein thread's chat, which its card opens.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chat: Option<TimelineItemSubagentChat>,
    pub status: RunStatus,
    pub started_at: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<f64>,
    /// The subagent's own activity, folded from events scoped to it.
    pub items: Vec<TimelineItem>,
    /// The subagent's final report, when the protocol delivered one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
}
fits! { TimelineItemSubagent, tags: [("kind", &["subagent"])], needs: ["id", "subId", "native", "status", "startedAt", "items"], knows: ["kind", "id", "subId", "name", "task", "native", "background", "outlivedTurn", "agentKind", "workflow", "phase", "model", "state", "usage", "posts", "chat", "status", "startedAt", "endedAt", "items", "summary"] }

words! {
    TimelineItemSubagentAgentKind {
        Shell = "shell",
        Workflow = "workflow",
        Thread = "thread",
    }
}

words! {
    TimelineItemSubagentState {
        Queued = "queued",
        Waiting = "waiting",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct TimelineItemSubagentUsage {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tokens: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_calls: Option<f64>,
}

/// One post on a swarm's board.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct WorkflowPost {
    pub author: String,
    pub text: String,
    pub at: f64,
    /// The coordinator telling a new worker what to do, which that worker's `task` says too.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub brief: Option<bool>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct TimelineItemSubagentChat {
    pub id: String,
    pub provider: ProviderId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "kind", rename = "plan")]
pub struct TimelineItemPlan {
    pub id: String,
    pub steps: Vec<TimelineItemPlanStep>,
}
fits! { TimelineItemPlan, tags: [("kind", &["plan"])], needs: ["id", "steps"], knows: ["kind", "id", "steps"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct TimelineItemPlanStep {
    pub text: String,
    pub status: ChecklistItemStatus,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", tag = "kind", rename = "permission")]
pub struct TimelineItemPermission {
    pub id: String,
    pub request: PermissionRequest,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved: Option<TimelineItemPermissionResolved>,
    /// A Klein Computer card: Klein asks, not the agent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub computer: Option<ComputerPrompt>,
    /// A question Klein itself asks (where to publish a site), answered to Klein rather than the agent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub klein: Option<TimelineItemPermissionKlein>,
    /// A non-blocking Codex question. The reply goes through the chat composer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply_via_prompt: Option<bool>,
    /// How a Klein Computer card was answered ("closed": its call ended first).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answer: Option<TimelineItemPermissionAnswer>,
    /// How long an allow applies, so the settled card can say.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope: Option<TimelineItemPermissionScope>,
    /// A question's answers, keyed by question id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answers: Option<Map<Vec<String>>>,
    /// The answer is on its way to the agent; the buttons wait for it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub responding: Option<bool>,
    /// Settled by its turn or session ending, not by an answer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expired: Option<bool>,
}
fits! { TimelineItemPermission, tags: [("kind", &["permission"])], needs: ["id", "request"], knows: ["kind", "id", "request", "resolved", "computer", "klein", "replyViaPrompt", "answer", "scope", "answers", "responding", "expired"] }

words! {
    TimelineItemPermissionResolved {
        Allow = "allow",
        Deny = "deny",
    }
}

words! {
    TimelineItemPermissionAnswer {
        Closed = "closed",
        Allow = "allow",
        Always = "always",
        Chat = "chat",
        Deny = "deny",
        Done = "done",
    }
}

words! {
    TimelineItemPermissionScope {
        Once = "once",
        Session = "session",
        Project = "project",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", tag = "kind", rename = "notice")]
pub struct TimelineItemNotice {
    pub id: String,
    pub level: TimelineItemNoticeLevel,
    pub message: String,
    /// A change of agent in this thread, shown between the two turns.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handoff: Option<TimelineItemNoticeHandoff>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retryable: Option<bool>,
    /// A restore's notice, undoable until the next turn: the turns whose changes cards it marked reverted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub undo_turns: Option<Vec<String>>,
    /// The turn stopped short at a limit; it can be told to go on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub continuable: Option<bool>,
    /// One changing status (e.g. retry progress): a notice with the same key replaces it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    /// An MCP server that didn't connect, by name. Told in this chat only, so it isn't folded away with the turn's work.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mcp: Option<String>,
    /// Klein went on with another account of this provider. Told in sight too.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_switch: Option<TimelineItemNoticeAccountSwitch>,
    /// The turn an error belongs to, so a retry's failure gets its own row.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    /// The agent's code for an error, which says more surely than its words what would help.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    /// A new worktree's setup: what it did, and whether its command still runs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub setup: Option<TimelineItemNoticeSetup>,
}
fits! { TimelineItemNotice, tags: [("kind", &["notice"])], needs: ["id", "level", "message"], knows: ["kind", "id", "level", "message", "handoff", "retryable", "undoTurns", "continuable", "key", "mcp", "accountSwitch", "turnId", "code", "setup"] }

words! {
    TimelineItemNoticeLevel {
        Info = "info",
        Warning = "warning",
        Error = "error",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct TimelineItemNoticeHandoff {
    pub from: ProviderId,
    pub to: ProviderId,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct TimelineItemNoticeSetup {
    pub report: WorktreeSetupReport,
    pub running: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end: Option<RunEnd>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", tag = "kind", rename = "changes")]
pub struct TimelineItemChanges {
    pub id: String,
    pub turn_id: String,
    pub files: Vec<FileDiff>,
    /// Files changed past those in `files`, which main caps.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub more: Option<f64>,
    pub source: TimelineItemChangesSource,
    pub restorable: bool,
    /// The files were put back to how they were before this turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reverted: Option<bool>,
    /// Loaded without its long patches, as a tool call's `cut`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cut: Option<Cut>,
}
fits! { TimelineItemChanges, tags: [("kind", &["changes"])], needs: ["id", "turnId", "files", "source", "restorable"], knows: ["kind", "id", "turnId", "files", "more", "source", "restorable", "reverted", "cut"] }

// ---- shared/agent-setup.ts ----

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct AgentSetupState {
    /// `checking`: the command ended well, and Klein is looking whether it worked.
    pub status: AgentSetupStateStatus,
    /// The newest of what it printed. Shown on request, never saved.
    pub output: String,
    /// The provider's sign-in page, for when the browser didn't open by itself.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub provider: ProviderId,
    pub action: SetupAction,
    /// The command that was on screen when the person agreed to it.
    pub command: String,
}

words! {
    AgentSetupStateStatus {
        Running = "running",
        Checking = "checking",
        Done = "done",
        Failed = "failed",
        Stopped = "stopped",
    }
}

words! {
    SetupAction {
        Install = "install",
        SignIn = "signIn",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct AgentSetupRequest {
    pub provider: ProviderId,
    pub action: SetupAction,
    /// The command that was on screen when the person agreed to it.
    pub command: String,
}

// ---- shared/checklists.ts ----

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ChatChecklist {
    pub chat_id: String,
    pub title: String,
    pub items: Vec<ChecklistStep>,
    pub source: ChecklistOrigin,
    /// Monotonic version incremented on every mutation.
    pub version: f64,
    /// Last version the agent has read or received in a prompt.
    pub agent_synced_version: f64,
    /// True when the user asked a non-MCP chat (e.g. Cursor) to track progress via fenced blocks.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_track: Option<bool>,
    pub updated_at: f64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ChecklistStep {
    pub id: String,
    pub text: String,
    pub status: ChecklistStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub files: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner: Option<ChecklistStepOwner>,
    pub updated_at: f64,
}

words! {
    ChecklistStatus {
        Pending = "pending",
        InProgress = "in_progress",
        Completed = "completed",
        Blocked = "blocked",
        Skipped = "skipped",
    }
}

words! {
    ChecklistStepOwner {
        User = "user",
        Agent = "agent",
    }
}

words! {
    ChecklistOrigin {
        User = "user",
        Mcp = "mcp",
        Native = "native",
        Parsed = "parsed",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ChecklistsSetInput {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    pub items: Vec<ChecklistStepInput>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ChecklistStepInput {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<ChecklistStatus>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub files: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner: Option<ChecklistStepInputOwner>,
}

words! {
    ChecklistStepInputOwner {
        User = "user",
        Agent = "agent",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ChecklistStepPatch {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<ChecklistStatus>,
    #[serde(
        default,
        with = "crate::json::maybe_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub group: Option<Option<String>>,
    #[serde(
        default,
        with = "crate::json::maybe_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub note: Option<Option<String>>,
    #[serde(
        default,
        with = "crate::json::maybe_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub files: Option<Option<Vec<String>>>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ChecklistsCloneOptions {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub only_remaining: Option<bool>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ChecklistChangeEvent {
    pub chat_id: String,
    pub checklist: Option<ChatChecklist>,
}

// ---- shared/checks.ts ----

/// How many tests a run says it ran, from its own summary.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct TestCounts {
    pub passed: f64,
    pub failed: f64,
}

// ---- shared/ipc.ts ----

/// Where sessions run: this process, or a
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ConnectionInfo {
    pub id: String,
    pub kind: ConnectionInfoKind,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    pub status: ConnectionStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// The certificate SHA-256 a remote wss:// server is pinned to; not a secret.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fingerprint: Option<String>,
    /// The permission modes a remote server allows, when it limits them; absent means all.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permission_modes: Option<Vec<PermissionMode>>,
    /// Largest decoded upload a remote server accepts, in bytes; absent on local or older servers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_upload_bytes: Option<f64>,
    /// Latest measured Tailscale round-trip latency in ms, when connected.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub latency_ms: Option<f64>,
}

words! {
    ConnectionInfoKind {
        Local = "local",
        Remote = "remote",
    }
}

words! {
    /// Mirrors
    ConnectionStatus {
        Connecting = "connecting",
        Connected = "connected",
        Reconnecting = "reconnecting",
        Blocked = "blocked",
        Closed = "closed",
    }
}

/// Everything the renderer needs to paint its first frame.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Bootstrap {
    /// In-memory tabs handed over by the last window, including pending approvals.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub warm_tabs: Option<Vec<Tab>>,
    /// Sessions to rebind after an unexpected window loss.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub live_chats: Option<Vec<String>>,
    pub home_dir: String,
    pub platform: String,
    /// The local desktop build, even when a background process owns the workspace.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nightly: Option<bool>,
    pub projects: Vec<Project>,
    pub chats: Vec<ChatSummary>,
    pub connections: Vec<ConnectionInfo>,
    pub layout: Layout,
    pub mobile: MobileStatus,
    /// An update already downloaded and waiting for a restart, if any.
    pub update: Option<UpdateReady>,
    pub settings: Settings,
    pub computer: ComputerState,
    /// Klein Computer cards still waiting for an answer (the renderer reloaded while they were up).
    pub computer_prompts: Vec<ComputerPrompt>,
    /// Remote control of this computer: on or off, and who is in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote: Option<RemoteControlState>,
    /// The Omarchy theme's accent, for the agent's cursor in the live view.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub computer_accent: Option<String>,
    /// The colour themes Settings offers: Klein's, the Omarchy theme's, the user's files.
    pub themes: Vec<ThemeInfo>,
    /// The pets Settings offers: Klein's folder's, then Codex's.
    pub pets: Vec<PetInfo>,
    /// Klein Checklists: persisted live checklists, keyed by chat id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checklists: Option<Map<ChatChecklist>>,
    /// Archiving leaves an agent at work alone. Absent from a background service older than that, which stops it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archive_keeps_working: Option<bool>,
    /// Unsent messages kept from last time, by chat id or a new chat page's `draft-…` id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub drafts: Option<Map<SavedDraft>>,
    /// Why the workspace isn't being saved, when it isn't.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub store_error: Option<String>,
    /// The terminal "Open in terminal" uses while none is set, e.g. "ghostty".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_terminal: Option<String>,
    /// Projects for folders named on the command line (`klein .`): each opens in a new chat.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub open_project_ids: Option<Vec<String>>,
    /// The editor "Open in editor" uses while none is set, e.g. "nvim".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_editor: Option<String>,
    /// The code editors installed on this computer, by command.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub editors: Option<Vec<String>>,
    /// Projects taken out of the lists, the last one last. Their archived chats still name them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub removed_projects: Option<Vec<RemovedProject>>,
}

/// An app-owned attachment. `path` is never accepted until main revalidates it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Attachment {
    pub id: String,
    pub name: String,
    pub path: String,
    pub preview_url: String,
    pub kind: AttachmentKind,
    pub mime_type: String,
    pub size: f64,
    /// SHA-256 of the bytes, to spot the same file attached twice. Absent on older transcripts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub digest: Option<String>,
}

words! {
    AttachmentKind {
        File = "file",
        Image = "image",
    }
}

/// Who sent a message the user didn't type: another thread's agent
/// (send_to_thread, or the first message of a thread it started), or Klein
/// reporting that threads finished.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct MessageOrigin {
    /// The thread it came from, to open; none for a report on several threads.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chat_id: Option<String>,
    pub title: String,
    /// Klein saying how threads went, rather than an agent's own words.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub report: Option<bool>,
}

/// A long reply, boiled down on request: always one sentence, and where the
/// reply has them, its key numbers, takeaways or a small comparison.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ReplySummary {
    pub tldr: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stats: Option<Vec<SummaryStat>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub points: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub table: Option<ReplySummaryTable>,
    /// The model that wrote it, and when.
    pub model: String,
    pub at: f64,
}

/// A number worth seeing at a glance in a reply's summary, and whether it's good news.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct SummaryStat {
    pub label: String,
    pub value: String,
    pub tone: SummaryStatTone,
}

words! {
    SummaryStatTone {
        Good = "good",
        Bad = "bad",
        Warn = "warn",
        Neutral = "neutral",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ReplySummaryTable {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<String>>,
}

one_of! {
    /// A Klein Computer card: one of the service's, or a step on some computer's real screen.
    ComputerPrompt {
        ServicePrompt(ServicePrompt),
        Screen(ScreenPrompt),
    }
}

/// What setting up a new worktree did, and the command it left running.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct WorktreeSetupReport {
    /// Ignored files and folders copied in, relative to the project folder.
    pub copied: Vec<String>,
    /// Copies that failed, with why.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failed: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    /// The command's run, in the Run panel's slot for the worktree, or its job on the other computer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
    /// The worktree's id when it isn't one of the project's own repository.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_id: Option<String>,
    /// The worktree is on another computer, by name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub computer: Option<String>,
    /// Files that look like secrets, which stayed here until the user says whether they may go to that computer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub withheld: Option<WorktreeSetupReportWithheld>,
    /// Why the command couldn't start.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// The repository's setup command, not run because it hasn't been allowed on this computer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub untrusted: Option<String>,
    /// The repository's setup file is there but couldn't be used, and why, as the end of a sentence about the file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub config_error: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct WorktreeSetupReportWithheld {
    pub files: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answer: Option<WorktreeSetupReportWithheldAnswer>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

words! {
    WorktreeSetupReportWithheldAnswer {
        Sent = "sent",
        Kept = "kept",
    }
}

/// How a run panel command ended; `exitCode` is null when a signal ended it or it never started.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct RunEnd {
    pub exit_code: Option<f64>,
    /// The signal that ended it, when one did.
    #[serde(
        default,
        with = "crate::json::maybe_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub signal: Option<Option<String>>,
    /// Someone pressed Stop (or closed what it ran in).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stopped: Option<bool>,
    /// It never started: the shell couldn't be spawned.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failed: Option<bool>,
}

/// One file's change as a unified diff; `patch` is empty when only the path is known.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct FileDiff {
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub old_path: Option<String>,
    pub status: FileDiffStatus,
    pub additions: f64,
    pub deletions: f64,
    pub patch: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub binary: Option<bool>,
    /// The patch was cut short to keep the UI responsive.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub truncated: Option<bool>,
}

words! {
    FileDiffStatus {
        Added = "added",
        Modified = "modified",
        Deleted = "deleted",
        Renamed = "renamed",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PromptInput {
    /// What the agent gets: the typed prompt with quoted replies and expanded commands.
    pub text: String,
    pub attachments: Vec<Attachment>,
    /// What was typed, when `text` adds to it; the conversation and the title show this.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shown: Option<String>,
    /// What the prompt quotes or mentions, shown over it or as pills in it rather than as `text` has it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub references: Option<Vec<Reference>>,
    /// Chosen in the renderer so a queued prompt can be tracked, cancelled and checkpointed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    /// `null` is Auto: back to the agent's own default after a level was set.
    #[serde(
        default,
        with = "crate::json::maybe_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub effort: Option<Option<ReasoningEffort>>,
    /// Codex only. Omission keeps the chat's speed, including any CLI default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fast_mode: Option<bool>,
    /// Sent by another thread or by Klein, not typed by the user.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<MessageOrigin>,
}

/// A chat that runs in its own worktree rather than the project folder.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct WorktreeInfo {
    pub path: String,
    pub branch: String,
    /// The branch the worktree was cut from, merged back into on request.
    pub base: String,
}

words! {
    FoundMessageRole {
        User = "user",
        Assistant = "assistant",
    }
}

/// A working directory, and the tab group its chats live in.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub path: String,
    pub name: String,
    pub color: ProjectColor,
    pub created_at: f64,
    pub last_opened_at: f64,
    /// The remote connection the folder lives on; absent for folders on this computer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub connection_id: Option<String>,
    /// More folders its agents read and edit besides `path`, on the same
    /// machine. Chats still run in `path` (or a worktree cut from it); these are
    /// handed to the agent as they are, never copied into a worktree.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub additional_folders: Option<Vec<String>>,
    /// Its own icon, picked in its settings; absent, the automatic one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<ProjectIcon>,
    /// Its chats' pet, over the agent's and the default; "" for none. Absent: no pet of its own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pet: Option<String>,
    /// Checks (tests, lint, type checks) its chats run without asking, each the whole command as it was approved.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allowed_commands: Option<Vec<String>>,
    /// How new worktrees are set up, when set here; otherwise the repository's file, or the default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree_setup: Option<WorktreeSetup>,
    /// The repository file's setup command that was allowed to run here; it asks again once the file says otherwise.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree_setup_allowed: Option<String>,
    /// Kept at the top of the project list and sidebar.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pinned: Option<bool>,
    /// The git repository the folder is in, last time Klein looked; absent when
    /// it isn't one, or its server couldn't say. A folder with the same name and
    /// repository on another machine is shown as this same project
    /// (shared/project-families.ts).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repo: Option<RepoIdentity>,
    /// Taken out of the lists, its chats archived. Using one of them, or opening the folder, brings it back.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub removed_at: Option<f64>,
}

one_of! {
    /// A project's own icon: one of the symbols, or an image picked from disk
    /// (kept, scaled down, in Klein's data folder under `file`). Without one, a
    /// project shows its repository owner's GitHub avatar, or a folder.
    ProjectIcon {
        Symbol(ProjectIconSymbol),
        Image(ProjectIconImage),
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "kind", rename = "symbol")]
pub struct ProjectIconSymbol {
    pub name: ProjectSymbol,
}
fits! { ProjectIconSymbol, tags: [("kind", &["symbol"])], needs: ["name"], knows: ["kind", "name"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "kind", rename = "image")]
pub struct ProjectIconImage {
    pub file: String,
}
fits! { ProjectIconImage, tags: [("kind", &["image"])], needs: ["file"], knows: ["kind", "file"] }

/// What a new worktree gets before its chat starts working:
/// ignored files copied over from the project (matched like .gitignore
/// patterns), and a command run in it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct WorktreeSetup {
    pub copy: Vec<String>,
    /// Run in the new worktree's folder; empty runs nothing.
    pub command: String,
}

/// What makes two clones one repository (the server's fs.repo reply): its
/// first commits, and its remotes as `host/owner/repo`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct RepoIdentity {
    pub roots: Vec<String>,
    pub remotes: Vec<String>,
}

/// A stored conversation, without its transcript.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ChatSummary {
    /// The same thread in its host's workspace, including before this tab wakes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hosted_session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub execution: Option<ChatSummaryExecution>,
    pub id: String,
    pub project_id: String,
    pub connection_id: String,
    pub provider: ProviderId,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// The reasoning level it last ran at, when one was picked.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<ReasoningEffort>,
    /// The permission it was left in, and wakes up in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<PermissionMode>,
    pub created_at: f64,
    pub updated_at: f64,
    pub message_count: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree: Option<WorktreeInfo>,
    /// Without a worktree: the branch the project folder was on when the chat last worked in it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    /// The chat this one was forked from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub forked_from: Option<String>,
    /// A subthread: the chat whose agent started it to work for it (start_thread), which it is listed under.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_by: Option<String>,
    /// A top-level thread an agent started (start_thread's independent), or a subthread the user made independent: where it came from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spawned_from: Option<String>,
    /// Kept at the top of its project and the recent chats list.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pinned: Option<bool>,
    /// Put away: listed only in Settings and Search, until it is opened or its agent has something to show.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archived: Option<bool>,
    /// When it was archived. Absent for one archived before Klein kept this.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archived_at: Option<f64>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ChatSummaryExecution {
    pub id: String,
    pub cwd: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Layout {
    pub tabs: Vec<PersistedTab>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_tab_id: Option<String>,
    /// Whether the chats sidebar was hidden.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chats_hidden: Option<bool>,
    /// Projects whose tab group was collapsed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub collapsed: Option<Vec<String>>,
    /// The side panel that was open, if one was.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub side_panel: Option<LayoutSidePanel>,
    /// Widths the sidebar and the side panel were dragged to; unset for their defaults.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sidebar_width: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub side_panel_width: Option<f64>,
    /// The side panel's width on its Document tab, which reads PDFs and wants more room; unset for half the window.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub document_panel_width: Option<f64>,
    /// Unset for every chat.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chat_filter: Option<ChatFilter>,
    /// Projects in the order the user dragged them into; sorting never moves them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_order: Option<Vec<String>>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PersistedTab {
    pub id: String,
    pub project_id: String,
    pub connection_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chat_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<ProviderId>,
    /// When the user last had it open, to keep the last few at hand in the sidebar.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub opened_at: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pinned: Option<bool>,
    /// The permission picked for a chat that hasn't started; unset follows the default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<PermissionMode>,
    /// A result nobody has read, and how it ended when that wasn't well.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unread: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unread_end: Option<PersistedTabUnreadEnd>,
}

words! {
    PersistedTabUnreadEnd {
        Failed = "failed",
        Stopped = "stopped",
    }
}

words! {
    LayoutSidePanel {
        Review = "review",
        Run = "run",
        Checklist = "checklist",
        Document = "document",
    }
}

/// Which chats the sidebar lists.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ChatFilter {
    /// Only this agent's chats; unset for every agent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<ProviderId>,
    /// List projects with no chat open under the ones that have some.
    pub idle_projects: bool,
}

/// Whether the embedded mobile server is listening, and where.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct MobileStatus {
    pub running: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    /// Every address it listens on, best first; `url` is on the first.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hosts: Option<Vec<String>>,
    /// Left on but not listening (no network yet, say): why, while it keeps trying.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub waiting: Option<String>,
    /// Phones connected right now.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub phones: Option<f64>,
    /// The saved port paired phones know was taken, so this run listens on
    /// another. A phone that connects on it scanned the new code, and makes it
    /// the saved port.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub port_moved: Option<MobileStatusPortMoved>,
    /// ufw drops phones' connections to the port: the command that lets the local network in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub firewall: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct MobileStatusPortMoved {
    pub saved: f64,
    pub port: f64,
}

/// A packaged build's update, downloaded and ready to install on restart.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct UpdateReady {
    pub version: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    /// Light or dark: the theme's mode, when it comes in both.
    pub theme: ThemeSetting,
    /// The colour theme's id (see shared/themes.ts); Klein's own when it is missing.
    pub color_theme: String,
    /// An image drawn in ASCII behind the chat.
    pub backdrop: BackdropSetting,
    /// Saved combinations of theme, mode, and background.
    pub presets: Vec<AppearancePreset>,
    /// The pet on the composer, and where else it shows.
    pub pet: PetSettings,
    /// OS notifications when a background chat finishes or needs an approval.
    pub notifications: bool,
    /// Klein's own island at the bottom of the screen, or the system's notifications.
    pub notification_style: NotificationStyle,
    /// Also notify when a chat simply finishes; off, it waits quietly under Ready to review.
    pub notify_finished: bool,
    /// Write a TL;DR for long replies as they land, with the text model.
    pub auto_summaries: bool,
    /// How long a snoozed chat stays away.
    pub snooze_for: SnoozeFor,
    /// Vim keybindings in the message composer; off by default.
    pub composer_vim_mode: bool,
    /// Replace swear words in outgoing prompts with `*` before submitting.
    pub censor_swear_words: bool,
    pub default_mode: PermissionMode,
    /// `null` leaves effort to the provider.
    pub default_effort: Option<ReasoningEffort>,
    /// Command that opens a path in an editor (`code`, `cursor`, `zed`…); empty picks one.
    pub editor_command: String,
    /// Terminal app to open a project in; empty picks the platform default.
    pub terminal_command: String,
    /// Snapshot the working tree around every turn (git projects only), for diffs and rewind.
    pub checkpoints: bool,
    /// Start new local chats in their own git worktree.
    pub worktree_by_default: bool,
    /// Attached to new local sessions whose provider supports MCP.
    pub mcp_servers: Vec<McpServerSetting>,
    /// Klein Computer: agents using desktop apps in the background (Linux + Hyprland, macOS). Off by default.
    pub computer: ComputerSettings,
    /// Local CPU auto-permission classifier (off, shadow logging, or active enforcement).
    pub auto_permission: AutoPermissionSettings,
    /// The agent on this computer that writes chat titles and TL;DR summaries.
    pub text_provider: ProviderId,
    /// That agent's model for them; `""` is whichever model the agent defaults to.
    pub text_model: String,
    /// New chats are named by the text model instead of keeping their first message as the title.
    pub generated_titles: bool,
    /// Offer a Tab completion from the text model after a reply.
    pub composer_suggestions: bool,
    /// A single provider and model for new chats. Null follows the last usable provider.
    pub default_model: Option<ModelSelection>,
    /// Model ids left out of that agent's menu. A missing provider shows every
    /// model it lists. A chat already using a hidden model keeps it.
    pub hidden_models: Map<Vec<String>>,
    /// Models at the top of the model menu, whichever agent runs them, in the order they were pinned.
    pub pinned_models: Vec<PinnedModel>,
    /// Allow pseudonymous usage counts and PostHog feature flag checks.
    pub telemetry_enabled: bool,
    /// The first-run welcome was finished or skipped; it shows again only when asked for.
    pub onboarded: bool,
}

words! {
    ThemeSetting {
        System = "system",
        Light = "light",
        Dark = "dark",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct BackdropSetting {
    /// Switch off the wallpaper and its effects without losing the chosen image.
    pub enabled: bool,
    /// Library entry id, empty until an image is chosen.
    pub image: String,
    pub rendering: BackdropRendering,
    pub style: BackdropStyle,
    pub density: BackdropDensity,
    pub blur: BackdropBlur,
    /// Layer opacity, 0.05–1.
    pub strength: f64,
    /// Reduce image brightness, 0–1; independent of layer opacity.
    pub dim: f64,
}

words! {
    /// Render the original image or convert it to characters.
    BackdropRendering {
        Ascii = "ascii",
        Image = "image",
    }
}

words! {
    /// Character colours: the image's own colours, or the text colour.
    BackdropStyle {
        Color = "color",
        Mono = "mono",
    }
}

words! {
    /// Character cell size of the ASCII background.
    BackdropDensity {
        Fine = "fine",
        Medium = "medium",
        Coarse = "coarse",
    }
}

words! {
    /// Blur behind readable content, or across the entire background.
    BackdropBlur {
        Content = "content",
        Full = "full",
    }
}

/// A named look: the colour theme, its light or dark mode, and the background.
/// The image stays in the backdrop library; a preset only remembers its id.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AppearancePreset {
    pub id: String,
    pub name: String,
    /// Light, dark, or follow the system.
    pub theme: ThemeSetting,
    pub color_theme: String,
    pub backdrop: BackdropSetting,
    /// The pet that goes with the look; absent in looks saved before pets, which leave the pet alone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pet: Option<String>,
}

words! {
    NotificationStyle {
        Island = "island",
        System = "system",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct McpServerSetting {
    pub enabled: bool,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub args: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub env: Option<Map<String>>,
    /// For HTTP/SSE servers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    /// The server asks the user about its own tool calls, so the agent runs them
    /// without an approval prompt of its own (Claude Code: an allow rule for the
    /// server's tools; Codex: approval mode "approve"). Only for servers that
    /// enforce their own approvals.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_approve: Option<bool>,
    /// How long one tool call may take, in seconds: longer when the server waits for the user.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_timeout_sec: Option<f64>,
    /// How long the server may take to start, in seconds (Codex).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub startup_timeout_sec: Option<f64>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AutoPermissionSettings {
    /// "off": never runs.
    /// "guarded": restrict approvals to bounded reads and require evidence for model denials.
    /// "shadow": evaluates requests in the background and logs verdicts + your answers without answering.
    /// "on": auto-allows safe requests and auto-denies clearly harmful ones; ambiguous requests still ask you.
    pub mode: AutoPermissionMode,
    /// Optional custom folder holding policy-model.json, model.int8.onnx and tokenizer.json; empty uses Klein's default location.
    pub model_dir: String,
    /// Write local permission decisions and user responses without request content.
    pub shadow_log: bool,
}

words! {
    AutoPermissionMode {
        Off = "off",
        Shadow = "shadow",
        Guarded = "guarded",
        On = "on",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ModelSelection {
    pub provider: ProviderId,
    pub model: String,
}

pub type PinnedModel = ModelSelection;

/// What a chat's composer held: the message being written, and the ones set aside.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct SavedDraft {
    pub draft: String,
    pub context: Vec<SavedDraftItem>,
    pub stash: Vec<SavedDraftStash>,
}

one_of! {
    /// Something attached to an unsent message (the renderer's ComposerContextItem).
    SavedDraftItem {
        MessageReference(SavedDraftItemMessageReference),
        Attachment(SavedDraftItemAttachment),
        ThreadReference(SavedDraftItemThreadReference),
        Mention(SavedDraftItemMention),
    }
}
impl SavedDraftItem {
    pub fn id(&self) -> Option<&String> {
        match self {
            Self::MessageReference(shape) => Some(&shape.id),
            Self::Attachment(shape) => Some(&shape.id),
            Self::ThreadReference(shape) => Some(&shape.id),
            Self::Mention(shape) => Some(&shape.id),
            Self::Unknown(_) => None,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "kind", rename = "message-reference")]
pub struct SavedDraftItemMessageReference {
    pub id: String,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}
fits! { SavedDraftItemMessageReference, tags: [("kind", &["message-reference"])], needs: ["id", "text"], knows: ["id", "kind", "text", "note", "label"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "kind", rename = "attachment")]
pub struct SavedDraftItemAttachment {
    pub id: String,
    pub attachment: Attachment,
}
fits! { SavedDraftItemAttachment, tags: [("kind", &["attachment"])], needs: ["id", "attachment"], knows: ["id", "kind", "attachment"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "kind", rename = "thread-reference")]
pub struct SavedDraftItemThreadReference {
    pub id: String,
    pub thread: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}
fits! { SavedDraftItemThreadReference, tags: [("kind", &["thread-reference"])], needs: ["id", "thread", "title"], knows: ["id", "kind", "thread", "title", "label"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "kind", rename = "mention")]
pub struct SavedDraftItemMention {
    pub id: String,
    pub reference: Mention,
}
fits! { SavedDraftItemMention, tags: [("kind", &["mention"])], needs: ["id", "reference"], knows: ["id", "kind", "reference"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SavedDraftStash {
    pub id: String,
    pub text: String,
    pub created_at: f64,
    pub context: Vec<SavedDraftItem>,
    pub owner: String,
    pub start: f64,
    pub end: f64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct RemovedProject {
    pub project: Project,
    pub removed_at: f64,
}

/// What an agent offers a new chat: its models and the controls it supports.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ProviderModels {
    pub models: Vec<ModelInfo>,
    pub model_change_supported: bool,
    pub effort_supported: bool,
}

/// A folder a server offers for new chats: its projects, or recently used folders.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ServerFolder {
    pub name: String,
    pub path: String,
}

/// A remote folder's subfolders (the server's fs.list reply).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct FolderListing {
    /// Null for the top of a restricted server, whose entries are its projects.
    pub path: Option<String>,
    /// Where "up" leads; null at the top (on a restricted server, "up" is the project list).
    pub parent: Option<String>,
    /// The server only lets agents work inside its projects.
    pub restricted: bool,
    /// On a restricted server, the project folder that contains `path`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub root: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub home: Option<String>,
    pub entries: Vec<FolderEntry>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub truncated: Option<bool>,
}

/// One folder inside a FolderListing.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct FolderEntry {
    pub name: String,
    pub path: String,
    /// Contains a `.git` entry.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repo: Option<bool>,
}

/// What the project settings change at once; left out, a field stays as it is.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ProjectChanges {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<ProjectColor>,
    /// null goes back to the automatic icon. An image is given as the data URL `pickProjectImage` returned.
    #[serde(
        default,
        with = "crate::json::maybe_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub icon: Option<Option<ProjectChangesIcon>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub additional_folders: Option<Vec<String>>,
    /// A pet id, "" for no pet, or null to go back to the agent's or the default.
    #[serde(
        default,
        with = "crate::json::maybe_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub pet: Option<Option<String>>,
    /// The commands still allowed: some of those the project has, never more.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allowed_commands: Option<Vec<String>>,
}

one_of! {
    ProjectChangesIcon {
        Symbol(ProjectChangesIconSymbol),
        Image(ProjectChangesIconImage),
        ImageData(ProjectChangesIconImageData),
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "kind", rename = "symbol")]
pub struct ProjectChangesIconSymbol {
    pub name: ProjectSymbol,
}
fits! { ProjectChangesIconSymbol, tags: [("kind", &["symbol"])], needs: ["name"], knows: ["kind", "name"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "kind", rename = "image")]
pub struct ProjectChangesIconImage {
    pub file: String,
}
fits! { ProjectChangesIconImage, tags: [("kind", &["image"])], needs: ["file"], knows: ["kind", "file"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "kind", rename = "image")]
pub struct ProjectChangesIconImageData {
    pub data: String,
}
fits! { ProjectChangesIconImageData, tags: [("kind", &["image"])], needs: ["data"], knows: ["kind", "data"] }

/// A project's worktree setup as the project settings show it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ProjectSetupInfo {
    /// Set in Klein for this project; it wins over the repository's file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom: Option<WorktreeSetup>,
    /// The repository's committed file, when there is one that parses.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repo: Option<WorktreeSetup>,
    /// The file is there but can't be used, and why, as the end of a sentence about the file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repo_error: Option<String>,
    /// The file's setup command was allowed on this computer. A repository's
    /// own command never runs until it is, and a changed one asks again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repo_allowed: Option<bool>,
    /// The file's command that was allowed before it changed: the file now says something else.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repo_allowed_before: Option<String>,
    /// What a new worktree gets now.
    pub effective: WorktreeSetup,
}

/// A worktree Klein made that no chat uses any more.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct OrphanWorktree {
    /// The worktree's top folder.
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    /// The project it was cut from, when it is still in Klein.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    /// The repository it belongs to (its main checkout), when that is still there.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repo: Option<String>,
    /// Uncommitted work, which removing it throws away.
    pub dirty: bool,
    /// Commits on its branch that the repository's checked-out branch doesn't have.
    pub unmerged: f64,
    /// The folder is gone; git still lists it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub missing: Option<bool>,
    /// Not a worktree git knows, so git can't remove it: only the folder is left.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detached: Option<bool>,
    /// Detached because the repository it was cut from is gone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repo_gone: Option<bool>,
    /// It doesn't say which Klein made it (it predates Klein noting that), and
    /// another Klein on this computer may still work in it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unowned: Option<bool>,
    /// Last modified, in ms since the epoch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub modified_at: Option<f64>,
    /// Set for one that isn't in the project's own repository; `dirty` then means changes nobody applied.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_id: Option<String>,
    /// The computer it is on, when that isn't this one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub computer: Option<String>,
}

/// A transcript match from a history search: which chat, and the text around the hit.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ChatSearchHit {
    pub chat_id: String,
    pub role: FoundMessageRole,
    /// The matching message, clipped around the first occurrence.
    pub snippet: String,
}

/// Something the user typed in another chat, for Up in the message box to bring back.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct EarlierPrompt {
    pub text: String,
    /// The passages its text quotes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub passages: Option<Vec<PassageReference>>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ImportList {
    pub chats: Vec<ImportableChat>,
    /// An agent whose chats couldn't be read, and why; the other's still list.
    pub errors: Vec<ImportListError>,
}

/// A chat saved by Claude Code or Codex on this computer, as the import dialog lists it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ImportableChat {
    pub provider: ImportProvider,
    /// Claude Code's session id, Codex's thread id: what resuming the chat takes.
    pub native_session_id: String,
    /// The chat's own title, or its first prompt.
    pub title: String,
    /// The first prompt, when the title is something else.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview: Option<String>,
    /// The folder it ran in.
    pub cwd: String,
    pub created_at: f64,
    pub updated_at: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    /// The Klein chat that already holds it (imported, or run in Klein).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chat_id: Option<String>,
    /// Its folder is gone, so it has nowhere to go on in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub missing_folder: Option<bool>,
}

words! {
    /// The agents whose own saved chats Klein can import.
    ImportProvider {
        Claude = "claude",
        Codex = "codex",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ImportListError {
    pub provider: ImportProvider,
    pub message: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ImportRequest {
    pub provider: ImportProvider,
    pub native_session_id: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ImportResult {
    /// Each chat imported, or the chat that already held it, by the session it came from.
    pub chats: Vec<ImportResultChat>,
    pub failed: Vec<ImportResultFailed>,
}

/// Local chats without a project share a sidebar group, never a registered folder.
/// The empty string still means a server draft waiting for a folder.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct MoveChatResult {
    /// Chat ids moved into the project (the thread itself, plus any project-less subthreads under it).
    pub moved_chat_ids: Vec<String>,
    /// True when a subthread was moved on its own and promoted to a top-level thread.
    pub promoted: bool,
    /// Notes on any non-empty scratch folders kept on disk.
    pub notes: Vec<String>,
}

one_of! {
    ThreadReply {
        ChatId(ThreadReplyChatId),
        Error(ThreadReplyError),
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ThreadReplyChatId {
    pub chat_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub steered: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub steer_error: Option<String>,
}
fits! { ThreadReplyChatId, tags: [], needs: ["chatId"], knows: ["chatId", "steered", "steerError"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ThreadReplyError {
    pub error: String,
}
fits! { ThreadReplyError, tags: [], needs: ["error"], knows: ["error"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct AddServerRequest {
    pub label: String,
    pub url: String,
    pub token: String,
    /// SHA-256 of the server certificate (hex), pinned for wss:// servers with self-signed certs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fingerprint: Option<String>,
}

/// Snapshot of Tailscale status and peers discovered from this computer.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct TailscaleDiscovery {
    pub running: bool,
    pub cli_available: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub self_ip: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub self_host_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tailnet_name: Option<String>,
    pub peers: Vec<TailscalePeerInfo>,
}

/// One computer discovered on the user's Tailscale tailnet.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct TailscalePeerInfo {
    pub id: String,
    pub host_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dns_name: Option<String>,
    pub ip: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub os: Option<String>,
    pub online: bool,
    /// True when Klein Remote answered on this peer's Tailscale IP.
    pub klein_running: bool,
    /// Display name advertised by Klein on that peer, if running.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub klein_host_name: Option<String>,
    /// True when the peer currently has an active Pair Code ready to type.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pair_code_active: Option<bool>,
}

/// Snapshot of a remote computer's projects and sessions, mirroring that computer's own Klein workspace.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct RemoteWorkspaceSnapshot {
    pub connection_id: String,
    pub projects: Vec<ServerFolder>,
    pub sessions: Vec<RemoteSessionSummary>,
}

/// A session hosted on a remote Klein machine, for the remote workspace view.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct RemoteSessionSummary {
    pub session_id: String,
    pub provider: ProviderId,
    pub status: RemoteSessionSummaryStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resumable: Option<bool>,
    pub created_at: f64,
    pub updated_at: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permission_mode: Option<PermissionMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub busy: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending_permissions: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pinned: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archived: Option<bool>,
}

words! {
    RemoteSessionSummaryStatus {
        Live = "live",
        Ended = "ended",
    }
}

/// A linked chat, or a prompt accepted from a paired client.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct LinkedChat {
    /// Bind this live session in the sidebar without changing the selected tab.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background_session_id: Option<String>,
    pub chat: ChatSummary,
    pub project: Project,
}

/// An edit to a saved server; a blank or absent token keeps the saved one, an absent fingerprint unpins.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct UpdateServerRequest {
    pub id: String,
    pub label: String,
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fingerprint: Option<String>,
}

one_of! {
    McpHostAction {
        Status(McpHostActionStatus),
        Configure(McpHostActionConfigure),
        CreateKey(McpHostActionCreateKey),
        RevokeKey(McpHostActionRevokeKey),
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "kind", rename = "status")]
pub struct McpHostActionStatus {}
fits! { McpHostActionStatus, tags: [("kind", &["status"])], needs: [], knows: ["kind"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", tag = "kind", rename = "configure")]
pub struct McpHostActionConfigure {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enabled: Option<bool>,
    #[serde(
        default,
        with = "crate::json::maybe_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub public_url: Option<Option<String>>,
}
fits! { McpHostActionConfigure, tags: [("kind", &["configure"])], needs: [], knows: ["kind", "enabled", "publicUrl"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", tag = "kind", rename = "create-key")]
pub struct McpHostActionCreateKey {
    pub name: String,
    pub max_mode: PermissionMode,
}
fits! { McpHostActionCreateKey, tags: [("kind", &["create-key"])], needs: ["name", "maxMode"], knows: ["kind", "name", "maxMode"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", tag = "kind", rename = "revoke-key")]
pub struct McpHostActionRevokeKey {
    pub key_id: String,
}
fits! { McpHostActionRevokeKey, tags: [("kind", &["revoke-key"])], needs: ["keyId"], knows: ["kind", "keyId"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct McpHostResult {
    pub status: McpHostStatus,
    /// Only right after create-key: the new key's secret, shown once.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created: Option<McpHostResultCreated>,
}

/// A server's MCP endpoint, as `klein serve` reports it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct McpHostStatus {
    pub enabled: bool,
    /// Where the server binds it: http(s)://host:port/mcp.
    pub url: String,
    /// Where MCP clients should reach it instead (a reverse proxy, say).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub public_url: Option<String>,
    /// Set when the server uses its own (self-signed) certificate.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cert_fingerprint: Option<String>,
    pub keys: Vec<McpKeyInfo>,
}

/// An API key for a server's MCP endpoint (the secret is never listed).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct McpKeyInfo {
    pub id: String,
    pub name: String,
    /// First characters of the secret, to tell keys apart.
    pub prefix: String,
    /// Highest permission mode sessions driven with this key may use.
    pub max_mode: PermissionMode,
    pub created_at: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_used_at: Option<f64>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct McpHostResultCreated {
    pub key: McpKeyInfo,
    pub secret: String,
}

/// Everything a phone or another PC/Mac needs to pair with this computer over Tailscale.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct MobilePairing {
    pub token: String,
    /// SHA-256 of the server's TLS certificate (DER), lowercase hex; absent without TLS.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fingerprint: Option<String>,
    /// Tailscale route(s) this server listens on.
    pub routes: Vec<MobileRoute>,
    /// Compact 10- or 13-character Pair Code for PC & Mac control (`XXXXX-XXXXX`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pair_code: Option<MobilePairingPairCode>,
    /// This computer's Tailscale IPv4 address.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tailscale_ip: Option<String>,
}

/// One address a phone can pair on.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct MobileRoute {
    /// "Local network" or "Tailscale".
    pub label: String,
    pub url: String,
    /// klein://connect deep link, rendered as a QR code:
    /// `klein://connect?url=<wss://ip:port/ws>&token=<token>&name=<host>&fp=<hex>`.
    pub payload: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct MobilePairingPairCode {
    pub code: String,
    pub expires_at: f64,
}

words! {
    AnalyticsLinkAction {
        Status = "status",
        Create = "create",
        Join = "join",
        Unlink = "unlink",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct AnalyticsLinkAnswer {
    pub available: bool,
    pub linked: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct WallhavenSearch {
    pub query: String,
    pub sorting: WallhavenSorting,
    pub page: f64,
    /// Keeps a random ordering stable across pages.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seed: Option<String>,
    pub landscape: bool,
}

words! {
    WallhavenSorting {
        Toplist = "toplist",
        DateAdded = "date_added",
        Random = "random",
        Relevance = "relevance",
        Views = "views",
        Favorites = "favorites",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct WallhavenPage {
    pub wallpapers: Vec<WallhavenWallpaper>,
    pub page: f64,
    pub last_page: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seed: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct WallhavenWallpaper {
    pub id: String,
    pub page_url: String,
    pub full_url: String,
    pub thumb: String,
    pub resolution: String,
    pub colors: Vec<String>,
    pub category: String,
    pub favorites: f64,
}

/// A starred background image (or one added from disk), kept in the library.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct BackdropEntry {
    pub id: String,
    pub source: BackdropEntrySource,
    /// `WIDTHxHEIGHT`, or empty when unknown.
    pub resolution: String,
    /// Small JPEG as a data URL; empty when none could be made.
    pub thumb: String,
    pub saved_at: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wallhaven_id: Option<String>,
}

words! {
    BackdropEntrySource {
        Wallhaven = "wallhaven",
        Local = "local",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ExportChatHistoryAnswer {
    pub count: f64,
    pub name: String,
}

/// Where an agent hatches a new pet (see main/pets.ts).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PetHatch {
    /// The pet's folder in Klein's pets folder, which StartSessionRequest.petStudio names.
    pub folder: String,
    /// Where pet.json and the sheet go.
    pub path: String,
    /// Scratch space for drafts, frames and previews.
    pub work_path: String,
    /// Codex's hatch-pet skill, when it's on this computer outside Codex's skills.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skill_path: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct StartSessionRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub execution: Option<ExecutionHint>,
    pub connection_id: String,
    pub provider: ProviderId,
    pub project_id: String,
    /// Resume a stored chat instead of starting a fresh one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chat_id: Option<String>,
    /// Replace this exact idle session with a different provider in the same chat.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handoff: Option<StartSessionRequestHandoff>,
    /// How the window takes a saved timeline: "rows", with the long texts cut
    /// (timeline-rows.ts), or "read" when it is reading a local chat's history
    /// itself. Whole without it, for older windows.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeline: Option<StartSessionRequestTimeline>,
    /// Initial model for a new session; saved with the chat for subsequent resumes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// New chats only: the provider account picked for it, by id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account: Option<String>,
    /// New chats only: run in a fresh git worktree cut from the project's HEAD.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree: Option<bool>,
    /// Start in this mode instead of the default, e.g. the one picked on a draft.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<PermissionMode>,
    /// New chats only: the chat whose agent asked for this one as a subthread (start_thread).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_by: Option<String>,
    /// New chats only: the chat whose agent started this one as a thread of its own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spawned_from: Option<String>,
    /// New chats only: hatching this pet (a folder in Klein's pets folder), which the agent may write to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pet_studio: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct StartSessionRequestHandoff {
    pub session_id: String,
    pub has_attachments: bool,
}

words! {
    StartSessionRequestTimeline {
        Rows = "rows",
        Read = "read",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct StartSessionResult {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub execution: Option<StartSessionResultExecution>,
    pub session_id: String,
    pub chat_id: String,
    pub connection_id: String,
    pub project_id: String,
    pub provider: ProviderId,
    pub cwd: String,
    pub title: String,
    pub transcript: Vec<TranscriptMessage>,
    /// The full timeline as last saved, when there is one; otherwise seed from `transcript`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeline: Option<Vec<Value>>,
    /// As `ChatHistory.timelineRows`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeline_rows: Option<Vec<f64>>,
    /// Save count when these rows were read.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeline_saves: Option<f64>,
    /// There may be a timeline, left out as the request said.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeline_read: Option<bool>,
    /// Prompts trimmed off the front of `timeline`; those turns come from `transcript`, as text.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeline_offset: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// The provider account it runs on; absent where there is only one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account: Option<String>,
    /// Whether the provider supports changing model mid-session.
    pub model_change_supported: bool,
    pub model_discovery_supported: bool,
    /// Whether this session's agent accepts file or image attachments.
    pub attachments_supported: bool,
    /// Reasoning effort can be set per turn.
    pub effort_supported: bool,
    /// How the agent takes a steered prompt: mid-turn ("native"), or by stopping the turn for it.
    pub steering: StartSessionResultSteering,
    /// A prompt can go into the running turn without any risk of stopping it; an older server can't promise that.
    pub joins_turns: bool,
    /// Runs on this machine, so git, files and checkpoints are reachable.
    pub local: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree: Option<WorktreeInfo>,
    /// A new worktree's setup: what was copied in, and the command it runs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub setup: Option<WorktreeSetupReport>,
    /// A window lost before it could pass on its tabs can rebuild the queue and answer open cards.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending_approvals: Option<Vec<AgentEvent>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub queued: Option<Vec<QueuedPrompt>>,
    /// Picked up mid-turn, including an agent running in the background service.
    pub running: bool,
    /// Reattached to a remote session that couldn't replay what it did while this app was closed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub missed_output: Option<bool>,
    pub mode: PermissionMode,
    pub effort: Option<ReasoningEffort>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fast_mode: Option<bool>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct StartSessionResultExecution {
    pub id: String,
    pub cwd: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct TranscriptMessage {
    /// Stable across desktop/phone reconnects and agent resumes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    /// The first user message after switching agents, for transcript-only playback.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handoff: Option<TranscriptMessageHandoff>,
    pub role: TranscriptMessageRole,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attachments: Option<Vec<Attachment>>,
    /// Replies: what shows under them, for paired devices. This app draws it from the timeline.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media: Option<Vec<ReplyMedia>>,
    /// User messages: replies the prompt quoted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub references: Option<Vec<Reference>>,
    /// User messages: what the agent got, when `text` and `references` don't say it (an expanded command).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sent: Option<String>,
    /// User messages: sent by another thread or by Klein, not typed by the user.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<MessageOrigin>,
    /// User messages: when it went to the agent. Older and imported ones don't have it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<f64>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct TranscriptMessageHandoff {
    pub from: ProviderId,
    pub to: ProviderId,
}

words! {
    TranscriptMessageRole {
        User = "user",
        Assistant = "assistant",
    }
}

words! {
    StartSessionResultSteering {
        Native = "native",
        Emulated = "emulated",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct WarmSessionRequest {
    pub connection_id: String,
    pub provider: ProviderId,
    pub project_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<PermissionMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(
        default,
        with = "crate::json::maybe_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub effort: Option<Option<ReasoningEffort>>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct StartAndPromptRequest {
    pub start: StartSessionRequest,
    pub input: PromptInput,
    /// Draft attachments owner id (`draft-<tabId>`) when staged files need adopting.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub draft_id: Option<String>,
    /// Draft checklist id (`draft:<tabId>`) when a pre-chat checklist needs adopting.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub draft_checklist_id: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct StartAndPromptResult {
    pub result: StartSessionResult,
    /// Attachments adopted from the draft into the new chat.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub adopted: Option<Vec<Attachment>>,
    /// Present when the session started cleanly but dispatching the initial prompt failed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt_error: Option<String>,
}

one_of! {
    /// Whose draft staged files go to: a running chat's, or a new chat's (`draft-…`)
    /// until its first prompt starts the chat and adopts them.
    AttachmentOwner {
        SessionId(AttachmentOwnerSessionId),
        DraftId(AttachmentOwnerDraftId),
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AttachmentOwnerSessionId {
    pub session_id: String,
}
fits! { AttachmentOwnerSessionId, tags: [], needs: ["sessionId"], knows: ["sessionId"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AttachmentOwnerDraftId {
    pub draft_id: String,
}
fits! { AttachmentOwnerDraftId, tags: [], needs: ["draftId"], knows: ["draftId"] }

/// Bytes originating in a sandboxed renderer, such as clipboard or drag/drop data.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AttachmentUpload {
    pub name: String,
    pub mime_type: String,
    pub data: Bytes,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct EditQueuedAnswer {
    pub attachments: Vec<Attachment>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub problem: Option<String>,
}

/// What a stored chat has to show before (or without) a live session.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ChatHistory {
    pub transcript: Vec<TranscriptMessage>,
    /// The full timeline as last saved, when there is one; otherwise seed from `transcript`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeline: Option<Vec<Value>>,
    /// The saved row each item of `timeline` is in; its items then have their long texts cut.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeline_rows: Option<Vec<f64>>,
    /// Save count when these rows were read.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeline_saves: Option<f64>,
    /// Prompts trimmed off the front of `timeline`; those turns come from `transcript`, as text.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeline_offset: Option<f64>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ForkRequest {
    pub chat_id: String,
    /// Keep turns up to and including this one; `null` keeps none.
    pub through_turn_id: Option<String>,
    /// The renderer's timeline, already cut at the fork point.
    pub timeline: Vec<Value>,
    /// Restore the working tree to before the first dropped turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub restore_files: Option<ForkRequestRestoreFiles>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ForkRequestRestoreFiles {
    pub turn_id: String,
}

/// A side question's copy of a chat, started.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct SideOpened {
    pub provider: ProviderId,
    /// Forked from the chat's own session, so it has all its agent has; otherwise handed the conversation as text.
    pub native: bool,
}

/// What restoring a chat's files to before a turn would do, for the confirm dialog.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct RestorePlan {
    /// Files that go back, relative to the chat's folder: those its turns changed from that one on.
    pub files: Vec<String>,
    /// Of those, files edited since the chat's last turn (by the user, say); their edits go too.
    pub edited: Vec<String>,
    /// Another chat is in the middle of a turn in the same folder.
    pub others_working: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct NotifyRequest {
    pub tab_id: String,
    pub title: String,
    pub body: String,
    /// `critical` stays up until dismissed: the chat is blocked on the user.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub urgency: Option<NotifyRequestUrgency>,
    /// What happened: picks the island's badge and buttons (shared/island.ts).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<NotifyKind>,
    /// The approval this asks for; the notification is withdrawn once nothing waits on it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub approval: Option<PendingApproval>,
    /// A PNG to show instead of Klein's icon: the chat's pet, acting out what happened.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<Bytes>,
}

words! {
    NotifyRequestUrgency {
        Normal = "normal",
        Critical = "critical",
    }
}

words! {
    NotifyKind {
        Done = "done",
        Stopped = "stopped",
        Failed = "failed",
        Approval = "approval",
        Question = "question",
    }
}

/// An approval a chat is waiting on.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PendingApproval {
    /// The chat's session id: request ids are only unique within one.
    pub owner: String,
    pub request_id: String,
}

/// The folder an action applies to: a chat's (its worktree, when it has one)
/// or else the project's.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct DirTarget {
    pub project_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chat_id: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct GitStatus {
    pub is_repo: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub root: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    /// Commits ahead/behind the upstream, when there is one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ahead: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub behind: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub upstream: Option<String>,
    /// The upstream branch was deleted on the remote; `ahead` and `behind` are then unknown.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub upstream_gone: Option<bool>,
    pub files: Vec<GitFile>,
    /// A repository with no commits yet: nothing to cut a worktree from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub no_commits: Option<bool>,
    /// The repository has a remote to push to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub has_remote: Option<bool>,
    /// Where a first push sets the upstream; absent when no remote, or several and none chosen.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub push_remote: Option<String>,
    /// The remote's default branch, when the clone recorded it; a PR from it has nowhere to go.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_branch: Option<String>,
    /// Where a PR can be opened (gh installed and a GitHub remote).
    pub can_create_pr: bool,
    /// git itself isn't installed, which is why this isn't a repository.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub git_missing: Option<bool>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct GitFile {
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub old_path: Option<String>,
    /// Two-letter porcelain code, e.g. " M", "A ", "??".
    pub code: String,
    pub staged: bool,
    pub unstaged: bool,
    pub untracked: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct BranchInfo {
    pub branch: String,
    pub pr: PrState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pr_number: Option<f64>,
    /// Present when the PR has checks. Quiet once they have all passed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checks: Option<Vec<PrCheck>>,
}

words! {
    /// Where a branch's pull request stands, for the sidebar's branch badge.
    /// `none`: no PR, or `gh` can't tell (not installed, signed out, no GitHub remote).
    PrState {
        None = "none",
        Open = "open",
        Pending = "pending",
        Failing = "failing",
        Merged = "merged",
        Closed = "closed",
    }
}

/// One check on a pull request, as the sidebar and the details popover draw it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct PrCheck {
    pub name: String,
    pub state: PrCheckState,
}

words! {
    PrCheckState {
        Passed = "passed",
        Failed = "failed",
        Pending = "pending",
    }
}

/// A pull request Klein opened, or the one the branch already had.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct CreatedPr {
    pub url: String,
    pub existed: bool,
}

/// A worktree branch against the branch it was cut from. `contained`: the base
/// already has it. `unknown`: git couldn't say, and the merge button still works.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct MergePreview {
    pub branch: String,
    pub base: String,
    /// Newest first, capped.
    pub commits: Vec<MergeCommit>,
    /// Commits on the worktree branch the base doesn't have.
    pub ahead: f64,
    /// Commits on the base the worktree branch doesn't have.
    pub behind: f64,
    /// How many of those two counts aren't in `commits`.
    pub omitted: f64,
    pub state: MergeState,
    /// Every conflicted path; `conflicts` carries patches for the first few.
    pub conflict_count: f64,
    pub conflicts: Vec<MergeConflict>,
    /// Uncommitted work, which a merge would leave behind.
    pub dirty: bool,
}

/// One commit on a worktree's branch, or on the branch it was cut from.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct MergeCommit {
    pub hash: String,
    pub subject: String,
    pub author: String,
    /// Unix seconds.
    pub at: f64,
    pub lane: MergeLane,
}

words! {
    /// Which line of a merge graph a commit sits on.
    MergeLane {
        Branch = "branch",
        Base = "base",
    }
}

words! {
    /// Whether a worktree branch can merge, read without merging it.
    MergeState {
        Clean = "clean",
        Conflict = "conflict",
        Contained = "contained",
        UnknownWord = "unknown",
    }
}

/// One file the two branches both changed. `patch` is this branch against the
/// base, hunks only, and empty when the conflict isn't textual.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct MergeConflict {
    pub path: String,
    /// Who last changed this file on the base branch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    pub patch: String,
}

/// An entry for the composer's `@` picker.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct FileMatch {
    pub path: String,
    pub directory: bool,
}

/// A folder dropped on a message box: its path in the chat's folder, as `@` has it, or its full path.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct DroppedFolder {
    pub path: String,
    pub inside: bool,
}

/// Every file of the chat's folder, for the side panel's Files tree.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct PanelFileList {
    pub files: Vec<String>,
    pub truncated: bool,
}

/// A file of the chat's folder as the side panel's viewer shows it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct PanelFile {
    pub path: String,
    pub size: f64,
    /// Not text (a NUL byte early on): nothing to show.
    pub binary: bool,
    /// Longer than the viewer reads; `text` is its start.
    pub truncated: bool,
    pub text: String,
}

/// A Browser tab's page as it is now.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PanelBrowserState {
    pub id: String,
    pub url: String,
    pub title: String,
    pub loading: bool,
    pub can_go_back: bool,
    pub can_go_forward: bool,
    /// Set when the page failed to load or crashed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Where a Browser tab's page goes, in the window's CSS pixels.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct PanelBrowserBounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

words! {
    PanelBrowserAction {
        Navigate = "navigate",
        Back = "back",
        Forward = "forward",
        Reload = "reload",
        Stop = "stop",
        External = "external",
        Devtools = "devtools",
    }
}

/// A custom slash command found on disk (Claude commands/skills, Codex prompts).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct CustomCommand {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// Where it came from, for the picker's hint.
    pub source: CustomCommandSource,
    pub kind: CustomCommandKind,
    /// Claude Code finds it itself, so a Claude chat sends `/name` rather than the expanded body.
    pub read_by_claude: bool,
    /// Prompt body with `$ARGUMENTS` (and `$1`…) placeholders.
    pub body: String,
}

words! {
    CustomCommandSource {
        Project = "project",
        User = "user",
        Builtin = "builtin",
    }
}

words! {
    CustomCommandKind {
        Command = "command",
        Skill = "skill",
        Prompt = "prompt",
    }
}

/// An image file's bytes, with the type they turned out to be.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ToolImage {
    pub bytes: Bytes,
    pub mime: String,
}

one_of! {
    ReadDocumentAnswer {
        DocumentFile(DocumentFile),
        HtmlDocumentFile(HtmlDocumentFile),
    }
}
impl ReadDocumentAnswer {
    /// Absolute, so it opens again from any chat.
    pub fn path(&self) -> Option<&String> {
        match self {
            Self::DocumentFile(shape) => Some(&shape.path),
            Self::HtmlDocumentFile(shape) => Some(&shape.path),
            Self::Unknown(_) => None,
        }
    }
    pub fn name(&self) -> Option<&String> {
        match self {
            Self::DocumentFile(shape) => Some(&shape.name),
            Self::HtmlDocumentFile(shape) => Some(&shape.name),
            Self::Unknown(_) => None,
        }
    }
}

/// A PDF the document pane opened: its bytes, where it is, and when it last changed.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct DocumentFile {
    /// Absolute, so it opens again from any chat.
    pub path: String,
    pub name: String,
    pub bytes: Bytes,
    pub modified: f64,
}
fits! { DocumentFile, tags: [], needs: ["path", "name", "bytes", "modified"], knows: ["path", "name", "bytes", "modified"] }

/// HTML stays behind the sandboxed frame's protocol.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct HtmlDocumentFile {
    pub path: String,
    pub name: String,
    pub src: String,
}
fits! { HtmlDocumentFile, tags: [], needs: ["path", "name", "src"], knows: ["path", "name", "src"] }

/// The latest command run in a folder, live or finished, so a panel opened later picks it up.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct RunState {
    pub run_id: String,
    pub command: String,
    /// Its output so far, trimmed to the most recent part.
    pub output: String,
    /// A Stop was sent and it hasn't ended yet; another Stop forces it.
    pub stopping: bool,
    /// Set once it has ended.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end: Option<RunEnd>,
}

/// Everything Settings > Computer shows, read when it opens.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ComputerOverview {
    pub support: ComputerSupport,
    /// One pacman line for everything missing that pacman can install.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub install_missing: Option<String>,
    pub state: ComputerState,
    pub apps: Vec<ComputerApp>,
    /// Persistent agent profiles ("chromium", "foot"...).
    pub profiles: Vec<String>,
    pub audit_dir: String,
    /// Klein's Hyprland plugin (Linux, experimental).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub window_plugin: Option<ComputerOverviewWindowPlugin>,
    /// The Klein browser extension (Linux).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub browser: Option<BrowserOverview>,
}

/// An installed app as Settings > Computer lists it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ComputerApp {
    pub id: String,
    pub name: String,
    /// Terminal, file manager or system settings: off until its class is turned on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<AppClass>,
    /// Why no setting can let an agent use it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blocked: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ComputerOverviewWindowPlugin {
    pub state: ComputerOverviewWindowPluginState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

words! {
    ComputerOverviewWindowPluginState {
        Off = "off",
        Working = "working",
        On = "on",
        Failed = "failed",
    }
}

/// Settings > Computer > Browser: the extension's connection and its setup.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct BrowserOverview {
    /// This Klein serves the extension's socket.
    pub serving: bool,
    /// Another Klein serves it (a second Klein running beside this one).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub busy: Option<bool>,
    /// Browsers with the extension connected now, the most recent first.
    pub connections: Vec<BrowserConnection>,
    pub setup: BrowserSetup,
}

words! {
    RequestComputerPermissionPermission {
        Accessibility = "accessibility",
        ScreenRecording = "screen_recording",
    }
}

words! {
    OpenComputerPrivacyPermission {
        Accessibility = "accessibility",
        ScreenRecording = "screen_recording",
    }
}

/// What the renderer shows of Klein Computer: the live view of `chatId` in the pane, or its thumbnail.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ComputerWatch {
    pub chat_id: String,
    pub mode: ComputerWatchMode,
    /// Device pixels the frame is drawn at.
    pub width: f64,
}

words! {
    ComputerWatchMode {
        Live = "live",
        Thumbnail = "thumbnail",
    }
}

words! {
    PairedComputerViewAction {
        Begin = "begin",
        Frame = "frame",
        End = "end",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct PairedComputerViewAnswer {
    pub state: PairedComputerViewAnswerState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image: Option<String>,
}

words! {
    PairedComputerViewAnswerState {
        Active = "active",
        Hidden = "hidden",
        Ended = "ended",
        Denied = "denied",
        Missing = "missing",
    }
}

one_of! {
    /// The user's input over a taken-over live view, in desktop pixels.
    ComputerInput {
        Move(ComputerInputMove),
        DownOrUp(ComputerInputDownOrUp),
        Scroll(ComputerInputScroll),
        Key(ComputerInputKey),
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "type", rename = "move")]
pub struct ComputerInputMove {
    pub x: f64,
    pub y: f64,
}
fits! { ComputerInputMove, tags: [("type", &["move"])], needs: ["x", "y"], knows: ["type", "x", "y"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ComputerInputDownOrUp {
    pub r#type: ComputerInputDownOrUpType,
    pub button: PointerButton,
}
fits! { ComputerInputDownOrUp, tags: [("type", &["down", "up"])], needs: ["type", "button"], knows: ["type", "button"] }

words! {
    ComputerInputDownOrUpType {
        Down = "down",
        Up = "up",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "type", rename = "scroll")]
pub struct ComputerInputScroll {
    pub dx: f64,
    pub dy: f64,
}
fits! { ComputerInputScroll, tags: [("type", &["scroll"])], needs: ["dx", "dy"], knows: ["type", "dx", "dy"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "type", rename = "key")]
pub struct ComputerInputKey {
    pub key: DomKey,
}
fits! { ComputerInputKey, tags: [("type", &["key"])], needs: ["key"], knows: ["type", "key"] }

/// Settings > Computer's Omarchy rows.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ComputerOmarchy {
    pub bind: ComputerOmarchyBind,
    pub plugin: ComputerOmarchyPlugin,
}

one_of! {
    ComputerOmarchyBind {
        Unavailable(ComputerOmarchyBindUnavailable),
        Installed(ComputerOmarchyBindInstalled),
        Conflict(ComputerOmarchyBindConflict),
        Available(ComputerOmarchyBindAvailable),
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "state", rename = "unavailable")]
pub struct ComputerOmarchyBindUnavailable {
    pub reason: String,
}
fits! { ComputerOmarchyBindUnavailable, tags: [("state", &["unavailable"])], needs: ["reason"], knows: ["state", "reason"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "state", rename = "installed")]
pub struct ComputerOmarchyBindInstalled {
    pub file: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub applied: Option<bool>,
}
fits! { ComputerOmarchyBindInstalled, tags: [("state", &["installed"])], needs: ["file"], knows: ["state", "file", "applied"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", tag = "state", rename = "conflict")]
pub struct ComputerOmarchyBindConflict {
    pub file: String,
    pub bound_to: String,
}
fits! { ComputerOmarchyBindConflict, tags: [("state", &["conflict"])], needs: ["file", "boundTo"], knows: ["state", "file", "boundTo"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "state", rename = "available")]
pub struct ComputerOmarchyBindAvailable {
    pub file: String,
    pub lines: String,
}
fits! { ComputerOmarchyBindAvailable, tags: [("state", &["available"])], needs: ["file", "lines"], knows: ["state", "file", "lines"] }

one_of! {
    ComputerOmarchyPlugin {
        Unavailable(ComputerOmarchyPluginUnavailable),
        Available(ComputerOmarchyPluginAvailable),
        Installed(ComputerOmarchyPluginInstalled),
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "state", rename = "unavailable")]
pub struct ComputerOmarchyPluginUnavailable {
    pub reason: String,
}
fits! { ComputerOmarchyPluginUnavailable, tags: [("state", &["unavailable"])], needs: ["reason"], knows: ["state", "reason"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "state", rename = "available")]
pub struct ComputerOmarchyPluginAvailable {
    pub target: String,
}
fits! { ComputerOmarchyPluginAvailable, tags: [("state", &["available"])], needs: ["target"], knows: ["state", "target"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "state", rename = "installed")]
pub struct ComputerOmarchyPluginInstalled {
    pub target: String,
    pub enabled: bool,
    pub outdated: bool,
}
fits! { ComputerOmarchyPluginInstalled, tags: [("state", &["installed"])], needs: ["target", "enabled", "outdated"], knows: ["state", "target", "enabled", "outdated"] }

words! {
    InstallCliAnswerStatus {
        Installed = "installed",
        Updated = "updated",
        Present = "present",
    }
}

/// What Settings shows about the running app.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct AboutInfo {
    pub version: String,
    pub electron: String,
    pub update: UpdateStatus,
}

/// Where the app's own updates stand. `unsupported` builds update some other
/// way (a system package) or not at all (a development run); `note` says which.
/// `available`: a Linux package, which only checks, is behind the releases.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct UpdateStatus {
    pub state: UpdateStatusState,
    /// When the last check finished, in ms since the epoch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checked_at: Option<f64>,
    /// The newer version, while it downloads, once it is ready, or when it is available.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    /// How much of it has downloaded, 0 to 100, once the first part arrives.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub percent: Option<f64>,
    /// Where to get an `available` release.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// When Klein tries again after an `error`; absent once it waits for the next scheduled check.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retry_at: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

words! {
    UpdateStatusState {
        Idle = "idle",
        Checking = "checking",
        Current = "current",
        Downloading = "downloading",
        Ready = "ready",
        Available = "available",
        Error = "error",
        Unsupported = "unsupported",
    }
}

/// An MCP server that didn't connect when an agent last started it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct McpStanding {
    pub server: String,
    pub provider: ProviderId,
    /// The added account it ran on, by name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account: Option<String>,
    /// What is wrong, after the server's name: "needs you to sign in".
    pub message: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct WorkspaceChange {
    pub projects: Vec<Project>,
    pub chats: Vec<ChatSummary>,
    /// Absent from a background service from before an update.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub removed_projects: Option<Vec<RemovedProject>>,
}

/// Event envelope pushed from main to renderer. `raw` is stripped before IPC.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct EventEnvelope {
    pub session_id: String,
    /// Local Codex messages may ask a question answered by a follow-up prompt.
    pub event: AgentEvent,
    /// Prompt sent by another device, before its turn starts or enters the queue.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input: Option<TranscriptMessage>,
}

/// An event from a side question's copy of a chat.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SideEnvelope {
    pub side_id: String,
    pub event: AgentEvent,
}

/// Live push-sync delta pushed by a remote computer whenever its projects or sessions change.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct RemoteWorkspaceUpdate {
    pub connection_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub projects: Option<Vec<ServerFolder>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sessions: Option<Vec<RemoteSessionSummary>>,
}

/// An agent that has had nothing to do for a while, which Klein would end to free its memory.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AgentIdle {
    pub session_id: String,
    /// Messages in the chat, to tell on waking whether anything was added meanwhile.
    pub messages: f64,
    /// The chat has to have been off screen since then.
    pub unseen_since: f64,
    /// It starts again on the accounts there are now, also when its chat is on screen.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub renew: Option<bool>,
}

/// A session whose event stream stopped without the agent ending it: the
/// process died, or its server connection dropped. `reattaching` means main
/// will pick it back up by itself once the server is reachable again.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SessionLost {
    pub session_id: String,
    /// Why, when nothing else says; empty when the stream just stopped or its error is in the transcript.
    pub reason: String,
    pub reattaching: bool,
    /// Its server was removed from Klein; adding it back makes the chat resumable.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub removed: Option<bool>,
}

/// A lost remote session picked back up, with where its turns stand on the server.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SessionRestored {
    pub session_id: String,
    /// A turn is still running there.
    pub running: bool,
    /// The turn running there, which may be one that was queued when the session detached.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_turn_id: Option<String>,
    /// Prompts the server still holds in its queue.
    pub queued_turn_ids: Vec<String>,
    /// Those of them a Stop left waiting for the user.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub held_turn_ids: Option<Vec<String>>,
    /// Turns the server finished recently, some perhaps while detached.
    pub settled_turn_ids: Vec<String>,
    /// Prompts the server steered into a running or settled turn while detached.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub steered_turn_ids: Option<Vec<String>>,
    /// Everything it did while detached follows as events.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub replayed: Option<bool>,
    /// It couldn't replay that, and something ran there.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub missed_output: Option<bool>,
}

words! {
    MenuCommand {
        NewTab = "new-tab",
        CloseTab = "close-tab",
        ReopenTab = "reopen-tab",
        Search = "search",
        Find = "find",
        ToggleHistory = "toggle-history",
        OpenProject = "open-project",
        NextTab = "next-tab",
        PrevTab = "prev-tab",
        NextAttention = "next-attention",
        Help = "help",
        Settings = "settings",
        Review = "review",
        Run = "run",
        Checklist = "checklist",
        ChooseModel = "choose-model",
        Dictate = "dictate",
        PinChat = "pin-chat",
    }
}

/// What a turn did to the working tree, pushed once it settles.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct TurnChanges {
    pub session_id: String,
    pub turn_id: String,
    pub files: Vec<FileDiff>,
    /// Files changed past those listed in `files`, which is capped.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub more: Option<f64>,
    /// "git": exact, from checkpoints. "agent": as the provider reported it.
    pub source: TurnChangesSource,
    /// A checkpoint exists, so the files can be restored to before this turn.
    pub restorable: bool,
}

words! {
    TurnChangesSource {
        Git = "git",
        Agent = "agent",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct OnChatTitleEvent {
    pub chat_id: String,
    pub title: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct OnThreadRequestEvent {
    pub id: String,
    pub request: ThreadRequest,
}

one_of! {
    /// What an agent's thread tools ask of the window (main/threads.ts), which
    /// owns the tabs: start a new chat, or send to one, as if the user had typed
    /// there. Answered with the chat's id, or an error.
    ThreadRequest {
        Start(ThreadRequestStart),
        Send(ThreadRequestSend),
    }
}
impl ThreadRequest {
    /// What the agent gets: the prompt, with who sent it.
    pub fn text(&self) -> Option<&String> {
        match self {
            Self::Start(shape) => Some(&shape.text),
            Self::Send(shape) => Some(&shape.text),
            Self::Unknown(_) => None,
        }
    }
    /// What the conversation shows, and the new chat's title comes from: the prompt alone.
    pub fn shown(&self) -> Option<&String> {
        match self {
            Self::Start(shape) => Some(&shape.shown),
            Self::Send(shape) => Some(&shape.shown),
            Self::Unknown(_) => None,
        }
    }
    /// Who the conversation says sent it.
    pub fn origin(&self) -> Option<&MessageOrigin> {
        match self {
            Self::Start(shape) => Some(&shape.origin),
            Self::Send(shape) => Some(&shape.origin),
            Self::Unknown(_) => None,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", tag = "kind", rename = "start")]
pub struct ThreadRequestStart {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub execution: Option<ExecutionHint>,
    pub project_id: String,
    pub provider: ProviderId,
    pub mode: PermissionMode,
    pub worktree: bool,
    /// What the agent gets: the prompt, with who sent it.
    pub text: String,
    /// What the conversation shows, and the new chat's title comes from: the prompt alone.
    pub shown: String,
    /// Who the conversation says sent it.
    pub origin: MessageOrigin,
    /// The chat whose agent asked: a subthread's tab opens under it.
    pub started_by: String,
    /// A top-level thread of its own, not a subthread of the asking chat.
    pub independent: bool,
    /// Its model, when the agent picked one; else the agent's default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// Its reasoning effort, when the agent picked one; else the default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<ReasoningEffort>,
}
fits! { ThreadRequestStart, tags: [("kind", &["start"])], needs: ["projectId", "provider", "mode", "worktree", "text", "shown", "origin", "startedBy", "independent"], knows: ["kind", "execution", "projectId", "provider", "mode", "worktree", "text", "shown", "origin", "startedBy", "independent", "model", "effort"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", tag = "kind", rename = "send")]
pub struct ThreadRequestSend {
    pub chat_id: String,
    /// The chat whose agent asked: a chat with no tab opens beside it.
    pub from: String,
    /// What the agent gets: the message, with who sent it.
    pub text: String,
    /// What the conversation shows.
    pub shown: String,
    /// Who the conversation says sent it.
    pub origin: MessageOrigin,
    /// While a turn runs, steer it now instead of waiting in the queue.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub steer: Option<bool>,
}
fits! { ThreadRequestSend, tags: [("kind", &["send"])], needs: ["chatId", "from", "text", "shown", "origin"], knows: ["kind", "chatId", "from", "text", "shown", "origin", "steer"] }

/// A thread an agent started that reports back to it (start_thread's
/// report_back, review), as the starting chat's card shows it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ThreadReport {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub machine: Option<String>,
    /// The started thread's chat.
    pub chat_id: String,
    /// The chat whose agent started it, which shows the card.
    pub parent_chat_id: String,
    pub provider: ProviderId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    pub title: String,
    /// What it was asked.
    pub task: String,
    pub status: ThreadReportStatus,
    pub started_at: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<f64>,
    /// Its reply, once it has finished.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    /// A review's verdict, once it has one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub verdict: Option<ThreadReportVerdict>,
    /// It is a thread of its own now (the user moved it to the top level): it no longer reports back.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub independent: Option<bool>,
}

words! {
    ThreadReportStatus {
        Running = "running",
        Completed = "completed",
        Failed = "failed",
        Stopped = "stopped",
    }
}

words! {
    ThreadReportVerdict {
        Approve = "approve",
        Revise = "revise",
    }
}

/// Streamed output of a command started from the run panel.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct RunOutput {
    pub run_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chunk: Option<String>,
    #[serde(
        default,
        with = "crate::json::maybe_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub exit_code: Option<Option<f64>>,
    /// The signal that ended it, when one did.
    #[serde(
        default,
        with = "crate::json::maybe_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub signal: Option<Option<String>>,
    /// Someone pressed Stop (or closed what it ran in).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stopped: Option<bool>,
    /// It never started: the shell couldn't be spawned.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failed: Option<bool>,
}

one_of! {
    /// What main tells the renderer about Klein Computer, on "klein:computer".
    ComputerEvent {
        Prompt(ComputerEventPrompt),
        PromptClosed(ComputerEventPromptClosed),
        State(ComputerEventState),
        Show(ComputerEventShow),
        Settings(ComputerEventSettings),
        Plugin(ComputerEventPlugin),
        Action(ComputerEventAction),
        FirstAction(ComputerEventFirstAction),
        Stalled(ComputerEventStalled),
        Accent(ComputerEventAccent),
        Browser(ComputerEventBrowser),
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "type", rename = "prompt")]
pub struct ComputerEventPrompt {
    pub prompt: ComputerPrompt,
}
fits! { ComputerEventPrompt, tags: [("type", &["prompt"])], needs: ["prompt"], knows: ["type", "prompt"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(
    default,
    rename_all = "camelCase",
    tag = "type",
    rename = "prompt-closed"
)]
pub struct ComputerEventPromptClosed {
    pub chat_id: String,
    pub id: String,
    pub answer: ComputerEventPromptClosedAnswer,
}
fits! { ComputerEventPromptClosed, tags: [("type", &["prompt-closed"])], needs: ["chatId", "id", "answer"], knows: ["type", "chatId", "id", "answer"] }

words! {
    ComputerEventPromptClosedAnswer {
        Closed = "closed",
        Allow = "allow",
        Always = "always",
        Chat = "chat",
        Deny = "deny",
        Done = "done",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "type", rename = "state")]
pub struct ComputerEventState {
    pub state: ComputerState,
}
fits! { ComputerEventState, tags: [("type", &["state"])], needs: ["state"], knows: ["type", "state"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", tag = "type", rename = "show")]
pub struct ComputerEventShow {
    pub chat_id: String,
}
fits! { ComputerEventShow, tags: [("type", &["show"])], needs: ["chatId"], knows: ["type", "chatId"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "type", rename = "settings")]
pub struct ComputerEventSettings {
    pub computer: ComputerSettings,
}
fits! { ComputerEventSettings, tags: [("type", &["settings"])], needs: ["computer"], knows: ["type", "computer"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "type", rename = "plugin")]
pub struct ComputerEventPlugin {
    pub status: ComputerEventPluginStatus,
}
fits! { ComputerEventPlugin, tags: [("type", &["plugin"])], needs: ["status"], knows: ["type", "status"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ComputerEventPluginStatus {
    pub state: ComputerEventPluginStatusState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

words! {
    ComputerEventPluginStatusState {
        Off = "off",
        Working = "working",
        On = "on",
        Failed = "failed",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "type", rename = "action")]
pub struct ComputerEventAction {
    pub action: ComputerAction,
}
fits! { ComputerEventAction, tags: [("type", &["action"])], needs: ["action"], knows: ["type", "action"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(
    default,
    rename_all = "camelCase",
    tag = "type",
    rename = "first-action"
)]
pub struct ComputerEventFirstAction {
    pub chat_id: String,
}
fits! { ComputerEventFirstAction, tags: [("type", &["first-action"])], needs: ["chatId"], knows: ["type", "chatId"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", tag = "type", rename = "stalled")]
pub struct ComputerEventStalled {
    pub chat_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}
fits! { ComputerEventStalled, tags: [("type", &["stalled"])], needs: ["chatId"], knows: ["type", "chatId", "reason"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "type", rename = "accent")]
pub struct ComputerEventAccent {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
}
fits! { ComputerEventAccent, tags: [("type", &["accent"])], needs: [], knows: ["type", "color"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "type", rename = "browser")]
pub struct ComputerEventBrowser {}
fits! { ComputerEventBrowser, tags: [("type", &["browser"])], needs: [], knows: ["type"] }

/// A frame of a chat's agent desktop, on "klein:computer-frame".
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ComputerFrame {
    pub chat_id: String,
    pub seq: f64,
    /// JPEG.
    pub image: Bytes,
    /// The desktop's size; the pointer and the actions' points are in it.
    pub width: f64,
    pub height: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pointer: Option<ComputerFramePointer>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ComputerFramePointer {
    pub x: f64,
    pub y: f64,
}

/// A change to a chat made away from this window (from a phone), for its tab to follow.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ChatChange {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub relocation: Option<ChatChangeRelocation>,
    /// A command of this chat made a worktree on another computer, and there is something to ask about it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub setup: Option<WorktreeSetupReport>,
    pub chat_id: String,
    /// A paired device switched providers. Rebind the open tab before its next turn starts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handoff: Option<ChatChangeHandoff>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pinned: Option<bool>,
    /// Archived from a phone: the window leaves it. False: its agent finished or needs the user, so it is back.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archived: Option<bool>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ChatChangeRelocation {
    pub result: StartSessionResult,
    pub label: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ChatChangeHandoff {
    pub previous_session_id: String,
    pub result: StartSessionResult,
}

// ---- shared/machines.ts ----

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct MachineSnapshot {
    pub machines: Vec<MachineView>,
    pub settings: MachineSettings,
    pub jobs: Vec<MachineJob>,
    pub workspaces: Vec<WorkspaceLink>,
    pub pending: Vec<MachineSnapshotPending>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct MachineView {
    pub connection: ConnectionInfo,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub health: Option<MachineHealth>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sampled_at: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub providers: Option<Vec<MachineViewProvider>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub latency_ms: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct MachineSettings {
    pub host_compute: bool,
    /// Whether a project's files that look like secrets may go to a computer, by
    /// project and then by the computer's identity, so a replaced one is asked
    /// about again. Nothing means not asked yet.
    pub secrets: Map<Map<bool>>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct MachineJob {
    pub id: String,
    pub connection_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub identity: Option<String>,
    /// Binds idempotent requests to the exact command and dispatch options.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_hash: Option<String>,
    pub project_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chat_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_id: Option<String>,
    /// The project's setup command for a new worktree: its chat says how it went.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub setup: Option<bool>,
    pub started_at: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<CommandSummary>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Links a worktree to the working directory its patch belongs to.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct WorkspaceLink {
    pub id: String,
    pub connection_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub identity: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin_identity: Option<String>,
    pub project_id: String,
    pub origin: String,
    pub origin_cwd: String,
    pub workspace: IsolatedWorkspace,
    pub bytes: f64,
    pub omitted: f64,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chat_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub undo: Option<WorkspaceLinkUndo>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checkpoint: Option<WorkspaceLinkCheckpoint>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checkpoint_error: Option<String>,
    /// Files that look like secrets and stayed in `cwd`, until the user answers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub withheld: Option<WorkspaceLinkWithheld>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct WorkspaceLinkUndo {
    pub from: String,
    pub to: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct WorkspaceLinkCheckpoint {
    pub tree: String,
    pub saved_at: f64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct WorkspaceLinkWithheld {
    pub cwd: String,
    pub files: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct MachineSnapshotPending {
    pub chat_id: String,
    pub connection_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub identity: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resume: Option<bool>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ExecutionHint {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub machine: Option<ExecutionTarget>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platform: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tools: Option<Vec<String>>,
    #[serde(rename = "gpuMB", default, skip_serializing_if = "Option::is_none")]
    pub gpu_mb: Option<f64>,
}

/// "local" or a saved connection id. Work without one stays on the computer it started on.
pub type ExecutionTarget = String;

/// What devices paired with this computer may do here. They share one token,
/// so it holds for all of them. Chatting is always possible while Remote
/// Access is on.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct PairedAccess {
    /// Terminals, commands and project files.
    pub work: bool,
    /// This computer's own screen.
    pub screen: bool,
    /// Their agents may ask to use apps here. Each one is still approved at this computer.
    pub agents: bool,
}

words! {
    AccessLevel {
        Chat = "chat",
        Work = "work",
        Screen = "screen",
    }
}

/// A path in the folder a chat works in.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct BrowseLocation {
    pub chat_id: String,
    pub path: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct MachineFilesResult {
    pub entries: Vec<MachineFilesResultEntry>,
    pub truncated: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct MachineFilesResultEntry {
    pub name: String,
    pub folder: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct MachineFileResult {
    pub size: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    pub truncated: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct MachinePreviewParams {
    pub chat_id: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct MachinePreviewResult {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blocked: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct MachineSecretsParams {
    pub id: String,
    pub send: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct MachineSecretsResult {
    pub files: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct MachineForgetSecretsParams {
    pub project_id: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct MachineJobParams {
    pub connection_id: String,
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cancel: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wait_ms: Option<f64>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct MachineArtifactParams {
    pub connection_id: String,
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct MachineReviewParams {
    pub id: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct MachineApplyParams {
    pub id: String,
    pub from: String,
    pub to: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub undo: Option<bool>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct MachineDiscardParams {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub connection_id: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct MachineMove {
    pub chat_id: String,
    pub connection_id: String,
    pub action: MachineMoveAction,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resume: Option<bool>,
}

words! {
    MachineMoveAction {
        Move = "move",
        Fork = "fork",
        After = "after",
        Cancel = "cancel",
        Recover = "recover",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct MachineMoveResult {
    pub chat_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<StartSessionResult>,
}

// ---- shared/pets.ts ----

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PetSettings {
    /// The pet every chat gets, unless its agent or project has its own; empty for none.
    pub id: String,
    pub visibility: PetVisibility,
    pub size: PetSize,
    /// Pets in the chat list, beside chats that are working or need you.
    pub chat_list: bool,
    /// A pet per agent, over the default one.
    pub by_provider: Map<String>,
}

words! {
    /// Show the pet all the time, or only while the chat is busy or needs you.
    PetVisibility {
        Always = "always",
        Busy = "busy",
    }
}

words! {
    PetSize {
        Small = "small",
        Medium = "medium",
        Large = "large",
    }
}

/// A pet folder, as Settings and the composer know it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PetInfo {
    /// `<source>:<folder>`, e.g. `klein:miku`; what settings remember.
    pub id: String,
    pub source: PetSource,
    /// The folder's name.
    pub folder: String,
    pub name: String,
    pub description: String,
    /// 1: the nine states. 2: those and sixteen look directions.
    pub version: f64,
    /// Sheet modification time, so a redrawn sheet isn't served from cache.
    pub updated_at: f64,
    /// Why the pet can't be shown; the rest is what could be read.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

words! {
    /// Where a pet's folder is: Klein's pets folder, or Codex's.
    PetSource {
        Klein = "klein",
        Codex = "codex",
    }
}

// ---- shared/provider-accounts.ts ----

/// The accounts as last seen, and what happens once one is used up.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct AccountsStanding {
    pub accounts: Vec<ProviderAccountStatus>,
    pub switching: AccountSwitching,
}

/// A sign-in on its way.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct AccountSignIn {
    pub provider: ProviderId,
    /// The account being signed in again; absent while a new one is added.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    pub status: AccountSignInStatus,
    /// The provider's sign-in page, for when the browser didn't open by itself.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

words! {
    AccountSignInStatus {
        Starting = "starting",
        Browser = "browser",
        Checking = "checking",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AccountsUpdate {
    /// Null once none is running.
    pub sign_in: Option<AccountSignIn>,
    /// The accounts themselves changed: look again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub changed: Option<bool>,
    /// Chats that run on this account from their next message on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub moved: Option<AccountsUpdateMoved>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AccountsUpdateMoved {
    pub session_ids: Vec<String>,
    pub account: String,
}

// ---- shared/references.ts ----

one_of! {
    /// What a prompt points at: a whole reply it answers, as the text alone; a
    /// passage of one, in the prompt's text; or another Klein thread. A plain quote
    /// stays a string, as transcripts have always kept it. A note without a label is
    /// from before passages sat in the text, or imported.
    Reference {
        Text(String),
        TextNote(ReferenceTextNote),
        PassageReference(PassageReference),
        ThreadReference(ThreadReference),
        Mention(Mention),
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ReferenceTextNote {
    pub text: String,
    pub note: String,
}
fits! { ReferenceTextNote, tags: [], needs: ["text", "note"], knows: ["text", "note"] }

/// A passage of a reply and what the user said about it, where `label` is in the text (passages.ts).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct PassageReference {
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    pub label: String,
}
fits! { PassageReference, tags: [], needs: ["text", "label"], knows: ["text", "note", "label"] }

/// Another thread (a Klein chat) the prompt refers to, by id, with its title as
/// it was then. Main gives the agent its latest messages; the prompt's text
/// doesn't carry them.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ThreadReference {
    pub thread: String,
    pub title: String,
    /// What the text calls it, as `@label`; without one it rode along beside the text.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}
fits! { ThreadReference, tags: [], needs: ["thread", "title"], knows: ["thread", "title", "label"] }

one_of! {
    /// Something picked from the composer's `@` menu that sits in the text itself,
    /// as `@label`: a model to hand work to, a computer to run it on, or a file.
    Mention {
        Model(MentionModel),
        Machine(MentionMachine),
        File(MentionFile),
    }
}
impl Mention {
    pub fn label(&self) -> Option<&String> {
        match self {
            Self::Model(shape) => Some(&shape.label),
            Self::Machine(shape) => Some(&shape.label),
            Self::File(shape) => Some(&shape.label),
            Self::Unknown(_) => None,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "mention", rename = "model")]
pub struct MentionModel {
    pub label: String,
    pub agent: ProviderId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    pub name: String,
}
fits! { MentionModel, tags: [("mention", &["model"])], needs: ["label", "agent", "name"], knows: ["mention", "label", "agent", "model", "name"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "mention", rename = "machine")]
pub struct MentionMachine {
    pub label: String,
    pub machine: String,
}
fits! { MentionMachine, tags: [("mention", &["machine"])], needs: ["label", "machine"], knows: ["mention", "label", "machine"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "mention", rename = "file")]
pub struct MentionFile {
    pub label: String,
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub directory: Option<bool>,
}
fits! { MentionFile, tags: [("mention", &["file"])], needs: ["label", "path"], knows: ["mention", "label", "path", "directory"] }

// ---- shared/remote.ts ----

/// The card for a step an agent hands to the person, on some computer's real screen.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", tag = "kind", rename = "screen")]
pub struct ScreenPrompt {
    pub id: String,
    pub chat_id: String,
    pub reason: String,
    /// REMOTE_SELF, or the paired computer's connection id.
    pub computer: String,
    pub computer_name: String,
}
fits! { ScreenPrompt, tags: [("kind", &["screen"])], needs: ["id", "chatId", "reason", "computer", "computerName"], knows: ["id", "chatId", "kind", "reason", "computer", "computerName"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct RemoteControlState {
    /// Turned on here, by the person at this computer.
    pub enabled: bool,
    pub controllers: Vec<RemoteController>,
}

/// A device with this computer's screen, or another's through it, open now.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct RemoteController {
    pub id: String,
    /// "Ada's iPhone", as it calls itself, or its address.
    pub device: String,
    /// Set when it is another computer's screen, relayed through this one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub through: Option<String>,
    /// The agent's private desktop rather than the real screen.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_desktop: Option<bool>,
    pub view_only: bool,
    pub since: f64,
}

/// What paired devices may do here, and what they did with the screen.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct RemoteControlOverview {
    pub access: PairedAccess,
    /// Whether this computer's own screen can be shown, whatever the setting says.
    pub screen: RemoteComputer,
    /// Devices can reach this computer at all (Remote Access).
    pub remote_access: bool,
    pub log: Vec<RemoteLogEntry>,
}

/// One line of this computer's log: when and which device, never what.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct RemoteLogEntry {
    pub at: f64,
    /// Absent while it lasts, or when Klein was killed meanwhile.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<f64>,
    pub device: String,
    pub address: String,
    pub screen: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub view_only: Option<bool>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct RemoteOpenRequest {
    /// Made up by the window, so events that overtake the reply find their viewer.
    pub viewer: String,
    /// A paired computer, by connection id.
    pub computer: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handoff: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub view_only: Option<bool>,
}

one_of! {
    /// What main tells the window, on "klein:remote".
    RemoteEvent {
        State(RemoteEventState),
        Message(RemoteEventMessage),
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "type", rename = "state")]
pub struct RemoteEventState {
    pub state: RemoteControlState,
}
fits! { RemoteEventState, tags: [("type", &["state"])], needs: ["state"], knows: ["type", "state"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "type", rename = "message")]
pub struct RemoteEventMessage {
    pub viewer: String,
    pub message: RemoteHostMessage,
}
fits! { RemoteEventMessage, tags: [("type", &["message"])], needs: ["viewer", "message"], knows: ["type", "viewer", "message"] }

/// One H.264 access unit for a viewer, on "klein:remote-frame". Sent as is, never as base64.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct RemoteFrame {
    pub viewer: String,
    pub seq: f64,
    pub keyframe: bool,
    pub data: Bytes,
}

// ---- shared/sites.ts ----

/// What Klein keeps about a published site (userData/sites/sites.json); never its password.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SiteSummary {
    /// Klein's id for it, the `site` an agent passes to update it.
    pub id: String,
    pub title: String,
    pub host: SiteHost,
    pub access: SiteAccess,
    pub url: String,
    pub published_at: f64,
    pub created_at: f64,
    /// The chat that published it last.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chat_id: Option<String>,
    /// Klein can show its password (it made one up, and the keyring keeps it).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub password_kept: Option<bool>,
    /// Klein can republish it without asking for the password again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key_kept: Option<bool>,
    /// How many files went up last time.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub files: Option<f64>,
}

words! {
    SiteHost {
        Cloudflare = "cloudflare",
        Github = "github",
        Tailnet = "tailnet",
        Funnel = "funnel",
    }
}

words! {
    SiteAccess {
        Public = "public",
        Password = "password",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct SitesUnpublishAnswer {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct SitesChangePasswordAnswer {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub password: Option<String>,
}

one_of! {
    SitesEvent {
        Question(SitesEventQuestion),
        QuestionClosed(SitesEventQuestionClosed),
        List(SitesEventList),
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "type", rename = "question")]
pub struct SitesEventQuestion {
    pub question: SiteQuestion,
}
fits! { SitesEventQuestion, tags: [("type", &["question"])], needs: ["question"], knows: ["type", "question"] }

/// A question card Klein itself puts in a chat (not the agent's), answered over sites:answer.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SiteQuestion {
    pub id: String,
    pub chat_id: String,
    pub title: String,
    /// What is about to go out: where it is, how many files and how big, the first few by name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    pub questions: Vec<SiteQuestionQuestion>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SiteQuestionQuestion {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub header: Option<String>,
    pub question: String,
    pub options: Vec<SiteQuestionQuestionOption>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allow_other: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secret: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub optional: Option<bool>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct SiteQuestionQuestionOption {
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "type", rename = "question-closed")]
pub struct SitesEventQuestionClosed {
    pub id: String,
}
fits! { SitesEventQuestionClosed, tags: [("type", &["question-closed"])], needs: ["id"], knows: ["type", "id"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, tag = "type", rename = "list")]
pub struct SitesEventList {
    pub sites: Vec<SiteSummary>,
}
fits! { SitesEventList, tags: [("type", &["list"])], needs: ["sites"], knows: ["type", "sites"] }

// ---- shared/themes.ts ----

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ThemeInfo {
    /// "klein", "catppuccin", "omarchy", or "custom:`<file>`".
    pub id: String,
    pub name: String,
    pub source: ThemeInfoSource,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub light: Option<ThemePalette>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dark: Option<ThemePalette>,
    /// Custom themes: the file it was read from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    /// Custom themes: why the file couldn't be used.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// Omarchy: the theme it follows, e.g. "hatsune-miku".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub following: Option<String>,
}

words! {
    ThemeInfoSource {
        Builtin = "builtin",
        Omarchy = "omarchy",
        Custom = "custom",
    }
}

/// One mode of a theme, and the format of a theme file's `light` and `dark`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ThemePalette {
    /// The chat and its panes.
    pub background: String,
    /// Text.
    pub foreground: String,
    /// Selection, focus, links, "done" badges.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub accent: Option<String>,
    /// The sidebar around the chat; derived from the background when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sidebar: Option<String>,
    /// Secondary text; derived from foreground and background when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub muted: Option<String>,
    /// Menus, dropdowns and dialogs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub popover: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub red: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub orange: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub yellow: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub green: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cyan: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blue: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub magenta: Option<String>,
}

// ---- shared/timeline-rows.ts ----

/// On an item whose long text was cut: which stored body has the rest.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Cut {
    pub id: f64,
    /// The body the row had before the item grew. A window still showing the
    /// item as it loaded it goes on from there, so it stays as long as the row.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub was: Option<f64>,
    /// What a cut command's test run came to: only the whole command tells.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tests: Option<CutTests>,
    /// The totals that run printed, which the cut output may no longer hold.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub test_counts: Option<TestCounts>,
}

words! {
    CutTests {
        Passed = "passed",
        Failed = "failed",
        Run = "run",
    }
}

/// What a save changes: `rows` take the place of every saved row past `after`,
/// or of the whole timeline without one. A row's number is never used again, so
/// a change made against rows that were since replaced is noticed.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct TimelineChange {
    /// Save count seen by the window. Another window can change a row in place.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub saves: Option<f64>,
    /// Something else saved the chat meanwhile, and these are all of the window's
    /// items: they take its place unless a message in it is missing here. The save
    /// count goes on from this number, which nobody else can have seen.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub take: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub after: Option<f64>,
    pub rows: Vec<RowChange>,
}

one_of! {
    /// One row of a timeline as the window sends it: a saved row left as it is, a
    /// saved row with new contents, or a new one.
    RowChange {
        Number(f64),
        RowItem(RowChangeRowItem),
        RowChange(RowChangeRowChange),
        Item(RowChangeItem),
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct RowChangeRowItem {
    pub row: f64,
    pub item: Value,
}
fits! { RowChangeRowItem, tags: [], needs: ["row", "item"], knows: ["row", "item"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct RowChangeRowChange {
    pub row: f64,
    pub change: StepsChange,
}
fits! { RowChangeRowChange, tags: [], needs: ["row", "change"], knows: ["row", "change"] }

/// A subagent whose own fields or steps changed: its unchanged steps are named by their place in the saved row.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct StepsChange {
    pub card: Map<Value>,
    pub steps: Vec<StepsChangeStep>,
}

one_of! {
    StepsChangeStep {
        Number(f64),
        AtChange(StepsChangeStepAtChange),
        Item(StepsChangeStepItem),
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct StepsChangeStepAtChange {
    pub at: f64,
    pub change: StepsChange,
}
fits! { StepsChangeStepAtChange, tags: [], needs: ["at", "change"], knows: ["at", "change"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct StepsChangeStepItem {
    pub item: Value,
}
fits! { StepsChangeStepItem, tags: [], needs: ["item"], knows: ["item"] }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct RowChangeItem {
    pub item: Value,
}
fits! { RowChangeItem, tags: [], needs: ["item"], knows: ["item"] }

/// The fields a cut item was cut in, whole.
pub type Body = Map<Value>;
