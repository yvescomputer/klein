//! Settings: a page over the window, which goes on behind it. Every change applies and saves as it is made.

mod appearance;
mod archived;
mod backgrounds;
mod chats;
mod computer;
mod finding;
mod general;
mod help;
mod models;
mod pets;
mod presets;
mod search;
mod themes;
mod ui;
mod usage;
mod words;

pub use backgrounds::backgrounds;
pub use pets::hatch;

use finding::Finding;
use hayai::*;
use klein_app::{App, SettingsSection, SettingsTarget};
use klein_kit::*;
use klein_look::{icons::{self, Icon}, tokens};
use ui::*;

/// The sections as they are listed: what each is called in the program, its group, its name and its icon.
pub(crate) const SECTIONS: [(SettingsSection, &str, &str, &str, Icon); 11] = [
    (SettingsSection::General, "general", "Preferences", "General", icons::SLIDERS_HORIZONTAL),
    (SettingsSection::Appearance, "appearance", "Preferences", "Appearance", icons::PALETTE),
    (SettingsSection::Chats, "chats", "Agents", "Chats", icons::MESSAGE_SQUARE),
    (SettingsSection::Archived, "archived", "Agents", "Archived chats", icons::ARCHIVE),
    (SettingsSection::Accounts, "accounts", "Agents", "Accounts", icons::KEY_ROUND),
    (SettingsSection::Models, "models", "Agents", "Models", icons::BOT),
    (SettingsSection::Tools, "tools", "Agents", "Tools and MCP", icons::WRENCH),
    (SettingsSection::Machines, "machines", "Connections", "Machines", icons::NETWORK),
    (SettingsSection::Computer, "computer", "Connections", "Computer use", icons::MONITOR_SMARTPHONE),
    (SettingsSection::Usage, "usage", "Klein", "Usage", icons::GAUGE),
    (SettingsSection::Help, "help", "Klein", "Help and about", icons::CIRCLE_HELP),
];
pub(crate) fn id_of(s: SettingsSection) -> &'static str {
    SECTIONS.iter().find(|e| e.0 == s).map_or("general", |e| e.1)
}
fn section_of(id: &str) -> SettingsSection {
    SECTIONS.iter().find(|e| e.1 == id).map_or(SettingsSection::General, |e| e.0)
}

/// Settings while `App::settings_open`, and the two dialogs that are opened from it and from search: backgrounds, and a new pet.
pub fn settings(app: App) -> El {
    layer().children([
        layer().child_if(app.settings_open, move || opened(app, open(app))),
        layer().child_if(app.backgrounds_open, move || opened(app, backgrounds(app))),
        layer().child_if(app.hatch_open, move || opened(app, hatch(app))),
    ])
}
fn layer() -> El {
    col().click_through().pin(Some(0.0), Some(0.0), None, None)
}
/// Counts as a dialog, and goes, with what asked for it.
fn opened(app: App, o: Overlay) -> El {
    untrack(|| app.modals.update(|n| *n += 1));
    on_cleanup(move || {
        untrack(|| app.modals.update(|n| *n = n.saturating_sub(1)));
        o.close();
    });
    col()
}

fn open(app: App) -> Overlay {
    let section = memo(move || app.settings_target.with(SettingsTarget::section));
    let current = signal(id_of(section.peek()).to_string());
    effect(move || current.set(id_of(section.get()).into()));
    let models = models::Models::new(app, move || section.get() == SettingsSection::Models);
    let agents = chats::agents(app, move || matches!(section.get(), SettingsSection::Chats | SettingsSection::Accounts));
    let find = Finding::new(app, section, models);
    // Asked for from a chat: an old search would hide what was asked for.
    let asked = memo(move || app.settings_target.with(|t| match t {
        SettingsTarget::Machine { request, .. } | SettingsTarget::Account { request, .. } => *request,
        SettingsTarget::Section(_) => 0,
    }));
    let (last, clear) = (std::cell::Cell::new(asked.peek()), find.clone());
    effect(move || {
        let now = asked.get();
        if last.replace(now) != now && now != 0 {
            clear.forget();
        }
    });

    let (list, searching, side, escape, go, page, keys) = (find.clone(), find.clone(), find.clone(), find.clone(), find.clone(), find.clone(), find.clone());
    WorkspaceDialog::new("Settings", move || list.sections(), current, move |id| go.go(section_of(&id)))
        .close_label("Close settings")
        .filtered(move || searching.searching())
        .sidebar(move || side.field())
        .on_escape(move || escape.escape())
        .on_close(move || app.close_settings())
        .open(move |id, Page { view }| {
            keys.keys(view);
            let (find, agents) = (page.clone(), agents);
            find.clone().page(view, move || {
                let all = window_size(this_window());
                let content = col().gap(20.0);
                effect(move || {
                    let w = all.get().0;
                    let inset = if w <= 620.0 { 16.0 } else if w <= 850.0 { 22.0 } else { 32.0 };
                    content.pad_each(inset, 8.0, inset - 6.0, inset);
                });
                content.children([notice(app), save_error(app)]);
                content.children(match section_of(&id) {
                    SettingsSection::General => vec![general::page(app)],
                    SettingsSection::Appearance => vec![appearance::page(app)],
                    SettingsSection::Chats => vec![chats::page(app, agents)],
                    SettingsSection::Archived => vec![archived::page(app)],
                    SettingsSection::Models => vec![models.page()],
                    SettingsSection::Computer => vec![computer::page(app)],
                    SettingsSection::Usage => vec![usage::page(app)],
                    SettingsSection::Help => vec![help::about(app), help::page(app)],
                    _ => vec![klein_machines::page(app, &id)],
                })
            })
        })
}

fn save_error(app: App) -> El {
    when(move || app.settings_error.with(Option::is_some), move || dialog_error(move || format!("Couldn't save: {}", app.settings_error.get().unwrap_or_default())))
}

/// Whoever has a screen open from here is named on every page, with a way to end it.
fn notice(app: App) -> El {
    let all = memo(move || app.remote.with(|r| r.as_ref().map_or(vec![], |r| r.controllers.clone())));
    when(move || !all.with(Vec::is_empty), move || {
        let rows = col();
        rows.each(all, |c| c.id.clone(), move |c| {
            let id = c.peek().id;
            let line = move || c.with(|c| {
                let what = if c.agent_desktop == Some(true) { "an agent\u{2019}s desktop".into() } else { c.through.clone().unwrap_or_else(|| "this computer".into()) };
                format!("{} is {} {what}", c.device, if c.view_only { "watching" } else { "controlling" })
            });
            col().pad(14.0, 6.0).child(row().align(Align::Center).gap(8.0).pad_each(0.0, 2.0, 0.0, 2.0).children([
                klein_look::icon(icons::MONITOR, 14.0).color(|| tokens().amber).shrink(0.0),
                klein_look::words(line, note_type()).color(|| tokens().amber).grow().min_w(0.0).role(Role::Status),
                Button::new("Stop").size(Size::Sm).icon(icons::CIRCLE_STOP, 12.0).on_click(move || app.remote_stop(Some(&id)).then(|_| ())).el(),
            ]))
        });
        let high = window_size(this_window());
        let s = scroller(rows, Bar::PAGE);
        effect(move || _ = s.el.max_h(high.get().1 * 0.25));
        s.el.bg(|| tokens().card).role(Role::Group).label("Remote control").child(col().click_through().pin(Some(0.0), None, Some(0.0), Some(0.0)).h(1.0).bg(|| tokens().hairline))
    })
}
