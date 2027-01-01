//! Settings → Machines: this computer and what paired devices may do here, then the computers paired with it.

use crate::{access::{Access, Place, paired_rows, recent_sessions}, common::*, servers::{Opens, remote_access_hint, server_line, servers}, terminal::{self, ScreenPlace, TerminalPlace}};
use hayai::*;
use klein_app::{App, MobileDialog, SettingsTarget};
use klein_kit::*;
use klein_look::{Type, icons, words};
use klein_model::machine_status::{machine_label, machine_line};
use klein_wire::*;
use std::{collections::HashMap, rc::Rc};

#[derive(Clone, PartialEq, Eq, Hash)]
enum Open {
    Terminal(String),
    Screen(String),
}

/// What Settings and the page tell each other.
#[derive(Clone, Copy)]
pub struct MachinesPlace {
    /// A search found the fields for adding a computer, so they are shown.
    pub reveal: Signal<bool>,
    /// The terminal or the screen wants the whole dialog: no title and no list of pages, 1440 wide and as tall as the window
    /// but for a margin.
    pub expanded: Signal<bool>,
    /// A terminal or a screen is open, which is as tall as the page.
    pub filled: Signal<bool>,
}
impl MachinesPlace {
    pub fn new() -> MachinesPlace {
        MachinesPlace { reveal: signal(false), expanded: signal(false), filled: signal(false) }
    }
}
impl Default for MachinesPlace {
    fn default() -> Self {
        Self::new()
    }
}

pub fn machines(app: App, place: MachinesPlace) -> El {
    let (id, handoff) = match app.settings_target.peek() {
        SettingsTarget::Machine { id, handoff, .. } => (id, handoff),
        _ => (None, None),
    };
    let at = handoff.clone().and(id);
    let open = signal(at.clone().map(Open::Screen));
    let notes = signal(HashMap::<String, String>::new());
    let error = signal(String::new());
    app.machines_refresh().then(move |r| if let Err(e) = r { error.set(e) });
    effect(move || place.filled.set(open.with(Option::is_some)));
    on_cleanup(move || place.filled.set(false));

    let label_of = move |id: &str| app.machines.with(|m| m.machines.iter().find(|m| m.connection.id == id).map(|m| machine_label(m).to_owned()));
    let note = move |id: &str, s: String| notes.update(|n| _ = n.insert(id.to_owned(), s));
    let in_terminal = move |id: &str| {
        let label = untrack(|| label_of(id)).unwrap_or_else(|| "That computer".into());
        note(id, String::new());
        let chats_only = id != "local" && untrack(|| app.machines.with(|m| m.machines.iter().any(|m| m.connection.id == id && m.health.as_ref().is_some_and(|h| !h.compute))));
        if chats_only {
            note(id, format!("{label} allows chats only. Allow more there, in Klein: Settings → Machines."));
        } else {
            open.set(Some(Open::Terminal(id.to_owned())));
        }
    };
    let on_screen = move |id: &str| {
        let label = untrack(|| label_of(id)).unwrap_or_else(|| "That computer".into());
        note(id, String::new());
        let id = id.to_owned();
        app.remote_computers().then(move |r| match r {
            Ok(all) => {
                let it = all.into_iter().find(|c| c.id == id);
                if it.as_ref().is_some_and(|c| c.available) {
                    open.set(Some(Open::Screen(id)));
                } else {
                    note(&id, it.and_then(|c| c.message).unwrap_or_else(|| format!("{label} doesn’t offer its screen. Allow it there, in Klein: Settings → Machines.")));
                }
            }
            Err(e) => note(&id, e),
        });
    };
    let opens = Opens { screen: Rc::new(on_screen), terminal: Rc::new(in_terminal), notes };
    let access = Access::new(app);
    col().role(Role::Group).label("Machines").grow().swap(open, move |now| {
        let Some(now) = now else { return list(app, place, access, opens.clone(), error) };
        let (id, is_screen) = match now {
            Open::Terminal(id) => (id, false),
            Open::Screen(id) => (id, true),
        };
        let of = id.clone();
        let label = memo(move || label_of(&of).or_else(|| app.connections.with(|c| c.iter().find(|c| c.id == of).map(|c| c.label.clone()))).unwrap_or_else(|| "Computer".into()));
        // The list is as it was, whether what was here closed or went with its page.
        on_cleanup(move || place.expanded.set(false));
        if !is_screen {
            let place = TerminalPlace { computer: id, label, expanded: place.expanded, close: Rc::new(move || open.set(None)) };
            return terminal::terminal(app, place).unwrap_or_else(|| big_failure("This window has no terminal."));
        }
        let handed = handoff.clone().filter(|_| at.as_ref() == Some(&id));
        let back = handoff.is_some();
        let close: Rc<dyn Fn()> = Rc::new(move || {
            open.set(None);
            // The step is over: back to the chat that asked.
            if back {
                app.close_settings();
            }
        });
        terminal::screen(app, ScreenPlace { computer: id, label, handoff: handed, expanded: place.expanded, close }).unwrap_or_else(|| big_failure("This window can’t show screens."))
    })
}

fn list(app: App, place: MachinesPlace, access: Access, opens: Opens, error: Signal<String>) -> El {
    let here = memo(move || app.machines.with(|m| m.machines.iter().find(|m| m.connection.kind == ConnectionInfoKind::Local).map_or("Checking…".to_owned(), machine_line)));
    let shell = opens.terminal.clone();
    let this = findable(row().align(Align::Center).gap(10.0).pad(0.0, 12.0)).children([
        klein_look::icon(icons::LAPTOP, 16.0).color(muted).shrink(0.0),
        col().gap(2.0).grow().min_w(0.0).children([words("This computer", Type::UI).color(foreground), server_line(here, String::new)]),
        Button::new("Open terminal").size(Size::Sm).icon(icons::SQUARE_TERMINAL, 14.0).on_click(move || shell("local")).el(),
    ]);
    let on = memo(move || app.mobile_status.with(|m| m.running || m.waiting.is_some()));
    let pair_name = memo(move || if on.get() { "Manage access…".to_string() } else { "Pair a device…".into() });
    let pair = Button::new(pair_name).on_click(move || app.mobile_open.set(Some(MobileDialog::Start))).el();
    let remote = SettingsRow::new("Remote Access").hint(move || app.mobile_status.with(remote_access_hint)).el(pair);
    // It says what it does, whatever its row is called.
    pair.semantics(|s| s.labelled_by = None).label(pair_name);
    let wrong = memo(move || {
        let e = error.get();
        if e.is_empty() { app.machines.with(|m| m.warning.clone()).unwrap_or_default() } else { e }
    });
    let about = col().children([this, remote, paired_rows(access, Place::Page), recent_sessions(access)]).child_if(memo(move || wrong.with(|w| !w.is_empty())), move || big_failure(wrong));
    let all = col().children([about, servers(app, place.reveal, opens)]);
    let narrow = narrower(620.0);
    effect(move || _ = all.gap(if narrow.get() { 12.0 } else { 16.0 }));
    all
}
