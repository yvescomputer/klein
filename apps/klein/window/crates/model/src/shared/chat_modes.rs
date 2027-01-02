//! `shared/chat-modes.ts`: what the user can choose, least access first. The same words everywhere.

use klein_wire::{PermissionMode, ProviderId};

use crate::js;

#[derive(Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModeOption {
    pub value: PermissionMode,
    pub label: &'static str,
    pub command: &'static str,
    pub hint: &'static str,
    pub detail: &'static str,
}

pub static MODE_OPTIONS: [ModeOption; 4] = [
    ModeOption {
        value: PermissionMode::ReadOnly,
        label: "Just looking",
        command: "just-looking",
        hint: "No edits",
        detail: "Reads and answers. Can\u{2019}t edit files or make changes with commands.",
    },
    ModeOption {
        value: PermissionMode::Ask,
        label: "Ask first",
        command: "ask-first",
        hint: "Asks before changes",
        detail: "Asks before every edit, and before commands that could change something.",
    },
    ModeOption {
        value: PermissionMode::AcceptEdits,
        label: "Auto",
        command: "auto",
        hint: "Edits, asks if risky",
        detail: "Edits files on its own. Asks before risky commands.",
    },
    ModeOption {
        value: PermissionMode::FullAuto,
        label: "Full access",
        command: "full-access",
        hint: "Never asks",
        detail: "Edits and runs commands without asking.",
    },
];

/// What a server's keys and an agent's new threads can be given: `klein serve` takes only these two.
pub fn working_mode_options() -> &'static [ModeOption] {
    &MODE_OPTIONS[2..]
}

/// Whether the agent is really held to a mode, so Klein may offer it by name. Cursor's print mode can't stop to ask,
/// and its own "ask" mode is a request to the model, not a limit. Claude Code lets its own classifier approve commands
/// in plan mode unless the session is told not to: Klein tells the ones it runs, a paired computer's may not have been.
pub fn mode_holds(mode: &PermissionMode, provider: Option<&ProviderId>, remote: bool) -> bool {
    if matches!(mode, PermissionMode::AcceptEdits | PermissionMode::FullAuto) {
        return true;
    }
    match provider {
        Some(ProviderId::Cursor) => false,
        Some(ProviderId::Claude) => !(remote && *mode == PermissionMode::ReadOnly),
        _ => true,
    }
}

fn option(
    mode: &PermissionMode,
    provider: Option<&ProviderId>,
    remote: bool,
) -> Option<&'static ModeOption> {
    MODE_OPTIONS
        .iter()
        .find(|entry| entry.value == *mode)
        .filter(|_| mode_holds(mode, provider, remote))
}

/// The choices for a chat: what its machine allows and its agent is held to.
pub fn mode_options(
    allowed: Option<&[PermissionMode]>,
    provider: Option<&ProviderId>,
    remote: bool,
) -> Vec<&'static ModeOption> {
    MODE_OPTIONS
        .iter()
        .filter(|entry| allowed.is_none_or(|allowed| allowed.contains(&entry.value)))
        .filter(|entry| mode_holds(&entry.value, provider, remote))
        .collect()
}

/// The saved default, or Auto when there is none. A stricter one is kept: it never turns into more access.
pub fn default_chat_mode(mode: Option<&PermissionMode>) -> PermissionMode {
    mode.filter(|mode| !matches!(mode, PermissionMode::Unknown(_)))
        .cloned()
        .unwrap_or(PermissionMode::AcceptEdits)
}

/// A mode by name, or "Restricted" for a stricter policy its agent isn't fully held to.
pub fn mode_label(
    mode: &PermissionMode,
    provider: Option<&ProviderId>,
    remote: bool,
) -> &'static str {
    option(mode, provider, remote).map_or("Restricted", |entry| entry.label)
}

/// A word or two on what a mode does with this agent.
pub fn mode_hint(
    mode: &PermissionMode,
    provider: Option<&ProviderId>,
    remote: bool,
) -> &'static str {
    // Cursor can't ask, so what it would ask about is refused.
    if provider == Some(&ProviderId::Cursor) && *mode == PermissionMode::AcceptEdits {
        return "Edits, skips risky commands";
    }
    option(mode, provider, remote).map_or("Limited as far as this agent allows", |entry| entry.hint)
}

/// The same in a sentence.
pub fn mode_detail(
    mode: &PermissionMode,
    provider: Option<&ProviderId>,
    remote: bool,
) -> &'static str {
    option(mode, provider, remote)
        .map_or("Limited as far as this agent allows.", |entry| entry.detail)
}

/// Why a choice is missing, in one line; `None` when all are there.
pub fn mode_note(
    allowed: Option<&[PermissionMode]>,
    provider: Option<&ProviderId>,
    remote: bool,
) -> Option<&'static str> {
    if provider == Some(&ProviderId::Cursor) {
        return Some("Cursor can\u{2019}t stop to ask, so stricter choices aren\u{2019}t offered.");
    }
    if allowed.is_some_and(|allowed| {
        MODE_OPTIONS
            .iter()
            .any(|entry| !allowed.contains(&entry.value))
    }) {
        return Some("This computer limits the choices.");
    }
    (!mode_holds(&PermissionMode::ReadOnly, provider, remote))
        .then_some("Just looking needs Claude on this computer.")
}

/// Also accept the wire ids so existing scripts keep working.
pub fn parse_chat_mode(text: &str) -> Option<PermissionMode> {
    let command = js::one_line(text).to_lowercase().replace(' ', "-");
    let known = MODE_OPTIONS
        .iter()
        .find(|entry| entry.command == command || entry.value.as_str() == command)?;
    Some(known.value.clone())
}
