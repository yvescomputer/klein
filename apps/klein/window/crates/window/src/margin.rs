//! What the pinned context has besides: the chat's checklist, and its agents and commands at work. Unpinned, the thread
//! shows both over the composer.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

use hayai::*;
use klein_app::App;
use klein_kit::{IconButton, Kind, OrbState, Size, Tip, collapse, item_button, orb, underlined};
use klein_look::motion::{BASE, EASE_CSS, FAST, eased};
use klein_look::{Type, icon, icons, mix, size, tokens, words};
use klein_model::agents::{AgentEntry, list_agents, without_workflow_agents};
use klein_model::attention::Attention;
use klein_model::item_words::{self, agent_meta, subagent_label, subagent_state};
use klein_model::panel_surfaces::SingletonKind;
use klein_model::shared::checklists::checklist_progress;
use klein_model::time::now;
use klein_model::workgroups::{group_timeline, split_turns};
use klein_wire::{ChatChecklist, ChecklistStatus, ChecklistStep, RunStatus, TimelineItemSubagentAgentKind};

use crate::context::{Context, Line, META, Tone};
use crate::wall;

/// Steps the margin lists before the rest fold behind a row.
const STEPS: usize = 7;

/// What is remembered of a chat's margin while the window is open.
#[derive(Clone, Default, PartialEq)]
pub struct Kept {
    /// Agents that ran here. Finished, they stay until they are dismissed or the next turn starts.
    ran: Vec<String>,
    dismissed: HashSet<String>,
    turn_running: bool,
    /// The steps show unless folded; a finished list starts folded.
    unfolded: Option<bool>,
    all_steps: bool,
    /// The version of the list that was hidden. It comes back when it changes.
    hidden: Option<f64>,
}
pub type Margins = Signal<HashMap<String, Kept>>;

fn is_shell(entry: &AgentEntry) -> bool {
    entry.item().agent_kind == Some(TimelineItemSubagentAgentKind::Shell)
}
fn runs(entry: &AgentEntry) -> bool {
    entry.item().status == RunStatus::Running
}

impl Kept {
    /// Follows the agents that run and the turns that start.
    fn follow(&mut self, live: &[String], turn_running: bool) {
        for id in live {
            if !self.ran.contains(id) {
                self.ran.push(id.clone());
            }
            // One that was started again comes back.
            self.dismissed.remove(id);
        }
        if turn_running && !self.turn_running {
            self.ran.retain(|id| live.contains(id));
            self.dismissed.clear();
        }
        self.turn_running = turn_running;
    }
    /// Those at work in their order, then the finished ones, the latest first.
    fn listed(&self, all: &[AgentEntry]) -> Vec<AgentEntry> {
        let mut settled: Vec<_> = all.iter().filter(|entry| !runs(entry) && self.ran.contains(&entry.item().id) && !self.dismissed.contains(&entry.item().id)).cloned().collect();
        let end = |entry: &AgentEntry| entry.item().ended_at.unwrap_or(entry.item().started_at);
        settled.sort_by(|a, b| end(b).total_cmp(&end(a)));
        all.iter().filter(|entry| runs(entry)).cloned().chain(settled).collect()
    }
}

/// One line with what can be done with it, which shows under the pointer in place of its value.
fn line(context: Context, line: Line, act: Box<dyn Fn()>, acts: Vec<El>) -> El {
    let whole = col().shrink(0.0);
    if acts.is_empty() {
        return whole.child(line.draw(context, Some(act)));
    }
    let (over, keyed) = (whole.hovered(), whole.focused_by_key());
    let at = memo(move || over.get() || keyed.get());
    let acts = row().gap(2.0).align(Align::Center).children(acts).opacity(move || if at.get() { 1.0 } else { 0.0 });
    whole.child(Line { gone: Some(at), ..line }.draw(context, Some(act))).child(acts.pin(None, Some(0.0), Some(4.0), None).z(1))
}
fn small(name: &'static str, tip: &'static str, what: icons::Icon, act: impl Fn() + 'static) -> El {
    IconButton::painted(name, move |ink| icon(what, 14.0).color(ink)).size(Size::Xs).tip(tip).on_click(act).el()
}

/// The agents and the commands that run, each a group of its own.
pub fn background(context: Context, id: &str, kept: Margins) -> El {
    let app = context.app;
    let Some(own) = app.tab_signals(id) else { return col() };
    let (head, items) = (own.head, own.items);
    let running = memo(move || head.with(|tab| tab.running));
    let all = memo(move || items.with(|items| without_workflow_agents(list_agents(&split_turns(&group_timeline(items), running.get())))));
    let live = memo(move || all.with(|all| all.iter().filter(|entry| runs(entry)).map(|entry| entry.item().id.clone()).collect::<Vec<_>>()));
    let tab: Arc<str> = id.into();
    {
        let tab = tab.clone();
        effect(move || {
            let (live, running) = (live.get(), running.get());
            kept.update(|kept| kept.entry(tab.to_string()).or_default().follow(&live, running));
        });
    }
    let listed = {
        let tab = tab.clone();
        memo(move || kept.with(|kept| all.with(|all| kept.get(&*tab).map(|own| own.listed(all)).unwrap_or_default())))
    };
    let tick = signal(now());
    let busy = memo(move || live.with(|live| !live.is_empty()));
    effect(move || {
        if busy.get() {
            tick.set(now());
            let timer = every(Duration::from_secs(1), move || tick.set(now()));
            on_cleanup(move || timer.stop());
        }
    });
    let dismiss = move |ids: Vec<String>| kept.update(|kept| kept.entry(tab.to_string()).or_default().dismissed.extend(ids));
    let group = move |shell: bool| {
        let dismiss = dismiss.clone();
        let some = memo(move || listed.with(|all| all.iter().any(|entry| is_shell(entry) == shell)));
        col().shrink(0.0).visible(some).child_if(some, move || {
            let dismiss = dismiss.clone();
            col().role(Role::Group).label(if shell { "Background commands" } else { "Background activity" }).dynamic(move || {
                let rows: Vec<AgentEntry> = listed.with(|all| all.iter().filter(|entry| is_shell(entry) == shell).cloned().collect());
                let title = words(if shell { "Commands" } else { "Agents" }, META.body()).color(move || wall::muted(app)).pad(6.0, 2.0);
                let top = col().shrink(0.0).child(title);
                if rows.len() > 1 && !busy.get() {
                    let dismiss = dismiss.clone();
                    let (over, keyed) = (top.hovered(), top.focused_by_key());
                    let done = small("Dismiss finished background tasks", "Dismiss all", icons::X, move || {
                        dismiss(untrack(|| listed.with(|all| all.iter().filter(|entry| !runs(entry)).map(|entry| entry.item().id.clone()).collect())));
                    });
                    top.child(done.pin(None, Some(0.0), Some(4.0), None).opacity(move || if over.get() || keyed.get() { 1.0 } else { 0.0 }));
                }
                std::iter::once(top).chain(rows.iter().map(|entry| agent(context, entry, tick, dismiss.clone()))).collect()
            })
        })
    };
    col().shrink(0.0).gap(6.0).children([group(false), group(true)]).visible(memo(move || context.docked.get() && listed.with(|all| !all.is_empty())))
}

/// What an agent does and how long it has been at it. Clicking goes to it in the thread.
fn agent(context: Context, entry: &AgentEntry, tick: Signal<f64>, dismiss: impl Fn(Vec<String>) + 'static) -> El {
    let app = context.app;
    let item = entry.item();
    let running = item.status == RunStatus::Running;
    let chat = item.chat.as_ref().filter(|_| item.agent_kind == Some(TimelineItemSubagentAgentKind::Thread)).map(|chat| chat.id.clone());
    let needs = chat.as_ref().filter(|_| running).and_then(|chat| app.thread_attention.with(|all| all.iter().find(|(id, _)| id == chat).map(|(_, why)| *why)));
    let needs = match needs {
        Some("approval") => Some(Attention::Approval),
        Some("question") => Some(Attention::Question),
        _ => None,
    };
    let state = subagent_state(item, needs);
    let meta = agent_meta(item, if running { tick.get() } else { 0.0 }, None);
    let label = subagent_label(item).to_owned();
    let task = item.task.clone().filter(|task| !task.is_empty());
    let tone = match state {
        Some((_, item_words::Tone::Warning)) => Tone::Warning,
        _ if item.status == RunStatus::Error => Tone::Error,
        _ if running => Tone::Plain,
        _ => Tone::Quiet,
    };
    let says = ["Show in conversation", &label, if running { "Running" } else { "Done" }].into_iter().map(str::to_owned).chain(meta.iter().cloned()).collect::<Vec<_>>().join(", ");
    let words = Line {
        value: state.map_or_else(|| if running { meta.last().cloned().unwrap_or_default() } else { "Done".into() }, |(word, _)| word.to_owned()),
        tone,
        strong: running,
        tip: [Some(label.clone()), task.clone(), Some(meta.join(", ")).filter(|meta| !meta.is_empty())].into_iter().flatten().collect::<Vec<_>>().join("\n"),
        says: Some(says),
        ..Line::new(if is_shell(entry) { icons::TERMINAL } else { icons::BOT }, task.unwrap_or_else(|| label.clone()))
    };
    let mut acts = vec![];
    if let Some(chat) = chat {
        acts.push(small("Open the thread", "Open the thread", icons::ARROW_UP_RIGHT, move || app.open_chat_id(&chat)).describe(label.clone()));
    }
    let id = item.id.clone();
    if !running {
        let id = id.clone();
        acts.push(IconButton::painted(format!("Dismiss {label}"), |ink| icon(icons::X, 14.0).color(ink)).size(Size::Xs).tip("Dismiss").on_click(move || dismiss(vec![id.clone()])).el());
    }
    line(context, words, Box::new(move || app.show_agent(&id)), acts)
}

// ---- the checklist ----

fn settled(step: &ChecklistStep) -> bool {
    matches!(step.status, ChecklistStatus::Completed | ChecklistStatus::Skipped)
}

/// The steps themselves, those at hand first.
pub fn checklist(context: Context, id: &str, kept: Margins) -> El {
    let app = context.app;
    let tab: Arc<str> = id.into();
    let own = {
        let tab = tab.clone();
        memo(move || kept.with(|kept| kept.get(&*tab).cloned().unwrap_or_default()))
    };
    let change = move |change: &dyn Fn(&mut Kept)| kept.update(|kept| change(kept.entry(tab.to_string()).or_default()));
    let list = memo(move || app.active_checklist().filter(|list| !list.items.is_empty()));
    let shown = memo(move || context.docked.get() && list.with(|list| list.as_ref().is_some_and(|list| own.with(|own| own.hidden != Some(list.version)))));
    let Some(head) = app.tab_signals(id).map(|own| own.head) else { return col() };
    let running = memo(move || head.with(|tab| tab.running));
    let id: Arc<str> = id.into();
    col().shrink(0.0).visible(shown).child_if(shown, move || {
        let progress = memo(move || list.with(|list| checklist_progress(list.as_deref())));
        let open = memo(move || own.with(|own| own.unfolded).unwrap_or_else(|| !progress.with(|progress| progress.all_done)));
        let (fold, hide) = (change.clone(), change.clone());
        let title = memo(move || list.with(|list| list.as_ref().map(|list| list.title.clone()).filter(|title| !title.is_empty()).unwrap_or_else(|| "Checklist".into())));
        let top = col().shrink(0.0).dynamic(move || {
            // Pinned means that no panel is open beside the chat.
            let mut acts = vec![small("Open checklist panel", "Open checklist panel", icons::PANEL_RIGHT_OPEN, move || app.open_review(SingletonKind::Checklist))];
            let (count, done) = progress.with(|progress| (format!("{} of {}", progress.done, progress.total), progress.all_done));
            if done && !running.get() {
                let hide = hide.clone();
                acts.push(small("Hide completed checklist bar", "Hide", icons::X, move || {
                    let version = list.peek().map(|list| list.version);
                    hide(&|own| own.hidden = version);
                }));
            }
            let fold = fold.clone();
            let words = Line { value: count, tip: title.get(), expanded: Some(open.get()), ..Line::new(icons::LIST_CHECKS, title.get()) };
            vec![line(context, words, Box::new(move || {
                let open = open.peek();
                fold(&|own| own.unfolded = Some(!open));
            }), acts)]
        });
        let (id, change) = (id.clone(), change.clone());
        let body = collapse(open, false, move || {
            let (id, change) = (id.clone(), change.clone());
            let steps = col().scroll().scrollbars(Bars::Never).dynamic(move || {
                let Some(list) = list.get() else { return vec![] };
                let (from, to) = span(&list, own.with(|own| own.all_steps));
                let mut rows = vec![];
                let mut last = None;
                for step in &list.items[from..to] {
                    if step.group.is_some() && step.group != last {
                        rows.push(words(step.group.clone().unwrap_or_default(), META.body()).color(move || wall::muted(app)).pad_each(30.0, 4.0, 6.0, 0.0));
                    }
                    last = step.group.clone();
                    rows.push(row_of(app, &id, step, running.get()));
                }
                rows
            });
            // No taller than a little less than half the window.
            let high = context.high;
            effect(move || _ = steps.max_h(high.get() * 0.46));
            let all = memo(move || list.with(|list| list.as_ref().map_or(0, |list| list.items.len())));
            let more = memo(move || all.get() > STEPS);
            col().pad_each(0.0, 2.0, 0.0, 0.0).child(steps).child_if(more, move || {
                let change = change.clone();
                col().dynamic(move || {
                    let (whole, change) = (own.with(|own| own.all_steps), change.clone());
                    let name = if whole { "Show fewer".to_owned() } else { format!("All {} steps", all.get()) };
                    vec![Line { expanded: Some(whole), ..Line::bare(name) }.draw(context, Some(Box::new(move || change(&|own| own.all_steps = !whole))))]
                })
            })
        });
        col().role(Role::Group).label("Live checklist").child(top).child(body)
    })
}

/// The step at hand, the one before it and what follows.
fn span(list: &ChatChecklist, whole: bool) -> (usize, usize) {
    let all = list.items.len();
    if whole || all <= STEPS {
        return (0, all);
    }
    let at = list.items.iter().position(|step| !settled(step)).unwrap_or(0).saturating_sub(1);
    let from = at.min(all - STEPS);
    (from, from + STEPS)
}

fn row_of(app: App, tab: &str, step: &ChecklistStep, running: bool) -> El {
    const LINE: Type = Type::new(size::TEXT_META, 18.0);
    let status = step.status.clone();
    let chat = app.tab_signals(tab).and_then(|own| own.head.peek().chat_id.clone());
    let name = format!("Mark \"{}\" {}", step.text, if status == ChecklistStatus::Completed { "incomplete" } else { "complete" });
    let (id, own) = (step.id.clone(), status.clone());
    let check = item_button(Kind::Tile, false, move || if let Some(chat) = &chat { app.toggle_step(chat, &id, None) }, move |feel| {
        let ink = move || match &own {
            _ if feel.hover() => tokens().foreground,
            ChecklistStatus::InProgress => tokens().foreground,
            ChecklistStatus::Blocked => tokens().amber,
            _ => wall::muted(app),
        };
        vec![match status {
            ChecklistStatus::InProgress if running => orb(OrbState::Working, false),
            ChecklistStatus::Completed => icon(icons::CHECK, 12.0).color(ink),
            ChecklistStatus::InProgress => icon(icons::CIRCLE_DOT, 12.0).color(ink),
            ChecklistStatus::Blocked => icon(icons::ALERT_CIRCLE, 12.0).color(ink),
            ChecklistStatus::Skipped => icon(icons::MINUS_CIRCLE, 12.0).color(ink),
            _ => icon(icons::CIRCLE, 12.0).color(ink),
        }]
    });
    let check = check.size(24.0, 20.0).min_h(20.0).pad(0.0, 0.0).radius(10.0).center().bg(|| Color::CLEAR).label(name).shrink(0.0);
    let at = step.status.clone();
    let main = col().grow().min_w(0.0).shrink(1.0).gap(2.0).child(words(step.text.clone(), LINE.body()).color(move || match at {
        ChecklistStatus::InProgress => tokens().foreground,
        ChecklistStatus::Pending => mix(tokens().foreground, 0.82, tokens().muted),
        _ => wall::muted(app),
    }));
    main.children(step.note.clone().map(|note| words(note, Type::new(size::TEXT_META, size::TEXT_META * 1.35).body()).color(move || wall::muted(app))));
    if let Some(files) = step.files.as_ref().filter(|files| !files.is_empty()) {
        let local = app.active_tab.peek().is_some_and(|tab| tab.local);
        main.child(row().wrap().gap(12.0).children(files.iter().map(|file| {
            let (path, title) = (file.clone(), file.clone());
            let name = file.rsplit(['/', '\\']).next().filter(|name| !name.is_empty()).unwrap_or(file).to_owned();
            item_button(Kind::Inline, !local, move || app.open_active_file(Some(&path)), move |feel| {
                let ink = memo(move || if feel.hover() { tokens().foreground } else { wall::muted(app) });
                vec![underlined(name, LINE.body(), ink, 3.0, move || feel.hover()).clip()]
            }).max_w(180.0).pad(0.0, 0.0).title(title)
        })));
    }
    let whole = row().shrink(0.0).align(Align::Start).gap(5.0).pad_each(1.0, 2.0, 6.0, 2.0).radius(size::RADIUS_MD).child(check).child(main);
    let (over, keyed) = (whole.hovered(), whole.focused_by_key());
    let at = memo(move || over.get() || keyed.get());
    whole.bg(eased(move || if at.get() { tokens().hover } else { Color::CLEAR }, FAST, EASE_CSS));
    if !settled(step) {
        let (tab, step) = (tab.to_owned(), step.clone());
        let run = IconButton::painted(format!("Ask agent to work on \"{}\"", step.text), |ink| icon(icons::PLAY, 12.0).color(ink)).size(Size::Sm).tip("Work on this step")
            .on_click(move || app.run_step(&tab, &step)).el();
        let run = col().radius(size::RADIUS_SM).bg(|| tokens().card).child(run);
        whole.child(run.pin(None, Some(0.0), Some(0.0), None).opacity(eased(move || if at.get() { 1.0 } else { 0.0 }, BASE.min(FAST), EASE_CSS)));
    }
    whole
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_finished_agent_stays_until_the_next_turn() {
        let mut kept = Kept::default();
        kept.follow(&["a".into(), "b".into()], true);
        kept.follow(&["b".into()], false);
        assert_eq!(kept.ran, ["a", "b"]);
        kept.dismissed.insert("b".into());
        kept.follow(&["b".into()], false);
        assert!(kept.dismissed.is_empty(), "one that was started again comes back");
        kept.follow(&["b".into()], true);
        assert_eq!(kept.ran, ["b"]);
    }

    #[test]
    fn a_long_list_shows_the_step_at_hand() {
        let step = |n: usize| ChecklistStep {
            id: n.to_string(), text: "Step".into(), status: if n < 5 { ChecklistStatus::Completed } else { ChecklistStatus::Pending },
            group: None, note: None, files: None, owner: None, updated_at: 0.0,
        };
        let list = ChatChecklist { items: (0..20).map(step).collect(), ..ChatChecklist::default() };
        assert_eq!(span(&list, false), (4, 11));
        assert_eq!(span(&list, true), (0, 20));
    }
}
