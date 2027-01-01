//! The bar over the chat: project, then title, then what there is to say, then the tools. The grey says which is which.

use hayai::*;
use klein_app::{App, LaunchTone, PanelPlace, SettingsSection};
use klein_kit::{Button, IconButton, Kind, Size, Tip, Variant, conn_dot, item_button};
use klein_look::icons::Icon;
use klein_look::motion::{EASE, FAST, eased};
use klein_look::{Type, icon, icons, size, tokens, words};
use klein_model::state::{on_start_page, shorten_path};
use klein_wire::{ConnectionInfo, ConnectionInfoKind, ConnectionStatus, MenuCommand, UpdateStatus, UpdateStatusState};

use crate::context::Context;
use crate::switcher::{conn, has_choice, switcher};
use crate::wall;

const META: Type = Type::new(size::TEXT_META, 20.0);
/// From here down the titles are left out, then the words of the news, and the computer's name is cut short.
const NO_TITLES: f32 = 864.0;
const COMPACT: f32 = 500.0;
const TIGHT: f32 = 400.0;
/// Where the title begins when the list is away, beside the button that brings it back.
const AFTER_TOGGLE: f32 = 48.0;

/// The folder on screen is on this connection, and the window shows this computer's workspace.
fn remote(app: App) -> Option<ConnectionInfo> {
    let at = app.active_tab.with(|tab| tab.as_ref().filter(|tab| !on_start_page(tab)).map(|tab| tab.connection_id.clone()))?;
    if app.remote_view.with(Option::is_some) {
        return None;
    }
    app.connections.with(|all| all.iter().find(|entry| entry.id == at && entry.kind == ConnectionInfoKind::Remote).cloned())
}

/// "Downloading 1.2.0, 43%"
pub fn download_text(status: &UpdateStatus) -> String {
    let version = status.version.as_deref().unwrap_or("an update");
    match status.percent {
        // The whole file is here, and the installer is still checking it.
        Some(100.0) => format!("Preparing {version}…"),
        Some(percent) => format!("Downloading {version}, {percent}%"),
        None => format!("Downloading {version}…"),
    }
}

pub fn toolbar(app: App, context: Context) -> El {
    let bar = row().h(size::BAR).shrink(0.0).align(Align::Center).role(Role::Group).label("Workspace actions").title_zone(Zone::Drag);
    let wide = bar.measured();
    let fits = move |most: f32| memo(move || (1.0..=most).contains(&wide.get().0));
    let (untitled, compact, tight) = (fits(NO_TITLES), fits(COMPACT), fits(TIGHT));
    let shown = memo(move || app.chats_shown());
    let mac = memo(move || app.platform.get() == "darwin");
    let windows = memo(move || app.platform.get() == "win32");

    let lead = row().shrink(0.0).align(Align::Center);
    effect(move || {
        let away = !shown.get();
        let from = if !away { 16.0 } else if mac.get() { 84.0 / zoom().get() + 32.0 } else { AFTER_TOGGLE };
        lead.pad_each(from, 0.0, if away { 8.0 } else { 0.0 }, 0.0);
    });
    lead.child_if(memo(move || !shown.get()), move || {
        IconButton::new("New chat", icons::SQUARE_PEN).tip(move || format!("New chat  {}", app.keys(&MenuCommand::NewTab))).on_click(move || app.scoped_new_tab(None)).el()
    });

    // ---- project and title ----

    let project = memo(move || app.active_project());
    let tab = memo(move || app.active_tab.get().map(|tab| (on_start_page(&tab), tab.title.clone(), tab.scratch_dir.clone())));
    let at = memo(move || remote(app));
    let title = row().grow().shrink(1000.0).min_w(0.0).clip().gap(10.0).align(Align::Baseline);
    title.title(move || {
        let scratch = tab.with(|tab| tab.as_ref().and_then(|tab| tab.2.clone()));
        let scope = app.workspace_scope.get();
        scratch.or_else(|| project.with(|project| project.as_ref().map(|project| shorten_path(&project.path, &app.home_dir.get()))))
            .or_else(|| app.connections.with(|all| all.iter().find(|entry| entry.id == scope).and_then(|entry| entry.url.clone())))
            .unwrap_or_default()
    });
    let alone = memo(move || tab.with(Option::is_none) && at.with(Option::is_none));
    let named = memo(move || !untitled.get());
    title.child_if(memo(move || named.get() && (tab.with(Option::is_none) || !compact.get())), move || {
        let name = words(move || project.with(|project| project.as_ref().map_or("No project".to_owned(), |project| project.name.clone())), Type::UI);
        // A new chat's page says its project itself.
        let name = name.color(move || if alone.get() { tokens().foreground } else { wall::muted(app) }).one_line().shrink(0.0);
        let all = title.measured();
        effect(move || _ = name.max_w(if alone.get() { Len::Part(1.0) } else { Len::Px((all.get().0 * 0.4).min(200.0).max(1.0)) }));
        name
    });
    title.child_if(memo(move || named.get() && tab.with(Option::is_some)), move || {
        let draft = memo(move || tab.with(|tab| tab.as_ref().is_some_and(|tab| tab.0)));
        let title = memo(move || tab.with(|tab| tab.as_ref().map(|tab| tab.1.clone()).unwrap_or_default()));
        words(move || if draft.get() { "New chat".to_owned() } else { title.get() }, Type::UI).color(|| tokens().foreground).one_line().min_w(0.0).shrink(1.0)
            .title(move || if draft.get() { String::new() } else { title.get() })
    });
    title.child_if(memo(move || at.with(Option::is_some)), move || {
        let away = memo(move || at.with(|at| at.as_ref().filter(|at| at.status != ConnectionStatus::Connected).map(conn)));
        let line = row().min_w(0.0).shrink(1.0).align(Align::Center).gap(6.0);
        line.child_if(memo(move || away.get().is_some()), move || conn_dot(move || away.get().unwrap_or(klein_kit::Conn::Connected)).size(5.0, 5.0));
        line.child(words(move || at.with(|at| at.as_ref().map(|at| at.label.clone()).unwrap_or_default()), META.body()).color(move || wall::muted(app)).one_line().min_w(0.0).shrink(1.0))
            .title(move || at.with(|at| at.as_ref().and_then(|at| at.url.clone()).unwrap_or_default()))
    });

    // ---- the news ----

    let news = row().shrink(1.0).min_w(0.0).align(Align::Center).gap(4.0);
    let quiet = memo(move || app.update_status.with(|status| match status {
        Some(status) if status.state == UpdateStatusState::Downloading => true,
        // Failures Klein is about to retry stay in Settings: being offline for a minute is not news.
        Some(status) => status.state == UpdateStatusState::Error && status.retry_at.is_none(),
        None => false,
    }));
    let any = memo(move || app.store_error.with(Option::is_some) || app.launch_note.with(Option::is_some) || app.update.with(Option::is_some) || quiet.get());
    effect(move || {
        let small = compact.get();
        news.pad_each(if !any.get() { 0.0 } else if small { 4.0 } else { 16.0 }, 0.0, 0.0, 0.0);
        news.shrink(if small { 0.0 } else { 1.0 }).max_w(if small { Len::Part(0.32) } else { Len::Auto });
    });
    news.child_if(memo(move || app.store_error.with(Option::is_some)), move || {
        let why = move || app.store_error.get().unwrap_or_default();
        let note = row().shrink(0.0).h(28.0).radius(size::RADIUS_SM).center().gap(6.0).focusable().role(Role::Status).live(Say::Polite)
            .label(move || format!("Not saving: {}. Anything changed now is lost when Klein quits.", why()))
            .title(move || format!("Klein isn't saving changes: {}. Anything changed now is lost when it quits.", why()));
        effect(move || _ = if compact.get() { note.w(28.0).pad(0.0, 0.0) } else { note.w(Len::Auto).pad(8.0, 4.0) });
        note.child_if(compact, || icon(icons::CIRCLE_ALERT, 14.0).color(|| tokens().amber)).child_if(memo(move || !compact.get()), || words("Not saving", META).color(|| tokens().amber).one_line())
    });
    // Always there, so that a screen reader knows of it before a message lands in it.
    news.child(row().min_w(0.0).shrink(1.0).role(Role::Alert).child_if(memo(move || app.launch_note.with(Option::is_some)), move || {
        let text = memo(move || app.launch_note.with(|note| note.as_ref().map(|note| note.text.clone()).unwrap_or_default()));
        let ink = move || match app.launch_note.with(|note| note.as_ref().and_then(|note| note.tone)) {
            Some(LaunchTone::Warning) => tokens().amber,
            Some(LaunchTone::Done) => tokens().green,
            Some(LaunchTone::Info) => tokens().secondary,
            _ => tokens().rose,
        };
        item_button(Kind::Trigger, false, move || app.dismiss_launch_note(), move |_| vec![
            words(move || text.get(), META).color(ink).one_line().min_w(0.0).shrink(1.0),
            icon(icons::X, 12.0).color(ink).shrink(0.0),
        ]).min_h(28.0).max_w(420.0).min_w(0.0).shrink(1.0).pad(8.0, 4.0).gap(6.0).radius(size::RADIUS_SM).label(move || format!("Dismiss: {}", text.get())).title(move || text.get())
    }));
    let news_button = move |what: Icon, loud: bool, says: Signal<String>, name: Signal<String>, tip: Signal<String>, act: fn(App)| {
        let button = Button::new(move || if compact.get() { String::new() } else { says.get() }).variant(Variant::Ghost).size(Size::Sm).name(name).tip(tip);
        let ink = move || if loud { tokens().computer_accent_text } else { tokens().secondary };
        let button = button.lead(move |_| col().child_if(compact, move || icon(what, 14.0).color(ink))).on_click(move || act(app)).el().color(ink).shrink(0.0);
        effect(move || if compact.get() { _ = button.w(28.0).pad(0.0, 0.0) });
        button
    };
    news.child_if(memo(move || app.update.with(Option::is_some)), move || {
        let version = memo(move || app.update.with(|update| update.as_ref().map(|update| update.version.clone()).unwrap_or_default()));
        let says = memo(|| "Restart to update".to_owned());
        news_button(icons::REFRESH_CW, true, says, says, memo(move || format!("Klein {} is downloaded. Restart to install it.", version.get())), |app| app.install_update())
    });
    news.child_if(memo(move || app.update.with(Option::is_none) && quiet.get()), move || {
        let failed = memo(move || app.update_status.with(|status| status.as_ref().is_some_and(|status| status.state == UpdateStatusState::Error)));
        let of = move |f: fn(&UpdateStatus) -> String| memo(move || app.update_status.with(|status| status.as_ref().map(f).unwrap_or_default()));
        col().swap(failed, move |failed| {
            let show: fn(App) = |app| app.open_settings_at(SettingsSection::Help);
            if failed {
                let says = memo(|| "Couldn’t update".to_owned());
                return news_button(icons::CIRCLE_ALERT, false, says, says, of(|status| status.error.clone().unwrap_or_default()), show);
            }
            let says = of(|status| match status.percent {
                Some(100.0) => "Preparing update…".to_owned(),
                Some(percent) => format!("Updating {percent}%"),
                None => "Updating…".to_owned(),
            });
            news_button(icons::DOWNLOAD, false, says, of(download_text), of(download_text), show)
        })
    });

    // ---- the tools ----

    let tools = row().shrink(1.0).min_w(0.0).align(Align::Center);
    effect(move || {
        let small = compact.get();
        tools.gap(if small { 2.0 } else { 4.0 }).pad_each(if small { 4.0 } else { 12.0 }, 0.0, if small { 8.0 } else { 14.0 }, 0.0);
    });
    tools.child_if(memo(move || has_choice(app)), move || {
        switcher(app, move || if tight.get() { 72.0 } else if compact.get() { 100.0 } else { 180.0 }, move || tight.get())
    });
    let chat = memo(move || app.active_tab.with(Option::is_some));
    tools.child_if(chat, move || context.button());
    tools.child_if(chat, move || {
        let open = memo(move || app.panel_place() != PanelPlace::Shut);
        let running = app.run_active;
        let button = IconButton::new(move || if open.get() { "Hide side panel" } else { "Show side panel" }.to_owned(), icons::PANEL_RIGHT).pressed(open).on(open)
            .tip(move || format!("{}{}", if open.get() { "Hide side panel" } else { "Side panel" }, if running.get() { ", command running" } else { "" }))
            .on_click(move || app.toggle_panel()).el().shrink(0.0);
        button.child_if(running, || col().size(5.0, 5.0).radius(2.5).bg(|| tokens().green).click_through().pin(None, Some(5.0), Some(5.0), None))
    });
    bar.child(lead).child(title).child(news).child(tools);
    // Windows has no controls of its own over a window without a frame.
    bar.child_if(memo(move || windows.get() && app.panel_place() == PanelPlace::Shut), controls)
}

/// Minimize, maximize and close, as Windows draws them.
fn controls() -> El {
    let button = |name: &'static str, zone: Zone, lines: &'static str, close: bool| {
        let e = row().size(46.0, 40.0).center().role(Role::Button).label(name).title_zone(zone).skip_tab();
        let over = e.hovered();
        let red = rgb(0xC42B1C);
        e.bg(eased(move || if !over.get() { Color::CLEAR } else if close { red } else { tokens().hover }, FAST, EASE)).child(
            canvas(move |p| {
                let ink = if close && over.get() { rgb(0xFFFFFF) } else { tokens().foreground };
                p.stroke(&Path::svg(lines).unwrap_or_default(), 1.0, ink);
            }).size(10.0, 10.0),
        )
    };
    row().h(size::BAR).shrink(0.0).align(Align::Start).children([
        button("Minimize", Zone::Minimize, "M0 5.5H10", false),
        button("Maximize", Zone::Maximize, "M0.5 0.5H9.5V9.5H0.5Z", false),
        button("Close", Zone::Close, "M0.5 0.5L9.5 9.5M9.5 0.5L0.5 9.5", true),
    ])
}
