//! Which computer the window works on, in the toolbar: its name, and a menu of all of them with this one's mobile access.

use crate::{common::*, mobile::{mobile_attention, mobile_status_text}, servers::small_dot};
use hayai::*;
use klein_app::{App, MobileDialog, SettingsSection};
use klein_kit::*;
use klein_look::{Type, icons, size, tokens, words};
use klein_model::{js, machine_status::{machine_label, machine_state}, shared::ipc::LOCAL_CONNECTION_ID, state::connection_status_text};
use klein_wire::*;

const SMALL_LINE: Type = Type::META;

fn amber() -> Color {
    tokens().amber
}
/// A full dot: this computer has too much to do.
fn load_dot(px: f32) -> El {
    col().size(px, px).radius(px / 2.0).bg(amber).shrink(0.0)
}

/// A computer to choose: its name over its state, and its load in a column that lines up down the list.
fn computer(app: App, c: ConnectionInfo, view: Option<MachineView>, checked: bool) -> Entry {
    let local = c.kind == ConnectionInfoKind::Local;
    let online = local || c.status == ConnectionStatus::Connected;
    let trouble = view.as_ref().filter(|_| online).map(|v| machine_state(v).to_owned()).filter(|s| matches!(s.as_str(), "Under load" | "Unavailable"));
    let label = if local { "This computer".to_owned() } else { c.label.clone() };
    let state = trouble.clone().unwrap_or_else(|| if local { c.label.clone() } else { connection_status_text(&c).to_string() });
    let health = view.as_ref().filter(|v| online && v.error.is_none()).and_then(|v| v.health.clone());
    let cpu = health.as_ref().and_then(|h| h.cpu_percent).map(|p| format!("{}% CPU", js::number(js::round(p)))).unwrap_or_default();
    let free = health.as_ref().map_or(0.0, |h| h.memory_available) / 1024f64.powi(3);
    let memory = if health.is_some() { format!("{} GB free", js::number(if free < 10.0 { js::round(free * 10.0) / 10.0 } else { js::round(free) })) } else { String::new() };
    let latency = view.as_ref().filter(|_| online && !local).and_then(|v| v.latency_ms).map(|ms| format!("{} ms", js::number(ms))).unwrap_or_default();
    let name = [label.clone(), state.clone(), latency.clone(), cpu.clone(), memory.clone()].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(", ");
    let id = c.id.clone();
    let has_load = health.is_some();
    MenuItem::new(label.clone(), move || app.switch_workspace(&id)).name(name).checked(checked).content(move || {
        let ink: Out = if trouble.is_some() { amber } else if c.status == ConnectionStatus::Blocked { || tokens().rose } else if online { muted } else { amber };
        let said = words(state.clone(), SMALL_LINE).color(ink).one_line().min_w(0.0).shrink(1.0);
        if !online {
            Tip::title(said, state.clone());
        }
        let line = row().align(Align::Center).gap(6.0);
        if trouble.is_some() {
            line.child(load_dot(5.0));
        } else if !local {
            line.child(small_dot(crate::servers::conn(&c, false)));
        }
        line.child(said);
        if !latency.is_empty() {
            line.child(words(latency.clone(), SMALL_LINE).color(muted).shrink(0.0));
        }
        let e = entry(icons::MONITOR, col().grow().min_w(0.0).children([words(label.clone(), Type::UI).color(foreground).one_line(), line]), checked);
        // The tick has its column in every row.
        let e = if checked { e } else { e.pad_each(0.0, 0.0, 24.0, 0.0) };
        if has_load {
            let set = Type::META.tabular();
            e.child(col().align(Align::End).shrink(0.0).children([words(cpu.clone(), set.line(20.0)).color(muted).offset((0.0, 0.5)), words(memory.clone(), set).color(muted)]));
        }
        e
    }).into()
}
/// An icon at the height of the first line, and what it stands for.
fn entry(icon: klein_look::icons::Icon, said: El, on: bool) -> El {
    row().align(Align::Start).gap(10.0).grow().min_w(0.0).children([col().pad_each(0.0, 2.0, 0.0, 0.0).child(klein_look::icon(icon, 16.0).color(move || if on { tokens().foreground } else { tokens().muted })), said])
}
/// What can be done about the computers: one quiet line, with a fact at its end.
fn command(icon: klein_look::icons::Icon, label: &'static str, aside: &'static str, act: impl Fn() + 'static) -> MenuItem {
    let item = MenuItem::new(label, act);
    let item = if aside.is_empty() { item } else { item.name(format!("{label}, {aside}")) };
    item.content(move || {
        let e = row().align(Align::Center).gap(10.0).grow().children([klein_look::icon(icon, 16.0).color(muted), words(label, Type::UI).color(secondary)]);
        if !aside.is_empty() {
            e.child(col().grow()).child(words(aside, Type::new(size::TEXT_META, 20.0)).color(muted).shrink(0.0));
        }
        e
    })
}

fn devices(n: f64) -> String {
    format!("{} {}", js::number(n), if n == 1.0 { "device" } else { "devices" })
}

/// For the toolbar. It follows the chat in front: its computer's load, and whether it is about to move.
pub fn workspace_switcher(app: App) -> El {
    let current = memo(move || app.connections.with(|all| {
        let scope = app.workspace_scope.get();
        all.iter().find(|c| c.id == scope).or(all.iter().find(|c| c.id == LOCAL_CONNECTION_ID)).cloned()
    }));
    let remote = memo(move || app.workspace_scope.with(|s| s != LOCAL_CONNECTION_ID) && current.with(|c| c.as_ref().is_some_and(|c| c.kind == ConnectionInfoKind::Remote)));
    let here = memo(move || app.active_tab.with(|t| t.as_ref().map(|t| (t.connection_id.clone(), t.chat_id.clone()))));
    let machine = memo(move || {
        let at = here.with(|h| h.as_ref().map(|h| h.0.clone())).unwrap_or_else(|| app.workspace_scope.get());
        app.machines.with(|m| m.machines.iter().find(|m| m.connection.id == at).or(m.machines.first()).cloned())
    });
    // The chat that moves, and why it stopped.
    let moving = memo(move || {
        let chat = here.with(|h| h.as_ref().and_then(|h| h.1.clone()))?;
        app.machines.with(|m| m.pending.iter().find(|p| p.chat_id == chat).map(|p| (chat.clone(), p.error.as_ref().is_some_and(|e| !e.is_empty()))))
    });
    let over = memo(move || machine.with(|m| m.as_ref().and_then(|m| m.health.as_ref()).is_some_and(|h| h.pressure == MachinePressure::Overloaded)));
    let label = memo(move || match moving.get() {
        Some((_, true)) => "Move stopped".to_owned(),
        Some(_) => "Moving soon".into(),
        None if remote.get() => current.with(|c| c.as_ref().map(|c| c.label.clone())).unwrap_or_default(),
        None => "Local".into(),
    });
    let offline = memo(move || remote.get() && current.with(|c| c.as_ref().is_some_and(|c| c.status != ConnectionStatus::Connected)));
    let state = memo(move || {
        let mut all = vec![];
        if offline.get() {
            all.extend(current.with(|c| c.as_ref().map(|c| connection_status_text(c).to_string())));
        }
        if over.get() {
            all.extend(machine.with(|m| m.as_ref().map(|m| format!("{} is under load", machine_label(m)))));
        }
        all.join(", ")
    });
    let mobile = memo(move || app.mobile_status.with(|m| (m.running || m.waiting.is_some()).then(|| m.clone())));
    let name = move || {
        let on = mobile.with(|m| m.as_ref().map(|m| {
            let how = if !m.running { "waiting".to_owned() } else if m.port_moved.is_some() { "needs attention".into() } else {
                m.phones.filter(|n| *n > 0.0).map_or("on".into(), |n| format!("on, {} connected", devices(n)))
            };
            format!(", mobile access {how}")
        })).unwrap_or_default();
        format!("Switch computer, {}{}{on}", label.get(), state.with(|s| if s.is_empty() { String::new() } else { format!(", {s}") }))
    };
    let tip = move || {
        let mut all = vec![format!("Switch computer · {}", label.get()), state.get()];
        all.extend(mobile.with(|m| m.as_ref().map(|m| format!("Mobile access · {}", mobile_status_text(m)))));
        all.retain(|s| !s.is_empty());
        all.join("\n")
    };

    let entries = move || {
        let (scope, all, machines) = (app.workspace_scope.peek(), app.connections.peek(), app.machines.peek());
        let view = |id: &str| machines.machines.iter().find(|m| m.connection.id == id).cloned();
        let local = all.iter().find(|c| c.id == LOCAL_CONNECTION_ID).cloned().unwrap_or_else(|| ConnectionInfo { id: LOCAL_CONNECTION_ID.into(), kind: ConnectionInfoKind::Local, status: ConnectionStatus::Connected, ..Default::default() });
        let mut items = vec![Entry::Heading("Computers".into()), computer(app, local, view(LOCAL_CONNECTION_ID), scope == LOCAL_CONNECTION_ID)];
        items.extend(all.iter().filter(|c| c.kind == ConnectionInfoKind::Remote).map(|c| computer(app, c.clone(), view(&c.id), scope == c.id)));
        items.push(Entry::Separator);
        if let Some((chat, stopped)) = moving.peek() {
            items.push(command(icons::MONITOR_SMARTPHONE, "Show move…", if stopped { "Stopped" } else { "Waiting" }, move || app.show_move_chat(&chat)).into());
        }
        items.push(command(icons::NETWORK, "Manage computers…", "", move || app.open_settings_at(SettingsSection::Machines)).into());
        if let Some(m) = mobile.peek() {
            let attention = mobile_attention(&m);
            let label = if remote.peek() { "Mobile access on this computer…" } else { "Mobile access…" };
            // The address is in the dialog this opens, and in the tooltip of the row.
            let hint = mobile_status_text(&m);
            let phones = m.phones.filter(|n| *n > 0.0);
            let said = if attention { hint.clone() } else { phones.map_or("On, no device connected".into(), |n| format!("{} connected", devices(n))) };
            items.push(Entry::Separator);
            items.push(MenuItem::new(label, move || app.mobile_open.set(Some(MobileDialog::Start))).name(format!("{label}, {said}")).content(move || {
                let dot = if attention { load_dot(5.0) } else { small_dot(if phones.is_some() { Conn::Connected } else { Conn::Closed { error: false } }) };
                let line = row().align(Align::Start).gap(6.0).children([col().pad_each(0.0, 6.0, 0.0, 0.0).shrink(0.0).child(dot), words(said.clone(), SMALL_LINE).color(if attention { amber } else { muted }).min_w(0.0).shrink(1.0)]);
                Tip::title(entry(icons::SMARTPHONE, col().grow().min_w(0.0).children([words(label, Type::UI).color(secondary), line]), false), hint.clone())
            }).into());
            items.push(command(icons::CIRCLE_STOP, "Stop mobile server", "", move || app.stop_mobile()).into());
        }
        items
    };

    let menu = signal(None::<Overlay>);
    let at = signal(None::<El>);
    // Asked of what is around the button, as that keeps its own ring by it.
    let around = row();
    let (by_key, under) = (around.focused_by_key(), around.hovered());
    let press = move || {
        if let Some(open) = menu.peek() {
            menu.set(None);
            return open.close();
        }
        let Some(e) = at.peek() else { return };
        let by_key = by_key.peek();
        // The press on the button itself is not outside: its click closes the menu.
        menu.set(Some(Menu::new(At::El(e), entries()).width(312.0).name("Computers").keyboard(by_key).keeps(move || under.peek()).on_close(move || menu.set(None)).open()));
    };
    let trouble = memo(move || !offline.get() && (over.get() || moving.with(|m| m.as_ref().is_some_and(|m| m.1))));
    let e = item_button(Kind::Trigger, false, press, |feel| {
        let ink = move || if feel.hover() || menu.with(Option::is_some) { tokens().foreground } else { tokens().secondary };
        // The dot says whether the computer can take work. Mobile access is in the name, the tooltip and the menu.
        let dotted = memo(move || trouble.get() || remote.get());
        let sign = col().size(14.0, 14.0).shrink(0.0).child(klein_look::icon(icons::MONITOR, 14.0).color(ink)).child_if(dotted, move || {
            col().pin(Some(8.0), Some(7.5), None, None).size(9.0, 9.0).center().radius(4.5).bg(|| tokens().background).child(col().swap(trouble, move |t| if t { load_dot(6.0) } else { conn_dot(move || current.with(|c| c.as_ref().map_or(Conn::Connecting, |c| crate::servers::conn(c, false)))) }))
        });
        vec![sign, words(label, Type::new(size::TEXT_META, 20.0)).color(ink).one_line().min_w(0.0), klein_look::icon(icons::CHEVRON_DOWN, 12.0).color(muted).shrink(0.0)]
    });
    at.set(Some(e));
    e.h(28.0).gap(6.0).pad(8.0, 0.0).label(name).expanded(move || menu.with(Option::is_some));
    Tip::title(e, tip);
    around.child(e)
}
