//! Settings, Computer use: whether agents may use this computer, whether they ask before something risky, the user's browser,
//! and which apps they may use. What is missing here and what runs show only while there is something to do about them.

use crate::ui::*;
use hayai::*;
use klein_app::App;
use klein_kit::*;
use klein_look::{Type, Typed, found::{self, Piece}, icons, size, tokens, words};
use klein_wire::{SuspendedApp, 
    AppAccess, AppClass, BrowserOverview, BrowserSiteAccess, ComputerApp, ComputerEvent, ComputerOmarchy, ComputerOmarchyBind, ComputerOmarchyPlugin, ComputerOverview, ComputerSettings, ConfirmRisky,
    OpenComputerPrivacyPermission, RequestComputerPermissionPermission,
};
use std::rc::Rc;

/// What everything on the page works with.
#[derive(Clone)]
struct Here {
    app: App,
    overview: Signal<Option<ComputerOverview>>,
    failure: Signal<Option<String>>,
    alive: Alive,
}
impl Here {
    fn load(&self) {
        let me = self.clone();
        self.app.computer_overview().then(move |answer| if me.alive.is() {
            match answer {
                Ok(o) => me.overview.set(Some(o)),
                Err(e) => me.failure.set(Some(e)),
            }
        });
    }
    /// Does something, and looks again.
    fn act<T: 'static>(&self, work: klein_app::Ask<T>) {
        self.act_into(self.failure, work);
    }
    fn act_into<T: 'static>(&self, failure: Signal<Option<String>>, work: klein_app::Ask<T>) {
        failure.set(None);
        let me = self.clone();
        work.then(move |answer| if me.alive.is() {
            match answer {
                Ok(_) => me.load(),
                Err(e) => failure.set(Some(e)),
            }
        });
    }
    fn change(&self, f: impl FnOnce(&mut ComputerSettings)) {
        let mut s = self.app.settings.peek().computer.clone();
        f(&mut s);
        put(self.app, "computer", s);
    }
}

pub fn page(app: App) -> El {
    let me = Here { app, overview: signal(None), failure: signal(None), alive: Alive::here() };
    me.load();
    let (o, settings) = (me.overview, setting(app, |s| s.computer.clone()));
    let state = memo(move || o.with(|o| o.as_ref().map(|o| o.state.clone())));
    let (heard, alive) = (me.clone(), me.alive.clone());
    app.on_computer(move |event| {
        if !alive.is() {
            return;
        }
        match event {
            ComputerEvent::State(e) => heard.overview.update(|o| if let Some(o) = o { o.state = e.state.clone() }),
            ComputerEvent::Browser(_) => heard.load(),
            _ => (),
        }
    });

    let unsupported = memo(move || o.with(|o| o.as_ref().is_some_and(|o| match &o.support.macos {
        Some(m) => !m.helper,
        None => o.support.dependencies.is_empty(),
    })));
    let mac = memo(move || o.with(|o| o.as_ref().is_some_and(|o| o.support.macos.is_some())));
    let browser = memo(move || o.with(|o| o.as_ref().is_some_and(|o| o.browser.is_some())));
    let desktops = memo(move || !unsupported.get() && !mac.get());
    let on = memo(move || settings.with(|s| s.enabled));
    let missing = memo(move || o.with(|o| o.as_ref().map_or(vec![], |o| o.support.dependencies.iter().filter(|d| !d.found).cloned().collect::<Vec<_>>())));
    let running = memo(move || state.with(|s| s.as_ref().map_or(0, |s| s.chats.iter().filter(|c| c.desktop.is_some()).count())));
    let paused = memo(move || state.with(|s| s.as_ref().is_some_and(|s| s.paused)));
    let active = memo(move || running.get() > 0 || state.with(|s| s.as_ref().is_some_and(|s| s.chats.iter().any(|c| c.busy))));
    let nothing = memo(move || unsupported.get() && !browser.get());

    let what = move || match (unsupported.get(), browser.get(), mac.get()) {
        (true, true, _) => "The extension uses your browser login. Native app control is unavailable.",
        (true, false, _) => "Native app control is unavailable.",
        (_, _, true) => "Agents work in the background, ask before using each app and wait while you type or click.",
        _ => "Agents use a private desktop in the background.",
    }.to_string();
    let m = me.clone();
    let whole = move || if unsupported.get() && browser.get() { "Let agents use your browser" } else { "Let agents use this computer" }.to_string();
    let master = SettingsRow::new(whole).loose().hint(what).el(row().swap(nothing, move |nothing| {
        let m = m.clone();
        if nothing { done("Unavailable") } else { toggle(on, false, move |on| m.change(|s| s.enabled = on)).label(whole) }
    }));
    let m = me.clone();
    let risky = when(move || on.get() && !nothing.get(), move || {
        let m = m.clone();
        SettingsRow::new("Ask before risky actions").loose().hint("Covers deleting, sending, installing and changing settings.")
            .more("Requests cover the steps they require, such as DNS changes for a website. Agents always ask before payments, final submissions or using credentials you didn\u{2019}t request.").divided()
            .el(Select::new(vec![(ConfirmRisky::Uncovered, "When I didn't ask for it".to_string()), (ConfirmRisky::Always, "Every time".into()), (ConfirmRisky::Never, "Never".into())],
                move || settings.with(|s| s.confirm_risky.clone()), move |v| m.change(|s| s.confirm_risky = v)).el().w(200.0))
    });
    let paired = col();
    let guests = memo(move || state.with(|s| s.as_ref().map_or(vec![], |s| s.chats.iter().filter(|c| c.paired_from.is_some()).cloned().collect::<Vec<_>>())));
    let m = me.clone();
    paired.each(guests, |c| c.chat_id.clone(), move |c| {
        let (m, id) = (m.clone(), c.peek().chat_id);
        SettingsRow::new(move || format!("Connected from {}", c.with(|c| c.paired_from.clone().unwrap_or_default())))
            .hint(move || c.with(|c| if c.paired_viewing == Some(true) { "Sharing live view".into() } else { c.last_action.clone().unwrap_or_else(|| "Paired Computer session".into()) })).divided()
            .el(Button::new("End access").on_click(move || m.act(m.app.stop_computer(Some(&id), Some(true)))).el())
    });
    let reason = memo(move || o.with(|o| o.as_ref().filter(|o| !unsupported.get() && (!o.support.available || o.support.macos.is_some())).and_then(|o| o.support.reason.clone())));

    // A row has a line above it after another row, and none after a sentence or a folded part.
    let failed = me.failure;
    let after_text = memo(move || reason.with(Option::is_some) || failed.with(Option::is_some));
    let asks = memo(move || o.with(|o| o.as_ref().and_then(|o| o.support.macos.as_ref()).is_some_and(|m| m.helper && !(m.accessibility && m.screen_recording))));
    let needs = memo(move || desktops.get() && missing.with(|m| !m.is_empty()));
    let runs = memo(move || on.get() && (paused.get() || active.get()));
    let halted = memo(move || if on.get() && (mac.get() || unsupported.get() && browser.get()) { state.with(|s| s.as_ref().and_then(|s| s.suspended.clone())).unwrap_or_default() } else { vec![] });
    let first = memo(move || !needs.get() && (asks.get() || !after_text.get()));
    let second = memo(move || first.get() || runs.get());
    let third = memo(move || second.get() || halted.with(|h| !h.is_empty()));

    let (a, b, c, d, e, f) = (me.clone(), me.clone(), me.clone(), me.clone(), me.clone(), me.clone());
    col().children([
        master, risky, paired,
        when(move || reason.with(Option::is_some), move || attention(move || reason.get().unwrap_or_default(), false)),
        failure(me.failure),
        when(move || mac.get(), move || permissions(a.clone(), memo(move || !after_text.get()))),
        when(move || needs.get(), move || requirements(o, missing)),
        when(move || runs.get(), move || agents(b.clone(), first, running, paused, desktops)),
        suspended(c, second, halted),
        when(move || browser.get(), move || your_browser(d.clone(), third, settings)),
        when(move || on.get() && o.with(Option::is_some) && !unsupported.get(), move || apps(e.clone(), settings, mac)),
        when(move || on.get() && o.with(Option::is_some) && desktops.get(), move || omarchy(f.clone())),
    ])
}

fn done(s: &'static str) -> El {
    words(s, note_type()).color(|| tokens().green)
}
/// A command to copy, or a folder.
fn command(s: String) -> El {
    col().radius(size::RADIUS_SM).pad(8.0, 2.0).bg(|| tokens().well).min_w(0.0).child(words(s, Type::new(size::TEXT_CODE, 20.0).mono()).color(|| tokens().foreground).selectable())
}
/// A line in the page's own words with one in the font of code.
fn code(s: &str) -> Piece {
    Piece::styled(s, Type::CODE.span())
}

fn requirements(o: Signal<Option<ComputerOverview>>, missing: Signal<Vec<klein_wire::DependencyStatus>>) -> El {
    disclosure_of("System requirements", move || Some(format!("{} missing", missing.with(Vec::len))), signal(true), move || {
        let list = col().gap(2.0);
        list.each(missing, |d| d.id.as_str().to_string(), |d| {
            let d = d.peek();
            let need = |s: String| words(s, ui()).color(|| tokens().muted);
            let e = row().align(Align::Center).gap(8.0).min_h(32.0).children([
                col().size(6.0, 6.0).radius(3.0).shrink(0.0).bg(|| tokens().rose),
                found::title(words(d.label.clone(), ui())).color(|| tokens().foreground).min_w(160.0).shrink(0.0),
                need(format!("Needed for {}", d.needed)).grow().shrink(1.0).w(144.0).min_w(0.0),
            ]);
            match d.install.clone() {
                Some(i) => e.children([command(i.clone()).shrink(1.0), CopyButton::new("Copy the install command", move || Some(i.clone())).el()]),
                None => e.child(need(d.detail.clone().unwrap_or_default()).grow().shrink(1.0).w(144.0).min_w(0.0)),
            };
            found_behind(e)
        });
        let whole = memo(move || o.with(|o| o.as_ref().and_then(|o| o.install_missing.clone())).filter(|_| missing.with(Vec::len) > 1));
        list.child(when(move || whole.with(Option::is_some), move || {
            let all = move || whole.get().unwrap_or_default();
            col().pad_each(14.0, 0.0, 0.0, 0.0).gap(4.0).children([
                words("Everything missing:", ui()).color(|| tokens().muted),
                // Its box keeps 40 free for the button.
                row().align(Align::Center).gap(8.0).pad_each(0.0, 0.0, 4.0, 0.0).dynamic(move || {
                    let all = all();
                    vec![command(all.clone()).shrink(1.0), CopyButton::new("Copy the install command", move || Some(all.clone())).el()]
                }),
            ])
        }));
        col().pad_each(0.0, 0.0, 0.0, 4.0).child(list)
    })
}
fn ui() -> Type {
    Type::new(size::TEXT_UI, 20.0).body()
}

/// macOS: Klein Computer's two permissions until they are given, each with the system's own question and a way to its list.
/// Screen Recording counts once the helper starts again, which looking again does.
fn permissions(me: Here, line: Signal<bool>) -> El {
    let failed = signal(None::<String>);
    let given = { let o = me.overview; memo(move || o.with(|o| o.as_ref().and_then(|o| o.support.macos.as_ref()).filter(|m| m.helper).map_or((true, true), |m| (m.accessibility, m.screen_recording)))) };
    let one = move |me: Here, line: Signal<bool>, title: &'static str, missing: &'static str, ask: RequestComputerPermissionPermission, open: OpenComputerPrivacyPermission| {
        let other = me.clone();
        SettingsRow::new(title).loose().hint(missing).divided_if(line).el(buttons([
            Button::new("Request").name(format!("Request {title}")).on_click(move || me.act_into(failed, me.app.request_computer_permission(&ask))).el(),
            Button::new("Open System Settings").name(format!("Open System Settings for {title}")).on_click(move || other.act_into(failed, other.app.open_computer_privacy(&open))).el(),
        ]))
    };
    let (a, b, again) = (me.clone(), me.clone(), me);
    col().children([
        when(move || !given.get().0, move || one(a.clone(), line, "Accessibility", "Lets Klein Computer read and control app windows.", RequestComputerPermissionPermission::Accessibility, OpenComputerPrivacyPermission::Accessibility)),
        when(move || !given.get().1, move || one(b.clone(), memo(move || line.get() || !given.get().0), "Screen Recording", "Captures only the window the agent uses. Otherwise, agents see only UI elements.", RequestComputerPermissionPermission::ScreenRecording, OpenComputerPrivacyPermission::ScreenRecording)),
        when(move || given.get() != (true, true), move || {
            let again = again.clone();
            SettingsRow::new("Permissions").loose().hint("Checking restarts Klein Computer to apply Screen Recording access.").divided().el(Button::new("Check again").on_click(move || again.load()).el())
        }),
        failure(failed),
    ])
}

fn agents(me: Here, line: Signal<bool>, running: Signal<usize>, paused: Signal<bool>, desktops: Signal<bool>) -> El {
    let hint = move || if paused.get() { "Paused".into() } else if running.get() > 0 { format!("{} running.", running.get()) } else { "An agent is using your apps or browser.".into() };
    let (a, b) = (me.clone(), me);
    SettingsRow::new(move || if running.get() > 0 { "Agent desktops".to_string() } else { "Agents".into() }).loose().hint(hint).divided_if(line).el(row().align(Align::Center).children([
        row().swap(paused, move |paused| {
            let a = a.clone();
            if paused { Button::new("Resume").on_click(move || a.act(a.app.resume_computer(None))).el() } else { Button::new("Stop all").on_click(move || a.act(a.app.stop_computer(None, None))).el() }
        }),
        when(move || desktops.get() && running.get() > 0, move || {
            let b = b.clone();
            row().pad_each(4.0, 0.0, 0.0, 0.0).child(Button::new("Stop and close").on_click(move || b.act(b.app.stop_computer(None, Some(true)))).el())
        }),
    ]))
}

fn suspended(me: Here, line: Signal<bool>, all: Signal<Vec<SuspendedApp>>) -> El {
    let e = col();
    e.each(all, |s| s.pid as i64, move |s| {
        let (me, pid, o) = (me.clone(), s.peek().pid, me.overview);
        let line = memo(move || line.get() || all.with(|a| a.first().is_some_and(|f| f.pid != pid)));
        let name = move || s.with(|s| s.name.clone().or_else(|| o.with(|o| o.as_ref().and_then(|o| o.apps.iter().find(|a| Some(&a.id) == s.app_id.as_ref()).map(|a| a.name.clone())))).or_else(|| s.app_id.clone()).unwrap_or_else(|| format!("process {}", s.pid)));
        SettingsRow::new(move || format!("Suspended: {}", name())).loose().hint(move || s.with(|s| s.reason.clone())).divided_if(line).el(Button::new("Resume").on_click(move || me.act(me.app.resume_computer_app(Some(pid)))).el())
    });
    e
}

// ---- The browser ----

/// A website the user typed, as the service keys them, or None when it is not one.
fn site_of(typed: &str) -> Option<String> {
    let t = typed.trim().to_lowercase();
    let scheme = t.split_once("://").is_some_and(|(s, _)| s.starts_with(|c: char| c.is_ascii_lowercase()) && s.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || "+.-".contains(c)));
    let url = url::Url::parse(&if scheme { t.clone() } else { format!("https://{t}") }).ok().filter(|u| !t.is_empty() && matches!(u.scheme(), "http" | "https"))?;
    let host = url.host_str()?.to_lowercase();
    let host = host.strip_suffix('.').unwrap_or(&host);
    let host = host.strip_prefix("www.").unwrap_or(host);
    let label = |l: &str| !l.is_empty() && l.len() <= 63 && !l.starts_with('-') && !l.ends_with('-') && l.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    let address = host.strip_prefix('[').and_then(|h| h.strip_suffix(']')).is_some_and(|h| !h.is_empty() && h.bytes().all(|b| b.is_ascii_hexdigit() || b == b':' || b == b'.'));
    (address || host.len() <= 253 && host.split('.').all(label)).then(|| host.to_string())
}

fn your_browser(me: Here, line: Signal<bool>, settings: Signal<ComputerSettings>) -> El {
    let (failed, working) = (signal(None::<String>), signal(false));
    let o = me.overview;
    let b = move || o.with(|o| o.as_ref().and_then(|o| o.browser.clone())).unwrap_or_default();
    let b = memo(b);
    let run = {
        let me = me.clone();
        move |work: klein_app::Ask<Option<BrowserOverview>>| {
            failed.set(None);
            working.set(true);
            let me = me.clone();
            work.then(move |answer| if me.alive.is() {
                working.set(false);
                match answer {
                    Ok(Some(next)) => me.overview.update(|o| if let Some(o) = o { o.browser = Some(next) }),
                    Ok(None) => (),
                    Err(e) => failed.set(Some(e)),
                }
            });
        }
    };
    let hint = move || b.with(|b| if b.busy == Some(true) {
        "Another Klein instance is connected.".into()
    } else if let Some(c) = b.connections.first() {
        format!("{} \u{b7} Extension {}. Agents use your login in a separate tab group and ask before visiting new sites.", c.browser, c.version)
    } else if b.setup.set_up {
        "Load the extension to connect.".into()
    } else {
        "Agents use your login in a separate tab group and ask before visiting new sites.".to_string()
    });
    let none = memo(move || b.with(|b| b.setup.browsers.is_empty()));
    let how = memo(move || b.with(|b| (!b.connections.is_empty(), b.setup.set_up)));
    let app = me.app;
    let control = row().swap(how, move |(connected, set_up)| {
        let (remove, again) = (run.clone(), run.clone());
        match (connected, set_up) {
            (true, true) => Button::new("Disconnect").tip("Removes Klein's connector. The extension stays until you remove it in your browser.").disabled(working).on_click(move || remove(app.uninstall_computer_browser())).el(),
            (true, false) => row().align(Align::Center).gap(4.0).children([col().size(6.0, 6.0).radius(3.0).bg(|| tokens().green), done("Connected")]),
            (false, _) => row().align(Align::Center).gap(4.0)
                .children(set_up.then(|| Button::new("Remove").disabled(working).on_click(move || remove(app.uninstall_computer_browser())).el()))
                .child(Button::new(if set_up { "Set up again" } else { "Set up" }).disabled(move || working.get() || none.get() || b.with(|b| b.busy == Some(true))).on_click(move || again(app.install_computer_browser())).el()),
        }
    });
    let sites = memo(move || settings.with(|s| {
        let mut all: Vec<(String, BrowserSiteAccess)> = s.sites.iter().map(|(k, v)| (k.clone(), v.clone())).collect();
        all.sort_by(|a, b| a.0.cmp(&b.0));
        all
    }));
    let open = signal(sites.with(|s| !s.is_empty()));
    let some = memo(move || sites.with(|s| !s.is_empty()));
    effect(move || if some.get() { open.set(true) });
    let websites = disclosure_of("Websites", move || Some(sites.with(|s| if s.is_empty() { "Ask on first use".into() } else { format!("{} saved", s.len()) })), open, move || {
        let list = col().gap(8.0);
        let m = me.clone();
        list.each(sites, |s| s.0.clone(), move |s| {
            let (m, site) = (m.clone(), s.peek().0);
            let (gone, key) = (m.clone(), site.clone());
            let forget = site.clone();
            found_behind(row().align(Align::Center).justify(Justify::Between).min_h(36.0).children([
                words(site.clone(), ui()).color(|| tokens().foreground),
                buttons([
                    segmented([Segment::new(BrowserSiteAccess::Allow, "Allow"), Segment::new(BrowserSiteAccess::Never, "Never")], move || s.with(|s| s.1.clone()), false, move |v| m.change(|s| _ = s.sites.insert(key.clone(), v))).label(format!("Access to {site}")),
                    IconButton::painted(format!("Forget {site}"), |ink| klein_look::icon(icons::X, 12.0).color(ink)).size(Size::Xs).tip("Ask again").on_click(move || gone.change(|s| _ = s.sites.shift_remove(&forget))).el(),
                ]),
            ]))
        });
        let typed = signal(String::new());
        let add = Rc::new(move |access: BrowserSiteAccess| {
            let t = typed.peek();
            let Some(site) = site_of(&t) else {
                return failed.set(Some(format!("{} is not a website.", serde_json::to_string(t.trim()).unwrap_or_default())));
            };
            failed.set(None);
            typed.set(String::new());
            me.change(|s| _ = s.sites.insert(site, access));
        });
        let (enter, allow, never) = (add.clone(), add.clone(), add);
        let none = move || typed.with(|t| t.trim().is_empty());
        col().gap(8.0).children([
            note("By default, agents ask once per site per chat. Saved rules include subdomains. Password vaults and extension stores are blocked."),
            list.visible(some),
            row().align(Align::Center).gap(8.0).min_h(36.0).children([
                TextField::new(typed).mono().label("Website domain").hint("example.com").on_submit(move |t| if !t.trim().is_empty() { enter(BrowserSiteAccess::Allow) }).el().grow().min_w(0.0),
                buttons([Button::new("Allow").disabled(none).on_click(move || allow(BrowserSiteAccess::Allow)).el(), Button::new("Never").disabled(none).on_click(move || never(BrowserSiteAccess::Never)).el()]),
            ]),
        ])
    });
    col().children([
        SettingsRow::new("Agents in your browser").loose().hint(hint).divided_if(line).el(control),
        when(move || none.get(), || note("No Chromium, Chrome, Brave, Edge or Vivaldi profile on this computer.")),
        failure(failed),
        when(move || how.get() == (false, true), move || steps(app, b)),
        websites,
    ])
}

/// Loading the extension is the user's to do, once.
fn steps(app: App, b: Signal<BrowserOverview>) -> El {
    let t = Type::new(size::TEXT_META, 18.75).body();
    let strong = move |s: &str| Piece::styled(s, t.weight(700.0).span());
    let step = move |n: u32, text: El, after: Option<El>| row().role(Role::ListItem).children([
        words(format!("{n}."), t).color(|| tokens().foreground).w(16.0).shrink(0.0),
        col().pad_each(2.0, 0.0, 0.0, 0.0).grow().min_w(0.0).child(text.typed(t).color(|| tokens().foreground)).children(after.map(|a| col().pad_each(0.0, 4.0, 0.0, 0.0).child(a))),
    ]);
    let browsers = row().wrap().gap(4.0);
    browsers.dynamic(move || b.with(|b| b.setup.browsers.iter().filter(|x| x.installed).map(|x| {
        let id = x.id.clone();
        Button::new(x.name.clone()).on_click(move || app.open_browser_extensions(&id).then(|_| ())).el()
    }).collect()));
    let folder = memo(move || b.with(|b| b.setup.extension_dir.clone()));
    let pick = row().align(Align::Center).gap(4.0).children([col().min_w(0.0).shrink(1.0).child(row().dynamic(move || vec![command(folder.get())])), CopyButton::new("Copy the folder", move || Some(folder.get())).el()]);
    col().role(Role::List).gap(6.0).pad_each(0.0, 2.0, 0.0, 8.0).children([
        step(1, found::pieces(move || vec![Piece::plain("Open your browser's extensions page and turn on "), strong("Developer mode"), Piece::plain(".")]), Some(browsers)),
        step(2, found::pieces(move || vec![Piece::plain("Choose "), strong("Load unpacked"), Piece::plain(" and pick this folder:")]), Some(pick)),
        step(3, found::pieces(|| vec![Piece::plain("Pin Klein to monitor or stop agents.")]), None),
    ])
}

// ---- Apps ----

fn always_asks(s: &ComputerSettings, k: &AppClass) -> bool {
    match k {
        AppClass::Terminal => !s.allow_terminals,
        AppClass::FileManager => !s.allow_file_managers,
        AppClass::SystemSettings => !s.allow_system_settings,
        _ => true,
    }
}
/// What a setting can be saved under: the id of a desktop entry.
fn app_id(id: &str) -> bool {
    let fine = |b: u8| b.is_ascii_alphanumeric() || b"._+-".contains(&b);
    let b = id.as_bytes();
    (1..=128).contains(&b.len()) && b[0].is_ascii_alphanumeric() && fine(b[b.len() - 1]) && b.iter().all(|b| fine(*b) || *b == b' ')
}
/// "a", "a and b", "a, b, and c".
fn listed(all: &[&str]) -> String {
    match all {
        [] => String::new(),
        [a] => (*a).into(),
        [a, b] => format!("{a} and {b}"),
        [most @ .., last] => format!("{}, and {last}", most.join(", ")),
    }
}

/// What the user answered for each app, to change it, and the agents' own logins. Nothing here needs doing: agents ask.
fn apps(me: Here, settings: Signal<ComputerSettings>, mac: Signal<bool>) -> El {
    let (open, filter, yours, resetting) = (signal(false), signal(String::new()), signal(false), signal(None::<String>));
    // On macOS they use the user's own apps. Here the list is for the agents' copies or for the user's own windows.
    let user = memo(move || mac.get() || yours.get());
    let saved = move || Some(settings.with(|s| if s.apps.is_empty() { "Ask on first use".into() } else { format!("{} saved", s.apps.len()) }));
    col().child(disclosure_of("Apps", saved, open, move || {
        let about = move || {
            let asking = settings.with(|s| [(s.allow_terminals, "terminals"), (s.allow_file_managers, "file managers"), (s.allow_system_settings, "system settings")].into_iter().filter(|a| !a.0).map(|a| a.1).collect::<Vec<_>>());
            let first = if mac.get() || !yours.get() { "By default, agents ask once per app per chat." } else { "Agents leave your active window, mouse and keyboard alone." };
            format!("{first}{} Password managers are blocked.", if asking.is_empty() { String::new() } else { format!(" Approval is required in every chat for {}.", listed(&asking)) })
        };
        let o = me.overview;
        let shown = memo(move || filter.with(|f| {
            let needle = f.trim().to_lowercase();
            o.with(|o| o.as_ref().map_or(vec![], |o| o.apps.iter().filter(|a| a.name.to_lowercase().contains(&needle) || a.id.to_lowercase().contains(&needle)).cloned().collect::<Vec<_>>()))
        }));
        let none = memo(move || shown.with(Vec::is_empty));
        let (rows, m) = (col(), me.clone());
        rows.each(shown, |a| a.id.clone(), move |a| one_app(m.clone(), a, settings, user, shown));
        let list = scroller(rows, Bar::PAGE);
        list.el.max_h(360.0);
        let profiles = memo(move || if mac.get() { vec![] } else { o.with(|o| o.as_ref().map_or(vec![], |o| o.profiles.clone())) });
        let m = me.clone();
        col().gap(8.0).children([
            row().visible(move || !mac.get()).child(segmented([Segment::new(false, "Agent desktop"), Segment::new(true, "Your windows")], move || yours.get(), false, move |v| yours.set(v)).label("Which windows the list is for")),
            note(about),
            col().pad_each(0.0, 0.0, 0.0, 4.0).child(TextField::new(filter).label("Filter apps").hint("Filter apps").el()),
            list.el,
            when(move || none.get(), || note("No apps match.")),
            when(move || profiles.with(|p| !p.is_empty()), move || {
                let m = m.clone();
                let e = col().gap(2.0).pad(0.0, 6.0).child(col().gap(3.0).children([
                    found::title(words("Agent logins", Type::new(size::TEXT_UI, 20.0)).color(|| tokens().foreground)), words("Reset signs the agent out of that app.", Type::META).color(|| tokens().muted),
                ]));
                let list = col().gap(2.0);
                list.each(profiles, |p| p.clone(), move |p| {
                    let (p, m) = (p.peek(), m.clone());
                    let (mine, pressed) = (p.clone(), p.clone());
                    let sure = memo(move || resetting.with(|r| r.as_ref() == Some(&mine)));
                    let (label, name) = (move || if sure.get() { "Click again to reset".to_string() } else { "Reset".into() }, p.clone());
                    found_behind(row().align(Align::Center).justify(Justify::Between).min_h(36.0).children([
                        words(p, ui()).color(|| tokens().foreground),
                        Button::new(label).name(move || format!("{} {name}", label())).on_click(move || {
                            if !sure.peek() {
                                return resetting.set(Some(pressed.clone()));
                            }
                            resetting.set(None);
                            m.act(m.app.reset_computer_profile(&pressed));
                        }).el(),
                    ]))
                });
                e.child(list)
            }),
        ])
    }))
}
fn one_app(me: Here, a: Signal<ComputerApp>, settings: Signal<ComputerSettings>, user: Signal<bool>, all: Signal<Vec<ComputerApp>>) -> El {
    let id = a.peek().id;
    let blocked = memo(move || a.with(|a| a.blocked.clone()));
    // Saving "Allow" for one of these does nothing: Klein asks in every chat.
    let asks = memo(move || a.with(|a| a.kind.as_ref().is_some_and(|k| settings.with(|s| always_asks(s, k)))));
    let key = id.clone();
    let access = memo(move || {
        let set = settings.with(|s| s.apps.get(&key).and_then(|e| if user.get() { e.user.clone() } else { e.agent.clone() })).unwrap_or(AppAccess::Ask);
        if asks.get() && set == AppAccess::Allow { AppAccess::Ask } else { set }
    });
    let (first, key) = (memo({ let id = id.clone(); move || all.with(|l| l.first().is_some_and(|a| a.id == id)) }), id.clone());
    let how = memo(move || (blocked.get(), asks.get()));
    let e = row().align(Align::Center).gap(8.0).min_h(40.0).children([
        titled(words(move || a.with(|a| a.name.clone()), ui()).color(move || if blocked.with(Option::is_some) { tokens().muted } else { tokens().foreground }).one_line().grow().min_w(0.0), id),
        row().shrink(0.0).swap(how, move |(blocked, asks)| {
            if let Some(why) = blocked {
                return titled(row().align(Align::Center).gap(6.0).h(28.0).children([klein_look::icon(icons::LOCK, 12.0).color(|| tokens().muted), words("Blocked", note_type()).color(|| tokens().muted)]), why);
            }
            let mut options = vec![Segment::new(AppAccess::Ask, "Ask"), Segment::new(AppAccess::Never, "Never")];
            if !asks {
                options.insert(1, Segment::new(AppAccess::Allow, "Allow"));
            }
            let (me, key) = (me.clone(), key.clone());
            segmented(options, move || access.get(), false, move |v| {
                if !app_id(&key) {
                    return me.failure.set(Some(format!("invalid app id {}", serde_json::to_string(&key).unwrap_or_default())));
                }
                let user = user.peek();
                me.change(|s| {
                    let mut e = s.apps.get(&key).cloned().unwrap_or_default();
                    *(if user { &mut e.user } else { &mut e.agent }) = Some(v).filter(|v| *v != AppAccess::Ask);
                    if e.agent.is_some() || e.user.is_some() { _ = s.apps.insert(key.clone(), e) } else { _ = s.apps.shift_remove(&key) }
                });
            }).label(move || format!("Access to {}", a.with(|a| a.name.clone())))
        }),
    ]);
    found_behind(e).child(col().click_through().pin(Some(0.0), Some(0.0), Some(0.0), None).h(1.0).bg(move || if first.get() { Color::CLEAR } else { tokens().hairline }))
}

// ---- The desktop ----

/// Omarchy's stop key and bar widget, each until it is there. Both change the user's own files, so each is a button, and the
/// key shows the very lines and the file before anything is written.
fn omarchy(me: Here) -> El {
    let (status, busy, failed, asking) = (signal(None::<ComputerOmarchy>), signal(""), signal(None::<String>), signal(false));
    let (app, alive) = (me.app, me.alive.clone());
    let first = alive.clone();
    app.computer_omarchy().then(move |a| if first.is() && let Ok(a) = a { status.set(Some(a)) });
    let run = move |which: &'static str, work: klein_app::Ask<ComputerOmarchy>| {
        busy.set(which);
        failed.set(None);
        let alive = alive.clone();
        work.then(move |answer| if alive.is() {
            busy.set("");
            match answer {
                Ok(s) => status.set(Some(s)),
                Err(e) => failed.set(Some(e)),
            }
        });
    };
    let bind = memo(move || status.with(|s| match s.as_ref().map(|s| &s.bind) {
        Some(ComputerOmarchyBind::Available(b)) => Some((b.file.clone(), b.lines.clone())),
        _ => None,
    }));
    let widget = memo(move || status.with(|s| match s.as_ref().map(|s| &s.plugin) {
        Some(ComputerOmarchyPlugin::Available(_)) => Some("Add to the bar"),
        Some(ComputerOmarchyPlugin::Installed(p)) if p.outdated => Some("Update"),
        Some(ComputerOmarchyPlugin::Installed(p)) if !p.enabled => Some("Enable"),
        _ => None,
    }));
    let (add, install) = (run.clone(), run);
    let dialog = move || {
        let add = add.clone();
        let (file, lines) = bind.peek().unwrap_or_default();
        let o = confirm_bind(file, lines, move || asking.set(false), move || add("bind", app.add_computer_stop_bind()));
        app.modals.update(|n| *n += 1);
        on_cleanup(move || {
            untrack(|| app.modals.update(|n| *n = n.saturating_sub(1)));
            o.close();
        });
        col()
    };
    when(move || bind.with(Option::is_some) || widget.get().is_some() || failed.with(Option::is_some), move || {
        let install = install.clone();
        let dialog = dialog.clone();
        col().children([
            settings_subhead("Your desktop"),
            when(move || bind.with(Option::is_some), move || SettingsRow::new("Stop key").loose().hint("Super+Shift+Esc stops all agents system-wide.")
                .el(Button::new(move || if busy.get() == "bind" { "Adding\u{2026}".to_string() } else { "Add the key".into() }).disabled(move || !busy.get().is_empty()).on_click(move || asking.set(true)).el())),
            when(move || widget.get().is_some(), move || {
                let install = install.clone();
                let r = SettingsRow::new("Bar widget").loose().hint("Watch or stop agents from the Omarchy bar.");
                (if bind.with(Option::is_some) { r.divided() } else { r }).el(Button::new(move || if busy.get() == "plugin" { "Installing\u{2026}" } else { widget.get().unwrap_or_default() }.to_string()).disabled(move || !busy.get().is_empty())
                    .on_click(move || install("plugin", app.install_computer_plugin())).el())
            }),
            failure(failed),
            col().child_if(asking, move || untrack(&dialog)),
        ])
    })
}
fn confirm_bind(file: String, lines: String, gone: impl Fn() + 'static, act: impl Fn() + Clone + 'static) -> Overlay {
    let all: Vec<&str> = lines.split('\n').collect();
    let n = all.len();
    let diff = all.iter().enumerate().filter(|(i, l)| !l.is_empty() || *i > 0 && *i < n - 1).map(|(_, l)| format!("+ {l}")).collect::<Vec<_>>().join("\n");
    let title = "Add the stop key to your Hyprland bindings?";
    Dialog::new(title).compact().alert(format!("Klein backs up {file} and adds these lines. Hyprland reloads automatically.")).on_close(gone).open(move |close| {
        let (no, yes) = (close.act(), close.act());
        col().gap(12.0).children([
            dialog_title(title),
            col().gap(10.0).pad_each(0.0, 0.0, 0.0, 2.0).children([
                found::pieces(move || vec![Piece::plain("Klein backs up "), code(&file), Piece::plain(" and adds these lines. Hyprland reloads automatically.")]).typed(Type::UI.line(20.0)).color(|| tokens().muted),
                col().radius(size::RADIUS_MD).pad(10.0, 8.0).bg(|| tokens().well).child(words(diff, Type::new(size::TEXT_CODE, 19.375).mono()).color(|| tokens().green).selectable()),
            ]),
            dialog_actions([
                Button::new("Cancel").autofocus(true).on_click(no).el(),
                Button::new("Add the key").variant(Variant::Primary).on_click(move || { yes(); act() }).el(),
            ]),
        ])
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_website_is_its_host() {
        for (typed, want) in [
            ("github.com", Some("github.com")), (" https://www.GitHub.com/a?b ", Some("github.com")), ("mail.example.eu:8080", Some("mail.example.eu")), ("localhost", Some("localhost")),
            ("b\u{fc}cher.example", Some("xn--bcher-kva.example")), ("ftp://x.com", None), ("not a site", None), ("", None), ("-a.com", None),
        ] {
            assert_eq!(site_of(typed).as_deref(), want, "{typed}");
        }
    }
    #[test]
    fn lists_read_as_in_english() {
        assert_eq!((listed(&["a"]), listed(&["a", "b"]), listed(&["a", "b", "c"])), ("a".into(), "a and b".into(), "a, b, and c".into()));
    }
    #[test]
    fn knows_the_ids_it_can_save() {
        assert!(app_id("org.gnome.Nautilus") && app_id("Google Maps") && !app_id("") && !app_id("a/b") && !app_id(" a"));
    }
}
