//! Who uses this computer from another one (computer.tsx). Paired sessions have no chat here, so the operator stays in
//! sight, with an end to it one click away, whichever tab is in front.

use hayai::*;
use klein_app::App;
use klein_kit::facts;
use klein_look::{Type, icon, icons, tokens, words};
use klein_wire::ChatComputerState;

use super::{META, small};

/// The strip over the chat; nothing while nobody is there.
pub fn paired_computer_access(app: App) -> El {
    let error = signal(None::<String>);
    let incoming = memo(move || app.computer.with(|state| state.chats.iter().filter(|chat| chat.paired_from.as_ref().is_some_and(|from| !from.is_empty())).cloned().collect::<Vec<_>>()));
    let any = memo(move || incoming.with(|all| !all.is_empty()));
    let failed = memo(move || error.with(Option::is_some));
    col().shrink(0.0).child_if(any, move || {
        let window = window_size(this_window());
        let all = col().gap(4.0).each(incoming, |chat| chat.chat_id.clone(), move |chat| session(app, chat, error)).child_if(failed, move || {
            words(move || error.get().unwrap_or_default(), Type::META.line(18.0)).color(|| tokens().rose).role(Role::Alert)
        });
        // The rows have no room of their own: the stylesheet takes it from a width that only the side panel knows.
        let all = col().scroll().pad_each(20.0, 4.0, 14.0, 4.0).role(Role::Group).label("Paired Computer access").child(all);
        effect(move || _ = all.max_h(window.get().1 * 0.25));
        all
    })
}

fn session(app: App, chat: Signal<ChatComputerState>, error: Signal<Option<String>>) -> El {
    let text = move || chat.with(|chat| {
        let mut line = vec![
            if chat.paired_viewing == Some(true) { "Sharing live view" } else { "Computer access" }.to_owned(),
            chat.paired_from.clone().unwrap_or_default(),
            if chat.paired_read_only == Some(true) { "View only" } else { "Control" }.to_owned(),
        ];
        if chat.busy {
            line.push(chat.last_action.clone().filter(|action| !action.is_empty()).unwrap_or_else(|| "Working".to_owned()));
        }
        line.join(" \u{b7} ")
    });
    let end = move || {
        error.set(None);
        app.stop_computer(Some(&chat.peek().chat_id), None).then(move |answer| {
            if answer.is_err() {
                error.set(Some("Couldn\u{2019}t end access. Try Stop all in the Computer menu.".to_owned()));
            }
        });
    };
    row().align(Align::Center).gap(8.0).children([
        icon(icons::MONITOR, 14.0).color(|| tokens().amber).shrink(0.0),
        facts(text, META, || tokens().amber).grow().min_w(0.0),
        small("End access", Some(icons::CIRCLE_STOP)).on_click(end).el(),
    ])
}
