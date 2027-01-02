//! One turn: what was asked, the work behind one line, and what came of it.

use hayai::*;
use klein_kit::{OrbState, orb};
use klein_look::{icons, tokens, words};
use klein_model::shared::visualizations::ShownViz;
use klein_model::{agents::{turn_agent_summary, turn_images}, item_words::{format_duration, turn_key, turn_visualizations}, problems::work_before, reveal, turn_result::{block_result, test_fact_inline}, workgroups::*};
use klein_wire::{PermissionKind, RunStatus, TurnOutcome};
use std::{rc::Rc, time::Duration};

use crate::{ask, bits::*, changes::{self, Tested}, cx::{Cx, Row, Turn}, images, message::{self, Reply}, notice::{self, Ways}, subagent::{seconds, subagent}, work, workflow::{self, kind_of}};

/// Whether a working turn shows its steps: as the last one was left.
const STEPS_KEY: &str = "klein.thread.steps";
/// How long a finished step still stands while the agent picks the next one, so the line doesn't flicker.
const STEP_HOLD: Duration = Duration::from_millis(700);

/// What the head of a turn says, apart from the clock.
#[derive(Clone, PartialEq, Default)]
struct Head {
    running: bool,
    /// The prompt is held until the chat's server is back, or never got there.
    waiting: bool,
    awaiting: bool,
    count: usize,
    outcome: Option<TurnOutcome>,
    facts: Option<String>,
    step: Option<String>,
    started: Option<f64>,
    /// The start on this machine's clock, where the other one came from a server's.
    since: Option<f64>,
    ended: Option<f64>,
}

fn head_of(turn: &TurnBlock, base: &PathBase, inline: bool) -> Head {
    let result = block_result(&turn.work, &turn.earlier, turn.user.as_ref());
    // The changes under the reply have the files and the tests; the head says the rest.
    let changes = turn.tail.iter().any(|row| row.kind() == "changes");
    let run = result.run.as_ref();
    let facts = if turn.running {
        [(result.edited > 0).then(|| format!("{} edited", pluralize(result.edited, "file"))), run.filter(|run| !run.stale).map(test_fact_inline)]
    } else {
        [run.filter(|_| !changes && turn.cut_at.is_none()).map(test_fact_inline), turn_agent_summary(&turn.work).map(|agents| agents.replace(" \u{b7} ", ", "))]
    };
    let facts = facts.into_iter().flatten().filter(|fact| !fact.is_empty()).collect::<Vec<_>>().join(", ");
    let (user, origin) = (turn.user.as_ref(), turn.origin());
    let asked = user.and_then(|user| user.user());
    let steer = user.and_then(|user| user.steer());
    let at = asked.map_or_else(|| steer.map(|steer| steer.at), |user| user.at);
    let writing = turn.tail.iter().any(|row| row.item().and_then(|item| item.assistant()).is_some_and(|reply| reply.streaming));
    Head {
        running: turn.running,
        waiting: asked.is_some_and(|user| user.waiting == Some(true)),
        awaiting: turn.work.iter().any(|row| row.item().and_then(|item| item.permission()).is_some_and(|card| card.resolved.is_none())),
        count: turn.work.iter().filter(|row| is_step(row, inline)).count(),
        // A block a steered prompt cut short ended there; the turn's outcome is the last block's.
        outcome: origin.filter(|_| turn.cut_at.is_none()).and_then(|origin| origin.turn_outcome.clone()),
        facts: Some(facts).filter(|facts| !facts.is_empty()),
        step: if !turn.running { None } else if writing { Some("Writing".to_owned()) } else { current_step(&turn.work, base) },
        started: at,
        since: asked.and_then(|user| user.local_at).or(steer.and_then(|steer| steer.local_at)).or(at),
        ended: turn.cut_at.or(origin.and_then(|origin| origin.turn_ended_at)),
    }
}

/// The step at hand, which stays a moment while there is none.
fn held(step: impl Fn() -> Option<String> + 'static) -> Signal<Option<String>> {
    let step = memo(step);
    let held = signal(step.peek());
    effect(move || match step.get() {
        Some(step) => held.set(Some(step)),
        None => {
            let timer = after(STEP_HOLD, move || held.set(None));
            on_cleanup(move || timer.stop());
        }
    });
    held
}

/// A turn's work behind one line: the step at hand while it runs, how long it took after. Opening it on a working turn is
/// remembered for the next ones. An approval holds it open, and so does opening a row in it; rows keep their state once
/// one has been touched.
fn head(cx: &Cx, id: &str, says: Signal<Head>, open: Signal<bool>, body: impl Fn() -> El + 'static) -> El {
    let chosen = cx.chosen.get(&reveal::turn(id), None);
    let touched = cx.open.get(&format!("touched:{id}"), false);
    let app = cx.app;
    let awaiting = memo(move || says.with(|head| head.awaiting));
    let was = std::cell::Cell::new(awaiting.peek());
    effect(move || if was.replace(awaiting.get()) != awaiting.peek() && awaiting.peek() { chosen.set(None) });
    let running = memo(move || says.with(|head| head.running));
    let step = held(move || says.with(|head| head.step.clone()));
    let clock = seconds(move || says.with(|head| head.running && !head.waiting && head.since.is_some()));
    let step = memo(move || if open.get() || !running.get() { None } else { step.get() });
    let label = memo(move || says.with(|head| {
        let took = head.started.zip(head.ended).map(|(from, to)| format_duration(to - from));
        if head.running {
            return if head.waiting { "Waiting for the server\u{2026}".to_owned() } else if head.awaiting { "Waiting for you".to_owned() } else { step.get().unwrap_or("Working\u{2026}".to_owned()) };
        }
        match (&head.outcome, took) {
            _ if head.waiting => "Not sent".to_owned(),
            (None, Some(took)) => format!("Worked for {took}"),
            (None, None) => "Worked".to_owned(),
            (Some(outcome), took) => format!("{}{}", if *outcome == TurnOutcome::Failed { "Failed" } else { "Stopped" }, took.map(|took| format!(" after {took}")).unwrap_or_default()),
        }
    }));
    let elapsed = memo(move || says.with(|head| {
        let past = clock.get() - head.since.filter(|_| head.running && !head.waiting)?;
        (past >= 1000.0).then(|| format_duration(past))
    }));
    let facts = memo(move || says.with(|head| head.facts.clone().filter(|_| !head.waiting)));
    let off = memo(move || says.with(|head| head.count == 0 || head.awaiting));
    let button = line(false, move || off.get(), move || {
        let on = !open.peek();
        chosen.set(Some(on));
        if running.peek() {
            app.keep.set(STEPS_KEY, if on { "open" } else { "folded" });
        }
    }, |feel, ink| {
        let sign = memo(move || says.with(|head| if head.running { 1 } else if head.waiting { 2 } else { 0 }));
        let ink = memo(move || if says.with(|head| !head.running && head.outcome == Some(TurnOutcome::Failed)) { tokens().rose } else { ink.get() });
        let quiet = move |s: Signal<Option<String>>, shrinks: bool| {
            let e = words(move || s.get().unwrap_or_default(), LINE.tabular()).color(muted).one_line().visible(move || s.with(Option::is_some));
            if shrinks { e.min_w(0.0).shrink(1.0) } else { e.shrink(0.0) }
        };
        let turned = klein_look::motion::eased(move || if open.get() { 0.0 } else { -90.0 }, klein_look::motion::BASE, klein_look::motion::EASE);
        vec![
            row().shrink(0.0).align(Align::Center).visible(move || sign.get() != 0).swap(sign, |sign| match sign {
                1 => orb(OrbState::Working, false),
                2 => glyph(icons::CLOUD_OFF),
                _ => row(),
            }),
            whole(alive(move || running.get() && !awaiting.get(), move || label.get(), LINE.tabular(), ink), move || if running.get() { step.get().unwrap_or_default() } else { String::new() }),
            whole(quiet(facts, true), move || facts.get().unwrap_or_default()),
            quiet(elapsed, false),
            row().shrink(0.0).visible(move || !off.get()).child(arrow(true, turned).opacity(move || if feel.key() { 1.0 } else { 0.7 })),
            row().grow().min_w(24.0).pad_each(8.0, 0.0, 0.0, 0.0).visible(move || !running.get()).child(col().grow().h(1.0).bg(|| tokens().hairline)),
        ]
    });
    effect(move || {
        // With a sign before them the words stand further apart.
        button.gap(if says.with(|head| head.running || head.waiting) { 10.0 } else { 6.0 });
    });
    effect(move || {
        let now = says.with(|head| head.count > 0).then(|| open.get());
        button.semantics(|s| s.expanded = now);
    });
    let held = move || {
        let inside = col().child(body());
        let (over, key) = (inside.hovered(), inside.focused_by_key());
        let reads = opened();
        let before = std::cell::Cell::new(reads.peek());
        // Only opening a row counts as reading; answering or copying does not hold the work open.
        effect(move || {
            let now = reads.get();
            if before.replace(now) != now && (over.peek() || key.peek()) {
                touched.set(true);
                if running.peek() && chosen.peek().is_none() {
                    chosen.set(Some(true));
                }
            }
        });
        col().pad_each(0.0, 4.0, 0.0, 0.0).child(inside)
    };
    cx.arrive(&format!("head:{id}"), col()).child(outset(button)).child(fold(move || open.get(), move || touched.get(), false, held))
}

/// Rows that stand close to others of the kind: steps, one under the other.
fn tight(row: &TimelineRow) -> bool {
    match row.kind() {
        "group" | "subagent" | "reasoning" => true,
        "notice" => row.notice().is_some_and(|notice| notice.handoff.is_none() && notice.account_switch.is_none()),
        "permission" => row.item().and_then(|item| item.permission()).is_some_and(|card| {
            card.resolved.is_some() && card.computer.is_none() && !(card.request.kind == PermissionKind::Question && card.request.questions.as_ref().is_some_and(|all| !all.is_empty()))
        }),
        _ => false,
    }
}

/// What a row after the reply can do, beyond what one in the work can.
#[derive(Clone)]
struct Tail {
    tests: Signal<Tested>,
    /// The notice that can offer to go on.
    last: Signal<Option<String>>,
    before: Signal<Option<String>>,
}

fn draw(cx: &Cx, row: Signal<Row>, turn: Signal<Turn>, tail: Option<&Tail>) -> El {
    let first = row.peek();
    let id = first.0.id().to_owned();
    let facts = cx.facts;
    match kind_of(&first.0) {
        "group" => work::work_group(cx, work::group_of(row), false, move || facts.with(|facts| facts.sticky_group.as_ref() == Some(&id))),
        "assistant" => {
            let item = work::item_of(row);
            let running = memo(move || turn.with(|turn| turn.running));
            let retry = { let id = id.clone(); memo(move || facts.with(|facts| facts.retry_reply.as_ref() == Some(&id))) };
            let after_reply = tail.is_some();
            let fork = memo(move || {
                let origin = turn.with(|turn| turn.origin().map(|origin| origin.id.clone()));
                origin.filter(|_| after_reply && !running.get() && facts.with(|facts| facts.chat_id.is_some()))
            });
            let boards = tail.map(|_| {
                let cx = cx.clone();
                let mine = id.clone();
                Box::new(move || boards(&cx, turn, &mine)) as Box<dyn Fn() -> El>
            });
            message::assistant(cx, item, Reply { bar: memo(move || after_reply && !running.get()), retry: if after_reply { retry } else { signal(false) }, fork, boards })
        }
        "changes" => changes::card(cx, work::item_of(row), tail.map_or_else(|| signal(Tested::Unknown), |tail| tail.tests)),
        "reasoning" => work::thought(cx, work::item_of(row), tail.is_none() && turn.peek().user.is_some()),
        "subagent" => subagent(cx, work::item_of(row)),
        "workflow" => workflow::run(cx, work::item_of(row)),
        "plan" => work::plan(cx, work::item_of(row)),
        "permission" => ask::permission(cx, work::item_of(row)),
        "notice" => notice::notice(cx, row, |id| {
            let is = |id: &str, which: fn(&crate::cx::Facts) -> &Option<String>| { let id = id.to_owned(); memo(move || facts.with(|facts| which(facts).as_ref() == Some(&id))) };
            let key = turn_key(&turn.peek()).to_owned();
            let undo = memo(move || facts.with(|facts| !facts.running && facts.live && facts.local && facts.restoring.is_none() && facts.since_last_user.contains(&key)));
            let go_on = tail.map(|tail| { let (last, id) = (tail.last, id.to_owned()); memo(move || last.with(|last| last.as_ref() == Some(&id))) });
            Ways { retry: tail.map(|_| is(id, |facts| &facts.retryable)), undo: Some(undo), go_on, before: tail.map(|tail| tail.before) }
        }),
        _ => col(),
    }
}

/// Only tool-read thumbnails and site controls belong to the completed reply.
fn boards(cx: &Cx, turn: Signal<Turn>, id: &str) -> El {
    let id = id.to_owned();
    let (app, facts) = (cx.app, cx.facts);
    let hosts = memo(move || turn.with(|turn| !turn.running && turn.tail.first().is_some_and(|row| row.id() == id)));
    let pictures = memo(move || if hosts.get() { turn.with(|turn| turn_images(&turn.work)) } else { vec![] });
    let sites = memo(move || if hosts.get() && facts.with(|facts| facts.local) {
        turn.with(|turn| turn_visualizations(&turn.work)).into_iter().filter_map(|page| page.site).collect()
    } else { vec![] });
    let me = cx.clone();
    col().child_if(move || pictures.with(|all| !all.is_empty()), move || images::board(&me, pictures))
        .child_if(move || sites.with(|all| !all.is_empty()), move || images::sites(app, sites))
}

#[derive(Clone, PartialEq)]
enum Inline {
    Words(Row),
    Visual(ShownViz),
}

fn is_step(row: &TimelineRow, inline: bool) -> bool {
    draws_work(row) && !(inline && row.kind() == "assistant")
}

/// Keep the assistant's narration next to what it introduced, even when the work log
/// closes. Tool groups and subagents contribute results in call order. A report
/// moved into work from after the reply keeps its original side of that reply.
fn inline_content(turn: &TurnBlock, local: bool) -> (Vec<Inline>, Vec<Inline>) {
    let mut before = Vec::new();
    let mut after = Vec::new();
    let mut seen = std::collections::HashSet::new();
    // A paired computer makes its snapshots available with the finished reply.
    if !local && (turn.running || turn.tail.first().and_then(|row| row.item()).and_then(|item| item.assistant()).is_none_or(|a| a.streaming)) {
        return (before, after);
    }
    for row in &turn.work {
        if row.kind() == "assistant" {
            before.push(Inline::Words(Row(row.clone())));
            continue;
        }
        if row.group().is_none() && row.kind() != "subagent" {
            continue;
        }
        let out = if turn.late.iter().any(|id| id == row.id()) { &mut after } else { &mut before };
        for viz in turn_visualizations(std::slice::from_ref(row)) {
            if viz.site.is_none() && seen.insert(viz.id.clone()) {
                out.push(Inline::Visual(viz));
            }
        }
    }
    if seen.is_empty() {
        before.clear();
    }
    (before, after)
}

fn inline_rows(cx: &Cx, turn: Signal<Turn>, items: impl Fn() -> Vec<Inline> + 'static) -> El {
    let me = cx.clone();
    // Preserve the player and interactive state as more text streams and the turn settles.
    col().each(items, |item| match item {
        Inline::Words(row) => (false, row.0.id().to_owned()),
        Inline::Visual(viz) => (true, viz.id.clone()),
    }, move |item| {
        let body = match item.peek() {
            Inline::Words(_) => {
                let row = memo(move || item.with(|item| match item {
                    Inline::Words(row) => row.clone(),
                    _ => unreachable!("a text row keeps its key"),
                }));
                draw(&me, row, turn, None)
            }
            Inline::Visual(viz) => klein_web::shown_item(me.app, &me.id, &viz),
        };
        col().pad_each(0.0, GAP, 0.0, 0.0).child(body)
    })
}

/// Rows one under the other, each with the room it has to the one before.
fn rows(cx: &Cx, all: impl Fn() -> Vec<(Row, f32)> + 'static, turn: Signal<Turn>, tail: Option<Tail>) -> El {
    let me = cx.clone();
    // A row in the tail is drawn anew when it moves into the work, and the other way round.
    col().each(all, |row| (kind_of(&row.0.0), row.0.0.id().to_owned()), move |row| {
        let drawn = memo(move || row.with(|row| row.0.clone()));
        let room = col().child(draw(&me, drawn, turn, tail.as_ref()));
        effect(move || {
            room.pad_each(0.0, row.with(|row| row.1), 0.0, 0.0);
        });
        room
    })
}

const GAP: f32 = 16.0;

pub(crate) fn turn(cx: &Cx, turn: Signal<Turn>) -> El {
    let first = turn.peek();
    let id = turn_key(&first).to_owned();
    let all = col().min_w(0.0);
    let base = cx.base;
    let headed = first.user.is_some();
    let facts = cx.facts;
    let content = memo(move || turn.with(|turn| inline_content(turn, facts.with(|facts| facts.local))));
    let inline = memo(move || content.with(|(before, after)| !before.is_empty() || !after.is_empty()));
    let says = memo(move || turn.with(|turn| base.with(|base| head_of(turn, base, inline.get()))));
    let chosen = cx.chosen.get(&reveal::turn(&id), None);
    let wanted = cx.open.get(&format!("wanted:{id}"), cx.app.keep.get(STEPS_KEY).as_deref() == Some("open"));
    let open = memo(move || says.with(|head| (head.awaiting || chosen.get().unwrap_or(head.running && wanted.get())) && head.count > 0));
    let me = cx.clone();
    // What draws nothing leaves no gap either.
    let steps = move |close: f32, apart: f32| turn.with(|turn| {
        let mut before = None;
        turn.work.iter().filter(|row| is_step(row, inline.get())).map(|row| {
            let now = tight(row);
            let room = match before.replace(now) { None => 0.0, Some(true) if now => close, _ => apart };
            (Row(row.clone()), room)
        }).collect::<Vec<_>>()
    });
    if headed {
        all.child(message::user(cx, turn));
        let cx = me.clone();
        let inner = move || rows(&cx, move || steps(0.0, 12.0), turn, None);
        // A turn that simply finished with nothing to show gets no head at all; it eases shut rather than jumping.
        let shown = move || says.with(|head| head.running || head.count > 0 || head.outcome.is_some());
        let (cx, name, inner) = (me.clone(), id.clone(), Rc::new(inner));
        all.child(fold(shown, || false, false, move || {
            let inner = inner.clone();
            col().pad_each(0.0, GAP, 0.0, 0.0).child(head(&cx, &name, says, open, move || inner()))
        }));
    } else {
        all.child(rows(cx, move || steps(GAP, GAP), turn, None));
    }
    all.child(inline_rows(&me, turn, move || content.with(|(before, _)| before.clone())));
    // Folded, the agent's last words stay where they were read until its next ones.
    let said = memo(move || turn.with(|turn| {
        if inline.get() || !turn.running || open.get() || turn.user.is_none() || turn.tail.iter().any(|row| row.kind() == "assistant") {
            return vec![];
        }
        latest_words(&turn.work).map(|item| (Row(TimelineRow::Item(item.clone())), GAP)).into_iter().collect::<Vec<_>>()
    }));
    all.child(rows(&me, move || said.get(), turn, None));
    // A run of many agents is what the turn is about while it goes on, and can outlast it: it stays in sight too. Below the
    // reply it started after, while the turn goes on; nothing stands under a finished one.
    let runs = memo(move || turn.with(|turn| {
        if open.get() || turn.user.is_none() {
            return vec![];
        }
        let found = turn.work.iter().filter(|row| row.item().and_then(|item| item.subagent()).is_some_and(|run| run.workflow.is_some() && (turn.running || run.status == RunStatus::Running)));
        found.map(|row| (turn.running && turn.late.iter().any(|id| id == row.id()), Row(row.clone()))).collect::<Vec<_>>()
    }));
    let runs = move |below: bool| move || runs.with(|runs| runs.iter().filter(|run| run.0 == below).map(|run| (run.1.clone(), GAP)).collect::<Vec<_>>());
    all.child(rows(&me, runs(false), turn, None));
    let tests = memo(move || turn.with(|turn| {
        let result = block_result(&turn.work, &turn.earlier, turn.user.as_ref());
        match result.run {
            Some(run) => Tested::Ran(run),
            None if result.complete => Tested::Never,
            None => Tested::Unknown,
        }
    }));
    let last = memo(move || {
        if facts.with(|facts| facts.running || !facts.live) {
            return None;
        }
        turn.with(|turn| {
            let trailing = turn.tail.iter().rev().take_while(|row| row.kind() == "notice");
            let found = trailing.filter_map(|row| row.notice()).find(|notice| notice.retryable == Some(true) || notice.continuable == Some(true))?;
            (found.continuable == Some(true)).then(|| found.id.clone())
        })
    });
    let turns = me.turns;
    let name = id.clone();
    // Only the turn in front goes on.
    let last = memo(move || last.get().filter(|_| turns.with(|turns| turns.last().is_some_and(|last| turn_key(last) == name))));
    let before = memo(move || {
        let failed = facts.with(|facts| facts.retryable.clone())?;
        turn.with(|turn| turn.tail.iter().any(|row| row.id() == failed).then(|| work_before(&turn.work.iter().chain(&turn.tail).cloned().collect::<Vec<_>>())).flatten())
    });
    let ending = move || turn.with(|turn| {
        let mut before = headed || !turn.work.is_empty();
        turn.tail.iter().filter(|row| draws_work(row)).map(|row| (Row(row.clone()), if std::mem::replace(&mut before, true) { GAP } else { 0.0 })).collect::<Vec<_>>()
    });
    all.child(rows(&me, ending, turn, Some(Tail { tests, last, before })))
        .child(inline_rows(&me, turn, move || content.with(|(_, after)| after.clone())))
        .child(rows(&me, runs(true), turn, None))
}
