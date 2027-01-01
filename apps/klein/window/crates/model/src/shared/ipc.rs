//! The constants and rules of `shared/ipc.ts`. Its types are the wire crate's.

use klein_wire::{
    ChatFilter, MenuCommand, ModelSelection, PermissionMode, PinnedModel, ProviderId, Settings,
};
use serde_json::Value;
use std::collections::HashSet;
use std::sync::LazyLock;

use crate::js::{self, re};

/// The always-present connection that runs agents on this computer.
pub const LOCAL_CONNECTION_ID: &str = "local";
/// Local chats without a project share a sidebar group, never a registered folder. The empty string still means a
/// server draft waiting for a folder.
pub const NO_PROJECT: &str = "no-project";
pub const SUPPORT_EMAIL: &str = "hello@yves.computer";
/// Where a repository can commit its worktree setup, relative to the project folder.
pub const WORKTREE_SETUP_FILE: &str = ".klein/worktree.json";

pub const MAX_ATTACHMENTS_PER_TURN: usize = 8;
pub const MAX_ATTACHMENT_BYTES: f64 = 20.0 * 1024.0 * 1024.0;
pub const MAX_ATTACHMENTS_TOTAL_BYTES: f64 = 50.0 * 1024.0 * 1024.0;

/// Every agent, in the order Klein lists them, with its name.
pub const PROVIDER_LABELS: [(ProviderId, &str); 6] = [
    (ProviderId::Codex, "Codex"),
    (ProviderId::Claude, "Claude Code"),
    (ProviderId::Opencode, "OpenCode"),
    (ProviderId::Cursor, "Cursor"),
    (ProviderId::Pi, "Pi"),
    (ProviderId::Antigravity, "Antigravity"),
];

/// An agent's name; its id for one this Klein doesn't know.
pub fn provider_label(provider: &ProviderId) -> &str {
    PROVIDER_LABELS
        .iter()
        .find(|(id, _)| id == provider)
        .map_or(provider.as_str(), |(_, label)| label)
}

pub fn is_known_provider(provider: &ProviderId) -> bool {
    !matches!(provider, ProviderId::Unknown(_))
}

/// Every mode Klein knows, least to most permissive; anything else (an older server's native names) is ignored.
pub const PERMISSION_MODES: [PermissionMode; 4] = [
    PermissionMode::ReadOnly,
    PermissionMode::Ask,
    PermissionMode::AcceptEdits,
    PermissionMode::FullAuto,
];

/// A mode Klein can show and pass on.
pub fn is_permission_mode(mode: &PermissionMode) -> bool {
    PERMISSION_MODES.contains(mode)
}

fn rank(mode: &PermissionMode) -> Option<usize> {
    PERMISSION_MODES.iter().position(|known| known == mode)
}

/// The mode to run in on a machine that may only allow some: the wanted one when allowed, else the most permissive
/// allowed one below it, else the least permissive one it allows.
pub fn allowed_mode(allowed: Option<&[PermissionMode]>, wanted: &PermissionMode) -> PermissionMode {
    let Some(allowed) = allowed.filter(|allowed| !allowed.is_empty() && !allowed.contains(wanted))
    else {
        return wanted.clone();
    };
    let mut lower = PERMISSION_MODES
        .iter()
        .take(rank(wanted).map_or(0, |rank| rank + 1))
        .rev();
    lower
        .find(|mode| allowed.contains(mode))
        .or_else(|| PERMISSION_MODES.iter().find(|mode| allowed.contains(mode)))
        .unwrap_or(wanted)
        .clone()
}

/// Whether `mode` lets an agent do more than `than`.
pub fn allows_more(mode: &PermissionMode, than: &PermissionMode) -> bool {
    rank(mode) > rank(than)
}

pub fn default_chat_filter() -> ChatFilter {
    ChatFilter {
        provider: None,
        idle_projects: true,
    }
}

/// The settings of a new install. Written from `DEFAULT_SETTINGS` by `tools/generate.mjs`, so the two can't drift apart.
pub fn default_settings() -> &'static Settings {
    static SETTINGS: LazyLock<Settings> = LazyLock::new(|| {
        serde_json::from_str(include_str!("../data/default-settings.json"))
            .expect("the settings this crate ships")
    });
    &SETTINGS
}

/// How long a model id in settings may be, in UTF-16 units; longer than any id an agent lists.
const MODEL_ID_MAX: usize = 300;
/// Caps a hand-edited list so one provider can't store an unbounded array.
const HIDDEN_MODELS_MAX: usize = 500;
const PINNED_MODELS_MAX: usize = 100;

fn model_id(id: &str) -> Option<&str> {
    let id = js::trim(id);
    (!id.is_empty() && js::length(id) <= MODEL_ID_MAX).then_some(id)
}

pub fn normalize_model_selection(value: &Value) -> Option<ModelSelection> {
    let provider = ProviderId::from(value.get("provider")?.as_str()?);
    let model = model_id(value.get("model")?.as_str()?)?.to_owned();
    is_known_provider(&provider).then_some(ModelSelection { provider, model })
}

/// Drops anything that isn't an agent and one of its ids, and repeats.
pub fn normalize_pinned_models(value: &Value) -> Vec<PinnedModel> {
    let mut pinned: Vec<PinnedModel> = Vec::new();
    for choice in value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(normalize_model_selection)
    {
        if pinned.len() >= PINNED_MODELS_MAX {
            break;
        }
        if !pinned.contains(&choice) {
            pinned.push(choice);
        }
    }
    pinned
}

/// Model ids the user hid, per agent, without blanks and repeats.
pub fn normalize_hidden_models(value: &Value) -> klein_wire::Map<Vec<String>> {
    let mut hidden = klein_wire::Map::new();
    for (provider, _) in &PROVIDER_LABELS {
        let Some(ids) = value.get(provider.as_str()).and_then(Value::as_array) else {
            continue;
        };
        let mut seen = HashSet::new();
        let ids = ids
            .iter()
            .filter_map(|id| model_id(id.as_str()?))
            .filter(|id| seen.insert(*id));
        let ids: Vec<String> = ids.take(HIDDEN_MODELS_MAX).map(str::to_owned).collect();
        if !ids.is_empty() {
            hidden.insert(provider.as_str().to_owned(), ids);
        }
    }
    hidden
}

/// A wss:// (or https://) address, whatever its case: what a certificate pin applies to.
pub fn is_secure_server_url(url: &str) -> bool {
    re!(r"(?i)^(wss|https)://").is_match(js::trim(url))
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectLink {
    pub url: String,
    pub token: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fingerprint: Option<String>,
}

/// The fields of a pasted klein://connect link (what `klein serve` has in its QR code), or `None` when the text isn't
/// one.
pub fn parse_connect_link(text: &str) -> Option<ConnectLink> {
    let text = js::trim(text);
    let scheme = re!(r"(?i)^klein://connect\?").find(text)?;
    let fields: Vec<_> = url::form_urlencoded::parse(&text.as_bytes()[scheme.end()..]).collect();
    let field = |name: &str| {
        let (_, value) = fields.iter().find(|(key, _)| key == name)?;
        (!value.is_empty()).then(|| value.to_string())
    };
    Some(ConnectLink {
        url: field("url")?,
        token: field("token")?,
        name: field("name"),
        fingerprint: field("fp"),
    })
}

/// Each menu command's accelerator, in Electron's syntax. Every hint is written from these, so a key and its label can't
/// drift apart.
pub fn accelerator(command: &MenuCommand) -> &'static str {
    match command {
        MenuCommand::NewTab => "CmdOrCtrl+T",
        MenuCommand::CloseTab => "CmdOrCtrl+W",
        MenuCommand::ReopenTab => "CmdOrCtrl+Shift+T",
        MenuCommand::Search => "CmdOrCtrl+K",
        MenuCommand::Find => "CmdOrCtrl+F",
        MenuCommand::ToggleHistory => "CmdOrCtrl+B",
        MenuCommand::OpenProject => "CmdOrCtrl+O",
        MenuCommand::NextTab => "Ctrl+Tab",
        MenuCommand::PrevTab => "Ctrl+Shift+Tab",
        // A for approvals; free in the app, and in GTK, where Ctrl+Shift+U types Unicode.
        MenuCommand::NextAttention => "CmdOrCtrl+Shift+A",
        MenuCommand::Help => "F1",
        MenuCommand::Settings => "CmdOrCtrl+,",
        MenuCommand::Review => "CmdOrCtrl+Shift+D",
        MenuCommand::Run => "CmdOrCtrl+J",
        MenuCommand::Checklist => "CmdOrCtrl+Shift+C",
        MenuCommand::ChooseModel => "CmdOrCtrl+Shift+M",
        // Not D (Review), E (emoji in older IBus), K or Space (1Password).
        MenuCommand::Dictate => "CmdOrCtrl+Shift+H",
        MenuCommand::PinChat => "CmdOrCtrl+Shift+P",
        MenuCommand::Unknown(_) => "",
    }
}

/// An accelerator as the platform writes it: glyphs in a fixed order on a Mac, and Ctrl+Shift+D everywhere else.
/// `platform` is Node's name for it.
pub fn format_accelerator(accelerator: &str, platform: &str) -> String {
    let mac = platform == "darwin";
    // The key itself may be a plus.
    let (held, key) = match accelerator.strip_suffix('+') {
        Some(held) => (held.strip_suffix('+').unwrap_or(held), "+"),
        None => accelerator.rsplit_once('+').unwrap_or(("", accelerator)),
    };
    let held: Vec<&str> = held
        .split('+')
        .map(|part| match part {
            "CmdOrCtrl" | "CommandOrControl" => {
                if mac {
                    "Cmd"
                } else {
                    "Ctrl"
                }
            }
            "Command" | "Meta" | "Super" => "Cmd",
            "Control" => "Ctrl",
            "Option" => "Alt",
            other => other,
        })
        .collect();
    let mut out = String::new();
    for (name, glyph) in [
        ("Ctrl", "\u{2303}"),
        ("Alt", "\u{2325}"),
        ("Shift", "\u{21e7}"),
        ("Cmd", "\u{2318}"),
    ] {
        if !held.contains(&name) {
            continue;
        }
        if mac {
            out.push_str(glyph);
        } else {
            out.push_str(if name == "Cmd" { "Super" } else { name });
            out.push('+');
        }
    }
    out + key
}
