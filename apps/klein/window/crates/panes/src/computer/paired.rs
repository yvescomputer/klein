//! A desktop on another computer that this chat may use: the last thing its agent saw, and live while the user watches.

use std::cell::Cell;
use std::rc::Rc;
use std::time::Duration;

use hayai::*;
use klein_app::App;
use klein_kit::facts;
use klein_look::{Type, size, tokens};
use klein_model::time::{clock_with_seconds, local};
use klein_wire::{ChatComputerStatePairedTarget, PairedComputerViewAction as Action, PairedComputerViewAnswerState as State};

use super::{empty, small};

/// Live captures are asked for only while the user watches a session that was approved for it.
#[derive(Clone)]
struct Watch {
    app: App,
    chat: Rc<str>,
    target: Signal<Option<ChatComputerStatePairedTarget>>,
    image: Signal<Option<Picture>>,
    /// Who watches, as the other computer knows it. Each time it is someone new, whom it has to approve.
    viewer: Signal<Option<String>>,
    notice: Signal<Option<String>>,
    /// Until the pane is gone.
    here: Rc<Cell<bool>>,
}

fn decoded(image: Option<String>) -> Option<Picture> {
    image.and_then(|text| klein_prose::base64(&text)).map(picture)
}

impl Watch {
    fn id(&self) -> String {
        self.target.peek().map(|target| target.id.clone()).unwrap_or_default()
    }
    fn watched_by(&self, viewer: &str) -> bool {
        self.here.get() && self.viewer.peek().as_deref() == Some(viewer)
    }
    fn stop(&self, why: Option<&str>) {
        self.viewer.set(None);
        self.image.set(None);
        self.notice.set(why.map(str::to_owned));
    }
    fn ask(&self, viewer: String, action: Action) {
        let own = self.clone();
        let asked = self.app.paired_computer_view(&self.chat, &self.id(), &viewer, &action);
        asked.then(move |answer| {
            // The pane may be gone, or watched anew.
            if !own.watched_by(&viewer) {
                return;
            }
            let answer = match answer {
                Ok(answer) => answer,
                Err(why) => return own.stop(Some(&why)),
            };
            match answer.state {
                State::Denied => return own.stop(Some("Live view declined or already in use.")),
                State::Ended => return own.stop(Some("Live view ended.")),
                _ => {}
            }
            if action == Action::Begin {
                if answer.state != State::Active {
                    return own.stop(Some("Live view is unavailable right now."));
                }
                return own.ask(viewer, Action::Frame);
            }
            let has = answer.image.is_some();
            own.image.set(decoded(answer.image));
            own.notice.set(if answer.state == State::Hidden { Some("Live view paused") } else if has { None } else { Some("Waiting for a window\u{2026}") }.map(str::to_owned));
            let next = own.clone();
            after(Duration::from_millis(if has { 400 } else { 1000 }), move || {
                if next.watched_by(&viewer) {
                    next.ask(viewer, Action::Frame);
                }
            });
        });
    }
}

pub fn preview(app: App, chat: Rc<str>, target: Signal<Option<ChatComputerStatePairedTarget>>) -> El {
    let watch = Watch { app, chat, target, image: signal(None), viewer: signal(None), notice: signal(None), here: Rc::new(Cell::new(true)) };
    let here = watch.here.clone();
    on_cleanup(move || here.set(false));
    let window = window_size(this_window());
    let (image_, viewer, notice) = (watch.image, watch.viewer, watch.notice);
    let live = memo(move || viewer.with(Option::is_some));
    let of = move |part: fn(&ChatComputerStatePairedTarget) -> bool| memo(move || target.with(|target| target.as_ref().is_some_and(part)));
    let (approved, desktop) = (of(|target| target.approved), of(|target| target.desktop == Some(true)));
    let seen = memo(move || target.with(|target| target.as_ref().and_then(|target| target.preview_at)));

    // Until the user watches: the latest observation.
    let (own, turn) = (watch.clone(), signal(0u32));
    effect(move || {
        let at = seen.get();
        if live.get() {
            return;
        }
        untrack(|| {
            turn.update(|turn| *turn += 1);
            let now = turn.peek();
            if at.is_none() {
                return own.image.set(None);
            }
            let (image, here) = (own.image, own.here.clone());
            own.app.paired_computer_preview(&own.chat, &own.id()).then(move |answer| {
                if here.get() && turn.peek() == now {
                    image.set(decoded(answer.ok().flatten()));
                }
            });
        });
    });
    // A view was granted to this one request: it is given back, and never asked for again on its own.
    let own = watch.clone();
    effect(move || {
        let Some(viewer) = viewer.get() else { return };
        untrack(|| {
            turn.update(|turn| *turn += 1);
            own.ask(viewer.clone(), Action::Begin);
        });
        let (app, chat, id) = (own.app, own.chat.clone(), untrack(|| own.id()));
        on_cleanup(move || app.paired_computer_view(&chat, &id, &viewer, &Action::End).then(|_| ()));
    });
    let own = watch.clone();
    effect(move || {
        if !app.visible.get() {
            untrack(|| if own.viewer.peek().is_some() { own.stop(None) });
        }
    });

    let there = memo(move || image_.with(Option::is_some));
    let label = move || target.with(|target| target.as_ref().map(|target| target.label.clone()).unwrap_or_default());
    let shown = move |there: bool| {
        if there {
            let from = move || image_.get().map_or_else(|| ImageSource::rgba(1, 1, vec![0; 4]), ImageSource::from);
            let el = image(from).fit(Fit::Contain).placeholder(tokens().faint).radius(size::RADIUS_MD).border(1.0, || tokens().border);
            effect(move || _ = el.max_h(window.get().1 * 0.42));
            return el.label(move || format!("{} from {}", if live.get() { "Live view" } else { "Last observation" }, label()));
        }
        let title = move || if approved.get() { label() } else { "Waiting for connection approval".to_owned() };
        empty(title, move || (!live.get()).then(|| if approved.get() { "Waiting for the next screenshot." } else { "Both desktops need to approve Computer Use." }.to_owned()))
    };
    let says = move || notice.get().unwrap_or_else(|| match seen.get() {
        _ if live.get() => "Live view".to_owned(),
        Some(at) => format!("Last observation \u{b7} {}", clock_with_seconds(&local(at))),
        None => String::new(),
    });
    let which = memo(move || if live.get() { Some(true) } else { (desktop.get() && approved.get()).then_some(false) });
    let button = move |which: Option<bool>| {
        let own = watch.clone();
        match which {
            None => row(),
            Some(true) => small("Stop watching", None).on_click(move || own.stop(None)).el(),
            Some(false) => small("Watch live", None).on_click(move || {
                own.image.set(None);
                own.notice.set(Some("Waiting for live view approval\u{2026}".to_owned()));
                own.viewer.set(Some(klein_app::new_id()));
            }).el(),
        }
    };
    let line = facts(says, Type::META, || tokens().muted).grow().min_w(0.0).live(Say::Polite);
    col().gap(6.0).children([
        col().swap(there, shown),
        row().align(Align::Center).gap(6.0).children([line, row().shrink(0.0).swap(which, button)]),
    ])
}
