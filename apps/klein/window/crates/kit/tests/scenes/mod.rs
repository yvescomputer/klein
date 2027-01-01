//! The states of the Electron window in `boxes.json`, built with the kit: the tests measure them, the gallery draws them.

use hayai::testing::TestApp;
use hayai::*;
use klein_kit::*;
use klein_look::{Type, icons::{self, Icon}, marks, size, tokens, words};
use std::{rc::Rc, time::Duration};

pub const ALL: [(&str, fn() -> El); 7] = [("menu", menu), ("sort", sort), ("rename", rename), ("worktrees", worktrees), ("permission", permission), ("model", model), ("settings", settings)];

/// A window with Klein's look, after everything in it came to rest.
pub fn window(dark: bool, w: u32, h: u32, scale: f32, build: impl FnOnce() -> El) -> TestApp {
    let mut app = TestApp::with(WindowOptions { width: w, height: h, ..Default::default() }, scale, move || {
        klein_look::install();
        klein_look::choose(move |c| *c = klein_look::Choice::klein(dark));
        klein_look::set_scale(scale);
        col().fill().bg(|| tokens().background).child(build()).child(klein_look::watch_scale())
    });
    rest(&mut app);
    app
}
/// Spinners and orbs never rest, so this waits for a while instead.
pub fn rest(app: &mut TestApp) {
    app.advance_ms(700);
    app.wait_background();
    app.advance_ms(700);
}

/// Opens each explanation, as they are in the references.
pub fn unfold(app: &mut TestApp) {
    for f in app.elements() {
        if f.role == Role::Button && f.name == "Learn more" {
            app.click(f.el);
        }
    }
    app.move_to(1.0, 1.0);
    rest(app);
}

fn soon(f: impl FnOnce() + 'static) {
    after(Duration::ZERO, f);
}
fn spot(x: f32, y: f32, w: f32, h: f32) -> El {
    col().pin(Some(x), Some(y), None, None).size(w, h)
}

fn menu() -> El {
    let item = |l: &str| MenuItem::new(l, || ());
    let all: Vec<Entry> = vec![
        item("New chat").into(),
        item("Move to another computer…").into(),
        item("Pin chat").hint("Ctrl+Shift+P").into(),
        item("Mark as unread").into(),
        item("Tell me when it’s done").checked(false).into(),
        item("Rename…").into(),
        item("Snooze for 1 hour").divided().into(),
        item("Archive chat").hint("Ctrl+W").into(),
    ];
    soon(move || _ = Menu::new(At::Point(28.0, 154.0), all).open());
    col().fill()
}

fn sort() -> El {
    let item = |l: &str, on: bool| Entry::from(MenuItem::new(l, || ()).checked(on));
    let mut all = vec![Entry::Heading("Agent".into()), item("Any agent", true)];
    all.extend(["Claude Code", "Codex", "Cursor", "OpenCode"].map(|l| item(l, false)));
    all.extend([Entry::Heading("Project".into()), item("Every project", true), item("Only one…", false)]);
    soon(move || _ = Menu::new(At::Point(242.0, 109.0), all).width(280.0).open());
    col().fill()
}

fn rename() -> El {
    soon(|| _ = InputDialog::new("Rename chat", "Fix the flaky upload test", "Rename", |_| ()).open());
    col().fill()
}

fn worktrees() -> El {
    soon(|| {
        _ = Dialog::new("Unused worktrees").width(560.0).open(|close| {
            col().gap(12.0).children([
                dialog_head("Unused worktrees", Some(icons::FOLDER_GIT2), [], signal(true), close.act()),
                words("Removing a worktree deletes its folder and its klein/ branch.", Type::new(size::TEXT_META, 20.0)).color(|| tokens().secondary),
                col().pad(0.0, 8.0).child(words("No unused worktrees.", Type::UI).color(|| tokens().muted)),
                dialog_actions([Button::new("Done").variant(Variant::Primary).on_click(close.act()).el()]),
            ])
        })
    });
    col().fill()
}

fn permission() -> El {
    let button = spot(900.53, 841.0, 90.0, 28.0);
    let lead = |i: Icon| move |ink: Ink| klein_look::icon(i, 14.0).color(ink);
    soon(move || {
        _ = ChoiceMenu::new(button, "Permissions", move || {
            vec![
                Choice::new("plan", "Just looking", || ()).lead(lead(icons::EYE)).hint("No edits"),
                Choice::new("ask", "Ask first", || ()).lead(lead(icons::SHIELD_QUESTION)).hint("Asks before changes").selected(true),
                Choice::new("auto", "Auto", || ()).lead(lead(icons::SHIELD_CHECK)).hint("Edits, asks if risky"),
                Choice::new("full", "Full access", || ()).lead(lead(icons::SHIELD_OFF)).hint("Never asks"),
            ]
        })
        .open()
    });
    col().fill().child(button)
}

pub fn brand(name: &'static str) -> impl Fn(Ink) -> El {
    move |ink| marks::brand_icon(name, 14.0).expect("a known brand").color(ink)
}
fn model() -> El {
    let button = spot(504.0, 841.0, 90.0, 28.0);
    let (query, at) = (signal(String::new()), signal(None));
    soon(move || {
        let pin = |on| Pinning { on, toggle: Rc::new(|| ()), unmarked: false };
        _ = ChoiceMenu::new(button, "Model", move || {
            let all = vec![
                Choice::new("claude", "Claude Code", || ()).lead(brand("claude")).selected(true),
                Choice::new("opus", "Opus 5.6", || ()).quiet("Opus", "5.6").lead(brand("claude")).pin(pin(false)),
            ];
            all.into_iter().filter(|c| query.with(|q| c.text().to_lowercase().contains(&q.to_lowercase()))).collect()
        })
        .search("Find a model", "No models found", query)
        .tabs("Agents", || vec![ChoiceTab::new("codex", "Codex", brand("openai")), ChoiceTab::new("cursor", "Cursor", brand("cursor"))], at)
        .note(Some("Other agents: once this chat is done".to_string()))
        .open()
    });
    col().fill().child(button)
}

pub fn sections() -> Vec<Section> {
    let s = |id: &str, label: &str, group: Option<&str>, icon| Section { id: id.into(), label: label.into(), group: group.map(Into::into), icon };
    vec![
        s("general", "General", Some("Preferences"), icons::SLIDERS_HORIZONTAL),
        s("appearance", "Appearance", Some("Preferences"), icons::PALETTE),
        s("chats", "Chats", Some("Agents"), icons::MESSAGE_SQUARE),
        s("archived", "Archived chats", Some("Agents"), icons::ARCHIVE),
        s("accounts", "Accounts", Some("Agents"), icons::KEY_ROUND),
        s("models", "Models", Some("Agents"), icons::BOT),
        s("tools", "Tools and MCP", Some("Agents"), icons::WRENCH),
        s("machines", "Machines", Some("Connections"), icons::NETWORK),
        s("computer", "Computer use", Some("Connections"), icons::MONITOR_SMARTPHONE),
        s("usage", "Usage", Some("Klein"), icons::GAUGE),
        s("help", "Help and about", Some("Klein"), icons::CIRCLE_HELP),
    ]
}
fn settings() -> El {
    let (current, query) = (signal("general".to_string()), signal(String::new()));
    soon(move || {
        _ = WorkspaceDialog::new("Settings", sections(), current, move |id| current.set(id)).sidebar(move || search_field(TextField::new(query), "Search settings…", []).0.shrink(0.0)).open(move |id, _| if id == "general" { general() } else { col().pad(32.0, 8.0) });
    });
    col().fill()
}
fn general() -> El {
    let (alerts, done, share, link) = (signal("island"), signal(false), signal(true), signal(true));
    let note = words("Count your computers as one user in future usage reports. Copy a code here and enter it on your other computer. This gives no access to chats or devices.", Type::new(size::TEXT_META, 20.0).body());
    let link_body = col().gap(14.0).children([note.color(|| tokens().muted).max_w(513.15), dialog_error("Analytics are unavailable for this session.")]);
    col().pad_each(32.0, 8.0, 26.0, 32.0).children([
        settings_group([
            SettingsRow::new("Notifications").hint("Alerts for background chat requests, errors and limits.")
                .el(segmented([Segment::new("off", "Off"), Segment::new("island", "Island"), Segment::new("system", "System")], move || alerts.get(), false, move |v| alerts.set(v))),
            SettingsRow::new("Notify when chats finish").divided().el(toggle(done, false, move |v| done.set(v))),
        ]),
        settings_subhead("Privacy and data"),
        settings_group([
            SettingsRow::new("Share usage data and check feature flags").hint("Shares usage, crashes and system country or region with PostHog. Excludes prompts, replies and files.")
                .more("Includes random installation and session IDs, app version, platform, prompt counts, feature use, agent outcomes, token counts and reported cost. Opting out clears local analytics IDs and pending retries.")
                .el(toggle(share, false, move |v| share.set(v))),
            disclosure("Link analytics across computers", Some("Optional".to_string()), link, link_body),
            SettingsRow::new("Chat history").hint("Exports are unencrypted. Keep them private.")
                .more("JSON exports include titles and messages from all chats. Restore adds text copies to Archived chats, excluding files, settings and sessions. Only restore trusted exports.")
                .el(row().gap(8.0).children([Button::new("Export…").el(), Button::new("Restore…").el()])),
        ]),
    ])
}
