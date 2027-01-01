//! What paired devices may do on this computer, on the page and in the pairing dialog, and who has its screen open.

use crate::common::*;
use hayai::*;
use klein_app::{App, Ask};
use klein_kit::*;
use klein_look::{Type, icons, tokens, words};
use klein_model::{machine_status::AccessLevel, time};
use klein_wire::*;

/// "Ada's iPhone is controlling this computer"
pub fn access_line(c: &RemoteController) -> String {
    let what = if c.agent_desktop == Some(true) { "an agent’s desktop" } else { c.through.as_deref().unwrap_or("this computer") };
    format!("{} is {} {what}", c.device, if c.view_only { "watching" } else { "controlling" })
}

/// Whoever has a screen open from here is named for as long as they do, with a way to end it. It takes no room while nobody
/// has.
pub fn remote_access(app: App) -> El {
    let all = memo(move || app.remote.with(|r| r.as_ref().map_or(vec![], |r| r.controllers.clone())));
    let high = window_size(this_window());
    let list = col().scroll().gap(4.0).pad_each(20.0, 4.0, 14.0, 4.0).role(Role::Group).label("Remote control").each(move || all.get(), |c| c.id.clone(), move |c| {
        let id = c.peek().id;
        let line = words(move || access_line(&c.get()), SMALL).color(|| tokens().amber).grow().min_w(0.0).role(Role::Status).live(Say::Polite);
        row().align(Align::Center).gap(8.0).children([
            klein_look::icon(icons::MONITOR, 14.0).color(|| tokens().amber).shrink(0.0),
            line,
            Button::new("Stop").size(Size::Sm).icon(icons::CIRCLE_STOP, 12.0).on_click(move || drop(app.remote_stop(Some(&id)))).el(),
        ])
    });
    effect(move || _ = list.max_h((high.get().1 * 0.25).max(40.0)));
    col().shrink(0.0).child(list).visible(move || !all.with(Vec::is_empty))
}

fn when(e: &RemoteLogEntry) -> String {
    let at = time::local(e.at);
    let start = format!("{}, {}", time::month_day_year(&at), time::clock(&at));
    let Some(end) = e.ended_at else { return start };
    let minutes = klein_model::js::round((end - e.at) / time::MINUTE);
    format!("{start} · {}", if minutes < 1.0 { "under a minute".into() } else { format!("{minutes} min") })
}

fn level_words(l: AccessLevel) -> (&'static str, &'static str) {
    match l {
        AccessLevel::Chat => ("Chat", "Read, start and answer chats here. The agents in them can still work on this computer."),
        AccessLevel::Work => ("Chat and work", "Also open a terminal, run commands as you, and read and change your files."),
        AccessLevel::Screen => ("Chat, work and use the screen", "Also see this screen, type, click and unlock it. Agents on paired computers still ask here first."),
    }
}
/// A mix set before there was one choice, in words. It stays until another choice is made.
fn earlier(a: &PairedAccess) -> String {
    let more = [(a.work, ", work"), (a.screen, ", see and control the screen"), (a.agents, ", agents may ask to use apps here")];
    format!("Set before: chat{}.", more.iter().filter(|m| m.0).map(|m| m.1).collect::<String>())
}

#[derive(Clone, Copy)]
pub struct Access {
    app: App,
    pub overview: Signal<Option<RemoteControlOverview>>,
    mac: Signal<Option<ComputerSupportMacos>>,
    error: Signal<String>,
    asking: Signal<bool>,
}
impl Access {
    /// Read now, and again whenever somebody comes or goes, for as long as what shows it is there.
    pub fn new(app: App) -> Access {
        let me = Access { app, overview: signal(None), mac: signal(None), error: signal(String::new()), asking: signal(false) };
        me.load();
        app.remote_on_event(move |e| if matches!(e, RemoteEvent::State(_)) { me.load() });
        me
    }
    fn load(self) {
        self.take(self.app.remote_overview(), || ());
    }
    fn take(self, ask: Ask<RemoteControlOverview>, done: impl FnOnce() + 'static) {
        self.error.set(String::new());
        ask.then(move |found| {
            match found {
                Ok(next) => {
                    let mac = next.screen.platform == Some(RemotePlatform::Macos);
                    self.overview.set(Some(next));
                    if mac {
                        self.app.computer_overview().then(move |o| match o {
                            Ok(o) => self.mac.set(o.support.macos),
                            Err(e) => self.error.set(e),
                        });
                    }
                }
                Err(e) => self.error.set(e),
            }
            done();
        });
    }
    fn with<R: Default>(self, f: impl Fn(&RemoteControlOverview) -> R) -> R {
        self.overview.with(|o| o.as_ref().map(f).unwrap_or_default())
    }
    fn level(self) -> Option<AccessLevel> {
        self.with(|o| AccessLevel::of(&o.access))
    }
    fn possible(self) -> bool {
        self.level() == Some(AccessLevel::Screen) || self.with(|o| {
            // Permission is something to fix here; anything else means the screen can't be shown at all.
            o.screen.available || matches!(o.screen.unavailable, Some(RemoteUnavailable::Permission | RemoteUnavailable::NoScreen))
        })
    }
}

/// Where the rows are, which decides how they are laid out.
#[derive(Clone, Copy, PartialEq)]
pub enum Place {
    Page,
    Dialog,
}
impl Place {
    fn row(self, title: &'static str, hint: impl Fn() -> String + 'static, control: El) -> El {
        if self == Place::Page {
            return SettingsRow::new(title).hint(hint).divided().el(control);
        }
        let hint = live(hint, String::new());
        let title = words(title, Type::UI).color(foreground);
        control.labelled_by(title).describe(hint);
        // A row outside of Settings gives its control 220, whatever is left for the words.
        over(row().align(Align::Center).justify(Justify::Between).gap(16.0).min_h(40.0).pad(0.0, 5.0).children([
            col().gap(1.0).shrink(1.0).min_w(0.0).children([title, words(hint, SMALL).color(secondary)]),
            row().justify(Justify::End).w(220.0).shrink(0.0).child(control),
        ]))
    }
}

/// The gap of a dialog. A row has it itself, so that one that isn't there leaves none.
fn over(e: El) -> El {
    col().pad_each(0.0, 12.0, 0.0, 0.0).child(e)
}

/// The one choice about paired devices. Main asks before it gives them more.
pub fn paired_rows(access: Access, place: Place) -> El {
    let Access { app, overview, mac, error, asking } = access;
    let level = memo(move || access.level());
    let there = memo(move || overview.with(Option::is_some));
    let all = col();
    all.child_if(there, move || {
        let options = memo(move || {
            let mut all: Vec<(Option<AccessLevel>, String)> = vec![];
            if level.get().is_none() {
                all.push((None, "As set before".into()));
            }
            let possible = access.possible();
            all.extend(AccessLevel::ALL.into_iter().filter(|l| *l != AccessLevel::Screen || possible).map(|l| (Some(l), level_words(l).0.into())));
            all
        });
        let pick = Select::new(move || options.get(), move || level.get(), move |next: Option<AccessLevel>| {
            let Some(next) = next.filter(|n| Some(*n) != level.peek() && !asking.peek()) else { return };
            asking.set(true);
            access.take(app.remote_set_access(&wire_level(next)), move || asking.set(false));
        }).el().w(if place == Place::Page { 200.0 } else { 220.0 });
        place.row("Paired devices may", move || level.get().map_or_else(|| access.with(|o| earlier(&o.access)), |l| level_words(l).1.into()), pick)
    });
    let why = memo(move || access.with(|o| o.screen.message.clone()).filter(|m| !m.is_empty() && !access.possible()));
    let quiet: Out = if place == Place::Page { muted } else { secondary };
    all.child_if(memo(move || why.with(Option::is_some)), move || {
        let said = move || format!("This screen can’t be shared. {}", why.get().unwrap_or_default());
        if place == Place::Page { note(said, 6.0) } else { over(words(said, Type::UI).color(quiet)) }
    });
    let lacks = memo(move || {
        let on = access.with(|o| o.access.screen);
        mac.with(|m| m.as_ref().filter(|_| on).map(|m| (!m.screen_recording, !m.accessibility))).unwrap_or_default()
    });
    let allow = move || Button::new("Allow…").on_click(move || access.take(app.remote_request_permissions(), || ())).el();
    all.child_if(move || lacks.get().0, move || place.row("Screen Recording", || "Needed to share this screen.".into(), allow()));
    all.child_if(move || lacks.get().1, move || place.row("Accessibility", || "Needed for typing and clicking.".into(), allow()));
    all.child_if(move || lacks.get() != (false, false), move || {
        let again = Button::new("Check again").on_click(move || access.load()).el();
        place.row("Permissions", || "Look for Klein Computer in System Settings → Privacy & Security.".into(), again).named(again, "Check again")
    });
    all.child_if(memo(move || error.with(|e| !e.is_empty())), move || if place == Place::Page { big_failure(error) } else { over(big_failure(error)) });
    all
}
pub trait Named {
    fn named(self, control: El, name: &'static str) -> El;
}
impl Named for El {
    /// The control says itself what it does, and not what its row is called.
    fn named(self, control: El, name: &'static str) -> El {
        control.semantics(|s| s.labelled_by = None).label(name);
        self
    }
}

fn wire_level(l: AccessLevel) -> klein_wire::AccessLevel {
    match l {
        AccessLevel::Chat => klein_wire::AccessLevel::Chat,
        AccessLevel::Work => klein_wire::AccessLevel::Work,
        AccessLevel::Screen => klein_wire::AccessLevel::Screen,
    }
}

pub fn recent_sessions(access: Access) -> El {
    let log = memo(move || access.with(|o| o.log.clone()));
    let open = signal(false);
    col().child_if(memo(move || !log.with(Vec::is_empty)), move || {
        let list = col().gap(8.0).each(move || log.get(), |e| e.at.to_bits(), |e| {
            let e = e.peek();
            let who = format!("{} {} {}", e.device, if e.view_only == Some(true) { "watched" } else { "controlled" }, e.screen);
            let address = if e.address.is_empty() { String::new() } else { format!(" · {}", e.address) };
            row().wrap().align(Align::Center).gap(10.0).children([
                words(who, Type::UI).color(foreground).grow().min_w(0.0),
                facts(format!("{}{address}", when(&e)), SMALL, foreground),
            ])
        });
        disclosure("Who used this screen", move || log.with(|l| l.first().map(|e| format!("Last {}", when(e)))), open, list)
    })
}
