//! A subagent, a background command or a started thread, drawn like the tool rows around it.

use hayai::*;
use klein_kit::{IconButton, OrbState, Size, orb};
use klein_look::{Type, icons, marks, parted, size, tokens, words};
use klein_model::{attention::Attention, item_words::{self, Tone}, reveal, shared::ipc::provider_label, workgroups::subagent_summary};
use klein_prose::Look;
use klein_wire::{RunStatus, TimelineItemSubagentAgentKind};
use std::rc::Rc;

use crate::{bits::*, cx::{Cx, It}, message::prose, work};

/// What the line says, which is less than what there is, so that a step more redraws nothing but the step.
#[derive(Clone, PartialEq, Default)]
struct Line {
    name: String,
    task: Option<String>,
    running: bool,
    failed: bool,
    canceled: bool,
    needs: Option<Attention>,
    state: Option<(&'static str, Tone)>,
    orb: Option<OrbState>,
    icon: &'static str,
    /// A Klein thread: its chat, the brand of its model, and who makes that.
    chat: Option<(String, &'static str, String)>,
    shell: bool,
    model: Option<String>,
}

pub(crate) fn subagent(cx: &Cx, row: Signal<It>) -> El {
    let id = row.peek().id().to_owned();
    let open = cx.open.get(&reveal::agent(&id), false);
    let app = cx.app;
    let line = memo(move || row.with(|item| {
        let Some(item) = item.subagent() else { return Line::default() };
        let running = item.status == RunStatus::Running;
        let chat = item.chat.as_ref().filter(|_| item.agent_kind == Some(TimelineItemSubagentAgentKind::Thread));
        let needs = chat.filter(|_| running).and_then(|chat| app.thread_attention.with(|all| all.iter().find(|one| one.0 == chat.id).map(|one| one.1))).and_then(|kind| match kind {
            "approval" => Some(Attention::Approval),
            "question" => Some(Attention::Question),
            _ => None,
        });
        Line {
            name: item_words::subagent_label(item).to_owned(),
            task: item.task.clone().filter(|task| !task.is_empty()),
            running,
            failed: item.status == RunStatus::Error,
            canceled: item.status == RunStatus::Canceled,
            needs,
            state: item_words::subagent_state(item, needs),
            orb: (running && needs.is_none()).then(|| item_words::current_activity(item).and_then(|now| now.tool_kind).map_or(klein_kit::orb::REASONING, |kind| OrbState::of_tool(kind.as_str()))),
            icon: item_words::subagent_icon(item),
            chat: chat.map(|chat| (chat.id.clone(), item_words::model_brand(&chat.provider, chat.model.as_deref()), provider_label(&chat.provider).to_owned())),
            shell: item.agent_kind == Some(TimelineItemSubagentAgentKind::Shell),
            model: chat.map(|chat| chat.model.clone().unwrap_or_else(|| provider_label(&chat.provider).to_owned())),
        }
    }));
    // The report, and the message it repeats, which the steps then leave out.
    let report = memo(move || row.with(|item| {
        let item = item.subagent().filter(|item| item.status != RunStatus::Running)?;
        subagent_summary(item).map(|report| (Rc::<str>::from(report.text), report.from.map(str::to_owned)))
    }));
    let steps = move || {
        let without = report.with(|report| report.as_ref().and_then(|report| report.1.clone()));
        row.with(|item| item.subagent().map(|item| item.items.iter().filter(|step| Some(step.id()) != without.as_deref()).cloned().collect::<Vec<_>>()).unwrap_or_default())
    };
    let any = memo(move || {
        let from = report.with(|report| report.as_ref().is_some_and(|report| report.1.is_some()));
        row.with(|item| item.subagent().map_or(0, |item| item.items.len())) > from as usize
    });
    let truncated = signal(false);
    let opens = memo(move || any.get() || report.with(Option::is_some) || truncated.get());
    let clock = seconds(move || line.with(|line| line.running));
    let meta = memo(move || {
        let now = clock.get();
        line.with(|line| row.with(|item| item.subagent().map(|item| item_words::agent_meta(item, now, line.model.as_deref())).unwrap_or_default()))
    });
    let button = self::line(true, move || !opens.get(), move || open.update(|open| *open = !*open), |feel, ink| {
        let mark = memo(move || line.with(|line| (line.orb, line.needs, line.chat.as_ref().map(|chat| (chat.1, chat.2.clone())), line.icon)));
        let sign = row_().size(14.0, 14.0).shrink(0.0).dynamic(move || {
            let (spinning, needs, chat, icon) = mark.get();
            vec![match (spinning, needs, chat) {
                (Some(state), ..) => orb(state, false),
                (_, Some(needs), _) => klein_look::icon(if needs == Attention::Question { icons::MESSAGE_CIRCLE_QUESTION } else { icons::SHIELD_QUESTION }, 14.0).color(|| tokens().amber),
                (.., Some((brand, by))) => marks::brand_icon(brand, 14.0).unwrap_or_else(|| glyph(icons::BOT)).title(by),
                _ => klein_look::icon(icons::by_name(icon).unwrap_or(icons::BOT), 14.0).color(move || if line.with(|line| line.failed) { tokens().rose } else { muted() }),
            }]
        });
        let task = cx.mark(&format!("{id}:task"), sought(move || line.with(|line| line.task.clone().unwrap_or_default()), LINE, true, move || ink.get())).shrink(1.0).visible(move || line.with(|line| line.task.is_some()));
        // As long as it would be with all the room there is.
        let natural = words(move || line.with(|line| line.task.clone().unwrap_or_default()), LINE).one_line().opacity(0.0);
        let (has, wants) = (task.measured(), natural.measured());
        effect(move || truncated.set(line.with(|line| line.task.is_some()) && has.get().0 > 0.0 && wants.get().0 > has.get().0 + 1.0));
        let ruler = row_().pin(Some(0.0), Some(0.0), None, None).size(0.0, 0.0).clip().click_through().child(col().pin(Some(0.0), Some(0.0), None, None).w(20_000.0).align(Align::Start).child(natural));
        effect(move || {
            ruler.semantics(|s| s.hidden = true);
        });
        let facts = row_().min_w(0.0).max_w(Len::Part(0.5)).swap(meta, move |meta: Vec<String>| parted(meta.iter().map(String::as_str), (" ", 10.0), LINE.tabular(), move || ink.get())).visible(move || meta.with(|meta| !meta.is_empty()));
        vec![
            sign,
            row_().gap(8.0).min_w(0.0).shrink(1.0).opacity(move || if line.with(|line| line.canceled) { 0.6 } else { 1.0 }).children([
                alive(move || line.with(|line| line.orb.is_some()), move || line.with(|line| line.name.clone()), LINE, ink).shrink(0.0),
                task, facts,
            ]),
            words(move || line.with(|line| line.state.map_or("", |state| state.0).to_owned()), LINE).one_line().shrink(0.0).visible(move || line.with(|line| line.state.is_some())).color(move || match line.with(|line| line.state) {
                Some((_, Tone::Warning)) => tokens().amber,
                Some((_, Tone::Error)) => tokens().rose,
                _ => ink.get(),
            }),
            row_().shrink(0.0).child_if(opens, move || caret(feel, open, true, true)),
            ruler,
        ]
    });
    work::unfolds(button, opens, open);
    button.title(move || line.with(|line| line.task.clone().unwrap_or_default())).grow();
    let thread = memo(move || line.with(|line| line.chat.as_ref().map(|chat| chat.0.clone())));
    let way = row_().shrink(0.0).child_if(move || thread.with(Option::is_some), move || {
        let waits = move || line.with(|line| line.needs.is_some());
        let button = IconButton::painted("Open the thread", move |ink| klein_look::icon(icons::ARROW_UP_RIGHT, 14.0).color(move || if waits() { tokens().amber } else { ink.get() })).size(Size::Sm).tip("Open the thread")
            .on_click(move || if let Some(chat) = thread.peek() { app.open_chat_id(&chat) }).el();
        row_().pad_each(2.0, 0.0, 0.0, 0.0).child(button.describe(move || line.with(|line| line.name.clone())))
    });
    let flash = cx.flash;
    let mine = id.clone();
    effect(move || if flash.with(|flash| flash.as_ref() == Some(&mine)) {
        button.child(col().click_through().fill().radius(size::RADIUS_SM).bg(|| tokens().selected).play(Keys::from(Motion::NONE).to(1.2, Motion::NONE.opacity(0.0))));
    });
    let (me, mine) = (cx.clone(), id.clone());
    let body = move || {
        let all = col().gap(8.0).pad_each(0.0, 4.0, 0.0, 8.0);
        all.child_if(truncated, move || {
            let shell = line.with(|line| line.shell);
            words(move || line.with(|line| line.task.clone().unwrap_or_default()), if shell { Type::new(size::TEXT_META, 21.0).body().mono() } else { Type::new(size::TEXT_UI, 21.0).body() }).color(muted)
        });
        let (cx, name) = (me.clone(), mine.clone());
        all.child_if(move || report.with(Option::is_some), move || {
            let text = prose(&cx, move || report.with(|report| report.as_ref().map(|report| report.0.clone()).unwrap_or_default()), || false, Look::NARRATION);
            cx.mark(&format!("{name}:summary"), folded(&cx, &format!("{name}:summary"), 10.0, 21.0, |body, toggle| col().children([body, toggle]), text))
        });
        let cx = me.clone();
        all.child_if(any, move || work::steps(&cx, steps, move || line.with(|line| line.running), false))
    };
    let all = col().min_w(0.0).child(outset(row_().children([button, way]))).child(fold(move || open.get() && opens.get(), || false, false, body));
    cx.mark(&id, cx.arrive(&id, all))
}

fn row_() -> El {
    row().align(Align::Center)
}

/// Now, in milliseconds, once a second while `on`. Only what reads it is done again.
pub(crate) fn seconds(on: impl Fn() -> bool + 'static) -> Signal<f64> {
    use klein_model::time::now;
    let (on, here) = (memo(on), signal(now()));
    effect(move || if on.get() {
        here.set(now());
        let timer = every(std::time::Duration::from_secs(1), move || here.set(now()));
        on_cleanup(move || timer.stop());
    });
    here
}
