//! Settings, Help and about: the version and its updates, where to ask, the keys, and what to send with a report.

use crate::ui::*;
use hayai::*;
use klein_app::{App, Onboarding};
use klein_kit::*;
use klein_look::{Type, found, icons, size, tokens, words};
use klein_model::{item_words::download_text, shared::ipc::{SUPPORT_EMAIL, format_accelerator}, shortcuts::keys_for, time};
use klein_wire::{AboutInfo, MenuCommand, UpdateStatus, UpdateStatusState};

const RELEASES: &str = "https://github.com/yvescomputer/klein/releases";

const COMMANDS: [(MenuCommand, &str); 18] = [
    (MenuCommand::Search, "Search chats and commands"),
    (MenuCommand::Find, "Find in chat or document"),
    (MenuCommand::OpenProject, "Open a project folder"),
    (MenuCommand::NewTab, "Start a new chat (press again for another project)"),
    (MenuCommand::CloseTab, "Archive this chat, or close a draft"),
    (MenuCommand::ReopenTab, "Bring back the last archived chat, removed project or closed draft"),
    (MenuCommand::NextTab, "Back to the chat you were in before, and further with each Tab"),
    (MenuCommand::PrevTab, "The other way through recent chats"),
    (MenuCommand::NextAttention, "Next chat that needs you"),
    (MenuCommand::Review, "Review changes"),
    (MenuCommand::Run, "Toggle terminal panel"),
    (MenuCommand::Checklist, "Show the checklist"),
    (MenuCommand::ChooseModel, "Choose the agent and model"),
    (MenuCommand::Dictate, "Start or stop dictating a message"),
    (MenuCommand::PinChat, "Pin or unpin this chat"),
    (MenuCommand::ToggleHistory, "Toggle the sidebar"),
    (MenuCommand::Settings, "Open settings"),
    (MenuCommand::Help, "Open help and feedback"),
];
/// Keys that are no command of the menu: written out, or as an accelerator.
const OTHERS: [(&str, &str, bool); 14] = [
    ("Archive focused sidebar chat", "E", false),
    ("Snooze focused sidebar chat", "S", false),
    ("Mark focused sidebar chat unread", "U", false),
    ("New chat in this project", "CmdOrCtrl+N", true),
    ("Jump to a chat by its number, shown while you hold the first key", "CmdOrCtrl+1\u{2013}8", true),
    ("Jump to the last chat", "CmdOrCtrl+9", true),
    ("Next chat in the list", "Ctrl+PageDown", true),
    ("Previous chat in the list", "Ctrl+PageUp", true),
    ("Stash or restore a draft", "CmdOrCtrl+S", true),
    ("Bring back an earlier message, from an empty composer", "\u{2191}", false),
    ("Send, or add to the turn under way (Cursor, OpenCode and Pi queue it)", "Enter", false),
    ("Queue for after the turn", "Alt+Enter", true),
    ("Send and jump to the next waiting or finished chat", "CmdOrCtrl+Enter", true),
    ("Reload the window", "CmdOrCtrl+R", true),
];
fn shortcuts(platform: &str) -> Vec<(&'static str, String)> {
    let commands = COMMANDS.iter().map(|(c, name)| (*name, keys_for(c, platform)));
    commands.chain(OTHERS.iter().map(|(name, keys, accelerator)| (*name, if *accelerator { format_accelerator(keys, platform) } else { (*keys).into() }))).collect()
}

const TROUBLESHOOTING: [(&str, &str); 7] = [
    ("My agent is missing", "Choose Show welcome, install or sign in, then select Check again. For remote chats, check the host."),
    ("My chat is waiting", "Check for pending questions or approvals. Deny unexpected requests. If disconnected, check Settings \u{2192} Machines before retrying."),
    ("The agent is still starting", "Type and send anyway. The message waits above the composer until the agent is ready, and comes back to the composer if it can't start."),
    ("I need to interrupt a task", "Choose Stop in the composer. Earlier edits remain, so review them before retrying. Queued messages wait for your next one."),
    ("I archived a chat", "Search by title or by words said in it, or look in Settings \u{203a} Archived chats. Opening it brings it back."),
    ("I removed a project", "Its chats are in Settings \u{203a} Archived chats. Search for the project to bring it back with them, or open its folder again."),
    ("My account hit a limit", "Check Usage or your provider\u{2019}s account page for the reset time."),
];
const WHATS_NEW: &str = "Export chats in General, opt out of analytics during setup and preview diagnostics before sharing.";

/// What the search of Settings looks through: the same words and keys as are on the page.
pub fn entries(platform: &str) -> Vec<(&'static str, String)> {
    vec![
        ("What\u{2019}s new", format!("What's new {WHATS_NEW}")),
        ("Help & feedback", "Getting started Show welcome".into()),
        ("GitHub issues", format!("Report issue report an issue report a bug suggest a change private feedback support email {SUPPORT_EMAIL}")),
        ("Diagnostics", "Copy diagnostics preview".into()),
        ("Troubleshooting", TROUBLESHOOTING.iter().map(|(a, b)| format!("{a} {b}")).collect::<Vec<_>>().join(" ")),
        ("Keyboard shortcuts", shortcuts(platform).into_iter().map(|(a, b)| format!("{a} {b}")).collect::<Vec<_>>().join(" ")),
    ]
}

// ---- About ----

/// Which releases a version belongs to, as `releaseChannel`.
fn track(version: &str) -> &'static str {
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let plain = |s: &str| s.split('.').count() == 3 && s.split('.').all(digits);
    match version.split_once("-next.") {
        Some((v, n)) if plain(v) && digits(n) => "Nightly",
        None if plain(version) => "Stable",
        _ => "Custom build",
    }
}

/// Where updates stand, in a line.
fn update_text(s: &UpdateStatus) -> String {
    let at = |ms: f64| time::clock(&time::local(ms));
    match s.state {
        UpdateStatusState::Unsupported => s.note.clone().unwrap_or_else(|| "Updates are off.".into()),
        UpdateStatusState::Checking => "Checking for updates\u{2026}".into(),
        UpdateStatusState::Current => format!("Up to date.{}", s.checked_at.map_or(String::new(), |t| format!(" Checked {}.", at(t)))),
        UpdateStatusState::Downloading => download_text(s),
        UpdateStatusState::Ready => format!("{} is ready.", s.version.as_deref().unwrap_or("An update")),
        UpdateStatusState::Available => format!("{} is out. Install its package to update.", s.version.as_ref().map_or_else(|| "A newer Klein".into(), |v| format!("Klein {v}"))),
        UpdateStatusState::Error => format!("{}{}", s.error.as_deref().unwrap_or("Couldn\u{2019}t check for updates."), s.retry_at.map_or(String::new(), |t| format!(" Klein tries again at {}.", at(t)))),
        _ => "Checks for updates in the background.".into(),
    }
}

/// The running version, and its updates where it has any.
pub fn about(app: App) -> El {
    let (info, alive) = (signal(None::<AboutInfo>), Alive::here());
    app.about().then(move |answer| if alive.is() && let Ok(a) = answer { info.set(Some(a)) });
    // What arrived since counts for more than the answer.
    let status = memo(move || app.update_status.get().or_else(|| info.with(|i| i.as_ref().map(|i| i.update.clone()))));
    when(move || info.with(Option::is_some), move || {
        let version = info.with(|i| i.as_ref().map_or(String::new(), |i| i.version.clone()));
        let state = memo(move || status.with(|s| s.as_ref().map(|s| (s.state.clone(), s.url.clone()))));
        let title = found::title(facts(format!("Klein {version} \u{b7} {}", track(&version)), Type::new(size::TEXT_UI, 20.0), || tokens().foreground));
        let control = row().swap(state, move |state| match state {
            Some((UpdateStatusState::Ready, _)) => Button::new("Restart to update").icon(icons::REFRESH_CW, 14.0).on_click(move || app.install_update()).el(),
            Some((UpdateStatusState::Available, Some(url))) => releases(url),
            None | Some((UpdateStatusState::Unsupported, _)) => col(),
            Some((s, _)) => {
                let checking = s == UpdateStatusState::Checking;
                Button::new("Check now").lead(move |ink| turning(icons::REFRESH_CW, move || checking, ink)).disabled(checking || s == UpdateStatusState::Downloading)
                    .on_click(move || app.check_for_updates().then(|_| ())).el()
            }
        });
        col().children([
            SettingsRow::of(title).loose().hint(move || status.with(|s| s.as_ref().map_or(String::new(), update_text))).el(control),
            when(move || state.with(|s| !matches!(s, Some((UpdateStatusState::Available, _)))), || {
                SettingsRow::new("Release history").loose().hint("Back up your workspace before downgrading.").divided().el(releases(RELEASES.into()))
            }),
        ])
    })
}
fn releases(url: String) -> El {
    Button::new("Releases").icon(icons::EXTERNAL_LINK, 14.0).on_click(move || _ = request(Request::OpenUrl(url.clone()))).el()
}

// ---- Help ----

#[derive(Clone, Copy, PartialEq)]
enum Draft {
    Issue,
    Email,
}

pub fn page(app: App) -> El {
    let (failed, alive) = (signal(None::<Draft>), Alive::here());
    let draft = move |kind: Draft| {
        failed.set(None);
        let alive = alive.clone();
        let sent = if kind == Draft::Issue { app.open_issue_draft() } else { app.open_feedback_draft() };
        sent.then(move |answer| if alive.is() && answer.is_err() { failed.set(Some(kind)) });
    };
    let write = draft.clone();
    let hint = col().children([
        words("Draft includes Klein version and platform.", Type::META).color(|| tokens().muted),
        row().align(Align::Center).children([
            words("For private feedback, email\u{a0}", Type::META).color(|| tokens().muted),
            Button::new(SUPPORT_EMAIL).variant(Variant::Link).size(Size::Sm).on_click(move || write(Draft::Email)).el(),
        ]),
    ]);
    let (keys, steps, news) = (signal(false), signal(false), signal(false));
    let diagnostics_open = signal(false);
    col().children([
        SettingsRow::new("Getting started").loose().el(Button::new("Show welcome").on_click(move || {
            app.close_settings();
            app.show_welcome(Onboarding::Welcome);
        }).el()),
        SettingsRow::new("GitHub issues").loose().hint_of(format!("Draft includes Klein version and platform. For private feedback, email {SUPPORT_EMAIL}"), hint).divided()
            .el(Button::new("Report issue").trail(|ink| klein_look::icon(icons::ARROW_UP_RIGHT, 14.0).color(ink)).on_click(move || draft(Draft::Issue)).el()),
        when(move || failed.get().is_some(), move || note(move || if failed.get() == Some(Draft::Email) {
            format!("Couldn\u{2019}t open mail. Write to {SUPPORT_EMAIL}.")
        } else {
            format!("Couldn\u{2019}t open your browser. Try again or email {SUPPORT_EMAIL}.")
        }).role(Role::Alert)),
        disclosure_of("Keyboard shortcuts", None::<String>, keys, move || col().gap(8.0).children([
            note("Close Settings first. Dialogs and remote desktops may capture shortcuts."),
            col().role(Role::List).children(shortcuts(&app.platform.peek()).into_iter().enumerate().map(|(i, (name, keys))| {
                let line = row().align(Align::Center).justify(Justify::Between).gap(10.0).role(Role::ListItem).children([
                    words(name, Type::UI.line(20.0)).color(|| tokens().foreground).shrink(1.0).min_w(0.0),
                    words(keys, Type::new(size::TEXT_UI, 20.0).body().tabular()).color(|| tokens().muted).one_line().shrink(0.0),
                ]);
                if i == 0 { line.pad(0.0, 10.0) } else { line.pad_each(0.0, 11.0, 0.0, 10.0).child(col().click_through().pin(Some(0.0), Some(0.0), Some(0.0), None).h(1.0).bg(|| tokens().hairline)) }
            })),
        ])),
        disclosure_of("Troubleshooting", None::<String>, steps, || col().gap(8.0).children(TROUBLESHOOTING.iter().map(|(title, text)| {
            col().gap(1.0).children([
                found::title(words(*title, Type::new(size::TEXT_UI, 20.0)).color(|| tokens().foreground)),
                col().pad_each(0.0, 2.0, 0.0, 0.0).child(words(*text, Type::META).color(|| tokens().muted).max_w(482.05)),
            ])
        }))),
        disclosure_of("Diagnostics", None::<String>, diagnostics_open, move || diagnostics(app)),
        disclosure_of("What\u{2019}s new", None::<String>, news, || blurb(WHATS_NEW)),
    ])
}

/// What may go into a report. Put together from nothing: an update can hold addresses, paths or what a server said.
fn report(info: &AboutInfo, platform: &str) -> String {
    let version = |v: &str| {
        let short = |s: &str, n: usize| !s.is_empty() && s.len() <= n && s.bytes().all(|b| b.is_ascii_digit());
        let (main, pre) = v.split_once('-').map_or((v, None), |(a, b)| (a, Some(b)));
        let fine = main.split('.').count() == 3 && main.split('.').all(|p| short(p, 5))
            && pre.is_none_or(|p| p.split_once('.').is_some_and(|(name, n)| ["next", "alpha", "beta", "rc"].contains(&name) && short(n, 8)));
        if fine { v.to_string() } else { "unknown".into() }
    };
    let system = match platform {
        "darwin" => "macOS",
        "linux" => "Linux",
        "win32" => "Windows",
        _ => "unknown",
    };
    let state = if matches!(info.update.state, UpdateStatusState::Unknown(_)) { "unknown" } else { info.update.state.as_str() };
    format!("Klein {}\nElectron {}\nPlatform: {system}\nUpdate: {state}", version(&info.version), version(&info.electron))
}

fn diagnostics(app: App) -> El {
    let (text, status, alive) = (signal(String::new()), signal(String::new()), Alive::here());
    app.about().then(move |answer| if alive.is() {
        match answer {
            Ok(a) => text.set(report(&a, &app.platform.peek())),
            Err(_) => status.set("Couldn't load diagnostics. Reopen Help to try again.".into()),
        }
    });
    let preview = TextField::area(text, 4).label("Diagnostics preview").el().read_only(true);
    col().gap(8.0).pad(0.0, 12.0).children([
        col().gap(6.0).children([words("Review these details before sharing. Klein copies only the text below. Nothing is sent.", Type::META).color(|| tokens().muted).max_w(482.05), preview]),
        row().child(CopyButton::new("Copy diagnostics", move || Some(text.peek())).appearance(Appearance::Both).disabled(move || text.with(String::is_empty))
            .on_result(move |ok| status.set(if ok { "Copied to clipboard." } else { "Clipboard unavailable. Select the text above to copy it manually." }.into())).el()),
        note(status).role(Role::Status),
    ])
}
