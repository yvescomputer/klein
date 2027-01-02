//! The Computer pane (computer-pane.tsx): a chat's agent desktop, live, what state it is in and the controls, and under it
//! what the agent did in plain words.
//!
//! On macOS there is no agent desktop: the agent works in the user's own apps, and the view shows the window it works in.
//! Take over and Pop out are not there.

mod access;
mod paired;
mod view;

use std::cell::Cell;
use std::rc::Rc;
use std::sync::Arc;

use hayai::*;
use klein_app::{App, Ask};
use klein_kit::{At, Bar, Button, Entry, IconButton, Menu, MenuItem, Select, Size, Variant, scroller};
use klein_look::{Type, icon, icons, size, tokens, words};
use klein_model::time::{clock_with_seconds, local};
use klein_wire::{ChatComputerState, ChatComputerStateControl, ChatComputerStatePairedTarget, ComputerAction, ComputerEvent, SuspendedApp};
use serde_json::json;

use crate::documents::PANEL_X;

pub use access::paired_computer_access;

/// How many of the agent's steps are kept.
const STEPS: usize = 200;

const META: Type = Type::new(size::TEXT_META, 20.0).body();

/// What the pane goes by. Each part is heard of only when it is another.
#[derive(Clone, Copy)]
struct Now {
    app: App,
    state: Signal<Option<ChatComputerState>>,
    error: Signal<Option<String>>,
}

impl Now {
    fn of<T: PartialEq + Clone + 'static>(self, part: impl Fn(&ChatComputerState) -> T + 'static) -> Signal<Option<T>> {
        memo(move || self.state.with(|state| state.as_ref().map(&part)))
    }
    fn is(self, part: impl Fn(&ChatComputerState) -> bool + 'static) -> Signal<bool> {
        memo(move || self.state.with(|state| state.as_ref().is_some_and(&part)))
    }
    /// Does something, and says below the controls why it didn't work.
    fn act<T: 'static>(self, work: Ask<T>) {
        self.error.set(None);
        work.then(move |answer| if let Err(why) = answer { self.error.set(Some(why)) });
    }
}

/// The chat's agent works in the user's own Mac apps (no agent desktop).
fn on_mac(app: App, state: Option<&ChatComputerState>) -> bool {
    let of = state.and_then(|state| state.desktop.as_ref());
    of.is_some_and(|desktop| desktop.id == "mac") || app.platform.with(|platform| platform == "darwin")
}

/// What the agent is doing, in a word or two.
fn status(state: Option<&ChatComputerState>) -> (&'static str, Color) {
    let t = tokens();
    let Some(state) = state else { return ("Not started", t.muted) };
    if state.stopped {
        ("Stopped", t.rose)
    } else if state.control == ChatComputerStateControl::User {
        ("You have control", t.computer_accent_text)
    } else if state.waiting {
        ("Waiting for you", t.amber)
    } else if state.paused {
        ("Paused", t.muted)
    } else if state.busy {
        ("Working", t.green)
    } else {
        let there = state.desktop.is_some() || state.paired_targets.as_ref().is_some_and(|all| !all.is_empty());
        (if there { "Idle" } else { "Starting" }, t.muted)
    }
}

pub fn computer(app: App) -> El {
    let chat = memo(move || app.active_computer().map(|state| state.chat_id));
    col().swap(chat, move |chat: Option<String>| chat.map_or_else(col, |chat| pane(app, chat).grow()))
}

fn pane(app: App, chat: String) -> El {
    let chat: Rc<str> = chat.into();
    let now = Now { app, state: memo(move || app.active_computer()), error: signal(None) };
    let mac = memo(move || now.state.with(|state| on_mac(app, state.as_ref())));
    let desktop = now.is(|state| state.desktop.is_some());
    let control = now.is(|state| state.control == ChatComputerStateControl::User && state.desktop.is_some());
    let popped = memo(move || now.of(|state| state.desktop.as_ref().and_then(|desktop| desktop.popped_out)).get().flatten());

    let chosen = signal(None::<String>);
    let paired = memo(move || now.of(|state| state.paired_targets.clone().unwrap_or_default()).get().unwrap_or_default());
    let remote = memo(move || {
        let found = paired.with(|all| all.iter().find(|target| Some(&target.id) == chosen.get().as_ref()).cloned());
        let first = || if desktop.get() { None } else { paired.with(|all| all.first().cloned()) };
        if control.get() { None } else { found.or_else(first) }
    });

    let way = view::Way { chat: chat.clone(), now, mac, control, popped };
    let hand_back = signal(None::<El>);
    let frame = view::frames(app, &chat);
    let stage = {
        let remote_id = memo(move || remote.with(|target| target.as_ref().map(|target| target.id.clone())));
        let there = memo(move || desktop.get() || frame.with(Option::is_some));
        let chat = chat.clone();
        col().shrink(0.0).pad(PANEL_X, 0.0).swap(memo(move || (remote_id.get(), there.get())), move |(id, there)| match id {
            Some(_) => paired::preview(app, chat.clone(), remote),
            None if there => view::live(&way, frame, hand_back),
            None => nothing(mac),
        })
    };

    let error = now.error;
    let failed = memo(move || error.with(Option::is_some));
    let suspended = memo(move || app.computer.with(|state| state.suspended.clone().unwrap_or_default()));
    col().children([
        head(now, mac, control, desktop, paired, remote, chosen),
        stage,
        controls(now, &chat, mac, control, desktop, popped, paired, remote, hand_back),
    ]).child_if(failed, move || says_error(error)).child(
        col().shrink(0.0).each(suspended, |app| (app.pid as i64, app.reason.clone()), move |app| stopped_app(now, app)),
    ).child(log(app, &chat))
}

/// `.review-error`.
pub(crate) fn says_error(error: Signal<Option<String>>) -> El {
    let line = words(move || error.get().unwrap_or_default(), Type::META).color(|| tokens().rose).selectable();
    row().shrink(0.0).pad_each(PANEL_X, 8.0, 14.0, 8.0).role(Role::Alert).live(Say::Now).child(line)
}

// ---- the head ----

#[expect(clippy::too_many_arguments, reason = "they are all signals of the one pane")]
fn head(now: Now, mac: Signal<bool>, control: Signal<bool>, desktop: Signal<bool>, paired: Signal<Vec<ChatComputerStatePairedTarget>>, remote: Signal<Option<ChatComputerStatePairedTarget>>, chosen: Signal<Option<String>>) -> El {
    let chip = |text: String| words(text, META).color(|| tokens().muted).one_line().shrink(0.0).max_w(120.0);
    let any = memo(move || paired.with(|all| !all.is_empty()));
    let options = move || {
        let here = desktop.get().then(|| (None, "This computer".to_owned()));
        here.into_iter().chain(paired.get().into_iter().map(|target| (Some(target.id), target.label))).collect::<Vec<_>>()
    };
    let apps = memo(move || {
        let mut names = Vec::new();
        let open = now.of(|state| state.desktop.iter().flat_map(|desktop| &desktop.windows).filter_map(|window| window.app.clone()).collect::<Vec<_>>()).get();
        for name in open.unwrap_or_default().into_iter().filter(|name| !name.is_empty()) {
            if !names.contains(&name) {
                names.push(name);
            }
        }
        names
    });
    let tool = memo(move || remote.with(|target| target.as_ref().map(|target| target.tool.replace('_', " "))));
    let chips = move || row().grow().min_w(0.0).gap(10.0).clip().dynamic(move || apps.get().into_iter().map(chip).collect());
    let body = move |any: bool| if any {
        let value = move || remote.with(|target| target.as_ref().map(|target| target.id.clone()));
        let pick = Select::new(options, value, move |id| chosen.set(id)).label("Computer to watch").disabled(control).el().grow().min_w(0.0);
        let after = move || match tool.get() {
            Some(tool) => vec![chip(tool)],
            None if apps.with(Vec::is_empty) => Vec::new(),
            None => vec![chips().max_w(240.0)],
        };
        row().align(Align::Center).grow().gap(10.0).children([pick, row().dynamic(after)])
    } else {
        let name = move || if mac.get() { "Your apps".to_owned() } else { "Agent desktop".to_owned() };
        row().align(Align::Center).grow().gap(10.0).children([words(name, Type::UI.weight(size::MEDIUM)).color(|| tokens().foreground).one_line().shrink(0.0), chips()])
    };
    let state = now.state;
    let pill = words(move || state.with(|state| status(state.as_ref()).0.to_owned()), META).color(move || state.with(|state| status(state.as_ref()).1)).one_line();
    let pill = row().shrink(0.0).role(Role::Status).live(Say::Polite).child(pill);
    row().align(Align::Center).gap(10.0).shrink(0.0).min_h(36.0).pad_each(PANEL_X, 4.0, PANEL_X, 8.0).children([
        icon(icons::MONITOR, 14.0).color(|| tokens().muted).shrink(0.0),
        row().grow().min_w(0.0).swap(any, body),
        pill,
    ])
}

/// `.computer-empty`: what stands where a picture will be.
fn empty(title: impl Fn() -> String + 'static, more: impl Fn() -> Option<String> + 'static) -> El {
    let small = move || more().into_iter().map(|line| words(line, Type::META).color(|| tokens().muted).max_w(380.0)).collect();
    col().align(Align::Start).gap(4.0).pad_each(0.0, 4.0, 0.0, 8.0).children([
        icon(icons::MONITOR, 20.0).color(|| tokens().muted),
        words(title, Type::UI).color(|| tokens().muted),
        col().dynamic(small),
    ])
}

fn nothing(mac: Signal<bool>) -> El {
    let title = move || if mac.get() { "No app activity yet." } else { "No agent desktop yet." }.to_owned();
    let more = move || Some(if mac.get() {
        "The agent asks before using an app and waits while you work. Its blue cursor appears here."
    } else {
        "A private desktop opens when the agent starts an app."
    }.to_owned());
    empty(title, more)
}

// ---- the controls ----

fn small(name: &'static str, glyph: Option<icons::Icon>) -> Button {
    let button = Button::new(name).size(Size::Sm);
    match glyph {
        Some(glyph) => button.icon(glyph, 12.0),
        None => button,
    }
}

#[expect(clippy::too_many_arguments, reason = "they are all signals of the one pane")]
fn controls(now: Now, chat: &Rc<str>, mac: Signal<bool>, control: Signal<bool>, desktop: Signal<bool>, popped: Signal<Option<f64>>, paired: Signal<Vec<ChatComputerStatePairedTarget>>, remote: Signal<Option<ChatComputerStatePairedTarget>>, hand_back: Signal<Option<El>>) -> El {
    let app = now.app;
    let workspace = memo(move || app.settings.with(|settings| settings.computer.watch_workspace));
    let halted = now.is(|state| state.stopped || state.paused);
    let gone = memo(move || now.state.with(Option::is_none));
    let over = memo(move || now.state.with(|state| state.as_ref().is_none_or(|state| state.stopped)));
    let away = memo(move || remote.with(Option::is_some));
    let any = memo(move || paired.with(|all| !all.is_empty()));
    let bare = memo(move || mac.get() || away.get());

    let own = chat.clone();
    let go = move |halted: bool| {
        let chat = own.clone();
        if halted {
            small("Resume", Some(icons::PLAY)).tip("Let the agent go on").on_click(move || resume(now, &chat)).el()
        } else {
            let pause = move || now.act(app.pause_computer(&chat));
            small("Pause", Some(icons::PAUSE)).tip("The agent finishes this step and waits").disabled(gone).on_click(pause).el()
        }
    };
    let own = chat.clone();
    let stop = small("Stop", Some(icons::CIRCLE_STOP)).disabled(over).on_click(move || now.act(app.stop_computer(Some(&own), None))).tip(move || {
        if any.get() { "Stop this chat on all computers and end paired access" } else { "End the agent's computer use in this chat now (its desktop stays)" }.to_owned()
    });
    let own = chat.clone();
    let end = move || {
        let chat = own.clone();
        let tip = move || remote.with(|target| target.as_ref().map(|target| format!("End access to {} and close its private desktop", target.label))).unwrap_or_default();
        small("End access", None).tip(tip).on_click(move || if let Some(target) = remote.peek() { now.act(app.end_paired_computer(&chat, &target.id)) }).el()
    };
    let own = chat.clone();
    let take = move |control: bool| {
        let chat = own.clone();
        if control {
            let give = move || now.act(app.hand_back_computer(&chat));
            let button = small("Hand back", Some(icons::HAND)).variant(Variant::Primary).tip("Let the agent use its desktop again").on_click(give).el();
            untrack(|| hand_back.set(Some(button)));
            button
        } else {
            let take = move || now.act(app.take_over_desktop(&chat));
            small("Take over", Some(icons::HAND)).tip("Use the agent desktop yourself, here in Klein; the agent waits").disabled(move || !desktop.get()).on_click(take).el()
        }
    };

    let opened = signal(None::<Overlay>);
    on_cleanup(move || if let Some(menu) = opened.peek() { menu.close() });
    let own = chat.clone();
    let pick: Rc<dyn Fn(Rect)> = Rc::new(move |from: Rect| {
        let mut entries: Vec<Entry> = vec![MenuItem::new("Show it on your workspace\u{2026}", || ()).disabled(true).into()];
        entries.extend((1..=10).map(|number| {
            let chat = own.clone();
            Entry::from(MenuItem::new(format!("Workspace {number}"), move || {
                app.set_setting("computer", json!({ "watchWorkspace": number }));
                now.act(app.pop_out_computer(&chat, Some(f64::from(number)), None));
            }))
        }));
        opened.set(Some(Menu::new(At::Point(from.x, from.y + from.h + 4.0), entries).keyboard(true).on_close(move || opened.set(None)).open()));
    });
    let (own, choose) = (chat.clone(), pick.clone());
    let out = move |is_out: bool| {
        let (chat, choose, me) = (own.clone(), choose.clone(), Rc::new(Cell::new(None::<El>)));
        let from = me.clone();
        let press = move || {
            if is_out {
                now.act(app.send_back_computer(&chat));
            } else if workspace.peek().is_some() {
                now.act(app.pop_out_computer(&chat, None, None));
            } else if let Some(el) = from.get() {
                choose(el.bounds());
            }
        };
        let tip = move || match workspace.get() {
            _ if is_out => "Hide the agent desktop again and let the agent use it".to_owned(),
            Some(number) => format!("Show the agent desktop on your workspace {number}; the agent waits meanwhile"),
            None => "Show the agent desktop on one of your workspaces; the agent waits meanwhile".to_owned(),
        };
        let (name, glyph) = if is_out { ("Send back", icons::PICTURE_IN_PICTURE2) } else { ("Pop out", icons::MONITOR_UP) };
        let button = small(name, Some(glyph)).tip(tip).disabled(move || !desktop.get()).on_click(press).el();
        me.set(Some(button));
        button
    };
    let is_out = memo(move || popped.get().is_some());

    let (own, me) = (chat.clone(), Rc::new(Cell::new(None::<El>)));
    let from = me.clone();
    let more = move || {
        if let Some(menu) = opened.peek() {
            return menu.close();
        }
        let Some(at) = from.get().map(El::bounds) else { return };
        let mut entries: Vec<Entry> = Vec::new();
        // The one it goes to is remembered, so changing it is here.
        if workspace.peek().is_some() && !bare.peek() && !is_out.peek() {
            let pick = pick.clone();
            entries.push(MenuItem::new("Pop out to another workspace\u{2026}", move || pick(at)).disabled(!desktop.peek()).into());
        }
        if !mac.peek() {
            let chat = own.clone();
            entries.push(MenuItem::new("Stop and close the desktop", move || now.act(app.stop_computer(Some(&chat), Some(true)))).danger().disabled(!desktop.peek()).into());
        }
        entries.push(MenuItem::new("Open the audit log", move || now.act(app.open_computer_audit())).into());
        let menu = Menu::new(At::Point(at.x + at.w - 220.0, at.y + at.h + 4.0), entries).keyboard(true);
        opened.set(Some(menu.on_close(move || opened.set(None)).open()));
    };
    let dots = IconButton::painted("More computer actions", |ink| icon(icons::ELLIPSIS, 14.0).color(ink)).tip("More").expanded(move || opened.with(Option::is_some)).on_click(more).el();
    me.set(Some(dots));

    // As in a browser, the buttons go on under each other where they don't fit, the last one at the far end.
    let mine = move || row().align(Align::Center).gap(6.0).wrap().children([row().swap(control, take.clone()), row().swap(is_out, out.clone())]);
    row().align(Align::Center).gap(6.0).shrink(0.0).pad(PANEL_X, 12.0).role(Role::Group).label("Computer controls").children([
        row().align(Align::Center).gap(6.0).wrap().grow().min_w(0.0)
            .child(row().swap(halted, go)).child(stop.el())
            .child_if(away, end).child_if(move || !bare.get(), mine),
        dots,
    ])
}

/// Resume for one chat. During Stop All that is lifted first (the chat was stopped with every other); the chat's own Stop
/// or Pause, if it has one as well, goes too.
fn resume(now: Now, chat: &Rc<str>) {
    let app = now.app;
    if !untrack(|| app.computer.with(|state| state.paused)) {
        return now.act(app.resume_computer(Some(chat)));
    }
    let chat = chat.clone();
    now.error.set(None);
    app.resume_computer(None).then(move |lifted| match lifted {
        Ok(()) => now.act(app.resume_computer(Some(&chat))),
        Err(why) => now.error.set(Some(why)),
    });
}

/// macOS: an app Klein stopped acting on because an action took the user's focus.
fn stopped_app(now: Now, app: Signal<SuspendedApp>) -> El {
    let text = move || app.with(|app| {
        let name = app.name.clone().or_else(|| app.app_id.clone()).unwrap_or_else(|| format!("process {}", app.pid));
        format!("Klein stopped acting on {name}: {}.", app.reason)
    });
    let again = move || now.act(now.app.resume_computer_app(Some(app.peek().pid)));
    row().align(Align::Center).gap(8.0).shrink(0.0).pad(PANEL_X, 8.0).role(Role::Alert).live(Say::Now).children([
        icon(icons::SHIELD_ALERT, 12.0).color(|| tokens().amber).shrink(0.0),
        words(text, META).color(|| tokens().amber).grow().min_w(0.0),
        small("Resume it", Some(icons::PLAY)).tip("Let agents act in this app again").on_click(again).el(),
    ])
}

// ---- what the agent did ----

#[derive(Clone, PartialEq)]
struct Step {
    number: u64,
    action: Arc<ComputerAction>,
}

fn log(app: App, chat: &Rc<str>) -> El {
    let (steps, count) = (signal(Vec::<Step>::new()), Rc::new(Cell::new(0)));
    let number = move |action: ComputerAction| {
        count.set(count.get() + 1);
        Step { number: count.get(), action: Arc::new(action) }
    };
    let early = number.clone();
    // What was there when the pane opened, then every new action.
    app.computer_log(chat).then(move |before| {
        let Ok(before) = before else { return };
        steps.update(|all| {
            let known = |step: &Step| before.iter().any(|old| old.at == step.action.at && old.tool == step.action.tool);
            let since: Vec<Step> = all.iter().filter(|step| !known(step)).cloned().collect();
            *all = before.iter().cloned().map(&early).chain(since).collect();
        });
    });
    let own = chat.clone();
    app.on_computer(move |event| {
        let ComputerEvent::Action(event) = event else { return };
        if event.action.chat_id == *own {
            let step = number(event.action.clone());
            steps.update(|all| {
                all.push(step);
                let over = all.len().saturating_sub(STEPS);
                all.drain(..over);
            });
        }
    });

    let none = memo(move || steps.with(Vec::is_empty));
    let hint = || col().pad(PANEL_X, 4.0).child(words("What the agent does shows here.", META).color(|| tokens().muted));
    let rows = col().each(steps, |step| step.number, |step| one_step(&step.peek().action));
    let all = scroller(col().pad_each(0.0, 4.0, 0.0, 16.0).child_if(none, hint).child(rows), Bar::PAGE);
    let view = all.view;
    // Follows its end while that is in sight.
    effect(move || {
        steps.get();
        untrack(|| {
            let (at, room, whole) = (view.scrolled().peek().1, view.measured().peek().1, view.content_size().peek().1);
            if whole - at - room < 48.0 {
                post(move || view.scroll_to(None, Some(f32::MAX), false));
            }
        });
    });
    view.grow().focusable().focus_ring(true).role(Role::Group).label("Computer activity");
    all.el.grow().min_h(0.0)
}

fn one_step(action: &ComputerAction) -> El {
    let (refused, ok) = (action.refused == Some(true), action.ok);
    let ink = move || if refused { tokens().amber } else if ok { tokens().foreground } else { tokens().muted };
    let took = if action.ms >= 1000.0 { format!("{:.1} s", action.ms / 1000.0) } else { format!("{} ms", action.ms) };
    let mark = refused.then(|| icon(icons::SHIELD_ALERT, 12.0).color(|| tokens().amber).shrink(0.0));
    let row = row().align(Align::Center).gap(10.0).pad(PANEL_X, 2.0).children(mark).children([
        words(action.text.clone(), META).color(ink).grow().min_w(0.0),
        words(took, META.tabular()).color(|| tokens().muted).shrink(0.0),
    ]);
    klein_kit::titled(row, clock_with_seconds(&local(action.at)))
}
