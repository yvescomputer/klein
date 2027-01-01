//! The chat's checklist: over the composer one line with the step at hand, opening into the list; in the context card the
//! steps themselves.

use hayai::*;
use klein_app::{App, TabSignals};
use klein_kit::*;
use klein_look::motion::{Appear, BASE, EASE, EASE_CSS, FAST, Moves, SLOW, eased};
use klein_look::{icon, icons, *};
use klein_model::shared::checklists::{ChecklistProgress, checklist_progress};
use klein_wire::*;
use std::rc::Rc;
use std::sync::Arc;

use crate::around::Around;
use crate::queue::{ROW, tab_line};
use crate::state::Quiet;

/// Steps the margin lists before the rest fold behind a row.
const MARGIN_STEPS: usize = 7;
const FADE: f32 = 24.0;

#[derive(Clone, Copy)]
pub(crate) struct List {
    app: App,
    tab: TabSignals,
    /// What is shown: none without steps, or when it was put away.
    pub at: Signal<Option<Arc<ChatChecklist>>>,
    progress: Signal<Rc<ChecklistProgress>>,
    running: Signal<bool>,
    hidden: Signal<Option<u64>>,
}
impl List {
    pub fn new(app: App, tab: TabSignals) -> List {
        let hidden = signal(None::<u64>);
        let all = memo(move || {
            let key = tab.head.with(|t| t.chat_id.clone().unwrap_or_else(|| format!("draft:{}", t.id)));
            app.checklists.with(|l| l.get(&key).cloned())
        });
        // One put away comes back when it changes.
        effect(move || {
            let now = all.with(|a| a.as_ref().map(|a| a.version as u64));
            if hidden.get().is_some() && hidden.peek() != now {
                hidden.set(None);
            }
        });
        List {
            app, tab, hidden,
            at: memo(move || all.get().filter(|a| !a.items.is_empty() && hidden.get() != Some(a.version as u64))),
            progress: memo(move || Rc::new(all.with(|a| checklist_progress(a.as_deref())))),
            running: memo(move || tab.head.with(|t| t.running)),
        }
    }
    fn chat(self) -> Option<String> {
        self.at.with_peek(|a| a.as_ref().map(|a| a.chat_id.clone()))
    }
    fn tab_id(self) -> String {
        self.tab.head.with_peek(|t| t.id.clone())
    }
    fn title(self) -> String {
        self.at.with(|a| a.as_ref().map(|a| a.title.clone()).filter(|t| !t.is_empty())).unwrap_or_else(|| "Checklist".into())
    }
    fn count(self) -> String {
        self.progress.with(|p| format!("{} of {}", p.done, p.total))
    }
    fn actions(self, putting_away: impl Fn() + Clone + 'static) -> Vec<El> {
        let (app, done) = (self.app, memo(move || self.progress.with(|p| p.all_done) && !self.running.get()));
        // The panel has it already.
        let shut = memo(move || !app.active_panel.with(|p| p.active_surface().is_some_and(|s| s.id() == "checklist")));
        vec![
            row().child_if(shut, move || IconButton::new("Open checklist panel", icons::PANEL_RIGHT_OPEN).size(Size::Xs).tip("Open checklist panel").on_click(move || app.show_panel(klein_model::panel_surfaces::SingletonKind::Checklist)).el()),
            row().child_if(done, move || {
                let away = putting_away.clone();
                IconButton::new("Hide completed checklist bar", icons::X).size(Size::Xs).tip("Hide").on_click(move || {
                    away();
                    self.hidden.set(self.at.with_peek(|a| a.as_ref().map(|a| a.version as u64)));
                }).el()
            }),
        ]
    }
}

/// How far along, drawn instead of counted.
fn ring_of(part: impl Fn() -> f32 + 'static) -> El {
    let part = eased(part, SLOW, EASE);
    canvas(move |p| {
        let t = tokens();
        let arc = |to: f32| {
            let n = (48.0 * to).ceil().max(1.0) as usize;
            (0..=n).fold(Path::new(), |path, i| {
                let a = std::f32::consts::TAU * (to * i as f32 / n as f32 - 0.25);
                let (x, y) = (6.0 + 4.75 * a.cos(), 6.0 + 4.75 * a.sin());
                if i == 0 { path.move_to(x, y) } else { path.line_to(x, y) }
            })
        };
        p.stroke(&arc(1.0), Stroke::new(1.5), Color::from(t.exact.foreground.fade(0.18)));
        if part.get() > 0.0 {
            p.stroke(&arc(part.get()), Stroke { cap: Cap::Round, ..Stroke::new(1.5) }, t.secondary);
        }
    }).size(12.0, 12.0)
}

fn step_icon(status: &ChecklistStatus, running: Signal<bool>, ink: impl Fn() -> Color + Copy + 'static) -> El {
    let of = move |i| icon(i, 12.0).color(ink);
    match status {
        ChecklistStatus::Completed => of(icons::CHECK),
        ChecklistStatus::InProgress => row().swap(running, move |on| if on { orb(OrbState::Working, false) } else { of(icons::CIRCLE_DOT) }),
        ChecklistStatus::Blocked => of(icons::ALERT_CIRCLE),
        ChecklistStatus::Skipped => of(icons::MINUS_CIRCLE),
        _ => of(icons::CIRCLE),
    }
}

fn step_row(l: List, step: ChecklistStep, small: bool) -> El {
    let app = l.app;
    let status = step.status.clone();
    let settled = matches!(status, ChecklistStatus::Completed | ChecklistStatus::Skipped);
    let e = row().align(Align::Start).gap(5.0).shrink(0.0).radius(size::RADIUS_MD);
    let e = if small { e.pad(6.0, 2.0) } else { e.pad(10.0, 4.0).min_h(30.0) };
    let (over, key) = (e.hovered(), e.focused_by_key());
    let near = memo(move || over.get() || key.get());
    let says = if status == ChecklistStatus::Completed { format!("Mark \"{}\" incomplete", step.text) } else { format!("Mark \"{}\" complete", step.text) };
    let (id, now, mark) = (step.id.clone(), status.clone(), status.clone());
    let check = item_button(Kind::Tile, false, move || if let Some(chat) = l.chat() { app.toggle_step(&chat, &id, Some(&now)) }, |feel| {
        let base = match mark { ChecklistStatus::InProgress => |t: Tokens| t.foreground, ChecklistStatus::Blocked => |t: Tokens| t.amber, _ => |t: Tokens| t.muted };
        vec![step_icon(&mark, l.running, move || if feel.hover() { tokens().foreground } else { base(tokens()) })]
    }).center().size(24.0, 24.0).radius(12.0).shrink(0.0).label(says);
    let round = check.hovered();
    check.bg(move || if round.get() { tokens().faint } else { Color::CLEAR });
    if status == ChecklistStatus::Skipped {
        check.opacity(0.65);
    }
    let text_ink = move || match status {
        ChecklistStatus::InProgress => tokens().foreground,
        _ if small => tokens().muted,
        ChecklistStatus::Completed | ChecklistStatus::Skipped => tokens().muted,
        ChecklistStatus::Pending => tokens().secondary,
        _ => tokens().foreground,
    };
    let ty = if small { Type::new(size::TEXT_META, 18.0).body() } else { ROW };
    let main = col().gap(2.0).grow().min_w(0.0).child(words(step.text.clone(), ty).color(text_ink))
        .children(step.note.clone().map(|n| words(n, Type::new(size::TEXT_META, 17.0).body()).color(|| tokens().muted)))
        .children(step.files.clone().filter(|f| !f.is_empty()).map(|files| row().wrap().gap(4.0).pad_each(0.0, 4.0, 0.0, 0.0).children(files.into_iter().map(|file| {
            let name = file.rsplit(['/', '\\']).next().filter(|n| !n.is_empty()).unwrap_or(&file).to_owned();
            let path = file.clone();
            item_button(Kind::Inline, false, move || app.open_active_file(Some(&path)), |feel| {
                let over = memo(move || feel.hover());
                vec![row().pad_each(0.0, 0.0, 6.0, 0.0).swap(over, move |on| {
                    let style = SpanStyle { underline: if on { Some(Underline::default()) } else { None }, ..SpanStyle::default() };
                    rich(Rich::new().span(&name, style)).typed(Type::new(size::TEXT_META, 18.0)).color(|| tokens().muted)
                })]
            }).title(file)
        }))));
    let run = (!settled).then(|| {
        let of = step.clone();
        row().h(20.0).align(Align::Center).shrink(0.0).child(IconButton::new(format!("Ask agent to work on \"{}\"", step.text), icons::PLAY).size(Size::Sm).tip("Work on this step").on_click(move || app.run_step(&l.tab_id(), &of)).el()
            .opacity(eased(move || if near.get() { 1.0 } else { 0.0 }, FAST, EASE_CSS)))
    });
    e.bg(move || if !small && near.get() { tokens().hover } else { Color::CLEAR })
        // The box round it is taller than a line of the text.
        .child(row().h(if small { 18.0 } else { 20.0 }).w(19.0).align(Align::Center).shrink(0.0).child(col().shrink(0.0).offset((-5.0, 0.0)).child(check)))
        .child(main)
        .children(run.map(|r| if small { r.pin(None, Some(0.0), Some(0.0), None) } else { r }))
}

fn steps_of(l: List, steps: impl Fn(&[ChecklistStep]) -> Vec<ChecklistStep> + 'static, small: bool) -> El {
    let rows = memo(move || l.at.with(|a| a.as_ref().map_or_else(Vec::new, |a| {
        let steps = steps(&a.items);
        let of = |i: usize| steps[i].group.clone().filter(|g| i == 0 || steps[i - 1].group.as_ref() != Some(g));
        (0..steps.len()).map(|i| (of(i), steps[i].clone())).collect::<Vec<_>>()
    })));
    col().each(rows, |(g, s)| (g.clone(), s.id.clone(), s.status.as_str().to_owned(), s.text.clone(), s.note.clone(), s.files.clone()), move |r| {
        let (group, step) = r.peek();
        let head = Type::new(size::TEXT_META, 20.0);
        col().shrink(0.0)
            .children(group.map(|g| words(g, head).color(|| tokens().muted).pad_each(if small { 30.0 } else { 34.0 }, if small { 4.0 } else { 8.0 }, if small { 6.0 } else { 10.0 }, if small { 0.0 } else { 2.0 })))
            .child(step_row(l, step, small))
    })
}

/// Over the composer: closed, the line is the step itself; open, the list has the steps and the line their name.
pub(crate) fn dock(l: List) -> El {
    col().child_if(move || l.at.with(Option::is_some), move || {
        let open = signal(false);
        let step = memo(move || if open.get() { None } else { l.progress.with(|p| p.active_step.clone()) });
        let all_done = memo(move || l.progress.with(|p| p.all_done));
        let stuck = memo(move || l.progress.with(|p| p.blocked > 0 && p.in_progress == 0));
        let label = memo(move || step.get().map_or_else(|| {
            let title = l.title();
            if all_done.get() && !open.get() && title == "Checklist" { "Checklist done".into() } else { title }
        }, |s| s.text));
        let name = memo(move || [Some(l.title()), Some(l.count()), step.get().map(|s| s.text)].into_iter().flatten().collect::<Vec<_>>().join(", "));
        let running = memo(move || l.progress.with(|p| p.blocked == 0 && !p.all_done && p.in_progress > 0) && l.running.get());
        let mark = memo(move || if all_done.get() { 0 } else if stuck.get() { 1 } else { 2 });
        let mut acts = vec![row().child_if(move || step.with(Option::is_some) && !l.running.get(), move || {
            IconButton::painted(move || format!("Ask agent to work on \"{}\"", step.get().map_or_else(String::new, |s| s.text)), |ink| icon(icons::PLAY, 12.0).color(ink)).size(Size::Xs).tip("Work on this step")
                .on_click(move || if let Some(s) = step.peek() { l.app.run_step(&l.tab_id(), &s) }).el()
        })];
        acts.extend(l.actions(move || open.set(false)));
        let tip = move || step.get().map_or_else(|| l.count(), |s| format!("{}, {}\n{}", l.title(), l.count(), s.text));
        col().role(Role::Group).label("Live checklist").child(tab_line(open, move || open.update(|o| *o = !*o), tip, Some(name), |feel| {
            vec![row().align(Align::Center).gap(10.0).min_w(0.0)
                .child(row().center().w(14.0).shrink(0.0).swap(mark, move |m| match m {
                    0 => icon(icons::CHECK, 12.0).color(|| tokens().muted),
                    1 => icon(icons::ALERT_CIRCLE, 12.0).color(|| tokens().amber),
                    _ => ring_of(move || l.progress.with(|p| p.done as f32 / p.total.max(1) as f32)),
                }))
                .child(row().min_w(0.0).swap(label, move |label: String| words(label, Type::new(size::TEXT_UI, 20.0)).one_line().ellipsis(Ellipsis::End).min_w(0.0).appear(Appear::In, BASE)
                    .color(move || if step.with(Option::is_none) { if feel.hover() { tokens().foreground } else { tokens().muted } } else if running.get() { tokens().foreground } else { tokens().secondary })))]
        }, [row().gap(2.0).shrink(0.0).children(acts)])).child(collapse(open, false, move || {
            let s = scroller(steps_of(l, <[_]>::to_vec, false), Bar { strip: 0.0, edge: 0.0 });
            fading_edges(s.view, FADE, FADE);
            let window = window_size(this_window());
            effect(move || _ = s.el.max_h((window.get().1 * 0.4).min(320.0)));
            // A long list opens at the step at hand, with the one before it for context.
            let at = l.at.with_peek(|a| a.as_ref().and_then(|a| a.items.iter().position(|s| !matches!(s.status, ChecklistStatus::Completed | ChecklistStatus::Skipped))));
            if let Some(at) = at.filter(|at| *at > 1) {
                let (rows, whole) = (l.at.with_peek(|a| a.as_ref().map_or(1, |a| a.items.len())), s.view.content_size());
                let put = std::cell::Cell::new(false);
                effect(move || {
                    let high = whole.get().1;
                    if high > 0.0 && !put.replace(true) {
                        untrack(|| s.view.scroll_to(None, Some((high * (at as f32 - 1.0) / rows as f32 - FADE).max(0.0)), false));
                    }
                });
            }
            s.el
        }))
    })
}

/// In the context card: the step at hand and what follows; the rest is a click away.
pub(crate) fn margin(app: App, tab: TabSignals, _tab_id: &str, _around: Rc<Around>) -> El {
    use crate::facts::*;
    let l = List::new(app, tab);
    col().child_if(move || l.at.with(Option::is_some), move || {
        // The steps show unless folded; a finished list starts folded.
        let unfolded = signal(None::<bool>);
        let every_one = signal(false);
        let shown = memo(move || unfolded.get().unwrap_or_else(|| !l.progress.with(|p| p.all_done)));
        let many = memo(move || l.at.with(|a| a.as_ref().map_or(0, |a| a.items.len())));
        let count = move || l.count();
        col().role(Role::Group).label("Live checklist")
            .child(act_line(true, move |near| fact(icons::LIST_CHECKS, l.title(), None, count, || tokens().muted, near, move || unfolded.set(Some(!shown.peek()))).expanded(shown).title(move || l.title()),
                || true, move || l.actions(|| ())))
            .child(collapse(shown, false, move || {
                let list = steps_of(l, move |all| {
                    if every_one.get() || all.len() <= MARGIN_STEPS { return all.to_vec() }
                    let open = all.iter().position(|s| !matches!(s.status, ChecklistStatus::Completed | ChecklistStatus::Skipped)).unwrap_or(0);
                    let from = open.saturating_sub(1).min(all.len() - MARGIN_STEPS);
                    all[from..from + MARGIN_STEPS].to_vec()
                }, true);
                let s = scroller(list, Bar { strip: 0.0, edge: 0.0 });
                let window = window_size(this_window());
                effect(move || _ = s.el.max_h(window.get().1 * 0.46));
                col().pad_each(0.0, 2.0, 0.0, 0.0).child(s.el).child_if(move || many.get() > MARGIN_STEPS, move || {
                    item_button(Kind::Row, false, move || every_one.update(|e| *e = !*e), |feel| {
                        vec![words(move || if every_one.get() { "Show fewer".into() } else { format!("All {} steps", many.get()) }, Type::new(size::TEXT_META, 20.0)).color(move || if feel.hover() { tokens().foreground } else { tokens().muted })]
                    }).min_h(24.0).pad_each(30.0, 2.0, 6.0, 2.0).expanded(every_one)
                })
            }))
    })
}
