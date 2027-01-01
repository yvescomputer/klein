//! Side questions about a chat, in a small window over it that can be dragged anywhere in the pane. The questions go to a
//! copy of the chat: the chat goes on, and never sees them. Closing ends the copy.

use std::cell::Cell;
use std::rc::Rc;
use std::time::Duration;

use hayai::*;
use klein_app::{App, Nudge, Side, SidePhase};
use klein_kit::{Appearance, Bar, Button, CopyButton, SendButton, Size, TextField, Tip, Variant, beside_bars, scrollbar, spinner};
use klein_look::icons;
use klein_look::motion::{BASE, EASE};
use klein_look::surface::{Surfaces, popover_surface};
use klein_look::{Tokens, Type, size, tokens, words};
use klein_model::item_words::{SideTurn, side_turns};
use klein_model::items::{Item, TimelineItem};
use klein_model::shared::ipc::provider_label;
use klein_model::side_chat_place::{SIDE_MARGIN, SidePlace, clamp_place};
use klein_prose::{Hooks, Look, markdown};

use crate::parts::*;

/// How near the end still counts as at it, for following new output.
const FOLLOW_SLACK: f32 = 24.0;
/// The question field grows up to this; then it scrolls.
const HIGHEST: f32 = 132.0;
const QUESTION: Type = Type::new(size::TEXT_UI, 20.0).body();
const EMPTY: Type = Type::new(size::TEXT_UI, size::TEXT_UI * 1.55).body();
const KNOWS: Type = Type::new(size::TEXT_META, size::TEXT_META * 1.55).body();
const ANSWER: Look = Look::REPLY;

/// What the transcript around a side chat does for it.
#[derive(Clone)]
pub struct SideHooks {
    /// Draws the steps an agent takes, as in the transcript. The signal says whether it is still at them.
    pub steps: Rc<dyn Fn(Signal<Vec<Item>>, Signal<bool>) -> El>,
    /// Quotes an answer in the chat's own composer.
    pub quote: Rc<dyn Fn(&str)>,
    /// What links and code in the answers can do.
    pub prose: Hooks,
}

/// Lets a side chat open over `pane`, the part of the window the chat `tab_id` is in, whenever one is asked for.
pub fn side_chat(app: App, tab_id: &str, pane: El, hooks: SideHooks) {
    let (open, request) = (signal(None::<u64>), signal(None::<Nudge>));
    let tab_id = tab_id.to_owned();
    let asked = Cell::new(app.side_nudge.with_peek(|nudge| nudge.as_ref().map(|nudge| nudge.nonce)));
    let own = tab_id.clone();
    effect(move || {
        let Some(nudge) = app.side_nudge.get().filter(|nudge| nudge.tab_id == own) else { return };
        if asked.replace(Some(nudge.nonce)) == Some(nudge.nonce) {
            return;
        }
        untrack(|| {
            if open.peek().is_none() {
                open.set(Some(nudge.nonce));
            }
            request.set(Some(nudge));
        });
    });
    let chat_id = {
        let tab = app.tab_signals(&tab_id).map(|signals| signals.head);
        memo(move || tab.and_then(|tab| tab.with(|tab| tab.chat_id.clone())))
    };
    let shown = move || open.get().zip(chat_id.get()).into_iter().collect::<Vec<_>>();
    // It is as large as the pane, to know how much room there is; the pointer goes through it.
    let ruler = col().fill().no_pointer();
    let room = ruler.measured();
    pane.child(ruler);
    pane.each(shown, Clone::clone, move |shown| {
        let (_, chat_id) = shown.peek();
        let provider = app.tab_now(&tab_id).and_then(|tab| tab.provider.clone());
        let provider = provider.map_or(String::new(), |provider| provider_label(&provider).to_owned());
        window(app, app.open_side(&chat_id), provider, room, request, hooks.clone(), move || {
            request.set(None);
            open.set(None);
        })
    });
}

/// Something in a turn's work still going: the answer's not stalled on it.
fn is_live(item: &Item) -> bool {
    match &**item {
        TimelineItem::Tool(tool) => tool.status.as_str() == "running",
        TimelineItem::Reasoning(item) => item.streaming,
        TimelineItem::Assistant(item) => item.streaming,
        TimelineItem::Subagent(item) => item.status.as_str() == "running",
        _ => false,
    }
}

/// The parts of the thread from the top, with what tells them apart.
#[derive(Clone, PartialEq, Eq, Hash)]
enum Part {
    Empty,
    Turn(usize, String),
    Status(bool),
    Later(usize, String),
    Failed(String),
    Ended,
}

fn window(
    app: App,
    side: Side,
    provider: String,
    room: Signal<(f32, f32)>,
    request: Signal<Option<Nudge>>,
    hooks: SideHooks,
    close: impl Fn() + Clone + 'static,
) -> El {
    let (phase, items, running, later) = (side.phase(), side.items(), side.running(), side.later());
    let draft = signal(String::new());
    let empty_draft = memo(move || draft.with(|draft| draft.trim().is_empty()));
    let turns = memo(move || items.with(|items| side_turns(items)));
    let following = Rc::new(Cell::new(true));
    let ask = {
        let (side, following) = (side.clone(), following.clone());
        move |text: &str| {
            following.set(true);
            side.ask(text);
        }
    };

    // ---- asking ----
    let field = TextField::area(draft, 1)
        .inline()
        .typed(Type::new(size::TEXT_UI, size::TEXT_UI * 1.5).body())
        .label("Side question")
        .hint(move || if turns.with(Vec::is_empty) { "Ask a side question\u{2026}".to_owned() } else { "Ask a follow-up\u{2026}".to_owned() })
        .el();
    field.pad(0.0, 4.0).grow().min_w(0.0);
    effect(move || {
        room.get();
        field.max_h(HIGHEST);
    });
    let asker = ask.clone();
    let send = move || {
        if !empty_draft.peek() {
            asker(&draft.peek());
            draft.set(String::new());
        }
    };
    let sender = send.clone();
    field.on_key(move |event| {
        // While an answer comes, the next question waits its turn.
        let enter = event.down && event.key == Key::Enter && !event.mods.shift;
        if enter {
            sender();
        }
        enter
    });
    // A question that came with the request goes at once; the field takes the keys after the one that asked is done with.
    let asker = ask;
    effect(move || {
        let Some(nudge) = request.get() else { return };
        untrack(|| {
            if !nudge.text.trim().is_empty() {
                asker(&nudge.text);
            }
            let there = here();
            after(Duration::ZERO, move || {
                if there.get() {
                    field.focus();
                }
            });
        });
    });

    // ---- its head ----
    let agent = if provider.is_empty() { "The agent".to_owned() } else { provider.clone() };
    let knows = memo(move || match phase.get() {
        SidePhase::Starting => "Starting a copy of this chat\u{2026}".to_owned(),
        SidePhase::Ready { native: false } => format!("{agent} sees the messages only. Tool output is excluded."),
        _ => format!("{agent} has a copy of the full chat."),
    });
    let fresh = memo(move || items.with(|items| items.is_empty()) && !phase.with(|phase| matches!(phase, SidePhase::Failed(_) | SidePhase::Ended)));
    let over = {
        let side = side.clone();
        move || {
            side.start_over();
            draft.set(String::new());
            field.focus();
        }
    };
    let grip = row().grow().min_w(0.0).align(Align::Center).gap(8.0).pad_each(16.0, 0.0, 0.0, 0.0).unselectable().title("Drag to move").children([
        klein_look::icon(icons::MESSAGE_CIRCLE_QUESTION, 14.0).color(muted).shrink(0.0),
        words("Side chat", ROW.weight(size::MEDIUM)).color(foreground).one_line().shrink(0.0),
        row().shrink(1.0).min_w(0.0).child(words(provider, SMALL).color(muted).one_line()),
    ]);
    let closer = close.clone();
    let head = row().shrink(0.0).h(44.0).gap(8.0).align(Align::Stretch).pad_each(0.0, 0.0, 8.0, 0.0).children([
        grip,
        row().shrink(0.0).align(Align::Center).gap(8.0).children([
            icon_button("New side chat", icons::SQUARE_PEN, 14.0).size(Size::Sm).disabled(fresh).on_click(over).el(),
            icon_button("Close side chat", icons::X, 14.0)
                .size(Size::Sm)
                .tip(move || if running.get() { "Close".to_owned() } else { "Close (Esc)".to_owned() })
                .on_click(closer)
                .el(),
        ]),
    ]);

    // ---- the thread ----
    let parts = move || {
        let phase = phase.get();
        let starting = phase == SidePhase::Starting;
        let mut parts = vec![];
        turns.with(|turns| {
            if turns.is_empty() {
                parts.push(Part::Empty);
            }
            for (at, turn) in turns.iter().enumerate() {
                let id = turn.question().map(|question| question.id.clone()).or_else(|| turn.work.first().map(|item| item.id().to_owned()));
                parts.push(Part::Turn(at, id.unwrap_or_default()));
            }
            let thinking = running.get()
                && turns.last().is_some_and(|last| !last.answer().is_some_and(|answer| answer.streaming) && !last.work.iter().any(is_live));
            if thinking || (starting && !turns.is_empty()) {
                parts.push(Part::Status(starting));
            }
        });
        later.with(|later| parts.extend(later.iter().enumerate().map(|(at, question)| Part::Later(at, question.clone()))));
        match phase {
            SidePhase::Failed(why) => parts.push(Part::Failed(why)),
            SidePhase::Ended => parts.push(Part::Ended),
            _ => {}
        }
        parts
    };
    let (own, hooked) = (side.clone(), hooks);
    let thread = col().gap(16.0).pad_each(16.0, 4.0, 16.0, 8.0).each(parts, Clone::clone, move |part| match part.peek() {
        Part::Empty => col().gap(6.0).pad_each(0.0, 0.0, 0.0, 6.0).children([
            words("Ask without interrupting the main chat. Questions stay here.", EMPTY).color(muted),
            words(knows, KNOWS).color(muted),
        ]),
        Part::Turn(at, _) => turn_shown(turns, at, running, &hooked),
        Part::Status(starting) => {
            let said = if starting { "Starting a copy of this chat\u{2026}" } else { "Thinking\u{2026}" };
            row().align(Align::Center).gap(6.0).role(Role::Status).live(Say::Polite).label(said)
                .children([spinner(12.0).color(muted), words(said, SMALL).color(muted)])
        }
        Part::Later(at, question) => row().align(Align::Center).justify(Justify::End).gap(2.0).children([
            row().shrink(1.0).min_w(0.0).justify(Justify::End).opacity(0.55).child(question_shown(&question)),
            icon_button("Don't ask this", icons::X, 12.0)
                .size(Size::Sm)
                .on_click(move || later.update(|later| if at < later.len() { _ = later.remove(at) }))
                .el(),
        ]),
        Part::Failed(why) => {
            let side = own.clone();
            row().wrap().align(Align::Center).gap(8.0).role(Role::Alert).live(Say::Now).label(why.clone()).children([
                row().shrink(1.0).selectable().role(Role::Paragraph).child(words(why, QUESTION).color(muted).shrink(1.0)),
                Button::new("Try again").size(Size::Sm).icon(icons::ROTATE_CCW, 12.0).on_click(move || side.try_again()).el(),
            ])
        }
        Part::Ended => {
            let said = "Ask another question to start a new side chat.";
            row().role(Role::Status).live(Say::Polite).label(said).child(words(said, QUESTION).color(muted).shrink(1.0))
        }
    });
    let view = col().scroll().scrollbars(Bars::Never).focus_ring(false).shrink(1.0).min_h(0.0).child(thread);
    let (at, size, all) = (view.scrolled(), view.measured(), view.content_size());
    let follows = following.clone();
    effect(move || {
        let at = at.get().1;
        // Only a scroll says where it is: new lines must not count as having left the end.
        untrack(|| follows.set(all.peek().1 - at - size.peek().1 <= FOLLOW_SLACK));
    });
    effect(move || {
        let end = all.get().1 - size.get().1;
        if following.get() && end > 0.0 {
            untrack(|| view.scroll_to(None, Some(end), false));
        }
    });
    let body = col().shrink(1.0).min_h(0.0).children([beside_bars(view, Bar::PAGE), scrollbar(view, Bar::PAGE)]);

    let (sender, stopper) = (send, side.clone());
    let button = SendButton::new()
        .compact()
        .stop(running)
        .name(move || if running.get() { "Stop".to_owned() } else { "Ask".to_owned() })
        .tip(move || if running.get() { "Stop".to_owned() } else { "Ask".to_owned() })
        .disabled(memo(move || !running.get() && empty_draft.get()))
        .on_click(move || if running.peek() { stopper.stop() } else { sender() })
        .el();
    let line = col().h(1.0).shrink(0.0).bg(|| tokens().hairline);
    let foot = row().shrink(0.0).align(Align::End).gap(8.0).pad_each(16.0, 10.0, 10.0, 10.0).children([field, button]);

    // ---- where it is ----
    let inside = col().shrink(1.0).min_h(0.0).radius(size::RADIUS_XL).clip().children([head, body, line, foot]);
    let lifted = |t: &Tokens| [Shadow { color: t.border, x: 0.0, y: 0.0, blur: 0.0, spread: 1.0 }, t.elevation_4[0], t.elevation_4[1]];
    let window = popover_surface(size::RADIUS_XL).cast(lifted).z(20).role(Role::Dialog).label("Side chat").child(inside);
    let own_size = window.measured();
    let place = signal(app.side_place());
    let wide = |(w, h): (f32, f32)| (f64::from(w), f64::from(h));
    let fit = move |wanted: SidePlace| clamp_place(wanted, wide(own_size.get()), wide(room.get()));
    // The pane changes its size, or the side chat grows as answers come in.
    effect(move || {
        if room.get().0 > 0.0 && own_size.get().0 > 0.0 {
            let now = place.get();
            let next = fit(now);
            if next != now {
                untrack(|| place.set(next));
            }
        }
    });
    effect(move || {
        let ((w, h), place) = (room.get(), place.get());
        if w > 0.0 {
            window.w((w - 2.0 * SIDE_MARGIN as f32).clamp(0.0, 400.0));
            inside.max_h((h - 2.0 * SIDE_MARGIN as f32).clamp(0.0, 560.0));
        }
        window.pin(None, Some(place.top as f32), Some(place.right as f32), None);
    });
    let (from, held) = (Cell::new(SidePlace { right: 0.0, top: 0.0 }), signal(false));
    effect(move || _ = grip.cursor(if held.get() { Cursor::Grabbing } else { Cursor::Grab }));
    grip.on_drag(Axis::Both, move |drag| match drag.phase {
        Phase::Start => {
            from.set(place.peek());
            held.set(true);
        }
        Phase::Move => {
            let from = from.get();
            place.set(untrack(|| fit(SidePlace { right: from.right - f64::from(drag.dx), top: from.top + f64::from(drag.dy) })));
        }
        Phase::End | Phase::Cancel => {
            held.set(false);
            app.keep_side_place(&place.peek());
        }
    });
    if !reduced_motion() {
        window.play(EASE.from(Motion::NONE.opacity(0.0).scale(0.985).at(0.0, -4.0), BASE));
    }
    window.on_key(move |event| {
        // Closing ends the copy, so not while it answers, nor over a typed question.
        let leave = event.down && event.key == Key::Escape && !running.peek() && empty_draft.peek();
        if leave {
            close();
        }
        leave
    })
}

/// The question, set like the chat's own prompts, a size down.
fn question_shown(text: &str) -> El {
    row()
        .max_w(Len::Part(0.88))
        .radius(size::RADIUS_LG)
        .bg(|| tokens().message_surface)
        .pad(12.0, 6.0)
        .selectable()
        .role(Role::Paragraph)
        .child(words(text.to_owned(), QUESTION).color(foreground).shrink(1.0))
}

fn turn_shown(turns: Signal<Vec<SideTurn>>, at: usize, running: Signal<bool>, hooks: &SideHooks) -> El {
    let settled = memo(move || !(running.get() && turns.with(|turns| turns.len() == at + 1)));
    let question = turns.with_peek(|turns| turns.get(at).and_then(|turn| turn.question().map(|question| question.text.clone())));
    let work = memo(move || turns.with(|turns| turns.get(at).map_or(vec![], |turn| turn.work.clone())));
    let text = memo(move || turns.with(|turns| turns.get(at).and_then(SideTurn::answer).map_or(String::new(), |answer| answer.text.clone())));
    let streaming = memo(move || turns.with(|turns| turns.get(at).and_then(SideTurn::answer).is_some_and(|answer| answer.streaming)));
    let answered = memo(move || turns.with(|turns| turns.get(at).is_some_and(|turn| turn.answer().is_some())));
    let parts = move || {
        let mut parts = vec![];
        if question.is_some() {
            parts.push(0);
        }
        if !work.with(Vec::is_empty) {
            parts.push(1);
        }
        if answered.get() {
            parts.push(2);
        }
        parts
    };
    let asked = turns.with_peek(|turns| turns.get(at).and_then(|turn| turn.question().map(|question| question.text.clone()))).unwrap_or_default();
    let hooks = hooks.clone();
    col().gap(8.0).min_w(0.0).each(parts, |part| *part, move |part| match part.peek() {
        0 => row().justify(Justify::End).child(question_shown(&asked)),
        1 => (hooks.steps)(work, memo(move || !settled.get())),
        _ => {
            let quote = hooks.quote.clone();
            let done = memo(move || settled.get() && !streaming.get() && !text.with(String::is_empty));
            col()
                .child(col().selectable().label("Answer").child(markdown(move || text.with(|text| Rc::from(text.as_str())), move || streaming.get(), ANSWER, hooks.prose.clone())))
                .child_if(done, move || {
                    let quote = quote.clone();
                    row().align(Align::Center).gap(2.0).pad_each(0.0, 4.0, 0.0, 0.0).offset((-4.0, 0.0)).children([
                        CopyButton::new("Copy answer", move || Some(text.peek())).size(Size::Sm).appearance(Appearance::Icon).el(),
                        Button::new("Quote in chat")
                            .size(Size::Sm)
                            .variant(Variant::Ghost)
                            .icon(icons::QUOTE, 12.0)
                            .tip("Quote in the chat's message")
                            .on_click(move || quote(&text.peek()))
                            .el(),
                    ])
                })
        }
    })
}
