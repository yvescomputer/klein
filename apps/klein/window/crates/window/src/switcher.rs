//! Which computer's workspace is on screen, and this one's mobile access, in one menu.

use hayai::*;
use klein_app::{App, MobileDialog};
use klein_kit::{At, Conn, Entry, Kind, Menu, MenuItem, Tip, conn_dot, item_button};
use klein_list::Shutting;
use klein_look::icons::Icon;
use klein_look::{Type, icon, icons, size, tokens, words};
use klein_model::item_words::{mobile_attention, mobile_status_text};
use klein_model::machine_status::{machine_label, machine_state};
use klein_model::shared::ipc::LOCAL_CONNECTION_ID;
use klein_model::state::connection_status_text;
use klein_wire::{ConnectionInfo, ConnectionInfoKind, ConnectionStatus, MachinePressure, MachineView, MobileStatus};

const NAME: Type = Type::new(size::TEXT_UI, 20.0);
const STATE: Type = Type::new(size::TEXT_META, 18.0);
const WIDE: f32 = 312.0;

pub fn conn(connection: &ConnectionInfo) -> Conn {
    match connection.status {
        ConnectionStatus::Connected => Conn::Connected,
        ConnectionStatus::Connecting | ConnectionStatus::Reconnecting => Conn::Connecting,
        ConnectionStatus::Blocked => Conn::Blocked,
        _ => Conn::Closed { error: connection.error.is_some() },
    }
}

fn mobile_on(mobile: &MobileStatus) -> bool {
    mobile.running || mobile.waiting.is_some()
}
fn devices(mobile: &MobileStatus) -> Option<String> {
    let count = mobile.phones.filter(|count| *count > 0.0)?;
    Some(format!("{count} {} connected", if count == 1.0 { "device" } else { "devices" }))
}

/// What the button says.
#[derive(Clone, PartialEq)]
struct Now {
    label: String,
    /// Said after it: offline, under load.
    state: String,
    mobile: Option<(String, String)>,
    /// Why there is a dot on the picture, if there is.
    dot: Option<Option<Conn>>,
}

fn machine(app: App) -> Option<MachineView> {
    let at = app.active_tab.with(|tab| tab.as_ref().map(|tab| tab.connection_id.clone())).unwrap_or_else(|| app.workspace_scope.get());
    app.machines.with(|all| all.machines.iter().find(|machine| machine.connection.id == at).or(all.machines.first()).cloned())
}

fn now(app: App) -> Now {
    let scope = app.workspace_scope.get();
    let current = app.connections.with(|all| all.iter().find(|entry| entry.id == scope).cloned());
    let remote = current.filter(|entry| scope != LOCAL_CONNECTION_ID && entry.kind == ConnectionInfoKind::Remote);
    let chat = app.active_tab.with(|tab| tab.as_ref().and_then(|tab| tab.chat_id.clone()));
    let transfer = app.machines.with(|all| all.pending.iter().find(|entry| chat.as_ref() == Some(&entry.chat_id)).cloned());
    let stopped = transfer.as_ref().is_some_and(|transfer| transfer.error.is_some());
    let loaded = machine(app).filter(|machine| machine.health.as_ref().is_some_and(|health| health.pressure == MachinePressure::Overloaded));
    let offline = remote.as_ref().filter(|entry| entry.status != ConnectionStatus::Connected);
    let label = match (&transfer, &remote) {
        (Some(_), _) if stopped => "Move stopped".to_owned(),
        (Some(_), _) => "Moving soon".to_owned(),
        (None, Some(remote)) => remote.label.clone(),
        (None, None) => "Local".to_owned(),
    };
    let states = [offline.map(|entry| connection_status_text(entry).to_owned()), loaded.as_ref().map(|machine| format!("{} is under load", machine_label(machine)))];
    let mobile = app.mobile_status.get();
    let name = if !mobile.running {
        "waiting".to_owned()
    } else if mobile.port_moved.is_some() {
        "needs attention".to_owned()
    } else {
        devices(&mobile).map_or("on".to_owned(), |devices| format!("on, {devices}"))
    };
    Now {
        label,
        state: states.into_iter().flatten().collect::<Vec<_>>().join(", "),
        mobile: mobile_on(&mobile).then(|| (name, mobile_status_text(&mobile))),
        dot: if (loaded.is_some() || stopped) && offline.is_none() { Some(None) } else { remote.as_ref().map(|remote| Some(conn(remote))) },
    }
}

/// An amber dot: under load, or a move that stopped.
fn load_dot(across: f32) -> El {
    col().size(across, across).radius(across / 2.0).shrink(0.0).bg(|| tokens().amber)
}

/// There is more than one place to work at, or a phone to be let in.
pub fn has_choice(app: App) -> bool {
    app.connections.with(|all| all.iter().any(|entry| entry.kind == ConnectionInfoKind::Remote)) || app.mobile_status.with(mobile_on)
}

/// `narrow` is how wide it may be at most.
pub fn switcher(app: App, narrow: impl Fn() -> f32 + 'static, tight: impl Fn() -> bool + 'static) -> El {
    let now = memo(move || now(app));
    let open = signal(None::<Overlay>);
    let own = signal(None::<El>);
    let shutting = Shutting::default();
    let (closes, click) = (shutting.clone(), shutting.clone());
    let at = signal(false);
    let button = item_button(Kind::Trigger, false, move || {
        if click.take() {
            return;
        }
        let Some(button) = own.peek() else { return };
        // A press of a key has no pointer on the button.
        let keyboard = !at.peek();
        let menu = Menu::new(At::El(button), untrack(|| entries(app))).name("Computers").width(WIDE).keyboard(keyboard);
        let closes = closes.clone();
        open.set(Some(menu.on_close(move || {
            closes.closed();
            open.set(None);
        }).open()));
    }, move |feel| {
        let lit = move || feel.hover() || open.get().is_some();
        let ink = move || if lit() { tokens().foreground } else { tokens().secondary };
        let quiet = move || if lit() { tokens().foreground } else { tokens().muted };
        let dot = memo(move || now.get().dot);
        // The dot says whether the computer can take work. Mobile access is in the name, the tooltip and the menu.
        let picture = col().size(14.0, 14.0).shrink(0.0).semantics(|s| s.hidden = true).child(icon(icons::MONITOR, 14.0).color(quiet)).child_if(memo(move || dot.get().is_some()), move || {
            // It has a little room around it, as if cut out of the picture.
            let round = col().size(9.0, 9.0).radius(4.5).center().bg(move || if lit() { tokens().hover.over(tokens().background) } else { tokens().background });
            round.pin(Some(8.0), Some(7.5), None, None).swap(dot, |dot: Option<Option<Conn>>| match dot {
                Some(Some(status)) => conn_dot(status),
                _ => load_dot(6.0),
            })
        });
        vec![
            picture,
            words(move || now.get().label, Type::new(size::TEXT_META, 20.0)).color(ink).one_line().min_w(0.0).shrink(1.0),
            icon(icons::CHEVRON_DOWN, 12.0).color(quiet).shrink(0.0),
        ]
    });
    shutting.watch(button);
    button.on_hover(move |on| at.set(on));
    own.set(Some(button));
    effect(move || _ = button.max_w(narrow()));
    effect(move || {
        let tight = tight();
        button.gap(if tight { 4.0 } else { 6.0 }).pad(if tight { 4.0 } else { 8.0 }, 0.0);
    });
    let (over, shown) = (button.hovered(), memo(move || open.get().is_some()));
    button.min_w(54.0).shrink(1.0).h(28.0).min_h(28.0).radius(size::RADIUS_SM).expanded(shown)
        .bg(move || if over.get() || shown.get() { tokens().hover } else { Color::CLEAR })
        .label(move || {
            let now = now.get();
            let mut name = format!("Switch computer, {}", now.label);
            if !now.state.is_empty() {
                name.push_str(&format!(", {}", now.state));
            }
            if let Some((mobile, _)) = now.mobile {
                name.push_str(&format!(", mobile access {mobile}"));
            }
            name
        })
        .title(move || {
            let now = now.get();
            let lines = [format!("Switch computer · {}", now.label), now.state, now.mobile.map(|(_, hint)| format!("Mobile access · {hint}")).unwrap_or_default()];
            lines.into_iter().filter(|line| !line.is_empty()).collect::<Vec<_>>().join("\n")
        })
}

fn picture(what: Icon, lit: bool) -> El {
    icon(what, 16.0).color(move || if lit { tokens().foreground } else { tokens().muted }).shrink(0.0)
}

/// A computer to choose: its name over its state, and its load in a column that lines up down the list.
fn computer(connection: &ConnectionInfo, view: Option<&MachineView>, checked: bool, act: impl Fn() + 'static) -> Entry {
    let local = connection.kind == ConnectionInfoKind::Local;
    let online = local || connection.status == ConnectionStatus::Connected;
    let trouble = view.filter(|_| online).map(machine_state).filter(|state| matches!(*state, "Under load" | "Unavailable")).map(str::to_owned);
    let label = if local { "This computer".to_owned() } else { connection.label.clone() };
    let state = trouble.clone().unwrap_or_else(|| if local { connection.label.clone() } else { connection_status_text(connection).to_owned() });
    let health = view.filter(|view| online && view.error.is_none()).and_then(|view| view.health.clone());
    let cpu = health.as_ref().and_then(|health| health.cpu_percent).map(|cpu| format!("{}% CPU", cpu.round())).unwrap_or_default();
    let memory = health.as_ref().map(|health| {
        let free = health.memory_available / 1024_f64.powi(3);
        format!("{} GB free", if free < 10.0 { (free * 10.0).round() / 10.0 } else { free.round() })
    }).unwrap_or_default();
    let latency = view.filter(|_| online && !local).and_then(|view| view.latency_ms).map(|ms| format!("{ms} ms")).unwrap_or_default();
    let name = [&label, &state, &latency, &cpu, &memory].into_iter().filter(|part| !part.is_empty()).cloned().collect::<Vec<_>>().join(", ");
    let tone = if trouble.is_some() { 1 } else if connection.status == ConnectionStatus::Blocked { 2 } else if online { 0 } else { 1 };
    let (dot, loaded, title, loads) = (conn(connection), trouble.is_some(), label.clone(), health.is_some());
    let content = move || {
        let ink = move || [tokens().muted, tokens().amber, tokens().rose][tone];
        let second = row().gap(6.0).align(Align::Center);
        if loaded {
            second.child(load_dot(5.0));
        } else if !local {
            second.child(conn_dot(dot).size(5.0, 5.0));
        }
        second.child(words(state.clone(), STATE).color(ink).one_line().min_w(0.0).shrink(1.0));
        if !latency.is_empty() {
            second.child(words(latency.clone(), STATE).color(|| tokens().muted).shrink(0.0));
        }
        let line = row().grow().min_w(0.0).gap(10.0).align(Align::Center).children([
            col().align(Align::Start).pad_each(0.0, 2.0, 0.0, 0.0).child(picture(icons::MONITOR, checked)).shrink(0.0),
            col().grow().min_w(0.0).shrink(1.0).children([words(title.clone(), NAME).color(|| tokens().foreground).one_line(), second]),
        ]);
        line.children(loads.then(|| {
            col().shrink(0.0).align(Align::End).children([
                words(cpu.clone(), Type::new(size::TEXT_META, 20.0).tabular()).color(|| tokens().muted).offset((0.0, 0.5)),
                words(memory.clone(), STATE.tabular()).color(|| tokens().muted),
            ])
        }))
    };
    MenuItem::new(label, act).checked(checked).name(name).content(content).into()
}

/// What can be done about the computers: one quiet line, with a fact at its end.
fn command(what: Icon, label: &'static str, aside: &'static str, act: impl Fn() + 'static) -> Entry {
    let item = MenuItem::new(label, act).content(move || {
        let line = row().grow().gap(10.0).align(Align::Center).children([picture(what, false), words(label, NAME).color(|| tokens().secondary).grow()]);
        line.children((!aside.is_empty()).then(|| words(aside, Type::new(size::TEXT_META, 20.0)).color(|| tokens().muted)))
    });
    if aside.is_empty() { item } else { item.name(format!("{label}, {aside}")) }.into()
}

fn entries(app: App) -> Vec<Entry> {
    let scope = app.workspace_scope.get();
    let connections = app.connections.get();
    let machines = app.machines.get();
    let view = |id: &str| machines.machines.iter().find(|entry| entry.connection.id == id);
    let chat = app.active_tab.with(|tab| tab.as_ref().and_then(|tab| tab.chat_id.clone()));
    let mut all = vec![Entry::Heading("Computers".into())];
    for connection in connections.iter().filter(|entry| entry.id == LOCAL_CONNECTION_ID).chain(connections.iter().filter(|entry| entry.kind == ConnectionInfoKind::Remote)) {
        let id = connection.id.clone();
        all.push(computer(connection, view(&connection.id), scope == connection.id, move || app.switch_workspace(&id)));
    }
    all.push(Entry::Separator);
    if let Some(transfer) = machines.pending.iter().find(|entry| chat.as_ref() == Some(&entry.chat_id)) {
        let id = transfer.chat_id.clone();
        all.push(command(icons::MONITOR_SMARTPHONE, "Show move…", if transfer.error.is_some() { "Stopped" } else { "Waiting" }, move || app.show_move_chat(&id)));
    }
    all.push(command(icons::NETWORK, "Manage computers…", "", move || app.show_machines(None, None)));
    let mobile = app.mobile_status.get();
    if mobile_on(&mobile) {
        let label = if scope == LOCAL_CONNECTION_ID { "Mobile access…" } else { "Mobile access on this computer…" };
        let (attention, hint) = (mobile_attention(&mobile), mobile_status_text(&mobile));
        let state = if attention { hint.clone() } else { devices(&mobile).unwrap_or_else(|| "On, no device connected".into()) };
        let here = mobile.phones.is_some_and(|count| count > 0.0);
        let name = format!("{label}, {state}");
        all.push(Entry::Separator);
        all.push(MenuItem::new(label, move || app.mobile_open.set(Some(MobileDialog::Start))).name(name).content(move || {
            // The address is in the dialog this opens, and in the row's tooltip.
            let dot = if attention { load_dot(5.0) } else { conn_dot(if here { Conn::Connected } else { Conn::Closed { error: false } }).size(5.0, 5.0) };
            row().grow().min_w(0.0).gap(10.0).children([
                col().pad_each(0.0, 2.0, 0.0, 0.0).child(picture(icons::SMARTPHONE, false)).shrink(0.0),
                col().grow().min_w(0.0).shrink(1.0).children([
                    words(label, NAME).color(|| tokens().secondary),
                    row().gap(6.0).children([
                        col().pad_each(0.0, 6.0, 0.0, 0.0).child(dot).shrink(0.0),
                        words(state.clone(), STATE).color(move || if attention { tokens().amber } else { tokens().muted }).min_w(0.0).shrink(1.0),
                    ]),
                ]).title(hint.clone()),
            ])
        }).into());
        all.push(command(icons::CIRCLE_STOP, "Stop mobile server", "", move || app.stop_mobile()));
    }
    all
}
