//! What the search field of Settings finds: one list for every section, so that a word leads to the section that fits best
//! before that is on screen. What matches on the page itself is found by `klein_look::found`.

use crate::{models::{Catalog, Entry as Listed}, words::*};
use klein_app::SettingsSection;
use klein_look::found::tier;
use klein_model::{
    composer_extras::effort_label, model_list::model_name,
    shared::{chat_modes::MODE_OPTIONS, ipc::{PROVIDER_LABELS, provider_label}, put_away::SNOOZE_CHOICES},
};
use klein_wire::{ConnectionInfo, ConnectionInfoKind, MobileStatus, PetInfo, ReasoningEffort, Settings, ThemeInfo};

pub struct Entry {
    pub section: SettingsSection,
    pub title: String,
    pub text: String,
}

pub struct Known<'a> {
    pub settings: &'a Settings,
    pub themes: &'a [ThemeInfo],
    pub pets: &'a [PetInfo],
    pub efforts: &'a [ReasoningEffort],
    pub terminal: Option<&'a str>,
    pub editor: Option<&'a str>,
    pub mobile: &'a MobileStatus,
    pub connections: &'a [ConnectionInfo],
    pub models: &'a Catalog,
    pub platform: &'a str,
}

/// How Remote Access stands.
fn remote_access(mobile: &MobileStatus) -> String {
    if mobile.waiting.is_some() {
        return "On, waiting for Tailscale to connect.".into();
    }
    if !mobile.running {
        return "Connect devices over Tailscale.".into();
    }
    if let Some(moved) = &mobile.port_moved {
        return format!("Listening on port {}. Paired devices need the new code.", moved.port);
    }
    let devices = match mobile.phones.unwrap_or_default() {
        0.0 => "No device".into(),
        1.0 => "1 device".into(),
        n => format!("{n} devices"),
    };
    format!("On via Tailscale. {devices} connected.")
}

const SWITCHING: &str = "Automatic When one is used up, Klein goes on with the next and says so in the chat. Manual When one is used up, the chat stops and asks you.";

pub fn entries(k: &Known) -> Vec<Entry> {
    use SettingsSection::*;
    let s = k.settings;
    let mut out: Vec<Entry> = vec![];
    let mut add = |section, title: &str, text: String| out.push(Entry { section, title: title.into(), text });
    add(General, "General", String::new());
    add(General, "Export chat history", format!("{HISTORY_HINT} {HISTORY_MORE} Backup"));
    add(General, "Restore chat history", "Import backup".into());
    add(General, "Share usage data and check feature flags", format!("Privacy telemetry analytics diagnostics {PRIVACY_HINT} {PRIVACY_MORE}"));
    if s.telemetry_enabled {
        add(General, "Link analytics across computers", "Optional analytics code".into());
    }
    add(General, "Notifications", NOTIFICATIONS_HINT.into());
    if s.notifications {
        add(General, "Notify when chats finish", "Ready to review. Right-click a chat for Tell me when it\u{2019}s done.".into());
    }
    add(General, "Notification style", "Choose Island to approve requests at the bottom of your screen. Island or system.".into());

    add(Appearance, "Appearance", String::new());
    add(Appearance, "Presets", "Save the current theme, mode, wallpaper and pet together. Save current".into());
    for p in &s.presets {
        add(Appearance, &p.name, "preset theme background".into());
    }
    add(Appearance, "Theme", "Add a custom .json file or Omarchy colors.toml. Open themes folder".into());
    for t in k.themes {
        add(Appearance, &t.name, format!("{} {}", t.id, t.following.as_deref().unwrap_or_default()));
    }
    let theme = crate::themes::theme_of(k.themes, &s.color_theme);
    let mode = theme.forced_mode().map_or_else(|| "Follow your system or choose a light or dark appearance.".into(), |m| format!("{} only comes in {}.", theme.name, if m == klein_look::Mode::Dark { "dark" } else { "light" }));
    add(Appearance, "Mode", format!("{mode} System Light Dark"));
    add(Appearance, "Background", "Wallpaper image ASCII blur turn off background solid theme color Choose\u{2026} Change\u{2026}".into());
    add(Appearance, "Pet", "A character on the composer that acts out what the chat is doing. Codex pets. Create with Claude\u{2026} Add from file\u{2026} Open folder".into());
    for p in k.pets {
        add(Appearance, &p.name, format!("pet {}", p.description));
    }
    let labels = || PROVIDER_LABELS.iter().map(|p| p.1).collect::<Vec<_>>().join(" ");
    if !s.pet.id.is_empty() {
        add(Appearance, "Show", "Always While working Working or waiting Needs you".into());
        add(Appearance, "Size", "Pet size Small Medium Large".into());
        add(Appearance, "In the chat list", "Pets beside chats that are working, need you, or finished unseen.".into());
        add(Appearance, "Per agent", format!("Pet per agent {}", labels()));
    }

    add(Chats, "Chats", "New chats. Composer and agent defaults for chats you start from now on.".into());
    add(Chats, "Snooze for", format!("How long a snoozed chat stays out of the list. {}", SNOOZE_CHOICES.iter().map(|c| c.label).collect::<Vec<_>>().join(" ")));
    add(Archived, "Archived chats", "Closed, settled and old chats. Restore, unarchive or delete a chat permanently.".into());
    add(Chats, "Vim mode", "Press i to type and Esc for Normal mode. Enter sends, Shift+Enter adds a line.".into());
    add(Chats, "Mask swear words before sending", "Filter swear words. Replaces swear words in your prompt with stars (*) before sending. Profanity censor.".into());
    add(Chats, "Permission for new chats", format!("Permission mode. {}", MODE_OPTIONS.iter().map(|m| format!("{}: {}", m.label, m.detail)).collect::<Vec<_>>().join(" ")));
    add(Chats, "Work in a git worktree", "Each chat gets its own branch, so parallel chats never collide. Right-click a project for files to copy and a setup command.".into());
    add(Chats, "Titles and summaries", format!("Written by. Which agent on this computer writes chat titles, TL;DR summaries and suggested follow-ups. Text model. {}", provider_label(&s.text_provider)));
    add(Chats, "Summarize long replies", format!("TL;DR {AUTO_SUMMARY_HINT}"));
    add(Chats, "Composer suggestions", SUGGESTIONS_HINT.into());

    add(Models, "Default model", format!("Default chat model for new chats. Automatic. {}", s.default_model.as_ref().map_or("", |m| &m.model)));
    add(Models, "Reasoning effort", format!("Auto {}", k.efforts.iter().map(|e| effort_label(e.as_str())).collect::<Vec<_>>().join(" ")));
    add(Models, "Models", "Providers show hide toggle enabled visibility menu".into());
    for p in &PROVIDER_LABELS {
        add(Models, p.1, String::new());
    }
    for p in &PROVIDER_LABELS {
        if let Some(Listed::Models(list)) = k.models.get(p.0.as_str()) {
            for m in &list.models {
                add(Models, &model_name(m), format!("{} {} {}", m.id, m.provider.as_deref().unwrap_or_default(), p.1));
            }
        }
    }

    add(Tools, "Tools", "The apps Klein opens your projects in.".into());
    let editor = k.editor.map_or_else(|| "Leave empty to use the first one found (Cursor, VS Code, Zed\u{2026}).".into(), |e| format!("Leave empty to use your default editor ({e})."));
    add(Tools, "Editor command", format!("{editor} {} {}", s.editor_command, k.editor.unwrap_or("code")));
    let terminal = k.terminal.map_or_else(|| "No terminal found. Set the command that opens one.".into(), |t| format!("Leave empty to use your default terminal ({t})."));
    add(Tools, "Terminal", format!("{terminal} {}", s.terminal_command));

    add(Computer, "Computer use", String::new());
    add(Computer, "Your browser", "Let agents use your browser Chrome Windows macOS Linux extension connector connection status Set up Websites Disconnect".into());
    add(Computer, "Let agents use this computer", "Agents open apps in the background, on a private desktop. Your cursor, windows and clipboard stay yours. System requirements Hyprland Accessibility Screen Recording".into());
    if s.computer.enabled {
        add(Computer, "Ask before risky actions", "Always confirm before deleting, sending, installing or changing settings: when I didn't ask for it, every time or never. Payments and final submissions (exams, applications) always ask. So does entering credentials you didn't ask it to use.".into());
        add(Computer, "Apps", "Agent desktop Your windows Filter apps Ask Allow Never terminals file managers system settings Agent logins Reset".into());
    }

    add(Tools, "MCP servers", "Attached to new Claude Code and Codex chats on this computer. Chats already open keep the servers they started with. A server that can\u{2019}t connect or needs you to sign in is reported in one chat, then stays noted here until it works. Add MCP server".into());
    for m in &s.mcp_servers {
        // Commands, addresses and values can all hold credentials.
        let names = m.env.iter().flat_map(|e| e.keys()).cloned().collect::<Vec<_>>().join(" ");
        add(Tools, if m.name.is_empty() { "Server" } else { &m.name }, format!("Command URL environment {names}"));
    }

    // Pair codes, tokens, commands and what they print are never looked through.
    add(Machines, "Machines", "remote computers Open screen Open terminal console shell".into());
    add(Machines, "Paired devices may", "Allow chat, work, screen. Trust, permission, remote control. Run commands, read files, see this screen, unlock it, type and click from your iPhone or another Klein. Who used this screen".into());
    add(Machines, "Paired computers", "Servers Add computer Connect Reconnect Rename Edit Remove".into());
    add(Machines, "Remote Access", format!("Mobile iPhone iPad iOS phone pair a device QR code Tailscale manage access {}", remote_access(k.mobile)));
    let remote = || k.connections.iter().filter(|c| c.kind == ConnectionInfoKind::Remote);
    for c in remote() {
        add(Machines, &c.label, c.url.clone().unwrap_or_default());
    }
    add(Machines, "Add a computer", "Pair code Manual setup Name Address Token Certificate SHA-256 Host one with klein serve Paste a klein:// link".into());
    if remote().next().is_some() {
        add(Tools, "Klein MCP", "Let MCP clients like Claude, ChatGPT or Cursor run the coding agents on one of your servers. Sessions they start show up in Klein like any other.".into());
        add(Tools, "Server", "Each server has its own endpoint and keys.".into());
        add(Tools, "Serve MCP clients", "Answer MCP clients that present one of the keys below.".into());
        add(Tools, "Address", "Through the public URL. As the server binds it.".into());
        add(Tools, "Public URL", "Where clients reach it instead, e.g. through a reverse proxy.".into());
        add(Tools, "API keys", "Every key can read the sessions. What it can run is capped by its mode; sessions started from the Klein app in a wider mode can be watched, not driven. Create".into());
    }
    add(Tools, "Sites", "Pages your agents published, when you asked them to. Each one asks you where it goes and who can open it before anything is uploaded. Publish pages Cloudflare Pages GitHub Pages Tailscale Funnel password protected Unpublish Change password Copy link".into());
    add(Accounts, "Accounts", format!("Provider accounts Add another account label Personal Work multiple subscriptions switch automatically usage limits used up sign in again sign out API key environment variables profile Claude ChatGPT Codex Google Gemini Antigravity Cursor Grok SpaceXSI xAI Switching accounts {SWITCHING}"));
    add(Usage, "Usage", format!("Plan limits from each provider, and tokens from each agent's logs here. Last 30 days on this computer Input Output Cache read Cache write {}", labels()));
    for (title, text) in crate::help::entries(k.platform) {
        add(Help, title, text);
    }
    add(Help, "About", "Klein version updates Check now Release history Releases recovery rollback Stable Nightly Next preview channel Restart to update Up to date. Checks for updates in the background.".into());
    out
}

/// The sections with a match in the order of the list, and the one that fits best.
pub fn sections(entries: &[Entry], query: &str) -> (Vec<SettingsSection>, Option<SettingsSection>) {
    let needle = query.trim().to_lowercase();
    let best = |s: SettingsSection| entries.iter().filter(|e| e.section == s).map(|e| tier(&e.title, &needle, true).max(tier(&e.text, &needle, false))).max().unwrap_or(0);
    let all: Vec<_> = crate::SECTIONS.iter().map(|s| (s.0, best(s.0))).filter(|s| s.1 > 0).collect();
    let mut first: Option<(SettingsSection, u8)> = None;
    for s in &all {
        if first.is_none_or(|f| s.1 > f.1) {
            first = Some(*s);
        }
    }
    (all.into_iter().map(|s| s.0).collect(), first.map(|f| f.0))
}
