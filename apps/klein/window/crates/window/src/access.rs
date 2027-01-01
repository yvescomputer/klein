//! Who else is using this computer, above every chat, with a way to end it.

use hayai::*;
use klein_app::App;
use klein_kit::{Button, Size, facts};
use klein_look::{Type, icon, icons, size, tokens, words};
use klein_wire::{ChatComputerState, RemoteController};

const LINE: Type = Type::new(size::TEXT_META, 20.0);
/// `--panel-x`
const PANEL_X: f32 = 14.0;

/// "Ada's iPhone is controlling this computer"
fn access_line(who: &RemoteController) -> String {
    let what = if who.agent_desktop == Some(true) { "an agent’s desktop" } else { who.through.as_deref().unwrap_or("this computer") };
    format!("{} is {} {what}", who.device, if who.view_only { "watching" } else { "controlling" })
}

fn paired_line(chat: &ChatComputerState) -> String {
    let is = |what: Option<bool>| what == Some(true);
    let mut line = format!(
        "{} · {} · {}",
        if is(chat.paired_viewing) { "Sharing live view" } else { "Computer access" },
        chat.paired_from.as_deref().unwrap_or_default(),
        if is(chat.paired_read_only) { "View only" } else { "Control" },
    );
    if chat.busy {
        line.push_str(" · ");
        line.push_str(chat.last_action.as_deref().filter(|action| !action.is_empty()).unwrap_or("Working"));
    }
    line
}

fn who(line: El, label: &'static str, end: impl Fn() + 'static) -> El {
    row().pad(PANEL_X, 4.0).gap(8.0).align(Align::Center).children([
        icon(icons::MONITOR, 14.0).color(|| tokens().amber).shrink(0.0),
        line.grow().min_w(0.0).shrink(1.0),
        Button::new(label).size(Size::Sm).icon(icons::CIRCLE_STOP, 12.0).on_click(end).el().shrink(0.0),
    ])
}
fn part(name: &'static str) -> El {
    col().shrink(0.0).pad_each(20.0, 0.0, 14.0, 0.0).role(Role::Group).label(name)
}

pub fn access(app: App) -> El {
    let incoming = memo(move || app.computer.with(|computer| computer.chats.iter().filter(|chat| chat.paired_from.is_some()).cloned().collect::<Vec<_>>()));
    let controllers = memo(move || app.remote.with(|state| state.as_ref().map(|state| state.controllers.clone()).unwrap_or_default()));
    let error = signal(false);
    col().shrink(0.0).child_if(memo(move || incoming.with(|all| !all.is_empty())), move || {
        part("Paired Computer access").each(incoming, |chat| chat.chat_id.clone(), move |chat| {
            let id = chat.peek().chat_id;
            who(facts(move || paired_line(&chat.get()), LINE, || tokens().amber), "End access", move || {
                error.set(false);
                app.stop_computer(Some(&id), None).then(move |done| error.set(done.is_err()));
            })
        }).child_if(error, || words("Couldn’t end access. Try Stop all in the Computer menu.", LINE.body()).color(|| tokens().rose).pad(0.0, 8.0).role(Role::Alert))
    }).child_if(memo(move || controllers.with(|all| !all.is_empty())), move || {
        part("Remote control").each(controllers, |controller| controller.id.clone(), move |controller| {
            let id = controller.peek().id;
            who(
                words(move || access_line(&controller.get()), LINE.body()).color(|| tokens().amber).role(Role::Status).live(Say::Polite),
                "Stop",
                move || drop(app.remote_stop(Some(&id))),
            )
        })
    })
}
