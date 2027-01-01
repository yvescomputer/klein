//! The transcript: what was said and done in a chat, and what floats over it.
//!
//! [`transcript`] is one chat, for as long as it is open. It fills what it is given, from the window's top edge (the bar
//! lies over it, and the words go out of focus as they pass under; a chat with nothing in it begins below the bar) to its foot, where the composer stands over it:
//! `App::composer_room` says how much that covers. Where there is nothing to write to ([`composer_shown`]) the chat has a bar
//! of its own there, and the composer must not be drawn.
//! [`conversation`] is the same with what the parts around it need of it.
//!
//! * `turn` is one prompt with what came of it; `work` its steps, `ask` what waits for the user, `message` what was said.
//! * `cx` is what rows share. A row out of reach is taken down, so whatever is to outlive it (folds, a draft, the page of a
//!   question) is kept there, by its name.
//! * `scroll` follows the end, lets go of it, and brings things into view.

mod ask;
mod bits;
mod changes;
mod cx;
mod find;
mod images;
mod merge;
mod message;
mod notice;
mod recovery;
mod return_line;
mod scroll;
mod subagent;
mod summary;
mod turn;
mod work;
mod workflow;

pub use merge::MergeCard;
pub use workflow::workflow_panel;

use hayai::*;
use klein_app::App;
use klein_kit::{Button, Size, spinner};
use klein_look::{Type, icons, marks, motion::{BASE, EASE}, size, surface::{FROST, Surfaces}, tokens, words};
use klein_model::{agents::AgentEntry, attention::awaiting_approval, items::Item, held_prompts::awaits_agent, item_words::{provider_brand, turn_has_open_permission, turn_key}, problems::last_seen, reveal::RevealRequest, shared::ipc::provider_label, state::connection_line, tab::Tab};
use klein_prose::Hooks;
use klein_wire::{ConnectionInfo, ConnectionStatus, PermissionKind, ReopenedViewScroll, TabStatus, TimelineItemPermissionScope as Scoped};
use std::{cell::{Cell, RefCell}, collections::HashMap, rc::Rc, time::{Duration, Instant}};

use crate::{bits::*, cx::{Cx, Turn, Untracked}};

/// A chat on screen for less than this has not been read.
const JUST_SHOWN: Duration = Duration::from_millis(600);
/// Twenty under the bar.
const TOP: f32 = size::BAR + 20.0;
/// Between turns.
const GAP: f32 = 20.0;
/// The words fade out this far above and below the top of the composer.
const FADE: f32 = 20.0;

fn waking(tab: &Tab) -> bool {
    tab.status == TabStatus::Starting && tab.handoff.is_none() || tab.status == TabStatus::Cold
}
/// A stored chat without an agent yet keeps its conversation and its composer.
fn stored(tab: &Tab) -> bool {
    (tab.chat_id.is_some() || !tab.items.is_empty()) && awaits_agent(tab)
}

/// Whether the chat can be written to, or will be: otherwise it ends in a bar that says why not.
pub fn composer_shown(app: App, tab: &str) -> Signal<bool> {
    let tab = app.tab_signals(tab);
    memo(move || tab.is_none_or(|tab| tab.tab.with(|tab| stored(tab) || !tab.ended)))
}

type Answers = Rc<dyn Fn(&KeyEvent) -> bool>;
thread_local!(static CHATS: RefCell<HashMap<String, Answers>> = RefCell::default());

/// Ctrl+Enter and Ctrl+Shift+Enter answer the newest approval from anywhere in its chat. A composer asks this before it takes
/// the key for itself; true is that the key was for the thread.
pub fn answers_key(tab: &str, key: &KeyEvent) -> bool {
    let chat = CHATS.with_borrow(|chats| chats.get(tab).cloned());
    chat.is_some_and(|answers| answers(key))
}
pub(crate) fn is_chord(key: &KeyEvent) -> bool {
    key.down && key.key == Key::Enter && (key.mods.ctrl || key.mods.meta)
}

/// What the list holds besides the turns.
#[derive(Clone, PartialEq)]
enum Piece {
    Top,
    Turn(Turn),
    End,
}

/// Puts a passage in the message: its words, a note on it, and whether the keyboard goes there.
pub type Quote = Rc<dyn Fn(&str, Option<&str>, bool)>;
/// Draws the steps of an agent; the signal says whether it is still at them.
pub type Steps = Rc<dyn Fn(Signal<Vec<Item>>, Signal<bool>) -> El>;

/// Draws the agents of a run, each of which opens in the side panel.
pub type Agents = Rc<dyn Fn(Signal<Item>) -> El>;

/// A chat with what its composer and its side chats ask of it.
pub struct Conversation {
    pub el: El,
    /// Makes the bar that looks for words in it. Goes over the chat, below the bar of the window, and over all that floats there.
    pub find: Rc<dyn Fn() -> El>,
    /// Scrolls by the keys a composer has no use for: a page at a time, or to either end.
    pub keys: Rc<dyn Fn(Key)>,
    /// Goes to an agent at its place.
    pub show_agent: Rc<dyn Fn(&AgentEntry)>,
    pub steps: Steps,
    pub agents: Agents,
    /// What links and pictures in texts about this chat do.
    pub prose: Hooks,
}

/// One chat.
pub fn transcript(app: App, tab: &str) -> El {
    conversation(app, tab, signal(None)).map_or_else(col, |chat| {
        chat.el.child((chat.find)().pin(Some(0.0), Some(size::BAR), Some(0.0), None).z(1))
    })
}

/// One chat. Passages of its replies go to `quote`, and can be picked while there is one. None when it isn't open.
pub fn conversation(app: App, id: &str, quote: Signal<Option<Quote>>) -> Option<Conversation> {
    let tab = app.tab_signals(id)?;
    let active = { let id = id.to_owned(); memo(move || app.active_tab_id.with(|active| active.as_ref() == Some(&id))) };
    let cx = Cx::new(app, id, tab, active, quote);
    let (el, find) = chat(&cx, active);
    let (scroll, shown, beside) = (cx.scroll.clone(), cx.clone(), cx.elsewhere());
    Some(Conversation {
        el, find,
        keys: Rc::new(move |key| scroll.press(&key)),
        show_agent: Rc::new(move |entry| shown.show_entry(entry)),
        prose: message::hooks(&beside, signal(String::new())),
        steps: Rc::new(move |items, running| work::steps(&beside, move || items.get(), move || running.get(), false)),
        agents: Rc::new(move |run| workflow::agents(app, memo(move || cx::It(run.get())))),
    })
}

fn chat(cx: &Cx, active: Signal<bool>) -> (El, Rc<dyn Fn() -> El>) {
    let (app, id, tab) = (cx.app, &*cx.id, cx.tab);
    let composed = composer_shown(app, id);
    let has = memo(move || tab.items.with(|items| !items.is_empty()));
    let room = memo(move || if composed.get() { app.composer_room.get() as f32 } else { 0.0 });
    // Only the one in front is told how tall its composer is.
    let under = cx.scroll.under;
    effect(move || {
        let room = room.get();
        if active.get() {
            under.set(room);
        }
    });
    let all = col();
    let (me, thread) = (cx.clone(), signal(None::<El>));
    let floor = col().grow().min_h(0.0);
    floor.swap(has, move |has: bool| {
        if !has {
            return empty(&me).fill().role(Role::Group).label("Conversation");
        }
        let list = list(&me);
        thread.set(Some(list));
        // All of it is the conversation, also what the composer stands over and the words fade out in.
        let foot = col().fill().role(Role::Group).label("Conversation");
        effect(move || {
            foot.pad_each(0.0, 0.0, 0.0, (under.get() - FADE).max(0.0));
        });
        let bar = klein_kit::scrollbar_over(list, klein_kit::Bar::PAGE, move || (under.get() - FADE).max(0.0));
        col().fill().child(foot.child(me.notes.over(list).grow().min_h(0.0))).child(bar)
    });
    let (finder, jumps) = (cx.clone(), cx.clone());
    // A chat with nothing in it does not run up behind the bar.
    floor.child_if(has, move || haze(app, size::BAR)).child_if(move || !has.get(), move || haze(app, 0.0));
    let find = find::bar(&finder, active, has);
    // Escape only from the thread itself; what steps through the matches works wherever the keyboard is.
    all.on_key(move |key| find.key(key));
    for (keys, way) in [("f3", 1), ("shift+f3", -1), ("ctrl+g", 1), ("ctrl+shift+g", -1)] {
        floor.shortcut(keys, move || if active.peek() && !app.modal_open() { if find.is_open() { find.step(way) } else { find.open() } });
    }
    let following = cx.scroll.following;
    floor.child_if(move || has.get() && !following.get(), move || jump(&jumps));
    all.child(floor).child(footer(cx, composed)).child(announce(cx, active));
    let answers = answer_keys(cx, all, active);
    follow(cx, active, thread);
    let over = Rc::new(move || {
        let answers = answers.clone();
        col().h(0.0).visible(active).child(find.el()).on_key(move |key| find.key(key) || answers(key))
    });
    (all, over)
}

// ---- the conversation ----

fn list(cx: &Cx) -> El {
    let turns = cx.turns;
    let pieces = move || std::iter::once(Piece::Top).chain(turns.get().into_iter().map(Piece::Turn)).chain([Piece::End]).collect::<Vec<_>>();
    let (gutter, aside) = (signal(size::COLUMN_GUTTER), cx.app.aside_room);
    let me = cx.clone();
    let list = list_of(pieces, |piece| match piece {
        Piece::Top => "top".to_owned(),
        Piece::End => "end".to_owned(),
        Piece::Turn(turn) => format!("turn:{}", turn_key(turn)),
    }, |piece| about(if matches!(piece, Piece::Turn(_)) { 200.0 } else { 80.0 }), move |piece| outlived(|| {
        let first = piece.peek();
        let held = col().max_w(size::COLUMN).grow().min_w(0.0);
        let inside = match &first {
            Piece::Top => return col().h(TOP),
            Piece::Turn(first) => {
                let (first, key) = (first.clone(), turn_key(first).to_owned());
                let now = memo(move || match piece.get() {
                    Piece::Turn(turn) => turn,
                    _ => first.clone(),
                });
                // Twenty apart, and none before the first.
                let turns = me.turns;
                let leads = memo(move || turns.with(|turns| turns.first().is_some_and(|first| turn_key(first) == key)));
                let block = held.child(turn::turn(&me, now));
                effect(move || {
                    block.pad_each(0.0, if leads.get() { 0.0 } else { GAP }, 0.0, 0.0);
                });
                block
            }
            Piece::End => {
                let end = held.child(back(&me));
                let (under, window) = (me.scroll.under, window_size(this_window()));
                effect(move || {
                    let (under, tall) = (under.get(), window.get().1);
                    // Under the composer there is room for what has just been said.
                    end.pad_each(0.0, 0.0, 0.0, if under > 0.0 { (0.3 * tall - 60.0).clamp(20.0, 60.0) + FADE } else { 32.0 });
                });
                end
            }
        };
        let row = row().justify(Justify::Center).child(inside);
        effect(move || {
            let side = size::SCROLLBAR + gutter.get();
            row.pad_each(side, 0.0, side + aside.get() as f32, 0.0);
        });
        row
    }));
    let window = window_size(this_window());
    effect(move || gutter.set(if window.get().0 <= 720.0 { 12.0 } else { size::COLUMN_GUTTER }));
    list.stick_to_end().scrollbars(Bars::Never).focus_ring(false).role(Role::Group).label("Messages");
    let under = cx.scroll.under;
    effect(move || {
        list.fade_edges(0.0, 0.0, if under.get() > 0.0 { 2.0 * FADE } else { 0.0 }, 0.0);
    });
    cx.scroll.watch(list);
    let moved = cx.clone();
    list.on_event(move |event| {
        // The reader's own scrolling lets go of what is held in place.
        if matches!(event, Event::Down(_)) {
            moved.scroll.taken_over();
            moved.app.clear_found(&moved.id);
            // What is pressed here begins a selection and goes no further, so the window is told.
            moved.app.pointer_used();
        }
        false
    })
}

/// Where the chat was left, unless the agent is at work on something else already.
fn back(cx: &Cx) -> El {
    let (tab, me) = (cx.tab, cx.clone());
    let shown = memo(move || tab.tab.with(|tab| !tab.running || awaiting_approval(tab)));
    col().child_if(shown, move || {
        let line = return_line::return_line(&me);
        let tall = line.measured();
        let held = col().child(line);
        effect(move || {
            held.pad_each(0.0, if tall.get().1 > 0.0 { GAP } else { 0.0 }, 0.0, 0.0);
        });
        held
    })
}

/// Text going out of focus as it passes under the bar: three steps of blur, each deeper and shorter, and a pool of the ground
/// over the column that fades out on every side.
fn haze(app: App, rise: f32) -> El {
    let whole = rise + 44.0;
    let blur = move |by: f32, short: f32, sharp: f32| {
        let tall = whole - short;
        col().pin(Some(0.0), Some(0.0), Some(0.0), None).h(tall).material(Material { blur: by, tint: Color::CLEAR, saturation: 1.0, refraction: 0.0, rim: 0.0 }).fade_edges(0.0, 0.0, tall * (1.0 - sharp), 0.0)
    };
    let pool = col().fill();
    let wide = pool.measured();
    pool.bg(move || {
        let (ground, width) = (tokens().background, wide.get().0.max(1.0));
        let middle = 0.5 - app.aside_room.get() as f32 / 2.0 / width;
        Fill::radial((middle, 0.0), (size::COLUMN * 0.8 / width, 1.0), &[(0.0, klein_look::fade(ground, 0.82)), (0.56, klein_look::fade(ground, 0.82)), (1.0, ground.a(0.0))])
    });
    col().click_through().pin(Some(0.0), Some(0.0), Some(size::SCROLLBAR), None).h(whole).children([blur(1.5, 0.0, 0.55), blur(5.0, 16.0, 0.5), blur(14.0, 30.0, 0.45), pool])
}

// ---- where there is no conversation yet ----

fn empty(cx: &Cx) -> El {
    #[derive(Clone, Copy, PartialEq, Eq, Hash)]
    enum Now {
        Nothing,
        Waking,
        Failed,
        New,
    }
    let (app, tab, id) = (cx.app, cx.tab, cx.id.clone());
    let now = memo(move || tab.tab.with(|tab| if stored(tab) {
        Now::Nothing
    } else if waking(tab) {
        Now::Waking
    } else if tab.status == TabStatus::Error {
        Now::Failed
    } else {
        Now::New
    }));
    let agent = memo(move || tab.head.with(|tab| tab.provider.clone()));
    let middle = move |gap: f32| {
        let e = col().fill().gap(gap).align(Align::Center).justify(Justify::Center);
        effect(move || {
            let side = size::SCROLLBAR + 24.0;
            e.pad_each(side, 0.0, side + app.aside_room.get() as f32, 90.0);
        });
        e
    };
    col().swap(now, move |now| match now {
        Now::Nothing => col(),
        Now::Waking => middle(10.0).role(Role::Status).live(Say::Polite).children([
            spinner(16.0),
            words(move || starting(agent.get().as_ref().map(provider_label)), Type::UI).color(muted),
        ]),
        Now::Failed => {
            let id = id.clone();
            let why = words(move || tab.head.with(|tab| tab.error.clone()).unwrap_or("Could not start this session.".to_owned()), Type::UI).color(foreground).selectable();
            let held = col().max_w(560.0).scroll().role(Role::Alert).live(Say::Now).child(why);
            let window = window_size(this_window());
            effect(move || {
                held.max_h(window.get().1 * 0.4);
            });
            middle(10.0).children([
                klein_look::icon(icons::TRIANGLE_ALERT, 16.0).color(muted), held,
                Button::new("Try again").size(Size::Sm).icon(icons::ROTATE_CCW, 12.0).on_click(move || app.restart(&id)).el(),
            ])
        }
        // The composer below asks; this only says who's listening.
        Now::New => middle(12.0).children([
            row().swap(agent, |agent: Option<klein_wire::ProviderId>| agent.and_then(|agent| marks::brand_icon(provider_brand(&agent), 20.0)).map_or_else(row, |mark| mark.color(muted).opacity(0.5))),
            words(move || format!("New chat with {}", agent.get().as_ref().map_or("your agent", provider_label)), Type::UI).color(muted),
        ]),
    })
}

fn starting(agent: Option<&str>) -> String {
    format!("Starting {}\u{2026}", agent.unwrap_or("session"))
}

// ---- where the session is over ----

#[derive(Clone, PartialEq)]
enum Foot {
    Removed,
    /// What is being dialled, and what can be done about it.
    Reattaching(String, Option<(&'static str, String)>),
    Expired(String),
    Ended(&'static str, Option<String>),
}

fn footer(cx: &Cx, composed: Signal<bool>) -> El {
    let (app, tab, turns, base, id) = (cx.app, cx.tab, cx.turns, cx.base, cx.id.clone());
    let now = memo(move || {
        let composed = composed.get();
        tab.tab.with(|tab| {
            let server = app.connections.with(|all| all.iter().find(|one| one.id == tab.connection_id).cloned());
            if !composed && !tab.local && server.is_none() {
                return Some(Foot::Removed);
            }
            if !composed && tab.lost.as_ref().is_some_and(|lost| lost.reattaching) {
                let seen = turns.with(|turns| base.with(|base| last_seen(turns.last().map(|turn| &**turn), base))).map(|step| format!(" Last seen: {step}")).unwrap_or_default();
                let line = server.as_ref().map_or("Reconnecting\u{2026}".to_owned(), connection_line);
                return Some(Foot::Reattaching(format!("{line}{seen}"), server.as_ref().and_then(again)));
            }
            if tab.ended && tab.status != TabStatus::Error && tab.expired == Some(true) {
                return Some(Foot::Expired(tab.provider.as_ref().map_or("The agent", provider_label).to_owned()));
            }
            if composed {
                return None;
            }
            let lost = tab.lost.as_ref();
            let removed = lost.is_some_and(|lost| lost.removed == Some(true));
            let what = if removed { "This chat's server was added back." } else if lost.is_some() { "This session stopped unexpectedly." } else { "This session ended." };
            Some(Foot::Ended(what, lost.filter(|lost| !removed && !lost.reason.is_empty()).map(|lost| lost.reason.clone())))
        })
    });
    let line = |s: String| words(s, Type::UI).color(muted);
    col().dynamic(move || {
        let Some(foot) = now.get() else { return vec![] };
        let bar = row().gap(12.0).pad(24.0, 8.0).min_h(44.0).align(Align::Center);
        let restart = |label: &'static str| {
            let id = id.clone();
            Button::new(label).size(Size::Sm).icon(icons::ROTATE_CCW, 12.0).on_click(move || app.restart(&id))
        };
        let said = |e: El| e.min_w(0.0).shrink(1.0).role(Role::Status).live(Say::Polite);
        vec![match foot {
            Foot::Removed => bar.child(said(line("Server removed. Add it again in Settings \u{2192} Machines.".into()))),
            Foot::Reattaching(what, way) => {
                bar.child(spinner(12.0)).child(said(line(what)));
                if let Some((label, server)) = way {
                    bar.child(Button::new(label).size(Size::Sm).on_click(move || if server.is_empty() { app.show_machines(None, None) } else { app.reconnect_server(&server) }).el());
                }
                bar
            }
            Foot::Expired(agent) => bar.child(said(line(format!("{agent} no longer has this session.")))).child(restart("Continue in a new session").tip("The new session is handed the conversation so far").el()),
            Foot::Ended(what, reason) => {
                let all = col().child(line(what.to_owned()));
                if let Some(reason) = reason {
                    all.child(klein_kit::Tip::title(line(reason.clone()).selectable().max_w(560.0).max_lines(2), reason));
                }
                bar.child(said(all)).child(restart("Resume").el())
            }
        }]
    })
}

/// The dial under way needs no second one; a refused token needs a new one, which Machines takes.
fn again(server: &ConnectionInfo) -> Option<(&'static str, String)> {
    match server.status {
        ConnectionStatus::Blocked => Some(("Open Machines", String::new())),
        ConnectionStatus::Connecting | ConnectionStatus::Connected => None,
        _ => Some(("Reconnect now", server.id.clone())),
    }
}

/// Says each change once. Reading out a reply as it streams would drown out whoever types.
fn announce(cx: &Cx, active: Signal<bool>) -> El {
    let (app, tab) = (cx.app, cx.tab);
    let now = memo(move || {
        if !active.get() {
            return String::new();
        }
        tab.tab.with(|tab| {
            if stored(tab) && waking(tab) {
                return starting(tab.provider.as_ref().map(provider_label));
            }
            let offline = !tab.local && app.connections.with(|all| all.iter().any(|one| one.id == tab.connection_id && one.status != ConnectionStatus::Connected));
            if tab.status != TabStatus::Live || tab.ended || offline {
                return String::new();
            }
            let meta = tab.items.meta();
            if let Some(card) = meta.pending_permission.as_ref().and_then(|item| item.permission()) {
                use klein_wire::{ComputerPrompt, ServicePrompt};
                return match &card.computer {
                    Some(ComputerPrompt::Screen(_) | ComputerPrompt::ServicePrompt(ServicePrompt::Handoff(_))) => "Waiting for you to take over",
                    _ if card.request.kind == PermissionKind::Question => "Waiting for your answer",
                    _ => "Waiting for your approval",
                }.to_owned();
            }
            if tab.running {
                return "Agent working".to_owned();
            }
            if !tab.items.iter().any(|item| item.user().is_some()) {
                return String::new();
            }
            use klein_model::timeline::TurnEnd;
            match meta.last_turn_end {
                TurnEnd::Failed => "Turn failed",
                TurnEnd::Stopped => "Turn stopped",
                TurnEnd::Done => "Turn complete",
            }.to_owned()
        })
    });
    col().pin(Some(0.0), Some(0.0), None, None).size(1.0, 1.0).clip().click_through().role(Role::Status).live(Say::Polite).child(text(now).color(Color::CLEAR).one_line())
}

// ---- keys, and following ----

fn answer_keys(cx: &Cx, all: El, active: Signal<bool>) -> Answers {
    let shown = Rc::new(Cell::new(Instant::now()));
    let at = shown.clone();
    effect(move || if active.get() { at.set(Instant::now()) });
    let (me, app, id) = (cx.clone(), cx.app, cx.id.clone());
    let answers: Answers = Rc::new(move |key| {
        if !active.peek() || !is_chord(key) {
            return false;
        }
        let Some(card) = me.facts.with_untracked(|facts| facts.chorded.clone()) else { return false };
        let request = me.tab.items.with_untracked(|items| items.meta().pending_permission.as_ref().and_then(|item| item.permission()).filter(|one| one.id == card).map(|one| (one.request.id.clone(), one.request.requires_user_interaction != Some(true))));
        let Some((request, scoped)) = request else { return false };
        // A held chord must not run on into the next card.
        if key.repeat || key.mods.shift && !scoped {
            return key.repeat;
        }
        // The same chord sends a message and comes here: pressed twice, it must not allow a request nobody has read.
        if shown.get().elapsed() >= JUST_SHOWN {
            drop(app.respond_permission(&me.id, &request, true, if key.mods.shift { Scoped::Session } else { Scoped::Once }, None));
        }
        true
    });
    CHATS.with_borrow_mut(|chats| chats.insert(id.to_string(), answers.clone()));
    on_cleanup(move || _ = CHATS.try_with(|chats| chats.borrow_mut().remove(&*id)));
    let own = answers.clone();
    all.on_key(move |key| own(key));
    answers
}

fn follow(cx: &Cx, active: Signal<bool>, thread: Signal<Option<El>>) {
    let (app, tab) = (cx.app, cx.tab);
    // A reopened chat goes back to where it was being read, once its history is there to scroll.
    let asked = tab.head.with_untracked(|tab| tab.reopened.as_ref().and_then(|view| view.scroll.clone())).filter(|scroll| !scroll.pinned);
    let left = Rc::new(RefCell::new(asked));
    let me = cx.clone();
    if left.borrow().is_some() {
        me.scroll.let_go();
    }
    let (to, arrived) = (left.clone(), signal(None::<(El, f32)>));
    effect(move || {
        let Some(list) = thread.get() else { return };
        let (view, all) = (list.measured().get().1, list.content_size().get().1);
        let live = tab.head.with(|tab| tab.status == TabStatus::Live);
        if !active.get() || view <= 0.0 {
            return;
        }
        let Some(target) = to.borrow().as_ref().map(|scroll| scroll.top as f32) else { return };
        let end = (all - view).max(0.0);
        list.scroll_to(None, Some(target.min(end)), false);
        if end >= target || live {
            to.borrow_mut().take();
            arrived.set(Some((list, target)));
        }
    });
    // A new list that sticks to its end goes back there with each layout until it is seen to go up, so it goes a little too
    // far down first. In an effect of its own, which the sizes do not run again.
    effect(move || {
        let Some((list, target)) = arrived.get() else { return };
        let tries = Cell::new(0);
        on_frame(move |_| {
            let to = target.min((list.content_size().peek().1 - list.measured().peek().1).max(0.0));
            tries.set(tries.get() + 1);
            if (list.scroll_position().1 - to).abs() > 1.0 && tries.get() < 8 {
                list.scroll_to(None, Some(to + if tries.get() % 2 == 1 { 4.0 } else { 0.0 }), false);
            } else if tries.get() > 2 {
                arrived.set(None);
            }
        });
    });
    let (me, id) = (cx.clone(), cx.id.clone());
    app.register_scroll(&id, Some(Rc::new(move || {
        if let Some(scroll) = &*left.borrow() {
            return scroll.clone();
        }
        let top = me.scroll.list().map_or(0.0, |list| list.scroll_position().1);
        ReopenedViewScroll { top: f64::from(top), pinned: me.scroll.following.peek() }
    })));
    on_cleanup(move || app.register_scroll(&id, None));
    // A new request while the reader is further up: bring it into view without moving the keyboard.
    let pending = memo(move || tab.items.with(|items| items.meta().pending_permission.as_ref().map(|item| item.id().to_owned())));
    let (me, first) = (cx.clone(), Cell::new(true));
    effect(move || {
        let id = pending.get();
        let (Some(id), true) = (id, active.get()) else { return first.set(false) };
        if first.replace(false) || me.scroll.following.peek() || tab.head.with_untracked(|tab| tab.found.is_some()) {
            return;
        }
        let at = me.turns.with_untracked(|turns| turns.iter().rposition(|turn| turn_has_open_permission(turn)));
        me.scroll.show(at.map(|at| at + 1), { let me = me.clone(); move || me.marked(&id) });
    });
    // What other parts of the window ask to see.
    let (me, id) = (cx.clone(), cx.id.clone());
    let done = Cell::new(app.reveal_request.with_untracked(|asked| asked.as_ref().map_or(0, |asked| asked.nonce)));
    effect(move || {
        let Some(asked) = app.reveal_request.get().filter(|asked| *asked.tab_id == *id && asked.nonce != done.get()) else { return };
        done.set(asked.nonce);
        untrack(|| me.show(&RevealRequest { chain: vec![], segment: asked.text.clone(), start: 0, length: 0 }, true));
    });
    let (me, id) = (cx.clone(), cx.id.clone());
    let done = Cell::new(app.agent_nudge.with_untracked(|asked| asked.as_ref().map_or(0, |asked| asked.nonce)));
    effect(move || {
        let Some(asked) = app.agent_nudge.get().filter(|asked| *asked.tab_id == *id && asked.nonce != done.get()) else { return };
        done.set(asked.nonce);
        untrack(|| {
            let turns: Vec<_> = me.turns.peek().iter().map(|turn| turn.0.clone()).collect();
            if let Some(entry) = klein_model::agents::list_agents(&turns).iter().find(|entry| entry.row().id() == asked.text) {
                me.show_entry(entry);
            }
        });
    });
    let (me, id) = (cx.clone(), cx.id.clone());
    let done = Cell::new(app.quote_nudge.with_untracked(|asked| asked.as_ref().map_or(0, |asked| asked.nonce)));
    effect(move || if app.quote_nudge.with(|asked| asked.as_ref().is_some_and(|asked| *asked.tab_id == *id && done.replace(asked.nonce) != asked.nonce)) {
        untrack(|| me.scroll.to_end(false));
    });
}

/// The way back to the end, or to the approval that waits short of it.
fn jump(cx: &Cx) -> El {
    let (me, tab) = (cx.clone(), cx.tab);
    let waits = memo(move || tab.items.with(|items| items.meta().pending_permission.as_ref().and_then(|item| item.permission()).map(|card| (card.id.clone(), card.request.kind == PermissionKind::Question))));
    let (under, aside) = (cx.scroll.under, cx.app.aside_room);
    let list = cx.scroll.list();
    // The unanswered approval below what the reader can see, if there is one.
    let below = memo(move || {
        let (id, question) = waits.get()?;
        let list = list?;
        _ = list.scrolled().get();
        let view = list.bounds();
        // One that is not drawn is further down than the reader, who would have been brought to it otherwise.
        let hidden = me.marked(&id).is_none_or(|card| card.bounds().y + 4.0 > view.y + view.h);
        hidden.then_some((id, question))
    });
    let el = row().align(Align::Center).gap(6.0).h(30.0).pad_each(12.0, 0.0, 14.0, 0.0).unselectable();
    let feel = klein_kit::Feel::of(el, signal(false));
    let called = memo(move || match below.get() {
        Some((_, true)) => "Needs an answer",
        Some(_) => "Needs approval",
        None => "Jump to latest",
    });
    let ink = soft(move || if below.with(Option::is_some) { tokens().amber } else if feel.hover() { foreground() } else { tokens().secondary });
    let cx = cx.clone();
    el.frosted(FROST, 15.0, move |tokens| if feel.hover() { tokens.exact.foreground.mix(0.06, tokens.exact.popover).into() } else { tokens.glass }).cast(|tokens| tokens.popover_shadow);
    el.child(row().swap(memo(move || below.with(Option::is_some)), move |below| klein_look::icon(if below { icons::SHIELD_QUESTION } else { icons::ARROW_DOWN }, 14.0).color(ink)));
    el.child(words(move || called.get().to_owned(), LINE_META).color(ink).one_line());
    el.role(Role::Button).label(move || called.get().to_owned()).on_click(move || {
        let waits = below.peek();
        let by_key = el.is_focused();
        if let Some((id, _)) = waits {
            let at = cx.turns.with_untracked(|turns| turns.iter().rposition(|turn| turn_has_open_permission(turn)));
            let me = cx.clone();
            return cx.scroll.bring(at.map(|at| at + 1), move || me.marked(&id));
        }
        cx.scroll.to_end(true);
        // The button goes away once following: the keyboard lands in the composer rather than nowhere.
        if by_key {
            cx.app.focus_composer.update(|asked| *asked += 1);
        }
    }).outline(15.0, 1.0, move || feel.key()).play(EASE.from(Motion::NONE.opacity(0.0).up(4.0), BASE));
    let held = row().justify(Justify::Center).pin(Some(0.0), None, Some(0.0), Some(0.0)).child(el);
    effect(move || {
        held.pad_each(0.0, 0.0, aside.get() as f32, under.get() + 12.0);
    });
    held
}
