//! A run of many agents: a Claude workflow, an Antigravity swarm, Codex at Ultra. In the thread it is a line with a mark
//! per agent and those at work; beside the chat, in the side panel, everyone in it and what the one picked does.

use hayai::*;
use klein_app::App;
use klein_kit::{Bar, IconButton, OrbState, Select, Size, beside_bars, orb, scrollbar};
use klein_look::{Type, icons, marks, mix, parted, size, surface::Surfaces, tokens, words};
use klein_model::{item_words::{count_tools, current_activity, format_duration, subagent_label}, items::{Item, SubagentItem}, reveal, workflows::*, workgroups::{TimelineRow, subagent_summary}};
use klein_prose::{Ink, Look};
use klein_wire::{RunStatus, TimelineItemSubagentState};
use std::{cell::RefCell, collections::HashMap, rc::Rc, time::Duration};

use crate::{bits::*, cx::{Cx, It, Untracked}, message::prose, subagent::seconds, work};

/// Agents at work that are listed under a folded run; the rest are counted.
const MAX_AT_WORK: usize = 5;
/// What the panel says itself. Unlike the words in a button it has the letter spacing of the page.
const SAID: Type = Type::UI;

/// What a row is drawn as: a run is another thing than a single agent, and may only turn out to be one as it goes.
pub(crate) fn kind_of(row: &TimelineRow) -> &'static str {
    if row.item().is_some_and(|item| workflow_of(item).is_some()) { "workflow" } else { row.kind() }
}

fn agent_of<T: Default>(row: Signal<It>, f: impl FnOnce(&SubagentItem) -> T) -> T {
    row.with(|item| item.subagent().map(f).unwrap_or_default())
}

/// How long an agent has been at it, or took; nothing for one that never began.
fn agent_time(agent: &SubagentItem, now: f64) -> Option<String> {
    let running = agent.status == RunStatus::Running;
    if running && agent.state == Some(TimelineItemSubagentState::Queued) {
        return None;
    }
    let end = agent.ended_at.or(running.then_some(now))?;
    Some(format_duration((end - agent.started_at).max(0.0)))
}

fn agent_tools(agent: &SubagentItem) -> usize {
    let told = agent.usage.as_ref().and_then(|usage| usage.tool_calls).unwrap_or(0.0);
    count_tools(&agent.items).max(told as usize)
}

/// What an agent is doing, or what came of it, in a line.
fn agent_line(agent: &SubagentItem) -> Option<String> {
    match Standing::of(agent) {
        Standing::Running => current_activity(agent).map(|now| {
            let parts = [Some(now.label), now.detail];
            parts.into_iter().flatten().filter(|part| !part.is_empty()).collect::<Vec<_>>().join(" ")
        }),
        Standing::Done | Standing::Failed => subagent_summary(agent).and_then(|summary| {
            let line = summary.text.split('\n').find(|line| !line.trim().is_empty())?;
            Some(line.replace(['*', '_', '`', '#'], "").trim().to_owned())
        }),
        _ => None,
    }
}

/// The colour of what failed or waits.
fn alarm(at: Standing) -> Option<Color> {
    match at {
        Standing::Failed => Some(tokens().rose),
        Standing::Waiting => Some(tokens().amber),
        _ => None,
    }
}

/// What a row says apart from its clock.
#[derive(Clone, PartialEq)]
struct Says {
    at: Standing,
    label: String,
    line: String,
    orb: Option<OrbState>,
}

type Pick = Rc<dyn Fn(&str)>;

/// One agent of a run. Clicking shows it in the side panel.
fn agent_row(cx: Option<&Cx>, row: Signal<It>, clock: Signal<f64>, line: bool, selected: Option<Signal<Option<String>>>, pick: &Pick) -> El {
    let first = row.peek();
    let (id, sub) = (first.id().to_owned(), first.subagent().map(|agent| agent.sub_id.clone()).unwrap_or_default());
    let says = memo(move || row.with(|item| {
        let agent = item.subagent().expect("an agent stays one");
        let at = Standing::of(agent);
        Says {
            at,
            label: subagent_label(agent).to_owned(),
            line: if line { agent_line(agent).unwrap_or_default() } else { String::new() },
            orb: (at == Standing::Running).then(|| current_activity(agent).and_then(|now| now.tool_kind).map_or(klein_kit::orb::REASONING, |kind| OrbState::of_tool(kind.as_str()))),
        }
    }));
    let at = memo(move || says.with(|says| says.at));
    // How long, or why there is no time to tell.
    let end = memo(move || match at.get() {
        Standing::Done | Standing::Running => agent_of(row, |agent| agent_time(agent, clock.get())).unwrap_or_default(),
        at => at.word().to_owned(),
    });
    let on = { let sub = sub.clone(); memo(move || selected.is_some_and(|selected| selected.with(|selected| selected.as_deref() == Some(&*sub)))) };
    let pick = pick.clone();
    let e = hayai::row().align(Align::Center).gap(10.0).pad(8.0, 4.0).min_h(28.0).min_w(0.0).radius(size::RADIUS_SM);
    let feel = klein_kit::Feel::of(e, signal(false));
    e.bg(move || if feel.hover() { tokens().hover } else if on.get() { tokens().selected } else { Color::CLEAR });
    e.on_click(move || pick(&sub)).role(Role::Button).unselectable();
    let mark = memo(move || says.with(|says| (says.at, says.orb)));
    let sign = hayai::row().size(14.0, 14.0).shrink(0.0).center().dynamic(move || {
        let (at, spinning) = mark.get();
        let (icon, high) = match at {
            Standing::Running => return vec![orb(spinning.unwrap_or(klein_kit::orb::REASONING), false)],
            Standing::Done => (icons::CHECK, 14.0),
            Standing::Failed => (icons::X, 14.0),
            Standing::Stopped => (icons::CIRCLE_STOP, 14.0),
            Standing::Waiting | Standing::Queued => (icons::CIRCLE, 10.0),
        };
        vec![klein_look::icon(icon, high).color(move || alarm(at).unwrap_or(tokens().muted)).shrink(0.0)]
    });
    let name = sought(move || says.with(|says| says.label.clone()), LINE, true, move || if matches!(at.get(), Standing::Queued | Standing::Stopped) { muted() } else { foreground() }).min_w(0.0).shrink(1.0);
    if line {
        name.max_w(Len::Part(0.6));
    }
    if let Some(cx) = cx.filter(|_| line) {
        cx.mark(&format!("{id}:task"), name);
    }
    e.children([
        sign, name,
        cut(move || says.with(|says| says.line.clone()), LINE, muted).w(0.0).grow(),
        words(move || end.get(), LINE.tabular()).color(move || alarm(at.get()).unwrap_or(tokens().muted)).one_line().shrink(0.0),
    ]);
    e.label(move || says.with(|says| {
        let (end, over) = (end.get(), matches!(says.at, Standing::Done | Standing::Running).then(|| says.at.word()));
        [says.label.as_str(), &says.line, &end, over.unwrap_or_default()].into_iter().filter(|part| !part.is_empty()).collect::<Vec<_>>().join(" ")
    }));
    e.title(move || says.with(|says| if says.line.is_empty() { says.label.clone() } else { format!("{}\n{}", says.label, says.line) }));
    if selected.is_some() {
        e.checked(on);
    }
    outset(e.outline(size::RADIUS_SM, 1.0, move || feel.key()))
}

#[derive(Clone, PartialEq)]
struct Group {
    at: usize,
    phase: Option<(String, String)>,
    agents: Vec<It>,
}

fn groups(run: &SubagentItem) -> Vec<Group> {
    let of: HashMap<*const SubagentItem, &Item> = run.items.iter().filter_map(|item| Some((std::ptr::from_ref(item.subagent()?), item))).collect();
    workflow_groups(run).into_iter().enumerate().map(|(at, group)| Group {
        at,
        phase: group.phase.map(|(title, progress)| (title.to_owned(), progress)),
        agents: group.agents.into_iter().filter_map(|agent| of.get(&std::ptr::from_ref(agent)).map(|item| It((*item).clone()))).collect(),
    }).collect()
}

/// Every agent of a run, by phase where it has phases.
fn agent_list(cx: Option<&Cx>, run: Signal<It>, clock: Signal<f64>, line: bool, selected: Option<Signal<Option<String>>>, pick: Pick) -> El {
    let me = cx.cloned();
    col().each(memo(move || agent_of(run, groups)), |group| group.at, move |group| {
        let phase = memo(move || group.with(|group| group.phase.clone()));
        let all = col().role(Role::Group).label(move || phase.with(|phase| phase.as_ref().map_or("Agents".to_owned(), |phase| phase.0.clone())));
        let said = Type::META.line(20.0);
        all.child_if(move || phase.with(Option::is_some), move || row().gap(10.0).pad(0.0, 4.0).children([
            words(move || phase.with(|phase| phase.as_ref().map(|phase| phase.0.clone()).unwrap_or_default()), said.weight(size::MEDIUM)).color(|| tokens().secondary),
            words(move || phase.with(|phase| phase.as_ref().map(|phase| phase.1.clone()).unwrap_or_default()), said).color(muted),
        ]));
        let (me, pick) = (me.clone(), pick.clone());
        // The room over it is no part of it.
        col().pad_each(0.0, if group.peek().at > 0 { 12.0 } else { 0.0 }, 0.0, 0.0).child(all.child(col().each(move || group.with(|group| group.agents.clone()), |agent| agent.id().to_owned(), move |agent| agent_row(me.as_ref(), agent, clock, line, selected, &pick))))
    })
}

/// A mark per agent, in the order they were started.
fn bar(run: Signal<It>) -> El {
    let marks = memo(move || agent_of(run, |run| workflow_marks(run).into_iter().enumerate().collect::<Vec<_>>()));
    let all = row().gap(2.0).role(Role::Image).label(memo(move || agent_of(run, workflow_summary)));
    all.each(marks, |mark| mark.0, |mark| {
        let one = col().h(4.0).w(0.0).min_w(2.0).radius(2.0).bg(move || {
            let tokens = tokens();
            match mark.with(|mark| mark.1.0) {
                Standing::Done => mix(tokens.foreground, 0.48, tokens.shade),
                Standing::Stopped => mix(tokens.foreground, 0.26, tokens.shade),
                Standing::Running => tokens.accent,
                Standing::Waiting => tokens.amber,
                Standing::Failed => tokens.rose,
                Standing::Queued => tokens.pressed,
            }
        });
        effect(move || {
            one.grow_by(mark.with(|mark| mark.1.1 as f32));
        });
        one
    }).visible(move || marks.with(|marks| !marks.is_empty()))
}

/// The agents of a run that is listed outside the thread, each opening in the side panel.
pub(crate) fn agents(app: App, run: Signal<It>) -> El {
    let clock = seconds(move || agent_of(run, |run| run.status == RunStatus::Running));
    agent_list(None, run, clock, true, None, opens_beside(app, run))
}

fn opens_beside(app: App, run: Signal<It>) -> Pick {
    Rc::new(move |agent| {
        let id = run.with_untracked(|run| run.subagent().map(|run| run.sub_id.clone()));
        if let Some(id) = id {
            app.open_workflow(&id, Some(agent));
        }
    })
}

#[derive(Clone, PartialEq, Default)]
struct Head {
    title: String,
    /// What sort of run it is, where the title doesn't say so.
    word: Option<&'static str>,
    brand: &'static str,
    running: bool,
    failed: bool,
    over: &'static str,
    task: String,
    agents: usize,
}

/// A run in the chat: how far it is, and who is at work. Opened, it lists every agent; what each does is in the side panel.
pub(crate) fn run(cx: &Cx, row: Signal<It>) -> El {
    let (app, id) = (cx.app, row.peek().id().to_owned());
    let open = cx.open.get(&reveal::agent(&id), false);
    let says = memo(move || agent_of(row, |run| {
        let Some(info) = &run.workflow else { return Head::default() };
        let (title, word) = (run_title(run, info), workflow_word(info));
        Head {
            word: (title != word).then_some(word),
            title,
            brand: marks::agent_brand(workflow_provider(info).as_str()).unwrap_or_default(),
            running: run.status == RunStatus::Running,
            failed: run.status == RunStatus::Error,
            over: match run.status {
                RunStatus::Error => "Failed",
                RunStatus::Canceled => "Stopped",
                _ => "",
            },
            task: run.task.clone().unwrap_or_default(),
            agents: workflow_agents(run).count(),
        }
    }));
    let clock = seconds(move || says.with(|says| says.running));
    let meta = memo(move || agent_of(row, |run| {
        let word = says.with(|says| says.word.map(str::to_owned));
        let parts = [word, Some(workflow_progress(run)), agent_time(run, clock.get())];
        parts.into_iter().flatten().filter(|part| !part.is_empty()).collect::<Vec<_>>()
    }));
    let any = memo(move || says.with(|says| says.agents > 0));
    let failed = memo(move || says.with(|says| says.failed));
    let button = line(true, move || !any.get(), move || open.update(|open| *open = !*open), |feel, ink| {
        let brand = memo(move || says.with(|says| says.brand));
        let title = cx.mark(&format!("{id}:task"), sought(move || says.with(|says| says.title.clone()), LINE.weight(size::MEDIUM), true, foreground)).min_w(0.0).shrink(1.0);
        let facts = row_().min_w(0.0).max_w(320.0).swap(meta, move |meta: Vec<String>| parted(meta.iter().map(String::as_str), (" ", 10.0), LINE.tabular(), move || ink.get()));
        vec![
            row_().size(14.0, 14.0).shrink(0.0).swap(brand, move |brand| marks::brand_icon(brand, 14.0).unwrap_or_else(|| glyph(icons::BOT)).color(move || if failed.get() { tokens().rose } else { muted() })),
            row_().gap(8.0).min_w(0.0).shrink(1.0).opacity(move || if says.with(|says| says.over == "Stopped") { 0.6 } else { 1.0 }).children([title, facts]),
            words(move || says.with(|says| says.over.to_owned()), LINE).one_line().shrink(0.0).visible(move || says.with(|says| !says.over.is_empty())).color(move || if failed.get() { tokens().rose } else { ink.get() }),
            row_().shrink(0.0).child_if(any, move || caret(feel, open, true, true)),
        ]
    });
    button.expanded(open).title(move || says.with(|says| says.task.clone())).grow();
    let way = IconButton::painted("Open in the side panel", move |ink| klein_look::icon(icons::PANEL_RIGHT, 14.0).color(ink)).size(Size::Sm).tip("Open in the side panel")
        .on_click(move || {
            let run = row.with_untracked(|run| run.subagent().map(|run| run.sub_id.clone()));
            if let Some(run) = run {
                app.open_workflow(&run, None);
            }
        }).el().describe(move || says.with(|says| says.title.clone()));
    let pick = opens_beside(app, row);
    let busy = memo(move || agent_of(row, |run| {
        let running = run.status == RunStatus::Running;
        run.items.iter().filter(|item| running && item.subagent().is_some_and(|agent| Standing::of(agent) == Standing::Running)).cloned().map(It).collect::<Vec<_>>()
    }));
    let (me, one) = (cx.clone(), pick.clone());
    let at_work = move || {
        let (me, one) = (me.clone(), one.clone());
        let more = memo(move || busy.with(Vec::len).saturating_sub(MAX_AT_WORK));
        col().each(move || busy.with(|busy| busy.iter().take(MAX_AT_WORK).cloned().collect::<Vec<_>>()), |agent| agent.id().to_owned(), move |agent| agent_row(Some(&me), agent, clock, true, None, &one))
            .child_if(move || more.get() > 0, move || hayai::row().pad_each(24.0, 4.0, 0.0, 4.0).child(words(move || format!("{} more at work", more.get()), SAID).color(muted)))
    };
    let me = cx.clone();
    let all = col().min_w(0.0)
        .child(outset(row_().children([button, row_().pad_each(2.0, 0.0, 0.0, 0.0).shrink(0.0).child(way)])))
        .child(col().pad_each(0.0, 4.0, 0.0, 8.0).visible(any).child(bar(row)))
        .child_if(move || !open.get() && busy.with(|busy| !busy.is_empty()), at_work)
        .child(fold(move || open.get(), || false, false, move || agent_list(Some(&me), row, clock, true, None, pick.clone())));
    cx.mark(&id, cx.arrive(&id, all))
}

fn row_() -> El {
    row().align(Align::Center)
}

// ---- beside the chat ----

/// A run of agents beside the chat: everyone in it, and under them the one picked, with its task and what it does. A
/// swarm's board comes last.
pub fn workflow_panel(app: App, tab: &str) -> El {
    let Some(tab) = app.tab_signals(tab) else { return col() };
    let runs = memo(move || tab.items.with(|items| list_workflows(items)).into_iter().map(It).collect::<Vec<_>>());
    let pick = app.workflow_pick;
    let shown = memo(move || runs.with(|runs| {
        let all: Vec<Item> = runs.iter().map(|run| run.0.clone()).collect();
        pick.with(|pick| shown_run(&all, pick.as_ref()).cloned()).map(It)
    }));
    let view = col().scroll().scrollbars(Bars::Never).focus_ring(false).fill();
    view.child(col().each(move || vec![shown.with(Option::is_some)], |there| *there, move |there| {
        if !there.peek() {
            return col().pad_each(20.0, 4.0, 20.0, 24.0).child(words("No workflow in this chat yet.", SAID).color(muted));
        }
        let first = shown.peek().expect("there is one");
        let run = memo(move || shown.get().unwrap_or_else(|| first.clone()));
        one_run(app, runs, run, view)
    }));
    col().grow().min_h(0.0).children([beside_bars(view, Bar::PAGE), scrollbar(view, Bar::PAGE)])
}

fn title_of(run: &SubagentItem) -> String {
    run.workflow.as_ref().map(|info| run_title(run, info)).unwrap_or_default()
}

/// The facts after a title, and its standing first where that is no good news.
fn facts(at: impl Fn() -> Option<Standing> + Copy + 'static, all: impl Fn() -> Vec<String> + 'static) -> El {
    let all = memo(all);
    let parts = move || all.with(|all| all.iter().cloned().enumerate().collect::<Vec<_>>());
    row().gap(10.0).shrink(0.0).each(parts, |part| part.0, move |part| {
        let first = part.peek().0 == 0;
        words(move || part.with(|part| part.1.clone()), SAID.tabular()).one_line().color(move || at().filter(|_| first).and_then(alarm).unwrap_or(tokens().muted))
    })
}

fn title(s: impl Fn() -> String + 'static, level: u8) -> El {
    words(s, SAID.weight(size::MEDIUM)).color(foreground).one_line().min_w(0.0).shrink(1.0).role(Role::Heading).semantics(move |s| s.level = level)
}

fn one_run(app: App, runs: Signal<Vec<It>>, run: Signal<It>, view: El) -> El {
    let clock = seconds(move || agent_of(run, |run| run.status == RunStatus::Running));
    let pick = app.workflow_pick;
    // With none picked it stays on the agent it began with: that one ending must not swap what is being read.
    let held: RefCell<Option<WorkflowPick>> = RefCell::default();
    let agent = memo(move || run.with(|item| {
        let run = item.subagent()?;
        let picked = pick.with(|pick| pick.as_ref().filter(|pick| pick.run == run.sub_id).and_then(|pick| pick.agent.clone()));
        let stays = held.borrow().as_ref().filter(|held| held.run == run.sub_id).and_then(|held| held.agent.clone());
        let agent = shown_agent(run, picked.or(stays).as_deref()).map(|agent| agent.sub_id.clone());
        *held.borrow_mut() = Some(WorkflowPick { run: run.sub_id.clone(), agent: agent.clone() });
        agent
    }));
    let several = memo(move || runs.with(Vec::len) > 1);
    let named = memo(move || agent_of(run, |run| {
        let title = title_of(run);
        Some(title).filter(|title| run.workflow.as_ref().is_some_and(|info| workflow_word(info) != title))
    }));
    let options = move || runs.with(|runs| runs.iter().enumerate().filter_map(|(at, run)| {
        let run = run.subagent()?;
        Some((run.sub_id.clone(), format!("{}. {}", at + 1, title_of(run))))
    }).collect::<Vec<_>>());
    let head = row().align(Align::Baseline).gap(12.0).min_h(24.0)
        .child_if(several, move || Select::new(options, move || agent_of(run, |run| run.sub_id.clone()), move |run| app.pick_workflow(&run, None)).label("Run").el().min_w(0.0).shrink(1.0))
        .child_if(move || !several.get() && named.with(Option::is_some), move || title(move || named.get().unwrap_or_default(), 2))
        .child(facts(|| None, move || agent_of(run, |run| [Some(workflow_progress(run)), agent_time(run, clock.get())].into_iter().flatten().filter(|part| !part.is_empty()).collect())));
    let detail: Signal<Option<El>> = signal(None);
    let choose: Pick = Rc::new(move |chosen| {
        let id = run.with_untracked(|run| run.subagent().map(|run| run.sub_id.clone()));
        if let Some(id) = id {
            app.pick_workflow(&id, Some(chosen));
            // Once the other one is laid out.
            after(Duration::from_millis(17), move || if let Some(detail) = detail.peek() { into_view(view, detail) });
        }
    });
    let list = agent_list(None, run, clock, false, Some(agent), choose);
    let under = col().each(move || agent.get().into_iter().collect::<Vec<_>>(), String::clone, move |id| {
        let id = id.peek();
        let find = move || run.with(|run| run.subagent().and_then(|run| run.items.iter().find(|item| item.subagent().is_some_and(|agent| agent.sub_id == id)).cloned().map(It)));
        let find = memo(find);
        let Some(first) = find.peek() else { return col() };
        let one = agent_detail(&Cx::beside(app), memo(move || find.get().unwrap_or_else(|| first.clone())), clock);
        detail.set(Some(one));
        one
    });
    let posts = memo(move || agent_of(run, |run| run.posts.iter().flatten().filter(|post| post.brief != Some(true)).map(|post| (post.author.clone(), Rc::<str>::from(&*post.text))).enumerate().collect::<Vec<_>>()));
    let board = move || {
        let cx = Cx::beside(app);
        section().role(Role::Group).label("Board").child(title(|| "Board".to_owned(), 3)).each(posts, |post| post.0, move |post| {
            let text = prose(&cx, move || post.with(|post| post.1.1.clone()), || false, Look { ty: Type::UI, ink: Ink::Secondary });
            col().pad_each(0.0, 8.0, 0.0, 0.0).children([words(move || post.with(|post| post.1.0.clone()), SAID).color(foreground), text])
        })
    };
    let column = col().max_w(size::COLUMN).grow().min_w(0.0)
        .children([head, col().pad_each(0.0, 6.0, 0.0, 14.0).visible(move || agent_of(run, |run| workflow_agents(run).count() > 0)).child(bar(run)), list, under])
        .child_if(move || posts.with(|posts| !posts.is_empty()), board);
    row().justify(Justify::Center).pad_each(20.0, 4.0, 20.0, 24.0).child(column)
}

/// A part of the panel under a line.
fn section() -> El {
    col().pad_each(0.0, 16.0, 0.0, 0.0).child(col().h(1.0).bg(|| tokens().hairline)).child(col().h(14.0))
}

/// As `scrollIntoView` with `block: "nearest"` and a margin of 20 around it.
fn into_view(view: El, el: El) {
    // The room over its line is a margin in the page, and no part of it.
    let (v, b, at) = (view.bounds(), el.bounds(), view.scroll_position().1);
    let (top, end) = (b.y + 16.0 - 20.0 - v.y, b.y + b.h + 20.0 - v.y - v.h);
    let by = if top < 0.0 && end < 0.0 { top.max(end) } else if top > 0.0 && end > 0.0 { top.min(end) } else { 0.0 };
    if by != 0.0 {
        view.scroll_to(None, Some(at + by), false);
    }
}

fn agent_detail(cx: &Cx, agent: Signal<It>, clock: Signal<f64>) -> El {
    let at = memo(move || agent.with(|agent| agent.subagent().map(Standing::of)));
    let running = memo(move || agent_of(agent, |agent| agent.status == RunStatus::Running));
    let summary = memo(move || agent.with(|agent| agent.subagent().filter(|agent| agent.status != RunStatus::Running).and_then(subagent_summary).map(|summary| (Rc::<str>::from(&*summary.text), summary.from.map(str::to_owned)))));
    let steps = memo(move || {
        let from = summary.with(|summary| summary.as_ref().and_then(|summary| summary.1.clone()));
        agent_of(agent, |agent| agent.items.iter().filter(|step| Some(step.id()) != from.as_deref()).cloned().map(It).collect::<Vec<_>>())
    });
    let any = memo(move || steps.with(|steps| !steps.is_empty()));
    let name = memo(move || agent_of(agent, |agent| subagent_label(agent).to_owned()));
    let bad = move || at.get().filter(|at| !matches!(at, Standing::Done | Standing::Running));
    let says = move || agent_of(agent, |agent| {
        let tools = agent_tools(agent);
        let tools = (tools > 0).then(|| format!("{tools} {}", if tools == 1 { "tool" } else { "tools" }));
        [bad().map(|at| at.word().to_owned()), tools, agent_time(agent, clock.get()), agent.model.clone()].into_iter().flatten().collect()
    });
    let id = agent.peek().id().to_owned();
    let all = section().role(Role::Group).label(name).child(row().align(Align::Baseline).gap(12.0).min_h(24.0).children([title(move || name.get(), 3), facts(bad, says)]));
    let task = memo(move || agent_of(agent, |agent| agent.task.clone().unwrap_or_default()));
    let (me, of) = (cx.clone(), format!("{id}:brief"));
    all.child_if(move || task.with(|task| !task.is_empty()), move || {
        let text = words(move || task.get(), SAID).color(|| tokens().secondary);
        col().pad_each(0.0, 4.0, 0.0, 8.0).child(folded(&me, &of, 6.0, 20.0, |body, toggle| col().children([body, toggle]), text))
    });
    let me = cx.clone();
    all.child_if(any, move || work::steps(&me, move || steps.with(|steps| steps.iter().map(|step| step.0.clone()).collect()), move || running.get(), true));
    let (me, of) = (cx.clone(), format!("{id}:summary"));
    all.child_if(move || summary.with(Option::is_some), move || {
        let text = prose(&me, move || summary.with(|summary| summary.as_ref().map(|summary| summary.0.clone()).unwrap_or_default()), || false, Look::NARRATION);
        col().pad_each(0.0, 8.0, 0.0, 0.0).child(folded(&me, &of, 16.0, 21.0, |body, toggle| col().children([body, toggle]), text))
    });
    all.child_if(move || !any.get() && summary.with(Option::is_none), move || {
        let said = move || match at.get() {
            Some(Standing::Queued) => "It hasn't started yet.",
            _ if running.get() => "Nothing to show yet.",
            _ => "It left no steps.",
        }.to_owned();
        col().pad_each(0.0, 4.0, 0.0, 0.0).child(words(said, SAID).color(muted))
    })
}
