//! Goes on with a chat on another computer, or with a copy of it there. Only ever because the user asked.

use crate::common::*;
use hayai::*;
use klein_app::App;
use klein_kit::{Button, Dialog, Tick, Size, Variant, checkbox, dialog_head};
use klein_look::{Type, icons, size, tokens, words};
use klein_model::{machine_status::{machine_label, machine_line}, shared::ipc::LOCAL_CONNECTION_ID, time};
use klein_wire::*;
use std::rc::Rc;

pub fn watch(app: App) {
    follow(app, move || app.move_chat.get(), move || app.move_chat.set(None), move |id, done| move_chat(app, id, move || done()));
}

/// `.mc-content`: half a line more between lines than there is text.
pub const TEXT: Type = Type::new(size::TEXT_UI, size::TEXT_UI * 1.5).body();
pub const SMALL: Type = Type::new(size::TEXT_META, size::TEXT_META * 1.5).body();

/// A sentence of it.
pub fn said<M>(s: impl Prop<String, M>) -> El {
    words(s, TEXT).color(|| tokens().muted).selectable()
}
pub fn failed<M>(s: impl Prop<String, M>) -> El {
    words(s, TEXT).color(|| tokens().danger).selectable().role(Role::Alert)
}
pub fn same_line(e: impl IntoIterator<Item = El>) -> El {
    row().wrap().align(Align::Center).gap(10.0).children(e)
}

#[derive(Clone)]
struct Work {
    app: App,
    chat: Rc<str>,
    resume: Signal<bool>,
    busy: Signal<bool>,
    error: Signal<String>,
    there: Rc<dyn Fn() -> bool>,
    close: Rc<dyn Fn()>,
}
impl Work {
    fn act(&self, to: &str, action: MachineMoveAction) {
        self.busy.set(true);
        self.error.set(String::new());
        let resume = action != MachineMoveAction::Recover && self.resume.peek();
        let me = self.clone();
        self.app.machines_move(&MachineMove { chat_id: self.chat.to_string(), connection_id: to.into(), action, resume: Some(resume) }).then(move |r| {
            if !(me.there)() {
                return;
            }
            me.busy.set(false);
            match r {
                Ok(done) if done.result.is_some() => (me.close)(),
                Ok(_) => {}
                Err(e) => me.error.set(e),
            }
        });
    }
    fn button(&self, label: &'static str, name: String, to: String, action: MachineMoveAction, off: bool) -> Button {
        let (me, busy) = (self.clone(), self.busy);
        Button::new(label).name(name).disabled(move || busy.get() || off).on_click(move || me.act(&to, action.clone()))
    }
}

#[derive(Clone, PartialEq, Eq, Hash)]
enum Way {
    Loading,
    /// It moves once its turn is done, or could not.
    Pending { to: String, said: String },
    /// Its computer is not there. What was saved of it last can go on here.
    Offline(Option<String>),
    Choose,
}

fn move_chat(app: App, id: String, done: impl Fn() + 'static) -> Overlay {
    let chat = app.chats.with(|c| c.iter().find(|c| c.id == id).cloned()).unwrap_or_default();
    let title = format!("Move \u{201c}{}\u{201d}", chat.title);
    Dialog::new(title.clone()).width(640.0).bare().on_close(done).open(move |close| {
        let w = Work { app, chat: id.into(), resume: signal(false), busy: signal(false), error: signal(String::new()), there: Rc::new(here()), close: Rc::new(close.act()) };
        let routes = signal(None::<Vec<MachinePreviewResult>>);
        // A computer that comes back or fills up changes what is possible.
        let states = memo(move || app.machines.with(|m| m.machines.iter().map(|m| format!("{}:{}:{:?}", m.connection.id, m.connection.status.as_str(), m.health.as_ref().map(|h| (&h.blocked, &h.compute)))).collect::<Vec<_>>()));
        let me = w.clone();
        effect(move || {
            states.get();
            let me = me.clone();
            app.machines_preview(&MachinePreviewParams { chat_id: me.chat.to_string() }).then(move |r| if (me.there)() {
                match r {
                    Ok(r) => routes.set(Some(r)),
                    Err(e) => me.error.set(e),
                }
            });
        });

        let id = w.chat.clone();
        let way = memo(move || app.machines.with(|m| {
            if m.machines.is_empty() {
                return Way::Loading;
            }
            let of = |id: &str| m.machines.iter().find(|m| m.connection.id == id);
            if let Some(p) = m.pending.iter().find(|p| *p.chat_id == *id) {
                let to = of(&p.connection_id).map(|m| m.connection.label.clone()).filter(|l| !l.is_empty()).unwrap_or_else(|| "the other computer".into());
                return Way::Pending { to: p.connection_id.clone(), said: p.error.clone().unwrap_or_else(|| format!("Moves to {to} when this turn and its subthreads are done. Keep Klein open until then.")) };
            }
            if of(&chat.connection_id).is_some_and(|m| m.connection.status == ConnectionStatus::Connected) {
                return Way::Choose;
            }
            let kept = chat.execution.as_ref().and_then(|e| m.workspaces.iter().find(|w| w.origin == LOCAL_CONNECTION_ID && w.id == e.id));
            Way::Offline(kept.map(|w| w.checkpoint.as_ref().map_or("the files as they were when it began".into(), |c| format!("the files saved {}", time::date_and_clock(&time::local(c.saved_at))))))
        }));
        let me = w.clone();
        let middle = col().swap(way, move |way: Way| {
            let all = col().gap(16.0);
            let start = |b: Button| row().child(b.el());
            match way {
                Way::Loading => all.child(said("Loading\u{2026}").role(Role::Status)),
                Way::Pending { to, said: s } => all.children([said(s).role(Role::Status).live(Say::Polite), start(me.button("Cancel move", "Cancel move".into(), to, MachineMoveAction::Cancel, false))]),
                Way::Offline(kept) => {
                    all.child(said("The computer this chat runs on is offline and may still be working. Connect to it again for its latest changes."));
                    if let Some(files) = kept {
                        let name = "Continue in a copy here";
                        all.children([said(format!("Or go on here with a copy of the chat, using {files}.")), start(me.button(name, name.into(), LOCAL_CONNECTION_ID.into(), MachineMoveAction::Recover, false))]);
                    }
                    all
                }
                Way::Choose => {
                    let m = me.clone();
                    let check = row().align(Align::Center).gap(10.0).children([
                        checkbox(move || Tick::from(m.resume.get()), false, move |on| m.resume.set(on)).label("Ask the agent to go on working right away"),
                        words("Ask the agent to go on working right away", TEXT).color(|| tokens().foreground),
                    ]);
                    let resume = me.resume;
                    check.cursor(Cursor::Hand).skip_tab().focus_ring(false).on_click(move || resume.update(|r| *r = !*r));
                    let m = me.clone();
                    let computers = move || {
                        let all = app.machines.with(|s| routes.with(|r| r.iter().flatten().filter_map(|r| s.machines.iter().find(|m| m.connection.id == r.id).map(|v| (r.clone(), v.clone()))).collect::<Vec<_>>()));
                        all.iter().enumerate().map(|(i, (r, v))| computer(&m, r, v, i > 0)).collect()
                    };
                    all.children([said("The history, checklist and files go along, uncommitted work included. A copy leaves this chat where it is."), col().role(Role::List).dynamic(computers), check])
                }
            }
        });
        let (busy, error) = (w.busy, w.error);
        let content = col().children([
            middle,
            col().child_if(busy, || said("Working\u{2026}").role(Role::Status).live(Say::Polite).pad_each(0.0, 16.0, 0.0, 0.0)),
            col().child_if(memo(move || !error.with(String::is_empty)), move || failed(error).pad_each(0.0, 16.0, 0.0, 0.0)),
        ]);
        col().shrink(1.0).min_h(0.0).pad(0.0, 20.0).children([inset(dialog_head(title, None, [], signal(true), close.act())), scrolling(content, 20.0, 12.0, 0.0).0])
    })
}

/// A computer it can go to, with a line over it if it is not the first.
fn computer(w: &Work, route: &MachinePreviewResult, view: &MachineView, line: bool) -> El {
    let (name, off) = (machine_label(view).to_string(), route.blocked.as_ref().is_some_and(|b| !b.is_empty()));
    let about = route.blocked.clone().unwrap_or_else(|| machine_line(view));
    let icon = if view.connection.kind == ConnectionInfoKind::Local { icons::LAPTOP } else { icons::SERVER };
    let text = col().gap(2.0).grow().min_w(0.0).children([
        words(name.clone(), Type::UI).color(|| tokens().foreground),
        words(about, Type::META.line(18.0)).color(|| tokens().muted).one_line().selectable(),
    ]);
    let all = col().radius(size::ITEM_RADIUS).role(Role::ListItem).child_if(line, || col().h(1.0).bg(|| tokens().hairline)).child(
        row().align(Align::Center).gap(12.0).pad(8.0, 8.0).children([
            row_icon(icon, 16.0),
            text,
            w.button("Copy", format!("Copy to {name}"), route.id.clone(), MachineMoveAction::Fork, off).size(Size::Sm).variant(Variant::Row).el(),
            w.button("Move", format!("Move to {name}"), route.id.clone(), MachineMoveAction::After, off).size(Size::Sm).variant(Variant::Primary).el(),
        ]),
    );
    let over = all.hovered();
    all.bg(move || if over.get() { tokens().hover } else { Color::CLEAR })
}
