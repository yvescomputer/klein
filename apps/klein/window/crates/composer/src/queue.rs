//! What stands on the composer's top edge: messages waiting their turn, and a server out of reach. Running agents and the
//! checklist use the same lists (dock.rs, checklist.rs).

use hayai::*;
use klein_kit::*;
use klein_look::motion::{EASE, FAST, eased};
use klein_look::{icon, icons, *};
use klein_model::problems::last_seen;
use klein_model::state::connection_line;
use klein_model::shared::references::reference_text;
use klein_model::workgroups::{group_timeline, split_turns};
use klein_wire::*;
use std::collections::HashMap;
use std::rc::Rc;

use crate::state::*;
use crate::tray::conn;

pub(crate) const ROW: Type = Type::new(size::TEXT_UI, 20.0).body();
/// About five rows of anything show; the rest scroll.
pub(crate) const FIVE: f32 = 152.0;
/// Files drawn beside a queued message before the rest are only named.
const QUEUED_FILES: usize = 4;

/// The line over a list: what it has, and the arrow that opens it.
pub(crate) fn tab_line(open: Signal<bool>, act: impl Fn() + 'static, tip: impl Fn() -> String + 'static, name: Option<Signal<String>>, content: impl FnOnce(Feel) -> Vec<El>, action: impl IntoIterator<Item = El>) -> El {
    let line = row().align(Align::Center).radius(size::TAB_ROW_RADIUS).pad_each(0.0, 0.0, 4.0, 0.0);
    let head = item_button(Kind::Disclosure, false, act, |feel| {
        let mut inside = content(feel);
        let turned = eased(move || if open.get() { 180.0 } else { 0.0 }, FAST, EASE);
        inside.push(icon(icons::CHEVRON_DOWN, 12.0).color(|| tokens().muted).shrink(0.0).rotate(turned));
        inside
    });
    let head = head.radius(size::TAB_ROW_RADIUS).grow().min_w(0.0).min_h(30.0).pad(10.0, 4.0).bg(|| Color::CLEAR).expanded(open).title(tip);
    if let Some(name) = name {
        head.label(name);
    }
    let over = line.hovered();
    let inside = line.focused_by_key();
    line.bg(move || if over.get() || inside.get() { tokens().hover } else { Color::CLEAR }).child(head).children(action)
}

/// A list that starts folded, unless it is `start_open`, and stays as the user left it until it empties.
pub(crate) fn section(label: impl Fn() -> String + 'static, tip: impl Fn() -> String + 'static, start_open: bool, action: impl IntoIterator<Item = El>, build: impl Fn() -> El + 'static) -> El {
    let open = signal(start_open);
    col().child(tab_line(open, move || open.update(|o| *o = !*o), tip, None, |feel| {
        vec![words(label, Type::new(size::TEXT_META, 20.0)).color(move || if feel.hover() { tokens().foreground } else { tokens().muted })]
    }, action)).child(collapse(open, false, build))
}

fn queued_files(files: &[Attachment]) -> El {
    let names = |all: &[Attachment], with: &str| all.iter().map(|f| f.name.clone()).collect::<Vec<_>>().join(with);
    let (few, rest) = files.split_at(files.len().min(QUEUED_FILES));
    row().align(Align::Center).gap(4.0).shrink(0.0).pad_each(0.0, 0.0, 4.0, 0.0).role(Role::Group).label(format!("Attached: {}", names(files, ", ")))
        .children(few.iter().map(|f| {
            let inside = if f.kind == AttachmentKind::Image && !f.path.is_empty() {
                image(picture(std::path::PathBuf::from(&f.path))).fit(Fit::Cover).size(22.0, 22.0)
            } else {
                icon(icons::FILE, 12.0).color(|| tokens().muted)
            };
            row().center().size(22.0, 22.0).radius(size::RADIUS_SM).clip().bg(|| tokens().selected).child(inside).title(f.name.clone())
        }))
        .children((!rest.is_empty()).then(|| words("\u{2026}", ROW).color(|| tokens().muted).title(names(rest, "\n"))))
}

/// A queued message being edited in its row.
#[derive(Clone, Copy)]
struct Edit {
    entry: Signal<QueuedPrompt>,
    text: Signal<String>,
    saving: Signal<bool>,
    error: Signal<Option<String>>,
}

#[derive(Clone, Copy)]
struct Queue {
    c: Ctx,
    edits: Signal<HashMap<String, Edit>>,
}
impl Queue {
    fn close(self, turn: &str) {
        self.edits.update(|all| _ = all.remove(turn));
    }
    fn begin(self, entry: QueuedPrompt) {
        let (c, id) = (self.c, self.c.id());
        let (app, turn) = (c.app, entry.turn_id.clone());
        c.answered_or(app.hold_queued(&id, &entry.turn_id, true), move |_, held| {
            if held == Ok(true) && !self.edits.with_peek(|e| e.contains_key(&entry.turn_id)) {
                let edit = Edit { text: signal(entry.text.clone()), entry: signal(entry.clone()), saving: signal(false), error: signal(None) };
                self.edits.update(|all| _ = all.insert(entry.turn_id.clone(), edit));
            }
        }, move |held| if held == Ok(true) {
            app.hold_queued(&id, &turn, false).then(|_| ());
        });
    }
    /// It is a row again, and when it was on its way into the running turn, there it goes again.
    fn done(self, entry: &QueuedPrompt) {
        let rejoin = entry.joining == Some(true) && self.c.tab.head.with_peek(|t| t.queue.iter().any(|q| q.turn_id == entry.turn_id && q.held != Some(true)));
        self.c.back_to_prompt();
        if rejoin {
            self.c.app.steer_queued(&self.c.id(), &entry.turn_id);
        }
    }
    fn cancel(self, entry: &QueuedPrompt) {
        self.close(&entry.turn_id);
        self.c.app.hold_queued(&self.c.id(), &entry.turn_id, false).then(|_| ());
        self.done(entry);
    }
    fn save(self, edit: Edit) {
        let (entry, text) = (edit.entry.peek(), edit.text.peek());
        if edit.saving.peek() || !can_save(&entry, &text) {
            return;
        }
        if text.trim() == entry.text.trim() {
            return self.cancel(&entry);
        }
        edit.saving.set(true);
        let typed = text.trim().to_owned();
        self.c.save_queued(&entry.clone(), &typed, move |c, saved| match saved {
            Ok(saved) => {
                self.close(&entry.turn_id);
                if saved { self.done(&entry) } else { c.queued_missed(&entry, &text) }
            }
            Err(e) => {
                edit.error.set(Some(e));
                edit.saving.set(false);
            }
        });
    }
}

/// Files or quotes alone are a message too, if that is what it was.
fn can_save(entry: &QueuedPrompt, text: &str) -> bool {
    !text.trim().is_empty() || entry.text.trim().is_empty()
}

/// The message in its row with its words open, like a sent message being edited.
fn editor_of(q: Queue, edit: Edit) -> El {
    let entry = edit.entry.peek();
    let field = TextField::area(edit.text, 1).inline().typed(ROW).label("Edit queued message").autofocus().el();
    field.max_h(120.0).read_only(edit.saving);
    let (entry_cancel, keys) = (entry.clone(), entry.clone());
    field.on_key(move |k| {
        if !k.down { return false }
        match k.key {
            Key::Escape => q.cancel(&keys),
            Key::Enter if !k.mods.shift => if !k.repeat { q.save(edit) },
            _ => return false,
        }
        true
    });
    let says = words(move || edit.error.get().map_or_else(|| "It waits while you edit.".into(), |e| format!("Couldn't save: {e}")), Type::new(size::TEXT_META, 18.0).body()).color(|| tokens().muted).grow();
    field.describe(move || edit.error.get().map_or_else(|| "It waits while you edit.".into(), |e| format!("Couldn't save: {e}")));
    let held = field.focused_by_key();
    let of = entry.clone();
    col().pad(0.0, 2.0).child(col().gap(6.0).pad(9.0, 8.0).radius(size::CARD_RADIUS).bg(|| tokens().message_surface)
        .border(1.0, move || if held.get() { let x = tokens().exact; x.foreground.mix(0.2, x.shade).into() } else { tokens().border })
        .child(field)
        .child(row().wrap().align(Align::Center).justify(Justify::End).gap(8.0)
            .children((!entry.attachments.is_empty()).then(|| queued_files(&entry.attachments)))
            .child(says)
            .child(Button::new("Cancel").disabled(edit.saving).on_click(move || q.cancel(&entry_cancel)).el())
            .child(Button::new("Save").variant(Variant::Primary).disabled(move || edit.saving.get() || !edit.text.with(|t| can_save(&of, t))).on_click(move || q.save(edit)).el())))
}

fn queued_row(q: Queue, entry: Signal<(usize, QueuedPrompt)>, steering: Signal<(bool, bool, usize)>) -> El {
    let c = q.c;
    let now = entry.peek().1;
    let turn = now.turn_id.clone();
    let text = if !now.text.is_empty() {
        now.text.clone()
    } else if !now.attachments.is_empty() {
        now.attachments.iter().map(|a| a.name.clone()).collect::<Vec<_>>().join(", ")
    } else {
        now.references.iter().flatten().next().map(|r| reference_text(r).split_whitespace().collect::<Vec<_>>().join(" ")).unwrap_or_default()
    };
    let at = move || entry.with(|e| e.0) + 1;
    let joining = now.joining == Some(true);
    let small = |name: &'static str, i, act: Rc<dyn Fn()>| IconButton::new(name, i).size(Size::Xs).on_click(move || act());
    let can_steer = memo(move || steering.get().1);
    let (steer_turn, edited, gone) = (turn.clone(), now.clone(), turn);
    let e = row().align(Align::Center).gap(4.0).min_h(30.0).pad_each(10.0, 2.0, 4.0, 2.0).radius(size::RADIUS_MD).shrink(0.0).role(Role::ListItem);
    let over = e.hovered();
    let inside = e.focused_by_key();
    e.bg(move || if over.get() || inside.get() { tokens().hover } else { Color::CLEAR })
        .child(words(text, ROW).color(|| tokens().secondary).one_line().ellipsis(Ellipsis::End).grow().min_w(0.0).pad_each(0.0, 0.0, 8.0, 0.0))
        .children((!now.attachments.is_empty()).then(|| queued_files(&now.attachments)))
        .children(joining.then(|| words("At the next step", ROW).color(|| tokens().muted).shrink(0.0).pad_each(0.0, 0.0, 4.0, 0.0)))
        .child_if(move || can_steer.get() && !joining, move || {
            let turn = steer_turn.clone();
            // With nothing running it is sent at once; else the agent gets it in its turn, or its turn ends for it.
            let words_of = move || match steering.get() {
                (false, _, n) if n > 1 => ("Send this message now", "Send now \u{2014} the others follow", "The others follow it."),
                (false, ..) => ("Send this message now", "Send now", ""),
                _ if c.view.with(|v| v.native_steering) => ("Steer with this message now", "Steer \u{2014} the agent reads it at its next step", "The agent reads it at its next step."),
                _ => ("Steer with this message now", "Steer \u{2014} stops the current reply and sends this now", "Stops the current reply and sends this now."),
            };
            IconButton::painted(move || words_of().0.to_owned(), |ink| icon(icons::CORNER_DOWN_RIGHT, 12.0).color(ink)).size(Size::Xs).tip(move || words_of().1.to_owned())
                .on_click(move || c.app.steer_queued(&c.id(), &turn)).el().describe(move || format!("Message {}. {}", at(), words_of().2).trim().to_owned())
        })
        .child(small("Edit queued message", icons::PENCIL, Rc::new(move || q.begin(edited.clone()))).tip("Edit").el().describe(move || format!("Message {}. It waits while you edit.", at())))
        .child(small("Remove from queue", icons::X, Rc::new(move || c.app.cancel_queued(&c.id(), &gone))).tip("Remove from queue").el().describe(move || format!("Remove message {}", at())))
}

/// What is up next, and apart from it what a Stop left waiting for the user.
pub(crate) fn queue(c: Ctx) -> El {
    let all = memo(move || if c.hero { vec![] } else { c.tab.head.with(|t| t.queue.clone()) });
    let q = Queue { c, edits: signal(HashMap::new()) };
    // Held or not, a message can go while it is edited: sent from another device, or its server let go of it.
    effect(move || {
        let (all, edits) = (all.get(), q.edits.get());
        for (turn, edit) in edits.iter().filter(|(turn, e)| !e.saving.get() && !all.iter().any(|q| q.turn_id == **turn)) {
            untrack(|| {
                q.close(turn);
                let (entry, text) = (edit.entry.peek(), edit.text.peek());
                if text.trim() != entry.text.trim() {
                    c.queued_missed(&entry, &text);
                }
            });
        }
    });
    // Its chat closed in the middle of an edit: nobody is left to let go of it.
    let (app, id) = (c.app, c.id());
    on_cleanup(move || for turn in q.edits.peek().keys() {
        app.hold_queued(&id, turn, false).then(|_| ());
    });
    // By place: a list the user opened stays open when Stop, or their next message, changes what it waits for.
    let list = move |at: usize| {
        let rows = memo(move || {
            let (up, held): (Vec<_>, Vec<_>) = all.get().into_iter().partition(|e| e.held != Some(true));
            let lists: Vec<(bool, Vec<QueuedPrompt>)> = [(false, up), (true, held)].into_iter().filter(|(_, r)| !r.is_empty()).collect();
            lists.into_iter().nth(at)
        });
        let there = memo(move || rows.with(Option::is_some));
        col().child_if(there, move || {
            let starting = c.view.with_peek(|v| v.waiting == Some(Waiting::Starting));
            let held = memo(move || rows.with(|r| r.as_ref().is_some_and(|r| r.0)));
            let label = move || if held.get() {
                "Queued for after your next message".to_owned()
            } else {
                c.view.with(|v| if v.waiting == Some(Waiting::Starting) { format!("Queued until {} starts", agent_label(v.provider.as_ref(), "the agent")) } else { "Queued".into() })
            };
            let count = move || rows.with(|r| r.as_ref().map_or(0, |r| r.1.len()));
            section(label, move || format!("{} queued {}", count(), if count() == 1 { "message" } else { "messages" }), starting, [], move || {
                let steering = memo(move || {
                    let (running, n) = (c.view.with(|v| v.running), count());
                    (running, running || all.with(|a| a.iter().any(|e| e.held == Some(true))), n)
                });
                let items = memo(move || rows.with(|r| r.iter().flat_map(|r| r.1.iter().cloned().enumerate()).collect::<Vec<_>>()));
                let content = col().each(items, |(_, e)| (e.turn_id.clone(), e.joining), move |entry| {
                    let turn = entry.peek().1.turn_id;
                    let edited = turn.clone();
                    let is = memo(move || q.edits.with(|e| e.contains_key(&edited)));
                    col().shrink(0.0).swap(is, move |is| match q.edits.with_peek(|e| e.get(&turn).copied()).filter(|_| is) {
                        Some(edit) => col().role(Role::ListItem).child(editor_of(q, edit)),
                        None => queued_row(q, entry, steering),
                    })
                });
                let s = scroller(content, Bar::PAGE);
                s.el.max_h(FIVE).role(Role::List).label(move || if held.get() { "Messages queued for after your next one" } else { "Queued messages" }.to_owned())
            })
        })
    };
    col().gap(4.0).child_if(move || all.with(|a| !a.is_empty()), move || col().gap(4.0).child(list(0)).child(list(1)))
}

/// Why nothing moves in a chat whose server is out of reach.
pub(crate) fn connection(c: Ctx) -> El {
    let at = memo(move || {
        let (id, live) = c.tab.head.with(|t| (t.connection_id.clone(), t.status == TabStatus::Live && !t.ended));
        c.app.connections.with(|all| all.iter().find(|x| x.id == id).filter(|x| live && !c.hero && x.status != ConnectionStatus::Connected).cloned())
    });
    crate::errors::row_of(at, move |x| {
        let seen = memo(move || {
            let (cwd, running) = (c.app.active_folder(), c.view.with(|v| v.running));
            let home = Some(c.app.home_dir.get()).filter(|h| !h.is_empty());
            c.tab.items.with(|items| {
                let all: Vec<_> = items.iter().cloned().collect();
                let turns = split_turns(&group_timeline(&all), running);
                last_seen(turns.last().map(|t| &**t), &klein_model::workgroups::PathBase { cwd, home })
            })
        });
        let (line, app, id) = (connection_line(&x), c.app, x.id.clone());
        let details = signal(false);
        // The dial under way needs no second one; a refused token needs a new one, which Machines takes.
        let action: Option<(&str, Rc<dyn Fn()>)> = match x.status {
            ConnectionStatus::Blocked => Some(("Open Machines", Rc::new(move || app.show_machines(None, None)))),
            ConnectionStatus::Connecting => None,
            _ => Some(("Reconnect now", Rc::new(move || app.reconnect_server(&id)))),
        };
        let error = x.error.clone();
        let why = x.error.clone().unwrap_or_default();
        col().child(row().align(Align::Center).gap(8.0).min_h(30.0).pad(10.0, 4.0)
            .child(conn_dot(conn(&x)).shrink(0.0))
            .child(words(move || format!("{line} {}", seen.get().map_or("Messages will send when it's back.".into(), |s| format!("Last seen: {s}"))), ROW).color(|| tokens().secondary).grow().min_w(0.0).role(Role::Status))
            .children(action.map(|(label, run)| Button::new(label).size(Size::Sm).variant(Variant::Ghost).on_click(move || {
                run();
                // The button goes once it is under way, and would take the keyboard with it.
                c.back_to_prompt();
            }).el()))
            .children(error.map(|_| Button::new(move || if details.get() { "Hide details" } else { "Show details" }.to_owned()).size(Size::Sm).variant(Variant::Ghost).expanded(details).on_click(move || details.update(|d| *d = !*d)).el())))
            .child_if(details, move || words(why.clone(), Type::new(size::TEXT_META, 18.0).mono()).color(|| tokens().muted).pad(10.0, 4.0).selectable())
    })
}
