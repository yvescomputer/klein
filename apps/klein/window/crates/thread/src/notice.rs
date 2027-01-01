//! What Klein says in a chat: failures with the way on, restores, setups, and where another agent or account took over.

use hayai::*;
use klein_kit::{Button, Size, Variant, spinner};
use klein_look::{Type, icons, icons::Icon, marks, size, tokens, words};
use klein_model::{item_words::{capitalize, provider_brand}, problems::{is_brief, problem_of}, shared::{ipc::provider_label, worktree_setup::asks_about_secrets}, time::until_time};
use klein_wire::{TimelineItemNoticeAccountSwitchReason as AccountSwitchReason, ProviderId, TimelineItemNoticeLevel as Level};
use std::rc::Rc;

use crate::{bits::*, cx::{Cx, Row}, recovery};

/// What can be done about a notice now, each asked for by its id.
#[derive(Clone, Default)]
pub(crate) struct Ways {
    pub retry: Option<Signal<bool>>,
    pub undo: Option<Signal<bool>>,
    pub go_on: Option<Signal<bool>>,
    /// What the turn did before it failed, which a retry goes over again.
    pub before: Option<Signal<Option<String>>>,
}

fn brand(provider: &ProviderId) -> El {
    marks::brand_icon(provider_brand(provider), 13.0).map_or_else(row, |mark| mark.color(|| tokens().secondary).shrink(0.0))
}

/// A line with a rule after it, for what changes who goes on.
fn handover(parts: impl IntoIterator<Item = El>) -> El {
    col().pad_each(0.0, 12.0, 0.0, 0.0).child(row().align(Align::Center).gap(8.0).children([
        row().wrap().align(Align::Center).gap_xy(8.0, 2.0).children(parts), col().grow().h(1.0).bg(|| tokens().hairline),
    ]))
}
fn quiet(s: String) -> El {
    words(s, Type::UI).color(muted).one_line()
}

/// The agent this chat was handed over to goes on from here.
fn handoff(from: &ProviderId, to: &ProviderId) -> El {
    handover([row().align(Align::Center).gap(6.0).children([
        quiet("Continued by".into()), brand(to), words(provider_label(to).to_owned(), Type::UI).color(|| tokens().secondary).one_line(), quiet(format!("after {}", provider_label(from))),
    ])])
}

/// Klein went on with another account: which one, and why.
fn account_switch(switch: &klein_wire::TimelineItemNoticeAccountSwitch) -> El {
    let until = switch.resets_at.map(|at| format!(" until {}", until_time(at, klein_model::time::now()))).unwrap_or_default();
    let why = match switch.reason {
        AccountSwitchReason::Chosen => None,
        AccountSwitchReason::Limit => Some(format!("{} is used up{until}", switch.from.name)),
        _ => Some(format!("{} is signed out", switch.from.name)),
    };
    let using = row().align(Align::Center).gap(6.0).children([brand(&switch.provider), words(format!("Using {}", switch.to.name), Type::UI).color(|| tokens().secondary).one_line()]);
    handover([using].into_iter().chain(why.map(quiet))).live(Say::Polite)
}

pub(crate) fn notice(cx: &Cx, row: Signal<Row>, ways: impl FnOnce(&str) -> Ways) -> El {
    let first = row.peek();
    let id = first.0.id().to_owned();
    let Some(said) = first.0.notice().cloned() else { return col() };
    if said.level == Level::Info && let Some(hand) = said.handoff.as_ref().filter(|hand| !matches!(hand.from, ProviderId::Unknown(_)) && !matches!(hand.to, ProviderId::Unknown(_))) {
        return cx.mark(&id, handoff(&hand.from, &hand.to));
    }
    if let Some(switch) = &said.account_switch {
        return cx.mark(&id, account_switch(switch));
    }
    let Ways { retry, undo, go_on, before } = ways(&id);
    // Only what was restored can be taken back.
    let undo = undo.map(|undo| memo(move || undo.get() && row.with(|row| row.0.notice().is_some_and(|notice| notice.undo_turns.is_some()))));
    let never = signal(false);
    let (retry, undo, go_on) = (retry.unwrap_or(never), undo.unwrap_or(never), go_on.unwrap_or(never));
    let before = before.unwrap_or_else(|| signal(None));
    let now = memo(move || {
        let row = row.get();
        let notice = row.0.notice().cloned().unwrap_or_default();
        (notice, row.0.repeats())
    });
    let level = said.level.clone();
    // Told with what helps, where there is more to say than its own brief words.
    let me = cx.clone();
    let told = memo(move || retry.get() && recovery::can_tell(&me) && now.with(|(notice, _)| problem_of(&notice.message, notice.code.as_deref()).is_some() || !is_brief(&notice.message)) || retry.get() && before.with(Option::is_some) && recovery::can_tell(&me));
    let me = cx.clone();
    let name = id.clone();
    let body = move |told: bool| {
        let cx = me.clone();
        let id = name.clone();
        let first = now.peek().0;
        if told {
            let again = cx.clone();
            return hayai::row().align(Align::Start).gap(10.0).children([
                col().pad_each(0.0, 3.0, 0.0, 0.0).shrink(0.0).child(klein_look::icon(icons::CIRCLE_ALERT, 14.0).color(|| tokens().rose)),
                recovery::recovery(&cx, &id, problem_of(&first.message, first.code.as_deref()), capitalize(&first.message).into_owned(), before, move || again.app.retry(&again.id, None)),
            ]);
        }
        plain(&cx, &id, now, retry, undo, go_on)
    };
    let pad = if matches!(level, Level::Error | Level::Warning) { 4.0 } else { 2.0 };
    cx.arrive(&id, col().pad(0.0, pad).swap(told, body))
}

type Now = Signal<(klein_model::items::NoticeItem, usize)>;

fn plain(cx: &Cx, id: &str, now: Now, retry: Signal<bool>, undo: Signal<bool>, go_on: Signal<bool>) -> El {
    let first = now.peek().0;
    let level = first.level.clone();
    let app = cx.app;
    let running = memo(move || now.with(|(notice, _)| notice.setup.as_ref().is_some_and(|setup| setup.running)));
    let ink = {
        let level = level.clone();
        move || match level {
            Level::Error => tokens().rose,
            Level::Warning => tokens().amber,
            _ => muted(),
        }
    };
    let sign: Option<Icon> = match level {
        Level::Error => Some(icons::CIRCLE_ALERT),
        Level::Warning => Some(icons::TRIANGLE_ALERT),
        _ => None,
    };
    let report = memo(move || now.with(|(notice, _)| notice.setup.as_ref().map(|setup| setup.report.clone())));
    let asks = memo(move || report.with(|report| report.as_ref().is_some_and(|report| report.computer.is_some() && report.workspace_id.is_some() && asks_about_secrets(report))));
    let local = {
        let facts = cx.facts;
        memo(move || facts.with(|facts| facts.local))
    };
    let run = memo(move || report.with(|report| report.as_ref().and_then(|report| report.run_id.clone())).filter(|_| local.get() || report.with(|report| report.as_ref().is_some_and(|report| report.computer.is_some()))));
    let settings = memo(move || report.with(|report| report.as_ref().is_some_and(|report| {
        report.command.is_none() && (report.untrusted.is_some() || report.config_error.is_some()) && (local.get() || report.computer.is_some())
    })));
    let text = {
        let level = level.clone();
        sought(move || now.with(|(notice, _)| capitalize(&notice.message).into_owned()), Type::UI, false, move || if matches!(level, Level::Error | Level::Warning) { foreground() } else { muted() }).selectable()
    };
    let icon = hayai::row().shrink(0.0).swap(running, move |running| {
        let drawn = if running { Some(spinner(14.0)) } else { sign.map(|sign| klein_look::icon(sign, 14.0)) };
        let ink = ink.clone();
        drawn.map_or_else(hayai::row, |drawn| col().pad_each(0.0, 3.0, 0.0, 0.0).child(drawn.color(ink)))
    }).visible(move || running.get() || sign.is_some());
    let words_of = folded(cx, id, if asks.peek() { 40.0 } else { 6.0 }, 20.0, |body, more| col().min_w(0.0).shrink(1.0).children([body, more]), text);
    let way = |label: &str, icon: Icon, f: Rc<dyn Fn()>| {
        let label = label.to_owned();
        move || {
            let f = f.clone();
            col().pad(0.0, -3.0).shrink(0.0).child(Button::new(label.clone()).variant(Variant::Ghost).size(Size::Sm).icon(icon, 12.0).on_click(move || f()).el())
        }
    };
    let (a, b, c, d, e) = (cx.clone(), cx.clone(), cx.clone(), cx.clone(), cx.clone());
    let (undone, set) = (id.to_owned(), id.to_owned());
    let line = hayai::row().align(Align::Start).gap(10.0).children([icon, cx.mark(id, words_of)])
        .child_if(move || now.with(|now| now.1 > 1), move || {
            words(move || format!("×{}", now.with(|now| now.1)), Type::new(size::TEXT_META, 20.0).body().tabular()).color(muted).shrink(0.0).title(move || format!("Said {} times in a row", now.with(|now| now.1)))
        })
        .child_if(retry, way("Retry", icons::ROTATE_CCW, Rc::new(move || a.app.retry(&a.id, None))))
        .child_if(undo, way("Undo restore", icons::UNDO2, Rc::new(move || b.app.undo_restore(&b.id, &undone))))
        .child_if(go_on, way("Continue", icons::ARROW_RIGHT, Rc::new(move || c.go_on())))
        .child_if(move || run.with(Option::is_some), way("Output", icons::TERMINAL, Rc::new(move || {
            let there = report.with(|report| report.as_ref().is_some_and(|report| report.computer.is_some()));
            if there { app.remote_job.set(run.peek()) } else { app.show_panel(klein_model::panel_surfaces::SingletonKind::Run) }
        })))
        .child_if(settings, way("Project settings", icons::FOLDER_COG, Rc::new(move || {
            let project = d.tab.head.with(|tab| tab.project_id.clone());
            d.app.open_project_settings_for(&project, &d.id, &set);
        })));
    col().gap(10.0).child(line).child_if(asks, move || {
        let answer = |send: bool| {
            let cx = e.clone();
            move || if let Some((workspace, computer)) = report.with(|report| report.as_ref().and_then(|report| Some((report.workspace_id.clone()?, report.computer.clone()?)))) {
                cx.app.answer_secrets(&workspace, &computer, send);
            }
        };
        hayai::row().gap(10.0).children([
            Button::new("Send").size(Size::Sm).on_click(answer(true)).el(),
            Button::new("Don’t send").variant(Variant::Ghost).size(Size::Sm).on_click(answer(false)).el(),
        ])
    })
}

impl Cx {
    /// Asks the agent to go on with what stopped.
    pub fn go_on(&self) {
        let input = klein_wire::PromptInput { text: "Continue".into(), ..Default::default() };
        self.scroll.to_end(false);
        self.app.send(&self.id, input, Default::default()).then(|_| ());
    }
}
